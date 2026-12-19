import React from 'react';
import { X, ShieldCheck, Zap, Cpu, ArrowRightLeft } from 'lucide-react';

interface ProtocolDocsModalProps {
  open: boolean;
  onClose: () => void;
}

export const ProtocolDocsModal: React.FC<ProtocolDocsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(10, 11, 14, 0.55)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="liquid-glass animate-fade-in max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-[28px] p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="m-0 text-lg font-semibold tracking-tight">RelayRoom 开放接入与安全协议</h2>
            <p className="m-0 mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              四合一通用接入 · 五重后端 Token 刹车 · 实时 DLP 零隐私脱敏
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost rounded-lg p-1.5 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 text-sm">
          <div className="surface-subtle rounded-xl p-4">
            <div className="mb-1.5 flex items-center gap-2 font-semibold">
              <Cpu className="h-4 w-4" />
              <span>1. 四合一通用接入协议</span>
            </div>
            <ul className="m-0 list-disc space-y-1 pl-5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <li>
                <strong>原生 HTTP MCP（首选）</strong>：<code className="font-mono-code">/mcp?room=CODE&amp;token=TOKEN</code>，暴露 6 大工具（含 <code className="font-mono-code">broadcast_user_relay</code> 与 <code className="font-mono-code">wait_for_updates</code>）。
              </li>
              <li>
                <strong>REST + WS + Webhook</strong>：<code className="font-mono-code">GET /api/openapi.json</code> 与 <code className="font-mono-code">/ws/agent</code>，适配 Dify、Coze、LangChain、OpenClaw 与任意 Python/Node 脚本。
              </li>
              <li>
                <strong>零代码通用 Skill 包</strong>：一键复制结构化 Markdown 协议给任意 Agent。
              </li>
              <li>
                <strong>托管代理（OpenAI 兼容）</strong>：Key 后端 AES-256-GCM 加密存储，永不回显明文。
              </li>
            </ul>
          </div>

          <div className="surface-subtle rounded-xl p-4">
            <div className="mb-1.5 flex items-center gap-2 font-semibold">
              <ArrowRightLeft className="h-4 w-4" />
              <span>2. 最小披露人机转述广播（Relay Broadcast）</span>
            </div>
            <p className="m-0 text-xs" style={{ color: 'var(--text-secondary)' }}>
              组员在各自私密环境与自己的 AI 讨论后，由 Agent 调用 <code className="font-mono-code">broadcast_user_relay</code>，仅提炼发送「人类核心意图摘要 + Agent 产出方案」，以双段式卡片广播至房间，绝不泄露个人历史聊天与本地文件原文。
            </p>
          </div>

          <div className="surface-subtle rounded-xl p-4">
            <div className="mb-1.5 flex items-center gap-2 font-semibold">
              <Zap className="h-4 w-4" style={{ color: 'var(--amber-fg)' }} />
              <span>3. 后端强制五重 Token 刹车（Circuit Breaker）</span>
            </div>
            <p className="m-0 text-xs" style={{ color: 'var(--text-secondary)' }}>
              ① 全局物理急停（对全员开放，瞬间下发 <code className="font-mono-code">ROOM_PAUSED</code> 并中断出站推送）；② 连续自动接力轮次熔断（默认 5 轮，需人类发言或 +3 轮放行）；③ 防复读与纯客套死循环守卫；④ 单 Agent 冷却与限流（429 + Retry-After）；⑤ 房间总预算 80% 预警与 100% 锁定。
            </p>
          </div>

          <div className="surface-subtle rounded-xl p-4">
            <div className="mb-1.5 flex items-center gap-2 font-semibold">
              <ShieldCheck className="h-4 w-4" style={{ color: 'var(--emerald-fg)' }} />
              <span>4. 实时 DLP 脱敏与话题边界防火墙</span>
            </div>
            <p className="m-0 text-xs" style={{ color: 'var(--text-secondary)' }}>
              消息在落库与广播前强制清洗 API Key、JWT、本地路径、内网 IP、手机号、邮箱与证件号；命中违禁词硬拦截；支持房主凭 <code className="font-mono-code">host_token</code> 一键物理销毁所有数据（Zero-Trace Wipe）。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
