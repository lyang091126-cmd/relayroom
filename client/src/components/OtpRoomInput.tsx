import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';

interface OtpRoomInputProps {
  theme: 'light' | 'dark';
  onSubmit: (code: string) => Promise<boolean>;
  onFocusChange?: (focused: boolean) => void;
}

const SLOT_COUNT = 6;

function sanitizeCodeChars(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, SLOT_COUNT);
}

/**
 * Scaled-up, crisp 6-Slot Underline OTP Input (54-58px slots, 14px gap, 32-36px JetBrains Mono).
 * Clear 2px slate underline in idle state, deepens on hover, Siri rainbow flow on focus.
 */
export const OtpRoomInput: React.FC<OtpRoomInputProps> = ({ theme, onSubmit, onFocusChange }) => {
  const [slots, setSlots] = useState<string[]>(() => Array(SLOT_COUNT).fill(''));
  const [focusedIdx, setFocusedIdx] = useState<number>(-1);
  const [hoveredIdx, setHoveredIdx] = useState<number>(-1);
  const [submitting, setSubmitting] = useState(false);
  const [errorShake, setErrorShake] = useState(false);
  const [sweepKey, setSweepKey] = useState(0);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const prevCompleteRef = useRef(false);

  const code = slots.join('');
  const isComplete = code.length === SLOT_COUNT;
  const isDark = theme === 'dark';

  useEffect(() => {
    if (isComplete && !prevCompleteRef.current) {
      setSweepKey((k) => k + 1);
    }
    prevCompleteRef.current = isComplete;
  }, [isComplete]);

  const focusSlot = (idx: number) => {
    const clamped = Math.max(0, Math.min(SLOT_COUNT - 1, idx));
    inputRefs.current[clamped]?.focus();
    setFocusedIdx(clamped);
  };

  const triggerSubmit = async (explicitCode?: string) => {
    const target = explicitCode ?? code;
    if (target.length !== SLOT_COUNT || submitting) return;
    setSubmitting(true);
    setErrorShake(false);
    try {
      const ok = await onSubmit(target);
      if (!ok) {
        setErrorShake(true);
        window.setTimeout(() => setErrorShake(false), 480);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleChange = (idx: number, rawVal: string) => {
    setErrorShake(false);
    const cleaned = sanitizeCodeChars(rawVal);
    if (!cleaned) {
      setSlots((prev) => {
        const next = [...prev];
        next[idx] = '';
        return next;
      });
      return;
    }

    if (cleaned.length > 1) {
      const next = [...slots];
      for (let i = 0; i < cleaned.length && idx + i < SLOT_COUNT; i++) {
        next[idx + i] = cleaned[i];
      }
      setSlots(next);
      focusSlot(Math.min(SLOT_COUNT - 1, idx + cleaned.length));
      return;
    }

    setSlots((prev) => {
      const next = [...prev];
      next[idx] = cleaned[0];
      return next;
    });
    if (idx < SLOT_COUNT - 1) {
      focusSlot(idx + 1);
    }
  };

  const handleKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      setErrorShake(false);
      if (slots[idx]) {
        setSlots((prev) => {
          const next = [...prev];
          next[idx] = '';
          return next;
        });
      } else if (idx > 0) {
        setSlots((prev) => {
          const next = [...prev];
          next[idx - 1] = '';
          return next;
        });
        focusSlot(idx - 1);
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (idx > 0) focusSlot(idx - 1);
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (idx < SLOT_COUNT - 1) focusSlot(idx + 1);
      return;
    }

    if (e.key === 'Enter' && isComplete) {
      e.preventDefault();
      triggerSubmit();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    setErrorShake(false);
    const text = e.clipboardData.getData('text') || '';
    const cleaned = sanitizeCodeChars(text);
    if (!cleaned) return;

    const next = Array(SLOT_COUNT).fill('');
    for (let i = 0; i < cleaned.length; i++) {
      next[i] = cleaned[i];
    }
    setSlots(next);
    focusSlot(Math.min(SLOT_COUNT - 1, cleaned.length - 1));
  };

  const idleLineColor = isDark ? 'rgba(255, 255, 255, 0.26)' : 'rgba(15, 23, 42, 0.28)';
  const hoverLineColor = isDark ? 'rgba(255, 255, 255, 0.5)' : 'rgba(15, 23, 42, 0.5)';

  return (
    <div className="space-y-3.5">
      <div
        className="text-[13.5px] font-medium tracking-[0.04em]"
        style={{ color: 'var(--text-secondary)' }}
      >
        输入房间码
      </div>

      <div className={`flex items-end gap-4 ${errorShake ? 'otp-shake' : ''}`}>
        <div className="relative pb-1">
          <div className="flex items-center gap-3 sm:gap-[14px]">
            {slots.map((char, idx) => {
              const isFocused = focusedIdx === idx;
              const isHovered = hoveredIdx === idx;
              return (
                <div
                  key={idx}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx((cur) => (cur === idx ? -1 : cur))}
                  className="relative flex w-[46px] flex-col items-center sm:w-[56px]"
                >
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`房间码第 ${idx + 1} 位`}
                    value={char}
                    onChange={(e) => handleChange(idx, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(idx, e)}
                    onPaste={handlePaste}
                    onFocus={() => {
                      setFocusedIdx(idx);
                      onFocusChange?.(true);
                    }}
                    onBlur={() => {
                      setFocusedIdx((cur) => (cur === idx ? -1 : cur));
                      window.setTimeout(() => {
                        const stillInside = inputRefs.current.some(
                          (el) => el === document.activeElement
                        );
                        if (!stillInside) onFocusChange?.(false);
                      }, 20);
                    }}
                    className={`font-mono-code h-14 w-full border-0 bg-transparent text-center text-[32px] font-bold uppercase outline-none sm:text-[36px] ${
                      char ? 'otp-char-pop' : ''
                    }`}
                    style={{
                      color: 'var(--text-primary)',
                      caretColor: 'transparent',
                    }}
                  />

                  {/* Crisp 2px Underline Bar */}
                  <div className="relative h-[2px] w-full overflow-hidden rounded-full">
                    <div
                      className="absolute inset-0 transition-colors duration-200"
                      style={{
                        backgroundColor: errorShake
                          ? 'var(--crimson-solid)'
                          : char
                            ? 'var(--text-primary)'
                            : isHovered
                              ? hoverLineColor
                              : idleLineColor,
                        boxShadow: errorShake ? '0 2px 10px rgba(239, 68, 68, 0.45)' : undefined,
                      }}
                    />
                    {isFocused && !errorShake && (
                      <div className="otp-line-siri absolute inset-0 rounded-full" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 6-Char Completion Shimmer Wave */}
          {sweepKey > 0 && isComplete && (
            <div
              key={sweepKey}
              className="pointer-events-none absolute bottom-1 left-0 right-0 h-[2px] overflow-hidden rounded-full"
            >
              <div className="otp-sweep-shimmer h-full w-full" />
            </div>
          )}
        </div>

        {/* Sleek Liquid Glass Confirm Arrow */}
        <button
          type="button"
          disabled={!isComplete || submitting}
          onClick={() => triggerSubmit()}
          aria-label="进入房间"
          className="liquid-glass inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full cursor-pointer transition-all duration-300 hover:scale-105"
          style={{
            opacity: isComplete ? 1 : 0,
            transform: isComplete ? 'translateX(0) scale(1)' : 'translateX(-10px) scale(0.85)',
            pointerEvents: isComplete ? 'auto' : 'none',
            color: 'var(--text-primary)',
          }}
        >
          {submitting ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <ArrowRight className="h-5 w-5" />
          )}
        </button>
      </div>
    </div>
  );
};
