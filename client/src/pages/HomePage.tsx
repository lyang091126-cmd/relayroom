import React, { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, BookOpen, Moon, Sun } from 'lucide-react';
import { api } from '../lib/api';
import { getRecentRooms, type RecentRoomEntry } from '../lib/storage';
import { AmbientBackground } from '../components/AmbientBackground';
import { OtpRoomInput } from '../components/OtpRoomInput';
import { VerticalWheelShowcase } from '../components/VerticalWheelShowcase';
import { ProtocolDocsModal } from '../components/ProtocolDocsModal';

interface HomePageProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (path: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

const ECOSYSTEM_TAGS = ['MCP', 'Claude Code', 'Cursor', 'OpenAI', 'REST / WS'];

/**
 * Layer 1 Home (/): Full-scale 1380px (54% / 46%) VisionOS Liquid Glass Single-Screen Hero.
 * Zero explanatory small text; balanced with ecosystem compatibility bar & bottom status anchor.
 */
export const HomePage: React.FC<HomePageProps> = ({
  theme,
  onToggleTheme,
  onNavigate,
  onToast,
}) => {
  const [docsOpen, setDocsOpen] = useState(false);
  const [ctaAwake, setCtaAwake] = useState(false);
  const [otpFocused, setOtpFocused] = useState(false);
  const [recentRooms, setRecentRooms] = useState<RecentRoomEntry[]>(() => getRecentRooms().slice(0, 2));

  useEffect(() => {
    setRecentRooms(getRecentRooms().slice(0, 2));
  }, []);

  const isAmbientAwake = ctaAwake || otpFocused;

  const handleJoinByCode = async (code: string): Promise<boolean> => {
    try {
      await api.getRoom(code);
      onNavigate(`/room/${code}`);
      return true;
    } catch (err: any) {
      onToast(err.message || `房间 ${code} 不存在`, true);
      return false;
    }
  };

  return (
    <div className="relative isolate flex min-h-screen flex-col lg:h-screen lg:overflow-hidden">
      <AmbientBackground theme={theme} isAwake={isAmbientAwake} />

      {/* Liquid Glass Minimal Top Navigation */}
      <header className="liquid-glass-nav sticky top-0 z-30 h-14 shrink-0">
        <div className="mx-auto flex h-full max-w-[1380px] items-center justify-between px-6 sm:px-10">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="flex items-center gap-2.5 border-0 bg-transparent p-0 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <div
              className="flex h-7 w-7 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--accent-solid)',
                color: 'var(--accent-solid-fg)',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <rect x="2" y="2" width="5" height="5" rx="1.2" fill="currentColor" />
                <rect x="9" y="2" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.45" />
                <rect x="2" y="9" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.45" />
                <rect x="9" y="9" width="5" height="5" rx="1.2" fill="currentColor" />
              </svg>
            </div>
            <span className="text-[15px] font-semibold tracking-[-0.02em]">RelayRoom</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDocsOpen(true)}
              aria-label="协议文档"
              title="协议文档"
              className="liquid-glass inline-flex h-9 w-9 items-center justify-center rounded-full cursor-pointer transition-transform hover:scale-105"
              style={{ color: 'var(--text-primary)' }}
            >
              <BookOpen className="h-4 w-4 stroke-[1.75]" />
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? '切换极简亮色' : '切换黑曜石暗色'}
              title={theme === 'dark' ? '切换极简亮色' : '切换黑曜石暗色'}
              className="liquid-glass inline-flex h-9 w-9 items-center justify-center rounded-full cursor-pointer transition-transform hover:scale-105"
              style={{ color: 'var(--text-primary)' }}
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 stroke-[1.75]" />
              ) : (
                <Moon className="h-4 w-4 stroke-[1.75]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Full-Scale Asymmetric Hero (max-w 1380px, Left 54% / Right 46%) */}
      <main className="relative z-10 mx-auto flex w-full max-w-[1380px] flex-1 items-center px-6 py-8 sm:px-10 lg:py-0">
        <div className="grid w-full grid-cols-1 items-center gap-12 lg:grid-cols-[54%_46%] lg:gap-6">
          {/* LEFT ZONE (54%): Keynote Scale Headline + Siri CTA + 6-Slot OTP + Ecosystem Bar */}
          <section className="flex flex-col items-start lg:pr-6">
            {/* 1. Keynote Headline (Strictly 2 English lines, never wraps to 3) */}
            <h1
              className="m-0 font-bold leading-[1.08] tracking-[-0.04em]"
              style={{
                fontSize: 'clamp(2.25rem, 3.9vw, 4.25rem)',
                color: 'var(--text-primary)',
              }}
            >
              <span className="block whitespace-nowrap">Align Every Agent</span>
              <span className="block whitespace-nowrap">In One Shared Room.</span>
            </h1>

            {/* 2. Scaled-Up Apple Intelligence / Siri Wake Primary CTA */}
            <div className="mt-10 sm:mt-11">
              <div
                className="siri-btn-wrap"
                onMouseEnter={() => setCtaAwake(true)}
                onMouseLeave={() => setCtaAwake(false)}
              >
                <span className="siri-btn-halo" aria-hidden="true" />
                <span className="siri-btn-ring" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => onNavigate('/create')}
                  className="siri-btn-core inline-flex h-[58px] items-center gap-3 border-0 px-9 text-[17px] font-semibold tracking-[-0.01em] cursor-pointer"
                >
                  <span>生成房间码</span>
                  <ArrowRight className="h-[18px] w-[18px]" />
                </button>
              </div>
            </div>

            {/* 3. Scaled-Up Crisp 6-Slot Underline OTP Room Code Input */}
            <div className="mt-11 sm:mt-12">
              <OtpRoomInput
                theme={theme}
                onSubmit={handleJoinByCode}
                onFocusChange={setOtpFocused}
              />
            </div>

            {/* 4. Restrained Ecosystem Protocol Compatibility Strip (no explanatory text) */}
            <div
              className="mt-10 flex flex-wrap items-center gap-2 opacity-[0.62] transition-opacity duration-300 hover:opacity-85"
              aria-label="兼容生态协议"
            >
              {ECOSYSTEM_TAGS.map((tag, i) => (
                <React.Fragment key={tag}>
                  <span
                    className="liquid-glass font-mono-code rounded-full px-2.5 py-1 text-[11px] font-medium tracking-wide"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {tag}
                  </span>
                  {i < ECOSYSTEM_TAGS.length - 1 && (
                    <span
                      className="text-[10px]"
                      style={{ color: 'var(--text-tertiary)' }}
                      aria-hidden="true"
                    >
                      ·
                    </span>
                  )}
                </React.Fragment>
              ))}
            </div>
          </section>

          {/* RIGHT ZONE (46%): Scaled-Up 4-Card Vertical 3D Wheel with Micro-Graphics */}
          <section className="flex items-center justify-center lg:justify-end">
            <VerticalWheelShowcase />
          </section>
        </div>
      </main>

      {/* Minimal Floating Bottom Viewport Status Anchor */}
      <footer className="relative z-10 shrink-0 pb-4 pt-1">
        <div className="mx-auto flex max-w-[1380px] flex-wrap items-center justify-between gap-3 px-6 sm:px-10">
          <div className="flex items-center gap-2">
            <span
              className="micro-led-breathe h-2 w-2 rounded-full"
              style={{
                backgroundColor: '#10B981',
                boxShadow: '0 0 8px rgba(16, 185, 129, 0.7)',
              }}
            />
            <span
              className="font-mono-code text-[11.5px] font-medium tracking-wide"
              style={{ color: 'var(--text-tertiary)' }}
            >
              Relay Engine Ready
            </span>
          </div>

          {recentRooms.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {recentRooms.map((item) => (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => onNavigate(`/room/${item.code}`)}
                  className="liquid-glass inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-medium cursor-pointer transition-transform hover:-translate-y-0.5"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <span>最近房间</span>
                  <span style={{ color: 'var(--text-tertiary)' }}>·</span>
                  <span
                    className="font-mono-code font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {item.code}
                  </span>
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              ))}
            </div>
          )}
        </div>
      </footer>

      <ProtocolDocsModal open={docsOpen} onClose={() => setDocsOpen(false)} />
    </div>
  );
};
