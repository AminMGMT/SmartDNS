import { useEffect, useRef } from "react";

/**
 * A dot field that ripples with the live DNS query rate. Lit points travel across
 * it: teal for answers served from cache, coral for refused queries, lime for
 * everything resolved. Their mix follows the real ratios from the nodes.
 */
/** The current accent and dot colours as "r,g,b", read from the theme. */
function rgbOf(varName: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}
const accentRgb = () => rgbOf("--color-proxy", "198,242,78");

export function QueryField({
  qps,
  cacheRate,
  refusedRate,
  className,
}: {
  qps: number;
  cacheRate: number;
  refusedRate: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ qps, cacheRate, refusedRate });
  live.current = { qps, cacheRate, refusedRate };

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let raf = 0;
    let visible = true;
    let energy = 0.1;
    const packets: { c: number; r: number; life: number; max: number; color: string; speed: number }[] = [];

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(canvas);

    const ROWS = 22;
    const pick = () => {
      const { cacheRate: c, refusedRate: f } = live.current;
      const x = Math.random();
      if (x < f) return "255,107,91";
      if (x < f + c) return "63,216,200";
      return accentRgb();
    };

    const point = (col: number, row: number, cols: number, t: number) => {
      // Rows recede: the far rows are higher, narrower and dimmer.
      const depth = row / (ROWS - 1); // 0 far .. 1 near
      const persp = 0.55 + depth * 0.45;
      const span = w * 0.98 * persp;
      const x0 = (w - span) / 2;
      const u = col / (cols - 1);
      const x = x0 + u * span;
      const amp = (6 + energy * 34) * persp;
      const k = t * (0.25 + energy * 0.9);
      const wave =
        Math.sin(u * 5.2 + k + depth * 2.1) * 0.55 +
        Math.sin(u * 11.7 - k * 1.3 + depth * 4.0) * 0.25 +
        Math.sin(u * 2.3 + k * 0.6) * 0.45;
      // A swell that lifts the left-centre of the field, as in a terrain.
      const swell = Math.exp(-((u - 0.38) ** 2) / 0.05) * (18 + energy * 26) * persp;
      const y = h * 0.16 + depth * h * 0.74 + wave * amp - swell;
      return { x, y, depth, persp };
    };

    let dotRgb = "233,236,242";
    let lastTheme = 0;
    const frame = (ms: number) => {
      if (ms - lastTheme > 1000) {
        lastTheme = ms;
        dotRgb = rgbOf("--color-paper", "233,236,242");
      }
      const t = ms / 1000;
      const target = Math.min(1, Math.max(0.08, Math.log10(live.current.qps + 1) / 2.6));
      energy += (target - energy) * 0.02;
      ctx.clearRect(0, 0, w, h);
      const cols = Math.max(24, Math.min(110, Math.round(w / 8)));

      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < cols; c++) {
          const p = point(c, r, cols, t);
          const a = 0.1 + p.depth * 0.32;
          ctx.fillStyle = `rgba(${dotRgb},${a})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 0.6 + p.persp * 0.75, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Spawn packets in proportion to the query rate.
      const spawn = energy * energy * 3.2;
      for (let n = spawn; n > 0; n--) {
        if (Math.random() < Math.min(1, n)) {
          packets.push({
            c: Math.random() * cols * 0.3,
            r: Math.floor(Math.random() * ROWS),
            life: 0,
            max: 90 + Math.random() * 140,
            color: pick(),
            speed: 0.18 + Math.random() * 0.35 + energy * 0.3,
          });
        }
      }
      for (let i = packets.length - 1; i >= 0; i--) {
        const k = packets[i];
        k.life++;
        k.c += k.speed;
        if (k.life > k.max || k.c >= cols - 1) {
          packets.splice(i, 1);
          continue;
        }
        const p = point(k.c, k.r, cols, t);
        const fade = Math.sin((k.life / k.max) * Math.PI);
        const size = 1.4 + p.persp * 1.6;
        ctx.fillStyle = `rgba(${k.color},${0.16 * fade})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size * 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(${k.color},${0.95 * fade})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
        ctx.fill();
      }
      if (packets.length > 600) packets.splice(0, packets.length - 600);
    };

    const loop = (ms: number) => {
      if (visible && !document.hidden) frame(ms);
      raf = requestAnimationFrame(loop);
    };
    if (reduce) {
      energy = 0.3;
      frame(4000);
    } else {
      raf = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return <canvas ref={ref} aria-hidden className={className} />;
}
