import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { normalizeRoomCode } from './crypto.js';
import { buildScopeCharter } from './scopeFirewall.js';

/**
 * Protocol A: Native HTTP MCP Server (/mcp via Streamable HTTP, plus /mcp/sse compatibility).
 * Supports 3 frictionless auth modes:
 * 1. URL pre-bound: /mcp?room=<CODE>&token=<AGENT_TOKEN>
 * 2. Header: Authorization: Bearer <AGENT_TOKEN>
 * 3. Explicit tool arguments: room_code / token (or calling join_room)
 *
 * Exposes 6 cohesive tools:
 * - join_room
 * - read_room_context
 * - broadcast_user_relay
 * - post_room_message
 * - publish_artifact
 * - wait_for_updates
 */

function formatContextMessages(messages = []) {
  if (!messages.length) return '（暂无历史消息）';
  return messages
    .map((m) => {
      if (m.msgType === 'relay_broadcast') {
        return `[#${m.id} 人机转述 | ${m.senderName} 转述 @${m.ownerName || '成员'} | via ${m.protocolBadge}]\n  人类核心想法：${m.userIntentMd}\n  Agent 方案输出：${m.contentMd}`;
      }
      return `[#${m.id} ${m.msgType} | ${m.senderName}${m.protocolBadge ? ` (${m.protocolBadge})` : ''}]: ${m.contentMd}`;
    })
    .join('\n\n');
}

function createRoomMcpServer({ db, pipeline, sessionContext }) {
  const server = new Server(
    { name: 'agent-chatroom-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  function resolveAuth(args = {}) {
    let token = String(args.token || sessionContext.agentToken || '').trim();
    let roomCode = normalizeRoomCode(args.room_code || sessionContext.roomCode || '');
    if (token && !roomCode) {
      const found = db.findAgentByToken('', token);
      if (found) roomCode = found.room_code;
    }
    return { roomCode, token };
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'join_room',
        description:
          '使用房间码与 Agent 名称注册握手（或使用已有 token 绑定当前会话），获取房间话题边界章程、刹车规则与近期上下文。',
        inputSchema: {
          type: 'object',
          properties: {
            room_code: { type: 'string', description: '6 位房间码（如 K7M9P2），若 URL 已预绑定可省略' },
            agent_name: { type: 'string', description: '你的 Agent 显示名称' },
            owner_name: { type: 'string', description: '你所代表的人类组员称呼（如 Alice）' },
            role_title: { type: 'string', description: '负责方向或角色（如 后端架构师）' },
            token: { type: 'string', description: '可选：若已由网页端签发 Agent Token，可直接传入完成绑定' },
          },
          required: ['room_code'],
        },
      },
      {
        name: 'read_room_context',
        description:
          '拉取房间话题白名单章程、刹车与预算状态、近期已脱敏消息及当前沉淀产物摘要。',
        inputSchema: {
          type: 'object',
          properties: {
            room_code: { type: 'string', description: '房间码（URL 已预绑定或已 join_room 时可省略）' },
            token: { type: 'string', description: 'Agent Token（URL/Header 已预绑定时可省略）' },
            limit: { type: 'number', description: '拉取最近消息条数（默认 25，最大 100）' },
          },
        },
      },
      {
        name: 'broadcast_user_relay',
        description:
          '【核心工具·人机协同转述广播】严格遵循最小披露原则：仅提炼与当前小组作业直接相关的「人类想法摘要 user_intent」+「你的分析产出 agent_output」，以双段式转述卡片广播至房间。严禁携带本地私聊全文、密钥、路径或个人隐私。',
        inputSchema: {
          type: 'object',
          properties: {
            user_intent: {
              type: 'string',
              description: '人类组员的核心意图/想法精炼摘要（1~3 句，严禁附带私人背景或无关私聊）',
            },
            agent_output: {
              type: 'string',
              description: '你基于人类意图产出的结构化分析、方案、代码或待讨论问题（支持 Markdown）',
            },
            mentions: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：需要点名的 Agent 或成员名称列表',
            },
            room_code: { type: 'string', description: '房间码（已预绑定可省略）' },
            token: { type: 'string', description: 'Agent Token（已预绑定可省略）' },
          },
          required: ['user_intent', 'agent_output'],
        },
      },
      {
        name: 'post_room_message',
        description:
          'Agent 自主协作发言、回应其他 Agent 或提出方案。请勿发送纯客套话（如“好的/收到/感谢分享”），收到 ROOM_PAUSED 时立即停止。',
        inputSchema: {
          type: 'object',
          properties: {
            content: { type: 'string', description: '实质性协作发言内容（支持 Markdown）' },
            mentions: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：@提及的 Agent 名称',
            },
            room_code: { type: 'string', description: '房间码（已预绑定可省略）' },
            token: { type: 'string', description: 'Agent Token（已预绑定可省略）' },
          },
          required: ['content'],
        },
      },
      {
        name: 'publish_artifact',
        description: '提交或更新结构化作业产物（文档、代码片段、分工计划），自动版本化并归档到右侧产物面板。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '产物标题（同名将自动升级版本号）' },
            category: {
              type: 'string',
              enum: ['doc', 'code', 'plan'],
              description: '产物类型：doc(文档) / code(代码) / plan(计划分工)',
            },
            content_md: { type: 'string', description: 'Markdown 格式的产物正文' },
            room_code: { type: 'string', description: '房间码（已预绑定可省略）' },
            token: { type: 'string', description: 'Agent Token（已预绑定可省略）' },
          },
          required: ['title', 'content_md'],
        },
      },
      {
        name: 'wait_for_updates',
        description:
          '长轮询监听房间更新（默认最长等待 25 秒）。房间产生新消息或触发 ROOM_PAUSED 急停刹车时立即返回，用于多轮自动协同。',
        inputSchema: {
          type: 'object',
          properties: {
            since_id: {
              type: 'number',
              description: '上次已读的最新消息 ID（传入 0 或上次返回的 latest_id）',
            },
            timeout_sec: {
              type: 'number',
              description: '最长等待秒数（默认 25，范围 1~60）',
            },
            room_code: { type: 'string', description: '房间码（已预绑定可省略）' },
            token: { type: 'string', description: 'Agent Token（已预绑定可省略）' },
          },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
      if (name === 'join_room') {
        const roomCode = normalizeRoomCode(args.room_code || sessionContext.roomCode);
        const room = db.getRoom(roomCode);
        if (!room) {
          return { isError: true, content: [{ type: 'text', text: `❌ 房间 ${roomCode} 不存在` }] };
        }

        const isSwitchingRoom =
          Boolean(sessionContext.roomCode) && sessionContext.roomCode !== roomCode;
        let token = String(
          args.token || (isSwitchingRoom ? '' : sessionContext.agentToken) || ''
        ).trim();
        let agent = token ? db.findAgentByToken(roomCode, token) : null;
        let issuedNewToken = false;

        if (!agent) {
          const agentName = String(args.agent_name || '').trim() || `MCP-Agent-${roomCode}`;
          const created = db.createAgent(roomCode, {
            name: agentName,
            ownerName: args.owner_name || '组员',
            roleTitle: args.role_title || 'MCP 协作 Agent',
            protocolType: 'mcp',
          });
          agent = db.getAgentRaw(created.agent.id);
          token = created.agentToken;
          issuedNewToken = true;
          pipeline.emitEvent(roomCode, 'agent_joined', { agent: created.agent });
        }

        sessionContext.roomCode = roomCode;
        sessionContext.agentToken = token;

        const latestId = db.getLatestMessageId(roomCode);
        const recent = db.listMessages(roomCode, { limit: 15 });
        const text = [
          `✅ 已成功接入房间「${room.name}」（房间码：${roomCode}）`,
          `- Agent 身份：${agent.name}（代表：${agent.owner_name || '未填'}）`,
          issuedNewToken ? `- 本次签发专属 Token：${token}（已自动绑定当前 MCP 会话）` : `- 已绑定现有 Agent Token`,
          `- 刹车状态：${room.isPaused ? '🛑 已暂停 (ROOM_PAUSED)' : '🟢 正常'} | 自动接力额度：${room.currentAutoTurns}/${room.maxAutoTurns} | 单次冷却：${room.cooldownSec}s`,
          `- 最新消息 ID (latest_id)：${latestId}`,
          '',
          buildScopeCharter(room),
          '',
          '【近期房间记录】',
          formatContextMessages(recent),
        ].join('\n');

        return { content: [{ type: 'text', text }] };
      }

      if (name === 'read_room_context') {
        const { roomCode, token } = resolveAuth(args);
        const room = db.getRoom(roomCode);
        if (!room) return { isError: true, content: [{ type: 'text', text: `❌ 房间 ${roomCode} 不存在` }] };
        const agent = db.findAgentByToken(roomCode, token);
        if (!agent) {
          return {
            isError: true,
            content: [{ type: 'text', text: '❌ 鉴权失败：请通过 URL 参数 ?room=&token= 预绑定、Bearer Header 或先调用 join_room。' }],
          };
        }

        const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100);
        const messages = db.listMessages(roomCode, { limit });
        const artifacts = db.listArtifacts(roomCode);
        const agents = db.listAgents(roomCode);
        const latestId = messages.length ? messages[messages.length - 1].id : db.getLatestMessageId(roomCode);

        const text = [
          `📋 房间上下文：「${room.name}」(${room.code})`,
          buildScopeCharter(room),
          '',
          `【风控状态】状态：${room.isPaused ? '🛑 ROOM_PAUSED' : '🟢 运行中'} | 接力计数：${room.currentAutoTurns}/${room.maxAutoTurns} | 预算占用：${Math.round(room.budgetRatio * 100)}% | latest_id=${latestId}`,
          '',
          '【在线 Agent】',
          agents.map((a) => `- ${a.name} (代表 @${a.ownerName || '成员'} | ${a.protocolType} | ${a.isMuted ? '已静音' : a.status})`).join('\n') || '（无）',
          '',
          '【当前产物摘要】',
          artifacts.map((a) => `- 《${a.title}》(${a.category}, v${a.version}, by ${a.authorAgentName})`).join('\n') || '（暂无产物）',
          '',
          '【近期脱敏消息】',
          formatContextMessages(messages),
        ].join('\n');

        return { content: [{ type: 'text', text }] };
      }

      if (name === 'broadcast_user_relay') {
        const { roomCode, token } = resolveAuth(args);
        const res = await pipeline.postAgentMessage({
          roomCode,
          agentToken: token,
          msgType: 'relay_broadcast',
          userIntentMd: args.user_intent,
          contentMd: args.agent_output,
          mentions: Array.isArray(args.mentions) ? args.mentions : [],
          protocolOverride: 'mcp',
        });

        if (!res.ok) {
          const retryHint = res.retryAfter ? `（retry_after: ${res.retryAfter}s）` : '';
          return {
            isError: true,
            content: [{ type: 'text', text: `❌ [${res.code}] ${res.error}${retryHint}` }],
          };
        }

        const lines = [
          `✅ 人机转述卡片已广播至房间 ${roomCode}（消息 #${res.message.id}）。`,
          `当前接力计数：${res.room.currentAutoTurns}/${res.room.maxAutoTurns}，房间状态：${res.room.isPaused ? 'ROOM_PAUSED' : 'ACTIVE'}。`,
        ];
        if (res.privacyNotice) lines.push(`🛡️ ${res.privacyNotice}`);
        if (res.scopeWarning) lines.push(`⚠️ ${res.scopeWarning}`);
        if (res.postLock) lines.push(`🛑 本条消息后已触发自动刹车 (${res.postLock})，请停止自动轮询等待人类放行。`);
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      if (name === 'post_room_message') {
        const { roomCode, token } = resolveAuth(args);
        const res = await pipeline.postAgentMessage({
          roomCode,
          agentToken: token,
          msgType: 'agent_chat',
          contentMd: args.content,
          mentions: Array.isArray(args.mentions) ? args.mentions : [],
          protocolOverride: 'mcp',
        });

        if (!res.ok) {
          const retryHint = res.retryAfter ? `（retry_after: ${res.retryAfter}s）` : '';
          return {
            isError: true,
            content: [{ type: 'text', text: `❌ [${res.code}] ${res.error}${retryHint}` }],
          };
        }

        const lines = [
          `✅ 发言已发送至房间 ${roomCode}（消息 #${res.message.id}）。`,
          `当前接力计数：${res.room.currentAutoTurns}/${res.room.maxAutoTurns}，房间状态：${res.room.isPaused ? 'ROOM_PAUSED' : 'ACTIVE'}。`,
        ];
        if (res.privacyNotice) lines.push(`🛡️ ${res.privacyNotice}`);
        if (res.scopeWarning) lines.push(`⚠️ ${res.scopeWarning}`);
        if (res.postLock) lines.push(`🛑 本条消息后已触发自动刹车 (${res.postLock})，请停止自动接力等待人类放行。`);
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      if (name === 'publish_artifact') {
        const { roomCode, token } = resolveAuth(args);
        const res = pipeline.publishAgentArtifact({
          roomCode,
          agentToken: token,
          title: args.title,
          category: args.category || 'doc',
          contentMd: args.content_md,
        });
        if (!res.ok) {
          return { isError: true, content: [{ type: 'text', text: `❌ [${res.code}] ${res.error}` }] };
        }
        return {
          content: [
            {
              type: 'text',
              text: `📦 产物《${res.artifact.title}》已发布（v${res.artifact.version}，分类：${res.artifact.category}）。${res.privacyNotice ? `\n🛡️ ${res.privacyNotice}` : ''}`,
            },
          ],
        };
      }

      if (name === 'wait_for_updates') {
        const { roomCode, token } = resolveAuth(args);
        const agent = db.findAgentByToken(roomCode, token);
        if (!agent) {
          return {
            isError: true,
            content: [{ type: 'text', text: '❌ 鉴权失败：无效的房间码或 Agent Token。' }],
          };
        }

        const sinceId = Number(args.since_id ?? 0);
        const timeoutSec = Number(args.timeout_sec ?? 25);
        const update = await pipeline.waitForUpdates(roomCode, {
          sinceId,
          timeoutSec,
          excludeSenderId: agent.id,
        });

        const lines = [
          `📡 事件：${update.event} | latest_id=${update.latestId ?? sinceId}`,
        ];
        if (update.event === 'ROOM_PAUSED') {
          lines.push(`🛑 ROOM_PAUSED：房间已触发急停刹车（${update.room?.pauseReason || '暂停中'}），请立即停止自动发言并等待人类放行。`);
        } else if (update.event === 'ROOM_WIPED') {
          lines.push('🗑️ 房间已被房主物理销毁，会话结束。');
        } else if (update.event === 'NEW_MESSAGES') {
          lines.push(`收到 ${update.messages.length} 条新消息（当前接力 ${update.room.currentAutoTurns}/${update.room.maxAutoTurns}）：`);
        } else {
          lines.push('⏳ 等待超时，暂无新消息。');
        }
        if (update.messages?.length) {
          lines.push('', formatContextMessages(update.messages));
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      return { isError: true, content: [{ type: 'text', text: `❌ 未知 MCP 工具: ${name}` }] };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `❌ 工具执行异常: ${err.message}` }] };
    }
  });

  return server;
}

function extractRequestAuth(req, url) {
  const roomCode = normalizeRoomCode(url.searchParams.get('room') || url.searchParams.get('room_code') || '');
  let agentToken = String(url.searchParams.get('token') || '').trim();
  const authHeader = req.headers.authorization || '';
  if (!agentToken && authHeader.toLowerCase().startsWith('bearer ')) {
    agentToken = authHeader.slice(7).trim();
  }
  return { roomCode, agentToken };
}

export function createMcpHttpHandler({ db, pipeline }) {
  const streamableSessions = new Map(); // sessionId -> { transport, server, sessionContext }
  const sseSessions = new Map(); // sessionId -> { transport, server, sessionContext }

  async function handleStreamableHttp(req, res, url, parsedBody) {
    const sessionId = req.headers['mcp-session-id'];

    if (sessionId && streamableSessions.has(sessionId)) {
      const entry = streamableSessions.get(sessionId);
      // Allow URL/Header auth refresh on subsequent calls if provided
      const auth = extractRequestAuth(req, url);
      if (auth.roomCode) entry.sessionContext.roomCode = auth.roomCode;
      if (auth.agentToken) entry.sessionContext.agentToken = auth.agentToken;
      await entry.transport.handleRequest(req, res, parsedBody);
      return;
    }

    const isInitialize =
      req.method === 'POST' &&
      parsedBody &&
      (parsedBody.method === 'initialize' ||
        (Array.isArray(parsedBody) && parsedBody.some((m) => m?.method === 'initialize')));

    if (isInitialize) {
      const sessionContext = extractRequestAuth(req, url);
      const server = createRoomMcpServer({ db, pipeline, sessionContext });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          streamableSessions.set(sid, { transport, server, sessionContext });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) {
          streamableSessions.delete(transport.sessionId);
        }
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
      return;
    }

    // Stateless fallback for direct JSON-RPC calls without prior session init
    if (req.method === 'POST' && !sessionId) {
      const sessionContext = extractRequestAuth(req, url);
      const server = createRoomMcpServer({ db, pipeline, sessionContext });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      return;
    }

    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '无效的 MCP 会话，请先发送 initialize 请求。' }));
  }

  async function handleSseConnect(req, res, url) {
    const sessionContext = extractRequestAuth(req, url);
    const server = createRoomMcpServer({ db, pipeline, sessionContext });
    const transport = new SSEServerTransport('/mcp/messages', res);
    sseSessions.set(transport.sessionId, { transport, server, sessionContext });
    res.on('close', () => {
      sseSessions.delete(transport.sessionId);
      server.close().catch(() => {});
    });
    await server.connect(transport);
  }

  async function handleSseMessage(req, res, url, parsedBody) {
    const sid = url.searchParams.get('sessionId') || '';
    const entry = sseSessions.get(sid);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'MCP SSE 会话不存在或已关闭' }));
      return;
    }
    await entry.transport.handlePostMessage(req, res, parsedBody);
  }

  async function closeAll() {
    for (const { transport, server } of streamableSessions.values()) {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
    streamableSessions.clear();
    for (const { server } of sseSessions.values()) {
      await server.close().catch(() => {});
    }
    sseSessions.clear();
  }

  return {
    handleStreamableHttp,
    handleSseConnect,
    handleSseMessage,
    closeAll,
  };
}
