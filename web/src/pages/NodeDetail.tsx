import { useQuery } from "@tanstack/react-query";
import { ArrowDown, Pause, Play, Search } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Drawer, Segmented, Skeleton, cn } from "../components/ui";
import { api, type LogLine, type Node } from "../lib/api";
import { bytes } from "../lib/format";

type Point = {
  at: string;
  qps: number;
  cache_hit_rate: number;
  refused: number;
  relay_active: number;
  latency_ms: number;
  cpu: number | null;
  mem_used: number | null;
  mem_total: number | null;
};

export type DetailTab = "load" | "logs";

export function NodeDetail({ node, tab, onTab, onClose }: { node: Node | null; tab: DetailTab; onTab: (t: DetailTab) => void; onClose: () => void }) {
  return (
    <Drawer
      open={node != null}
      onOpenChange={(o) => !o && onClose()}
      wide
      title={node?.name ?? ""}
      description={node ? `${node.api_address}${node.node_version ? ` · node ${node.node_version}` : ""}` : undefined}
    >
      {node && (
        <div className="flex h-full flex-col">
          <Segmented<DetailTab>
            label="View"
            value={tab}
            onChange={onTab}
            className="self-start"
            options={[
              { value: "load", label: "Load" },
              { value: "logs", label: "Logs" },
            ]}
          />
          <div className="mt-5 flex-1">{tab === "load" ? <History node={node} /> : <Logs node={node} />}</div>
        </div>
      )}
    </Drawer>
  );
}

/* ---------------- history ---------------- */

type Span = "1" | "24" | "168";

function History({ node }: { node: Node }) {
  const [hours, setHours] = useState<Span>("24");
  const q = useQuery({
    queryKey: ["node-history", node.id, hours],
    queryFn: () => api.get<{ points: Point[]; bucket_minutes: number }>(`/api/nodes/${node.id}/history?hours=${hours}`),
    refetchInterval: 60_000,
    placeholderData: (p) => p,
  });
  const pts = q.data?.points ?? [];
  const hasCpu = pts.some((p) => p.cpu != null);
  const hasMem = pts.some((p) => p.mem_total != null);
  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleString("en", hours === "168" ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] text-fog">{q.data ? `One point every ${q.data.bucket_minutes} min` : " "}</span>
        <Segmented<Span>
          size="sm"
          label="Period"
          value={hours}
          onChange={setHours}
          options={[
            { value: "1", label: "1 h" },
            { value: "24", label: "24 h" },
            { value: "168", label: "7 d" },
          ]}
        />
      </div>
      {q.isLoading ? (
        <Skeleton className="h-96" />
      ) : pts.length < 2 ? (
        <p className="rounded-2xl border border-line bg-panel-2 px-4 py-8 text-center text-[14px] text-fog">Not enough samples yet. The panel records one a minute while the node is connected.</p>
      ) : (
        <>
          <LineChart title="Queries per second" points={pts} value={(p) => p.qps} fmt={(v) => v.toFixed(1)} time={fmtTime} color="var(--color-proxy)" />
          <LineChart title="Latency" points={pts} value={(p) => p.latency_ms} fmt={(v) => `${Math.round(v)} ms`} time={fmtTime} color="var(--color-amber)" />
          <LineChart title="Cache hits" points={pts} value={(p) => p.cache_hit_rate * 100} fmt={(v) => `${Math.round(v)}%`} time={fmtTime} color="var(--color-direct)" max={100} />
          <LineChart title="Open relays" points={pts} value={(p) => p.relay_active} fmt={(v) => String(Math.round(v))} time={fmtTime} color="var(--color-violet)" />
          {hasCpu && <LineChart title="CPU" points={pts} value={(p) => p.cpu ?? 0} fmt={(v) => `${Math.round(v)}%`} time={fmtTime} color="var(--color-block)" max={100} />}
          {hasMem && (
            <LineChart
              title="Memory"
              points={pts}
              value={(p) => (p.mem_total ? (p.mem_used! / p.mem_total) * 100 : 0)}
              fmt={(v) => `${Math.round(v)}%`}
              time={fmtTime}
              color="var(--color-paper)"
              max={100}
              extra={(p) => (p.mem_used != null ? bytes(p.mem_used) : "")}
            />
          )}
        </>
      )}
    </div>
  );
}

function LineChart({
  title,
  points,
  value,
  fmt,
  time,
  color,
  max,
  extra,
}: {
  title: string;
  points: Point[];
  value: (p: Point) => number;
  fmt: (v: number) => string;
  time: (iso: string) => string;
  color: string;
  max?: number;
  extra?: (p: Point) => string;
}) {
  const [focus, setFocus] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  const vals = points.map(value);
  const top = max ?? Math.max(1e-6, ...vals) * 1.15;
  const W = 600;
  const H = 90;
  const x = (i: number) => (i / (vals.length - 1)) * W;
  const y = (v: number) => H - (v / top) * (H - 6) - 3;
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const i = focus ?? vals.length - 1;
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;

  return (
    <div className="rounded-2xl border border-line bg-panel-2 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-fog">{title}</span>
        <span className="text-[12px] text-haze">avg {fmt(avg)}</span>
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="num text-[19px]">{fmt(vals[i])}</span>
        <span className="text-[12px] text-haze">
          {focus == null ? "latest" : time(points[i].at)}
          {extra && extra(points[i]) && ` · ${extra(points[i])}`}
        </span>
      </div>
      <div
        className="relative mt-2 h-[72px] touch-none"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setFocus(Math.round(((e.clientX - r.left) / r.width) * (vals.length - 1)));
        }}
        onPointerLeave={() => setFocus(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.25" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${d} L${W},${H} L0,${H} Z`} fill={`url(#${gid})`} />
          <motion.path d={d} fill="none" stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.8 }} />
          {focus != null && <line x1={x(i)} x2={x(i)} y1={0} y2={H} stroke="var(--color-line-2)" vectorEffect="non-scaling-stroke" />}
        </svg>
        {focus != null && (
          <span
            className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel-2"
            style={{ left: `${(x(i) / W) * 100}%`, top: `${(y(vals[i]) / H) * 100}%`, background: color }}
          />
        )}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10px] text-haze">
        <span>{time(points[0].at)}</span>
        <span>{time(points[points.length - 1].at)}</span>
      </div>
    </div>
  );
}

/* ---------------- logs ---------------- */

type Level = "all" | "warn" | "error";
const LEVEL_COLOR: Record<string, string> = { ERROR: "text-block", WARN: "text-amber", INFO: "text-direct", DEBUG: "text-haze", TRACE: "text-haze" };

function Logs({ node }: { node: Node }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [paused, setPaused] = useState(false);
  const [level, setLevel] = useState<Level>("all");
  const [needle, setNeedle] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [stuck, setStuck] = useState(true);
  const after = useRef(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLines([]);
    after.current = 0;
  }, [node.id]);

  useEffect(() => {
    if (paused) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await api.get<{ lines: LogLine[] }>(`/api/nodes/${node.id}/logs?after=${after.current}`);
        if (!alive) return;
        setErr(null);
        if (r.lines.length) {
          after.current = r.lines[r.lines.length - 1].seq;
          setLines((l) => [...l, ...r.lines].slice(-1000));
        }
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [node.id, paused]);

  const shown = useMemo(() => {
    const n = needle.trim().toLowerCase();
    return lines.filter((l) => {
      if (level === "error" && l.level !== "ERROR") return false;
      if (level === "warn" && l.level !== "ERROR" && l.level !== "WARN") return false;
      return !n || l.message.toLowerCase().includes(n);
    });
  }, [lines, level, needle]);

  useEffect(() => {
    if (stuck && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown, stuck]);

  return (
    <div className="flex h-full min-h-[420px] flex-col">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-40 flex-1">
          <span className="sr-only">Filter lines</span>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-haze" />
          <input className="field h-10 pl-10 text-[13px]" placeholder="Filter lines" value={needle} onChange={(e) => setNeedle(e.target.value)} />
        </label>
        <Segmented<Level>
          size="sm"
          label="Level"
          value={level}
          onChange={setLevel}
          options={[
            { value: "all", label: "All" },
            { value: "warn", label: "Warnings" },
            { value: "error", label: "Errors" },
          ]}
        />
        <button
          onClick={() => setPaused((p) => !p)}
          className="flex h-10 items-center gap-2 rounded-full border border-line bg-panel-2 px-3.5 text-[13px] text-fog transition hover:text-paper"
          aria-pressed={paused}
        >
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? "Resume" : "Pause"}
        </button>
      </div>
      <div className="relative mt-3 flex-1">
        <div
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            setStuck(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
          }}
          className="absolute inset-0 overflow-y-auto rounded-2xl border border-line bg-ink p-3 font-mono text-[12px] leading-[1.65]"
          role="log"
          aria-live="polite"
        >
          {err && <div className="mb-2 rounded-lg bg-block/10 px-3 py-2 text-block">{err}</div>}
          {shown.length === 0 && !err && <div className="px-1 py-6 text-center text-haze">{lines.length ? "No line matches." : "Waiting for lines…"}</div>}
          {shown.map((l) => (
            <div key={l.seq} className="flex gap-3 px-1 hover:bg-panel-2/60">
              <span className="shrink-0 text-haze">{new Date(l.at).toLocaleTimeString("en", { hour12: false })}</span>
              <span className={cn("w-11 shrink-0", LEVEL_COLOR[l.level] ?? "text-fog")}>{l.level}</span>
              <span className="min-w-0 break-words text-paper/90">{l.message}</span>
            </div>
          ))}
        </div>
        {!stuck && (
          <button
            onClick={() => {
              setStuck(true);
              if (box.current) box.current.scrollTop = box.current.scrollHeight;
            }}
            className="absolute right-3 bottom-3 flex items-center gap-1.5 rounded-full border border-line-2 bg-panel px-3 py-1.5 text-[12px] shadow-xl"
          >
            <ArrowDown className="size-3.5" /> Latest
          </button>
        )}
      </div>
      <div className="mt-2 text-right text-[11px] text-haze">
        {paused ? "Paused" : "Live, every 2 s"} · {lines.length} lines kept
      </div>
    </div>
  );
}
