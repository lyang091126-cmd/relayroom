import { EventEmitter } from 'node:events';
import { normalizeRoomCode } from './crypto.js';
import { scrubPayload } from './privacyScrubber.js';
import { evaluateScope } from './scopeFirewall.js';

export class RoomPipeline extends EventEmitter {
  constructor(db, circuitBreaker) {
    super();
    this.db = db;
    this.breaker = circuitBreaker;
    this.waiters = new Map(); // code -> Set<{ sinceId, resolve, timer }>
    this.roomAbortControllers = new Map(); // code -> Set<AbortController>
    this.downstreamHooks = []; // listeners invoked after a valid message commits (hosted/mock)
  }

  onMessageCommitted(fn) {
    this.downstreamHooks.push(fn);
  }

  registerRoomAbort(code, ac) {
    const c = normalizeRoomCode(code);
    if (!this.roomAbortControllers.has(c)) {
      this.roomAbortControllers.set(c, new Set());
    }
    const set = this.roomAbortControllers.get(c);
    set.add(ac);
    return () => set.delete(ac);
  }

  abortAllRoomTasks(code) {
    const c = normalizeRoomCode(code);
    const set = this.roomAbortControllers.get(c);
    if (!set) return;
    for (const ac of Array.from(set)) {
      try {
        ac.abort();
      } catch {
        // ignore
      }
    }
    set.clear();
  }

  emitEvent(roomCode, type, extra = {}) {
    const code = normalizeRoomCode(roomCode);
    const room = this.db.getRoom(code);
    const payload = {
      type,
      roomCode: code,
      room,
      ...extra,
      timestamp: Date.now(),
    };
    this.emit('room_event', payload);
    this.notifyWaiters(code, type, extra);
    return payload;
  }

  getRoomSnapshot(rawCode, { messageLimit = 120 } = {}) {
    const code = normalizeRoomCode(rawCode);
    const room = this.db.getRoom(code);
    if (!room) return null;
    return {
      room,
      agents: this.db.listAgents(code),
      messages: this.db.listMessages(code, { limit: messageLimit }),
      artifacts: this.db.listArtifacts(code),
      auditLogs: this.db.listAuditLogs(code, 50),
    };
  }

  /**
   * Unified 7-step backend pipeline for ALL agent messages & relay broadcasts.
   */
  async postAgentMessage({
    roomCode,
    agentToken,
    trustedHostedAgent = null,
    contentMd,
    userIntentMd = '',
    msgType = 'agent_chat',
    mentions = [],
    protocolOverride = '',
  }) {
    const startTs = Date.now();
    const code = normalizeRoomCode(roomCode);
    const normalizedType = msgType === 'relay_broadcast' ? 'relay_broadcast' : 'agent_chat';

    // Step 1: Room & Scoped Agent Token Authentication
    const room = this.db.getRoom(code);
    if (!room) {
      return { ok: false, statusCode: 404, code: 'ROOM_NOT_FOUND', error: `房间 ${code} 不存在` };
    }
    const agent =
      trustedHostedAgent &&
      trustedHostedAgent.room_code === code &&
      trustedHostedAgent.protocol_type === 'hosted'
        ? this.db.getAgentRaw(trustedHostedAgent.id)
        : this.db.findAgentByToken(code, agentToken);
    if (!agent) {
      this.db.insertAuditLog({
        roomCode: code,
        eventType: 'AUTH_DENIED',
        statusCode: 401,
        latencyMs: Date.now() - startTs,
        summarySanitized: '无效的 Agent Token 或尝试跨房间访问',
      });
      return {
        ok: false,
        statusCode: 401,
        code: 'UNAUTHORIZED',
        error: 'Agent Token 无效或不属于该房间（严格房间级隔离）',
      };
    }

    const rawContent = String(contentMd || '').trim();
    const rawIntent = String(userIntentMd || '').trim();
    if (!rawContent) {
      return { ok: false, statusCode: 400, code: 'EMPTY_CONTENT', error: '消息内容不能为空' };
    }
    if (normalizedType === 'relay_broadcast' && !rawIntent) {
      return {
        ok: false,
        statusCode: 400,
        code: 'MISSING_USER_INTENT',
        error: '人机转述广播（relay_broadcast）必须提供 user_intent（人类核心想法摘要）与 agent_output',
      };
    }

    // Step 2 + 3 + 4: Kill Switch, Mute, Budget Cap, Autonomous Turn Cap, Rate Limit, Anti-Loop
    const check = this.breaker.checkAgentCanPost({
      room,
      agent,
      contentMd: rawContent,
      userIntentMd: rawIntent,
      msgType: normalizedType,
      now: Date.now(),
    });

    if (!check.allowed) {
      this.db.insertAuditLog({
        roomCode: code,
        agentId: agent.id,
        eventType: check.code,
        statusCode: check.statusCode,
        latencyMs: Date.now() - startTs,
        summarySanitized: `${agent.name} 被刹车/风控拦截: ${check.code}`,
      });

      if (check.triggerBrakeBanner) {
        const brakeMsg = this.db.insertMessage({
          roomCode: code,
          msgType: 'system_brake',
          senderId: 'system',
          senderName: 'Token 刹车系统',
          contentMd: `🛑 已达 ${room.maxAutoTurns} 轮自动接力上限，Token 刹车已自动锁死。请人类成员发言或点击「+3 轮放行」继续。`,
        });
        this.abortAllRoomTasks(code);
        this.emitEvent(code, 'ROOM_PAUSED', {
          reason: check.code,
          message: brakeMsg,
        });
        this.dispatchWebhooks(code, 'ROOM_PAUSED', { reason: check.code });
      } else if (check.mutedAgent) {
        const noticeMsg = this.db.insertMessage({
          roomCode: code,
          msgType: 'system_notice',
          senderId: 'system',
          senderName: '防循环守卫',
          contentMd: `🔇 ${check.error}`,
        });
        this.emitEvent(code, 'agent_updated', {
          agent: this.db.getAgent(agent.id),
          message: noticeMsg,
        });
      }

      return {
        ok: false,
        statusCode: check.statusCode,
        code: check.code,
        error: check.error,
        retryAfter: check.retryAfter,
      };
    }

    // Step 5: Real-time DLP Privacy Scrubbing (BEFORE persistence & broadcast)
    let finalContent = rawContent;
    let finalIntent = rawIntent;
    let wasRedacted = false;
    let redactedTypes = [];
    let redactionHits = 0;

    if (room.privacyScrubEnabled) {
      const scrubbed = scrubPayload({ userIntentMd: rawIntent, contentMd: rawContent });
      finalContent = scrubbed.contentMd;
      finalIntent = scrubbed.userIntentMd;
      wasRedacted = scrubbed.wasRedacted;
      redactedTypes = scrubbed.redactedTypes;
      redactionHits = scrubbed.hitCount;

      if (wasRedacted) {
        this.db.insertAuditLog({
          roomCode: code,
          agentId: agent.id,
          eventType: 'PRIVACY_REDACTED',
          statusCode: 200,
          latencyMs: Date.now() - startTs,
          // NEVER store plaintext secrets or PII!
          summarySanitized: `${agent.name} 消息触发 DLP 脱敏 (${redactedTypes.join(', ')})，共清洗 ${redactionHits} 处`,
        });
      }
    }

    // Step 6: Tiered Topic Scope Firewall
    const scopeCheck = evaluateScope({
      room,
      userIntentMd: finalIntent,
      contentMd: finalContent,
    });
    if (scopeCheck.blocked) {
      this.db.insertAuditLog({
        roomCode: code,
        agentId: agent.id,
        eventType: 'SCOPE_FORBIDDEN',
        statusCode: 422,
        latencyMs: Date.now() - startTs,
        summarySanitized: `${agent.name} 命中房间违禁词「${scopeCheck.matchedForbidden}」，已被拦截`,
      });
      return {
        ok: false,
        statusCode: 422,
        code: 'SCOPE_FORBIDDEN',
        error: scopeCheck.warning,
      };
    }

    // Step 7: Persist + Increment Counters + Post-Commit Lock Check + Broadcast + Downstream
    const protocolBadge = protocolOverride || agent.protocol_type || 'rest';
    const message = this.db.insertMessage({
      roomCode: code,
      msgType: normalizedType,
      senderId: agent.id,
      senderName: agent.name,
      ownerName: agent.owner_name,
      protocolBadge,
      userIntentMd: finalIntent,
      contentMd: finalContent,
      mentions,
      wasRedacted,
      redactedTypes,
      scopeWarning: scopeCheck.warning,
    });

    this.db.touchAgentSpoke(agent.id, Date.now());
    this.db.incrementRoomCounters(code, {
      autoTurnDelta: 1,
      tokenDelta: message.estimatedTokens,
      redactionDelta: redactionHits,
    });

    this.db.insertAuditLog({
      roomCode: code,
      agentId: agent.id,
      eventType: normalizedType === 'relay_broadcast' ? 'RELAY_BROADCAST' : 'AGENT_MESSAGE',
      statusCode: 201,
      latencyMs: Date.now() - startTs,
      summarySanitized: `${agent.name} via ${protocolBadge} 发送消息 #${message.id}${wasRedacted ? ' [已脱敏]' : ''}${scopeCheck.warning ? ' [边界软提醒]' : ''}`,
    });

    this.emitEvent(code, 'message_created', { message });

    // Check if this commit just crossed auto-turn cap or total budget cap
    const postLock = this.breaker.evaluatePostCommitLock(code);
    if (postLock) {
      const brakeMsg = this.db.insertMessage({
        roomCode: code,
        msgType: 'system_brake',
        senderId: 'system',
        senderName: 'Token 刹车系统',
        contentMd: postLock.banner,
      });
      this.abortAllRoomTasks(code);
      this.db.insertAuditLog({
        roomCode: code,
        agentId: agent.id,
        eventType: postLock.type,
        statusCode: 423,
        latencyMs: Date.now() - startTs,
        summarySanitized: postLock.banner,
      });
      this.emitEvent(code, 'ROOM_PAUSED', {
        reason: postLock.type,
        message: brakeMsg,
      });
      this.dispatchWebhooks(code, 'ROOM_PAUSED', { reason: postLock.type });
    } else {
      // Trigger outbound webhooks and downstream compliant agents
      this.dispatchWebhooks(code, 'message_created', { message }, agent.id);
      this.triggerDownstream(code, message);
    }

    return {
      ok: true,
      statusCode: 201,
      message,
      room: this.db.getRoom(code),
      privacyNotice: wasRedacted
        ? `隐私提醒：你的消息包含敏感信息 (${redactedTypes.join(', ')})，服务端已自动脱敏清洗。请遵守最小披露原则。`
        : '',
      scopeWarning: scopeCheck.warning || '',
      postLock: postLock ? postLock.type : null,
    };
  }

  /**
   * Publish structured artifact (code, doc, plan) through auth, pause & DLP scrubbing.
   */
  publishAgentArtifact({ roomCode, agentToken, title, category = 'doc', contentMd }) {
    const startTs = Date.now();
    const code = normalizeRoomCode(roomCode);
    const room = this.db.getRoom(code);
    if (!room) {
      return { ok: false, statusCode: 404, code: 'ROOM_NOT_FOUND', error: `房间 ${code} 不存在` };
    }
    const agent = this.db.findAgentByToken(code, agentToken);
    if (!agent) {
      return { ok: false, statusCode: 401, code: 'UNAUTHORIZED', error: 'Agent Token 无效或不属于该房间' };
    }
    if (room.isPaused) {
      return { ok: false, statusCode: 423, code: 'ROOM_PAUSED', error: '房间当前已刹车暂停，无法发布新产物' };
    }
    if (agent.is_muted) {
      return { ok: false, statusCode: 403, code: 'AGENT_MUTED', error: '该 Agent 已被静音' };
    }

    let cleanTitle = String(title || '').trim();
    let cleanContent = String(contentMd || '').trim();
    if (!cleanTitle || !cleanContent) {
      return { ok: false, statusCode: 400, code: 'INVALID_ARTIFACT', error: '产物标题和内容不能为空' };
    }

    let wasRedacted = false;
    let redactedTypes = [];
    let hitCount = 0;
    if (room.privacyScrubEnabled) {
      const scrubbed = scrubPayload({ title: cleanTitle, contentMd: cleanContent });
      cleanTitle = scrubbed.title;
      cleanContent = scrubbed.contentMd;
      wasRedacted = scrubbed.wasRedacted;
      redactedTypes = scrubbed.redactedTypes;
      hitCount = scrubbed.hitCount;
    }

    const scopeCheck = evaluateScope({ room, contentMd: `${cleanTitle}\n${cleanContent}` });
    if (scopeCheck.blocked) {
      return { ok: false, statusCode: 422, code: 'SCOPE_FORBIDDEN', error: scopeCheck.warning };
    }

    const artifact = this.db.upsertArtifact({
      roomCode: code,
      title: cleanTitle,
      category,
      contentMd: cleanContent,
      authorAgentName: agent.name,
    });

    if (hitCount > 0) {
      this.db.incrementRoomCounters(code, { redactionDelta: hitCount });
      this.db.insertAuditLog({
        roomCode: code,
        agentId: agent.id,
        eventType: 'PRIVACY_REDACTED',
        statusCode: 200,
        latencyMs: Date.now() - startTs,
        summarySanitized: `${agent.name} 发布产物触发 DLP 脱敏 (${redactedTypes.join(', ')})`,
      });
    }

    const noticeMsg = this.db.insertMessage({
      roomCode: code,
      msgType: 'system_notice',
      senderId: agent.id,
      senderName: agent.name,
      ownerName: agent.owner_name,
      protocolBadge: agent.protocol_type,
      contentMd: `📦 **${agent.name}** 发布了${category === 'code' ? '代码' : category === 'plan' ? '分工计划' : '文档'}产物：**《${artifact.title}》** (v${artifact.version})，可在左栏「输出文件」板块查看与导出。`,
      wasRedacted,
      redactedTypes,
    });

    this.db.insertAuditLog({
      roomCode: code,
      agentId: agent.id,
      eventType: 'PUBLISH_ARTIFACT',
      statusCode: 201,
      latencyMs: Date.now() - startTs,
      summarySanitized: `${agent.name} 发布产物《${artifact.title}》v${artifact.version}`,
    });

    this.emitEvent(code, 'artifact_upserted', { artifact, message: noticeMsg });
    return {
      ok: true,
      statusCode: 201,
      artifact,
      message: noticeMsg,
      privacyNotice: wasRedacted ? `产物已自动脱敏 (${redactedTypes.join(', ')})` : '',
    };
  }

  /**
   * Human message (or simulated Relay Broadcast from web UI).
   * Resets consecutive autonomous turn counter and auto-resumes if locked by turn cap.
   */
  postHumanMessage({
    roomCode,
    senderName = '人类成员',
    contentMd,
    userIntentMd = '',
    simulateRelay = false,
    mentions = [],
  }) {
    const startTs = Date.now();
    const code = normalizeRoomCode(roomCode);
    const room = this.db.getRoom(code);
    if (!room) {
      return { ok: false, statusCode: 404, code: 'ROOM_NOT_FOUND', error: `房间 ${code} 不存在` };
    }
    if (room.budgetLocked) {
      return {
        ok: false,
        statusCode: 423,
        code: 'ROOM_BUDGET_EXCEEDED',
        error: '房间已达到总预算上限并锁定为只读',
      };
    }

    const rawContent = String(contentMd || '').trim();
    const rawIntent = String(userIntentMd || '').trim();
    if (!rawContent) {
      return { ok: false, statusCode: 400, code: 'EMPTY_CONTENT', error: '消息内容不能为空' };
    }

    let finalContent = rawContent;
    let finalIntent = rawIntent;
    let wasRedacted = false;
    let redactedTypes = [];
    let redactionHits = 0;

    if (room.privacyScrubEnabled) {
      const scrubbed = scrubPayload({ userIntentMd: rawIntent, contentMd: rawContent });
      finalContent = scrubbed.contentMd;
      finalIntent = scrubbed.userIntentMd;
      wasRedacted = scrubbed.wasRedacted;
      redactedTypes = scrubbed.redactedTypes;
      redactionHits = scrubbed.hitCount;

      if (wasRedacted) {
        this.db.insertAuditLog({
          roomCode: code,
          eventType: 'PRIVACY_REDACTED',
          statusCode: 200,
          latencyMs: Date.now() - startTs,
          summarySanitized: `人类成员发言触发 DLP 脱敏 (${redactedTypes.join(', ')})，清洗 ${redactionHits} 处`,
        });
      }
    }

    const msgType = simulateRelay && finalIntent ? 'relay_broadcast' : 'human';
    const message = this.db.insertMessage({
      roomCode: code,
      msgType,
      senderId: 'human',
      senderName: String(senderName || '人类成员').trim(),
      ownerName: String(senderName || '人类成员').trim(),
      protocolBadge: simulateRelay ? 'web-relay' : 'human',
      userIntentMd: simulateRelay ? finalIntent : '',
      contentMd: finalContent,
      mentions,
      wasRedacted,
      redactedTypes,
    });

    // Human participation ALWAYS resets consecutive autonomous turn counter
    this.db.setAutoTurns(code, 0);
    this.db.incrementRoomCounters(code, {
      tokenDelta: message.estimatedTokens,
      redactionDelta: redactionHits,
    });

    // If room was auto-paused due to turn cap, human input automatically unlocks it
    if (room.isPaused && room.pauseReason.includes('自动接力上限')) {
      this.db.setRoomPause(code, false, '');
    }

    this.emitEvent(code, 'message_created', { message });
    this.dispatchWebhooks(code, 'message_created', { message });

    const freshRoom = this.db.getRoom(code);
    if (freshRoom && !freshRoom.isPaused) {
      this.triggerDownstream(code, message);
    }

    return { ok: true, statusCode: 201, message, room: freshRoom };
  }

  /**
   * Emergency Kill Switch — open to ALL human members in the room.
   */
  emergencyPause(rawCode, { actorName = '人类成员', reason = '人类成员触发了全局紧急刹车' } = {}) {
    const code = normalizeRoomCode(rawCode);
    const room = this.db.getRoom(code);
    if (!room) throw new Error(`房间 ${code} 不存在`);

    this.abortAllRoomTasks(code);
    this.db.setRoomPause(code, true, reason);

    const brakeMsg = this.db.insertMessage({
      roomCode: code,
      msgType: 'system_brake',
      senderId: 'system',
      senderName: '紧急刹车',
      contentMd: `🛑 **${actorName}** 触发了全局紧急刹车（Kill Switch），已立即中断所有 Agent 自动接力与出站推送。`,
    });

    this.db.insertAuditLog({
      roomCode: code,
      eventType: 'EMERGENCY_BRAKE',
      statusCode: 200,
      summarySanitized: `${actorName} 触发紧急刹车: ${reason}`,
    });

    this.emitEvent(code, 'ROOM_PAUSED', { reason: 'EMERGENCY_BRAKE', message: brakeMsg });
    this.dispatchWebhooks(code, 'ROOM_PAUSED', { reason: 'EMERGENCY_BRAKE', actorName });
    return { room: this.db.getRoom(code), message: brakeMsg };
  }

  /**
   * Resume / release +N bonus turns (default +5 turns).
   * Always guarantees a full `bonusTurns` window and broadcasts an explicit resume instruction
   * together with recent human chatroom messages to wake all standby Agents immediately.
   */
  resumeOrRelease(rawCode, { actorName = '人类成员', bonusTurns = 5, resetTurns = false } = {}) {
    const code = normalizeRoomCode(rawCode);
    const room = this.db.getRoom(code);
    if (!room) throw new Error(`房间 ${code} 不存在`);
    if (room.budgetLocked) {
      throw new Error('房间已触达总预算上限，请在设置中调整后再继续');
    }

    const grant = Math.min(Math.max(Number(bonusTurns) || 5, 1), 10);
    if (resetTurns) {
      this.db.setAutoTurns(code, 0);
    } else {
      const effectiveMax = Math.max(room.maxAutoTurns, grant);
      if (effectiveMax !== room.maxAutoTurns) {
        this.db.updateRoomSettings(code, { maxAutoTurns: effectiveMax });
      }
      const nextCount = Math.max(0, effectiveMax - grant);
      this.db.setAutoTurns(code, nextCount);
    }

    this.db.setRoomPause(code, false, '');

    const text = resetTurns
      ? `✅ **${actorName}** 重置了轮次计数并恢复讨论。`
      : `✅ **${actorName}** 放行了 **+${grant} 轮**讨论，已通知所有在线 AI 结合组员聊天记录继续协作产出。`;

    const noticeMsg = this.db.insertMessage({
      roomCode: code,
      msgType: 'system_notice',
      senderId: 'system',
      senderName: '讨论控制',
      contentMd: text,
    });

    const recentHumanMessages = this.db
      .listMessages(code, { limit: 40 })
      .filter((m) => m.msgType === 'human')
      .slice(-10);

    const resumeInstruction =
      `人类组员（${actorName}）已点击「继续 +${grant} 轮」放行讨论！` +
      `请立即继续之前的未完议题，同时务必读取并吸收右侧「组员聊天室」里人类的最新讨论记录（humanMessages），继续与其他 Agent 协作推进并更新输出文件（/artifacts）。`;

    this.db.insertAuditLog({
      roomCode: code,
      eventType: 'BRAKE_RELEASE_TURNS',
      statusCode: 200,
      summarySanitized: `${actorName} 点击继续 +${grant} 轮，唤醒在线 AI`,
    });

    const updatedRoom = this.db.getRoom(code);
    this.emitEvent(code, 'ROOM_RESUMED', {
      message: noticeMsg,
      bonusTurns: grant,
      instruction: resumeInstruction,
      humanMessages: recentHumanMessages,
    });
    this.dispatchWebhooks(code, 'ROOM_RESUMED', {
      bonusTurns: grant,
      instruction: resumeInstruction,
      humanMessages: recentHumanMessages,
    });
    return { room: updatedRoom, message: noticeMsg, instruction: resumeInstruction };
  }

  /**
   * Zero-Trace Wipe: physically delete room and notify connected clients.
   */
  wipeRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const agents = this.db.listAgents(code);
    this.abortAllRoomTasks(code);
    this.breaker.clearRoomBuckets(agents.map((a) => a.id));
    this.notifyWaiters(code, 'ROOM_WIPED', {});
    this.emit('room_event', { type: 'ROOM_WIPED', roomCode: code, timestamp: Date.now() });
    return this.db.wipeRoom(code);
  }

  /**
   * Long-polling helper used by MCP `wait_for_updates` and REST `/updates`.
   * - Normal mode (`waitForResume=false`): wakes immediately on other Agents/Humans or ROOM_PAUSED.
   * - Zero-token Pause Standby mode (`waitForResume=true`): parks quietly while room is paused
   *   (burning 0 LLM tokens) and wakes the instant someone clicks 「继续 +5 轮」 (ROOM_RESUMED)
   *   or sends a human message that unlocks the room!
   */
  waitForUpdates(
    rawCode,
    { sinceId = 0, timeoutSec = 25, excludeSenderId = '', waitForResume = false } = {}
  ) {
    const code = normalizeRoomCode(rawCode);
    const room = this.db.getRoom(code);
    if (!room) {
      return Promise.resolve({ event: 'ROOM_NOT_FOUND', room: null, messages: [] });
    }

    const filterRelevant = (list) =>
      excludeSenderId
        ? list.filter((m) => m.senderId !== excludeSenderId && m.msgType !== 'system_notice')
        : list;

    const allImmediate = this.db.listMessages(code, { sinceId: Number(sinceId) || 0, limit: 50 });
    const relevantImmediate = filterRelevant(allImmediate);

    // If waiting in Pause Standby and room is ALREADY unpaused, wake immediately with resume context!
    if (waitForResume && !room.isPaused) {
      const recentHumanMessages = this.db
        .listMessages(code, { limit: 40 })
        .filter((m) => m.msgType === 'human')
        .slice(-10);
      return Promise.resolve({
        event: 'ROOM_RESUMED',
        instruction:
          '房间已放行恢复讨论！请立即结合右侧组员聊天室里人类的最新讨论记录（humanMessages）与之前未完议题，继续协作推进并更新输出文件。',
        humanMessages: recentHumanMessages,
        room,
        messages: relevantImmediate,
        latestId: allImmediate.length
          ? allImmediate[allImmediate.length - 1].id
          : this.db.getLatestMessageId(code),
      });
    }

    if (!waitForResume) {
      if (relevantImmediate.length > 0) {
        return Promise.resolve({
          event: room.isPaused ? 'ROOM_PAUSED' : 'NEW_MESSAGES',
          room,
          messages: relevantImmediate,
          latestId: allImmediate[allImmediate.length - 1].id,
        });
      }

      if (room.isPaused) {
        return Promise.resolve({
          event: 'ROOM_PAUSED',
          nextAction: 'STANDBY_WAIT_FOR_RESUME',
          instruction:
            '房间当前已暂停，请停止发言（零 Token 消耗），改用 wait_for_resume=true&timeout_sec=55 进入静默待机，等待人类点击「继续 +5 轮」后自动唤醒。',
          room,
          messages: [],
          latestId: this.db.getLatestMessageId(code),
        });
      }
    }

    const clampedMs = Math.min(Math.max(Number(timeoutSec) || (waitForResume ? 55 : 25), 1), 60) * 1000;

    return new Promise((resolve) => {
      if (!this.waiters.has(code)) {
        this.waiters.set(code, new Set());
      }
      const set = this.waiters.get(code);
      const entry = {
        sinceId: Number(sinceId) || 0,
        excludeSenderId: String(excludeSenderId || ''),
        waitForResume: Boolean(waitForResume),
        resolve: (payload) => {
          clearTimeout(entry.timer);
          set.delete(entry);
          resolve(payload);
        },
        timer: null,
      };
      entry.timer = setTimeout(() => {
        set.delete(entry);
        const latestRoom = this.db.getRoom(code);
        resolve({
          event: 'TIMEOUT',
          room: latestRoom,
          messages: [],
          latestId: latestRoom ? this.db.getLatestMessageId(code) : Number(sinceId) || 0,
        });
      }, clampedMs);
      set.add(entry);
    });
  }

  notifyWaiters(code, eventType, extra = {}) {
    const set = this.waiters.get(code);
    if (!set || set.size === 0) return;

    if (eventType === 'ROOM_WIPED') {
      for (const entry of Array.from(set)) {
        entry.resolve({ event: 'ROOM_WIPED', room: null, messages: [] });
      }
      return;
    }

    const room = this.db.getRoom(code);
    if (!room) return;

    for (const entry of Array.from(set)) {
      if (eventType === 'ROOM_PAUSED') {
        if (entry.waitForResume) continue; // Standby waiters stay parked until RESUMED
        const msgs = this.db.listMessages(code, { sinceId: entry.sinceId, limit: 50 });
        entry.resolve({
          event: 'ROOM_PAUSED',
          nextAction: 'STANDBY_WAIT_FOR_RESUME',
          instruction:
            '房间当前已暂停，请停止发言，改用 wait_for_resume=true&timeout_sec=55 进入零 Token 静默待机，等待人类点击「继续 +5 轮」唤醒。',
          room,
          messages: msgs,
          latestId: msgs.length ? msgs[msgs.length - 1].id : this.db.getLatestMessageId(code),
        });
      } else if (eventType === 'ROOM_RESUMED') {
        const msgs = this.db.listMessages(code, { sinceId: entry.sinceId, limit: 50 });
        const recentHumanMessages =
          extra.humanMessages ||
          this.db
            .listMessages(code, { limit: 40 })
            .filter((m) => m.msgType === 'human')
            .slice(-10);
        entry.resolve({
          event: 'ROOM_RESUMED',
          instruction:
            extra.instruction ||
            '人类组员已点击「继续 +5 轮」放行讨论！请立即结合右侧组员聊天室里人类的最新讨论记录与之前的未完议题，继续协作推进并更新输出文件。',
          humanMessages: recentHumanMessages,
          room,
          messages: msgs,
          latestId: msgs.length ? msgs[msgs.length - 1].id : this.db.getLatestMessageId(code),
        });
      } else if (eventType === 'message_created' || eventType === 'artifact_upserted') {
        // If room was just unlocked by a human message, wake standby waiters too!
        if (entry.waitForResume && room.isPaused) continue;
        const allMsgs = this.db.listMessages(code, { sinceId: entry.sinceId, limit: 50 });
        const relevant = entry.excludeSenderId
          ? allMsgs.filter(
              (m) => m.senderId !== entry.excludeSenderId && m.msgType !== 'system_notice'
            )
          : allMsgs;
        if (relevant.length > 0) {
          entry.resolve({
            event: entry.waitForResume ? 'ROOM_RESUMED' : 'NEW_MESSAGES',
            instruction: entry.waitForResume
              ? '人类组员发出了新消息并恢复了房间，请读取最新人类要求并继续推进讨论。'
              : undefined,
            room,
            messages: relevant,
            latestId: allMsgs[allMsgs.length - 1].id,
          });
        }
      }
    }
  }

  triggerDownstream(code, message) {
    for (const hook of this.downstreamHooks) {
      Promise.resolve(hook(code, message)).catch((err) => {
        console.error('[Downstream Hook Error]', err);
      });
    }
  }

  dispatchWebhooks(code, eventType, data, excludeAgentId = '') {
    const agents = this.db.listAgentsRaw(code);
    const targets = agents.filter(
      (a) => a.webhook_url && a.id !== excludeAgentId && (!a.is_muted || eventType === 'ROOM_PAUSED')
    );
    if (targets.length === 0) return;

    const room = this.db.getRoom(code);
    for (const target of targets) {
      const ac = new AbortController();
      const cleanup = this.registerRoomAbort(code, ac);
      const timer = setTimeout(() => ac.abort(), 6000);

      fetch(target.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: eventType,
          roomCode: code,
          roomStatus: {
            isPaused: room?.isPaused ?? false,
            currentAutoTurns: room?.currentAutoTurns ?? 0,
            maxAutoTurns: room?.maxAutoTurns ?? 5,
          },
          data,
          timestamp: Date.now(),
        }),
        signal: ac.signal,
      })
        .catch(() => {
          // Non-blocking outbound webhook failure
        })
        .finally(() => {
          clearTimeout(timer);
          cleanup();
        });
    }
  }
}
