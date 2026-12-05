import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CalendarClock, KeyRound, Link2Off, MoreHorizontal, Pencil, Play, Plus, QrCode, RotateCcw, Smartphone, Trash2, UserCog, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { Ring, TrafficBars } from "../components/charts";
import { Button, CopyButton, Drawer, Field, IconButton, Menu, MenuItem, Modal, Segmented, Skeleton, StatusBadge, Switch, useToast } from "../components/ui";
import { ServerPicker, serverSummary, useServers } from "../components/ServerPicker";
import { api, type Admin, type NextPlan, type Profile, type ResetStrategy, type Template, type UsagePoint, type User } from "../lib/api";
import { bytes, GB, isOnline, relative, shortDate } from "../lib/format";
import { useCan, useMe } from "../lib/session";
import { planSummary } from "./UserBulk";

const RESET_LABEL: Record<ResetStrategy, string> = {
  no_reset: "Never",
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
  year: "Yearly",
};

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["users"] });
    qc.invalidateQueries({ queryKey: ["user"] });
    qc.invalidateQueries({ queryKey: ["system"] });
    qc.invalidateQueries({ queryKey: ["alerts"] });
  };
}

// ---------------------------------------------------------------- detail

export function UserDetail({ id, onClose, onEdit }: { id: number | null; onClose: () => void; onEdit: (u: User) => void }) {
  const toast = useToast();
  const invalidate = useInvalidate();
  const q = useQuery({
    queryKey: ["user", id],
    queryFn: () => api.get<User>(`/api/users/${id}`),
    enabled: id != null,
    refetchInterval: 15_000,
  });
  const u = q.data;
  const me = useMe();
  const can = useCan();
  const usage = useQuery({
    queryKey: ["user-usage", id],
    queryFn: () => api.get<{ points: UsagePoint[]; nodes: { node_id: number | null; name: string; bytes: number }[] }>(`/api/users/${id}/usage?days=30`),
    enabled: id != null,
    refetchInterval: 60_000,
  });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates"), enabled: id != null });
  const admins = useQuery({ queryKey: ["admins"], queryFn: () => api.get<Admin[]>("/api/admins"), enabled: id != null && me.is_sudo });
  const [qr, setQr] = useState(false);
  const [confirm, setConfirm] = useState<null | "delete" | "reset" | "revoke">(null);
  const [ip, setIp] = useState("");
  const [device, setDevice] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  useEffect(() => {
    setQr(false);
    setIp("");
    setDevice("");
    setOwner(null);
  }, [id]);
  const tpl = templates.data?.find((t) => t.id === u?.template_id);
  const servers = useServers(id != null);

  const addDevice = useMutation({
    mutationFn: (name: string) => api.post(`/api/users/${id}/devices`, { name }),
    onSuccess: () => {
      invalidate();
      setDevice("");
      toast("Device added");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const delDevice = useMutation({
    mutationFn: (d: number) => api.del(`/api/users/${id}/devices/${d}`),
    onSuccess: () => {
      invalidate();
      toast("Device removed");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const move = useMutation({
    mutationFn: (to: number) => api.put(`/api/users/${id}/owner`, { admin_id: to }),
    onSuccess: () => {
      invalidate();
      setOwner(null);
      toast("Owner changed");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const act = useMutation({
    mutationFn: async (kind: "delete" | "reset" | "revoke" | "disable" | "enable") => {
      if (kind === "delete") return api.del(`/api/users/${id}`);
      if (kind === "reset") return api.post(`/api/users/${id}/reset`);
      if (kind === "revoke") return api.post(`/api/users/${id}/revoke_sub`);
      return api.put(`/api/users/${id}`, { status: kind === "disable" ? "disabled" : "active" });
    },
    onSuccess: (_, kind) => {
      invalidate();
      setConfirm(null);
      const msg = { delete: "User deleted", reset: "Usage reset", revoke: "New subscription link created", disable: "User disabled", enable: "User enabled" }[kind];
      toast(msg);
      if (kind === "delete") onClose();
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const addIp = useMutation({
    mutationFn: (v: string) => api.post(`/api/users/${id}/ips`, { ip: v }),
    onSuccess: () => {
      invalidate();
      setIp("");
      toast("IP added");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const delIp = useMutation({
    mutationFn: (v: string) => api.del(`/api/users/${id}/ips/${encodeURIComponent(v)}`),
    onSuccess: () => {
      invalidate();
      toast("IP removed");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const ratio = u?.data_limit ? u.used_bytes / u.data_limit : null;

  return (
    <>
      <Drawer
        open={id != null}
        onOpenChange={(o) => !o && onClose()}
        title={
          u ? (
            <span className="flex items-center gap-3">
              {u.username}
              {isOnline(u.online_at) && <span className="size-2 rounded-full bg-proxy" title="Online" />}
            </span>
          ) : (
            "User"
          )
        }
        description={u ? `Created ${shortDate(u.created_at)}` : undefined}
        footer={
          u && (
            <>
              {can("users.delete") && (
                <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setConfirm("delete")} className="mr-auto max-sm:w-11 max-sm:px-0" aria-label="Delete user">
                  <span className="max-sm:hidden">Delete</span>
                </Button>
              )}
              {(can("users.reset_usage") || can("users.revoke_sub") || (me.is_sudo && can("users.set_owner"))) && (
                <Menu
                  trigger={
                    <Button className={can("users.delete") ? undefined : "mr-auto"} aria-label="More actions">
                      <MoreHorizontal className="size-4" />
                    </Button>
                  }
                >
                  {can("users.reset_usage") && (
                    <MenuItem icon={<RotateCcw />} onSelect={() => setConfirm("reset")}>
                      Reset data usage
                    </MenuItem>
                  )}
                  {can("users.revoke_sub") && (
                    <MenuItem icon={<Link2Off />} onSelect={() => setConfirm("revoke")}>
                      Replace subscription link
                    </MenuItem>
                  )}
                  {me.is_sudo && can("users.set_owner") && (
                    <MenuItem icon={<UserCog />} onSelect={() => setOwner(String(u.admin_id ?? ""))}>
                      Move to another admin
                    </MenuItem>
                  )}
                </Menu>
              )}
              {can("users.update") &&
                (u.status === "disabled" ? (
                  <Button icon={<Play className="size-4" />} loading={act.isPending && act.variables === "enable"} onClick={() => act.mutate("enable")}>
                    Enable
                  </Button>
                ) : (
                  <Button icon={<Ban className="size-4" />} loading={act.isPending && act.variables === "disable"} onClick={() => act.mutate("disable")}>
                    Disable
                  </Button>
                ))}
              {can("users.update") && (
                <Button variant="primary" icon={<Pencil className="size-4" />} onClick={() => onEdit(u)}>
                  Edit
                </Button>
              )}
            </>
          )
        }
      >
        {!u && <Skeleton className="h-80" />}
        {u && (
          <div className="flex flex-col gap-7">
            {/* usage */}
            <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
              <Ring value={ratio} size={132}>
                <div>
                  <div className="num text-[24px] leading-none">{bytes(u.used_bytes)}</div>
                  <div className="mt-1.5 text-[12px] text-fog">{u.data_limit ? `of ${bytes(u.data_limit)}` : "No data limit"}</div>
                </div>
              </Ring>
              <dl className="grid w-full flex-1 grid-cols-2 gap-x-4 gap-y-4">
                <Fact label="Status">
                  <StatusBadge status={u.status} />
                </Fact>
                <Fact label="Expires">
                  {u.status === "on_hold" ? (
                    <span className="text-violet">{u.on_hold_duration_secs ? `${Math.round(u.on_hold_duration_secs / 86400)} days from first use` : "On first use"}</span>
                  ) : u.expire_at ? (
                    <span title={shortDate(u.expire_at)}>{relative(u.expire_at)}</span>
                  ) : (
                    "Never"
                  )}
                </Fact>
                <Fact label="Data reset">{RESET_LABEL[u.reset_strategy]}</Fact>
                <Fact label="Last seen">{isOnline(u.online_at) ? <span className="text-proxy">Online now</span> : relative(u.online_at)}</Fact>
                <Fact label="Lifetime">{bytes(u.lifetime_used_bytes)}</Fact>
                <Fact label="Devices">
                  {u.ips.length + u.devices.length}
                  {u.device_limit != null ? ` of ${u.device_limit}` : " (no limit)"}
                </Fact>
                <Fact label="Servers">{serverSummary(u.node_ids, servers.data)}</Fact>
                {tpl && <Fact label="Template">{tpl.name}</Fact>}
                {me.is_sudo && <Fact label="Owner">{u.admin_username ?? "None"}</Fact>}
              </dl>
            </div>
            {(u.next_plan || u.auto_delete_days != null || (u.status === "on_hold" && u.on_hold_timeout)) && (
              <div className="flex flex-col gap-2">
                {u.next_plan && (
                  <PlanNote icon={<CalendarClock />} tone="violet">
                    When this plan ends: {planSummary(u.next_plan)}
                    {u.next_plan.add_remaining ? ", unused data carried over" : ""}.
                  </PlanNote>
                )}
                {u.status === "on_hold" && u.on_hold_timeout && <PlanNote icon={<CalendarClock />}>Starts on {shortDate(u.on_hold_timeout)} if not used before.</PlanNote>}
                {u.auto_delete_days != null && (
                  <PlanNote icon={<Trash2 />} tone="block">
                    Deleted {u.auto_delete_days === 0 ? "as soon as" : `${u.auto_delete_days} ${u.auto_delete_days === 1 ? "day" : "days"} after`} the plan runs out.
                  </PlanNote>
                )}
              </div>
            )}
            {u.note && <p className="rounded-2xl border border-line bg-panel-2 px-4 py-3 text-[14px] text-fog">{u.note}</p>}

            {/* usage */}
            <section>
              <div className="mb-3 flex items-baseline justify-between">
                <h3 className="label">Last 30 days</h3>
                {usage.data && <span className="text-[12px] text-haze">{bytes(usage.data.points.reduce((a, p) => a + p.up + p.down, 0))}</span>}
              </div>
              {usage.data ? <TrafficBars points={usage.data.points} className="h-[150px]" /> : <Skeleton className="h-[190px]" />}
              {usage.data && usage.data.nodes.length > 1 && (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {usage.data.nodes.map((n) => (
                    <li key={n.node_id ?? n.name} className="rounded-full border border-line bg-panel-2 px-3 py-1 text-[12px] text-fog">
                      {n.name} <span className="font-mono text-paper">{bytes(n.bytes)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* subscription */}
            <section>
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="label">Subscription link</h3>
                {can("users.revoke_sub") && (
                  <button onClick={() => setConfirm("revoke")} className="flex items-center gap-1.5 text-[12px] text-fog transition hover:text-block">
                    <Link2Off className="size-3.5" /> Replace link
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 rounded-2xl border border-line bg-panel-2 py-1.5 pr-1.5 pl-4">
                <a href={u.subscription_url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-[13px] text-direct hover:underline">
                  {u.subscription_url}
                </a>
                <IconButton label={qr ? "Hide QR code" : "Show QR code"} onClick={() => setQr(!qr)} className={qr ? "text-proxy" : undefined}>
                  <QrCode className="size-4" />
                </IconButton>
                <CopyButton value={u.subscription_url} label="Copy link" />
              </div>
              <AnimatePresence>
                {qr && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="mt-3 flex justify-center rounded-2xl bg-paper p-5">
                      <QRCodeSVG value={u.subscription_url} size={160} bgColor="#e9ecf2" fgColor="#0b0d12" level="M" />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              <p className="mt-2 text-[13px] text-haze">The user opens this link on their device to register its IP and see their usage.</p>
            </section>

            {/* devices */}
            <section>
              <h3 className="label mb-2.5">Registered networks</h3>
              <ul className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {u.ips.map((x) => (
                    <motion.li
                      key={x}
                      layout
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: 12 }}
                      className="flex items-center justify-between rounded-2xl border border-line bg-panel-2 py-1.5 pr-1.5 pl-4"
                    >
                      <span className="font-mono text-[13px]">{x}</span>
                      <IconButton label={`Remove ${x}`} onClick={() => delIp.mutate(x)}>
                        <X className="size-4" />
                      </IconButton>
                    </motion.li>
                  ))}
                </AnimatePresence>
                {u.ips.length === 0 && (
                  <li className="rounded-2xl border border-dashed border-line-2 px-4 py-3 text-[13px] text-fog">
                    {u.devices.length ? "No network registered. Devices with a token still work." : "No network registered. The nodes refuse this user's queries until one is added."}
                  </li>
                )}
              </ul>
              <form
                className={can("users.update") ? "mt-2 flex gap-2" : "hidden"}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (ip.trim()) addIp.mutate(ip.trim());
                }}
              >
                <input className="field flex-1 font-mono text-[13px]" placeholder="Add an IPv4 or IPv6 address" value={ip} onChange={(e) => setIp(e.target.value)} aria-label="IP address" />
                <Button type="submit" icon={<Plus className="size-4" />} loading={addIp.isPending} disabled={!ip.trim()}>
                  Add
                </Button>
              </form>
            </section>

            {/* encrypted DNS devices */}
            <section>
              <h3 className="label mb-1">Encrypted DNS devices</h3>
              <p className="mb-2.5 text-[13px] text-haze">For phones and laptops that change networks. Each gets a token for DNS over HTTPS or TLS; the full addresses are on the subscription page.</p>
              <ul className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {u.devices.map((d) => (
                    <motion.li
                      key={d.id}
                      layout
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: 12 }}
                      className="flex items-center gap-3 rounded-2xl border border-line bg-panel-2 py-1.5 pr-1.5 pl-4"
                    >
                      <Smartphone className="size-4 shrink-0 text-direct" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px]">{d.name}</span>
                        <span className="block truncate font-mono text-[11px] text-haze">{d.token}</span>
                      </span>
                      <CopyButton value={d.token} label={`Copy ${d.name}'s token`} />
                      {can("users.update") && (
                        <IconButton label={`Remove ${d.name}`} onClick={() => delDevice.mutate(d.id)}>
                          <X className="size-4" />
                        </IconButton>
                      )}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
              {can("users.update") && (
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (device.trim()) addDevice.mutate(device.trim());
                  }}
                >
                  <input className="field flex-1" placeholder="Device name, like Sara's iPhone" value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device name" maxLength={40} />
                  <Button type="submit" icon={<KeyRound className="size-4" />} loading={addDevice.isPending} disabled={!device.trim()}>
                    Add
                  </Button>
                </form>
              )}
            </section>
          </div>
        )}
      </Drawer>

      <Modal
        open={owner != null}
        onOpenChange={(o) => !o && setOwner(null)}
        title={`Move ${u?.username}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOwner(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={move.isPending} disabled={!owner || owner === String(u?.admin_id ?? "")} onClick={() => owner && move.mutate(Number(owner))}>
              Move user
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p>The new admin sees and manages this user. Usage counts toward their data cap from now on.</p>
          <select className="field" value={owner ?? ""} onChange={(e) => setOwner(e.target.value)} aria-label="New owner">
            <option value="">Choose an admin</option>
            {admins.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.username}
                {a.is_sudo ? " (sudo)" : ""}
              </option>
            ))}
          </select>
        </div>
      </Modal>

      <Modal
        open={confirm != null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === "delete" ? `Delete ${u?.username}?` : confirm === "reset" ? "Reset data usage?" : "Replace subscription link?"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant={confirm === "delete" ? "danger" : "primary"} loading={act.isPending} onClick={() => confirm && act.mutate(confirm)}>
              {confirm === "delete" ? "Delete user" : confirm === "reset" ? "Reset usage" : "Replace link"}
            </Button>
          </>
        }
      >
        {confirm === "delete" && "The user, their IPs and usage history are removed. Nodes stop answering their queries on the next sync."}
        {confirm === "reset" && `Used data goes back to zero. A limited user becomes active again. Lifetime usage (${bytes(u?.lifetime_used_bytes)}) is kept.`}
        {confirm === "revoke" && "The current link stops working right away. Send the user the new one."}
      </Modal>
    </>
  );
}

function PlanNote({ icon, tone, children }: { icon: React.ReactNode; tone?: "violet" | "block"; children: React.ReactNode }) {
  const cls = tone === "violet" ? "border-violet/25 bg-violet/10 text-violet" : tone === "block" ? "border-block/25 bg-block/10 text-block" : "border-line bg-panel-2 text-fog";
  return (
    <p className={`flex items-start gap-2.5 rounded-2xl border px-4 py-2.5 text-[13px] [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 ${cls}`}>
      {icon}
      <span>{children}</span>
    </p>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="label">{label}</dt>
      <dd className="mt-1.5 truncate text-[14px]">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- form

type ExpiryMode = "never" | "date" | "hold";
type Unit = "GB" | "TB";
type NextMode = "off" | "template" | "custom";

interface FormState {
  username: string;
  template: string;
  profile_id: string;
  nodes: number[] | null;
  limit: string;
  unit: Unit;
  mode: ExpiryMode;
  date: string;
  holdDays: string;
  holdStart: string;
  reset: ResetStrategy;
  devices: string;
  note: string;
  ip: string;
  next: NextMode;
  nextTemplate: string;
  nextGb: string;
  nextDays: string;
  carry: boolean;
  autoDelete: boolean;
  autoDeleteDays: string;
}

const toDateInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const addDays = (n: number) => toDateInput(new Date(Date.now() + n * 86400_000));

function initial(u: User | null, allowedNodes: number[] | null = null): FormState {
  const np: NextPlan | null = u?.next_plan ?? null;
  const base = {
    template: "",
    holdStart: "",
    next: (np ? (np.template_id ? "template" : "custom") : "off") as NextMode,
    nextTemplate: np?.template_id ? String(np.template_id) : "",
    nextGb: np?.data_limit ? String(+(np.data_limit / GB).toFixed(2)) : np ? "" : "50",
    nextDays: np?.duration_days ? String(np.duration_days) : np ? "" : "30",
    carry: np?.add_remaining ?? false,
    autoDelete: u?.auto_delete_days != null,
    autoDeleteDays: u?.auto_delete_days != null ? String(u.auto_delete_days) : "7",
  };
  if (!u)
    return { ...base, username: "", profile_id: "", nodes: allowedNodes, limit: "50", unit: "GB", mode: "date", date: addDays(30), holdDays: "30", reset: "no_reset", devices: "2", note: "", ip: "" };
  const tb = u.data_limit != null && u.data_limit >= 1000 * GB && u.data_limit % (1000 * GB) === 0;
  return {
    ...base,
    username: u.username,
    profile_id: u.profile_id ? String(u.profile_id) : "",
    nodes: u.node_ids,
    limit: u.data_limit == null ? "" : String(+(u.data_limit / (tb ? 1000 * GB : GB)).toFixed(2)),
    unit: tb ? "TB" : "GB",
    mode: u.status === "on_hold" ? "hold" : u.expire_at ? "date" : "never",
    date: u.expire_at ? toDateInput(new Date(u.expire_at)) : addDays(30),
    holdDays: u.on_hold_duration_secs ? String(Math.round(u.on_hold_duration_secs / 86400)) : "30",
    holdStart: u.on_hold_timeout ? toDateInput(new Date(u.on_hold_timeout)) : "",
    reset: u.reset_strategy,
    devices: u.device_limit == null ? "" : String(u.device_limit),
    note: u.note,
    ip: "",
  };
}

export function UserForm({ open, user, onClose, onCreated }: { open: boolean; user: User | null; onClose: () => void; onCreated: (u: User) => void }) {
  const toast = useToast();
  const me = useMe();
  const invalidate = useInvalidate();
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles"), enabled: open });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates"), enabled: open });
  const usable = (templates.data ?? []).filter((t) => !t.disabled);
  const L = me.is_sudo ? null : me.limits;
  const mustTemplate = !!L?.require_template && !user;
  const allowedProfiles = (profiles.data ?? []).filter((p) => !L?.allowed_profile_ids || L.allowed_profile_ids.includes(p.id));
  const roleNodes = L?.allowed_node_ids ?? null;
  const [f, setF] = useState<FormState>(() => initial(user, roleNodes));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF(initial(user, roleNodes));
      setErr(null);
    }
  }, [open, user]);
  useEffect(() => {
    if (open && mustTemplate && !f.template && usable[0]) setF((x) => ({ ...x, template: String(usable[0].id) }));
  }, [open, mustTemplate, f.template, usable]);
  const up = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const tpl = usable.find((t) => String(t.id) === f.template);

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { note: f.note };
      if (!tpl?.node_ids) {
        if (f.nodes && f.nodes.length === 0) throw new Error("Pick at least one server.");
        if (!user || JSON.stringify(f.nodes) !== JSON.stringify(user.node_ids)) body.node_ids = f.nodes;
      }
      if (tpl) {
        body.template_id = tpl.id;
      } else {
        const limit = f.limit.trim() === "" ? null : Math.round(Number(f.limit) * (f.unit === "TB" ? 1000 * GB : GB));
        if (limit != null && (!Number.isFinite(limit) || limit <= 0)) throw new Error("Enter a data limit above zero, or leave it empty for unlimited.");
        const devices = f.devices.trim() === "" ? null : Number(f.devices);
        if (devices != null && (!Number.isInteger(devices) || devices < 1)) throw new Error("Device limit must be a whole number of at least 1.");
        const holdDays = Number(f.holdDays);
        if (f.mode === "hold" && (!Number.isFinite(holdDays) || holdDays <= 0)) throw new Error("Enter how many days the account lasts after first use.");
        Object.assign(body, {
          profile_id: f.profile_id ? Number(f.profile_id) : null,
          data_limit: limit,
          expire_at: f.mode === "date" ? new Date(`${f.date}T23:59:59`).toISOString() : null,
          on_hold_duration_secs: f.mode === "hold" ? Math.round(holdDays * 86400) : null,
          on_hold_timeout: f.mode === "hold" && f.holdStart ? new Date(`${f.holdStart}T00:00:00`).toISOString() : null,
          reset_strategy: f.reset,
          device_limit: devices,
        });
        if (user) {
          if (f.mode === "hold" && user.status !== "on_hold") body.status = "on_hold";
          if (f.mode !== "hold" && user.status === "on_hold") body.status = "active";
        } else if (f.mode === "hold") body.status = "on_hold";
      }
      if (f.next === "off") body.next_plan = null;
      else if (f.next === "template") {
        if (!f.nextTemplate) throw new Error("Choose the template for the next plan.");
        body.next_plan = { template_id: Number(f.nextTemplate), data_limit: null, duration_days: null, add_remaining: f.carry };
      } else {
        const g = f.nextGb.trim() === "" ? null : Number(f.nextGb);
        const d = f.nextDays.trim() === "" ? null : Number(f.nextDays);
        if ((g != null && !(g > 0)) || (d != null && !(Number.isInteger(d) && d > 0))) throw new Error("The next plan needs data above zero and whole days, or empty fields.");
        body.next_plan = { template_id: null, data_limit: g == null ? null : Math.round(g * GB), duration_days: d, add_remaining: f.carry };
      }
      const ad = Number(f.autoDeleteDays);
      if (f.autoDelete && !(Number.isInteger(ad) && ad >= 0)) throw new Error("Auto-delete needs a whole number of days.");
      body.auto_delete_days = f.autoDelete ? ad : null;
      if (user) return api.put<User>(`/api/users/${user.id}`, body);
      body.username = f.username.trim();
      if (f.ip.trim()) body.ips = [f.ip.trim()];
      return api.post<User>("/api/users", body);
    },
    onSuccess: (u) => {
      invalidate();
      toast(user ? "Changes saved" : `${u.username} created`);
      onClose();
      if (!user) onCreated(u);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const fullName = tpl && !user ? `${tpl.username_prefix}${f.username.trim() || "…"}${tpl.username_suffix}` : null;

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={user ? `Edit ${user.username}` : "New user"}
      description={user ? undefined : "The user gets a subscription link right away."}
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()} disabled={!user && !f.username.trim()}>
            {user ? "Save changes" : "Create user"}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!user && (
          <Field label="Username" hint={fullName ? `Saved as ${fullName}` : "Letters, digits, dot, dash and underscore."}>
            {(id) => <input id={id} className="field" value={f.username} onChange={(e) => up("username", e.target.value)} autoFocus placeholder="sara.k" autoComplete="off" />}
          </Field>
        )}

        {usable.length > 0 && (
          <Field label={user ? "Plan" : "Start from"} hint={tpl ? `${planSummary(tpl)}. ${user ? "Starts again from today; used data goes back to zero." : ""}` : mustTemplate ? "Your role creates users from templates only." : undefined}>
            {(id) => (
              <select id={id} className="field" value={f.template} onChange={(e) => up("template", e.target.value)}>
                {!mustTemplate && <option value="">{user ? "Keep the current plan" : "A custom plan"}</option>}
                {usable.map((t) => (
                  <option key={t.id} value={t.id}>
                    {user ? `Switch to ${t.name}` : t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}

        {!tpl && (
          <>
            <Field
              label="Data limit"
              hint={L?.data_limit_max ? `Your role allows up to ${bytes(L.data_limit_max)}${L.data_limit_min ? `, at least ${bytes(L.data_limit_min)}` : ""}.` : "Leave empty for unlimited."}
            >
              {(id) => (
                <div className="flex gap-2">
                  <input id={id} className="field flex-1" inputMode="decimal" value={f.limit} onChange={(e) => up("limit", e.target.value)} placeholder="Unlimited" />
                  <Segmented label="Unit" value={f.unit} onChange={(v) => up("unit", v)} options={[{ value: "GB", label: "GB" }, { value: "TB", label: "TB" }]} className="self-center" />
                </div>
              )}
            </Field>
            <div className="-mt-3 flex flex-wrap gap-2">
              {[10, 50, 100, 250].map((n) => (
                <Chip key={n} on={f.limit === String(n) && f.unit === "GB"} onClick={() => setF((x) => ({ ...x, limit: String(n), unit: "GB" }))}>
                  {n} GB
                </Chip>
              ))}
              {!L?.data_limit_max && (
                <Chip on={f.limit === ""} onClick={() => up("limit", "")}>
                  Unlimited
                </Chip>
              )}
            </div>

            {L?.allow_reset_strategy !== false && (
              <Field label="Data reset">
                {() => (
                  <Segmented
                    label="Data reset"
                    value={f.reset}
                    onChange={(v) => up("reset", v)}
                    size="sm"
                    className="flex-wrap"
                    options={(Object.keys(RESET_LABEL) as ResetStrategy[]).map((k) => ({ value: k, label: RESET_LABEL[k] }))}
                  />
                )}
              </Field>
            )}

            <div className="flex flex-col gap-3">
              <span className="text-[13px] font-semibold text-paper/90">Expiry</span>
              <Segmented
                label="Expiry"
                value={f.mode}
                onChange={(v) => up("mode", v)}
                options={[
                  { value: "date" as ExpiryMode, label: "On a date" },
                  ...(L?.allow_on_hold === false ? [] : [{ value: "hold" as ExpiryMode, label: "After first use" }]),
                  ...(L?.expire_days_max ? [] : [{ value: "never" as ExpiryMode, label: "Never" }]),
                ]}
              />
              {f.mode === "date" && (
                <div className="flex flex-col gap-2">
                  <input type="date" className="field" value={f.date} min={toDateInput(new Date())} onChange={(e) => up("date", e.target.value)} aria-label="Expiry date" />
                  <div className="flex flex-wrap gap-2">
                    {[7, 30, 90, 365]
                      .filter((d) => !L?.expire_days_max || d <= L.expire_days_max)
                      .map((d) => (
                        <Chip key={d} on={f.date === addDays(d)} onClick={() => up("date", addDays(d))}>
                          {d === 365 ? "1 year" : `${d} days`}
                        </Chip>
                      ))}
                  </div>
                </div>
              )}
              {f.mode === "hold" && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <input className="field w-28" inputMode="numeric" value={f.holdDays} onChange={(e) => up("holdDays", e.target.value)} aria-label="Days after first use" />
                    <span className="text-[14px] text-fog">days, counted from the first query</span>
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-[13px] text-fog">Start anyway on (optional)</span>
                    <input type="date" className="field" value={f.holdStart} min={toDateInput(new Date())} onChange={(e) => up("holdStart", e.target.value)} />
                  </label>
                </div>
              )}
              {L?.expire_days_max && <p className="text-[13px] text-haze">Your role allows accounts of up to {L.expire_days_max} days.</p>}
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Device limit" hint={L?.device_limit_max ? `Up to ${L.device_limit_max}.` : "Empty for no limit."}>
                {(id) => <input id={id} className="field" inputMode="numeric" value={f.devices} onChange={(e) => up("devices", e.target.value)} placeholder="No limit" />}
              </Field>
              <Field label="Routing profile">
                {(id) => (
                  <select id={id} className="field" value={f.profile_id} onChange={(e) => up("profile_id", e.target.value)}>
                    {!L?.allowed_profile_ids && <option value="">Panel default</option>}
                    {L?.allowed_profile_ids && !f.profile_id && <option value="">Choose a profile</option>}
                    {allowedProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
          </>
        )}

        <div className="flex flex-col gap-2">
          <div>
            <div className="text-[13px] font-semibold text-paper/90">Servers</div>
            <p className="mt-0.5 text-[12px] text-haze">
              {tpl?.node_ids ? `Set by the ${tpl.name} template.` : "The locations this user can use. The subscription page and apps list only these."}
            </p>
          </div>
          {!tpl?.node_ids && <ServerPicker value={f.nodes} onChange={(v) => up("nodes", v)} allowAll={!roleNodes} />}
        </div>

        {!user && (
          <Field label="First device IP" hint="Optional. The user can also register it from the subscription link.">
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.ip} onChange={(e) => up("ip", e.target.value)} placeholder="203.0.113.24" />}
          </Field>
        )}

        {/* after the plan */}
        <div className="flex flex-col gap-4 rounded-2xl border border-line bg-panel-2/60 p-4">
          {L?.allow_next_plan !== false && (
            <div className="flex flex-col gap-3">
              <div>
                <div className="text-[13px] font-semibold text-paper/90">When this plan ends</div>
                <p className="mt-0.5 text-[13px] text-haze">Switch once to a new plan instead of stopping, when time or data runs out.</p>
              </div>
              <Segmented
                label="Next plan"
                value={f.next}
                onChange={(v) => up("next", v)}
                size="sm"
                options={[
                  { value: "off" as NextMode, label: "Stop" },
                  ...(usable.length ? [{ value: "template" as NextMode, label: "Template" }] : []),
                  { value: "custom" as NextMode, label: "Custom" },
                ]}
              />
              {f.next === "template" && (
                <select className="field" value={f.nextTemplate} onChange={(e) => up("nextTemplate", e.target.value)} aria-label="Next plan template">
                  <option value="">Choose a template</option>
                  {usable.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {planSummary(t)}
                    </option>
                  ))}
                </select>
              )}
              {f.next === "custom" && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-[13px] text-fog">Data (GB)</span>
                    <input className="field" inputMode="decimal" value={f.nextGb} onChange={(e) => up("nextGb", e.target.value)} placeholder="Unlimited" />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-[13px] text-fog">Days</span>
                    <input className="field" inputMode="numeric" value={f.nextDays} onChange={(e) => up("nextDays", e.target.value)} placeholder="Never ends" />
                  </label>
                </div>
              )}
              {f.next !== "off" && (
                <label className="flex items-center justify-between gap-4 text-[14px]">
                  <span>Carry over unused data</span>
                  <Switch checked={f.carry} onChange={(v) => up("carry", v)} label="Carry over unused data" />
                </label>
              )}
            </div>
          )}
          <div className="flex flex-col gap-3 border-t border-line pt-4 first:border-0 first:pt-0">
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-[13px] font-semibold text-paper/90">Delete automatically</span>
                <span className="block text-[13px] text-haze">Remove the user after the plan runs out.</span>
              </span>
              <Switch checked={f.autoDelete} onChange={(v) => up("autoDelete", v)} label="Delete automatically" />
            </label>
            {f.autoDelete && (
              <div className="flex items-center gap-3">
                <input className="field w-24" inputMode="numeric" value={f.autoDeleteDays} onChange={(e) => up("autoDeleteDays", e.target.value)} aria-label="Days before deleting" />
                <span className="text-[14px] text-fog">days after it ends</span>
              </div>
            )}
          </div>
        </div>

        <Field label="Note">
          {(id) => <textarea id={id} className="field min-h-20 py-3" value={f.note} onChange={(e) => up("note", e.target.value)} placeholder="Visible to admins only" />}
        </Field>
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}

export function Chip({ on, onClick, children }: { on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "h-8 rounded-full border px-3.5 text-[12px] font-medium transition " +
        (on ? "border-proxy/50 bg-proxy/10 text-proxy" : "border-line bg-panel-2 text-fog hover:border-line-2 hover:text-paper")
      }
    >
      {children}
    </button>
  );
}

