import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, BellOff, CircleAlert, Info, Plus, Server } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Link } from "react-router";
import { HealthOrb, HEALTH, TrafficBars } from "../components/charts";
import { QueryField } from "../components/QueryField";
import { Button, Card, CardHeader, Empty, Segmented, Skeleton, StatusBadge, UsageBar, cn, statusMeta } from "../components/ui";
import { api, type Alert, type Node, type SystemStats, type UsagePoint, type User, type UserStatus } from "../lib/api";
import { bytes, bytesParts, compact, duration, isOnline, relative } from "../lib/format";
import { nodeHealth, useMe, useSlowMs } from "../lib/session";

export function Overview() {
  const me = useMe();
  const stats = useQuery({ queryKey: ["system"], queryFn: () => api.get<SystemStats>("/api/system"), refetchInterval: 10_000 });
  const nodes = useQuery({
    queryKey: ["nodes"],
    queryFn: () => api.get<Node[]>("/api/nodes"),
    refetchInterval: 5_000,
    enabled: me.is_sudo,
  });

  const live = (nodes.data ?? []).filter((n) => !n.disabled && n.status === "connected");
  const qps = live.reduce((s, n) => s + (n.stats.qps ?? 0), 0);
  const queries = live.reduce((s, n) => s + (n.stats.dns_queries ?? 0), 0);
  const hits = live.reduce((s, n) => s + (n.stats.cache_hits ?? 0), 0);
  const refused = live.reduce((s, n) => s + (n.stats.dns_refused ?? 0), 0);
  const relays = live.reduce((s, n) => s + (n.stats.relay_active ?? 0), 0);
  const cacheRate = queries ? hits / queries : 0;
  const refusedRate = queries ? refused / queries : 0;

  const hour = new Date().getHours();
  const greet = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-8">
        <div>
          <p className="text-[14px] text-fog">
            {greet}, {me.username}
          </p>
          <h1 className="mt-1 font-display text-[22px] font-medium tracking-tight md:text-[26px]">Overview</h1>
        </div>
        <Link to="/users?new=1">
          <Button variant="primary" icon={<Plus className="size-4" />}>
            New user
          </Button>
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-12">
        {/* hero: live query field */}
        <Card className="relative overflow-hidden p-0 xl:col-span-8" delay={0}>
          <div className="relative z-10 flex flex-wrap items-start justify-between gap-4 p-5 pb-0">
            <div>
              <div className="label flex items-center gap-2">
                <span className="relative flex size-2">
                  <span className="absolute inset-0 animate-ping rounded-full bg-proxy opacity-60" />
                  <span className="relative size-2 rounded-full bg-proxy" />
                </span>
                {me.is_sudo ? "Live queries" : "Your accounts"}
              </div>
              {me.is_sudo ? (
                <div className="mt-3 flex items-baseline gap-2">
                  <AnimatedNumber value={qps} className="num text-[40px] leading-none md:text-[50px]" digits={qps < 10 ? 1 : 0} />
                  <span className="text-[14px] text-fog">queries / s</span>
                </div>
              ) : (
                <div className="mt-3 flex items-baseline gap-2">
                  <span className="num text-[40px] leading-none md:text-[50px]">{stats.data?.online_users ?? 0}</span>
                  <span className="text-[14px] text-fog">online now</span>
                </div>
              )}
            </div>
            {me.is_sudo && (
              <div className="flex gap-4 text-[12px]">
                <Legend color="bg-proxy" label="Resolved" />
                <Legend color="bg-direct" label="Cache" />
                <Legend color="bg-block" label="Refused" />
              </div>
            )}
          </div>
          <QueryField
            qps={me.is_sudo ? qps : (stats.data?.online_users ?? 0) * 3}
            cacheRate={me.is_sudo ? cacheRate : 0.35}
            refusedRate={me.is_sudo ? refusedRate : 0.03}
            className="h-[180px] w-full md:h-[210px]"
          />
          <div className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4">
            {me.is_sudo ? (
              <>
                <HeroStat label="Cache hits" value={`${Math.round(cacheRate * 100)}%`} />
                <HeroStat label="Refused" value={`${(refusedRate * 100).toFixed(1)}%`} />
                <HeroStat label="Active relays" value={compact(relays)} />
                <HeroStat label="Online users" value={compact(stats.data?.online_users)} />
              </>
            ) : (
              <>
                <HeroStat label="Users" value={compact(stats.data?.total_users)} />
                <HeroStat label="Active" value={compact(stats.data?.users_by_status.active ?? 0)} />
                <HeroStat label="Data used" value={bytes(stats.data?.total_used_bytes ?? 0)} />
                <HeroStat label="User limit" value={me.max_users == null ? "None" : `${me.users_count} / ${me.max_users}`} />
              </>
            )}
          </div>
        </Card>

        {/* accounts by status */}
        <Card className="flex flex-col p-5 xl:col-span-4" delay={60}>
          <CardHeader eyebrow="Accounts" title="Users by status" actions={<ArrowLink to="/users" label="Open users" />} />
          {stats.data ? <StatusMix stats={stats.data} /> : <Skeleton className="mt-5 h-48" />}
        </Card>

        {/* traffic */}
        <TrafficCard />

        {/* alerts */}
        <AlertsCard />

        {/* nodes */}
        {me.is_sudo && <NodesCard nodes={nodes.data} loading={nodes.isLoading} />}

        {/* top users */}
        <TopUsers />
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-fog">
      <span className={cn("size-2 rounded-full", color)} />
      {label}
    </span>
  );
}

function HeroStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-panel px-5 py-4 md:py-5">
      <div className="label">{label}</div>
      <div className="num mt-1.5 text-[19px] md:text-[21px]">{value}</div>
    </div>
  );
}

function AnimatedNumber({ value, className, digits = 0 }: { value: number; className?: string; digits?: number }) {
  return (
    <motion.span key={Math.round(value * 10)} className={className} initial={{ opacity: 0.4, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      {value.toFixed(digits)}
    </motion.span>
  );
}

export function ArrowLink({ to, label }: { to: string; label: string }) {
  return (
    <Link
      to={to}
      aria-label={label}
      className="grid size-10 place-items-center rounded-full border border-line bg-panel-2 text-fog transition hover:border-proxy/40 hover:bg-proxy hover:text-ink"
    >
      <ArrowUpRight className="size-[18px]" />
    </Link>
  );
}

const ORDER: UserStatus[] = ["active", "on_hold", "limited", "expired", "disabled"];
const BAR: Record<UserStatus, string> = {
  active: "bg-proxy",
  on_hold: "bg-violet",
  limited: "bg-amber",
  expired: "bg-block",
  disabled: "bg-haze",
};

function StatusMix({ stats }: { stats: SystemStats }) {
  const total = stats.total_users;
  return (
    <div className="mt-5 flex flex-1 flex-col">
      <div className="flex items-baseline gap-2">
        <span className="num text-[36px] leading-none">{compact(total)}</span>
        <span className="text-[14px] text-fog">users · {stats.online_users} online</span>
      </div>
      <div className="mt-5 flex h-3 gap-1 overflow-hidden rounded-full">
        {total === 0 && <span className="flex-1 rounded-full bg-panel-3" />}
        {ORDER.map((s, i) => {
          const n = stats.users_by_status[s] ?? 0;
          if (!n) return null;
          return (
            <motion.span
              key={s}
              className={cn("h-full rounded-full", BAR[s])}
              initial={{ flexGrow: 0 }}
              animate={{ flexGrow: n }}
              transition={{ duration: 0.9, delay: 0.1 + i * 0.06, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ flexBasis: 0 }}
            />
          );
        })}
      </div>
      <ul className="mt-5 flex flex-col">
        {ORDER.map((s) => (
          <li key={s}>
            <Link to={`/users?status=${s}`} className="flex items-center justify-between rounded-xl px-2 py-2 -mx-2 text-[14px] transition hover:bg-panel-2">
              <span className="flex items-center gap-2.5">
                <span className={cn("size-2 rounded-full", BAR[s])} />
                {statusMeta[s].label}
              </span>
              <span className="font-mono text-[13px] text-fog">{stats.users_by_status[s] ?? 0}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TrafficCard() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const q = useQuery({
    queryKey: ["usage", days],
    queryFn: () => api.get<{ days: number; points: UsagePoint[] }>(`/api/system/usage?days=${days}`),
    refetchInterval: 60_000,
  });
  const total = (q.data?.points ?? []).reduce((s, p) => s + p.up + p.down, 0);
  const [v, u] = bytesParts(total);
  return (
    <Card className="flex flex-col p-5 xl:col-span-8" delay={120}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="label">Relayed traffic</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="num text-[28px] leading-none">{v}</span>
            <span className="text-[14px] text-fog">{u} in {days} days</span>
          </div>
        </div>
        <Segmented
          label="Range"
          value={days}
          onChange={setDays}
          options={[
            { value: "7", label: "7D" },
            { value: "30", label: "30D" },
            { value: "90", label: "90D" },
          ]}
        />
      </div>
      {q.data ? <TrafficBars key={days} points={q.data.points} className="mt-7 h-[200px]" /> : <Skeleton className="mt-7 h-[200px]" />}
    </Card>
  );
}

const ALERT_ICON = {
  critical: { icon: <CircleAlert />, cls: "text-block bg-block/10 border-block/25" },
  warning: { icon: <AlertTriangle />, cls: "text-amber bg-amber/10 border-amber/25" },
  info: { icon: <Info />, cls: "text-direct bg-direct/10 border-direct/25" },
};

function AlertsCard() {
  const q = useQuery({ queryKey: ["alerts"], queryFn: () => api.get<Alert[]>("/api/system/alerts"), refetchInterval: 15_000 });
  const items = q.data ?? [];
  const critical = items.filter((a) => a.level === "critical").length;
  return (
    <Card className="flex max-h-[400px] flex-col p-5 xl:col-span-4" delay={180}>
      <CardHeader
        eyebrow="Alerts"
        title={items.length ? `${items.length} need attention` : "All clear"}
        actions={critical > 0 && <span className="rounded-full bg-block px-2.5 py-1 font-mono text-[11px] font-semibold text-ink">{critical} critical</span>}
      />
      <div className="-mx-2 mt-4 flex-1 overflow-y-auto">
        {q.isLoading && <Skeleton className="mx-2 h-40" />}
        {!q.isLoading && items.length === 0 && <Empty icon={<BellOff />} title="Nothing to review" body="Down nodes and users out of data or time show up here." />}
        <ul className="flex flex-col gap-1">
          {items.slice(0, 30).map((a, i) => {
            const m = ALERT_ICON[a.level];
            const to = a.node_id ? "/nodes" : a.user_id ? `/users?open=${a.user_id}` : "/";
            return (
              <motion.li key={`${a.kind}-${a.user_id ?? a.node_id}-${i}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
                <Link to={to} className="flex items-start gap-3 rounded-2xl px-2 py-2.5 transition hover:bg-panel-2">
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-xl border [&>svg]:size-4", m.cls)}>{m.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] leading-snug">{a.title}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-haze">
                      {a.detail ?? (a.data_limit ? `${bytes(a.used_bytes)} of ${bytes(a.data_limit)}` : a.at ? relative(a.at) : "")}
                    </span>
                  </span>
                </Link>
              </motion.li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}

function NodesCard({ nodes, loading }: { nodes?: Node[]; loading: boolean }) {
  const slowMs = useSlowMs();
  return (
    <Card className="p-5 xl:col-span-12" delay={240}>
      <CardHeader eyebrow="Infrastructure" title="Node health" actions={<ArrowLink to="/nodes" label="Open nodes" />} />
      {loading && <Skeleton className="mt-5 h-32" />}
      {nodes && nodes.length === 0 && (
        <Empty
          icon={<Server />}
          title="No nodes yet"
          body="A node answers DNS for your users and relays proxied traffic."
          action={
            <Link to="/nodes?new=1">
              <Button variant="primary" icon={<Plus className="size-4" />}>
                Add node
              </Button>
            </Link>
          }
        />
      )}
      {nodes && nodes.length > 0 && (
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {nodes.map((n) => {
            const h = nodeHealth(n, slowMs);
            return (
              <Link key={n.id} to="/nodes" className={cn("group flex items-center gap-4 rounded-2xl border bg-panel-2 p-4 transition hover:bg-panel-3", "border-line")}>
                <HealthOrb health={h} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] font-semibold">{n.name}</span>
                    <span className={cn("font-mono text-[11px] uppercase tracking-wider", HEALTH[h].text)}>{HEALTH[h].label}</span>
                  </div>
                  <div className="mt-1.5 flex gap-3 font-mono text-[12px] text-fog">
                    {h === "down" || h === "off" ? (
                      <span className="truncate">{n.disabled ? "Turned off" : (n.message ?? "No answer")}</span>
                    ) : (
                      <>
                        <span>{n.stats.latency_ms ?? "—"} ms</span>
                        <span>{(n.stats.qps ?? 0).toFixed(1)} q/s</span>
                        <span>up {duration(n.stats.uptime_secs)}</span>
                      </>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function TopUsers() {
  const q = useQuery({
    queryKey: ["users", "top"],
    queryFn: () => api.get<{ users: User[]; total: number }>("/api/users?sort=usage&limit=6"),
    refetchInterval: 30_000,
  });
  const users = q.data?.users ?? [];
  return (
    <Card className="p-5 xl:col-span-12" delay={300}>
      <CardHeader eyebrow="Usage" title="Most data this period" actions={<ArrowLink to="/users?sort=usage" label="All users by usage" />} />
      {q.isLoading && <Skeleton className="mt-5 h-40" />}
      {!q.isLoading && users.length === 0 && <Empty icon={<Plus />} title="No users yet" body="Create a user, then register their IP from the subscription page." />}
      <div className="mt-5 grid grid-cols-1 gap-x-8 md:grid-cols-2 xl:grid-cols-3">
        {users.map((u, i) => (
          <Link key={u.id} to={`/users?open=${u.id}`} className="-mx-2 flex items-center gap-3 rounded-2xl px-2 py-3 transition hover:bg-panel-2">
            <span className="w-5 font-mono text-[12px] text-haze">{String(i + 1).padStart(2, "0")}</span>
            <Avatar name={u.username} online={isOnline(u.online_at)} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[14px] font-semibold">{u.username}</span>
                {u.status !== "active" && <StatusBadge status={u.status} />}
              </div>
              <UsageBar used={u.used_bytes} limit={u.data_limit} className="mt-2" />
              <div className="mt-1.5 font-mono text-[11px] text-fog">
                {bytes(u.used_bytes)}
                <span className="text-haze">{u.data_limit ? ` of ${bytes(u.data_limit)}` : " · no limit"}</span>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </Card>
  );
}

const HUES = ["from-violet to-direct", "from-proxy to-direct", "from-amber to-block", "from-direct to-violet", "from-block to-violet", "from-proxy to-amber"];

export function Avatar({ name, online, size = 36 }: { name: string; online?: boolean; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      <span className={cn("grid size-full place-items-center rounded-full bg-gradient-to-br font-display text-[12px] font-medium text-ink", HUES[h % HUES.length])}>
        {name.slice(0, 2).toUpperCase()}
      </span>
      {online && <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-panel bg-proxy" />}
    </span>
  );
}
