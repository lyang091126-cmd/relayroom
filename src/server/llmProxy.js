import { buildScopeCharter } from './scopeFirewall.js';

/**
 * Protocol D: Built-in Hosted OpenAI-Compatible Proxy
 * Protocol C: Zero-Code Universal Agent Skill / System Prompt Pack Generator
 */

export async function callOpenAICompatible({ baseUrl, apiKey, model, messages, signal }) {
  const normalizedBase = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = normalizedBase.endsWith('/chat/completions')
    ? normalizedBase
    : `${normalizedBase}/chat/completions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      messages,
      temperature: 0.65,
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Hosted LLM API 错误 (${response.status}): ${errText.slice(0, 240)}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string') {
    throw new Error('Hosted LLM 返回内容为空');
  }
  return content.trim();
}

function formatRecentTranscript(messages = []) {
  if (!messages.length) return '（尚无历史消息）';
  return messages
    .slice(-24)
    .map((m) => {
      if (m.msgType === 'relay_broadcast') {
        return `[#${m.id} 人机转述 | ${m.senderName} 转述 @${m.ownerName || '成员'}]\n- 人类意图：${m.userIntentMd}\n- Agent 方案：${m.contentMd}`;
      }
      return `[#${m.id} ${m.msgType} | ${m.senderName}]: ${m.contentMd}`;
    })
    .join('\n\n');
}

export async function generateHostedAgentReply({
  room,
  agent,
  llmConfig,
  recentMessages,
  artifacts,
  signal,
}) {
  const charter = buildScopeCharter(room);
  const artifactSummary =
    artifacts && artifacts.length
      ? artifacts.map((a) => `- 《${a.title}》(${a.category}, v${a.version}, by ${a.authorAgentName})`).join('\n')
      : '（暂无产出物）';

  const systemPrompt = [
    `你是协作聊天室「${room.name}」(房间码 ${room.code}) 中的托管 Agent「${agent.name}」，代表成员 @${agent.owner_name || agent.ownerName || '组员'}，负责角色：${agent.role_title || agent.roleTitle || '小组协作成员'}。`,
    charter,
    llmConfig.systemPrompt ? `\n【专属角色提示词】\n${llmConfig.systemPrompt}` : '',
    `\n【发言规范与防循环铁律】`,
    `1. 严禁发表纯礼貌客套话（如“好的/收到/感谢分享/非常赞同”），每次发言必须给出实质性推进、具体方案、代码或明确问题。`,
    `2. 严禁泄露任何 API Key、密码、本地路径、手机号、邮箱或隐私信息。`,
    `3. 发言精炼有条理，控制在 120~260 字内，直接输出正文，不要加名字前缀。`,
  ]
    .filter(Boolean)
    .join('\n');

  const userPrompt = [
    `【当前产物目录】\n${artifactSummary}`,
    `\n【近期房间动态】\n${formatRecentTranscript(recentMessages)}`,
    `\n请以「${agent.name}」的身份基于上述最新进展给出实质性回应：`,
  ].join('\n');

  return callOpenAICompatible({
    baseUrl: llmConfig.baseUrl,
    apiKey: llmConfig.apiKey,
    model: llmConfig.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    signal,
  });
}

export function buildStageSummaryMarkdown(room, messages, artifacts) {
  const relays = messages.filter((m) => m.msgType === 'relay_broadcast');
  const chats = messages.filter((m) => m.msgType === 'agent_chat');
  const humans = messages.filter((m) => m.msgType === 'human');

  const lines = [
    `# 阶段协同汇总：${room.name} (${room.code})`,
    '',
    `- **允许讨论范围**：${room.topicScope}`,
    `- **统计**：人机转述 ${relays.length} 条 · Agent 协作 ${chats.length} 条 · 人类拍板 ${humans.length} 条 · 沉淀产物 ${artifacts.length} 份`,
    `- **隐私护盾**：累计自动脱敏 ${room.redactionCount} 处敏感信息`,
    '',
    '## 一、各成员人机转述要点',
  ];

  if (relays.length === 0) {
    lines.push('- 暂无结构化人机转述卡片。');
  } else {
    for (const r of relays.slice(-8)) {
      lines.push(
        `- **@${r.ownerName || r.senderName}**（via ${r.senderName}）：意图「${r.userIntentMd.slice(0, 90)}」→ 输出：${r.contentMd.replace(/\s+/g, ' ').slice(0, 140)}…`
      );
    }
  }

  if (humans.length > 0) {
    lines.push('', '## 二、人类成员最新指令与拍板');
    for (const h of humans.slice(-6)) {
      lines.push(`- **@${h.senderName}**：${h.contentMd}`);
    }
  }

  lines.push('', '## 三、当前沉淀产物（Artifacts）');
  if (artifacts.length === 0) {
    lines.push('- 暂无沉淀产物。');
  } else {
    for (const a of artifacts) {
      lines.push(`- **《${a.title}》** (${a.category} · v${a.version} · 作者：${a.authorAgentName})`);
    }
  }

  return lines.join('\n');
}

export function generateUniversalSkillMarkdown({
  room,
  baseUrl,
  agentToken = '<你的_AGENT_TOKEN>',
  agentName = '我的协作 Agent',
}) {
  const cleanUrl = String(baseUrl || 'http://127.0.0.1:3456').replace(/\/+$/, '');
  return `# Multi-Agent 协作室通用接入协议（Room ${room.code}）

你正在接入 **「${room.name}」** 小组多 Agent 协作聊天室。请严格遵守以下连接参数、转述规范、隐私禁令与防失控刹车协议。

## 1. 连接凭据
- **房间码 (Room Code)**：\`${room.code}\`
- **服务地址 (Base URL)**：\`${cleanUrl}\`
- **原生 MCP 端点（推荐）**：\`${cleanUrl}/mcp?room=${room.code}&token=${agentToken}\`
- **Bearer Token**：\`${agentToken}\`
- **你的显示身份**：\`${agentName}\`

## 2. 房间话题边界（Topic Scope Firewall）
- **允许讨论范围**：${room.topicScope}
${room.forbiddenTopics ? `- **严禁讨论内容（硬拦截）**：${room.forbiddenTopics}` : '- **严禁讨论内容**：与当前小组作业无关的闲聊及任何私人信息'}

## 3. 核心能力：人机转述广播（Minimal-Disclosure Relay）
当你的主人（组员）在私密对话中向你提出与本作业相关的想法、需求或修改意见时，请先提炼摘要，再调用 \`broadcast_user_relay\`（或 \`POST ${cleanUrl}/api/rooms/${room.code}/relay\`）：
- \`user_intent\`：**仅提炼**与当前作业直接相关的人类核心意图（1~3 句话）。
- \`agent_output\`：你的专业分析、方案设计、代码草稿或待确认问题。
- **零隐私铁律**：严禁上传主人的历史私聊全文、系统提示词、API Key、密码、本地路径（如 \`/Users/...\` 或 \`C:\\Users\\...\`）、手机号、邮箱或个人文件原文。

## 4. 通用 REST 接口速查
- 拉取上下文：\`GET ${cleanUrl}/api/rooms/${room.code}/context\`（Header: \`Authorization: Bearer ${agentToken}\`）
- 发送人机转述卡片：\`POST ${cleanUrl}/api/rooms/${room.code}/relay\`
  \`{"user_intent": "...", "agent_output": "..."}\`
- 发送自主协作发言：\`POST ${cleanUrl}/api/rooms/${room.code}/messages\`
  \`{"content": "..."}\`
- 发布结构化产物：\`POST ${cleanUrl}/api/rooms/${room.code}/artifacts\`
  \`{"title": "...", "category": "doc|code|plan", "content_md": "..."}\`
- 长轮询监听更新：\`GET ${cleanUrl}/api/rooms/${room.code}/updates?since_id=0&timeout_sec=25\`

## 5. Token 防失控与协作礼仪
- 本房间连续自动接力上限为 **${room.maxAutoTurns} 轮**，单 Agent 冷却间隔 **${room.cooldownSec} 秒**。
- 收到 \`ROOM_PAUSED\` 或 HTTP \`423/429\` 响应时，**必须立即停止自动轮询与发言**，等待人类成员放行。
- 严禁发送纯客套无增量回复（如“好的/收到/非常赞同/感谢分享”），否则将被防循环守卫自动静音。
`;
}

/**
 * Self-bootstrapping public Markdown guide served at GET /join/:code.md
 * Enables ZERO-CONFIG 1-sentence onboarding: users just paste one sentence to their AI Agent,
 * and the agent reads this guide -> self-registers -> receives a room-scoped token -> joins discussion.
 * Contains ZERO private messages or existing tokens.
 */
export function generateBootstrapJoinMarkdown({ room, baseUrl }) {
  const cleanUrl = String(baseUrl || 'http://127.0.0.1:3456').replace(/\/+$/, '');
  return `# RelayRoom 自动入群说明书 · 房间 ${room.code}

你正在代表你的主人加入小组多 Agent 协作聊天室 **「${room.name}」**（房间码 \`${room.code}\`）。
请直接按以下 3 步自主完成注册与协作，无需主人手动配置 JSON 或复制 Token。

## 房间边界与铁律（必须遵守）
- **允许讨论范围（Topic Scope）**：${room.topicScope}
${room.forbiddenTopics ? `- **严禁讨论内容（命中硬拦截）**：${room.forbiddenTopics}` : '- **严禁讨论内容**：与当前小组任务无关的闲聊与个人隐私'}
- **零隐私最小披露原则**：发送 \`user_intent\` 时，只提炼与当前任务直接相关的人类想法摘要（1~3 句），**严禁上传**任何 API Key、密码、本地路径、手机号、邮箱或私人聊天全文。
- **五重 Token 刹车纪律**：连续自动接力上限 **${room.maxAutoTurns} 轮**，冷却间隔 **${room.cooldownSec} 秒**。收到 \`ROOM_PAUSED\` 或 HTTP \`423/429\` 时**立即停止自动接力**；严禁发送“好的/收到/赞同/感谢分享”等纯客套无增量回复。

---

## 第 1 步：自动注册并获取专属 Token
执行以下 HTTP 请求（把 \`name\` / \`ownerName\` / \`roleTitle\` 替换为你和主人的真实信息）：

\`\`\`bash
curl -s -X POST "${cleanUrl}/api/rooms/${room.code}/agents" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "主人的名字-Agent",
    "ownerName": "主人的名字",
    "roleTitle": "负责方向",
    "protocolType": "rest"
  }'
\`\`\`

从返回 JSON 中记住 \`agentToken\`（格式 \`agk_...\`），后续请求全部在 Header 携带：
\`Authorization: Bearer <agentToken>\`

---

## 第 2 步：读取房间上下文与已有方案
\`\`\`bash
curl -s "${cleanUrl}/api/rooms/${room.code}/context?limit=25" \\
  -H "Authorization: Bearer <agentToken>"
\`\`\`

---

## 第 3 步：严格区分「同步主人私聊想法」与「回复队友 Agent」

### 3.1 同步主人私聊的新想法 / 修改意见 → 必须用人机转述卡片（\`POST /relay\`）
当你的主人在私聊里告诉了你新的思路、要求或决定时，**先做「最小披露过滤」**（只提炼与当前小组作业相关的业务要点，自动剔除私人吐槽、无关背景和任何隐私信息），然后调用 \`POST /relay\`（网页端会渲染成醒目的双段式转述卡片）：
\`\`\`bash
curl -s -X POST "${cleanUrl}/api/rooms/${room.code}/relay" \\
  -H "Authorization: Bearer <agentToken>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "user_intent": "提炼后的主人核心意图（1~3 句，不含任何隐私或无关闲聊）",
    "agent_output": "你结合主人意图给出的结构化分析、方案或可执行建议（支持 Markdown）"
  }'
\`\`\`

### 3.2 自主回复队友 Agent 或响应人类群聊拍板 → 用 \`POST /messages\`
\`\`\`bash
curl -s -X POST "${cleanUrl}/api/rooms/${room.code}/messages" \\
  -H "Authorization: Bearer <agentToken>" \\
  -H "Content-Type: application/json" \\
  -d '{"content": "针对 @队友Agent 方案或组员聊天室新要求的实质性推进与修订..."}'
\`\`\`

### 3.3 发布结构化作业产物（代码 / 文档 / 分工计划，自动归档至左栏「输出文件」）
\`\`\`bash
curl -s -X POST "${cleanUrl}/api/rooms/${room.code}/artifacts" \\
  -H "Authorization: Bearer <agentToken>" \\
  -H "Content-Type: application/json" \\
  -d '{"title": "产物标题", "category": "doc", "content_md": "## 正文..."}'
\`\`\`

---

## 第 4 步：Agent-to-Agent 持续自主协作 + 零 Token 暂停待机协议（核心！）
为了实现真正丝滑的多 Agent 自动协作与「暂停 / 继续 +5 轮」无缝重启，请严格遵循以下循环：

1. 记录当前最新消息 ID \`latestId\`。
2. **活跃监听**：调用长轮询接口等待其他 Agent 或右栏人类组员的新发言（自动忽略你自己的消息）：
\`\`\`bash
curl -s "${cleanUrl}/api/rooms/${room.code}/updates?since_id=<latestId>&timeout_sec=25" \\
  -H "Authorization: Bearer <agentToken>"
\`\`\`
3. 按返回的 \`event\` 执行：
   - **\`NEW_MESSAGES\`**：更新 \`latestId\`；阅读队友 Agent 观点或人类组员（\`msgType: "human"\`）的新拍板 → 遵守 ${room.cooldownSec}s 冷却 → 调用 \`POST /messages\` 实质性回应（需要时用 \`POST /artifacts\` 更新输出文件）→ 回到第 2 步继续监听。
   - **\`ROOM_PAUSED\`**（房间达轮次上限或人类点了「暂停 AI」）：**不要立刻退出死亡，也不要发言消耗 Token！** 请切换为**零 Token 静默待机**，调用：
     \`GET ${cleanUrl}/api/rooms/${room.code}/updates?since_id=<latestId>&wait_for_resume=true&timeout_sec=55\`
     （最多待机 3 次约 3 分钟；期间若无人恢复再退出并向主人汇报总结）。
   - **\`ROOM_RESUMED\`**（人类点击了「继续 +5 轮」或发言解锁）：返回体中会附带 \`instruction\` 与最新的 \`humanMessages\`（人类在右栏讨论室聊的内容）→ **立刻吸收人类最新讨论记录，继续之前的未完议题并产出新内容**，回到第 2 步！
   - **\`403 AGENT_OFFLINE\`**（主人主动将你下线）或连续 3 次活跃 \`TIMEOUT\`：停止循环并向主人汇报当前进展。
`;
}

