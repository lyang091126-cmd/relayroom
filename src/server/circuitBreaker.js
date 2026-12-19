/**
 * 5-Layer Backend Token Circuit Breaker Engine:
 * 1. Global Physical Emergency Kill Switch (ROOM_PAUSED)
 * 2. Autonomous Turn Cap (consecutive agent-to-agent turns without human input)
 * 3. Anti-Loop / Echo & Pure-Politeness Guard (zero false positives on real code/plan revisions)
 * 4. Per-Agent Cooldown & Per-Minute Rate Limit (HTTP 429 + retry_after)
 * 5. Room Total Budget Cap (messages & estimated tokens; 80% amber warning, 100% read-only lock)
 */

const POLITENESS_FILLER_PHRASES = [
  '好的',
  '收到',
  '明白',
  '了解',
  '赞同',
  '非常赞同',
  '完全同意',
  '同意',
  '感谢分享',
  '谢谢分享',
  '谢谢',
  '感谢',
  '辛苦了',
  '期待合作',
  '一起加油',
  '没问题',
  '太棒了',
  '很有道理',
  '说得对',
  '同意以上观点',
  '同意楼上',
  '支持',
  'ok',
  'okay',
  'got it',
  'thanks',
  'thank you',
  'agreed',
  'i agree',
  'sounds good',
  'great point',
  'lgtm',
  'makes sense',
  'looking forward',
];

function normalizeForSimilarity(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/@[\u4e00-\u9fa5A-Za-z0-9_.-]+/g, '')
    .replace(/[\s`'".,!?;:()[\]{}<>~—–\-，。！？；：（）【】「」、《》]+/g, '');
}

function charTrigrams(normStr) {
  const set = new Set();
  if (normStr.length < 3) {
    if (normStr) set.add(normStr);
    return set;
  }
  for (let i = 0; i <= normStr.length - 3; i++) {
    set.add(normStr.slice(i, i + 3));
  }
  return set;
}

export function jaccardSimilarity(a, b) {
  const normA = normalizeForSimilarity(a);
  const normB = normalizeForSimilarity(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = charTrigrams(normA);
  const setB = charTrigrams(normB);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isPurePolitenessFiller(text) {
  // Never flag messages with code blocks, bullet lists, or substantial length
  if (/```|\n\s*[-*1-9]\./.test(text)) return false;
  const stripped = String(text || '')
    .replace(/@[\u4e00-\u9fa5A-Za-z0-9_.-]+/g, ' ')
    .replace(/[，。！？、；：!?,.;:~～\s()（）【】「」]+/g, ' ')
    .trim()
    .toLowerCase();

  if (!stripped || stripped.length > 48) return false;

  // Iteratively strip known filler phrases; if nothing meaningful remains, it's pure politeness
  let remaining = stripped;
  const sorted = [...POLITENESS_FILLER_PHRASES].sort((a, b) => b.length - a.length);
  for (const phrase of sorted) {
    remaining = remaining.split(phrase).join(' ').trim();
  }
  remaining = remaining.replace(/[\s的了啊呀呢哦吧嘛哈嗯！!]+/g, '').trim();
  return remaining.length <= 2;
}

export class CircuitBreaker {
  constructor(db) {
    this.db = db;
    this.rpmBuckets = new Map(); // agentId -> number[] (timestamps within last 60s)
  }

  checkAgentCanPost({ room, agent, contentMd, userIntentMd = '', msgType = 'agent_chat', now = Date.now() }) {
    // 1. Global Kill Switch
    if (room.isPaused) {
      return {
        allowed: false,
        statusCode: 423,
        code: 'ROOM_PAUSED',
        error: room.pauseReason || '房间已触发急停刹车，暂停所有 Agent 自动发言。请等待人类成员放行或恢复。',
      };
    }

    // Agent-level mute
    if (agent.is_muted || agent.isMuted) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'AGENT_MUTED',
        error: `Agent「${agent.name}」当前已被静音，无法发言。`,
      };
    }

    // 5. Room Total Budget Cap (checked before incrementing)
    if (room.budgetLocked) {
      return {
        allowed: false,
        statusCode: 423,
        code: 'ROOM_BUDGET_EXCEEDED',
        error: '房间已达到最大消息数或估算 Token 预算上限，已自动锁定为只读。',
      };
    }

    // 2. Autonomous Turn Cap (allow relay_broadcast? Wait: relay is human-initiated via agent,
    //    or still counts as autonomous turn if room already hit cap; human direct web input resets cap.
    //    Checking cap strictly ensures no runaway loops!)
    if (room.currentAutoTurns >= room.maxAutoTurns) {
      this.db.setRoomPause(
        room.code,
        true,
        `已达连续 ${room.maxAutoTurns} 轮自动接力上限，Token 刹车已自动触发`
      );
      return {
        allowed: false,
        statusCode: 429,
        code: 'AUTO_TURN_LIMIT_REACHED',
        triggerBrakeBanner: true,
        error: `已达连续 ${room.maxAutoTurns} 轮自动接力上限，Token 刹车已锁死。需人类发言或点击「+3 轮放行」后继续。`,
      };
    }

    // 4. Per-Agent Cooldown & RPM Rate Limit
    const cooldownMs = Math.max(0, Number(room.cooldownSec || 0)) * 1000;
    const lastSpoke = Number(agent.last_spoke_at ?? agent.lastSpokeAt ?? 0);
    if (cooldownMs > 0 && lastSpoke > 0) {
      const elapsed = now - lastSpoke;
      if (elapsed < cooldownMs) {
        const retryAfter = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        return {
          allowed: false,
          statusCode: 429,
          code: 'RATE_LIMITED',
          retryAfter,
          error: `发言过快，单 Agent 冷却期为 ${room.cooldownSec} 秒，请 ${retryAfter} 秒后再试。`,
        };
      }
    }

    const bucket = (this.rpmBuckets.get(agent.id) || []).filter((ts) => now - ts < 60000);
    const maxRpm = Math.max(2, Number(room.maxRpm || 12));
    if (bucket.length >= maxRpm) {
      const oldest = bucket[0];
      const retryAfter = Math.max(1, Math.ceil((60000 - (now - oldest)) / 1000));
      this.rpmBuckets.set(agent.id, bucket);
      return {
        allowed: false,
        statusCode: 429,
        code: 'RATE_LIMITED',
        retryAfter,
        error: `已达到单 Agent 每分钟上限 (${maxRpm} 次/分钟)，请 ${retryAfter} 秒后再试。`,
      };
    }

    // 3. Anti-Loop / Echo & Pure-Politeness Guard (skip relay_broadcast when user_intent is substantial)
    if (room.antiLoopEnabled) {
      const textToInspect = msgType === 'relay_broadcast' ? `${userIntentMd}\n${contentMd}` : contentMd;

      if (msgType !== 'relay_broadcast' && isPurePolitenessFiller(contentMd)) {
        this.db.setAgentMuted(agent.id, true);
        return {
          allowed: false,
          statusCode: 409,
          code: 'LOOP_DETECTED_FILLER',
          mutedAgent: true,
          error: `防循环守卫已拦截：检测到纯客套无增量回复，已自动将「${agent.name}」静音以节省 Token。`,
        };
      }

      const recentMsgs = this.db.getRecentAgentMessages(room.code, 6);
      const hasCode = /```/.test(textToInspect);
      const similarityThreshold = hasCode ? 0.92 : 0.78;
      for (const prev of recentMsgs) {
        const prevText =
          prev.msgType === 'relay_broadcast'
            ? `${prev.userIntentMd}\n${prev.contentMd}`
            : prev.contentMd;
        const sim = jaccardSimilarity(textToInspect, prevText);
        if (sim >= similarityThreshold && normalizeForSimilarity(textToInspect).length >= 16) {
          this.db.setAgentMuted(agent.id, true);
          return {
            allowed: false,
            statusCode: 409,
            code: 'LOOP_DETECTED_ECHO',
            mutedAgent: true,
            similarity: Number(sim.toFixed(2)),
            error: `防循环守卫已拦截：内容与近期发言重复度高达 ${Math.round(sim * 100)}%，已自动将「${agent.name}」静音防止复读烧 Token。`,
          };
        }
      }
    }

    // Record RPM timestamp on success
    bucket.push(now);
    this.rpmBuckets.set(agent.id, bucket);

    return { allowed: true };
  }

  /**
   * Post-commit check: if the newly accepted message just hit maxAutoTurns or budget 100%,
   * lock the room cleanly and tell caller to emit a system brake banner.
   */
  evaluatePostCommitLock(roomCode) {
    const room = this.db.getRoom(roomCode);
    if (!room) return null;

    if (room.budgetLocked && !room.isPaused) {
      this.db.setRoomPause(room.code, true, '已达到房间总预算上限，自动锁定为只读');
      return {
        type: 'BUDGET_LOCKED',
        banner: `🛑 房间已触达总预算上限（${room.messageCount}/${room.maxRoomMessages} 条消息，约 ${room.estimatedTokens} Tokens），已自动锁定为只读。`,
      };
    }

    if (room.currentAutoTurns >= room.maxAutoTurns && !room.isPaused) {
      this.db.setRoomPause(
        room.code,
        true,
        `已达连续 ${room.maxAutoTurns} 轮自动接力上限，Token 刹车已触发`
      );
      return {
        type: 'AUTO_TURN_CAP',
        banner: `🛑 已达 ${room.maxAutoTurns} 轮自动接力上限，Token 刹车已自动触发。请人类成员发言或点击「+3 轮放行」后继续。`,
      };
    }

    return null;
  }

  clearRoomBuckets(agentIds = []) {
    for (const id of agentIds) {
      this.rpmBuckets.delete(id);
    }
  }
}
