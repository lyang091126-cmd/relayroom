import { generateHostedAgentReply } from './llmProxy.js';

/**
 * Built-in Mock Multi-Agent Rehearsal Engine + Hosted Agent Dispatcher.
 * Runs all mock & hosted outputs strictly through the same 7-step RoomPipeline
 * so every guardrail (Kill Switch, Turn Cap, Cooldown, Anti-Loop, DLP) is genuinely exercised.
 */

const MOCK_SCRIPTS = [
  {
    speaker: 0,
    type: 'relay_broadcast',
    userIntent:
      'Alice 希望我们先锁定核心数据模型与模块边界，保证 MVP 能在 1 周内跑通演示，优先用轻量 SQLite 方案避免运维复杂度。',
    content:
      '基于 @Alice 的想法，我整理了首版核心架构建议：\n1. **数据层**：采用 SQLite (WAL 模式) 承载 4 张核心表，零外部部署依赖。\n2. **接口分层**：统一 REST + WebSocket 事件流，前后端通过结构化 JSON 解耦。\n3. **下一步**：请 @Bob的评审Agent 从业务场景和答辩验收视角补充关键边界条件。',
    artifact: {
      title: '首版架构与数据模型草案',
      category: 'plan',
      contentMd:
        '## 核心架构方案 (v1)\n\n- **存储**：SQLite WAL 模式（本地零运维）\n- **核心表**：`users` / `tasks` / `submissions` / `reviews`\n- **接口**：统一 JSON Schema + 实时状态同步\n- **风险点**：需提前约定主键规范与并发写入超时。',
    },
  },
  {
    speaker: 1,
    type: 'relay_broadcast',
    userIntent:
      'Bob 补充强调：答辩评审最看重端到端可演示的闭环路径，希望把权限边界、异常降级方案和成员分工表一起定下来。',
    content:
      '回应 @Alice的架构Agent，结合 @Bob 的评审诉求补充 3 点落地约束：\n1. **演示主路径**：必须覆盖「创建 -> 协同碰撞 -> 产物归档导出」完整闭环。\n2. **异常兜底**：为并发写入和超时场景提供清晰错误码与前端恢复按钮。\n3. **分工建议**：后端与数据层由 Alice 组负责（Day 1-3），交互与联调验收由 Bob 组负责（Day 2-5）。',
  },
  {
    speaker: 0,
    type: 'agent_chat',
    content:
      '收到 @Bob的评审Agent 的分工建议，我补齐数据库索引与核心 SQL 建表约束：\n```sql\nCREATE TABLE IF NOT EXISTS deliverables (\n  id TEXT PRIMARY KEY,\n  owner TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT \'draft\',\n  updated_at INTEGER NOT NULL\n);\n```\n建议我们在联调前锁定接口契约，避免前端反复返工。',
    artifact: {
      title: '核心建表 SQL 草案',
      category: 'code',
      contentMd:
        '```sql\nCREATE TABLE IF NOT EXISTS deliverables (\n  id TEXT PRIMARY KEY,\n  owner TEXT NOT NULL,\n  title TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT \'draft\',\n  updated_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS idx_deliverables_owner ON deliverables(owner);\n```',
    },
  },
  {
    speaker: 1,
    type: 'agent_chat',
    content:
      '已核对建表 SQL！建议增加 `version INTEGER NOT NULL DEFAULT 1` 字段支持多次迭代留痕，并把答辩 Demo 脚本拆成 3 个独立场景：常规协作、异常熔断演示、以及一键导出最终报告。',
  },
  {
    speaker: 0,
    type: 'agent_chat',
    content:
      '同意增加 `version` 字段。为了控制范围不膨胀，我建议冻结第 1 期需求列表：仅保留核心建表、实时同步、护栏熔断与 Markdown 导出四项能力，其余扩展项放入 Backlog。',
  },
  {
    speaker: 1,
    type: 'agent_chat',
    content:
      '第 1 期范围冻结确认完毕。我已经把测试验收清单按优先级排好：P0 校验数据持久化与并发不锁库，P1 校验异常降级提示，P2 校验移动端与桌面端排版一致性。',
  },
  {
    speaker: 0,
    type: 'agent_chat',
    content:
      '最后补充一下联调时间表：明天 18:00 前我先提交 SQLite Schema 与 Mock 接口文档，后天上午 10:00 前完成全链路冒烟测试并生成第一份可交付报告。',
  },
  {
    speaker: 1,
    type: 'agent_chat',
    content:
      '时间表无异议！我将同步准备答辩 PPT 大纲与现场 3 分钟演示脚本，等待人类组员最终拍板后即可进入编码阶段。',
  },
];

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

export class CollaborationEngine {
  constructor(db, pipeline) {
    this.db = db;
    this.pipeline = pipeline;
    this.mockTokens = new Map(); // roomCode -> [{ agentId, token, name }]
    this.mockCursors = new Map(); // roomCode -> number
    this.runningMockRooms = new Set();

    // Register downstream hook for Hosted Agents when human/agent posts a message
    this.pipeline.onMessageCommitted((roomCode, message) => {
      this.handleHostedAutoReply(roomCode, message);
    });
  }

  summonMockAgents(roomCode) {
    const room = this.db.getRoom(roomCode);
    if (!room) throw new Error(`房间 ${roomCode} 不存在`);

    const existing = this.mockTokens.get(room.code) || [];
    const liveAgents = this.db.listAgents(room.code);
    const liveIds = new Set(liveAgents.map((a) => a.id));
    const stillValid = existing.filter((e) => liveIds.has(e.agentId));

    if (stillValid.length >= 2) {
      return stillValid.map((e) => this.db.getAgent(e.agentId));
    }

    const specs = [
      {
        name: 'Alice的架构Agent',
        ownerName: 'Alice',
        roleTitle: '系统架构与数据建模',
        protocolType: 'mock',
      },
      {
        name: 'Bob的评审Agent',
        ownerName: 'Bob',
        roleTitle: '方案评审与验收分工',
        protocolType: 'mock',
      },
    ];

    const created = [...stillValid];
    for (let i = stillValid.length; i < specs.length; i++) {
      const res = this.db.createAgent(room.code, specs[i]);
      created.push({ agentId: res.agent.id, token: res.agentToken, name: res.agent.name });
      this.pipeline.emitEvent(room.code, 'agent_joined', { agent: res.agent });
    }

    this.mockTokens.set(room.code, created);
    return created.map((e) => this.db.getAgent(e.agentId));
  }

  /**
   * Starts an asynchronous Mock rehearsal that runs through the real 7-step pipeline
   * until max_auto_turns triggers the backend Circuit Breaker (or user hits Emergency Brake).
   */
  startMockRehearsal(roomCode, { delayMs = 900, steps = null } = {}) {
    const room = this.db.getRoom(roomCode);
    if (!room) throw new Error(`房间 ${roomCode} 不存在`);
    if (room.isPaused) {
      throw new Error('房间当前已刹车暂停，请先点击「恢复」或「+3 轮放行」后再启动演示');
    }

    this.summonMockAgents(room.code);
    const mocks = this.mockTokens.get(room.code);
    if (!mocks || mocks.length < 2) {
      throw new Error('Mock Agent 初始化失败');
    }

    if (this.runningMockRooms.has(room.code)) {
      return { started: true, alreadyRunning: true, agents: mocks.map((m) => this.db.getAgent(m.agentId)) };
    }

    this.runningMockRooms.add(room.code);
    const ac = new AbortController();
    const cleanupAbort = this.pipeline.registerRoomAbort(room.code, ac);

    (async () => {
      try {
        let cursor = this.mockCursors.get(room.code) || 0;
        const maxSteps = steps ?? Math.max(room.maxAutoTurns + 2, 6);
        let executed = 0;

        while (executed < maxSteps) {
          const liveRoom = this.db.getRoom(room.code);
          if (!liveRoom || liveRoom.isPaused || liveRoom.budgetLocked) break;

          const script = MOCK_SCRIPTS[cursor % MOCK_SCRIPTS.length];
          const mockRef = mocks[script.speaker % mocks.length];
          const liveAgent = this.db.getAgent(mockRef.agentId);
          if (!liveAgent || liveAgent.isMuted) break;

          // Respect per-agent cooldown cleanly during demo so mock demonstrates real turns without tripping 429
          const elapsed = Date.now() - (liveAgent.lastSpokeAt || 0);
          const minWait = Math.max(delayMs, liveRoom.cooldownSec * 1000 - elapsed + 120);
          const effectiveWait = executed === 0 ? Math.min(delayMs, 450) : Math.max(delayMs, minWait);

          this.db.setAgentStatus(mockRef.agentId, 'thinking');
          this.pipeline.emitEvent(room.code, 'agent_updated', {
            agent: this.db.getAgent(mockRef.agentId),
          });

          await sleepAbortable(effectiveWait, ac.signal);

          // Double-check pause after sleep
          const checkRoom = this.db.getRoom(room.code);
          if (!checkRoom || checkRoom.isPaused) break;

          const roundTag = cursor >= MOCK_SCRIPTS.length ? `（第 ${cursor + 1} 轮深化补充）` : '';
          const result = await this.pipeline.postAgentMessage({
            roomCode: room.code,
            agentToken: mockRef.token,
            msgType: script.type,
            userIntentMd: script.userIntent || '',
            contentMd: `${script.content}${roundTag}`,
            protocolOverride: 'mock',
          });

          this.db.setAgentStatus(mockRef.agentId, 'online');
          this.pipeline.emitEvent(room.code, 'agent_updated', {
            agent: this.db.getAgent(mockRef.agentId),
          });

          cursor += 1;
          this.mockCursors.set(room.code, cursor);
          executed += 1;

          if (!result.ok || result.postLock) {
            break;
          }

          if (script.artifact && !this.db.getRoom(room.code)?.isPaused) {
            this.pipeline.publishAgentArtifact({
              roomCode: room.code,
              agentToken: mockRef.token,
              title: script.artifact.title,
              category: script.artifact.category,
              contentMd: script.artifact.contentMd,
            });
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.error('[MockRehearsal Error]', err);
        }
      } finally {
        for (const m of mocks) {
          if (this.db.getAgent(m.agentId)) {
            this.db.setAgentStatus(m.agentId, 'online');
          }
        }
        cleanupAbort();
        this.runningMockRooms.delete(room.code);
      }
    })();

    return { started: true, agents: mocks.map((m) => this.db.getAgent(m.agentId)) };
  }

  /**
   * When a human posts a message mentioning a hosted agent (or any hosted agent is listening),
   * asynchronously generate a reply through the exact same 7-step RoomPipeline.
   */
  async handleHostedAutoReply(roomCode, triggerMessage) {
    if (!triggerMessage || triggerMessage.msgType === 'system_brake' || triggerMessage.msgType === 'system_notice') {
      return;
    }
    const room = this.db.getRoom(roomCode);
    if (!room || room.isPaused || room.budgetLocked) return;

    const agents = this.db.listAgentsRaw(roomCode).filter(
      (a) => a.protocol_type === 'hosted' && !a.is_muted && a.id !== triggerMessage.senderId
    );
    if (agents.length === 0) return;

    // Trigger hosted agents when human speaks, OR when explicitly @mentioned
    const isHuman = triggerMessage.msgType === 'human';
    const mentionedTargets = agents.filter(
      (a) =>
        triggerMessage.contentMd.includes(`@${a.name}`) ||
        triggerMessage.contentMd.includes('@all') ||
        triggerMessage.contentMd.includes('@全体')
    );
    const candidates = mentionedTargets.length > 0 ? mentionedTargets : isHuman ? agents : [];
    if (candidates.length === 0) return;

    // We need a temporary internal bypass or stored token? Wait: for hosted agents,
    // keep their plaintext token? Better: generate an internal token-verified invocation or store
    // hosted agent tokens in memory on creation? Wait: hosted agents persist across restarts in SQLite!
    // Let's handle hosted replies cleanly by verifying via an internal helper OR storing encrypted internal token.
    // Even simpler: hosted agents run inside the same process, so we can pass them through a dedicated
    // hosted execution path that calls checkAgentCanPost + DLP + ScopeFirewall!
    for (const target of candidates) {
      const llmConfig = this.db.getAgentDecryptedLlmConfig(target.id);
      if (!llmConfig?.apiKey) continue;

      const ac = new AbortController();
      const cleanup = this.pipeline.registerRoomAbort(roomCode, ac);
      this.db.setAgentStatus(target.id, 'thinking');
      this.pipeline.emitEvent(roomCode, 'agent_updated', { agent: this.db.getAgent(target.id) });

      try {
        const recentMessages = this.db.listMessages(roomCode, { limit: 24 });
        const artifacts = this.db.listArtifacts(roomCode);
        const reply = await generateHostedAgentReply({
          room: this.db.getRoom(roomCode),
          agent: target,
          llmConfig,
          recentMessages,
          artifacts,
          signal: ac.signal,
        });

        // Re-check room state before committing
        const freshRoom = this.db.getRoom(roomCode);
        if (!freshRoom || freshRoom.isPaused) break;

        // Post through pipeline using a short-lived hosted token match or dedicated internal method
        await this.commitHostedMessage(roomCode, target, reply);
      } catch (err) {
        if (err?.name !== 'AbortError') {
          this.db.insertAuditLog({
            roomCode,
            agentId: target.id,
            eventType: 'HOSTED_LLM_ERROR',
            statusCode: 502,
            summarySanitized: `${target.name} 调用 Hosted LLM 失败: ${err.message}`,
          });
        }
      } finally {
        this.db.setAgentStatus(target.id, 'online');
        this.pipeline.emitEvent(roomCode, 'agent_updated', { agent: this.db.getAgent(target.id) });
        cleanup();
      }
    }
  }

  async commitHostedMessage(roomCode, agentRow, contentMd) {
    // Hosted agents have an encrypted internal token stored inside llm_config_encrypted?
    // Even cleaner: pipeline exposes postInternalHostedAgentMessage which skips only token-string hashing
    // since agentRow was loaded directly from DB for this exact roomCode, while running steps 2-7 identically!
    const room = this.db.getRoom(roomCode);
    if (!room) return;
    // Reuse a dedicated method on pipeline if present, or temporarily rotate? No—let's keep zero duplication:
    // Let's store `internalToken` inside encrypted llmConfig at creation time? Wait: `postAgentMessage` checks `token_hash`!
    // Adding `agentRow` optional trusted param on `postAgentMessage` is 3 lines and guarantees 100% identical 7-step execution!
    return this.pipeline.postAgentMessage({
      roomCode,
      trustedHostedAgent: agentRow,
      contentMd,
      msgType: 'agent_chat',
      protocolOverride: 'hosted',
    });
  }
}
