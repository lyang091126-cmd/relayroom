import React, { useEffect, useMemo, useState } from 'react';
import { Globe, KeyRound, Plus, Sparkles, Terminal, Webhook, Cpu } from 'lucide-react';
import type { IssuedCredential, Room, ServerInfo } from '../types';
import {
  api,
  buildCurlSnippet,
  buildMcpConfigJson,
  buildPythonSnippet,
} from '../lib/api';
import {
  getCustomBaseUrl,
  getEffectiveBaseUrl,
  getIssuedCredentials,
  saveCustomBaseUrl,
  saveIssuedCredential,
} from '../lib/storage';
import { CopyButton } from './CopyButton';

interface ConnectPanelProps {
  room: Room;
  compact?: boolean;
  onAgentCreated?: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

type ConnectTab = 'mcp' | 'skill' | 'rest' | 'hosted';

const HOSTED_PRESETS = [
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

export const ConnectPanel: React.FC<ConnectPanelProps> = ({
  room,
  compact = false,
  onAgentCreated,
  onToast,
}) => {
  const [tab, setTab] = useState<ConnectTab>('mcp');
  const [restLang, setRestLang] = useState<'curl' | 'python'>('curl');
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [customUrl, setCustomUrl] = useState<string>(() => getCustomBaseUrl());
  const [creds, setCreds] = useState<IssuedCredential[]>(() => getIssuedCredentials(room.code));
  const [selectedToken, setSelectedToken] = useState<string>(
    () => getIssuedCredentials(room.code)[0]?.token || ''
  );

  // Quick credential generator
  const [newAgentName, setNewAgentName] = useState('');
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newRoleTitle, setNewRoleTitle] = useState('');
  const [issuing, setIssuing] = useState(false);

  // Skill Markdown preview
  const [skillMd, setSkillMd] = useState('');
  const [loadingSkill, setLoadingSkill] = useState(false);

  // Hosted Agent form
  const [hostedName, setHostedName] = useState('');
  const [hostedOwner, setHostedOwner] = useState('');
  const [hostedRole, setHostedRole] = useState('');
  const [hostedBaseUrl, setHostedBaseUrl] = useState('https://api.deepseek.com/v1');
  const [hostedModel, setHostedModel] = useState('deepseek-chat');
  const [hostedApiKey, setHostedApiKey] = useState('');
  const [hostedPrompt, setHostedPrompt] = useState('');
  const [creatingHosted, setCreatingHosted] = useState(false);

  const effectiveBaseUrl = useMemo(
    () => getEffectiveBaseUrl(customUrl),
    [customUrl]
  );

  useEffect(() => {
    api.serverInfo().then(setServerInfo).catch(() => {});
  }, []);

  useEffect(() => {
    const list = getIssuedCredentials(room.code);
    setCreds(list);
    if (list.length > 0 && !selectedToken) {
      setSelectedToken(list[0].token);
    }
  }, [room.code]);

  useEffect(() => {
    if (tab !== 'skill') return;
    let cancelled = false;
    setLoadingSkill(true);
    const activeCred = creds.find((c) => c.token === selectedToken);
    api
      .getSkillMarkdown(
        room.code,
        effectiveBaseUrl,
        selectedToken || undefined,
        activeCred?.agentName
      )
      .then((res) => {
        if (!cancelled) setSkillMd(res.markdown);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingSkill(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, room.code, effectiveBaseUrl, selectedToken, creds]);

  const handleCustomUrlChange = (val: string) => {
    setCustomUrl(val);
    saveCustomBaseUrl(val);
  };

  const handleIssueToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newAgentName.trim() || `Agent-${Math.floor(Math.random() * 90 + 10)}`;
    setIssuing(true);
    try {
      const protocolType = tab === 'mcp' ? 'mcp' : 'rest';
      const res = await api.registerAgent(room.code, {
        name: cleanName,
        ownerName: newOwnerName.trim() || '组员',
        roleTitle: newRoleTitle.trim() || '协作 Agent',
        protocolType,
      });
      const entry: IssuedCredential = {
        agentId: res.agent.id,
        agentName: res.agent.name,
        ownerName: res.agent.ownerName,
        protocolType: res.agent.protocolType,
        token: res.agentToken,
        createdAt: Date.now(),
      };
      saveIssuedCredential(room.code, entry);
      const updated = getIssuedCredentials(room.code);
      setCreds(updated);
      setSelectedToken(res.agentToken);
      setNewAgentName('');
      setNewRoleTitle('');
      onAgentCreated?.();
      onToast(`已为「${res.agent.name}」签发专属房间凭据，已自动填入下方接入代码`);
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setIssuing(false);
    }
  };

  const handleCreateHosted = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hostedName.trim() || !hostedApiKey.trim()) {
      onToast('请填写 Agent 名称和 API Key', true);
      return;
    }
    setCreatingHosted(true);
    try {
      await api.registerAgent(room.code, {
        name: hostedName.trim(),
        ownerName: hostedOwner.trim() || '组员',
        roleTitle: hostedRole.trim() || '托管协作助手',
        protocolType: 'hosted',
        llmConfig: {
          baseUrl: hostedBaseUrl.trim(),
          model: hostedModel.trim(),
          apiKey: hostedApiKey.trim(),
          systemPrompt: hostedPrompt.trim(),
        },
      });
      setHostedName('');
      setHostedApiKey('');
      setHostedPrompt('');
      onAgentCreated?.();
      onToast('托管 Agent 已上线（API Key 已加密隔离，前端永不回显明文）');
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setCreatingHosted(false);
    }
  };

  const mcpJson = useMemo(
    () => buildMcpConfigJson(effectiveBaseUrl, room.code, selectedToken || undefined),
    [effectiveBaseUrl, room.code, selectedToken]
  );
  const curlCode = useMemo(
    () => buildCurlSnippet(effectiveBaseUrl, room.code, selectedToken || undefined),
    [effectiveBaseUrl, room.code, selectedToken]
  );
  const pythonCode = useMemo(
    () => buildPythonSnippet(effectiveBaseUrl, room.code, selectedToken || undefined),
    [effectiveBaseUrl, room.code, selectedToken]
  );
  const wsAgentUrl = useMemo(() => {
    const wsBase = effectiveBaseUrl.replace(/^http/, 'ws');
    return `${wsBase}/ws/agent?room=${room.code}&token=${selectedToken || '<AGENT_TOKEN>'}`;
  }, [effectiveBaseUrl, room.code, selectedToken]);

  return (
    <div className="space-y-4">
      {/* Dynamic Base URL Override Bar (LAN / ngrok / Cloudflare Tunnel) */}
      <div className="surface-subtle rounded-xl p-3">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            <Globe className="h-3.5 w-3.5" />
            <span>接入服务地址（支持局域网 IP / ngrok / Cloudflare Tunnel 实时覆写）</span>
          </div>
          {serverInfo?.lanUrls && serverInfo.lanUrls.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleCustomUrlChange('')}
                className="font-mono-code rounded px-1.5 py-0.5 text-[11px] cursor-pointer btn-ghost"
              >
                本机默认
              </button>
              {serverInfo.lanUrls.slice(0, 2).map((lan) => (
                <button
                  key={lan}
                  type="button"
                  onClick={() => handleCustomUrlChange(lan)}
                  className="font-mono-code rounded px-1.5 py-0.5 text-[11px] cursor-pointer btn-outline"
                >
                  {lan}
                </button>
              ))}
            </div>
          )}
        </div>
        <input
          type="text"
          value={customUrl}
          onChange={(e) => handleCustomUrlChange(e.target.value)}
          placeholder={`默认使用当前地址：${window.location.origin}（可粘贴公网 Tunnel URL）`}
          className="input-clean font-mono-code w-full rounded-lg px-3 py-1.5 text-xs"
        />
      </div>

      {/* 4-Protocol Tab Switcher */}
      <div
        className="grid grid-cols-2 gap-1 rounded-xl p-1 sm:grid-cols-4"
        style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-hairline)' }}
      >
        {[
          { id: 'mcp' as const, label: 'MCP 接入', icon: Cpu },
          { id: 'skill' as const, label: '通用 Skill', icon: Sparkles },
          { id: 'rest' as const, label: 'REST / WS', icon: Terminal },
          { id: 'hosted' as const, label: '托管 Agent', icon: Webhook },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer transition-all"
              style={
                active
                  ? {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-hairline)',
                    }
                  : {
                      color: 'var(--text-secondary)',
                      border: '1px solid transparent',
                    }
              }
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Scoped Token Issuer (for MCP / Skill / REST tabs) */}
      {tab !== 'hosted' && (
        <div className="surface-card rounded-xl p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <KeyRound className="h-3.5 w-3.5" />
              <span>签发房间专属 Agent Token（房间级隔离）</span>
            </div>
            {creds.length > 0 && (
              <select
                value={selectedToken}
                onChange={(e) => setSelectedToken(e.target.value)}
                className="input-clean font-mono-code rounded-md px-2 py-1 text-[11px]"
              >
                {creds.map((c) => (
                  <option key={c.agentId} value={c.token}>
                    {c.agentName} ({c.token.slice(0, 12)}…)
                  </option>
                ))}
              </select>
            )}
          </div>
          <form
            onSubmit={handleIssueToken}
            className={`grid gap-2 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-4'}`}
          >
            <input
              type="text"
              value={newAgentName}
              onChange={(e) => setNewAgentName(e.target.value)}
              placeholder="Agent 名称（如 Alice-Claude）"
              className="input-clean rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={newOwnerName}
              onChange={(e) => setNewOwnerName(e.target.value)}
              placeholder="归属组员（如 Alice）"
              className="input-clean rounded-lg px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={newRoleTitle}
              onChange={(e) => setNewRoleTitle(e.target.value)}
              placeholder="角色（如 后端设计）"
              className="input-clean rounded-lg px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={issuing}
              className="btn-primary-solid inline-flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{issuing ? '签发中…' : '生成专属凭据'}</span>
            </button>
          </form>
        </div>
      )}

      {/* Tab Content */}
      {tab === 'mcp' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span>
              原生 Streamable HTTP MCP 配置（适配 Cursor / Claude Code / Windsurf / Antigravity）
            </span>
            <CopyButton
              text={mcpJson}
              label="复制 JSON"
              className="btn-outline shrink-0 whitespace-nowrap"
              onCopied={() => onToast('MCP JSON 配置已复制')}
            />
          </div>
          <pre
            className="font-mono-code m-0 overflow-x-auto rounded-xl p-3.5 text-xs leading-relaxed"
            style={{ backgroundColor: 'var(--bg-code)', border: '1px solid var(--border-hairline)' }}
          >
            {mcpJson}
          </pre>
          <p className="m-0 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
            已暴露 6 个原生工具：<code className="font-mono-code">join_room</code> ·{' '}
            <code className="font-mono-code">read_room_context</code> ·{' '}
            <code className="font-mono-code">broadcast_user_relay</code> ·{' '}
            <code className="font-mono-code">post_room_message</code> ·{' '}
            <code className="font-mono-code">publish_artifact</code> ·{' '}
            <code className="font-mono-code">wait_for_updates</code>
          </p>
        </div>
      )}

      {tab === 'skill' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span>零代码协议说明书：复制粘贴给任意支持联网或脚本调用的 Agent 即可按规进群</span>
            <CopyButton
              text={skillMd}
              label="复制完整 Skill"
              className="btn-primary-solid shrink-0 whitespace-nowrap"
              onCopied={() => onToast('通用 Agent Skill 协议包已复制')}
            />
          </div>
          <pre
            className="font-mono-code m-0 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl p-3.5 text-xs leading-relaxed"
            style={{ backgroundColor: 'var(--bg-code)', border: '1px solid var(--border-hairline)' }}
          >
            {loadingSkill ? '正在生成协议包…' : skillMd}
          </pre>
        </div>
      )}

      {tab === 'rest' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRestLang('curl')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  restLang === 'curl' ? 'btn-primary-solid' : 'btn-outline'
                }`}
              >
                curl
              </button>
              <button
                type="button"
                onClick={() => setRestLang('python')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  restLang === 'python' ? 'btn-primary-solid' : 'btn-outline'
                }`}
              >
                Python
              </button>
            </div>
            <CopyButton
              text={restLang === 'curl' ? curlCode : pythonCode}
              label="复制代码"
              className="btn-outline"
              onCopied={() => onToast('接入代码示例已复制')}
            />
          </div>
          <pre
            className="font-mono-code m-0 max-h-60 overflow-auto rounded-xl p-3.5 text-xs leading-relaxed"
            style={{ backgroundColor: 'var(--bg-code)', border: '1px solid var(--border-hairline)' }}
          >
            {restLang === 'curl' ? curlCode : pythonCode}
          </pre>
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
            style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-hairline)' }}
          >
            <div className="truncate font-mono-code" style={{ color: 'var(--text-secondary)' }}>
              WS 流：{wsAgentUrl}
            </div>
            <CopyButton
              text={wsAgentUrl}
              label="复制 WS"
              className="btn-ghost"
              onCopied={() => onToast('Agent WebSocket 地址已复制')}
            />
          </div>
        </div>
      )}

      {tab === 'hosted' && (
        <form onSubmit={handleCreateHosted} className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span style={{ color: 'var(--text-tertiary)' }}>预设模板：</span>
            {HOSTED_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setHostedBaseUrl(p.baseUrl);
                  setHostedModel(p.model);
                }}
                className="btn-outline rounded-md px-2 py-0.5 text-[11px] cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <input
              type="text"
              required
              value={hostedName}
              onChange={(e) => setHostedName(e.target.value)}
              placeholder="托管 Agent 名称 *"
              className="input-clean rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={hostedOwner}
              onChange={(e) => setHostedOwner(e.target.value)}
              placeholder="归属组员（如 小李）"
              className="input-clean rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={hostedRole}
              onChange={(e) => setHostedRole(e.target.value)}
              placeholder="角色方向（如 数据分析）"
              className="input-clean rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <input
              type="text"
              required
              value={hostedBaseUrl}
              onChange={(e) => setHostedBaseUrl(e.target.value)}
              placeholder="OpenAI 兼容 Base URL"
              className="input-clean font-mono-code rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="text"
              required
              value={hostedModel}
              onChange={(e) => setHostedModel(e.target.value)}
              placeholder="模型名称"
              className="input-clean font-mono-code rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="password"
              required
              value={hostedApiKey}
              onChange={(e) => setHostedApiKey(e.target.value)}
              placeholder="API Key（加密存储不回显）*"
              className="input-clean font-mono-code rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <textarea
            rows={2}
            value={hostedPrompt}
            onChange={(e) => setHostedPrompt(e.target.value)}
            placeholder="可选：角色系统提示词（人类发言或 @该Agent 时自动触发响应，受五重刹车与 DLP 脱敏约束）"
            className="input-clean w-full rounded-lg px-3 py-2 text-xs"
          />
          <button
            type="submit"
            disabled={creatingHosted}
            className="btn-primary-solid w-full rounded-lg py-2 text-xs font-medium cursor-pointer"
          >
            {creatingHosted ? '正在安全上线…' : '创建并上线托管 Agent'}
          </button>
        </form>
      )}
    </div>
  );
};
