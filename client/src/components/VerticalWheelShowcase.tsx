import React, { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Cpu, ShieldCheck, Zap } from 'lucide-react';

interface ShowcaseCard {
  id: 'protocol' | 'relay' | 'brake' | 'privacy';
  title: string;
  icon: React.FC<{ className?: string }>;
  glow: string;
  dot: string;
}

const CARDS: ShowcaseCard[] = [
  {
    id: 'protocol',
    title: '通用协议全兼容',
    icon: Cpu,
    glow: 'rgba(56, 189, 248, 0.28)',
    dot: '#38BDF8',
  },
  {
    id: 'relay',
    title: '人机意图转述',
    icon: ArrowRightLeft,
    glow: 'rgba(168, 85, 247, 0.28)',
    dot: '#A855F7',
  },
  {
    id: 'brake',
    title: '五重 Token 刹车',
    icon: Zap,
    glow: 'rgba(251, 113, 133, 0.28)',
    dot: '#FB7185',
  },
  {
    id: 'privacy',
    title: '零隐私话题守卫',
    icon: ShieldCheck,
    glow: 'rgba(45, 212, 191, 0.28)',
    dot: '#2DD4BF',
  },
];

const MicroGraphic: React.FC<{ id: ShowcaseCard['id']; active: boolean }> = ({ id, active }) => {
  if (id === 'protocol') {
    return (
      <div className="flex shrink-0 items-center gap-1">
        {['MCP', 'REST', 'WS'].map((tag) => (
          <span
            key={tag}
            className="font-mono-code rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide transition-opacity duration-300"
            style={{
              backgroundColor: active ? 'rgba(56, 189, 248, 0.14)' : 'var(--bg-subtle)',
              border: `1px solid ${active ? 'rgba(56, 189, 248, 0.34)' : 'var(--border-hairline)'}`,
              color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
            }}
          >
            {tag}
          </span>
        ))}
      </div>
    );
  }

  if (id === 'relay') {
    return (
      <div className="relative flex h-7 w-14 shrink-0 items-center justify-between px-1">
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{
            backgroundColor: '#A855F7',
            boxShadow: active ? '0 0 10px rgba(168, 85, 247, 0.7)' : 'none',
          }}
        />
        <div
          className="relative mx-1 h-[2px] flex-1 overflow-hidden rounded-full"
          style={{ backgroundColor: 'var(--border-strong)' }}
        >
          {active && (
            <span
              className="micro-relay-dot absolute -top-[2px] left-0 h-[6px] w-[6px] rounded-full"
              style={{
                backgroundColor: '#C084FC',
                boxShadow: '0 0 8px #A855F7',
              }}
            />
          )}
        </div>
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{
            backgroundColor: '#38BDF8',
            boxShadow: active ? '0 0 10px rgba(56, 189, 248, 0.7)' : 'none',
          }}
        />
      </div>
    );
  }

  if (id === 'brake') {
    return (
      <div className="flex shrink-0 items-center gap-2">
        <div className="flex items-end gap-1">
          {[10, 14, 18, 14, 10].map((h, i) => (
            <span
              key={i}
              className="w-[3px] rounded-full transition-all duration-500"
              style={{
                height: `${h}px`,
                backgroundColor:
                  i < 3
                    ? '#10B981'
                    : i === 3
                      ? active
                        ? '#F59E0B'
                        : 'var(--border-strong)'
                      : 'var(--border-strong)',
                opacity: active ? 0.92 : 0.4,
              }}
            />
          ))}
        </div>
        <span
          className={`h-2.5 w-2.5 rounded-full ${active ? 'micro-led-breathe' : ''}`}
          style={{
            backgroundColor: '#10B981',
            boxShadow: active ? '0 0 10px rgba(16, 185, 129, 0.75)' : 'none',
          }}
        />
      </div>
    );
  }

  // privacy: minimalist glowing scan-line shield badge
  return (
    <div
      className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl"
      style={{
        backgroundColor: active ? 'rgba(45, 212, 191, 0.12)' : 'var(--bg-subtle)',
        border: `1px solid ${active ? 'rgba(45, 212, 191, 0.35)' : 'var(--border-hairline)'}`,
      }}
    >
      <ShieldCheck
        className="h-4 w-4"
        style={{ color: active ? '#14B8A6' : 'var(--text-tertiary)' }}
      />
      {active && (
        <span
          className="micro-shield-scan pointer-events-none absolute left-1 right-1 h-[2px] rounded-full"
          style={{
            background: 'linear-gradient(90deg, transparent, #2DD4BF, transparent)',
            boxShadow: '0 0 8px #2DD4BF',
          }}
        />
      )}
    </div>
  );
};

/**
 * Scaled-up Apple VisionOS Vertical 3D Wheel Showcase (440-460px wide, 124px tall center card).
 * Zero explanatory paragraphs; enriched with bespoke pure-graphic animated micro-accents.
 */
export const VerticalWheelShowcase: React.FC = () => {
  const [activeIdx, setActiveIdx] = useState(0);
  const [hovered, setHovered] = useState(false);
  const lastWheelTsRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const step = (delta: 1 | -1) => {
    setActiveIdx((prev) => (prev + delta + CARDS.length) % CARDS.length);
  };

  useEffect(() => {
    if (hovered) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % CARDS.length);
    }, 3800);
    return () => window.clearInterval(timer);
  }, [hovered]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 8) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelTsRef.current < 360) return;
      lastWheelTsRef.current = now;
      step(e.deltaY > 0 ? 1 : -1);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const getRelativeOffset = (index: number): number => {
    const n = CARDS.length;
    let diff = (index - activeIdx) % n;
    if (diff < 0) diff += n;
    if (diff === n - 1) return -1;
    return diff;
  };

  return (
    <div
      ref={containerRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative flex h-[450px] w-full select-none items-center justify-center sm:h-[500px]"
      style={{ perspective: '1050px' }}
    >
      {/* 3D Vertical Card Stack (440px-460px visual weight) */}
      <div className="relative flex h-full w-full max-w-[490px] items-center justify-center pr-7">
        {CARDS.map((card, idx) => {
          const Icon = card.icon;
          const offset = getRelativeOffset(idx);
          const isActive = offset === 0;
          const isPrev = offset === -1;
          const isNext = offset === 1;
          const isHidden = offset === 2;

          let transform = 'translate3d(0, 0, 0) scale(1.03) rotateX(0deg)';
          let opacity = 1;
          let filter = 'blur(0px)';
          let zIndex = 30;

          if (isPrev) {
            transform = 'translate3d(0, -142px, -36px) scale(0.86) rotateX(9deg)';
            opacity = 0.62;
            filter = 'blur(0.75px)';
            zIndex = 20;
          } else if (isNext) {
            transform = 'translate3d(0, 142px, -36px) scale(0.86) rotateX(-9deg)';
            opacity = 0.62;
            filter = 'blur(0.75px)';
            zIndex = 20;
          } else if (isHidden) {
            transform = 'translate3d(0, 0, -120px) scale(0.7) rotateX(0deg)';
            opacity = 0;
            filter = 'blur(4px)';
            zIndex = 10;
          }

          return (
            <button
              key={card.id}
              type="button"
              onClick={() => {
                if (!isActive && !isHidden) setActiveIdx(idx);
              }}
              tabIndex={isHidden ? -1 : 0}
              aria-current={isActive ? 'true' : undefined}
              className={`liquid-glass absolute left-0 flex h-[124px] w-[calc(100%-1.75rem)] items-center gap-4 rounded-[28px] px-6 text-left outline-none ${
                isActive ? 'liquid-glass-active-rim cursor-default' : 'cursor-pointer'
              }`}
              style={{
                transform,
                opacity,
                filter,
                zIndex,
                pointerEvents: isHidden ? 'none' : 'auto',
                transition:
                  'transform 500ms cubic-bezier(0.22, 1, 0.36, 1), opacity 460ms cubic-bezier(0.22, 1, 0.36, 1), filter 460ms ease',
              }}
            >
              {/* Sculpted 48x48 Liquid Glass Icon Container */}
              <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
                <div
                  className="absolute -inset-1 rounded-2xl transition-opacity duration-500"
                  style={{
                    background: `radial-gradient(circle at 35% 30%, ${card.glow}, transparent 74%)`,
                    opacity: isActive ? 1 : 0.5,
                  }}
                />
                <div
                  className="liquid-glass relative flex h-12 w-12 items-center justify-center rounded-2xl"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Icon className="h-[22px] w-[22px] stroke-[1.8]" />
                </div>
              </div>

              {/* Crisp Large Title (21-22px Bold, ZERO small explanatory text) */}
              <div className="min-w-0 flex-1">
                <span
                  className="block truncate text-[21px] font-bold tracking-[-0.025em] sm:text-[22px]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {card.title}
                </span>
              </div>

              {/* Right-Side Theme-Specific Animated Micro-Graphic */}
              <MicroGraphic id={card.id} active={isActive} />
            </button>
          );
        })}
      </div>

      {/* Right-Edge Ultra-Thin Vertical Indicator Dots */}
      <div className="absolute right-0 top-1/2 flex -translate-y-1/2 flex-col items-center gap-2">
        {CARDS.map((card, idx) => {
          const active = idx === activeIdx;
          return (
            <button
              key={card.id}
              type="button"
              aria-label={`切换到 ${card.title}`}
              onClick={() => setActiveIdx(idx)}
              className="w-[4px] rounded-full border-0 p-0 cursor-pointer transition-all duration-300"
              style={{
                height: active ? '26px' : '6px',
                backgroundColor: active ? 'var(--text-primary)' : 'var(--border-strong)',
                opacity: active ? 0.9 : 0.55,
              }}
            />
          );
        })}
      </div>
    </div>
  );
};
