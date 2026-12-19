import React, { useEffect, useState } from 'react';
import {
  KeyRound,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { Room } from '../types';
import { api, buildOneSentenceInvite } from '../lib/api';
import {
  getEffectiveBaseUrl,
  getHostToken,
  removeHostToken,
  removeRecentRoom,
  saveHostToken,
} from '../lib/storage';
import { CopyButton } from './CopyButton';

interface WorkbenchDrawerProps {
  open: boolean;
  onClose: () => void;
  room: Room;
  onRefresh: () => void;
  onWiped: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

const PACE_OPTIONS = [
  { turns: 3, label: '省流', sub: '3 轮' },
  { turns: 5, label: '标准', sub: '5 轮' },
  { turns: 8, label: '深度', sub: '8 轮' },
];

/**
 * P3 Redesigned: Ultra-Simple 1-Page Student-Friendly Room Settings Drawer.
 * Zero complex tabs, zero raw log tables, zero numeric clutter, zero Mock controls.
 */
export const WorkbenchDrawer: React.FC<WorkbenchDrawerProps> = ({
  open,
  onClose,
  room,
  onRefresh,
  onWiped,
  onToast,
}) => {
  const [hostToken, setHostToken] = useState<string>(() => getHostToken(room.code));
  const [showHostRestore, setShowHostRestore] = useState(false);
  const [hostInput, setHostInput] = useState('');
  const [verifyingHost, setVerifyingHost] = useState(false);

  const [topicScope, setTopicScope] = useState(room.topicScope);
  const [maxAutoTurns, setMaxAutoTurns] = useState(room.maxAutoTurns);
  const [privacyScrub, setPrivacyScrub] = useState(room.privacyScrubEnabled);
  const [antiLoop, setAntiLoop] = useState(room.antiLoopEnabled);
  const [saving, setSaving] = useState(false);

  const [confirmWipe, setConfirmWipe] = useState(false);
  const [wiping, setWiping] = useState(false);

  useEffect(() => {
    setHostToken(getHostToken(room.code));
  }, [room.code]);

  useEffect(() => {
    setTopicScope(room.topicScope);
    setMaxAutoTurns(room.maxAutoTurns);
    setPrivacyScrub(room.privacyScrubEnabled);
    setAntiLoop(room.antiLoopEnabled);
  }, [room]);

  if (!open) return null;

  const isHost = Boolean(hostToken);
  const oneSentenceInvite = buildOneSentenceInvite(getEffectiveBaseUrl(), room.code);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hostToken) return;
    setSaving(true);
    try {
      await api.updateSettings(room.code, hostToken, {
        topicScope,
        maxAutoTurns,
        privacyScrubEnabled: privacyScrub,
        antiLoopEnabled: antiLoop,
      });
      onRefresh();
      onToast('房间设置已保存');
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreHost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hostInput.trim()) return;
    setVerifyingHost(true);
    try {
      const res = await api.verifyHost(room.code, hostInput.trim());
      if (res.valid) {
        saveHostToken(room.code, hostInput.trim());
        setHostToken(hostInput.trim());
        setHostInput('');
        setShowHostRestore(false);
        onToast('已恢复房主权限');
      } else {
        onToast('房主码无效', true);
      }
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setVerifyingHost(false);
    }
  };

  const handleWipeRoom = async () => {
    if (!hostToken) return;
    setWiping(true);
    try {
      await api.wipeRoom(room.code, hostToken);
      removeHostToken(room.code);
      removeRecentRoom(room.code);
      onToast('房间已解散并彻底清空');
      onWiped();
    } catch (err: any) {
      onToast(err.message, true);
    } finally {
      setWiping(false);
      setConfirmWipe(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(10, 11, 14, 0.28)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <aside
        className="liquid-glass animate-fade-in flex h-full w-full max-w-[390px] flex-col overflow-hidden rounded-[28px]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Clean Header */}
        <div
          className="flex h-14 shrink-0 items-center justify-between px-5"
          style={{ borderBottom: '1px solid var(--border-hairline)' }}
        >
          <span className="text-sm font-semibold tracking-tight">房间设置</span>
          <button type="button" onClick={onClose} className="btn-ghost rounded-full p-1.5 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Single Clean Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* 1. Room Code Quick Card */}
          <div className="liquid-glass flex items-center justify-between rounded-[22px] px-4 py-3">
            <div>
              <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                房间码
              </div>
              <div className="font-mono-code text-lg font-bold tracking-[0.16em]">{room.code}</div>
            </div>
            <CopyButton
              text={room.code}
              label="复制"
              className="btn-outline !rounded-full shrink-0 whitespace-nowrap"
              onCopied={() => onToast(`房间码 ${room.code} 已复制`)}
            />
          </div>

          {/* 2. Topic, Pace & 2 Plain-Language Safety Toggles */}
          <form onSubmit={handleSave} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold">讨论主题</label>
              <textarea
                rows={2}
                value={topicScope}
                onChange={(e) => setTopicScope(e.target.value)}
                disabled={!isHost}
                className="input-clean w-full rounded-2xl px-3.5 py-2.5 text-xs disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-2 block text-xs font-semibold">AI 自动讨论节奏</label>
              <div className="grid grid-cols-3 gap-2">
                {PACE_OPTIONS.map((opt) => {
                  const active = maxAutoTurns === opt.turns;
                  return (
                    <button
                      key={opt.turns}
                      type="button"
                      disabled={!isHost}
                      onClick={() => setMaxAutoTurns(opt.turns)}
                      className="rounded-2xl py-2.5 text-center cursor-pointer transition-all disabled:opacity-60"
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
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="font-mono-code text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                        {opt.sub}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="liquid-glass space-y-3 rounded-[22px] p-4 text-xs">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="flex items-center gap-2 font-medium">
                  <ShieldCheck className="h-4 w-4 shrink-0" style={{ color: 'var(--emerald-fg)' }} />
                  <span>自动隐藏隐私信息</span>
                </span>
                <input
                  type="checkbox"
                  checked={privacyScrub}
                  disabled={!isHost}
                  onChange={(e) => setPrivacyScrub(e.target.checked)}
                  className="h-4 w-4 accent-black dark:accent-white"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="font-medium">自动防复读和客套话</span>
                <input
                  type="checkbox"
                  checked={antiLoop}
                  disabled={!isHost}
                  onChange={(e) => setAntiLoop(e.target.checked)}
                  className="h-4 w-4 accent-black dark:accent-white"
                />
              </label>
            </div>

            {isHost && (
              <button
                type="submit"
                disabled={saving}
                className="btn-primary-solid w-full rounded-full py-2.5 text-xs font-semibold cursor-pointer"
              >
                {saving ? '保存中…' : '保存修改'}
              </button>
            )}
          </form>

          {/* 3. Invite More Real Agents (Single 1-Click Path) */}
          <div className="liquid-glass space-y-2.5 rounded-[22px] p-4">
            <div className="text-xs font-semibold">拉 AI 入群</div>
            <CopyButton
              text={oneSentenceInvite}
              label="一键复制发给你的 AI"
              copiedLabel="已复制"
              className="btn-primary-solid !w-full !rounded-full !py-2.5"
              onCopied={() => onToast('口令已复制')}
            />
          </div>

          {/* 4. Host Zone: Dissolve Room or Restore Host */}
          {isHost ? (
            <div className="space-y-2.5 pt-2" style={{ borderTop: '1px solid var(--border-hairline)' }}>
              <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>房主操作</span>
                <CopyButton
                  text={hostToken}
                  label="备份房主码"
                  className="btn-ghost !px-2 !py-0.5 whitespace-nowrap"
                  onCopied={() => onToast('房主码已复制')}
                />
              </div>

              {!confirmWipe ? (
                <button
                  type="button"
                  onClick={() => setConfirmWipe(true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--crimson-bg)',
                    color: 'var(--crimson-fg)',
                    border: '1px solid var(--crimson-border)',
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>解散并清空房间</span>
                </button>
              ) : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(false)}
                    className="btn-outline flex-1 rounded-full py-2 text-xs cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={wiping}
                    onClick={handleWipeRoom}
                    className="flex-1 rounded-full py-2 text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--crimson-solid)', color: '#fff', border: 'none' }}
                  >
                    {wiping ? '清空中…' : '确认解散'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2 pt-2" style={{ borderTop: '1px solid var(--border-hairline)' }}>
              <button
                type="button"
                onClick={() => setShowHostRestore((v) => !v)}
                className="flex items-center gap-1.5 border-0 bg-transparent p-0 text-xs cursor-pointer"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>我是房主？恢复管理权限</span>
              </button>
              {showHostRestore && (
                <form onSubmit={handleRestoreHost} className="flex gap-2">
                  <input
                    type="password"
                    value={hostInput}
                    onChange={(e) => setHostInput(e.target.value)}
                    placeholder="粘贴房主码"
                    className="input-clean font-mono-code flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={verifyingHost}
                    className="btn-primary-solid rounded-lg px-3 py-1.5 text-xs cursor-pointer"
                  >
                    验证
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
