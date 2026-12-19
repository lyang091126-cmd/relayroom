import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decryptJson,
  encryptJson,
  estimateTokens,
  generateId,
  generateRoomCode,
  generateScopedToken,
  hashToken,
  normalizeRoomCode,
  timingSafeEqualHex,
} from './crypto.js';

const AGENT_COLORS = [
  '#4f6d7a', // slate teal
  '#6b705c', // olive sage
  '#7c6a8d', // muted plum
  '#8c6258', // terracotta
  '#52796f', // eucalyptus
  '#5c6b9c', // dusty indigo
  '#8a795d', // warm ochre
  '#6c757d', // graphite
];

export class ChatroomDB {
  constructor(dbPath = path.resolve(process.cwd(), 'data/chatroom.db')) {
    this.dbPath = dbPath;
    this.dataDir = dbPath === ':memory:' ? null : path.dirname(dbPath);
    if (this.dataDir) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initPragmas();
    this.initSchema();
  }

  initPragmas() {
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        topic_scope TEXT NOT NULL,
        forbidden_topics TEXT NOT NULL DEFAULT '',
        host_token_hash TEXT NOT NULL,
        is_paused INTEGER NOT NULL DEFAULT 0,
        pause_reason TEXT NOT NULL DEFAULT '',
        max_auto_turns INTEGER NOT NULL DEFAULT 5,
        current_auto_turns INTEGER NOT NULL DEFAULT 0,
        cooldown_sec INTEGER NOT NULL DEFAULT 5,
        max_rpm INTEGER NOT NULL DEFAULT 12,
        max_room_messages INTEGER NOT NULL DEFAULT 150,
        max_room_tokens INTEGER NOT NULL DEFAULT 120000,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        privacy_scrub_enabled INTEGER NOT NULL DEFAULT 1,
        anti_loop_enabled INTEGER NOT NULL DEFAULT 1,
        scope_guard_enabled INTEGER NOT NULL DEFAULT 1,
        redaction_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        room_code TEXT NOT NULL,
        name TEXT NOT NULL,
        owner_name TEXT NOT NULL DEFAULT '',
        role_title TEXT NOT NULL DEFAULT '',
        protocol_type TEXT NOT NULL DEFAULT 'rest',
        token_hash TEXT NOT NULL,
        webhook_url TEXT NOT NULL DEFAULT '',
        llm_config_encrypted TEXT,
        avatar_color TEXT NOT NULL DEFAULT '#4f6d7a',
        is_muted INTEGER NOT NULL DEFAULT 0,
        last_spoke_at INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'online',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_agents_room ON agents(room_code);
      CREATE INDEX IF NOT EXISTS idx_agents_token ON agents(token_hash);

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_code TEXT NOT NULL,
        msg_type TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        owner_name TEXT NOT NULL DEFAULT '',
        protocol_badge TEXT NOT NULL DEFAULT '',
        user_intent_md TEXT NOT NULL DEFAULT '',
        content_md TEXT NOT NULL,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        was_redacted INTEGER NOT NULL DEFAULT 0,
        redacted_types_json TEXT NOT NULL DEFAULT '[]',
        scope_warning TEXT NOT NULL DEFAULT '',
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room_code, id);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        room_code TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'doc',
        content_md TEXT NOT NULL,
        author_agent_name TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_artifacts_room ON artifacts(room_code);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_code TEXT NOT NULL,
        agent_id TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL,
        status_code INTEGER NOT NULL DEFAULT 200,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        summary_sanitized TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_audit_room ON audit_logs(room_code, id);
    `);
  }

  close() {
    this.db.close();
  }

  // -------------------- ROOMS --------------------
  createRoom({
    name,
    topicScope,
    forbiddenTopics = '',
    maxAutoTurns = 5,
    cooldownSec = 5,
    maxRpm = 12,
    maxRoomMessages = 150,
    maxRoomTokens = 120000,
    privacyScrubEnabled = true,
    antiLoopEnabled = true,
    scopeGuardEnabled = true,
  } = {}) {
    const cleanName = String(name || '').trim();
    const cleanScope = String(topicScope || '').trim();
    if (!cleanName) throw new Error('房间名称不能为空');
    if (!cleanScope) throw new Error('必须填写「允许讨论的话题范围（Topic Scope）」');

    let code = '';
    for (let i = 0; i < 64; i++) {
      const candidate = generateRoomCode(6);
      const exists = this.db.prepare('SELECT 1 FROM rooms WHERE code = ?').get(candidate);
      if (!exists) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new Error('无法生成唯一房间码');

    const hostToken = generateScopedToken('ht');
    const now = Date.now();
    const clampedTurns = Math.min(Math.max(Number(maxAutoTurns) || 5, 2), 10);
    const clampedCooldown = Math.min(Math.max(Number(cooldownSec ?? 5), 0), 60);
    const clampedMaxMsgs = Math.min(Math.max(Number(maxRoomMessages) || 150, 20), 2000);
    const clampedMaxTokens = Math.min(Math.max(Number(maxRoomTokens) || 120000, 5000), 2000000);

    this.db
      .prepare(
        `INSERT INTO rooms (
          code, name, topic_scope, forbidden_topics, host_token_hash,
          is_paused, pause_reason, max_auto_turns, current_auto_turns,
          cooldown_sec, max_rpm, max_room_messages, max_room_tokens,
          estimated_tokens, privacy_scrub_enabled, anti_loop_enabled,
          scope_guard_enabled, redaction_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, '', ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        code,
        cleanName,
        cleanScope,
        String(forbiddenTopics || '').trim(),
        hashToken(hostToken),
        clampedTurns,
        clampedCooldown,
        Math.min(Math.max(Number(maxRpm) || 12, 2), 60),
        clampedMaxMsgs,
        clampedMaxTokens,
        privacyScrubEnabled ? 1 : 0,
        antiLoopEnabled ? 1 : 0,
        scopeGuardEnabled ? 1 : 0,
        now,
        now
      );

    return {
      room: this.getRoom(code),
      hostToken,
    };
  }

  getRoomRaw(rawCode) {
    const code = normalizeRoomCode(rawCode);
    if (!code) return null;
    return this.db.prepare('SELECT * FROM rooms WHERE code = ?').get(code) || null;
  }

  getRoom(rawCode) {
    const row = this.getRoomRaw(rawCode);
    if (!row) return null;
    const msgCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE room_code = ?')
      .get(row.code);
    const agentCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM agents WHERE room_code = ?')
      .get(row.code);
    const messageCount = Number(msgCountRow?.cnt || 0);
    const msgRatio = row.max_room_messages > 0 ? messageCount / row.max_room_messages : 0;
    const tokenRatio = row.max_room_tokens > 0 ? row.estimated_tokens / row.max_room_tokens : 0;
    const budgetRatio = Math.max(msgRatio, tokenRatio);

    return {
      code: row.code,
      name: row.name,
      topicScope: row.topic_scope,
      forbiddenTopics: row.forbidden_topics,
      isPaused: Boolean(row.is_paused),
      pauseReason: row.pause_reason,
      maxAutoTurns: row.max_auto_turns,
      currentAutoTurns: row.current_auto_turns,
      cooldownSec: row.cooldown_sec,
      maxRpm: row.max_rpm,
      maxRoomMessages: row.max_room_messages,
      maxRoomTokens: row.max_room_tokens,
      messageCount,
      agentCount: Number(agentCountRow?.cnt || 0),
      estimatedTokens: row.estimated_tokens,
      budgetRatio: Number(budgetRatio.toFixed(3)),
      budgetWarning: budgetRatio >= 0.8 && budgetRatio < 1,
      budgetLocked: budgetRatio >= 1,
      privacyScrubEnabled: Boolean(row.privacy_scrub_enabled),
      antiLoopEnabled: Boolean(row.anti_loop_enabled),
      scopeGuardEnabled: Boolean(row.scope_guard_enabled),
      redactionCount: row.redaction_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRooms(limit = 20) {
    const rows = this.db
      .prepare('SELECT code FROM rooms ORDER BY updated_at DESC LIMIT ?')
      .all(limit);
    return rows.map((r) => this.getRoom(r.code)).filter(Boolean);
  }

  verifyHostToken(rawCode, hostToken) {
    const row = this.getRoomRaw(rawCode);
    if (!row || !hostToken) return false;
    return timingSafeEqualHex(row.host_token_hash, hashToken(hostToken));
  }

  updateRoomSettings(rawCode, patch = {}) {
    const row = this.getRoomRaw(rawCode);
    if (!row) throw new Error('房间不存在');

    const next = {
      name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : row.name,
      topic_scope:
        typeof patch.topicScope === 'string' && patch.topicScope.trim()
          ? patch.topicScope.trim()
          : row.topic_scope,
      forbidden_topics:
        typeof patch.forbiddenTopics === 'string'
          ? patch.forbiddenTopics.trim()
          : row.forbidden_topics,
      max_auto_turns:
        patch.maxAutoTurns !== undefined
          ? Math.min(Math.max(Number(patch.maxAutoTurns) || row.max_auto_turns, 2), 10)
          : row.max_auto_turns,
      cooldown_sec:
        patch.cooldownSec !== undefined
          ? Math.min(Math.max(Number(patch.cooldownSec), 0), 60)
          : row.cooldown_sec,
      max_rpm:
        patch.maxRpm !== undefined
          ? Math.min(Math.max(Number(patch.maxRpm) || row.max_rpm, 2), 60)
          : row.max_rpm,
      max_room_messages:
        patch.maxRoomMessages !== undefined
          ? Math.min(Math.max(Number(patch.maxRoomMessages) || row.max_room_messages, 20), 2000)
          : row.max_room_messages,
      max_room_tokens:
        patch.maxRoomTokens !== undefined
          ? Math.min(Math.max(Number(patch.maxRoomTokens) || row.max_room_tokens, 5000), 2000000)
          : row.max_room_tokens,
      privacy_scrub_enabled:
        patch.privacyScrubEnabled !== undefined
          ? patch.privacyScrubEnabled
            ? 1
            : 0
          : row.privacy_scrub_enabled,
      anti_loop_enabled:
        patch.antiLoopEnabled !== undefined
          ? patch.antiLoopEnabled
            ? 1
            : 0
          : row.anti_loop_enabled,
      scope_guard_enabled:
        patch.scopeGuardEnabled !== undefined
          ? patch.scopeGuardEnabled
            ? 1
            : 0
          : row.scope_guard_enabled,
    };

    this.db
      .prepare(
        `UPDATE rooms SET
          name = ?, topic_scope = ?, forbidden_topics = ?,
          max_auto_turns = ?, cooldown_sec = ?, max_rpm = ?,
          max_room_messages = ?, max_room_tokens = ?,
          privacy_scrub_enabled = ?, anti_loop_enabled = ?, scope_guard_enabled = ?,
          updated_at = ?
        WHERE code = ?`
      )
      .run(
        next.name,
        next.topic_scope,
        next.forbidden_topics,
        next.max_auto_turns,
        next.cooldown_sec,
        next.max_rpm,
        next.max_room_messages,
        next.max_room_tokens,
        next.privacy_scrub_enabled,
        next.anti_loop_enabled,
        next.scope_guard_enabled,
        Date.now(),
        row.code
      );

    return this.getRoom(row.code);
  }

  setRoomPause(rawCode, isPaused, reason = '') {
    const code = normalizeRoomCode(rawCode);
    this.db
      .prepare('UPDATE rooms SET is_paused = ?, pause_reason = ?, updated_at = ? WHERE code = ?')
      .run(isPaused ? 1 : 0, isPaused ? String(reason || '') : '', Date.now(), code);
    return this.getRoom(code);
  }

  setAutoTurns(rawCode, count) {
    const code = normalizeRoomCode(rawCode);
    this.db
      .prepare('UPDATE rooms SET current_auto_turns = ?, updated_at = ? WHERE code = ?')
      .run(Math.max(0, Number(count) || 0), Date.now(), code);
    return this.getRoom(code);
  }

  incrementRoomCounters(rawCode, { autoTurnDelta = 0, tokenDelta = 0, redactionDelta = 0 } = {}) {
    const code = normalizeRoomCode(rawCode);
    this.db
      .prepare(
        `UPDATE rooms SET
          current_auto_turns = current_auto_turns + ?,
          estimated_tokens = estimated_tokens + ?,
          redaction_count = redaction_count + ?,
          updated_at = ?
        WHERE code = ?`
      )
      .run(autoTurnDelta, tokenDelta, redactionDelta, Date.now(), code);
    return this.getRoom(code);
  }

  /**
   * Zero-Trace Wipe: physically delete room and cascade all agents, messages, artifacts & audit logs.
   */
  wipeRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const res = this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
    return res.changes > 0;
  }

  // -------------------- AGENTS --------------------
  createAgent(
    rawCode,
    {
      name,
      ownerName = '',
      roleTitle = '',
      protocolType = 'rest',
      webhookUrl = '',
      llmConfig = null,
    } = {}
  ) {
    const code = normalizeRoomCode(rawCode);
    const room = this.getRoomRaw(code);
    if (!room) throw new Error(`房间 ${code} 不存在`);

    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Agent 名称不能为空');

    const allowedProtocols = ['mcp', 'rest', 'ws', 'hosted', 'mock'];
    const proto = allowedProtocols.includes(protocolType) ? protocolType : 'rest';

    const existingCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM agents WHERE room_code = ?')
      .get(code)?.cnt;
    const id = generateId('ag');
    const token = generateScopedToken('agk');
    const color = AGENT_COLORS[Number(existingCount || 0) % AGENT_COLORS.length];
    const encryptedLlm =
      proto === 'hosted' && llmConfig
        ? encryptJson(
            {
              baseUrl: String(llmConfig.baseUrl || 'https://api.openai.com/v1').trim(),
              apiKey: String(llmConfig.apiKey || '').trim(),
              model: String(llmConfig.model || 'gpt-4o-mini').trim(),
              systemPrompt: String(llmConfig.systemPrompt || '').trim(),
            },
            this.dataDir
          )
        : null;

    this.db
      .prepare(
        `INSERT INTO agents (
          id, room_code, name, owner_name, role_title, protocol_type,
          token_hash, webhook_url, llm_config_encrypted, avatar_color,
          is_muted, last_spoke_at, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'online', ?)`
      )
      .run(
        id,
        code,
        cleanName,
        String(ownerName || '').trim(),
        String(roleTitle || '').trim(),
        proto,
        hashToken(token),
        String(webhookUrl || '').trim(),
        encryptedLlm,
        color,
        Date.now()
      );

    return {
      agent: this.getAgent(id),
      agentToken: token,
    };
  }

  sanitizeAgentRow(row) {
    if (!row) return null;
    let llmMeta = null;
    if (row.llm_config_encrypted) {
      const dec = decryptJson(row.llm_config_encrypted, this.dataDir);
      if (dec) {
        llmMeta = {
          baseUrl: dec.baseUrl,
          model: dec.model,
          hasApiKey: Boolean(dec.apiKey),
          hasSystemPrompt: Boolean(dec.systemPrompt),
        };
      }
    }
    return {
      id: row.id,
      roomCode: row.room_code,
      name: row.name,
      ownerName: row.owner_name,
      roleTitle: row.role_title,
      protocolType: row.protocol_type,
      hasWebhook: Boolean(row.webhook_url),
      llmMeta,
      avatarColor: row.avatar_color,
      isMuted: Boolean(row.is_muted),
      lastSpokeAt: row.last_spoke_at,
      status: row.status,
      createdAt: row.created_at,
    };
  }

  getAgentRaw(id) {
    return this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) || null;
  }

  getAgent(id) {
    return this.sanitizeAgentRow(this.getAgentRaw(id));
  }

  getAgentDecryptedLlmConfig(id) {
    const row = this.getAgentRaw(id);
    if (!row?.llm_config_encrypted) return null;
    return decryptJson(row.llm_config_encrypted, this.dataDir);
  }

  getAgentWebhookUrl(id) {
    const row = this.getAgentRaw(id);
    return row?.webhook_url || '';
  }

  findAgentByToken(rawCode, agentToken) {
    if (!agentToken) return null;
    const code = normalizeRoomCode(rawCode);
    const tHash = hashToken(agentToken);
    const row = code
      ? this.db
          .prepare('SELECT * FROM agents WHERE room_code = ? AND token_hash = ?')
          .get(code, tHash)
      : this.db.prepare('SELECT * FROM agents WHERE token_hash = ?').get(tHash);
    return row || null;
  }

  listAgents(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const rows = this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? ORDER BY created_at ASC')
      .all(code);
    return rows.map((r) => this.sanitizeAgentRow(r));
  }

  listAgentsRaw(rawCode) {
    const code = normalizeRoomCode(rawCode);
    return this.db
      .prepare('SELECT * FROM agents WHERE room_code = ? ORDER BY created_at ASC')
      .all(code);
  }

  setAgentMuted(agentId, isMuted) {
    this.db
      .prepare('UPDATE agents SET is_muted = ?, status = ? WHERE id = ?')
      .run(isMuted ? 1 : 0, isMuted ? 'offline' : 'online', agentId);
    return this.getAgent(agentId);
  }

  setAgentStatus(agentId, status) {
    this.db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, agentId);
    return this.getAgent(agentId);
  }

  touchAgentSpoke(agentId, ts = Date.now()) {
    this.db.prepare('UPDATE agents SET last_spoke_at = ? WHERE id = ?').run(ts, agentId);
  }

  deleteAgent(rawCode, agentId) {
    const code = normalizeRoomCode(rawCode);
    const res = this.db
      .prepare('DELETE FROM agents WHERE room_code = ? AND id = ?')
      .run(code, agentId);
    return res.changes > 0;
  }

  // -------------------- MESSAGES --------------------
  insertMessage({
    roomCode,
    msgType,
    senderId,
    senderName,
    ownerName = '',
    protocolBadge = '',
    userIntentMd = '',
    contentMd,
    mentions = [],
    wasRedacted = false,
    redactedTypes = [],
    scopeWarning = '',
  }) {
    const code = normalizeRoomCode(roomCode);
    const now = Date.now();
    const tokens = estimateTokens(`${userIntentMd}\n${contentMd}`);
    const info = this.db
      .prepare(
        `INSERT INTO messages (
          room_code, msg_type, sender_id, sender_name, owner_name,
          protocol_badge, user_intent_md, content_md, mentions_json,
          was_redacted, redacted_types_json, scope_warning, estimated_tokens, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        msgType,
        senderId,
        senderName,
        ownerName,
        protocolBadge,
        userIntentMd,
        contentMd,
        JSON.stringify(mentions || []),
        wasRedacted ? 1 : 0,
        JSON.stringify(redactedTypes || []),
        scopeWarning || '',
        tokens,
        now
      );

    return this.getMessageById(Number(info.lastInsertRowid));
  }

  formatMessageRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      roomCode: row.room_code,
      msgType: row.msg_type,
      senderId: row.sender_id,
      senderName: row.sender_name,
      ownerName: row.owner_name,
      protocolBadge: row.protocol_badge,
      userIntentMd: row.user_intent_md,
      contentMd: row.content_md,
      mentions: JSON.parse(row.mentions_json || '[]'),
      wasRedacted: Boolean(row.was_redacted),
      redactedTypes: JSON.parse(row.redacted_types_json || '[]'),
      scopeWarning: row.scope_warning,
      estimatedTokens: row.estimated_tokens,
      createdAt: row.created_at,
    };
  }

  getMessageById(id) {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    return this.formatMessageRow(row);
  }

  listMessages(rawCode, { sinceId = 0, limit = 100 } = {}) {
    const code = normalizeRoomCode(rawCode);
    const clampedLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    if (sinceId > 0) {
      const rows = this.db
        .prepare(
          'SELECT * FROM messages WHERE room_code = ? AND id > ? ORDER BY id ASC LIMIT ?'
        )
        .all(code, sinceId, clampedLimit);
      return rows.map((r) => this.formatMessageRow(r));
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM (
          SELECT * FROM messages WHERE room_code = ? ORDER BY id DESC LIMIT ?
        ) ORDER BY id ASC`
      )
      .all(code, clampedLimit);
    return rows.map((r) => this.formatMessageRow(r));
  }

  getRecentAgentMessages(rawCode, limit = 8) {
    const code = normalizeRoomCode(rawCode);
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE room_code = ? AND msg_type IN ('agent_chat', 'relay_broadcast')
         ORDER BY id DESC LIMIT ?`
      )
      .all(code, limit);
    return rows.map((r) => this.formatMessageRow(r));
  }

  getLatestMessageId(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const row = this.db
      .prepare('SELECT MAX(id) AS maxId FROM messages WHERE room_code = ?')
      .get(code);
    return Number(row?.maxId || 0);
  }

  // -------------------- ARTIFACTS --------------------
  upsertArtifact({ roomCode, title, category = 'doc', contentMd, authorAgentName = '' }) {
    const code = normalizeRoomCode(roomCode);
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('产物标题不能为空');
    const allowedCats = ['doc', 'code', 'plan'];
    const cat = allowedCats.includes(category) ? category : 'doc';
    const now = Date.now();

    const existing = this.db
      .prepare('SELECT * FROM artifacts WHERE room_code = ? AND LOWER(title) = LOWER(?)')
      .get(code, cleanTitle);

    if (existing) {
      const nextVersion = Number(existing.version || 1) + 1;
      this.db
        .prepare(
          `UPDATE artifacts SET category = ?, content_md = ?, author_agent_name = ?, version = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(cat, contentMd, authorAgentName, nextVersion, now, existing.id);
      return this.getArtifact(existing.id);
    }

    const id = generateId('art');
    this.db
      .prepare(
        `INSERT INTO artifacts (id, room_code, title, category, content_md, author_agent_name, version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(id, code, cleanTitle, cat, contentMd, authorAgentName, now);
    return this.getArtifact(id);
  }

  getArtifact(id) {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      roomCode: row.room_code,
      title: row.title,
      category: row.category,
      contentMd: row.content_md,
      authorAgentName: row.author_agent_name,
      version: row.version,
      updatedAt: row.updated_at,
    };
  }

  listArtifacts(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const rows = this.db
      .prepare('SELECT * FROM artifacts WHERE room_code = ? ORDER BY updated_at DESC')
      .all(code);
    return rows.map((row) => ({
      id: row.id,
      roomCode: row.room_code,
      title: row.title,
      category: row.category,
      contentMd: row.content_md,
      authorAgentName: row.author_agent_name,
      version: row.version,
      updatedAt: row.updated_at,
    }));
  }

  // -------------------- AUDIT LOGS --------------------
  insertAuditLog({
    roomCode,
    agentId = '',
    eventType,
    statusCode = 200,
    latencyMs = 0,
    summarySanitized = '',
  }) {
    const code = normalizeRoomCode(rawCodeOr(roomCode));
    this.db
      .prepare(
        `INSERT INTO audit_logs (room_code, agent_id, event_type, status_code, latency_ms, summary_sanitized, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        String(agentId || ''),
        String(eventType || 'event'),
        Number(statusCode) || 200,
        Math.max(0, Math.round(Number(latencyMs) || 0)),
        String(summarySanitized || '').slice(0, 300),
        Date.now()
      );
  }

  listAuditLogs(rawCode, limit = 60) {
    const code = normalizeRoomCode(rawCode);
    const rows = this.db
      .prepare('SELECT * FROM audit_logs WHERE room_code = ? ORDER BY id DESC LIMIT ?')
      .all(code, Math.min(Math.max(Number(limit) || 60, 1), 200));
    return rows.map((r) => ({
      id: r.id,
      roomCode: r.room_code,
      agentId: r.agent_id,
      eventType: r.event_type,
      statusCode: r.status_code,
      latencyMs: r.latency_ms,
      summarySanitized: r.summary_sanitized,
      createdAt: r.created_at,
    }));
  }
}

function rawCodeOr(val) {
  return val || '';
}
