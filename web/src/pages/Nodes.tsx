import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Ban, MoreHorizontal, Pencil, Play, Plus, RefreshCw, RotateCcw, ScrollText, Server, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { HealthOrb, HEALTH } from "../components/charts";
import { Button, Card, CopyButton, Drawer, Empty, Field, Menu, MenuItem, Modal, PageHeader, Segmented, Skeleton, UsageBar, cn, useToast } from "../components/ui";
import { api, type Node, type ResetStrategy, type SystemStats } from "../lib/api";
import { bytes, compact, duration, GB, relative, shortDate } from "../lib/format";
import { nodeHealth, useSlowMs } from "../lib/session";
import { COUNTRIES, countryName, flag } from "../lib/countries";
import { NodeDetail, type DetailTab } from "./NodeDetail";

const RESET_LABEL: Record<ResetStrategy, string> = { no_reset: "never resets", day: "resets daily", week: "resets weekly", month: "resets monthly", year: "resets yearly" };

export function Nodes() {
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: () => api.get<Node[]>("/api/nodes"), refetchInterval: 5_000 });
  const sys = useQuery({ queryKey: ["system"], queryFn: () => api.get<SystemStats>("/api/system") });
  const [editing, setEditing] = useState<Node | null>(null);
  const [removing, setRemoving] = useState<Node | null>(null);
  const [resetting, setResetting] = useState<Node | null>(null);
  const [detail, setDetail] = useState<{ id: number; tab: DetailTab } | null>(null);
  const creating = params.get("new") === "1";
  const slowMs = useSlowMs();

  const reconnect = useMutation({
    mutationFn: (n: Node) => api.post(`/api/nodes/${n.id}/reconnect`),
    onSuccess: (_, n) => {
      qc.invalidateQueries({ queryKey: ["nodes"] });
      toast(`Reconnecting to ${n.name}`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const resetUsage = useMutation({
    mutationFn: (n: Node) => api.post(`/api/nodes/${n.id}/reset`),
    onSuccess: (_, n) => {
      qc.invalidateQueries({ queryKey: ["nodes"] });
      setResetting(null);
      toast(`${n.name} counts from zero again`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const toggle = useMutation({
    mutationFn: (n: Node) => api.put(`/api/nodes/${n.id}`, { disabled: !n.disabled }),
    onSuccess: (_, n) => {
      qc.invalidateQueries({ queryKey: ["nodes"] });
      toast(n.disabled ? `${n.name} turned on` : `${n.name} turned off`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: (n: Node) => api.del(`/api/nodes/${n.id}`),
    onSuccess: (_, n) => {
      qc.invalidateQueries({ queryKey: ["nodes"] });
      setRemoving(null);
      toast(`${n.name} removed`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const list = nodes.data ?? [];
  const healthy = list.filter((n) => nodeHealth(n, slowMs) === "healthy").length;
  const detailNode = detail ? (list.find((n) => n.id === detail.id) ?? null) : null;

  return (
    <div>
      <PageHeader
        title="Nodes"
        sub={nodes.data ? `${healthy} of ${list.length} healthy · config v${sys.data?.config_version ?? "–"}` : " "}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setParams({ new: "1" })}>
            Add node
          </Button>
        }
      />

      {nodes.isLoading && (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-72 rounded-[20px]" />
          ))}
        </div>
      )}

      {nodes.data && list.length === 0 && (
        <Card>
          <Empty
            icon={<Server />}
            title="No nodes yet"
            body="Install the node on a Linux VPS with Docker, then add it here with its secret and certificate fingerprint."
            action={
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setParams({ new: "1" })}>
                Add node
              </Button>
            }
          />
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2 md:gap-4 2xl:grid-cols-3">
        {list.map((n, i) => (
          <NodeCard
            key={n.id}
            node={n}
            delay={i * 50}
            configVersion={sys.data?.config_version}
            slowMs={slowMs}
            onOpen={(tab) => setDetail({ id: n.id, tab })}
            onReconnect={() => reconnect.mutate(n)}
            onReset={() => setResetting(n)}
            onEdit={() => setEditing(n)}
            onToggle={() => toggle.mutate(n)}
            onRemove={() => setRemoving(n)}
          />
        ))}
      </div>

      <NodeForm
        open={creating || editing != null}
        node={editing}
        onClose={() => {
          setEditing(null);
          if (creating) setParams({});
        }}
      />
      <NodeDetail node={detailNode} tab={detail?.tab ?? "load"} onTab={(tab) => detail && setDetail({ ...detail, tab })} onClose={() => setDetail(null)} />
      <Modal
        open={resetting != null}
        onOpenChange={(o) => !o && setResetting(null)}
        title={`Restart ${resetting?.name}'s data count?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetting(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={resetUsage.isPending} onClick={() => resetting && resetUsage.mutate(resetting)}>
              Restart count
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-fog">
          The node's traffic counts from zero{resetting?.data_limit ? " and, if it hit its limit, it serves users again on the next sync" : ""}. Users keep their own usage.
        </p>
      </Modal>
      <Modal
        open={removing != null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>
              Remove node
            </Button>
          </>
        }
      >
        The panel stops syncing this node. The node keeps serving its last config until you stop its container.
      </Modal>
    </div>
  );
}

function NodeCard({
  node: n,
  delay,
  configVersion,
  slowMs,
  onOpen,
  onReconnect,
  onReset,
  onEdit,
  onToggle,
  onRemove,
}: {
  node: Node;
  delay: number;
  configVersion?: number;
  slowMs: number;
  onOpen: (tab: DetailTab) => void;
  onReconnect: () => void;
  onReset: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const h = nodeHealth(n, slowMs);
  const over = n.data_limit != null && n.used_bytes >= n.data_limit;
  const sys = n.stats.system;
  const meta = HEALTH[h];
  const live = h === "healthy" || h === "slow";
  const behind = configVersion != null && live && n.applied_version < configVersion;
  return (
    <Card className={cn("relative flex flex-col overflow-hidden p-5", h === "off" && "opacity-70")} delay={delay}>
      <div className="pointer-events-none absolute -top-24 -right-24 size-56 rounded-full blur-[80px]" style={{ background: meta.color, opacity: h === "off" ? 0 : 0.09 }} />
      <div className="relative flex items-start gap-4">
        <HealthOrb health={h} size={52} />
        <div className="min-w-0 flex-1 pt-1">
          <div className="flex items-center gap-2">
            {n.country && (
              <span className="text-[16px] leading-none" title={countryName(n.country)}>
                {flag(n.country)}
              </span>
            )}
            <h2 className="truncate text-[16px] font-semibold tracking-tight">{n.name}</h2>
          </div>
          <div className="mt-1 truncate font-mono text-[12px] text-fog">{n.public_ipv4 ?? n.api_address.split(":")[0]}</div>
          <span className={cn("mt-2.5 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] tracking-wider uppercase", meta.ring, meta.text)}>
            {meta.label}
          </span>
        </div>
        <Menu
          trigger={
            <button aria-label={`Actions for ${n.name}`} className="grid size-9 place-items-center rounded-full text-fog transition hover:bg-panel-3 hover:text-paper">
              <MoreHorizontal className="size-5" />
            </button>
          }
        >
          <MenuItem icon={<Activity />} onSelect={() => onOpen("load")}>
            Load history
          </MenuItem>
          <MenuItem icon={<ScrollText />} onSelect={() => onOpen("logs")}>
            Logs
          </MenuItem>
          <MenuItem icon={<Pencil />} onSelect={onEdit}>
            Edit
          </MenuItem>
          {!n.disabled && (
            <MenuItem icon={<RefreshCw />} onSelect={onReconnect}>
              Reconnect now
            </MenuItem>
          )}
          <MenuItem icon={<RotateCcw />} onSelect={onReset}>
            Restart data count
          </MenuItem>
          <MenuItem icon={n.disabled ? <Play /> : <Ban />} onSelect={onToggle}>
            {n.disabled ? "Turn on" : "Turn off"}
          </MenuItem>
          <MenuItem icon={<Trash2 />} onSelect={onRemove} danger>
            Remove
          </MenuItem>
        </Menu>
      </div>

      {live ? (
        <div className="relative mt-5 grid grid-cols-3 gap-px overflow-hidden rounded-2xl border border-line bg-line">
          <Stat label="Latency" value={`${n.stats.latency_ms ?? "—"}`} unit="ms" warn={(n.stats.latency_ms ?? 0) > slowMs} />
          <Stat label="Queries" value={(n.stats.qps ?? 0).toFixed(1)} unit="/s" />
          <Stat label="Cache" value={`${Math.round((n.stats.cache_hit_rate ?? 0) * 100)}`} unit="%" />
          <Stat label="Relays" value={compact(n.stats.relay_active ?? 0)} unit="open" />
          <Stat label="Users" value={compact(n.stats.users ?? 0)} />
          <Stat label="Uptime" value={duration(n.stats.uptime_secs)} />
        </div>
      ) : (
        <div className={cn("relative mt-5 rounded-2xl border px-4 py-3.5 text-[13px]", h === "down" ? "border-block/25 bg-block/5 text-block" : "border-line bg-panel-2 text-fog")}>
          {n.disabled ? "Turned off. The panel does not push config or read usage from this node." : (n.message ?? "Waiting for the first answer from the node.")}
        </div>
      )}

      {(n.data_limit != null || n.used_bytes > 0) && (
        <div className="relative mt-5">
          <div className="flex items-baseline justify-between text-[13px]">
            <span className={cn("label", over && "text-block")}>{over ? "Data limit reached" : "Data"}</span>
            <span className="font-mono text-[12px]">
              {bytes(n.used_bytes)}
              <span className="text-haze"> / {n.data_limit == null ? "no limit" : bytes(n.data_limit)}</span>
            </span>
          </div>
          <UsageBar used={n.used_bytes} limit={n.data_limit} className="mt-2" />
          <div className="mt-1.5 text-[11px] text-haze">
            Since {shortDate(n.last_reset_at)} · {RESET_LABEL[n.reset_strategy]}
          </div>
        </div>
      )}

      {sys && live && (
        <div className="relative mt-5 grid grid-cols-3 gap-3 text-[12px]">
          <Mini label="CPU" ratio={sys.cpu_percent / 100} text={`${Math.round(sys.cpu_percent)}%`} />
          <Mini label="RAM" ratio={sys.mem_total ? sys.mem_used / sys.mem_total : 0} text={bytes(sys.mem_used, 0)} />
          <Mini label="Disk" ratio={sys.disk_total ? sys.disk_used / sys.disk_total : 0} text={`${Math.round(sys.disk_total ? (sys.disk_used / sys.disk_total) * 100 : 0)}%`} />
        </div>
      )}

      <dl className="relative mt-5 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
        <Row k="API" v={<span className="font-mono">{n.api_address}</span>} />
        <Row k="Version" v={n.node_version ?? "—"} />
        <Row
          k="Config"
          v={
            <span className={cn(behind && "text-amber")}>
              v{n.applied_version}
              {behind ? " · syncing" : ""}
            </span>
          }
        />
        <Row k="Seen" v={relative(n.last_seen_at)} />
        <Row k="Usage rate" v={`×${n.usage_coefficient}`} />
        {n.public_ipv6 && <Row k="IPv6" v={<span className="font-mono">{n.public_ipv6}</span>} />}
        {n.dns_domain && <Row k="Encrypted DNS" v={<span className="font-mono">{n.dns_domain}</span>} />}
      </dl>
      <div className="relative mt-auto flex gap-2 pt-5">
        <Button size="sm" variant="ghost" icon={<Activity className="size-4" />} onClick={() => onOpen("load")}>
          Load
        </Button>
        <Button size="sm" variant="ghost" icon={<ScrollText className="size-4" />} onClick={() => onOpen("logs")}>
          Logs
        </Button>
      </div>
    </Card>
  );
}

function Mini({ label, ratio, text }: { label: string; ratio: number; text: string }) {
  const r = Math.min(1, Math.max(0, ratio));
  return (
    <div>
      <div className="flex justify-between">
        <span className="text-haze">{label}</span>
        <span>{text}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-panel-3">
        <div className={cn("h-full rounded-full", r > 0.9 ? "bg-block" : r > 0.75 ? "bg-amber" : "bg-proxy")} style={{ width: `${r * 100}%` }} />
      </div>
    </div>
  );
}

function Stat({ label, value, unit, warn }: { label: string; value: string; unit?: string; warn?: boolean }) {
  return (
    <div className="bg-panel-2 px-3.5 py-3">
      <div className="label">{label}</div>
      <div className={cn("mt-1 flex items-baseline gap-1", warn && "text-amber")}>
        <span className="num text-[18px]">{value}</span>
        {unit && <span className="text-[11px] text-fog">{unit}</span>}
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-haze">{k}</dt>
      <dd className="truncate">{v}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- form

const INSTALL = `mkdir -p /opt/smartdns-node && cd /opt/smartdns-node
# copy deploy/node/docker-compose.yml from the SmartDNS repository here
docker compose up -d`;
const INFO = "docker compose exec node smartdns-node info";

function NodeForm({ open, node, onClose }: { open: boolean; node: Node | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const blank = { name: "", api_address: "", secret: "", fingerprint: "", public_ipv4: "", public_ipv6: "", usage_coefficient: "1", data_limit: "", dns_domain: "", country: "" };
  const [reset, setReset] = useState<ResetStrategy>("no_reset");
  const [f, setF] = useState(blank);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setErr(null);
    setF(
      node
        ? {
            name: node.name,
            api_address: node.api_address,
            secret: "",
            fingerprint: node.fingerprint,
            public_ipv4: node.public_ipv4 ?? "",
            public_ipv6: node.public_ipv6 ?? "",
            usage_coefficient: String(node.usage_coefficient),
            data_limit: node.data_limit != null ? String(+(node.data_limit / GB).toFixed(2)) : "",
            dns_domain: node.dns_domain ?? "",
            country: node.country ?? "",
          }
        : blank,
    );
    setReset(node?.reset_strategy ?? "no_reset");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, node]);
  const up = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  // Pasting the whole output of `smartdns-node info` fills both fields.
  const onPasteInfo = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const t = e.clipboardData.getData("text");
    const s = /secret:\s*(\S+)/.exec(t)?.[1];
    const fp = /fingerprint:\s*([0-9a-fA-F:]+)/.exec(t)?.[1];
    if (s && fp) {
      e.preventDefault();
      setF((x) => ({ ...x, secret: s, fingerprint: fp }));
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!f.name.trim()) throw new Error("Give the node a name.");
      if (!f.api_address.trim()) throw new Error("Enter the node's API address.");
      if (!node && !f.secret.trim()) throw new Error("Paste the secret from the info command.");
      if (!f.fingerprint.trim()) throw new Error("Paste the certificate fingerprint from the info command.");
      const coef = Number(f.usage_coefficient);
      const limit = f.data_limit.trim() ? Math.round(Number(f.data_limit) * GB) : null;
      if (limit != null && (!Number.isFinite(limit) || limit <= 0)) throw new Error("The data limit must be a number of GB.");
      const body: Record<string, unknown> = {
        name: f.name.trim(),
        api_address: f.api_address.trim(),
        fingerprint: f.fingerprint.trim(),
        public_ipv4: f.public_ipv4.trim() || null,
        public_ipv6: f.public_ipv6.trim() || null,
        usage_coefficient: Number.isFinite(coef) ? coef : 1,
        data_limit: limit,
        reset_strategy: reset,
        dns_domain: f.dns_domain.trim().toLowerCase() || null,
        country: f.country || null,
      };
      if (f.secret.trim()) body.secret = f.secret.trim();
      return node ? api.put(`/api/nodes/${node.id}`, body) : api.post("/api/nodes", body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nodes"] });
      toast(node ? "Node saved" : "Node added. First sync runs now.");
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      wide
      title={node ? `Edit ${node.name}` : "Add node"}
      description={node ? undefined : "A node runs DNS and the relay on its own Linux server."}
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {node ? "Save node" : "Add node"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-8">
        {!node && (
          <ol className="flex flex-col gap-5">
            <Step n={1} title="Start the node on the server">
              <Code value={INSTALL} />
              <p className="mt-2 text-[13px] text-haze">The node uses ports 53 (DNS), 80 and 443 (relay) and 62051 (panel API).</p>
            </Step>
            <Step n={2} title="Print its credentials">
              <Code value={INFO} />
            </Step>
            <Step n={3} title="Paste them below" last />
          </ol>
        )}
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_220px]">
            <Field label="Name">{(id) => <input id={id} className="field" value={f.name} onChange={up("name")} placeholder="Frankfurt 1" />}</Field>
            <Field label="Country" hint="Users see it as the location.">
              {(id) => (
                <select id={id} className="field" value={f.country} onChange={(e) => setF((x) => ({ ...x, country: e.target.value }))}>
                  <option value="">Not set</option>
                  {f.country && !COUNTRIES.some(([c]) => c === f.country) && <option value={f.country}>{f.country}</option>}
                  {COUNTRIES.map(([c, name]) => (
                    <option key={c} value={c}>
                      {flag(c)} {name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="API address" hint="Port 62051 is added when missing." className="sm:col-span-2">
              {(id) => <input id={id} className="field font-mono text-[13px]" value={f.api_address} onChange={up("api_address")} placeholder="203.0.113.10" />}
            </Field>
          </div>
          <Field label="Secret" hint={node ? "Leave empty to keep the current secret." : "Paste the full output of the info command here to fill both fields."}>
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.secret} onChange={up("secret")} onPaste={onPasteInfo} autoComplete="off" spellCheck={false} />}
          </Field>
          <Field label="Certificate fingerprint" hint="SHA-256, 64 hex characters. The panel only talks to a node that presents this certificate.">
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.fingerprint} onChange={up("fingerprint")} onPaste={onPasteInfo} spellCheck={false} />}
          </Field>
          <div className="grid gap-5 sm:grid-cols-3">
            <Field label="Public IPv4" hint="Returned for proxied domains.">
              {(id) => <input id={id} className="field font-mono text-[13px]" value={f.public_ipv4} onChange={up("public_ipv4")} placeholder="Same as API" />}
            </Field>
            <Field label="Public IPv6">{(id) => <input id={id} className="field font-mono text-[13px]" value={f.public_ipv6} onChange={up("public_ipv6")} placeholder="None" />}</Field>
            <Field label="Usage rate" hint="Traffic × this rate.">
              {(id) => <input id={id} className="field" inputMode="decimal" value={f.usage_coefficient} onChange={up("usage_coefficient")} />}
            </Field>
          </div>
          <div className="rounded-2xl border border-line p-4 sm:p-5">
            <div className="text-[14px] font-semibold">Traffic cap</div>
            <p className="mt-1 text-[13px] text-fog">When the node reaches it, the panel stops sending users to it until the count restarts.</p>
            <div className="mt-4 grid gap-5 sm:grid-cols-[minmax(0,1fr)_auto]">
              <Field label="Data limit (GB)" hint="Empty for no limit.">
                {(id) => <input id={id} className="field" inputMode="decimal" value={f.data_limit} onChange={up("data_limit")} placeholder="No limit" />}
              </Field>
              <Field label="Count restarts">
                {() => (
                  <Segmented<ResetStrategy>
                    size="sm"
                    label="Count restarts"
                    value={reset}
                    onChange={setReset}
                    options={[
                      { value: "no_reset", label: "Never" },
                      { value: "day", label: "Daily" },
                      { value: "week", label: "Weekly" },
                      { value: "month", label: "Monthly" },
                    ]}
                  />
                )}
              </Field>
            </div>
          </div>
          <Field
            label="Encrypted DNS domain"
            hint={
              <>
                Turns on DNS over HTTPS and TLS. Point <span className="font-mono">{f.dns_domain || "dns.example.com"}</span> and{" "}
                <span className="font-mono">*.{f.dns_domain || "dns.example.com"}</span> at this node, and put a certificate for both in its data folder as{" "}
                <span className="font-mono">dns.crt</span> and <span className="font-mono">dns.key</span>.
              </>
            }
          >
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.dns_domain} onChange={up("dns_domain")} placeholder="dns.example.com" spellCheck={false} />}
          </Field>
          <button type="submit" hidden />
        </form>
      </div>
    </Drawer>
  );
}

function Step({ n, title, children, last }: { n: number; title: string; children?: React.ReactNode; last?: boolean }) {
  return (
    <motion.li initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: n * 0.07 }} className="relative flex gap-4">
      {!last && <span className="absolute top-9 bottom-[-14px] left-[15px] w-px bg-line-2" />}
      <span className="relative grid size-8 shrink-0 place-items-center rounded-full border border-proxy/40 bg-proxy/10 font-mono text-[12px] text-proxy">{n}</span>
      <div className="min-w-0 flex-1 pt-1">
        <div className="text-[14px] font-semibold">{title}</div>
        {children && <div className="mt-2.5">{children}</div>}
      </div>
    </motion.li>
  );
}

export function Code({ value }: { value: string }) {
  return (
    <div className="relative rounded-2xl border border-line bg-ink">
      <pre className="overflow-x-auto px-4 py-3.5 pr-12 font-mono text-[12.5px] leading-relaxed text-paper/90">
        {value.split("\n").map((l, i) => (
          <div key={i} className={l.startsWith("#") ? "text-haze" : undefined}>
            {l}
          </div>
        ))}
      </pre>
      <div className="absolute top-1.5 right-1.5">
        <CopyButton value={value.split("\n").filter((l) => !l.startsWith("#")).join("\n")} />
      </div>
    </div>
  );
}

