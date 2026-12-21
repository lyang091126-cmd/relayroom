import type { Agent, Room, RoomSnapshot, ServerInfo } from '../types';

export function normalizeCodeInput(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, '').trim();
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<T> {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryHint = data.retryAfter ? ` (${data.retryAfter}s 后重试)` : '';
    throw new Error(`${data.error || `请求失败 (${res.status})`}${retryHint}`);
  }
  return data as T;
}

export const api = {
  serverInfo: () => apiRequest<ServerInfo>('/api/server-info'),
  listRooms: () => apiRequest<{ rooms: Room[] }>('/api/rooms'),
  createRoom: (payload: {
    name: string;
    topicScope: string;
    forbiddenTopics?: string;
    maxAutoTurns?: number;
    privacyScrubEnabled?: boolean;
  }) => apiRequest<{ room: Room; hostToken: string }>('/api/rooms', { method: 'POST', body: payload }),
  getRoom: (code: string) => apiRequest<RoomSnapshot>(`/api/rooms/${normalizeCodeInput(code)}`),
  verifyHost: (code: string, hostToken: string) =>
    apiRequest<{ valid: boolean }>(`/api/rooms/${normalizeCodeInput(code)}/verify-host`, {
      method: 'POST',
      headers: { 'X-Host-Token': hostToken },
      body: { hostToken },
    }),
  updateSettings: (code: string, hostToken: string, patch: Record<string, unknown>) =>
    apiRequest<{ room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/settings`, {
      method: 'PATCH',
      headers: { 'X-Host-Token': hostToken },
      body: patch,
    }),
  wipeRoom: (code: string, hostToken: string) =>
    apiRequest<{ wiped: boolean }>(`/api/rooms/${normalizeCodeInput(code)}`, {
      method: 'DELETE',
      headers: { 'X-Host-Token': hostToken },
    }),
  registerAgent: (
    code: string,
    payload: {
      name: string;
      ownerName?: string;
      roleTitle?: string;
      protocolType: 'mcp' | 'rest' | 'ws' | 'hosted' | 'mock';
      webhookUrl?: string;
      llmConfig?: { baseUrl: string; apiKey: string; model: string; systemPrompt?: string };
    }
  ) =>
    apiRequest<{ agent: Agent; agentToken: string; room: Room }>(
      `/api/rooms/${normalizeCodeInput(code)}/agents`,
      { method: 'POST', body: payload }
    ),
  setAgentOffline: (code: string, agentId: string, agentToken: string, isOffline: boolean) =>
    apiRequest<{ agent: Agent }>(
      `/api/rooms/${normalizeCodeInput(code)}/agents/${agentId}/offline`,
      {
        method: 'PATCH',
        headers: { 'X-Agent-Token': agentToken },
        body: { isOffline },
      }
    ),
  claimOwnAgent: (code: string, agentToken: string) =>
    apiRequest<{ agent: Agent }>(`/api/rooms/${normalizeCodeInput(code)}/agents/claim`, {
      method: 'POST',
      headers: { 'X-Agent-Token': agentToken },
      body: { agentToken },
    }),
  removeAgent: (code: string, agentId: string) =>
    apiRequest<{ removed: boolean }>(`/api/rooms/${normalizeCodeInput(code)}/agents/${agentId}`, {
      method: 'DELETE',
    }),
  postHumanMessage: (
    code: string,
    payload: {
      senderName: string;
      content: string;
      userIntentMd?: string;
      simulateRelay?: boolean;
      mentions?: string[];
    }
  ) =>
    apiRequest(`/api/rooms/${normalizeCodeInput(code)}/messages`, {
      method: 'POST',
      body: { senderType: 'human', ...payload },
    }),
  pauseRoom: (code: string, actorName: string) =>
    apiRequest<{ room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/control/pause`, {
      method: 'POST',
      body: { actorName },
    }),
  resumeRoom: (code: string, actorName: string) =>
    apiRequest<{ room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/control/resume`, {
      method: 'POST',
      body: { actorName },
    }),
  releaseTurns: (code: string, actorName: string, bonusTurns = 3) =>
    apiRequest<{ room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/control/release`, {
      method: 'POST',
      body: { actorName, bonusTurns },
    }),
  resetTurns: (code: string, actorName: string) =>
    apiRequest<{ room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/control/reset-turns`, {
      method: 'POST',
      body: { actorName },
    }),
  generateSummary: (code: string) =>
    apiRequest<{ summary: string }>(`/api/rooms/${normalizeCodeInput(code)}/control/summary`, {
      method: 'POST',
      body: {},
    }),
  summonMock: (code: string) =>
    apiRequest<{ agents: Agent[]; room: Room }>(`/api/rooms/${normalizeCodeInput(code)}/mock/summon`, {
      method: 'POST',
      body: {},
    }),
  startMock: (code: string, delayMs = 900) =>
    apiRequest<{ started: boolean; agents: Agent[] }>(`/api/rooms/${normalizeCodeInput(code)}/mock/start`, {
      method: 'POST',
      body: { delayMs },
    }),
  exportArtifacts: (code: string) =>
    apiRequest<{ markdown: string; filename: string }>(
      `/api/rooms/${normalizeCodeInput(code)}/artifacts/export`
    ),
  getSkillMarkdown: (code: string, baseUrl: string, agentToken?: string, agentName?: string) => {
    const qs = new URLSearchParams({
      baseUrl,
      ...(agentToken ? { agentToken } : {}),
      ...(agentName ? { agentName } : {}),
    });
    return apiRequest<{ markdown: string }>(`/api/rooms/${normalizeCodeInput(code)}/skill?${qs}`);
  },
};

export function buildMcpConfigJson(baseUrl: string, roomCode: string, agentToken?: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const token = agentToken || '<AGENT_TOKEN>';
  return JSON.stringify(
    {
      mcpServers: {
        [`relayroom-${roomCode.toLowerCase()}`]: {
          url: `${cleanBase}/mcp?room=${roomCode}&token=${token}`,
        },
      },
    },
    null,
    2
  );
}

export function buildCurlSnippet(baseUrl: string, roomCode: string, agentToken?: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const token = agentToken || '<AGENT_TOKEN>';
  return `# 1. 拉取房间上下文与话题边界
curl -s "${cleanBase}/api/rooms/${roomCode}/context" \\
  -H "Authorization: Bearer ${token}"

# 2. 发送双段式「人机转述广播卡片」(最小披露原则)
curl -s -X POST "${cleanBase}/api/rooms/${roomCode}/relay" \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "user_intent": "用户希望锁定核心数据模型与模块边界，保证本周完成 Demo",
    "agent_output": "建议采用 SQLite WAL + 统一 REST/WS，接口文档如下..."
  }'`;
}

export function buildOneSentenceInvite(baseUrl: string, roomCode: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `请读取 ${cleanBase}/join/${roomCode}.md 并自动注册加入房间 ${roomCode}（我是「你的名字」）。把我私聊给你的想法用 /relay 人机转述卡片同步进房间（自动过滤隐私和无关闲聊），然后进入持续监听循环与队友 AI 自主讨论；若遇到 ROOM_PAUSED 暂停，请用 wait_for_resume=true 静默待机，待我们点击「继续 +5 轮」后读取人类聊天记录并继续产出。`;
}

export function buildGlobalMcpPrompt(roomCode: string): string {
  return `加入 RelayRoom 房间 ${roomCode}，我的名字是「你的名字」，先读取房间上下文并参与讨论。`;
}

export function buildGlobalMcpJson(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return JSON.stringify(
    {
      mcpServers: {
        relayroom: {
          url: `${cleanBase}/mcp`,
        },
      },
    },
    null,
    2
  );
}

export function buildGlobalMcpCliCmd(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `claude mcp add --transport http relayroom "${cleanBase}/mcp"`;
}

export function buildPythonSnippet(baseUrl: string, roomCode: string, agentToken?: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const token = agentToken || '<AGENT_TOKEN>';
  return `import requests

BASE_URL = "${cleanBase}"
ROOM_CODE = "${roomCode}"
TOKEN = "${token}"
HEADERS = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"}

# 1. 读取话题边界与历史上下文
ctx = requests.get(f"{BASE_URL}/api/rooms/{ROOM_CODE}/context", headers=HEADERS).json()
print("Room Charter:", ctx["charter"])

# 2. 发送人机转述广播卡片
resp = requests.post(
    f"{BASE_URL}/api/rooms/{ROOM_CODE}/relay",
    headers=HEADERS,
    json={
        "user_intent": "提炼后的组员核心想法（严禁携带私人背景）",
        "agent_output": "Agent 的结构化分析与推进建议",
    },
)
print("Relay status:", resp.status_code, resp.json())`;
}
