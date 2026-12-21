import React, { useEffect, useRef } from 'react';

interface AmbientBackgroundProps {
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
  color: [number, number, number];
  alpha: number;
  parallax: number;
}

const ORBS: OrbSpec[] = [
  {
    baseX: 0.18,
    baseY: 0.22,
    ampX: 0.16,
    ampY: 0.14,
    freqX: 0.34,
    freqY: 0.27,
    phase: 0.2,
    radiusRatio: 0.56,
    color: [56, 189, 248],
    alpha: 0.34,
    parallax: 0.055,
  },
  {
    baseX: 0.78,
    baseY: 0.26,
    ampX: 0.17,
    ampY: 0.15,
    freqX: 0.29,
    freqY: 0.36,
    phase: 1.7,
    radiusRatio: 0.54,
    color: [168, 85, 247],
    alpha: 0.32,
    parallax: -0.05,
  },
  {
    baseX: 0.38,
    baseY: 0.82,
    ampX: 0.19,
    ampY: 0.13,
    freqX: 0.38,
    freqY: 0.25,
    phase: 3.1,
    radiusRatio: 0.52,
    color: [244, 114, 182],
    alpha: 0.24,
    parallax: 0.04,
  },
  {
    baseX: 0.82,
    baseY: 0.78,
    ampX: 0.15,
    ampY: 0.16,
    freqX: 0.31,
    freqY: 0.33,
    phase: 4.6,
    radiusRatio: 0.5,
    color: [45, 212, 191],
    alpha: 0.26,
    parallax: -0.045,
  },
  {
    baseX: 0.52,
    baseY: 0.48,
    ampX: 0.22,
    ampY: 0.18,
    freqX: 0.42,
    freqY: 0.29,
    phase: 2.3,
    radiusRatio: 0.44,
    color: [99, 102, 241],
    alpha: 0.26,
    parallax: 0.065,
  },
];

/**
 * Obsidian Night Canvas 2D Living Fluid Aurora + Liquid Silk Ribbons.
 */
export const AmbientBackground: React.FC<AmbientBackgroundProps> = ({ isAwake = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const awakeRef = useRef(isAwake);
  const pointerTarget = useRef({ x: 0, y: 0 });
  const pointerCurrent = useRef({ x: 0, y: 0 });
  const awakeLevel = useRef(0);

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
      const scale = 0.35;
      width = Math.max(320, Math.round(window.innerWidth * scale));
      height = Math.max(200, Math.round(window.innerHeight * scale));
      canvas.width = width;
      canvas.height = height;
    };

    resize();
    window.addEventListener('resize', resize);

    const renderFrame = (timeMs: number) => {
      const t = timeMs * 0.001;

      pointerCurrent.current.x += (pointerTarget.current.x - pointerCurrent.current.x) * 0.035;
      pointerCurrent.current.y += (pointerTarget.current.y - pointerCurrent.current.y) * 0.035;
      const targetAwake = awakeRef.current ? 1 : 0;
      awakeLevel.current += (targetAwake - awakeLevel.current) * 0.06;

      const boost = 1 + awakeLevel.current * 0.18;

      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#06070B';
      ctx.fillRect(0, 0, width, height);

      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);

      ctx.globalCompositeOperation = 'screen';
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

        const [cr, cg, cb] = orb.color;
        const alpha = Math.min(0.62, orb.alpha * boost);

        const grad = ctx.createRadialGradient(cx, cy, r * 0.05, cx, cy, r);
        grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.52, `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }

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

      const ribbonAlpha = 0.16 * boost;
      drawSilkRibbon(0.42, 0.14, 0.42, 0.4, 0.26, [
        [0, 'rgba(56, 189, 248, 0)'],
        [0.25, `rgba(56, 189, 248, ${ribbonAlpha.toFixed(3)})`],
        [0.52, `rgba(168, 85, 247, ${(ribbonAlpha * 1.08).toFixed(3)})`],
        [0.78, `rgba(244, 114, 182, ${(ribbonAlpha * 0.92).toFixed(3)})`],
        [1, 'rgba(45, 212, 191, 0)'],
      ]);

      drawSilkRibbon(0.66, 0.12, 0.36, 2.8, 0.22, [
        [0, 'rgba(45, 212, 191, 0)'],
        [0.3, `rgba(45, 212, 191, ${(ribbonAlpha * 0.95).toFixed(3)})`],
        [0.6, `rgba(99, 102, 241, ${(ribbonAlpha * 0.9).toFixed(3)})`],
        [0.85, `rgba(168, 85, 247, ${(ribbonAlpha * 0.8).toFixed(3)})`],
        [1, 'rgba(168, 85, 247, 0)'],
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

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{ backgroundColor: '#06070B' }}
    >
      <canvas
        ref={canvasRef}
        className="h-full w-full scale-110"
        style={{ filter: 'blur(42px) saturate(1.18)' }}
      />
      <div
        className="absolute inset-0"
        style={{
          background: 'radial-gradient(circle at 28% 46%, rgba(6, 7, 11, 0.08), rgba(6, 7, 11, 0.38))',
        }}
      />
      <svg className="absolute inset-0 h-full w-full opacity-[0.02]" xmlns="http://www.w3.org/2000/svg">
        <filter id="relayroom-silk-grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter="url(#relayroom-silk-grain)" />
      </svg>
    </div>
  );
};
