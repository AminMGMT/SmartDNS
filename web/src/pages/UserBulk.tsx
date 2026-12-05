import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CalendarPlus, Download, Globe2, HardDriveDownload, Layers, Link2Off, Play, RotateCcw, Route as RouteIcon, Stamp, Trash2, UserCog, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { Button, CopyButton, Drawer, Field, IconButton, Menu, MenuItem, Modal, Segmented, useToast } from "../components/ui";
import { api, type Admin, type Profile, type Template } from "../lib/api";
import { bytes, GB } from "../lib/format";
import { useCan, useMe } from "../lib/session";
import { ServerPicker } from "../components/ServerPicker";
import { Chip } from "./UserDrawers";

type Target = { ids: number[] } | { filter: Record<string, string> };
type BulkKind = "enable" | "disable" | "reset_usage" | "revoke_sub" | "extend" | "add_data" | "set_profile" | "set_nodes" | "set_template" | "set_owner" | "delete";

const COPY: Record<BulkKind, { title: string; body: string; button: string; done: string }> = {
  enable: { title: "Enable", body: "Disabled users become active again. Users out of data or time stay limited or expired.", button: "Enable", done: "enabled" },
  disable: { title: "Disable", body: "Nodes stop answering these users on the next sync. Nothing else changes.", button: "Disable", done: "disabled" },
  reset_usage: { title: "Reset data usage", body: "Used data goes back to zero and limited users become active. Lifetime totals are kept.", button: "Reset usage", done: "reset" },
  revoke_sub: { title: "Replace subscription links", body: "Every current link stops working at once. You need to send each user their new link.", button: "Replace links", done: "given new links" },
  extend: { title: "Change expiry", body: "Adds days to each user's end date, counted from today for users who already expired. Users that never expire are skipped.", button: "Apply", done: "updated" },
  add_data: { title: "Change data limit", body: "Adds to each user's data limit. Users with unlimited data are skipped.", button: "Apply", done: "updated" },
  set_profile: { title: "Change routing profile", body: "These users switch to the profile below on the next sync.", button: "Change profile", done: "moved to the profile" },
  set_nodes: { title: "Change servers", body: "These users can use only the servers below. Nodes update on the next sync.", button: "Change servers", done: "updated" },
  set_template: { title: "Apply a template", body: "Each user gets the template's plan from today: data limit, duration, devices and profile. Used data starts from zero.", button: "Apply template", done: "updated" },
  set_owner: { title: "Move to another admin", body: "The new admin sees and manages these users. Their own user cap still applies.", button: "Move users", done: "moved" },
  delete: { title: "Delete", body: "The users, their devices and usage history are removed. This cannot be undone.", button: "Delete users", done: "deleted" },
};

export function BulkActionBar({ count, target, onClear, onDone }: { count: number; target: Target; onClear: () => void; onDone: () => void }) {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<BulkKind | null>(null);
  const [days, setDays] = useState("30");
  const [sign, setSign] = useState<"add" | "remove">("add");
  const [gb, setGb] = useState("10");
  const [choice, setChoice] = useState("");
  const [nodes, setNodes] = useState<number[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles"), enabled: kind === "set_profile" });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates"), enabled: kind === "set_template" });
  const admins = useQuery({ queryKey: ["admins"], queryFn: () => api.get<Admin[]>("/api/admins"), enabled: kind === "set_owner" && me.is_sudo });

  useEffect(() => {
    setErr(null);
    setChoice("");
    setNodes(me.is_sudo ? null : (me.limits.allowed_node_ids ?? null));
    setSign("add");
  }, [kind]);

  const run = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { ...target, action: kind };
      const s = sign === "add" ? 1 : -1;
      if (kind === "extend") {
        const d = Number(days);
        if (!Number.isInteger(d) || d <= 0) throw new Error("Enter a whole number of days.");
        body.days = d * s;
      }
      if (kind === "add_data") {
        const g = Number(gb);
        if (!Number.isFinite(g) || g <= 0) throw new Error("Enter an amount above zero.");
        body.bytes = Math.round(g * GB) * s;
      }
      if (kind === "set_profile") body.profile_id = choice ? Number(choice) : null;
      if (kind === "set_nodes") {
        if (nodes && nodes.length === 0) throw new Error("Pick at least one server.");
        body.node_ids = nodes;
      }
      if (kind === "set_template") {
        if (!choice) throw new Error("Choose a template.");
        body.template_id = Number(choice);
      }
      if (kind === "set_owner") {
        if (!choice) throw new Error("Choose an admin.");
        body.admin_id = Number(choice);
      }
      return api.post<{ affected: number }>("/api/users/bulk", body);
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["user"] });
      qc.invalidateQueries({ queryKey: ["system"] });
      qc.invalidateQueries({ queryKey: ["alerts"] });
      toast(`${r.affected} ${r.affected === 1 ? "user" : "users"} ${COPY[kind!].done}`);
      setKind(null);
      onDone();
    },
    onError: (e: Error) => setErr(e.message),
  });

  const item = (k: BulkKind, icon: React.ReactNode, label: string, perm: string, danger = false) =>
    can(perm) && (
      <MenuItem key={k} icon={icon} danger={danger} onSelect={() => setKind(k)}>
        {label}
      </MenuItem>
    );

  return (
    <>
      <AnimatePresence>
        {count > 0 && (
          <motion.div
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="fixed inset-x-3 bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.75rem)] z-30 mx-auto flex max-w-xl items-center gap-2 rounded-2xl border border-line-2 bg-panel-2/95 p-2 pl-4 shadow-2xl backdrop-blur-xl lg:bottom-6 lg:left-[236px]"
            role="region"
            aria-label="Selected users"
          >
            <span className="num text-[18px]">{count}</span>
            <span className="mr-auto text-[13px] text-fog">selected</span>
            {can("users.update") && (
              <Button size="sm" icon={<CalendarPlus className="size-4" />} onClick={() => setKind("extend")} className="max-sm:hidden">
                Extend
              </Button>
            )}
            <Menu
              trigger={
                <Button size="sm" variant="primary">
                  Actions
                </Button>
              }
            >
              {item("enable", <Play />, "Enable", "users.update")}
              {item("disable", <Ban />, "Disable", "users.update")}
              {item("extend", <CalendarPlus />, "Change expiry…", "users.update")}
              {item("add_data", <HardDriveDownload />, "Change data limit…", "users.update")}
              {item("reset_usage", <RotateCcw />, "Reset data usage", "users.reset_usage")}
              {item("set_template", <Stamp />, "Apply a template…", "users.update")}
              {item("set_nodes", <Globe2 />, "Change servers…", "users.update")}
              {me.is_sudo && item("set_profile", <RouteIcon />, "Change routing profile…", "users.update")}
              {me.is_sudo && item("set_owner", <UserCog />, "Move to another admin…", "users.set_owner")}
              {item("revoke_sub", <Link2Off />, "Replace subscription links", "users.revoke_sub")}
              {item("delete", <Trash2 />, "Delete…", "users.delete", true)}
            </Menu>
            <IconButton label="Clear selection" onClick={onClear}>
              <X className="size-4" />
            </IconButton>
          </motion.div>
        )}
      </AnimatePresence>

      <Modal
        open={kind != null}
        onOpenChange={(o) => !o && setKind(null)}
        title={kind ? `${COPY[kind].title}: ${count} ${count === 1 ? "user" : "users"}` : ""}
        footer={
          <>
            <Button variant="ghost" onClick={() => setKind(null)}>
              Cancel
            </Button>
            <Button variant={kind === "delete" ? "danger" : "primary"} loading={run.isPending} onClick={() => run.mutate()}>
              {kind ? COPY[kind].button : ""}
            </Button>
          </>
        }
      >
        {kind && (
          <div className="flex flex-col gap-4">
            <p>{COPY[kind].body}</p>
            {(kind === "extend" || kind === "add_data") && (
              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  label="Direction"
                  value={sign}
                  onChange={setSign}
                  options={[
                    { value: "add", label: "Add" },
                    { value: "remove", label: "Remove" },
                  ]}
                />
                <input
                  className="field w-28"
                  inputMode="decimal"
                  value={kind === "extend" ? days : gb}
                  onChange={(e) => (kind === "extend" ? setDays(e.target.value) : setGb(e.target.value))}
                  aria-label={kind === "extend" ? "Days" : "Gigabytes"}
                />
                <span className="text-[14px] text-fog">{kind === "extend" ? "days" : "GB"}</span>
              </div>
            )}
            {kind === "extend" && (
              <div className="flex flex-wrap gap-2">
                {[7, 30, 90].map((d) => (
                  <Chip key={d} on={days === String(d)} onClick={() => setDays(String(d))}>
                    {d} days
                  </Chip>
                ))}
              </div>
            )}
            {kind === "add_data" && (
              <div className="flex flex-wrap gap-2">
                {[5, 10, 50, 100].map((g) => (
                  <Chip key={g} on={gb === String(g)} onClick={() => setGb(String(g))}>
                    {g} GB
                  </Chip>
                ))}
              </div>
            )}
            {kind === "set_profile" && (
              <select className="field" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Profile">
                <option value="">Panel default</option>
                {profiles.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            {kind === "set_nodes" && <ServerPicker value={nodes} onChange={setNodes} allowAll={me.is_sudo || !me.limits.allowed_node_ids} />}
            {kind === "set_template" && (
              <select className="field" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Template">
                <option value="">Choose a template</option>
                {templates.data
                  ?.filter((t) => !t.disabled)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {planSummary(t)}
                    </option>
                  ))}
              </select>
            )}
            {kind === "set_owner" && (
              <select className="field" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Admin">
                <option value="">Choose an admin</option>
                {admins.data?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.username}
                    {a.max_users != null ? ` (${a.users_count} of ${a.max_users} users)` : ""}
                  </option>
                ))}
              </select>
            )}
            {err && <p className="text-[13px] text-block">{err}</p>}
          </div>
        )}
      </Modal>
    </>
  );
}

/** "50 GB · 30 days · 3 devices" */
export function planSummary(t: { data_limit: number | null; duration_days: number | null; device_limit?: number | null; start_on_first_use?: boolean }) {
  const parts = [t.data_limit ? bytes(t.data_limit) : "Unlimited data", t.duration_days ? `${t.duration_days} days${t.start_on_first_use ? " from first use" : ""}` : "no expiry"];
  if (t.device_limit != null) parts.push(`${t.device_limit} ${t.device_limit === 1 ? "device" : "devices"}`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- bulk create

interface Created {
  id: number;
  username: string;
  subscription_url: string;
}

export function BulkCreate({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const toast = useToast();
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates"), enabled: open });
  const [tpl, setTpl] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [start, setStart] = useState("1");
  const [count, setCount] = useState("10");
  const [gb, setGb] = useState("50");
  const [days, setDays] = useState("30");
  const [devices, setDevices] = useState("2");
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Created[] | null>(null);
  const usable = templates.data?.filter((t) => !t.disabled) ?? [];
  const mustTemplate = !me.is_sudo && me.limits?.require_template;
  const t = usable.find((x) => String(x.id) === tpl);

  useEffect(() => {
    if (open) {
      setDone(null);
      setErr(null);
    }
  }, [open]);
  useEffect(() => {
    if (open && mustTemplate && !tpl && usable[0]) setTpl(String(usable[0].id));
  }, [open, mustTemplate, tpl, usable]);

  const n = Number(count);
  const s = Number(start);
  const valid = Number.isInteger(n) && n >= 1 && n <= 500 && Number.isInteger(s) && s >= 0;
  const width = valid ? Math.max(2, String(s + n - 1).length) : 2;
  const name = (i: number) => `${t?.username_prefix ?? ""}${prefix}${String(i).padStart(width, "0")}${suffix}${t?.username_suffix ?? ""}`;

  const create = useMutation({
    mutationFn: () => {
      if (!prefix.trim()) throw new Error("Enter a name prefix.");
      if (!valid) throw new Error("Create 1 to 500 users, starting from 0 or more.");
      const body: Record<string, unknown> = { username: prefix.trim(), suffix: suffix.trim(), count: n, start: s };
      if (t) body.template_id = t.id;
      else {
        const g = gb.trim() === "" ? null : Number(gb);
        const d = days.trim() === "" ? null : Number(days);
        const dev = devices.trim() === "" ? null : Number(devices);
        body.data_limit = g == null ? null : Math.round(g * GB);
        body.expire_at = d == null ? null : new Date(Date.now() + d * 86400_000).toISOString();
        body.device_limit = dev;
      }
      return api.post<{ created: number; users: Created[] }>("/api/users/bulk_create", body);
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["system"] });
      toast(`${r.created} users created`);
      setDone(r.users);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const asText = (done ?? []).map((u) => `${u.username}\t${u.subscription_url}`).join("\n");
  const download = () => {
    const blob = new Blob([`username\tlink\n${asText}\n`], { type: "text/tab-separated-values" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `smartdns-${prefix || "users"}.tsv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={done ? `${done.length} users created` : "Create many users"}
      description={done ? "Send each user their own link." : "Numbered accounts that share one plan."}
      footer={
        done ? (
          <>
            <CopyButton value={asText} label="Copy all" />
            <Button icon={<Download className="size-4" />} onClick={download}>
              Download list
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            {err && <p className="mr-auto max-w-[55%] text-[13px] text-block">{err}</p>}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" icon={<Layers className="size-4" />} loading={create.isPending} onClick={() => create.mutate()}>
              Create {valid ? n : ""} users
            </Button>
          </>
        )
      }
    >
      {done ? (
        <ul className="flex flex-col gap-1.5">
          {done.map((u) => (
            <li key={u.id} className="flex items-center gap-3 rounded-2xl border border-line bg-panel-2 py-1.5 pr-1.5 pl-4">
              <span className="w-32 shrink-0 truncate text-[14px] font-semibold">{u.username}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-haze">{u.subscription_url}</span>
              <CopyButton value={u.subscription_url} label={`Copy ${u.username}'s link`} />
            </li>
          ))}
        </ul>
      ) : (
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Plan" hint={t ? planSummary(t) : mustTemplate ? "Your role creates users from templates only." : "Set the plan below, or start from a template."}>
            {(id) => (
              <select id={id} className="field" value={tpl} onChange={(e) => setTpl(e.target.value)}>
                {!mustTemplate && <option value="">Custom plan</option>}
                {usable.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {!t && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Data (GB)" hint="Empty: unlimited">
                {(id) => <input id={id} className="field" inputMode="decimal" value={gb} onChange={(e) => setGb(e.target.value)} placeholder="Unlimited" />}
              </Field>
              <Field label="Days" hint="Empty: never ends">
                {(id) => <input id={id} className="field" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="Never" />}
              </Field>
              <Field label="Devices" hint="Empty: no limit">
                {(id) => <input id={id} className="field" inputMode="numeric" value={devices} onChange={(e) => setDevices(e.target.value)} placeholder="No limit" />}
              </Field>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Field label="Prefix" className="col-span-2">
              {(id) => <input id={id} className="field" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="cafe" autoComplete="off" />}
            </Field>
            <Field label="Start at">
              {(id) => <input id={id} className="field" inputMode="numeric" value={start} onChange={(e) => setStart(e.target.value)} />}
            </Field>
            <Field label="How many">
              {(id) => <input id={id} className="field" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />}
            </Field>
          </div>
          <Field label="Suffix" hint="Optional, after the number.">
            {(id) => <input id={id} className="field" value={suffix} onChange={(e) => setSuffix(e.target.value)} autoComplete="off" />}
          </Field>
          {prefix.trim() && valid && (
            <div className="rounded-2xl border border-line bg-panel-2 px-4 py-3.5">
              <div className="label">Usernames</div>
              <div className="mt-2 font-mono text-[13px] break-all text-paper">
                {name(s)}
                {n > 1 && <span className="text-haze">, {n > 2 ? "… , " : ""}</span>}
                {n > 1 && name(s + n - 1)}
              </div>
            </div>
          )}
          <button type="submit" hidden />
        </form>
      )}
    </Drawer>
  );
}
