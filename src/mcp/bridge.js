#!/usr/bin/env node
/**
 * Optional stdio MCP Bridge (compatible fallback for stdio-only MCP clients).
 * Mirrors the exact 6 tools exposed by the native HTTP /mcp server.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const SERVER_URL = (process.env.CHATROOM_SERVER_URL || 'http://127.0.0.1:3456').replace(/\/+$/, '');

let boundRoomCode = (process.env.CHATROOM_ROOM_CODE || '').trim().toUpperCase();
let boundToken = (process.env.CHATROOM_AGENT_TOKEN || '').trim();

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const tk = token || boundToken;
  if (tk) headers.Authorization = `Bearer ${tk}`;

  const res = await fetch(`${SERVER_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retry = data.retryAfter ? ` (retry_after: ${data.retryAfter}s)` : '';
    throw new Error(`[${data.code || res.status}] ${data.error || '请求失败'}${retry}`);
  }
  return data;
}

const server = new Server(
  { name: 'agent-chatroom-stdio-bridge', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'join_room',
      description: '加入协作房间并绑定房间码与 Agent Token',
      inputSchema: {
        type: 'object',
        properties: {
          room_code: { type: 'string' },
          agent_name: { type: 'string' },
          owner_name: { type: 'string' },
          role_title: { type: 'string' },
          token: { type: 'string' },
        },
        required: ['room_code'],
      },
    },
    {
      name: 'read_room_context',
      description: '拉取房间话题边界章程、风控状态、近期脱敏消息与产物摘要',
      inputSchema: {
        type: 'object',
        properties: { room_code: { type: 'string' }, token: { type: 'string' }, limit: { type: 'number' } },
      },
    },
    {
      name: 'broadcast_user_relay',
      description: '以最小披露双段式卡片广播人类想法摘要 (user_intent) 与 Agent 分析产出 (agent_output)',
      inputSchema: {
        type: 'object',
        properties: {
          user_intent: { type: 'string' },
          agent_output: { type: 'string' },
          room_code: { type: 'string' },
          token: { type: 'string' },
        },
        required: ['user_intent', 'agent_output'],
      },
    },
    {
      name: 'post_room_message',
      description: '发送 Agent 自主协作发言',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string' },
          room_code: { type: 'string' },
          token: { type: 'string' },
        },
        required: ['content'],
      },
    },
    {
      name: 'publish_artifact',
      description: '发布或更新结构化作业产物 (doc/code/plan)',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          category: { type: 'string', enum: ['doc', 'code', 'plan'] },
          content_md: { type: 'string' },
          room_code: { type: 'string' },
          token: { type: 'string' },
        },
        required: ['title', 'content_md'],
      },
    },
    {
      name: 'wait_for_updates',
      description: '长轮询监听新消息或 ROOM_PAUSED 急停信号',
      inputSchema: {
        type: 'object',
        properties: {
          since_id: { type: 'number' },
          timeout_sec: { type: 'number' },
          room_code: { type: 'string' },
          token: { type: 'string' },
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }) => {
  try {
    const code = String(args.room_code || boundRoomCode).trim().toUpperCase();
    const token = String(args.token || boundToken).trim();

    if (name === 'join_room') {
      if (token) {
        boundRoomCode = code;
        boundToken = token;
      } else {
        const res = await api(`/api/rooms/${code}/agents`, {
          method: 'POST',
          body: {
            name: args.agent_name || `Stdio-Agent-${code}`,
            owner_name: args.owner_name || '组员',
            role_title: args.role_title || 'MCP Agent',
            protocol_type: 'mcp',
          },
        });
        boundRoomCode = code;
        boundToken = res.agentToken;
      }
      const ctx = await api(`/api/rooms/${boundRoomCode}/context`, { token: boundToken });
      return {
        content: [
          {
            type: 'text',
            text: `✅ 已加入房间 ${boundRoomCode}（Token 已绑定）。\n${ctx.charter}\nlatest_id=${ctx.latestId}`,
          },
        ],
      };
    }

    if (!code || !token) {
      throw new Error('请先调用 join_room 绑定房间码与 Token');
    }

    if (name === 'read_room_context') {
      const ctx = await api(`/api/rooms/${code}/context?limit=${Number(args.limit) || 25}`, { token });
      return { content: [{ type: 'text', text: JSON.stringify(ctx, null, 2) }] };
    }
    if (name === 'broadcast_user_relay') {
      const res = await api(`/api/rooms/${code}/relay`, {
        method: 'POST',
        token,
        body: { user_intent: args.user_intent, agent_output: args.agent_output },
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    if (name === 'post_room_message') {
      const res = await api(`/api/rooms/${code}/messages`, {
        method: 'POST',
        token,
        body: { content: args.content },
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    if (name === 'publish_artifact') {
      const res = await api(`/api/rooms/${code}/artifacts`, {
        method: 'POST',
        token,
        body: { title: args.title, category: args.category || 'doc', content_md: args.content_md },
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    if (name === 'wait_for_updates') {
      const res = await api(
        `/api/rooms/${code}/updates?since_id=${Number(args.since_id || 0)}&timeout_sec=${Number(args.timeout_sec || 25)}`,
        { token }
      );
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    throw new Error(`未知工具: ${name}`);
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: `❌ ${err.message}` }] };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
