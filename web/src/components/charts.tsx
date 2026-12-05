import { motion } from "motion/react";
import { useState } from "react";
import type { UsagePoint } from "../lib/api";
import { bytes } from "../lib/format";
import { cn } from "./ui";

/** Daily relayed traffic. Grey columns, the focused day lit in lime with its figures. */
export function TrafficBars({ points, className }: { points: UsagePoint[]; className?: string }) {
  const totals = points.map((p) => p.up + p.down);
  const max = Math.max(1, ...totals);
  const [focus, setFocus] = useState<number | null>(null);
  const active = focus ?? totals.length - 1;
  const p = points[active];
  const many = points.length > 40;

  return (
    <div className={cn("flex flex-col", className)}>
      <div className="relative flex flex-1 items-end gap-[3px] sm:gap-1.5" onMouseLeave={() => setFocus(null)}>
        {points.map((pt, i) => {
          const t = totals[i];
          const hpct = Math.max(t > 0 ? 3 : 1.5, (t / max) * 100);
          const on = i === active;
          return (
            <button
              key={pt.day}
              type="button"
              aria-label={`${pt.day}: ${bytes(t)}`}
              onMouseEnter={() => setFocus(i)}
              onFocus={() => setFocus(i)}
              onClick={() => setFocus(i)}
              className="group relative flex h-full min-w-0 flex-1 items-end"
            >
              <motion.span
                className={cn(
                  "relative w-full overflow-hidden",
                  many ? "rounded-[3px]" : "rounded-md sm:rounded-lg",
                  on ? "bg-proxy" : "bg-panel-3 group-hover:bg-line-2",
                )}
                initial={{ height: 0 }}
                animate={{ height: `${hpct}%` }}
                transition={{ duration: 0.7, delay: i * 0.012, ease: [0.2, 0.8, 0.2, 1] }}
              >
                {/* upload share, darker at the foot of the column */}
                <span
                  className={cn("absolute inset-x-0 bottom-0", on ? "bg-ink/25" : "bg-ink/30")}
                  style={{ height: t ? `${(pt.up / t) * 100}%` : 0 }}
                />
              </motion.span>
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-line pt-4">
        <span className="label">{p ? new Date(p.day).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" }) : ""}</span>
        <span className="flex gap-5 text-[13px] text-fog">
          <span>
            <span className="text-paper">{bytes(p?.down ?? 0)}</span> down
          </span>
          <span>
            <span className="text-paper">{bytes(p?.up ?? 0)}</span> up
          </span>
        </span>
      </div>
    </div>
  );
}

/** Ring gauge for one ratio. `value` null means unlimited. */
export function Ring({ value, size = 168, stroke = 12, children }: { value: number | null; size?: number; stroke?: number; children?: React.ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = value == null ? 1 : Math.min(1, value);
  const color = value == null ? "var(--color-direct)" : value >= 1 ? "var(--color-block)" : value >= 0.85 ? "var(--color-amber)" : "var(--color-proxy)";
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-panel-3)" strokeWidth={stroke} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - v) }}
          transition={{ duration: 1.1, ease: [0.2, 0.8, 0.2, 1] }}
          style={value == null ? { strokeDasharray: "2 10", opacity: 0.6 } : undefined}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  );
}

export type Health = "healthy" | "slow" | "down" | "off";

export const HEALTH: Record<Health, { label: string; color: string; text: string; ring: string }> = {
  healthy: { label: "Healthy", color: "#c6f24e", text: "text-proxy", ring: "border-proxy/30 bg-proxy/10" },
  slow: { label: "Slow", color: "#f5b83d", text: "text-amber", ring: "border-amber/30 bg-amber/10" },
  down: { label: "Down", color: "#ff6b5b", text: "text-block", ring: "border-block/30 bg-block/10" },
  off: { label: "Disabled", color: "#5c6478", text: "text-fog", ring: "border-line-2 bg-panel-3" },
};

/** Particle orb for a node's health: a glowing core inside two slowly turning dot rings. */
export function HealthOrb({ health, size = 64 }: { health: Health; size?: number }) {
  const c = HEALTH[health].color;
  const dots = (n: number, r: number) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return <circle key={i} cx={size / 2 + Math.cos(a) * r} cy={size / 2 + Math.sin(a) * r} r={i % 3 === 0 ? 1.3 : 0.8} fill={c} opacity={0.35 + ((i * 37) % 10) / 16} />;
    });
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <div
        className={cn("absolute inset-[30%] rounded-full", health === "down" && "animate-pulse-dot")}
        style={{ background: `radial-gradient(circle, ${c} 0%, ${c}88 35%, transparent 70%)`, filter: "blur(1px)" }}
      />
      <motion.svg
        width={size}
        height={size}
        className="absolute inset-0"
        animate={health === "off" ? undefined : { rotate: 360 }}
        transition={{ duration: health === "slow" ? 40 : 22, repeat: Infinity, ease: "linear" }}
      >
        {dots(26, size * 0.38)}
      </motion.svg>
      <motion.svg
        width={size}
        height={size}
        className="absolute inset-0"
        animate={health === "off" ? undefined : { rotate: -360 }}
        transition={{ duration: 30, repeat: Infinity, ease: "linear" }}
      >
        {dots(16, size * 0.27)}
      </motion.svg>
    </div>
  );
}
