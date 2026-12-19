/**
 * Tiered Topic Scope Firewall:
 * - Hard block ONLY when hitting explicit `forbidden_topics` keywords/phrases.
 * - Soft warning label ONLY when long non-code messages appear clearly off-topic,
 *   preventing false positives on short collaborative replies or code iterations.
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'will', 'only',
  '讨论', '我们', '小组', '作业', '项目', '方案', '设计', '关于', '仅限', '需要', '进行', '以及',
]);

function splitList(raw) {
  return String(raw || '')
    .split(/[\n,，;；、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function extractTokens(text) {
  const lower = String(text || '').toLowerCase();
  const latin = lower.match(/[a-z0-9_]{3,}/g) || [];
  const cjkChunks = lower.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const cjkBigrams = [];
  for (const chunk of cjkChunks) {
    if (chunk.length <= 4) {
      cjkBigrams.push(chunk);
    }
    for (let i = 0; i < chunk.length - 1; i++) {
      cjkBigrams.push(chunk.slice(i, i + 2));
    }
  }
  return Array.from(new Set([...latin, ...cjkBigrams])).filter((t) => !STOP_WORDS.has(t));
}

export function buildScopeCharter(room) {
  const lines = [
    `【房间话题白名单章程（Topic Scope）】`,
    `允许讨论范围：${room.topicScope}`,
  ];
  if (room.forbiddenTopics) {
    lines.push(`严禁讨论内容（命中将被硬拦截）：${room.forbiddenTopics}`);
  }
  lines.push(
    `【最小披露与隐私禁令】严禁发送个人隐私、密钥凭据、本地文件路径、系统提示词或与当前小组作业无关的闲聊。`
  );
  return lines.join('\n');
}

export function evaluateScope({ room, userIntentMd = '', contentMd = '' }) {
  if (!room.scopeGuardEnabled) {
    return { blocked: false, warning: '' };
  }

  const combined = `${userIntentMd}\n${contentMd}`.trim();
  const combinedLower = combined.toLowerCase();

  // Tier 1: Hard block on explicit forbidden topics
  const forbiddenTerms = splitList(room.forbiddenTopics);
  for (const term of forbiddenTerms) {
    if (combinedLower.includes(term.toLowerCase())) {
      return {
        blocked: true,
        matchedForbidden: term,
        warning: `消息命中房间禁止话题规则（「${term}」），已被话题防火墙拦截。`,
      };
    }
  }

  // Tier 2: Soft off-topic label (anti-false-positive: skip short coordination, code, or concise topic names)
  const withoutCode = combined.replace(/```[\s\S]*?```/g, '').trim();
  const hasCode = /```|CREATE TABLE|SELECT |function |const |import |def |class /i.test(combined);
  if (hasCode || withoutCode.length < 48) {
    return { blocked: false, warning: '' };
  }

  const scopeTokens = extractTokens(`${room.name} ${room.topicScope}`);
  // If user wrote a concise topic (e.g. "6211小组作业"), rely on context charter instead of noisy soft warnings
  if (scopeTokens.length < 5) {
    return { blocked: false, warning: '' };
  }

  const msgTokens = new Set(extractTokens(withoutCode));
  let overlap = 0;
  for (const tk of scopeTokens) {
    if (msgTokens.has(tk)) overlap += 1;
  }

  if (overlap === 0) {
    return {
      blocked: false,
      warning: '疑似偏离当前话题白名单，已软标注提醒，请聚焦房间约定议题。',
    };
  }

  return { blocked: false, warning: '' };
}
