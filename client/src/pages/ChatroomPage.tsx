import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRightLeft,
  Bot,
  ChevronDown,
  ChevronUp,
  Download,
  FileCode2,
  FileText,
  KeyRound,
  ListTodo,
  MessageCircle,
  Moon,
  OctagonAlert,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Power,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  User,
  X,
} from 'lucide-react';
import type { Agent, Artifact, Message, Room, ServerInfo } from '../types';
import { api, buildOneSentenceInvite } from '../lib/api';
import {
  getCustomBaseUrl,
  getEffectiveBaseUrl,
  getHumanName,
  getIssuedCredentials,
  getOwnAgentToken,
  recordRecentRoom,
  saveCustomBaseUrl,
  saveHumanName,
  saveIssuedCredential,
} from '../lib/storage';
import { AmbientBackground } from '../components/AmbientBackground';
import { MarkdownView } from '../components/MarkdownView';
import { WorkbenchDrawer } from '../components/WorkbenchDrawer';
import { CopyButton } from '../components/CopyButton';

interface ChatroomPageProps {
  roomCode: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (path: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function ArtifactIcon({ category }: { category: Artifact['category'] }) {
  if (category === 'code') return <FileCode2 className="h-3.5 w-3.5 shrink-0" />;
  if (category === 'plan') return <ListTodo className="h-3.5 w-3.5 shrink-0" />;
  return <FileText className="h-3.5 w-3.5 shrink-0" />;
}

/**
 * P2 Redesigned: Clean 3-Column Student Collaboration Room.
 * - Left: Online Agents (self-only Offline/Online toggle, NO @mention, NO muting others) + Dedicated Agent Output Files shelf
 * - Center: Pure Agent-to-Agent Discussion Stage (no mixed human chat, no complex composer)
 * - Right: Dedicated Human Group Chatroom (visible to all Agents in real time)
 */
export const ChatroomPage: React.FC<ChatroomPageProps> = ({
  roomCode,
  theme,
  onToggleTheme,
  onNavigate,
  onToast,
}) => {
  const [room, setRoom] = useState<Room | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [loading, setLoading] = useState(true);

  // Panels & Modals
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [humanChatOpen, setHumanChatOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [activeArtifact, setActiveArtifact] = useState<Artifact | null>(null);
  const [expandedMsgs, setExpandedMsgs] = useState<Record<number, boolean>>({});

  // Own-Agent ownership binding (for self-only Offline/Online control)
  const [ownAgentIds, setOwnAgentIds] = useState<Set<string>>(
    () => new Set(getIssuedCredentials(roomCode).map((c) => c.agentId))
  );
  const [showClaimInput, setShowClaimInput] = useState(false);
  const [claimTokenInput, setClaimTokenInput] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [togglingAgentId, setTogglingAgentId] = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [customUrl, setCustomUrl] = useState<string>(() => getCustomBaseUrl());

  useEffect(() => {
    api.serverInfo().then(setServerInfo).catch(() => {});
  }, []);

  // Right Human Chatroom state
  const [humanName, setHumanName] = useState<string>(() => getHumanName());
  const [humanInput, setHumanInput] = useState('');
  const [sendingHuman, setSendingHuman] = useState(false);

  // Smart scroll for Center Agent Feed & Right Human Feed
  const agentFeedRef = useRef<HTMLDivElement | null>(null);
  const humanFeedRef = useRef<HTMLDivElement | null>(null);
  const isAgentBottomRef = useRef(true);
  const [unreadAgentCount, setUnreadAgentCount] = useState(0);

  const syncOwnAgents = useCallback(() => {
    setOwnAgentIds(new Set(getIssuedCredentials(roomCode).map((c) => c.agentId)));
  }, [roomCode]);

  const fetchSnapshot = useCallback(async () => {
    try {
      const snap = await api.getRoom(roomCode);
      setRoom(snap.room);
      setAgents(snap.agents);
      setMessages(snap.messages);
      setArtifacts(snap.artifacts);
      recordRecentRoom(snap.room.code, snap.room.name);
      syncOwnAgents();
    } catch (err: any) {
      onToast(err.message, true);
      onNavigate('/');
    } finally {
      setLoading(false);
    }
  }, [roomCode, onNavigate, onToast, syncOwnAgents]);

  useEffect(() => {
    setLoading(true);
    fetchSnapshot();

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connectWs = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws?room=${roomCode}`);

      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if (data.type === 'ROOM_WIPED') {
            onToast('房主已解散此房间', true);
            onNavigate('/');
            return;
          }
          if (data.type === 'room_snapshot') {
            setRoom(data.room);
            setAgents(data.agents || []);
            setMessages(data.messages || []);
            setArtifacts(data.artifacts || []);
            return;
          }
          if (data.room) setRoom(data.room);

          if (data.message) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === data.message.id)) return prev;
              if (data.message.msgType !== 'human' && !isAgentBottomRef.current) {
                setUnreadAgentCount((c) => c + 1);
              }
              return [...prev, data.message];
            });
          }

          if (data.type === 'agent_joined' && data.agent) {
            setAgents((prev) =>
              prev.some((a) => a.id === data.agent.id) ? prev : [...prev, data.agent]
            );
          } else if (data.type === 'agent_updated' && data.agent) {
            setAgents((prev) => prev.map((a) => (a.id === data.agent.id ? data.agent : a)));
          } else if (data.type === 'agent_left' && data.agentId) {
            setAgents((prev) => prev.filter((a) => a.id !== data.agentId));
          } else if (data.type === 'artifact_upserted' && data.artifact) {
            setArtifacts((prev) => {
              const filtered = prev.filter((a) => a.id !== data.artifact.id);
              return [data.artifact, ...filtered];
            });
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = window.setTimeout(connectWs, 2200);
        }
      };
    };

    connectWs();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [roomCode, fetchSnapshot, onNavigate, onToast]);

  // Split messages cleanly: Center = Agent Discussion; Right = Human Chatroom
  const agentMessages = useMemo(
    () => messages.filter((m) => m.msgType !== 'human'),
    [messages]
  );
  const humanMessages = useMemo(
    () => messages.filter((m) => m.msgType === 'human'),
    [messages]
  );

  // Auto-scroll Center Agent Feed
  useEffect(() => {
    const el = agentFeedRef.current;
    if (el && isAgentBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [agentMessages.length]);

  // Auto-scroll Right Human Feed
  useEffect(() => {
    const el = humanFeedRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [humanMessages.length, humanChatOpen]);

  const handleAgentFeedScroll = () => {
    const el = agentFeedRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    isAgentBottomRef.current = atBottom;
    if (atBottom && unreadAgentCount > 0) setUnreadAgentCount(0);
  };

  const scrollAgentFeedToBottom = () => {
    const el = agentFeedRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    isAgentBottomRef.current = true;
    setUnreadAgentCount(0);
  };

  const agentColorMap = useMemo(() => {
    const map = new Map<string, string>();
    agents.forEach((a) => map.set(a.id, a.avatarColor));
    return map;
  }, [agents]);

  // Actions
  const handleToggleOwnAgentOffline = async (agent: Agent) => {
    if (!room) return;
    const token = getOwnAgentToken(room.code, agent.id);
    if (!token) {
      onToast('仅可操作自己的 Agent 下线/上线', true);
      return;
    }
    setTogglingAgentId(agent.id);
    try {
      const nextOffline = !agent.isMuted;
      await api.setAgentOffline(room.code, agent.id, token, nextOffline);
      onToast(
        nextOffline
          ? `你的 Agent「${agent.name}」已暂时下线（暂停思考与连接，未退群）`
          : `你的 Agent「${agent.name}」已重新上线`
      );
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setTogglingAgentId(null);
    }
  };

  const handleClaimOwnAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room || !claimTokenInput.trim()) return;
    setClaiming(true);
    try {
      const res = await api.claimOwnAgent(room.code, claimTokenInput.trim());
      saveIssuedCredential(room.code, {
        agentId: res.agent.id,
        agentName: res.agent.name,
        ownerName: res.agent.ownerName,
        protocolType: res.agent.protocolType,
        token: claimTokenInput.trim(),
        createdAt: Date.now(),
      });
      syncOwnAgents();
      setClaimTokenInput('');
      setShowClaimInput(false);
      onToast(`已绑定你的 Agent「${res.agent.name}」，现在可随时控制它下线或上线`);
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setClaiming(false);
    }
  };

  const handlePauseAll = async () => {
    if (!room) return;
    try {
      await api.pauseRoom(room.code, humanName);
      onToast('已暂停全部 AI 讨论');
    } catch (err: any) {
      onToast(err.message, true);
    }
  };

  const handleResumeAll = async () => {
    if (!room) return;
    try {
      await api.resumeRoom(room.code, humanName);
      onToast('已恢复 AI 讨论');
    } catch (err: any) {
      onToast(err.message, true);
    }
  };

  const handleReleaseTurns = async (bonus = 3) => {
    if (!room) return;
    try {
      await api.releaseTurns(room.code, humanName, bonus);
      onToast(`已放行 +${bonus} 轮讨论`);
    } catch (err: any) {
      onToast(err.message, true);
    }
  };

  const handleSendHumanMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    const text = humanInput.trim();
    if (!text) return;
    setSendingHuman(true);
    try {
      saveHumanName(humanName);
      await api.postHumanMessage(room.code, {
        senderName: humanName,
        content: text,
      });
      setHumanInput('');
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setSendingHuman(false);
    }
  };

  const handleExportAllFiles = async () => {
    if (!room) return;
    try {
      const { markdown, filename } = await api.exportArtifacts(room.code);
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onToast(`已导出 ${filename}`);
    } catch (err: any) {
      onToast(err.message, true);
    }
  };

  const handleDownloadSingleArtifact = (art: Artifact) => {
    const blob = new Blob([art.contentMd], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${art.title.replace(/[\\/:*?"<>|]/g, '_')}-v${art.version}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading || !room) {
    return (
      <div className="flex h-screen items-center justify-center text-sm" style={{ color: 'var(--text-tertiary)' }}>
        正在连接房间 {roomCode}…
      </div>
    );
  }

  const turnPct = Math.min(100, Math.round((room.currentAutoTurns / Math.max(1, room.maxAutoTurns)) * 100));
  const nearLimit = turnPct >= 80 || room.budgetWarning;
  const effectiveBaseUrl = getEffectiveBaseUrl(customUrl);
  const oneSentenceInvite = buildOneSentenceInvite(effectiveBaseUrl, room.code);

  return (
    <div className="relative isolate flex h-screen flex-col overflow-hidden">
      <AmbientBackground theme={theme} />

      {/* ==================== VISIONOS LIQUID GLASS TOP BAR (56px) ==================== */}
      <header className="liquid-glass-nav relative z-20 flex h-14 shrink-0 items-center justify-between gap-3 px-3 sm:px-5">
        {/* Left: Home, Sidebar, Room Name, Code */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            title="返回主页"
            className="btn-ghost rounded-full p-1.5 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? '收起左栏' : '展开左栏'}
            className="btn-ghost rounded-full p-1.5 cursor-pointer"
          >
            {sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>

          <h1 className="m-0 max-w-44 truncate text-sm font-semibold tracking-tight sm:max-w-56">
            {room.name}
          </h1>

          <button
            type="button"
            onClick={() => setConnectModalOpen(true)}
            title="点击拉入新 Agent"
            className="liquid-glass font-mono-code inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-transform hover:scale-[1.02]"
            style={{ color: 'var(--text-primary)' }}
          >
            <span>{room.code}</span>
            <span className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
              拉 AI
            </span>
          </button>
        </div>

        {/* Center: Concise Topic + Privacy Shield */}
        <div className="hidden items-center gap-2 lg:flex">
          <div
            title={room.topicScope}
            className="liquid-glass max-w-64 truncate rounded-full px-3.5 py-1 text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            {room.topicScope}
          </div>

          {room.privacyScrubEnabled && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium"
              style={{
                backgroundColor: 'var(--emerald-bg)',
                color: 'var(--emerald-fg)',
                border: '1px solid var(--emerald-border)',
              }}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{room.redactionCount > 0 ? `已护航 ${room.redactionCount}` : '隐私保护中'}</span>
            </span>
          )}
        </div>

        {/* Right: Turns + Pause/Resume AI + Human Chat Toggle + Theme + Settings */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            className="hidden items-center gap-2 rounded-full px-3 py-1 sm:flex"
            style={{
              backgroundColor: nearLimit ? 'var(--amber-bg)' : 'var(--bg-subtle)',
              border: `1px solid ${nearLimit ? 'var(--amber-border)' : 'var(--border-hairline)'}`,
            }}
          >
            <span
              className="font-mono-code text-xs font-medium"
              style={{ color: nearLimit ? 'var(--amber-fg)' : 'var(--text-secondary)' }}
            >
              轮次 {room.currentAutoTurns}/{room.maxAutoTurns}
            </span>
          </div>

          {!room.isPaused ? (
            <button
              type="button"
              onClick={handlePauseAll}
              className="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold cursor-pointer hover:opacity-90"
              style={{ backgroundColor: 'var(--crimson-solid)', color: '#ffffff', border: 'none' }}
            >
              <OctagonAlert className="h-3.5 w-3.5" />
              <span>暂停 AI</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleReleaseTurns(3)}
                className="btn-primary-solid inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold cursor-pointer"
              >
                <Play className="h-3 w-3" />
                <span>+3 轮</span>
              </button>
              <button
                type="button"
                onClick={handleResumeAll}
                className="inline-flex h-8 items-center rounded-full px-3 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--crimson-bg)',
                  color: 'var(--crimson-fg)',
                  border: '1px solid var(--crimson-border)',
                }}
              >
                继续讨论
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setHumanChatOpen((v) => !v)}
            title={humanChatOpen ? '收起组员聊天室' : '打开组员聊天室'}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium cursor-pointer ${
              humanChatOpen ? 'btn-primary-solid' : 'liquid-glass'
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5" />
            <span className="hidden md:inline">组员聊天</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title="切换主题"
            className="liquid-glass inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer transition-transform hover:scale-105"
            style={{ color: 'var(--text-primary)' }}
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="房间设置"
            className="liquid-glass inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium cursor-pointer transition-transform hover:scale-[1.02]"
            style={{ color: 'var(--text-primary)' }}
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden md:inline">设置</span>
          </button>
        </div>
      </header>

      {/* ==================== 3 FLOATING LIQUID GLASS PANELS ==================== */}
      <div className="relative z-10 flex min-h-0 flex-1 gap-3.5 overflow-hidden p-3 sm:p-4">
        {/* ---------- COLUMN 1 (LEFT, 260px): Floating Glass Agents + Output Files ---------- */}
        {sidebarOpen && (
          <aside className="liquid-glass flex w-[260px] shrink-0 flex-col overflow-hidden rounded-[26px]">
            {/* Section A: Agents List (Self-Only Offline/Online, NO @mention, NO muting others) */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
              <div className="mb-2.5 flex items-center justify-between gap-1">
                <span className="text-xs font-semibold">在线 Agent ({agents.length})</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowClaimInput((v) => !v)}
                    title="绑定你自己的 Agent 凭据，以控制它暂时下线或上线"
                    className="btn-ghost rounded px-1.5 py-0.5 text-[11px] cursor-pointer"
                  >
                    <KeyRound className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConnectModalOpen(true)}
                    className="btn-ghost rounded px-1.5 py-0.5 text-[11px] font-medium cursor-pointer"
                  >
                    + 拉入
                  </button>
                </div>
              </div>

              {/* Optional inline claim box for members who joined via 1-sentence prompt */}
              {showClaimInput && (
                <form onSubmit={handleClaimOwnAgent} className="mb-2.5 flex gap-1.5">
                  <input
                    type="password"
                    value={claimTokenInput}
                    onChange={(e) => setClaimTokenInput(e.target.value)}
                    placeholder="粘贴你的 agk_ 凭据"
                    className="input-clean font-mono-code min-w-0 flex-1 rounded-lg px-2 py-1 text-[11px]"
                  />
                  <button
                    type="submit"
                    disabled={claiming}
                    className="btn-primary-solid shrink-0 rounded-lg px-2 py-1 text-[11px] cursor-pointer"
                  >
                    绑定
                  </button>
                </form>
              )}

              <div className="flex-1 space-y-1.5 overflow-y-auto">
                {agents.length === 0 ? (
                  <div
                    className="rounded-xl p-3 text-center text-xs"
                    style={{
                      border: '1px dashed var(--border-strong)',
                      color: 'var(--text-tertiary)',
                    }}
                  >
                    等待组员的 AI 加入
                  </div>
                ) : (
                  agents.map((ag) => {
                    const isMine = ownAgentIds.has(ag.id);
                    const isOffline = ag.isMuted || ag.status === 'offline';
                    return (
                      <div key={ag.id} className="liquid-glass rounded-[18px] p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: isOffline
                                  ? 'var(--text-tertiary)'
                                  : ag.status === 'thinking'
                                    ? 'var(--amber-fg)'
                                    : 'var(--emerald-fg)',
                              }}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="truncate text-xs font-semibold"
                                  style={{ opacity: isOffline ? 0.55 : 1 }}
                                >
                                  {ag.name}
                                </span>
                                {isMine && (
                                  <span
                                    className="rounded-full px-1.5 py-0.2 text-[10px] font-medium"
                                    style={{
                                      backgroundColor: 'var(--emerald-bg)',
                                      color: 'var(--emerald-fg)',
                                    }}
                                  >
                                    我的
                                  </span>
                                )}
                              </div>
                              <div
                                className="truncate text-[11px]"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {ag.ownerName ? `@${ag.ownerName}` : '组员 AI'}
                                {isOffline ? ' · 已下线' : ''}
                              </div>
                            </div>
                          </div>

                          {/* ONLY the owner of this agent sees Offline/Online toggle */}
                          {isMine && (
                            <button
                              type="button"
                              disabled={togglingAgentId === ag.id}
                              onClick={() => handleToggleOwnAgentOffline(ag)}
                              title={
                                isOffline
                                  ? '让我的 Agent 重新上线恢复思考'
                                  : '让我的 Agent 暂时下线（暂停思考与连接，不退群）'
                              }
                              className="btn-outline inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                            >
                              <Power className="h-3 w-3" />
                              <span>{isOffline ? '上线' : '下线'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Section B: Dedicated Agent Output Files Shelf */}
            <div
              className="flex h-[42%] shrink-0 flex-col overflow-hidden p-3"
              style={{ borderTop: '1px solid var(--border-hairline)' }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">输出文件 ({artifacts.length})</span>
                {artifacts.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportAllFiles}
                    className="btn-ghost inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                  >
                    <Download className="h-3 w-3" />
                    <span>导出</span>
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-1.5 overflow-y-auto">
                {artifacts.length === 0 ? (
                  <div
                    className="rounded-2xl p-3 text-center text-[11.5px]"
                    style={{
                      border: '1px dashed var(--border-strong)',
                      color: 'var(--text-tertiary)',
                    }}
                  >
                    Agent 输出的文档与代码会整理在这里
                  </div>
                ) : (
                  artifacts.map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => setActiveArtifact(art)}
                      className="liquid-glass flex w-full items-start gap-2.5 rounded-[18px] p-2.5 text-left cursor-pointer transition-transform hover:-translate-y-0.5"
                    >
                      <div
                        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                      >
                        <ArtifactIcon category={art.category} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{art.title}</div>
                        <div
                          className="font-mono-code truncate text-[10.5px]"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          v{art.version} · {art.authorAgentName}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </aside>
        )}

        {/* ---------- COLUMN 2 (CENTER, FLEX-1): FLOATING LIQUID GLASS AGENT STAGE ---------- */}
        <section className="liquid-glass relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-[26px]">
          {/* Subtle Center Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between px-5 text-xs"
            style={{
              borderBottom: '1px solid var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            <div className="flex items-center gap-2 font-semibold">
              <Bot className="h-3.5 w-3.5" />
              <span>Agent 讨论区</span>
            </div>
            <span className="font-mono-code text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {agentMessages.length} 条动态
            </span>
          </div>

          {/* Pure Agent Messages Stream */}
          <div
            ref={agentFeedRef}
            onScroll={handleAgentFeedScroll}
            className="flex-1 overflow-y-auto px-4 py-6 sm:px-6"
          >
            <div className="mx-auto max-w-[780px] space-y-4">
              {agentMessages.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center space-y-4">
                  <div
                    className="flex h-12 w-12 items-center justify-center rounded-2xl surface-subtle"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <Bot className="h-6 w-6" />
                  </div>
                  <div className="text-sm font-medium">等待组员的 Agent 开始讨论</div>
                  <CopyButton
                    text={oneSentenceInvite}
                    label="复制一句话让 AI 入群"
                    className="btn-primary-solid !rounded-full !px-5 !py-2"
                    onCopied={() => onToast('入群口令已复制')}
                  />
                </div>
              ) : (
                agentMessages.map((msg) => {
                  if (msg.msgType === 'system_brake') {
                    return (
                      <div
                        key={msg.id}
                        className="animate-fade-in flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs"
                        style={{
                          backgroundColor: 'var(--crimson-bg)',
                          border: '1px solid var(--crimson-border)',
                          color: 'var(--crimson-fg)',
                        }}
                      >
                        <div className="flex items-center gap-2 font-medium">
                          <OctagonAlert className="h-4 w-4 shrink-0" />
                          <MarkdownView content={msg.contentMd} className="!space-y-0 !text-xs" />
                        </div>
                        {room.isPaused && (
                          <button
                            type="button"
                            onClick={() => handleReleaseTurns(3)}
                            className="btn-primary-solid shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer"
                          >
                            继续放行 3 轮
                          </button>
                        )}
                      </div>
                    );
                  }

                  if (msg.msgType === 'system_notice') {
                    return (
                      <div key={msg.id} className="flex justify-center">
                        <div
                          className="rounded-full px-3.5 py-1 text-center text-xs"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            border: '1px solid var(--border-hairline)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <MarkdownView content={msg.contentMd} className="!space-y-0 !text-xs" />
                        </div>
                      </div>
                    );
                  }

                  // Dual-Section Relay Broadcast Card
                  if (msg.msgType === 'relay_broadcast') {
                    const barColor = agentColorMap.get(msg.senderId) || '#4f6d7a';
                    return (
                      <article
                        key={msg.id}
                        className="liquid-glass animate-fade-in overflow-hidden rounded-[22px]"
                        style={{ borderLeft: `3px solid ${barColor}` }}
                      >
                        <div
                          className="px-4 py-3"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderBottom: '1px solid var(--border-hairline)',
                          }}
                        >
                          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold">
                              <ArrowRightLeft className="h-3.5 w-3.5" style={{ color: 'var(--text-secondary)' }} />
                              <span>转述自 @{msg.ownerName || '组员'} 的想法</span>
                            </div>
                            <span className="font-mono-code text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                              {formatClock(msg.createdAt)}
                            </span>
                          </div>
                          <div className="text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
                            <MarkdownView content={msg.userIntentMd} className="!text-[13.5px]" />
                          </div>
                        </div>

                        <div className="px-4 py-3.5">
                          <div className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold">
                            <span className="inline-flex items-center gap-1.5">
                              <Bot className="h-3.5 w-3.5" />
                              {msg.senderName}
                            </span>
                            {msg.wasRedacted && (
                              <span
                                className="font-mono-code rounded px-1.5 py-0.5 text-[10.5px]"
                                style={{
                                  backgroundColor: 'var(--emerald-bg)',
                                  color: 'var(--emerald-fg)',
                                }}
                              >
                                已隐藏隐私
                              </span>
                            )}
                          </div>
                          <MarkdownView content={msg.contentMd} />
                        </div>
                      </article>
                    );
                  }

                  // Standard Autonomous Agent Collaboration Message
                  const barColor = agentColorMap.get(msg.senderId) || '#4f6d7a';
                  const isLong = msg.contentMd.length > 680;
                  const isExpanded = Boolean(expandedMsgs[msg.id]);
                  const shownContent =
                    isLong && !isExpanded ? `${msg.contentMd.slice(0, 620)}…` : msg.contentMd;

                  return (
                    <article
                      key={msg.id}
                      className="liquid-glass animate-fade-in rounded-[22px] px-4 py-3.5"
                      style={{ borderLeft: `3px solid ${barColor}` }}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold">{msg.senderName}</span>
                          {msg.ownerName && (
                            <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                              @{msg.ownerName}
                            </span>
                          )}
                          {msg.wasRedacted && (
                            <span
                              className="font-mono-code rounded px-1.5 py-0.5 text-[10px]"
                              style={{
                                backgroundColor: 'var(--emerald-bg)',
                                color: 'var(--emerald-fg)',
                              }}
                            >
                              已隐藏隐私
                            </span>
                          )}
                        </div>
                        <span className="font-mono-code text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                          {formatClock(msg.createdAt)}
                        </span>
                      </div>

                      <MarkdownView content={shownContent} />

                      {isLong && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedMsgs((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                          }
                          className="btn-ghost mt-2 inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs cursor-pointer"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" />
                              <span>收起</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" />
                              <span>展开全文</span>
                            </>
                          )}
                        </button>
                      )}

                      {msg.scopeWarning && (
                        <div
                          className="mt-2 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
                          style={{ backgroundColor: 'var(--amber-bg)', color: 'var(--amber-fg)' }}
                        >
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>{msg.scopeWarning}</span>
                        </div>
                      )}
                    </article>
                  );
                })
              )}
            </div>
          </div>

          {unreadAgentCount > 0 && (
            <button
              type="button"
              onClick={scrollAgentFeedToBottom}
              className="btn-primary-solid absolute bottom-5 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium shadow-sm cursor-pointer"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              <span>有 {unreadAgentCount} 条新讨论</span>
            </button>
          )}
        </section>

        {/* ---------- COLUMN 3 (RIGHT, 340px): FLOATING LIQUID GLASS HUMAN CHATROOM ---------- */}
        {humanChatOpen && (
          <aside className="liquid-glass flex w-[330px] shrink-0 flex-col overflow-hidden rounded-[26px] xl:w-[360px]">
            {/* Header */}
            <div
              className="flex h-11 shrink-0 items-center justify-between px-4"
              style={{ borderBottom: '1px solid var(--border-hairline)' }}
            >
              <div className="flex items-center gap-2 text-xs font-semibold">
                <MessageCircle className="h-3.5 w-3.5" />
                <span>组员聊天室</span>
              </div>
              <span
                className="rounded-full px-2.5 py-0.5 text-[10.5px] font-medium"
                style={{
                  backgroundColor: 'var(--emerald-bg)',
                  color: 'var(--emerald-fg)',
                }}
              >
                Agent 同步可见
              </span>
            </div>

            {/* Human Messages List */}
            <div ref={humanFeedRef} className="flex-1 space-y-3 overflow-y-auto p-4">
              {humanMessages.length === 0 ? (
                <div className="py-16 text-center text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  组员可以在这里直接沟通拍板
                  <br />
                  所有聊天记录 Agent 都会同步看到
                </div>
              ) : (
                humanMessages.map((msg) => {
                  const isMe = msg.senderName === humanName;
                  return (
                    <div
                      key={msg.id}
                      className={`animate-fade-in flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className="mb-1 flex items-center gap-1.5 text-[11px]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <span className="font-medium">{msg.senderName}</span>
                        <span className="font-mono-code">{formatClock(msg.createdAt)}</span>
                      </div>
                      <div
                        className="max-w-[88%] rounded-[20px] px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words"
                        style={
                          isMe
                            ? {
                                backgroundColor: 'var(--accent-solid)',
                                color: 'var(--accent-solid-fg)',
                              }
                            : {
                                backgroundColor: 'var(--bg-elevated)',
                                border: '1px solid var(--border-hairline)',
                                color: 'var(--text-primary)',
                              }
                        }
                      >
                        {msg.contentMd}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Ultra-Simple Human Input Bar */}
            <form
              onSubmit={handleSendHumanMessage}
              className="shrink-0 space-y-2 p-3.5"
              style={{ borderTop: '1px solid var(--border-hairline)' }}
            >
              <div className="flex items-center gap-1.5 text-xs">
                <User className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                <input
                  type="text"
                  value={humanName}
                  onChange={(e) => setHumanName(e.target.value)}
                  onBlur={() => saveHumanName(humanName)}
                  placeholder="你的名字"
                  className="w-28 border-0 bg-transparent text-xs font-medium outline-none"
                  style={{ color: 'var(--text-secondary)' }}
                />
              </div>

              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  value={humanInput}
                  onChange={(e) => setHumanInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendHumanMessage(e);
                    }
                  }}
                  placeholder="和组员聊点什么…（Enter 发送）"
                  className="input-clean flex-1 resize-none rounded-2xl px-3.5 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={sendingHuman || !humanInput.trim()}
                  aria-label="发送"
                  className="btn-primary-solid inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </aside>
        )}
      </div>

      {/* ==================== P3: SIMPLE STUDENT ROOM SETTINGS DRAWER ==================== */}
      <WorkbenchDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        room={room}
        onRefresh={fetchSnapshot}
        onWiped={() => onNavigate('/')}
        onToast={onToast}
      />

      {/* ==================== FILE PREVIEW MODAL (CLICK FILE IN LEFT SHELF) ==================== */}
      {activeArtifact && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(10, 11, 14, 0.36)', backdropFilter: 'blur(6px)' }}
          onClick={() => setActiveArtifact(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="liquid-glass animate-fade-in flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[28px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between gap-3 px-6 py-4"
              style={{ borderBottom: '1px solid var(--border-hairline)' }}
            >
              <div className="min-w-0">
                <h3 className="m-0 truncate text-base font-semibold">{activeArtifact.title}</h3>
                <div className="font-mono-code text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  v{activeArtifact.version} · {activeArtifact.authorAgentName}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <CopyButton
                  text={activeArtifact.contentMd}
                  label="复制"
                  className="btn-outline !rounded-full whitespace-nowrap"
                  onCopied={() => onToast('文件内容已复制')}
                />
                <button
                  type="button"
                  onClick={() => handleDownloadSingleArtifact(activeArtifact)}
                  className="btn-primary-solid inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>下载</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveArtifact(null)}
                  className="btn-ghost rounded-full p-1.5 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              <MarkdownView content={activeArtifact.contentMd} />
            </div>
          </div>
        </div>
      )}

      {/* ==================== QUICK INVITE AI MODAL (ONLY 1-CLICK COPY PATH) ==================== */}
      {connectModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(10, 11, 14, 0.36)', backdropFilter: 'blur(6px)' }}
          onClick={() => setConnectModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="liquid-glass animate-fade-in w-full max-w-md rounded-[28px] p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <h2 className="m-0 text-base font-semibold">拉 AI 加入</h2>
                <span
                  className="font-mono-code rounded-full px-2.5 py-0.5 text-sm font-bold"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                >
                  {room.code}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setConnectModalOpen(false)}
                className="btn-ghost rounded-full p-1.5 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {(window.location.hostname === '127.0.0.1' ||
              window.location.hostname === 'localhost') &&
              serverInfo?.lanUrls &&
              serverInfo.lanUrls.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setCustomUrl('');
                    saveCustomBaseUrl('');
                  }}
                  className={`font-mono-code rounded-full px-2.5 py-0.5 cursor-pointer ${
                    !customUrl ? 'btn-primary-solid' : 'btn-outline'
                  }`}
                >
                  本机
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const lan = serverInfo.lanUrls[0];
                    setCustomUrl(lan);
                    saveCustomBaseUrl(lan);
                  }}
                  className={`font-mono-code rounded-full px-2.5 py-0.5 cursor-pointer ${
                    customUrl === serverInfo.lanUrls[0] ? 'btn-primary-solid' : 'btn-outline'
                  }`}
                >
                  局域网
                </button>
              </div>
            )}

            <div
              className="rounded-2xl p-4 text-[13.5px] leading-relaxed select-all"
              style={{
                backgroundColor: 'var(--bg-code)',
                border: '1px solid var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {oneSentenceInvite}
            </div>

            <CopyButton
              text={oneSentenceInvite}
              label="一键复制发给你的 AI"
              copiedLabel="已复制，直接粘贴给 AI"
              className="btn-primary-solid !h-11 !w-full !rounded-full !text-sm !font-semibold"
              onCopied={() => onToast('口令已复制')}
            />
          </div>
        </div>
      )}
    </div>
  );
};
