import { useQuery } from "@tanstack/react-query";
import { Cpu, Database, HardDrive, MemoryStick, Server } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Link } from "react-router";
import { Card, CardHeader, Empty, PageHeader, Segmented, Skeleton, cn } from "../components/ui";
import { api, type Resources, type Statistics as Stats, type SystemInfo } from "../lib/api";
import { bytes, bytesParts, compact, duration } from "../lib/format";
import { useMe } from "../lib/session";

type Range = "7" | "30" | "90";

export function Statistics() {
  const me = useMe();
  const [range, setRange] = useState<Range>("30");
  const q = useQuery({
    queryKey: ["statistics", range],
    queryFn: () => api.get<Stats>(`/api/system/statistics?days=${range}`),
    placeholderData: (p) => p,
  });
  const d = q.data;
  const total = d?.series.reduce((s, p) => s + p.bytes, 0) ?? 0;
  const newUsers = d?.series.reduce((s, p) => s + p.new_users, 0) ?? 0;
  const peakActive = d ? Math.max(0, ...d.series.map((p) => p.active_users)) : 0;
  const avg = d && d.series.length ? total / d.series.length : 0;
  const [tv, tu] = bytesParts(total);

  return (
    <div>
      <PageHeader
        title="Statistics"
        sub={me.is_sudo ? "Traffic, growth and load across every node." : "Traffic and growth for the accounts you own."}
        actions={
          <Segmented<Range>
            label="Period"
            value={range}
            onChange={setRange}
            options={[
              { value: "7", label: "7 days" },
              { value: "30", label: "30 days" },
              { value: "90", label: "90 days" },
            ]}
          />
        }
      />

      <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-12">
        <Card className="p-5 xl:col-span-12" delay={0}>
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
            <div>
              <div className="label">Relayed in {range} days</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="num text-[34px] leading-none md:text-[42px]">{d ? tv : "–"}</span>
                <span className="text-[15px] text-fog">{tu}</span>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-x-8 gap-y-3 sm:gap-x-12">
              <Figure label="Daily average" value={bytes(avg)} />
              <Figure label="Peak active users" value={compact(peakActive)} />
              <Figure label="New users" value={compact(newUsers)} />
            </dl>
          </div>
          <div className="mt-7">{d ? <SeriesChart series={d.series} /> : <Skeleton className="h-[200px]" />}</div>
        </Card>

        <Card className="p-5 xl:col-span-5" delay={60}>
          <CardHeader eyebrow="Where it went" title="Traffic by node" />
          <div className="mt-5">{d ? <ByNode rows={d.by_node} /> : <Skeleton className="h-40" />}</div>
        </Card>

        <Card className="p-5 xl:col-span-7" delay={90}>
          <CardHeader eyebrow={`Last ${range} days`} title="Heaviest users" actions={<Link to="/users?sort=usage" className="text-[13px] text-fog hover:text-paper">All users</Link>} />
          <div className="mt-5">{d ? <TopUsers rows={d.top_users} /> : <Skeleton className="h-40" />}</div>
        </Card>

        {me.is_sudo && d?.by_admin && (
          <Card className="p-0 xl:col-span-12" delay={120}>
            <CardHeader eyebrow="Resellers" title="Traffic by owner" className="p-5 pb-0" />
            <ByAdmin rows={d.by_admin} total={total} />
          </Card>
        )}

        {me.is_sudo && <ResourcesCard />}
      </div>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[12px] text-fog">{label}</dt>
      <dd className="num mt-1 text-[18px] md:text-[20px]">{value}</dd>
    </div>
  );
}

/** Daily traffic as columns, with the active-user count drawn as a line over them. */
function SeriesChart({ series }: { series: Stats["series"] }) {
  const [focus, setFocus] = useState<number | null>(null);
  const n = series.length;
  const maxB = Math.max(1, ...series.map((p) => p.bytes));
  const maxA = Math.max(1, ...series.map((p) => p.active_users));
  const active = focus ?? n - 1;
  const p = series[active];
  const W = 1000;
  const H = 240;
  const step = W / n;
  const gap = Math.min(6, step * 0.25);
  const line = series
    .map((pt, i) => `${i ? "L" : "M"}${(i + 0.5) * step},${H - 8 - (pt.active_users / maxA) * (H - 24)}`)
    .join(" ");

  return (
    <div>
      <div className="relative h-[170px] md:h-[200px]" onMouseLeave={() => setFocus(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="var(--color-line)" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" />
          ))}
          {series.map((pt, i) => {
            const h = Math.max(pt.bytes ? 3 : 1.5, (pt.bytes / maxB) * (H - 16));
            return (
              <motion.rect
                key={pt.day}
                x={i * step + gap / 2}
                width={step - gap}
                rx={Math.min(6, (step - gap) / 3)}
                initial={{ y: H, height: 0 }}
                animate={{ y: H - h, height: h }}
                transition={{ duration: 0.6, delay: i * (0.5 / n), ease: [0.2, 0.8, 0.2, 1] }}
                className={i === active ? "fill-proxy" : "fill-panel-3"}
              />
            );
          })}
          <motion.path
            d={line}
            fill="none"
            stroke="var(--color-direct)"
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 1.1, ease: "easeOut" }}
          />
        </svg>
        <div className="absolute inset-0 flex">
          {series.map((pt, i) => (
            <button
              key={pt.day}
              type="button"
              className="h-full flex-1 outline-none focus-visible:bg-paper/5"
              aria-label={`${pt.day}: ${bytes(pt.bytes)}, ${pt.active_users} active users`}
              onMouseEnter={() => setFocus(i)}
              onFocus={() => setFocus(i)}
              onClick={() => setFocus(i)}
            />
          ))}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-t border-line pt-4">
        <span className="label">{p ? new Date(p.day).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" }) : ""}</span>
        <span className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-fog">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-proxy" />
            <span className="text-paper">{bytes(p?.bytes ?? 0)}</span> relayed
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 rounded-full bg-direct" />
            <span className="text-paper">{p?.active_users ?? 0}</span> active
          </span>
          <span>
            <span className="text-paper">{p?.new_users ?? 0}</span> new
          </span>
        </span>
      </div>
    </div>
  );
}

function ByNode({ rows }: { rows: Stats["by_node"] }) {
  if (!rows.length) return <Empty icon={<Server />} title="No traffic yet" body="Usage shows up here once a node reports its first relayed bytes." />;
  const max = Math.max(1, ...rows.map((r) => r.up + r.down));
  const sum = rows.reduce((s, r) => s + r.up + r.down, 0);
  return (
    <ul className="space-y-5">
      {rows.map((r, i) => {
        const t = r.up + r.down;
        return (
          <li key={r.node_id ?? `x${i}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-[14px] font-medium">{r.name ?? "Removed node"}</span>
              <span className="shrink-0 text-[13px] text-fog">
                <span className="text-paper">{bytes(t)}</span> · {sum ? Math.round((t / sum) * 100) : 0}%
              </span>
            </div>
            <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-panel-3">
              <motion.div
                className="flex h-full"
                initial={{ width: 0 }}
                animate={{ width: `${(t / max) * 100}%` }}
                transition={{ duration: 0.7, delay: i * 0.06, ease: [0.2, 0.8, 0.2, 1] }}
              >
                <span className="h-full bg-proxy" style={{ width: t ? `${(r.down / t) * 100}%` : 0 }} />
                <span className="h-full bg-direct" style={{ width: t ? `${(r.up / t) * 100}%` : 0 }} />
              </motion.div>
            </div>
            <div className="mt-1.5 flex gap-4 text-[12px] text-haze">
              <span>{bytes(r.down)} down</span>
              <span>{bytes(r.up)} up</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function TopUsers({ rows }: { rows: Stats["top_users"] }) {
  if (!rows.length) return <p className="py-8 text-center text-[14px] text-fog">No traffic in this period.</p>;
  const max = Math.max(1, rows[0]?.bytes ?? 1);
  return (
    <ol className="divide-y divide-line">
      {rows.slice(0, 8).map((u, i) => (
        <li key={u.user_id}>
          <Link to={`/users?open=${u.user_id}`} className="group flex items-center gap-4 py-3">
            <span className="w-5 shrink-0 text-right font-mono text-[12px] text-haze">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium group-hover:text-proxy">{u.username}</span>
              <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-panel-3">
                <motion.span
                  className="block h-full rounded-full bg-paper/60"
                  initial={{ width: 0 }}
                  animate={{ width: `${(u.bytes / max) * 100}%` }}
                  transition={{ duration: 0.6, delay: i * 0.04 }}
                />
              </span>
            </span>
            <span className="num shrink-0 text-[14px]">{bytes(u.bytes)}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

function ByAdmin({ rows, total }: { rows: NonNullable<Stats["by_admin"]>; total: number }) {
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[560px] text-[14px]">
        <thead>
          <tr className="text-left text-[12px] text-haze">
            <th className="px-5 py-3 font-medium">Owner</th>
            <th className="px-3 py-3 text-right font-medium">Users</th>
            <th className="px-3 py-3 text-right font-medium">Active</th>
            <th className="px-3 py-3 text-right font-medium">Traffic</th>
            <th className="w-[28%] px-5 py-3 font-medium">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const share = total ? r.bytes / total : 0;
            return (
              <tr key={r.admin_id ?? "none"} className="border-t border-line">
                <td className="px-5 py-3.5">
                  {r.admin_id ? (
                    <Link to={`/users?admin_id=${r.admin_id}`} className="font-medium hover:text-proxy">
                      {r.username}
                    </Link>
                  ) : (
                    <span className="text-fog">{r.username}</span>
                  )}
                </td>
                <td className="num px-3 text-right">{r.users}</td>
                <td className="num px-3 text-right">{r.active_users}</td>
                <td className="num px-3 text-right">{bytes(r.bytes)}</td>
                <td className="px-5">
                  <div className="flex items-center gap-3">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-3">
                      <span className="block h-full rounded-full bg-violet" style={{ width: `${share * 100}%` }} />
                    </span>
                    <span className="w-10 text-right font-mono text-[12px] text-fog">{Math.round(share * 100)}%</span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ResourcesCard() {
  const q = useQuery({ queryKey: ["resources"], queryFn: () => api.get<Resources>("/api/system/resources"), refetchInterval: 10_000 });
  const r = q.data;
  return (
    <Card className="p-5 xl:col-span-12" delay={150}>
      <CardHeader
        eyebrow="Machines"
        title="Server load"
        actions={
          r && (
            <span className="text-[13px] text-fog">
              Panel {r.panel.version} · up {duration(r.panel.uptime_secs)}
            </span>
          )
        }
      />
      {!r ? (
        <Skeleton className="mt-5 h-40" />
      ) : (
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Machine name="Panel" sub={`Database ${bytes(r.panel.database_bytes)}`} sys={r.panel.system} icon={<Database />} />
          {r.nodes.map((n) => (
            <Machine key={n.id} name={n.name} sub={n.status === "connected" ? "Connected" : "Not connected"} sys={n.system} icon={<Server />} off={n.status !== "connected"} />
          ))}
        </div>
      )}
    </Card>
  );
}

function Machine({ name, sub, sys, icon, off }: { name: string; sub: string; sys: SystemInfo | null; icon: React.ReactNode; off?: boolean }) {
  return (
    <div className={cn("rounded-2xl border border-line bg-panel-2 p-4", off && "opacity-70")}>
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-xl border border-line bg-panel text-fog [&>svg]:size-4">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold">{name}</div>
          <div className="text-[12px] text-fog">{sys ? `${sub} · ${sys.cpus} CPU · up ${duration(sys.uptime_secs)}` : sub}</div>
        </div>
      </div>
      {sys ? (
        <div className="mt-4 space-y-3">
          <Meter icon={<Cpu />} label="CPU" ratio={sys.cpu_percent / 100} text={`${Math.round(sys.cpu_percent)}% · load ${sys.load1.toFixed(2)}`} />
          <Meter icon={<MemoryStick />} label="Memory" ratio={sys.mem_total ? sys.mem_used / sys.mem_total : 0} text={`${bytes(sys.mem_used)} of ${bytes(sys.mem_total)}`} />
          <Meter icon={<HardDrive />} label="Disk" ratio={sys.disk_total ? sys.disk_used / sys.disk_total : 0} text={`${bytes(sys.disk_used)} of ${bytes(sys.disk_total)}`} />
        </div>
      ) : (
        <p className="mt-4 text-[13px] text-haze">{off ? "Load appears once the node reconnects." : "Load is read from /proc, so it appears on Linux hosts only."}</p>
      )}
    </div>
  );
}

function Meter({ icon, label, ratio, text }: { icon: React.ReactNode; label: string; ratio: number; text: string }) {
  const r = Math.min(1, Math.max(0, ratio));
  const color = r > 0.9 ? "bg-block" : r > 0.75 ? "bg-amber" : "bg-proxy";
  return (
    <div>
      <div className="flex items-center gap-2 text-[12px]">
        <span className="text-haze [&>svg]:size-3.5">{icon}</span>
        <span className="text-fog">{label}</span>
        <span className="ml-auto text-paper">{text}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-panel-3">
        <motion.div className={cn("h-full rounded-full", color)} initial={{ width: 0 }} animate={{ width: `${r * 100}%` }} transition={{ duration: 0.6 }} />
      </div>
    </div>
  );
}
