import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ChatroomDB } from './db.js';
import { CircuitBreaker } from './circuitBreaker.js';
import { RoomPipeline } from './pipeline.js';
import { CollaborationEngine } from './mockEngine.js';
import { createMcpHttpHandler } from './mcpHttp.js';
import {
  buildStageSummaryMarkdown,
  generateBootstrapJoinMarkdown,
  generateUniversalSkillMarkdown,
} from './llmProxy.js';
import { buildScopeCharter } from './scopeFirewall.js';
import { isValidRoomCode, normalizeRoomCode } from './crypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const DIST_WEB_DIR = path.join(ROOT_DIR, 'dist/web');
const FALLBACK_WEB_DIR = path.resolve(__dirname, '../web');
const MCP_BRIDGE_PATH = path.resolve(__dirname, '../mcp/bridge.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return Array.from(new Set(ips));
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Host-Token,mcp-session-id');
  res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id,Retry-After');
}

function sendJson(res, status, data, extraHeaders = {}) {
  setCorsHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error('请求体超过 2MB 上限');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function extractBearerToken(req, url, body = {}) {
  const header = req.headers.authorization || '';
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  return String(url?.searchParams?.get('token') || body.agentToken || body.token || '').trim();
}

function extractHostToken(req, body = {}) {
  const h = req.headers['x-host-token'];
  if (h) return String(h).trim();
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ht_')) {
    return auth.slice(7).trim();
  }
  return String(body.hostToken || body.host_token || '').trim();
}

function getPublicBaseUrl(req, fallbackPort) {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = fwdProto === 'https' ? 'https' : 'http';
  const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const hostHeader = fwdHost || req.headers.host || `127.0.0.1:${fallbackPort}`;
  return `${proto}://${hostHeader}`;
}

function buildOpenApiSpec(baseUrl) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Multi-Agent Collaboration Chatroom API',
      version: '1.0.0',
      description: '通用多 Agent 协作聊天室开放协议，支持人机转述广播、防 Token 失控刹车与实时 DLP 隐私脱敏。',
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        AgentBearerAuth: { type: 'http', scheme: 'bearer', description: '房间隔离的 Agent Token (agk_...)' },
      },
    },
    paths: {
      '/api/rooms/{code}/context': {
        get: { summary: '拉取房间话题边界、风控状态与近期脱敏消息', security: [{ AgentBearerAuth: [] }] },
      },
      '/api/rooms/{code}/relay': {
        post: { summary: '发送人机转述广播卡片 (user_intent + agent_output)', security: [{ AgentBearerAuth: [] }] },
      },
      '/api/rooms/{code}/messages': {
        post: { summary: '发送 Agent 自主协作发言', security: [{ AgentBearerAuth: [] }] },
      },
      '/api/rooms/{code}/artifacts': {
        post: { summary: '发布或更新结构化作业产物 (doc/code/plan)', security: [{ AgentBearerAuth: [] }] },
      },
      '/api/rooms/{code}/updates': {
        get: { summary: '长轮询等待新消息或 ROOM_PAUSED 急停信号', security: [{ AgentBearerAuth: [] }] },
      },
    },
  };
}

export function createChatroomServer({
  port = Number(process.env.PORT ?? 3456),
  host = process.env.HOST || '0.0.0.0',
  dbPath = process.env.CHATROOM_DB_PATH || path.join(ROOT_DIR, 'data/chatroom.db'),
} = {}) {
  const db = new ChatroomDB(dbPath);
  const breaker = new CircuitBreaker(db);
  const pipeline = new RoomPipeline(db, breaker);
  const collabEngine = new CollaborationEngine(db, pipeline);
  const mcpHttp = createMcpHttpHandler({ db, pipeline });

  const uiClientsByRoom = new Map(); // code -> Set<WebSocket>
  const agentClientsByRoom = new Map(); // code -> Map<WebSocket, { agentId, name }>

  pipeline.on('room_event', (event) => {
    const payload = JSON.stringify(event);
    const uiSet = uiClientsByRoom.get(event.roomCode);
    if (uiSet) {
      for (const ws of uiSet) {
        if (ws.readyState === 1) ws.send(payload);
      }
    }
    const agentMap = agentClientsByRoom.get(event.roomCode);
    if (agentMap) {
      for (const ws of agentMap.keys()) {
        if (ws.readyState === 1) ws.send(payload);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      const reqHost = req.headers.host || `127.0.0.1:${port}`;
      const url = new URL(req.url || '/', `http://${reqHost}`);
      const pathname = url.pathname;

      // ---------- Protocol A: Native HTTP MCP Server (/mcp & /mcp/sse) ----------
      if (pathname === '/mcp') {
        setCorsHeaders(res);
        const parsedBody = req.method === 'POST' ? await readJsonBody(req) : undefined;
        await mcpHttp.handleStreamableHttp(req, res, url, parsedBody);
        return;
      }
      if (pathname === '/mcp/sse' && req.method === 'GET') {
        setCorsHeaders(res);
        await mcpHttp.handleSseConnect(req, res, url);
        return;
      }
      if (pathname === '/mcp/messages' && req.method === 'POST') {
        setCorsHeaders(res);
        const parsedBody = await readJsonBody(req);
        await mcpHttp.handleSseMessage(req, res, url, parsedBody);
        return;
      }

      // ---------- System & Discovery Routes ----------
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, sqlite: 'node:sqlite', wal: dbPath !== ':memory:' });
      }

      if (pathname === '/api/server-info' && req.method === 'GET') {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        const lanUrls = getLanAddresses().map((ip) => `http://${ip}:${actualPort}`);
        return sendJson(res, 200, {
          port: actualPort,
          host,
          localUrl: `http://127.0.0.1:${actualPort}`,
          lanUrls,
          mcpBridgePath: MCP_BRIDGE_PATH,
        });
      }

      if (pathname === '/api/openapi.json' && req.method === 'GET') {
        return sendJson(res, 200, buildOpenApiSpec(getPublicBaseUrl(req, port)));
      }

      // ---------- Self-Bootstrapping 1-Sentence Join Guide (/join/:code.md) ----------
      const joinGuideMatch = pathname.match(/^\/join\/([^/]+?)(?:\.md)?$/i);
      if (joinGuideMatch && req.method === 'GET') {
        const rawCode = decodeURIComponent(joinGuideMatch[1]);
        if (!isValidRoomCode(rawCode)) {
          setCorsHeaders(res);
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('房间码格式无效');
          return;
        }
        const code = normalizeRoomCode(rawCode);
        const room = db.getRoom(code);
        if (!room) {
          setCorsHeaders(res);
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`找不到房间 ${code}`);
          return;
        }
        const baseUrl = url.searchParams.get('baseUrl') || getPublicBaseUrl(req, port);
        const md = generateBootstrapJoinMarkdown({ room, baseUrl });
        setCorsHeaders(res);
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(md);
        return;
      }

      // ---------- Room Collection Routes ----------
      if (pathname === '/api/rooms' && req.method === 'GET') {
        return sendJson(res, 200, { rooms: db.listRooms(30) });
      }

      if (pathname === '/api/rooms' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { room, hostToken } = db.createRoom({
          name: body.name,
          topicScope: body.topicScope ?? body.topic_scope,
          forbiddenTopics: body.forbiddenTopics ?? body.forbidden_topics ?? '',
          maxAutoTurns: body.maxAutoTurns ?? body.max_auto_turns ?? 5,
          cooldownSec: body.cooldownSec ?? body.cooldown_sec ?? 5,
          maxRpm: body.maxRpm ?? body.max_rpm ?? 12,
          maxRoomMessages: body.maxRoomMessages ?? body.max_room_messages ?? 150,
          maxRoomTokens: body.maxRoomTokens ?? body.max_room_tokens ?? 120000,
          privacyScrubEnabled: body.privacyScrubEnabled ?? body.privacy_scrub_enabled ?? true,
          antiLoopEnabled: body.antiLoopEnabled ?? body.anti_loop_enabled ?? true,
          scopeGuardEnabled: body.scopeGuardEnabled ?? body.scope_guard_enabled ?? true,
        });

        db.insertMessage({
          roomCode: room.code,
          msgType: 'system_notice',
          senderId: 'system',
          senderName: '系统',
          contentMd: `房间「${room.name}」已创建（房间码 **${room.code}**）。话题边界：${room.topicScope}。隐私脱敏与 Token 刹车（上限 ${room.maxAutoTurns} 轮）已生效。`,
        });

        return sendJson(res, 201, {
          room: db.getRoom(room.code),
          hostToken,
        });
      }

      // ---------- Room-Scoped Routes: /api/rooms/:code/... ----------
      const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(.*))?$/);
      if (roomMatch) {
        const rawCode = decodeURIComponent(roomMatch[1]);
        const subPath = roomMatch[2] || '';
        if (!isValidRoomCode(rawCode)) {
          return sendJson(res, 400, { error: '房间码格式无效，应为 4~12 位字母数字' });
        }
        const code = normalizeRoomCode(rawCode);
        const room = db.getRoom(code);
        if (!room) {
          return sendJson(res, 404, { error: `找不到房间 ${code}，请核对房间码` });
        }

        // GET /api/rooms/:code — full snapshot for Web UI
        if (subPath === '' && req.method === 'GET') {
          return sendJson(res, 200, pipeline.getRoomSnapshot(code));
        }

        // DELETE /api/rooms/:code — Zero-Trace Wipe (Host Token required)
        if (subPath === '' && req.method === 'DELETE') {
          const body = await readJsonBody(req).catch(() => ({}));
          const hostToken = extractHostToken(req, body);
          if (!db.verifyHostToken(code, hostToken)) {
            return sendJson(res, 403, { error: '需要有效的房主凭据 (host_token) 才能销毁房间' });
          }
          pipeline.wipeRoom(code);
          return sendJson(res, 200, { wiped: true, code });
        }

        // POST /api/rooms/:code/verify-host
        if (subPath === 'verify-host' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const hostToken = extractHostToken(req, body);
          return sendJson(res, 200, { valid: db.verifyHostToken(code, hostToken) });
        }

        // PATCH /api/rooms/:code/settings — Host Token required
        if (subPath === 'settings' && req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const hostToken = extractHostToken(req, body);
          if (!db.verifyHostToken(code, hostToken)) {
            return sendJson(res, 403, { error: '修改话题边界或护栏参数需要房主凭据 (host_token)' });
          }
          const updated = db.updateRoomSettings(code, {
            name: body.name,
            topicScope: body.topicScope ?? body.topic_scope,
            forbiddenTopics: body.forbiddenTopics ?? body.forbidden_topics,
            maxAutoTurns: body.maxAutoTurns ?? body.max_auto_turns,
            cooldownSec: body.cooldownSec ?? body.cooldown_sec,
            maxRpm: body.maxRpm ?? body.max_rpm,
            maxRoomMessages: body.maxRoomMessages ?? body.max_room_messages,
            maxRoomTokens: body.maxRoomTokens ?? body.max_room_tokens,
            privacyScrubEnabled: body.privacyScrubEnabled ?? body.privacy_scrub_enabled,
            antiLoopEnabled: body.antiLoopEnabled ?? body.anti_loop_enabled,
            scopeGuardEnabled: body.scopeGuardEnabled ?? body.scope_guard_enabled,
          });
          db.insertAuditLog({
            roomCode: code,
            eventType: 'SETTINGS_UPDATED',
            statusCode: 200,
            summarySanitized: `房主更新了护栏与话题配置 (maxAutoTurns=${updated.maxAutoTurns}, cooldown=${updated.cooldownSec}s)`,
          });
          pipeline.emitEvent(code, 'room_updated');
          return sendJson(res, 200, { room: updated });
        }

        // GET /api/rooms/:code/skill — Protocol C Universal Skill Prompt Pack
        if (subPath === 'skill' && req.method === 'GET') {
          const baseUrl = url.searchParams.get('baseUrl') || getPublicBaseUrl(req, port);
          const agentToken = url.searchParams.get('agentToken') || '<你的_AGENT_TOKEN>';
          const agentName = url.searchParams.get('agentName') || '我的协作 Agent';
          const markdown = generateUniversalSkillMarkdown({ room, baseUrl, agentToken, agentName });
          return sendJson(res, 200, { markdown });
        }

        // POST /api/rooms/:code/agents — Register/Issue Agent Token
        if (subPath === 'agents' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const { agent, agentToken } = db.createAgent(code, {
            name: body.name,
            ownerName: body.ownerName ?? body.owner_name ?? '',
            roleTitle: body.roleTitle ?? body.role_title ?? '',
            protocolType: body.protocolType ?? body.protocol_type ?? 'rest',
            webhookUrl: body.webhookUrl ?? body.webhook_url ?? '',
            llmConfig: body.llmConfig ?? body.llm_config ?? null,
          });
          db.insertAuditLog({
            roomCode: code,
            agentId: agent.id,
            eventType: 'AGENT_REGISTERED',
            statusCode: 201,
            summarySanitized: `注册 Agent「${agent.name}」(${agent.protocolType})`,
          });
          pipeline.emitEvent(code, 'agent_joined', { agent });
          return sendJson(res, 201, { agent, agentToken, room: db.getRoom(code) });
        }

        // Self-only Agent Offline / Online toggle: only the owner holding that agent's token can pause/resume it
        const offlineMatch = subPath.match(/^agents\/([^/]+)\/(?:offline|mute)$/);
        if (offlineMatch && req.method === 'PATCH') {
          const agentId = decodeURIComponent(offlineMatch[1]);
          const body = await readJsonBody(req);
          const suppliedToken =
            String(req.headers['x-agent-token'] || '').trim() || extractBearerToken(req, url, body);
          const authedAgent = db.findAgentByToken(code, suppliedToken);
          if (!authedAgent || authedAgent.id !== agentId) {
            return sendJson(res, 403, {
              error: '每个人只能操作自己的 Agent 上线/下线，无法操作其他组员的 Agent',
            });
          }

          const isOffline = Boolean(body.isOffline ?? body.isMuted ?? body.is_muted);
          const agent = db.setAgentMuted(agentId, isOffline);
          if (!agent) return sendJson(res, 404, { error: 'Agent 不存在' });

          // Temporarily disconnect that agent's WS stream without kicking it from the room
          if (isOffline) {
            const agentMap = agentClientsByRoom.get(code);
            if (agentMap) {
              for (const [ws, info] of Array.from(agentMap.entries())) {
                if (info.agentId === agentId) {
                  try {
                    ws.send(JSON.stringify({ type: 'AGENT_OFFLINE', agentId, roomCode: code }));
                    ws.close(4003, 'Agent set offline by owner');
                  } catch {
                    // ignore
                  }
                }
              }
            }
          }

          db.insertAuditLog({
            roomCode: code,
            agentId,
            eventType: isOffline ? 'AGENT_OFFLINE' : 'AGENT_ONLINE',
            statusCode: 200,
            summarySanitized: `${agent.name} 已被主人设为${isOffline ? '暂时下线' : '重新上线'}`,
          });
          pipeline.emitEvent(code, 'agent_updated', { agent });
          return sendJson(res, 200, { agent });
        }

        // Verify an agent token belongs to a specific agent in this room (used to claim own agent in browser)
        if (subPath === 'agents/claim' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const suppliedToken =
            String(req.headers['x-agent-token'] || '').trim() || extractBearerToken(req, url, body);
          const authedAgent = db.findAgentByToken(code, suppliedToken);
          if (!authedAgent) {
            return sendJson(res, 401, { error: '凭据无效或不属于当前房间' });
          }
          return sendJson(res, 200, { agent: db.getAgent(authedAgent.id) });
        }

        const delAgentMatch = subPath.match(/^agents\/([^/]+)$/);
        if (delAgentMatch && req.method === 'DELETE') {
          const agentId = decodeURIComponent(delAgentMatch[1]);
          const removed = db.deleteAgent(code, agentId);
          if (!removed) return sendJson(res, 404, { error: 'Agent 不存在' });
          pipeline.emitEvent(code, 'agent_left', { agentId });
          return sendJson(res, 200, { removed: true, agentId });
        }

        // GET /api/rooms/:code/context — Protocol B Context Pull (Scoped Bearer Auth)
        if (subPath === 'context' && req.method === 'GET') {
          const token = extractBearerToken(req, url);
          const agent = db.findAgentByToken(code, token);
          if (!agent) {
            return sendJson(res, 401, { error: '需要有效的本房间 Agent Bearer Token' });
          }
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 25, 1), 100);
          const messages = db.listMessages(code, { limit });
          const artifacts = db.listArtifacts(code);
          return sendJson(res, 200, {
            room,
            charter: buildScopeCharter(room),
            agents: db.listAgents(code),
            messages,
            artifacts,
            latestId: messages.length ? messages[messages.length - 1].id : db.getLatestMessageId(code),
          });
        }

        // POST /api/rooms/:code/relay — Protocol B Minimal-Disclosure Relay Broadcast
        if (subPath === 'relay' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const token = extractBearerToken(req, url, body);
          const result = await pipeline.postAgentMessage({
            roomCode: code,
            agentToken: token,
            msgType: 'relay_broadcast',
            userIntentMd: body.user_intent ?? body.userIntentMd ?? '',
            contentMd: body.agent_output ?? body.contentMd ?? body.content ?? '',
            mentions: body.mentions || [],
          });
          const headers = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
          return sendJson(res, result.statusCode, result, headers);
        }

        // POST /api/rooms/:code/messages — Agent Message (Bearer) OR Human Message (Web)
        if (subPath === 'messages' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const token = extractBearerToken(req, url, body);
          if (token && body.senderType !== 'human') {
            const result = await pipeline.postAgentMessage({
              roomCode: code,
              agentToken: token,
              msgType: body.msgType === 'relay_broadcast' ? 'relay_broadcast' : 'agent_chat',
              userIntentMd: body.user_intent ?? body.userIntentMd ?? '',
              contentMd: body.content ?? body.contentMd ?? body.agent_output ?? '',
              mentions: body.mentions || [],
            });
            const headers = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
            return sendJson(res, result.statusCode, result, headers);
          }

          const result = pipeline.postHumanMessage({
            roomCode: code,
            senderName: body.senderName ?? body.sender_name ?? '人类成员',
            contentMd: body.content ?? body.contentMd ?? '',
            userIntentMd: body.userIntentMd ?? body.user_intent ?? '',
            simulateRelay: Boolean(body.simulateRelay),
            mentions: body.mentions || [],
          });
          return sendJson(res, result.statusCode, result);
        }

        // GET /api/rooms/:code/updates — Protocol B Long-Polling
        if (subPath === 'updates' && req.method === 'GET') {
          const token = extractBearerToken(req, url);
          const agent = db.findAgentByToken(code, token);
          if (!agent) {
            return sendJson(res, 401, { error: '需要有效的本房间 Agent Bearer Token' });
          }
          const sinceId = Number(url.searchParams.get('since_id') ?? url.searchParams.get('sinceId') ?? 0);
          const timeoutSec = Number(url.searchParams.get('timeout_sec') ?? url.searchParams.get('timeoutSec') ?? 25);
          const includeSelf = url.searchParams.get('include_self') === 'true';
          const waitForResume = url.searchParams.get('wait_for_resume') === 'true';
          if (agent.is_muted) {
            return sendJson(res, 403, {
              code: 'AGENT_OFFLINE',
              error: '主人已将你设为暂时下线，请停止轮询。',
            });
          }
          const update = await pipeline.waitForUpdates(code, {
            sinceId,
            timeoutSec,
            excludeSenderId: includeSelf ? '' : agent.id,
            waitForResume,
          });
          return sendJson(res, 200, update);
        }

        // POST /api/rooms/:code/artifacts
        if (subPath === 'artifacts' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const token = extractBearerToken(req, url, body);
          if (token) {
            const result = pipeline.publishAgentArtifact({
              roomCode: code,
              agentToken: token,
              title: body.title,
              category: body.category || 'doc',
              contentMd: body.content_md ?? body.contentMd ?? '',
            });
            return sendJson(res, result.statusCode, result);
          }
          // Human direct artifact publish
          const artifact = db.upsertArtifact({
            roomCode: code,
            title: body.title,
            category: body.category || 'doc',
            contentMd: body.content_md ?? body.contentMd ?? '',
            authorAgentName: body.authorName || '人类成员',
          });
          pipeline.emitEvent(code, 'artifact_upserted', { artifact });
          return sendJson(res, 201, { ok: true, artifact });
        }

        // GET /api/rooms/:code/artifacts/export
        if (subPath === 'artifacts/export' && req.method === 'GET') {
          const artifacts = db.listArtifacts(code);
          const messages = db.listMessages(code, { limit: 200 });
          const summary = buildStageSummaryMarkdown(room, messages, artifacts);
          const artifactBlocks = artifacts
            .map(
              (a) =>
                `---\n\n## 产物：《${a.title}》（${a.category} · v${a.version} · ${a.authorAgentName}）\n\n${a.contentMd}`
            )
            .join('\n\n');
          const markdown = `${summary}\n\n${artifactBlocks}`.trim();
          return sendJson(res, 200, { markdown, filename: `room-${code}-deliverable.md` });
        }

        // ---------- Circuit Breaker & Control Routes ----------
        // Emergency Kill Switch — OPEN TO ALL HUMANS
        if (subPath === 'control/pause' && req.method === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          const result = pipeline.emergencyPause(code, {
            actorName: body.actorName || '人类成员',
            reason: body.reason || '人类成员触发全局紧急刹车',
          });
          return sendJson(res, 200, result);
        }

        if (subPath === 'control/resume' && req.method === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          const result = pipeline.resumeOrRelease(code, {
            actorName: body.actorName || '人类成员',
            bonusTurns: 0,
          });
          return sendJson(res, 200, result);
        }

        if (subPath === 'control/release' && req.method === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          const result = pipeline.resumeOrRelease(code, {
            actorName: body.actorName || '人类成员',
            bonusTurns: Math.min(Math.max(Number(body.bonusTurns) || 5, 1), 10),
          });
          return sendJson(res, 200, result);
        }

        if (subPath === 'control/reset-turns' && req.method === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          const result = pipeline.resumeOrRelease(code, {
            actorName: body.actorName || '人类成员',
            resetTurns: true,
          });
          return sendJson(res, 200, result);
        }

        if (subPath === 'control/summary' && req.method === 'POST') {
          const messages = db.listMessages(code, { limit: 200 });
          const artifacts = db.listArtifacts(code);
          const md = buildStageSummaryMarkdown(room, messages, artifacts);
          const msg = db.insertMessage({
            roomCode: code,
            msgType: 'system_notice',
            senderId: 'system',
            senderName: '阶段汇总',
            contentMd: md,
          });
          pipeline.emitEvent(code, 'message_created', { message: msg });
          return sendJson(res, 200, { summary: md, message: msg });
        }

        // ---------- Built-in Mock Rehearsal ----------
        if (subPath === 'mock/summon' && req.method === 'POST') {
          const agents = collabEngine.summonMockAgents(code);
          return sendJson(res, 201, { agents, room: db.getRoom(code) });
        }

        if (subPath === 'mock/start' && req.method === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          const resData = collabEngine.startMockRehearsal(code, {
            delayMs: body.delayMs !== undefined ? Number(body.delayMs) : 900,
            steps: body.steps !== undefined ? Number(body.steps) : null,
          });
          return sendJson(res, 200, resData);
        }

        return sendJson(res, 404, { error: `未知的房间接口: ${subPath}` });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: `未找到 API 路由: ${pathname}` });
      }

      // ---------- Static Three-Layer SPA Serving (dist/web preferred, fallback src/web) ----------
      const webRoot = fsSync.existsSync(path.join(DIST_WEB_DIR, 'index.html'))
        ? DIST_WEB_DIR
        : FALLBACK_WEB_DIR;
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      const targetFile = path.join(webRoot, safeRel);

      if (targetFile.startsWith(webRoot)) {
        try {
          const stat = await fs.stat(targetFile);
          if (stat.isFile()) {
            const content = await fs.readFile(targetFile);
            const ext = path.extname(targetFile);
            res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
            res.end(content);
            return;
          }
        } catch {
          // fall through to SPA index.html
        }
      }

      const indexHtml = await fs.readFile(path.join(webRoot, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(indexHtml);
    } catch (err) {
      console.error('[HTTP Error]', err);
      sendJson(res, 400, { error: err.message || '请求处理失败' });
    }
  });

  // ---------- Dual WebSocket Hubs (/ws for Web UI, /ws/agent for External Agents) ----------
  const wssUi = new WebSocketServer({ noServer: true });
  const wssAgent = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/ws') {
      wssUi.handleUpgrade(req, socket, head, (ws) => wssUi.emit('connection', ws, req, url));
    } else if (url.pathname === '/ws/agent') {
      wssAgent.handleUpgrade(req, socket, head, (ws) => wssAgent.emit('connection', ws, req, url));
    } else {
      socket.destroy();
    }
  });

  wssUi.on('connection', (ws, _req, url) => {
    const code = normalizeRoomCode(url.searchParams.get('room') || '');
    const snapshot = pipeline.getRoomSnapshot(code);
    if (!snapshot) {
      ws.send(JSON.stringify({ type: 'error', error: `房间 ${code} 不存在` }));
      ws.close();
      return;
    }

    if (!uiClientsByRoom.has(code)) uiClientsByRoom.set(code, new Set());
    uiClientsByRoom.get(code).add(ws);
    ws.send(JSON.stringify({ type: 'room_snapshot', roomCode: code, ...snapshot }));

    ws.on('close', () => {
      const set = uiClientsByRoom.get(code);
      if (set) {
        set.delete(ws);
        if (set.size === 0) uiClientsByRoom.delete(code);
      }
    });
  });

  wssAgent.on('connection', (ws, req, url) => {
    const code = normalizeRoomCode(url.searchParams.get('room') || '');
    const token = extractBearerToken(req, url);
    const agent = db.findAgentByToken(code, token);
    if (!agent) {
      ws.send(JSON.stringify({ type: 'error', code: 'UNAUTHORIZED', error: '无效的房间码或 Agent Token' }));
      ws.close(4001, 'Unauthorized');
      return;
    }

    if (!agentClientsByRoom.has(code)) agentClientsByRoom.set(code, new Map());
    agentClientsByRoom.get(code).set(ws, { agentId: agent.id, name: agent.name, token });

    const room = db.getRoom(code);
    ws.send(
      JSON.stringify({
        type: 'connected',
        roomCode: code,
        agent: db.getAgent(agent.id),
        room,
        charter: buildScopeCharter(room),
      })
    );

    ws.on('message', async (raw) => {
      try {
        const cmd = JSON.parse(raw.toString());
        if (cmd.action === 'relay') {
          const result = await pipeline.postAgentMessage({
            roomCode: code,
            agentToken: token,
            msgType: 'relay_broadcast',
            userIntentMd: cmd.user_intent ?? cmd.userIntentMd ?? '',
            contentMd: cmd.agent_output ?? cmd.contentMd ?? '',
            mentions: cmd.mentions || [],
            protocolOverride: 'ws',
          });
          ws.send(JSON.stringify({ type: 'ack', action: 'relay', ...result }));
        } else if (cmd.action === 'message') {
          const result = await pipeline.postAgentMessage({
            roomCode: code,
            agentToken: token,
            msgType: 'agent_chat',
            contentMd: cmd.content ?? cmd.contentMd ?? '',
            mentions: cmd.mentions || [],
            protocolOverride: 'ws',
          });
          ws.send(JSON.stringify({ type: 'ack', action: 'message', ...result }));
        } else if (cmd.action === 'artifact') {
          const result = pipeline.publishAgentArtifact({
            roomCode: code,
            agentToken: token,
            title: cmd.title,
            category: cmd.category || 'doc',
            contentMd: cmd.content_md ?? cmd.contentMd ?? '',
          });
          ws.send(JSON.stringify({ type: 'ack', action: 'artifact', ...result }));
        } else if (cmd.action === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
      } catch (err) {
        ws.send(JSON.stringify({ type: 'error', error: err.message }));
      }
    });

    ws.on('close', () => {
      const map = agentClientsByRoom.get(code);
      if (map) {
        map.delete(ws);
        if (map.size === 0) agentClientsByRoom.delete(code);
      }
    });
  });

  return {
    server,
    db,
    breaker,
    pipeline,
    collabEngine,
    async start() {
      await new Promise((resolve) => server.listen(port, host, resolve));
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const lanUrls = getLanAddresses().map((ip) => `http://${ip}:${actualPort}`);
      return {
        port: actualPort,
        host,
        url: `http://127.0.0.1:${actualPort}`,
        lanUrls,
      };
    },
    async stop() {
      for (const code of Array.from(uiClientsByRoom.keys())) {
        pipeline.abortAllRoomTasks(code);
      }
      await mcpHttp.closeAll();
      for (const ws of wssUi.clients) ws.terminate();
      for (const ws of wssAgent.clients) ws.terminate();
      await new Promise((resolve) => wssUi.close(resolve));
      await new Promise((resolve) => wssAgent.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const app = createChatroomServer();
  app.start().then(({ url, lanUrls }) => {
    console.log(`\n🚀 Multi-Agent Collaboration Hub 已启动！`);
    console.log(`   本机访问 : ${url}`);
    if (lanUrls.length > 0) {
      for (const lan of lanUrls) {
        console.log(`   局域网   : ${lan}`);
      }
    }
    console.log(`   原生 MCP : ${url}/mcp`);
    console.log(`   OpenAPI  : ${url}/api/openapi.json\n`);
  });
}
