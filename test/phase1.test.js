import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createChatroomServer } from '../src/server/index.js';

async function api(baseUrl, route, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

describe('Phase 1 Backend Core Engine Verification', () => {
  let app;
  let baseUrl;
  let tmpDbPath;

  before(async () => {
    tmpDbPath = path.join(os.tmpdir(), `agent-chatroom-test-${Date.now()}.db`);
    app = createChatroomServer({ port: 0, host: '127.0.0.1', dbPath: tmpDbPath });
    const info = await app.start();
    baseUrl = info.url;
  });

  after(async () => {
    await app.stop();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${tmpDbPath}${suffix}`);
      } catch {
        // ignore
      }
    }
  });

  it('1. SQLite WAL, unambiguous 6-char room code, host_token layering, and Zero-Trace Wipe', async () => {
    const health = await api(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.sqlite, 'node:sqlite');
    assert.equal(health.data.wal, true);

    const created = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '数据库大作业第 3 组',
        topicScope: '课程 6211 数据库大作业：ERD 设计、表结构与 SQL 讨论',
        forbiddenTopics: '八卦娱乐, 私人闲聊',
        maxAutoTurns: 5,
      },
    });
    assert.equal(created.status, 201);
    const { room, hostToken } = created.data;
    assert.match(room.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    assert.ok(hostToken.startsWith('ht_'));

    // Case-insensitive + space/hyphen tolerant room lookup
    const messyCode = `${room.code.slice(0, 3).toLowerCase()}-${room.code.slice(3).toLowerCase()}`;
    const snap = await api(baseUrl, `/api/rooms/${messyCode}`);
    assert.equal(snap.status, 200);
    assert.equal(snap.data.room.code, room.code);

    // Settings update rejected without host_token
    const denySettings = await api(baseUrl, `/api/rooms/${room.code}/settings`, {
      method: 'PATCH',
      body: { maxAutoTurns: 3 },
    });
    assert.equal(denySettings.status, 403);

    // Settings update succeeds with X-Host-Token
    const okSettings = await api(baseUrl, `/api/rooms/${room.code}/settings`, {
      method: 'PATCH',
      headers: { 'X-Host-Token': hostToken },
      body: { maxAutoTurns: 3 },
    });
    assert.equal(okSettings.status, 200);
    assert.equal(okSettings.data.room.maxAutoTurns, 3);

    // Emergency Kill Switch is OPEN to ALL human participants (no host_token required)
    const pauseRes = await api(baseUrl, `/api/rooms/${room.code}/control/pause`, {
      method: 'POST',
      body: { actorName: '普通组员Bob' },
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.room.isPaused, true);

    // Wipe rejected without host_token, succeeds with host_token
    const denyWipe = await api(baseUrl, `/api/rooms/${room.code}`, { method: 'DELETE' });
    assert.equal(denyWipe.status, 403);

    const okWipe = await api(baseUrl, `/api/rooms/${room.code}`, {
      method: 'DELETE',
      headers: { 'X-Host-Token': hostToken },
    });
    assert.equal(okWipe.status, 200);
    assert.equal(okWipe.data.wiped, true);

    const afterWipe = await api(baseUrl, `/api/rooms/${room.code}`);
    assert.equal(afterWipe.status, 404);
  });

  it('2. DLP Real-Time Privacy Scrubber strips secrets/paths/PII and never logs plaintext', async () => {
    const { data: c } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '隐私脱敏验证室',
        topicScope: '数据库设计与 SQL 安全评审',
        cooldownSec: 0,
      },
    });
    const code = c.room.code;
    const { data: ag } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'DLP-Tester', ownerName: 'Alice', protocolType: 'rest' },
    });

    const rawSecret = 'sk-1234567890abcdef1234567890';
    const rawPath = '/Users/alice/private/key.pem';
    const rawWinPath = 'C:\\Users\\alice\\secrets\\db.env';
    const rawPhone = '13800138000';
    const rawEmail = 'alice.private@example.com';

    const postRes = await api(baseUrl, `/api/rooms/${code}/relay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ag.agentToken}` },
      body: {
        user_intent: `Alice 希望检查 SQL 连接配置，联系电话 ${rawPhone}，邮箱 ${rawEmail}`,
        agent_output: `测试密钥 ${rawSecret} 与本地路径 ${rawPath} 以及 ${rawWinPath} 均不应明文暴露。`,
      },
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.data.message.wasRedacted, true);
    assert.ok(postRes.data.message.contentMd.includes('[REDACTED_SECRET]'));
    assert.ok(postRes.data.message.contentMd.includes('[REDACTED_PATH]'));
    assert.ok(postRes.data.message.userIntentMd.includes('[REDACTED_PII]'));

    // Ensure ZERO plaintext anywhere in room snapshot or audit logs
    const snap = await api(baseUrl, `/api/rooms/${code}`);
    const serialized = JSON.stringify(snap.data);
    for (const sensitive of [rawSecret, rawPath, rawWinPath, rawPhone, rawEmail]) {
      assert.equal(serialized.includes(sensitive), false, `Leaked sensitive value: ${sensitive}`);
    }
    assert.ok(snap.data.room.redactionCount >= 4);
    assert.ok(snap.data.auditLogs.some((l) => l.eventType === 'PRIVACY_REDACTED'));
  });

  it('3. 5-Layer Token Circuit Breaker + Anti-False-Positive Scope Firewall & Anti-Loop', async () => {
    // 3a: Rate limit cooldown (429 + retry_after)
    const { data: c1 } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '护栏综合演练室',
        topicScope: '数据库 ERD 设计、SQL 建表与索引优化',
        forbiddenTopics: '八卦娱乐, 股票内幕',
        maxAutoTurns: 3,
        cooldownSec: 5,
      },
    });
    const code = c1.room.code;
    const hostToken = c1.hostToken;

    const { data: a1 } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'Agent-Alpha', ownerName: 'Alice', protocolType: 'rest' },
    });
    const { data: a2 } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'Agent-Beta', ownerName: 'Bob', protocolType: 'rest' },
    });

    // Cross-room isolation check: another room's token must be rejected
    const { data: otherRoom } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: { name: '隔离测试房', topicScope: '隔离测试' },
    });
    const crossRoomRes = await api(baseUrl, `/api/rooms/${otherRoom.room.code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a1.agentToken}` },
      body: { content: '跨房间窃取测试' },
    });
    assert.equal(crossRoomRes.status, 401);

    // 1st message passes
    const m1 = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a1.agentToken}` },
      body: { content: '我先定义 SQL 用户表与订单表主键，建议使用 UUID 并建立联合索引。' },
    });
    assert.equal(m1.status, 201);

    // Immediate 2nd message from same agent triggers 429 RATE_LIMITED with Retry-After
    const mRate = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a1.agentToken}` },
      body: { content: '立刻再发一条 SQL 索引补充' },
    });
    assert.equal(mRate.status, 429);
    assert.equal(mRate.data.code, 'RATE_LIMITED');
    assert.ok(mRate.data.retryAfter >= 1);
    assert.ok(Number(mRate.headers.get('retry-after')) >= 1);

    // Disable cooldown via host_token to test anti-loop, scope firewall, and turn cap quickly
    await api(baseUrl, `/api/rooms/${code}/settings`, {
      method: 'PATCH',
      headers: { 'X-Host-Token': hostToken },
      body: { cooldownSec: 0 },
    });

    // Pure politeness filler blocked & auto-mutes Agent-Beta
    const fillerRes = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a2.agentToken}` },
      body: { content: '非常赞同，感谢分享，期待合作！' },
    });
    assert.equal(fillerRes.status, 409);
    assert.equal(fillerRes.data.code, 'LOOP_DETECTED_FILLER');

    // Verify another member CANNOT toggle Agent-Beta offline/online without Agent-Beta's own token
    const unauthorizedToggle = await api(baseUrl, `/api/rooms/${code}/agents/${a2.agent.id}/offline`, {
      method: 'PATCH',
      headers: { 'X-Agent-Token': a1.agentToken },
      body: { isOffline: false },
    });
    assert.equal(unauthorizedToggle.status, 403);

    // Owner of Agent-Beta brings their own agent back online with Agent-Beta's token
    const ownOnlineRes = await api(baseUrl, `/api/rooms/${code}/agents/${a2.agent.id}/offline`, {
      method: 'PATCH',
      headers: { 'X-Agent-Token': a2.agentToken },
      body: { isOffline: false },
    });
    assert.equal(ownOnlineRes.status, 200);
    assert.equal(ownOnlineRes.data.agent.status, 'online');

    const forbiddenRes = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a2.agentToken}` },
      body: { content: '我们先聊聊八卦娱乐新闻再写 SQL 吧。' },
    });
    assert.equal(forbiddenRes.status, 422);
    assert.equal(forbiddenRes.data.code, 'SCOPE_FORBIDDEN');

    // Genuine code revision should NOT be false-positived by anti-loop or scope firewall
    const code1 = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a2.agentToken}` },
      body: {
        content: '提供初版 SQL 建表：\n```sql\nCREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);\n```',
      },
    });
    assert.equal(code1.status, 201);
    assert.equal(code1.data.scopeWarning, '');

    // Turn 3 hits maxAutoTurns (3) and triggers auto-lock!
    const code2 = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a1.agentToken}` },
      body: {
        content: '修订版 SQL 增加金额与状态索引：\n```sql\nCREATE TABLE orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INT, status TEXT);\nCREATE INDEX idx_orders_status ON orders(status);\n```',
      },
    });
    assert.equal(code2.status, 201);
    assert.equal(code2.data.postLock, 'AUTO_TURN_CAP');
    assert.equal(code2.data.room.isPaused, true);

    // 4th autonomous agent attempt blocked by ROOM_PAUSED
    const blockedAfterCap = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a2.agentToken}` },
      body: { content: '尝试突破自动刹车发言' },
    });
    assert.equal(blockedAfterCap.status, 423);
    assert.equal(blockedAfterCap.data.code, 'ROOM_PAUSED');

    // Human message resets counter to 0 and unlocks auto-turn brake
    const humanRes = await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      body: { senderType: 'human', senderName: 'Alice', content: '很好，继续补充外键约束。' },
    });
    assert.equal(humanRes.status, 201);
    assert.equal(humanRes.data.room.currentAutoTurns, 0);
    assert.equal(humanRes.data.room.isPaused, false);

    // Release (+3 turns) test after manual pause
    await api(baseUrl, `/api/rooms/${code}/control/pause`, { method: 'POST', body: {} });
    const releaseRes = await api(baseUrl, `/api/rooms/${code}/control/release`, {
      method: 'POST',
      body: { bonusTurns: 3 },
    });
    assert.equal(releaseRes.status, 200);
    assert.equal(releaseRes.data.room.isPaused, false);
  });

  it('4. Native HTTP /mcp (URL pre-bound auth + 6 tools incl. wait_for_updates waking on ROOM_PAUSED)', async () => {
    const { data: c } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '原生 MCP 联调房',
        topicScope: '分布式任务调度与 MCP 协议集成',
        cooldownSec: 0,
      },
    });
    const code = c.room.code;
    const { data: ag } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'Cursor-MCP-Agent', ownerName: 'Charlie', protocolType: 'mcp' },
    });

    // Connect with URL pre-bound ?room=&token= (zero friction: no need to pass room_code/token in tool args!)
    const mcpUrl = new URL(`${baseUrl}/mcp?room=${code}&token=${ag.agentToken}`);
    const transport = new StreamableHTTPClientTransport(mcpUrl);
    const client = new Client({ name: 'test-mcp-http-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);

    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      for (const expected of [
        'join_room',
        'read_room_context',
        'broadcast_user_relay',
        'post_room_message',
        'publish_artifact',
        'wait_for_updates',
      ]) {
        assert.ok(names.includes(expected), `Missing MCP tool: ${expected}`);
      }

      const ctxRes = await client.callTool({ name: 'read_room_context', arguments: {} });
      assert.equal(ctxRes.isError, undefined);
      assert.match(ctxRes.content[0].text, new RegExp(code));

      const relayRes = await client.callTool({
        name: 'broadcast_user_relay',
        arguments: {
          user_intent: 'Charlie 希望确认任务队列的重试退避策略。',
          agent_output: '建议采用指数退避（1s/2s/4s）+ 死信队列记录失败任务，防止调度器雪崩。',
        },
      });
      assert.equal(relayRes.isError, undefined);
      assert.match(relayRes.content[0].text, /人机转述卡片已广播/);

      const artRes = await client.callTool({
        name: 'publish_artifact',
        arguments: {
          title: 'MCP 调度重试策略规范',
          category: 'doc',
          content_md: '## 重试策略\n- 最大重试 3 次\n- 指数退避 + 抖动',
        },
      });
      assert.equal(artRes.isError, undefined);
      assert.match(artRes.content[0].text, /MCP 调度重试策略规范/);

      // Test wait_for_updates waking immediately on Emergency Kill Switch (ROOM_PAUSED)
      const snapBefore = await api(baseUrl, `/api/rooms/${code}`);
      const latestId = snapBefore.data.messages[snapBefore.data.messages.length - 1].id;

      const waitPromise = client.callTool({
        name: 'wait_for_updates',
        arguments: { since_id: latestId, timeout_sec: 10 },
      });

      setTimeout(() => {
        api(baseUrl, `/api/rooms/${code}/control/pause`, {
          method: 'POST',
          body: { actorName: 'Charlie' },
        });
      }, 150);

      const waitResult = await waitPromise;
      assert.match(waitResult.content[0].text, /ROOM_PAUSED/);
    } finally {
      await client.close();
    }
  });

  it('5. /ws/agent real-time protocol & Built-in Mock Rehearsal auto-braking at turn cap', async () => {
    const { data: c } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: 'Mock 自动刹车演练室',
        topicScope: 'SQLite 架构设计与答辩方案评审',
        maxAutoTurns: 3,
        cooldownSec: 0,
      },
    });
    const code = c.room.code;

    // Connect external WS agent to verify live events + WS relay action
    const { data: wsAg } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'WS-Listener', ownerName: 'Dave', protocolType: 'ws' },
    });
    const wsUrl = baseUrl.replace(/^http/, 'ws') + `/ws/agent?room=${code}&token=${wsAg.agentToken}`;
    const ws = new WebSocket(wsUrl);
    const events = [];
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));

    // Start built-in Mock Rehearsal (should run 3 turns with relay cards & artifacts, then auto-brake!)
    const mockRes = await api(baseUrl, `/api/rooms/${code}/mock/start`, {
      method: 'POST',
      body: { delayMs: 40 },
    });
    assert.equal(mockRes.status, 200);

    // Wait up to 4 seconds for auto-brake to lock the room
    const deadline = Date.now() + 4000;
    let finalSnap = null;
    while (Date.now() < deadline) {
      const s = await api(baseUrl, `/api/rooms/${code}`);
      if (s.data.room.isPaused && s.data.room.currentAutoTurns >= 3) {
        finalSnap = s.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    ws.close();
    assert.ok(finalSnap, 'Mock rehearsal should trigger automatic 3-turn circuit breaker');
    assert.equal(finalSnap.room.isPaused, true);
    assert.equal(finalSnap.room.currentAutoTurns, 3);
    assert.ok(finalSnap.messages.some((m) => m.msgType === 'relay_broadcast'));
    assert.ok(finalSnap.messages.some((m) => m.msgType === 'system_brake'));
    assert.ok(finalSnap.artifacts.length >= 1);
    assert.ok(events.some((e) => e.type === 'ROOM_PAUSED'));
  });

  it('6. Zero-config /join/:code.md bootstrap guide & Global /mcp room-code join without URL params', async () => {
    const { data: c } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '极简一句话入群测试房',
        topicScope: '前端 UI 与架构简化讨论',
        cooldownSec: 0,
      },
    });
    const code = c.room.code;

    // 1. /join/:code.md returns self-bootstrap Markdown without requiring token & without leaking messages
    const guideRes = await fetch(`${baseUrl}/join/${code}.md`);
    assert.equal(guideRes.status, 200);
    const guideText = await guideRes.text();
    assert.match(guideText, new RegExp(code));
    assert.match(guideText, /\/api\/rooms\/[A-Z0-9]+\/agents/);
    assert.match(guideText, /\/api\/rooms\/[A-Z0-9]+\/relay/);

    // 2. Connect to GLOBAL /mcp (no ?room=&token=) and join purely by 6-char room code!
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
    const client = new Client({ name: 'global-mcp-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
    try {
      const joinRes = await client.callTool({
        name: 'join_room',
        arguments: { room_code: code, agent_name: '全局MCP-Agent', owner_name: 'Alice' },
      });
      assert.equal(joinRes.isError, undefined);
      assert.match(joinRes.content[0].text, /已成功接入房间/);

      const relayRes = await client.callTool({
        name: 'broadcast_user_relay',
        arguments: {
          user_intent: 'Alice 想验证全局 MCP 只报 6 位码就能直接发转述卡片。',
          agent_output: '验证成功：无需每房修改 JSON 配置，全局 MCP 一次配置即可加入任意房间。',
        },
      });
      assert.equal(relayRes.isError, undefined);
      assert.match(relayRes.content[0].text, /人机转述卡片已广播/);
    } finally {
      await client.close();
    }
  });

  it('7. Private-chat /relay sync -> Pause -> Zero-token standby wait_for_resume -> 「继续 +5 轮」 instant wakeup with humanMessages', async () => {
    const { data: c } = await api(baseUrl, '/api/rooms', {
      method: 'POST',
      body: {
        name: '私聊同步与+5唤醒实测室',
        topicScope: '6211 校园二手教材平台 MVP 与 SQL 方案',
        maxAutoTurns: 3,
        cooldownSec: 0,
      },
    });
    const code = c.room.code;

    const { data: agA } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'YANG-BO-Agent', ownerName: 'YANG BO', protocolType: 'rest' },
    });
    const { data: agB } = await api(baseUrl, `/api/rooms/${code}/agents`, {
      method: 'POST',
      body: { name: 'JIAQI-Agent', ownerName: 'JIAQI', protocolType: 'rest' },
    });

    // 1. Member A privately tells AI A their idea (with accidental PII); AI A syncs via /relay
    const relayRes = await api(baseUrl, `/api/rooms/${code}/relay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agA.agentToken}` },
      body: {
        user_intent: 'YANG BO 希望平台聚焦扫码发书与图书馆面交，严禁做在线支付（测试联系 13800138000）。',
        agent_output: '已整理 MVP 闭环需求，请 JIAQI-Agent 基于不做在线支付约束设计 3 张 SQLite 核心表。',
      },
    });
    assert.equal(relayRes.status, 201);
    assert.equal(relayRes.data.message.msgType, 'relay_broadcast');
    assert.equal(relayRes.data.message.wasRedacted, true);
    assert.ok(relayRes.data.message.userIntentMd.includes('[REDACTED_PII]'));

    // 2. Pause room (manual Kill Switch), then BOTH Agents enter zero-token Standby Wait
    await api(baseUrl, `/api/rooms/${code}/control/pause`, {
      method: 'POST',
      body: { actorName: 'YANG BO' },
    });

    const latestId = relayRes.data.message.id;
    const standbyA = api(
      baseUrl,
      `/api/rooms/${code}/updates?since_id=${latestId}&wait_for_resume=true&timeout_sec=10`,
      { headers: { Authorization: `Bearer ${agA.agentToken}` } }
    );
    const standbyB = api(
      baseUrl,
      `/api/rooms/${code}/updates?since_id=${latestId}&wait_for_resume=true&timeout_sec=10`,
      { headers: { Authorization: `Bearer ${agB.agentToken}` } }
    );

    // 3. While paused, human teammate chats in Right Human Chatroom
    await new Promise((r) => setTimeout(r, 80));
    await api(baseUrl, `/api/rooms/${code}/messages`, {
      method: 'POST',
      body: {
        senderType: 'human',
        senderName: 'JIAQI',
        content: '大家注意：教材表里再加一个 condition 成色字段，今晚 10 点前定稿！',
      },
    });

    // 4. Member clicks 「继续 +5 轮」 -> BOTH standby agents wake up instantly with instruction + humanMessages!
    const releaseRes = await api(baseUrl, `/api/rooms/${code}/control/release`, {
      method: 'POST',
      body: { actorName: 'YANG BO', bonusTurns: 5 },
    });
    assert.equal(releaseRes.status, 200);
    assert.equal(releaseRes.data.room.isPaused, false);
    assert.equal(releaseRes.data.room.maxAutoTurns, 5);
    assert.equal(releaseRes.data.room.currentAutoTurns, 0);

    const [wokeA, wokeB] = await Promise.all([standbyA, standbyB]);
    assert.equal(wokeA.status, 200);
    assert.equal(wokeB.status, 200);
    assert.equal(wokeA.data.event, 'ROOM_RESUMED');
    assert.equal(wokeB.data.event, 'ROOM_RESUMED');
    assert.match(wokeA.data.instruction, /继续 \+5 轮/);
    assert.match(wokeA.data.instruction, /组员聊天室/);
    assert.ok(
      wokeA.data.humanMessages.some((m) => m.contentMd.includes('condition 成色字段'))
    );
  });
});
