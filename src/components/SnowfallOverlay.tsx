import { useMemo } from 'react';

interface Flake {
  id: number;
  left: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
  sway: number;
  isCrystal: boolean;
  blur: number;
}

/**
 * Pure-CSS GPU-accelerated falling snow overlay.
 * Pointer-events disabled so taps and scrolls are never blocked.
 */
export function SnowfallOverlay() {
  const flakes = useMemo<Flake[]>(() => {
    const count = 18;
    const items: Flake[] = [];
    for (let i = 0; i < count; i += 1) {
      // Deterministic pseudo-random distribution so hydration stays stable
      const seed = (i * 9301 + 49297) % 233280;
      const r1 = seed / 233280;
      const r2 = ((seed * 7 + 131) % 233280) / 233280;
      const r3 = ((seed * 13 + 791) % 233280) / 233280;
      const isCrystal = i % 4 === 0;
      items.push({
        id: i,
        left: Math.round((i / count) * 98 + r1 * 2),
        size: isCrystal ? 11 + Math.round(r2 * 7) : 3 + Math.round(r2 * 4),
        opacity: Number((isCrystal ? 0.55 + r3 * 0.35 : 0.5 + r3 * 0.4).toFixed(2)),
        duration: Number((9 + r2 * 8).toFixed(2)),
        delay: Number((-r1 * 14).toFixed(2)),
        sway: Math.round((r3 - 0.5) * 40),
        isCrystal,
        blur: 0,
      });
    }
    return items;
  }, []);

  return (
    <div
      aria-hidden="true"
      className="snowfall-layer pointer-events-none fixed inset-0 z-30 overflow-hidden contain-strict"
    >
      {flakes.map((flake) => (
        <span
          key={flake.id}
          className={flake.isCrystal ? 'snow-crystal' : 'snow-dot'}
          style={{
            left: `${flake.left}%`,
            width: flake.isCrystal ? undefined : `${flake.size}px`,
            height: flake.isCrystal ? undefined : `${flake.size}px`,
            fontSize: flake.isCrystal ? `${flake.size}px` : undefined,
            opacity: flake.opacity,
            animationDuration: `${flake.duration}s`,
            animationDelay: `${flake.delay}s`,
            ['--snow-sway' as string]: `${flake.sway}px`,
          }}
        >
          {flake.isCrystal ? '❄' : null}
        </span>
      ))}
    </div>
  );
}
