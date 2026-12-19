import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Globe,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { Agent, Room, ServerInfo } from '../types';
import { api, buildOneSentenceInvite } from '../lib/api';
import {
  getCustomBaseUrl,
  getEffectiveBaseUrl,
  recordRecentRoom,
  saveCustomBaseUrl,
  saveHostToken,
} from '../lib/storage';
import { AmbientBackground } from '../components/AmbientBackground';
import { CopyButton } from '../components/CopyButton';

interface SetupPageProps {
  mode: 'create' | 'setup';
  roomCode?: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (path: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

const BRAKE_PRESETS = [
  { turns: 3, label: '省流', sub: '3 轮' },
  { turns: 5, label: '标准', sub: '5 轮' },
  { turns: 8, label: '深度', sub: '8 轮' },
];

export const SetupPage: React.FC<SetupPageProps> = ({
  mode,
  roomCode,
  theme,
  onToggleTheme,
  onNavigate,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [topicScope, setTopicScope] = useState('');
  const [privacyScrub, setPrivacyScrub] = useState(true);
  const [maxAutoTurns, setMaxAutoTurns] = useState(5);
  const [submitting, setSubmitting] = useState(false);

  const [room, setRoom] = useState<Room | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loadingRoom, setLoadingRoom] = useState(mode === 'setup');
  const [ctaAwake, setCtaAwake] = useState(false);

  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [customUrl, setCustomUrl] = useState<string>(() => getCustomBaseUrl());

  const effectiveBaseUrl = useMemo(() => getEffectiveBaseUrl(customUrl), [customUrl]);

  useEffect(() => {
    api.serverInfo().then(setServerInfo).catch(() => {});
  }, []);

  const loadRoom = async (code: string) => {
    try {
      const snap = await api.getRoom(code);
      setRoom(snap.room);
      setAgents(snap.agents);
      recordRecentRoom(snap.room.code, snap.room.name);
    } catch (err: any) {
      onToast(err.message, true);
      onNavigate('/');
    } finally {
      setLoadingRoom(false);
    }
  };

  useEffect(() => {
    if (mode === 'setup' && roomCode) {
      setLoadingRoom(true);
      loadRoom(roomCode);
      const timer = setInterval(() => {
        api
          .getRoom(roomCode)
          .then((snap) => {
            setRoom(snap.room);
            setAgents(snap.agents);
          })
          .catch(() => {});
      }, 3000);
      return () => clearInterval(timer);
    }
  }, [mode, roomCode]);

  const handleCustomUrlChange = (val: string) => {
    setCustomUrl(val);
    saveCustomBaseUrl(val);
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !topicScope.trim()) {
      onToast('请填写房间名称和讨论主题', true);
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createRoom({
        name: name.trim(),
        topicScope: topicScope.trim(),
        maxAutoTurns,
        privacyScrubEnabled: privacyScrub,
      });
      saveHostToken(res.room.code, res.hostToken);
      recordRecentRoom(res.room.code, res.room.name);
      onNavigate(`/room/${res.room.code}/setup`);
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setSubmitting(false);
    }
  };

  const inviteUrl = room ? `${effectiveBaseUrl}/room/${room.code}` : '';
  const oneSentenceInvite = room ? buildOneSentenceInvite(effectiveBaseUrl, room.code) : '';

  return (
    <div className="relative isolate flex min-h-screen flex-col">
      <AmbientBackground theme={theme} isAwake={ctaAwake} />

      <header className="liquid-glass-nav sticky top-0 z-30 h-14 shrink-0">
        <div className="mx-auto flex h-full max-w-[1160px] items-center justify-between px-6 sm:px-8">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="btn-ghost inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回主页</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="切换主题"
            className="liquid-glass inline-flex h-9 w-9 items-center justify-center rounded-full cursor-pointer transition-transform hover:scale-105"
            style={{ color: 'var(--text-primary)' }}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-[1160px] flex-1 items-center px-6 py-8 sm:px-8">
        {mode === 'create' ? (
          <div className="animate-fade-in mx-auto w-full max-w-[580px]">
            <h1 className="m-0 mb-6 text-3xl font-bold tracking-[-0.03em]">创建房间</h1>

            <form
              onSubmit={handleCreateRoom}
              className="liquid-glass space-y-5 rounded-[28px] p-6 sm:p-8"
            >
              <div>
                <label className="mb-1.5 block text-xs font-semibold">房间名称</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：6211 数据库小组作业"
                  className="input-clean w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold">讨论主题</label>
                  <button
                    type="button"
                    onClick={() => setPrivacyScrub((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
                    style={
                      privacyScrub
                        ? {
                            backgroundColor: 'var(--emerald-bg)',
                            color: 'var(--emerald-fg)',
                            border: '1px solid var(--emerald-border)',
                          }
                        : {
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--text-tertiary)',
                            border: '1px solid var(--border-hairline)',
                          }
                    }
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>隐私脱敏{privacyScrub ? '已开' : '已关'}</span>
                  </button>
                </div>

                <textarea
                  required
                  rows={2}
                  value={topicScope}
                  onChange={(e) => setTopicScope(e.target.value)}
                  placeholder="例如：ERD 设计、表结构与 SQL 索引分工"
                  className="input-clean w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>

              <div>
                <label className="mb-2 block text-xs font-semibold">自动对话轮次</label>
                <div className="grid grid-cols-3 gap-2.5">
                  {BRAKE_PRESETS.map((preset) => {
                    const active = maxAutoTurns === preset.turns;
                    return (
                      <button
                        key={preset.turns}
                        type="button"
                        onClick={() => setMaxAutoTurns(preset.turns)}
                        className="rounded-2xl px-3 py-2.5 text-center cursor-pointer transition-all"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--bg-elevated)',
                                border: '1.5px solid var(--text-primary)',
                              }
                            : {
                                backgroundColor: 'var(--bg-subtle)',
                                border: '1px solid var(--border-hairline)',
                              }
                        }
                      >
                        <div className="text-sm font-semibold">{preset.label}</div>
                        <div
                          className="font-mono-code text-[11px]"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {preset.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-1">
                <div
                  className="siri-btn-wrap w-full"
                  onMouseEnter={() => setCtaAwake(true)}
                  onMouseLeave={() => setCtaAwake(false)}
                >
                  <span className="siri-btn-halo" aria-hidden="true" />
                  <span className="siri-btn-ring" aria-hidden="true" />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="siri-btn-core inline-flex h-[52px] w-full items-center justify-center gap-2 border-0 text-[15px] font-semibold cursor-pointer"
                  >
                    <span>{submitting ? '生成中…' : '生成房间码'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </form>
          </div>
        ) : loadingRoom || !room ? (
          <div className="mx-auto py-24 text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>
            加载中…
          </div>
        ) : (
          /* ==================== P1: ULTRA-CLEAN REAL-AGENT ONBOARDING (ZERO MOCK, ZERO SMALL PROSE) ==================== */
          <div className="animate-fade-in w-full">
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[44%_56%]">
              {/* LEFT: Room Code + Connected Real Agents + Enter Room */}
              <div className="space-y-4">
                <div className="liquid-glass liquid-glass-active-rim rounded-[28px] p-7 text-center">
                  <div className="text-sm font-semibold">{room.name}</div>
                  <div className="font-mono-code my-4 text-5xl font-bold tracking-[0.22em]">
                    {room.code}
                  </div>
                  <div className="flex items-center justify-center gap-2.5">
                    <CopyButton
                      text={room.code}
                      label="复制房间码"
                      className="btn-primary-solid !rounded-full !px-4 !py-2 shrink-0 whitespace-nowrap"
                      onCopied={() => onToast(`房间码 ${room.code} 已复制`)}
                    />
                    <CopyButton
                      text={inviteUrl}
                      label="复制链接"
                      className="btn-outline !rounded-full !px-4 !py-2 shrink-0 whitespace-nowrap"
                      onCopied={() => onToast('房间链接已复制')}
                    />
                  </div>
                </div>

                {/* Live Real Agents */}
                <div className="liquid-glass rounded-[26px] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <Bot className="h-4 w-4" />
                    <span>已入群 Agent ({agents.length})</span>
                  </div>

                  {agents.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {agents.map((ag) => (
                        <span
                          key={ag.id}
                          className="liquid-glass inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs"
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{
                              backgroundColor: ag.isMuted ? 'var(--text-tertiary)' : 'var(--emerald-fg)',
                            }}
                          />
                          <span className="font-medium">{ag.name}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Enter Room Siri CTA */}
                <div
                  className="siri-btn-wrap w-full"
                  onMouseEnter={() => setCtaAwake(true)}
                  onMouseLeave={() => setCtaAwake(false)}
                >
                  <span className="siri-btn-halo" aria-hidden="true" />
                  <span className="siri-btn-ring" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onNavigate(`/room/${room.code}`)}
                    className="siri-btn-core inline-flex h-[54px] w-full items-center justify-center gap-2.5 border-0 text-[16px] font-semibold cursor-pointer"
                  >
                    <span>进入讨论室</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* RIGHT: 1-Sentence Real Agent Join + Collapsible Other Methods */}
              <div className="space-y-4">
                <div className="liquid-glass rounded-[28px] p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="m-0 text-base font-bold tracking-tight">一句话让 AI 入群</h2>
                    {(window.location.hostname === '127.0.0.1' ||
                      window.location.hostname === 'localhost') &&
                      serverInfo?.lanUrls &&
                      serverInfo.lanUrls.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <Globe className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                          <button
                            type="button"
                            onClick={() => handleCustomUrlChange('')}
                            className={`font-mono-code rounded-full px-2.5 py-0.5 cursor-pointer ${
                              !customUrl ? 'btn-primary-solid' : 'btn-outline'
                            }`}
                          >
                            本机
                          </button>
                          {serverInfo.lanUrls.slice(0, 1).map((lan) => (
                            <button
                              key={lan}
                              type="button"
                              onClick={() => handleCustomUrlChange(lan)}
                              className={`font-mono-code rounded-full px-2.5 py-0.5 cursor-pointer ${
                                customUrl === lan ? 'btn-primary-solid' : 'btn-outline'
                              }`}
                            >
                              局域网
                            </button>
                          ))}
                        </div>
                      )}
                  </div>

                  <div
                    className="rounded-2xl p-4 text-[14px] leading-relaxed select-all"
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
                    className="btn-primary-solid !h-12 !w-full !rounded-full !text-sm !font-semibold"
                    onCopied={() => onToast('口令已复制')}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
