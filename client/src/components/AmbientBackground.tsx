import React, { useEffect, useRef } from 'react';

interface AmbientBackgroundProps {
  theme: 'light' | 'dark';
  isAwake?: boolean;
}

interface OrbSpec {
  baseX: number;
  baseY: number;
  ampX: number;
  ampY: number;
  freqX: number;
  freqY: number;
  phase: number;
  radiusRatio: number;
  lightColor: [number, number, number];
  darkColor: [number, number, number];
  lightAlpha: number;
  darkAlpha: number;
  parallax: number;
}

const ORBS: OrbSpec[] = [
  // Glacial Sky Blue
  {
    baseX: 0.18,
    baseY: 0.22,
    ampX: 0.16,
    ampY: 0.14,
    freqX: 0.34,
    freqY: 0.27,
    phase: 0.2,
    radiusRatio: 0.56,
    lightColor: [125, 211, 252],
    darkColor: [56, 189, 248],
    lightAlpha: 0.46,
    darkAlpha: 0.34,
    parallax: 0.055,
  },
  // Soft Mist Lavender / Violet
  {
    baseX: 0.78,
    baseY: 0.26,
    ampX: 0.17,
    ampY: 0.15,
    freqX: 0.29,
    freqY: 0.36,
    phase: 1.7,
    radiusRatio: 0.54,
    lightColor: [196, 181, 253],
    darkColor: [168, 85, 247],
    lightAlpha: 0.44,
    darkAlpha: 0.32,
    parallax: -0.05,
  },
  // Dawn Peach / Sakura Pink
  {
    baseX: 0.38,
    baseY: 0.82,
    ampX: 0.19,
    ampY: 0.13,
    freqX: 0.38,
    freqY: 0.25,
    phase: 3.1,
    radiusRatio: 0.52,
    lightColor: [251, 207, 232],
    darkColor: [244, 114, 182],
    lightAlpha: 0.45,
    darkAlpha: 0.24,
    parallax: 0.04,
  },
  // Aurora Mint Cyan
  {
    baseX: 0.82,
    baseY: 0.78,
    ampX: 0.15,
    ampY: 0.16,
    freqX: 0.31,
    freqY: 0.33,
    phase: 4.6,
    radiusRatio: 0.5,
    lightColor: [153, 246, 228],
    darkColor: [45, 212, 191],
    lightAlpha: 0.44,
    darkAlpha: 0.26,
    parallax: -0.045,
  },
  // Soft Iris Highlight (crosses center gently for perceptible silky movement)
  {
    baseX: 0.52,
    baseY: 0.48,
    ampX: 0.22,
    ampY: 0.18,
    freqX: 0.42,
    freqY: 0.29,
    phase: 2.3,
    radiusRatio: 0.44,
    lightColor: [147, 197, 253],
    darkColor: [99, 102, 241],
    lightAlpha: 0.34,
    darkAlpha: 0.26,
    parallax: 0.065,
  },
];

/**
 * High-performance HTML5 Canvas 2D Living Fluid Mesh + Liquid Silk Ribbons.
 * Renders at 0.35x scaled buffer + GPU blur for 60fps silky motion at minimal CPU.
 * Visibly flows within 2 seconds; subtly follows pointer & brightens on Siri wake.
 */
export const AmbientBackground: React.FC<AmbientBackgroundProps> = ({ theme, isAwake = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const themeRef = useRef(theme);
  const awakeRef = useRef(isAwake);
  const pointerTarget = useRef({ x: 0, y: 0 });
  const pointerCurrent = useRef({ x: 0, y: 0 });
  const awakeLevel = useRef(0);

  themeRef.current = theme;
  awakeRef.current = isAwake;

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      pointerTarget.current.x = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      pointerTarget.current.y = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    let width = 1;
    let height = 1;

    const resize = () => {
      // Downscaled internal render buffer for ultra-smooth soft diffusion & low CPU
      const scale = 0.35;
      width = Math.max(320, Math.round(window.innerWidth * scale));
      height = Math.max(200, Math.round(window.innerHeight * scale));
      canvas.width = width;
      canvas.height = height;
    };

    resize();
    window.addEventListener('resize', resize);

    const renderFrame = (timeMs: number) => {
      const t = timeMs * 0.001; // seconds (cycles ~14-22s with freq ~0.28-0.42 rad/s)
      const isDark = themeRef.current === 'dark';

      // Smooth low-damping pointer parallax + Siri wake boost
      pointerCurrent.current.x += (pointerTarget.current.x - pointerCurrent.current.x) * 0.035;
      pointerCurrent.current.y += (pointerTarget.current.y - pointerCurrent.current.y) * 0.035;
      const targetAwake = awakeRef.current ? 1 : 0;
      awakeLevel.current += (targetAwake - awakeLevel.current) * 0.06;

      const boost = 1 + awakeLevel.current * 0.18;

      // Base fill
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = isDark ? '#06070B' : '#F6F8FC';
      ctx.fillRect(0, 0, width, height);

      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);

      // 1. Draw 5 Lissajous-drifting organic color orbs
      ctx.globalCompositeOperation = isDark ? 'screen' : 'source-over';
      for (const orb of ORBS) {
        const cx =
          (orb.baseX +
            Math.sin(t * orb.freqX + orb.phase) * orb.ampX +
            pointerCurrent.current.x * orb.parallax) *
          width;
        const cy =
          (orb.baseY +
            Math.cos(t * orb.freqY + orb.phase * 1.3) * orb.ampY +
            pointerCurrent.current.y * orb.parallax) *
          height;
        const pulse = 1 + Math.sin(t * 0.45 + orb.phase) * 0.08;
        const r = maxDim * orb.radiusRatio * pulse;

        const [cr, cg, cb] = isDark ? orb.darkColor : orb.lightColor;
        const alpha = Math.min(0.62, (isDark ? orb.darkAlpha : orb.lightAlpha) * boost);

        const grad = ctx.createRadialGradient(cx, cy, r * 0.05, cx, cy, r);
        grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.52, `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. Draw 2 diagonal undulating Liquid Silk Ribbons (Apple Sequoia / Intelligence feel)
      const drawSilkRibbon = (
        yOffset: number,
        waveAmp: number,
        speed: number,
        phase: number,
        thickness: number,
        stops: Array<[number, string]>
      ) => {
        ctx.save();
        const grad = ctx.createLinearGradient(0, height * (yOffset - 0.25), width, height * (yOffset + 0.25));
        for (const [pos, col] of stops) {
          grad.addColorStop(pos, col);
        }

        const p0x = -width * 0.1;
        const p0y = height * (yOffset + 0.22) + Math.sin(t * speed + phase) * minDim * waveAmp;
        const cp1x = width * 0.32 + Math.cos(t * speed * 0.8 + phase) * width * 0.08;
        const cp1y = height * (yOffset - 0.16) + Math.sin(t * speed * 1.15 + phase + 1) * minDim * waveAmp;
        const cp2x = width * 0.68 + Math.sin(t * speed * 0.7 + phase) * width * 0.08;
        const cp2y = height * (yOffset + 0.18) + Math.cos(t * speed * 0.95 + phase + 2) * minDim * waveAmp;
        const p3x = width * 1.1;
        const p3y = height * (yOffset - 0.2) + Math.cos(t * speed + phase + 0.7) * minDim * waveAmp;

        ctx.strokeStyle = grad;
        ctx.lineWidth = minDim * thickness;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p3x, p3y);
        ctx.stroke();
        ctx.restore();
      };

      const ribbonAlpha = (isDark ? 0.15 : 0.26) * boost;
      drawSilkRibbon(0.42, 0.14, 0.42, 0.4, 0.26, [
        [0, 'rgba(125, 211, 252, 0)'],
        [0.25, `rgba(125, 211, 252, ${ribbonAlpha.toFixed(3)})`],
        [0.52, `rgba(196, 181, 253, ${(ribbonAlpha * 1.08).toFixed(3)})`],
        [0.78, `rgba(251, 207, 232, ${(ribbonAlpha * 0.92).toFixed(3)})`],
        [1, 'rgba(153, 246, 228, 0)'],
      ]);

      drawSilkRibbon(0.66, 0.12, 0.36, 2.8, 0.22, [
        [0, 'rgba(153, 246, 228, 0)'],
        [0.3, `rgba(153, 246, 228, ${(ribbonAlpha * 0.95).toFixed(3)})`],
        [0.6, `rgba(147, 197, 253, ${(ribbonAlpha * 0.9).toFixed(3)})`],
        [0.85, `rgba(196, 181, 253, ${(ribbonAlpha * 0.8).toFixed(3)})`],
        [1, 'rgba(196, 181, 253, 0)'],
      ]);

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    if (reducedMotion) {
      renderFrame(2400);
    } else {
      rafId = window.requestAnimationFrame(renderFrame);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  const isDark = theme === 'dark';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{ backgroundColor: isDark ? '#06070B' : '#F6F8FC' }}
    >
      {/* Fluid Canvas with GPU soft diffusion */}
      <canvas
        ref={canvasRef}
        className="h-full w-full scale-110"
        style={{
          filter: isDark ? 'blur(42px) saturate(1.18)' : 'blur(38px) saturate(1.12)',
        }}
      />

      {/* Subtle Frosted Glass Diffusion Veil */}
      <div
        className="absolute inset-0 transition-colors duration-500"
        style={{
          background: isDark
            ? 'radial-gradient(circle at 28% 46%, rgba(6, 7, 11, 0.08), rgba(6, 7, 11, 0.38))'
            : 'radial-gradient(circle at 28% 46%, rgba(255, 255, 255, 0.14), rgba(246, 248, 252, 0.3))',
        }}
      />

      {/* Subtle Film Grain Texture (opacity 0.02) */}
      <svg className="absolute inset-0 h-full w-full opacity-[0.02]" xmlns="http://www.w3.org/2000/svg">
        <filter id="relayroom-silk-grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter="url(#relayroom-silk-grain)" />
      </svg>
    </div>
  );
};
