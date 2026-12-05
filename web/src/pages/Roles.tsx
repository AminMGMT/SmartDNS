import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, MoreHorizontal, Pencil, Plus, ShieldHalf, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Card, Drawer, Empty, Field, Menu, MenuItem, Modal, Skeleton, Switch, cn, useToast } from "../components/ui";
import { api, type PermissionInfo, type Profile, type Role, type RoleLimits, type Template } from "../lib/api";
import { useServers } from "../components/ServerPicker";
import { flag } from "../lib/countries";
import { bytes, GB } from "../lib/format";

export const NO_LIMITS: RoleLimits = {
  data_limit_min: null,
  data_limit_max: null,
  expire_days_min: null,
  expire_days_max: null,
  device_limit_max: null,
  allowed_profile_ids: null,
  allowed_template_ids: null,
  allowed_node_ids: null,
  require_template: false,
  allow_reset_strategy: null,
  allow_next_plan: null,
  allow_on_hold: null,
};

function useCatalog() {
  return useQuery({ queryKey: ["permission-catalog"], queryFn: () => api.get<PermissionInfo[]>("/api/roles/permissions"), staleTime: Infinity });
}

/** Plain-language lines for what a role restricts. */
function limitLines(l: RoleLimits, tplName: (id: number) => string, profName: (id: number) => string, srvName: (id: number) => string): string[] {
  const out: string[] = [];
  const range = (lo: number | null, hi: number | null, f: (n: number) => string) =>
    lo != null && hi != null ? `${f(lo)} to ${f(hi)}` : hi != null ? `up to ${f(hi)}` : lo != null ? `at least ${f(lo)}` : null;
  const d = range(l.data_limit_min, l.data_limit_max, (n) => bytes(n));
  if (d) out.push(`Data ${d}`);
  const e = range(l.expire_days_min, l.expire_days_max, (n) => `${n} days`);
  if (e) out.push(`Duration ${e}`);
  if (l.device_limit_max != null) out.push(`Up to ${l.device_limit_max} devices`);
  if (l.require_template) out.push("Templates only");
  if (l.allowed_template_ids) out.push(`Templates: ${l.allowed_template_ids.map(tplName).join(", ") || "none"}`);
  if (l.allowed_profile_ids) out.push(`Profiles: ${l.allowed_profile_ids.map(profName).join(", ") || "none"}`);
  if (l.allowed_node_ids) out.push(`Servers: ${l.allowed_node_ids.map(srvName).join(", ") || "none"}`);
  if (l.allow_reset_strategy === false) out.push("No periodic reset");
  if (l.allow_next_plan === false) out.push("No next plan");
  if (l.allow_on_hold === false) out.push("No start-on-first-use");
  return out;
}

export function Roles() {
  const qc = useQueryClient();
  const toast = useToast();
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => api.get<Role[]>("/api/roles") });
  const catalog = useCatalog();
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates") });
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles") });
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [copyOf, setCopyOf] = useState<Role | null>(null);
  const [removing, setRemoving] = useState<Role | null>(null);
  const remove = useMutation({
    mutationFn: (r: Role) => api.del(`/api/roles/${r.id}`),
    onSuccess: (_, r) => {
      qc.invalidateQueries({ queryKey: ["roles"] });
      qc.invalidateQueries({ queryKey: ["admins"] });
      setRemoving(null);
      toast(`${r.name} deleted`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const tplName = (id: number) => templates.data?.find((t) => t.id === id)?.name ?? `#${id}`;
  const profName = (id: number) => profiles.data?.find((p) => p.id === id)?.name ?? `#${id}`;
  const servers = useServers();
  const srvName = (id: number) => {
    const s = servers.data?.find((x) => x.id === id);
    return s ? `${flag(s.country)} ${s.name}`.trim() : `#${id}`;
  };
  const list = roles.data ?? [];

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[14px] text-fog">A role sets what a reseller may do and the plans they may sell. Resellers without a role can do everything except move users.</p>
        <Button icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
          New role
        </Button>
      </div>
      {roles.isLoading && <Skeleton className="h-56 rounded-[20px]" />}
      {roles.data && list.length === 0 && (
        <Card>
          <Empty
            icon={<ShieldHalf />}
            title="No roles yet"
            body="Make one per kind of reseller, such as a small shop that sells monthly plans up to 100 GB."
            action={
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
                New role
              </Button>
            }
          />
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2 md:gap-4 2xl:grid-cols-3">
        {list.map((r, i) => {
          const denied = (catalog.data ?? []).filter((p) => !(r.permissions[p.key] ?? p.default));
          const lines = limitLines(r.limits, tplName, profName, srvName);
          return (
            <Card key={r.id} className="flex flex-col p-5" delay={i * 40}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{r.name}</div>
                  <div className="mt-0.5 text-[13px] text-fog">
                    {r.admins} {r.admins === 1 ? "admin" : "admins"}
                    {r.description && <> · {r.description}</>}
                  </div>
                </div>
                <Menu
                  trigger={
                    <button aria-label={`Actions for ${r.name}`} className="grid size-9 place-items-center rounded-full text-fog transition hover:bg-panel-3 hover:text-paper">
                      <MoreHorizontal className="size-5" />
                    </button>
                  }
                >
                  <MenuItem icon={<Pencil />} onSelect={() => setEditing(r)}>
                    Edit
                  </MenuItem>
                  <MenuItem
                    icon={<Copy />}
                    onSelect={() => {
                      setCopyOf(r);
                      setEditing("new");
                    }}
                  >
                    Duplicate
                  </MenuItem>
                  <MenuItem icon={<Trash2 />} danger onSelect={() => setRemoving(r)}>
                    Delete
                  </MenuItem>
                </Menu>
              </div>
              <div className="mt-5">
                <div className="label mb-2">Can't</div>
                {denied.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {denied.map((p) => (
                      <span key={p.key} className="inline-flex items-center gap-1 rounded-full border border-block/25 bg-block/10 px-2.5 py-1 text-[12px] text-block">
                        <X className="size-3" />
                        {p.label}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-fog">No restrictions.</p>
                )}
              </div>
              <div className="mt-5">
                <div className="label mb-2">Plan limits</div>
                {lines.length ? (
                  <ul className="space-y-1.5 text-[13px]">
                    {lines.map((l) => (
                      <li key={l} className="flex gap-2">
                        <span className="mt-[7px] size-1 shrink-0 rounded-full bg-proxy" />
                        {l}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-fog">Any plan.</p>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <RoleForm
        role={editing}
        copyOf={copyOf}
        catalog={catalog.data ?? []}
        templates={templates.data ?? []}
        profiles={profiles.data ?? []}
        onClose={() => {
          setEditing(null);
          setCopyOf(null);
        }}
      />
      <Modal
        open={removing != null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete ${removing?.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>
              Delete role
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-fog">
          {removing?.admins ? `${removing.admins} ${removing.admins === 1 ? "admin loses" : "admins lose"} this role and can do everything except move users.` : "No admin has this role."}
        </p>
      </Modal>
    </div>
  );
}

function numOrNull(v: string, scale = 1): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * scale) : NaN;
}

function RoleForm({
  role,
  copyOf,
  catalog,
  templates,
  profiles,
  onClose,
}: {
  role: Role | "new" | null;
  copyOf: Role | null;
  catalog: PermissionInfo[];
  templates: Template[];
  profiles: Profile[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const servers = useServers(role != null).data ?? [];
  const open = role != null;
  const r = role === "new" ? null : role;
  const src = r ?? copyOf;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [perms, setPerms] = useState<Record<string, boolean>>({});
  const [l, setL] = useState<RoleLimits>(NO_LIMITS);
  const [txt, setTxt] = useState({ dmin: "", dmax: "", emin: "", emax: "", dev: "" });
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(r ? r.name : copyOf ? `${copyOf.name} copy` : "");
    setDescription(src?.description ?? "");
    setPerms(src?.permissions ?? {});
    const lim = { ...NO_LIMITS, ...(src?.limits ?? {}) };
    setL(lim);
    const g = (n: number | null) => (n == null ? "" : String(+(n / GB).toFixed(2)));
    const s = (n: number | null) => (n == null ? "" : String(n));
    setTxt({ dmin: g(lim.data_limit_min), dmax: g(lim.data_limit_max), emin: s(lim.expire_days_min), emax: s(lim.expire_days_max), dev: s(lim.device_limit_max) });
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, r, copyOf]);

  const allowed = (p: PermissionInfo) => perms[p.key] ?? p.default;

  const save = useMutation({
    mutationFn: () => {
      const limits: RoleLimits = {
        ...l,
        data_limit_min: numOrNull(txt.dmin, GB),
        data_limit_max: numOrNull(txt.dmax, GB),
        expire_days_min: numOrNull(txt.emin),
        expire_days_max: numOrNull(txt.emax),
        device_limit_max: numOrNull(txt.dev),
      };
      if ([limits.data_limit_min, limits.data_limit_max, limits.expire_days_min, limits.expire_days_max, limits.device_limit_max].some((v) => Number.isNaN(v))) {
        throw new Error("Limits must be numbers.");
      }
      // Store only the switches that differ from the default, so new permissions keep their default.
      const permissions = Object.fromEntries(catalog.filter((p) => allowed(p) !== p.default).map((p) => [p.key, allowed(p)]));
      const body = { name, description, permissions, limits };
      return r ? api.put(`/api/roles/${r.id}`, body) : api.post("/api/roles", body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roles"] });
      qc.invalidateQueries({ queryKey: ["admins"] });
      toast(r ? "Role saved" : "Role created");
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  const pickList = (ids: number[] | null, id: number) => {
    const cur = ids ?? [];
    return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={r ? `Edit ${r.name}` : "New role"}
      description="Changes apply to every admin with this role on their next request."
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {r ? "Save role" : "Create role"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-7">
        <div className="grid gap-5">
          <Field label="Name">{(id) => <input id={id} className="field" maxLength={48} value={name} onChange={(e) => setName(e.target.value)} placeholder="Small shop" />}</Field>
          <Field label="Description" hint="Optional, for you.">
            {(id) => <input id={id} className="field" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
        </div>

        <fieldset>
          <legend className="label mb-3">What they can do</legend>
          <div className="divide-y divide-line rounded-2xl border border-line">
            {catalog.map((p) => (
              <label key={p.key} className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3">
                <span className="text-[14px]">{p.label}</span>
                <Switch checked={allowed(p)} onChange={(v) => setPerms({ ...perms, [p.key]: v })} label={p.label} />
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-5">
          <legend className="label mb-3">Plans they can sell</legend>
          <p className="-mt-2 text-[13px] text-fog">Leave a box empty for no limit.</p>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Data, at least (GB)">{(id) => <input id={id} className="field" inputMode="decimal" placeholder="Any" value={txt.dmin} onChange={(e) => setTxt({ ...txt, dmin: e.target.value })} />}</Field>
            <Field label="Data, at most (GB)">{(id) => <input id={id} className="field" inputMode="decimal" placeholder="Any" value={txt.dmax} onChange={(e) => setTxt({ ...txt, dmax: e.target.value })} />}</Field>
            <Field label="Days, at least">{(id) => <input id={id} className="field" inputMode="numeric" placeholder="Any" value={txt.emin} onChange={(e) => setTxt({ ...txt, emin: e.target.value })} />}</Field>
            <Field label="Days, at most">{(id) => <input id={id} className="field" inputMode="numeric" placeholder="Any" value={txt.emax} onChange={(e) => setTxt({ ...txt, emax: e.target.value })} />}</Field>
            <Field label="Devices, at most">{(id) => <input id={id} className="field" inputMode="numeric" placeholder="Any" value={txt.dev} onChange={(e) => setTxt({ ...txt, dev: e.target.value })} />}</Field>
          </div>
          <p className="text-[12px] text-haze">With a data or day maximum set, they can't sell unlimited data or accounts that never expire.</p>

          <div className="divide-y divide-line rounded-2xl border border-line">
            <ToggleRow label="Only from a template" hint="Every new user starts from one of the allowed templates." checked={l.require_template} onChange={(v) => setL({ ...l, require_template: v })} />
            <ToggleRow label="Periodic reset" hint="Daily, weekly or monthly data resets." checked={l.allow_reset_strategy !== false} onChange={(v) => setL({ ...l, allow_reset_strategy: v ? null : false })} />
            <ToggleRow label="Next plan" hint="A plan that starts when the current one ends." checked={l.allow_next_plan !== false} onChange={(v) => setL({ ...l, allow_next_plan: v ? null : false })} />
            <ToggleRow label="Start on first use" hint="The clock starts when the user first connects." checked={l.allow_on_hold !== false} onChange={(v) => setL({ ...l, allow_on_hold: v ? null : false })} />
          </div>
        </fieldset>

        <Pick
          title="Templates they can use"
          all={l.allowed_template_ids == null}
          onAll={(v) => setL({ ...l, allowed_template_ids: v ? null : [] })}
          items={templates.map((t) => ({ id: t.id, label: t.name }))}
          selected={l.allowed_template_ids ?? []}
          onToggle={(id) => setL({ ...l, allowed_template_ids: pickList(l.allowed_template_ids, id) })}
        />
        <Pick
          title="Routing profiles they can assign"
          all={l.allowed_profile_ids == null}
          onAll={(v) => setL({ ...l, allowed_profile_ids: v ? null : [] })}
          items={profiles.map((p) => ({ id: p.id, label: p.name }))}
          selected={l.allowed_profile_ids ?? []}
          onToggle={(id) => setL({ ...l, allowed_profile_ids: pickList(l.allowed_profile_ids, id) })}
        />
        <Pick
          title="Servers they can give"
          all={l.allowed_node_ids == null}
          onAll={(v) => setL({ ...l, allowed_node_ids: v ? null : [] })}
          items={servers.map((n) => ({ id: n.id, label: `${flag(n.country)} ${n.name}`.trim() }))}
          selected={l.allowed_node_ids ?? []}
          onToggle={(id) => setL({ ...l, allowed_node_ids: pickList(l.allowed_node_ids, id) })}
        />
      </div>
    </Drawer>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3">
      <span>
        <span className="block text-[14px]">{label}</span>
        <span className="block text-[12px] text-fog">{hint}</span>
      </span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </label>
  );
}

function Pick({
  title,
  all,
  onAll,
  items,
  selected,
  onToggle,
}: {
  title: string;
  all: boolean;
  onAll: (v: boolean) => void;
  items: { id: number; label: string }[];
  selected: number[];
  onToggle: (id: number) => void;
}) {
  return (
    <fieldset>
      <div className="mb-3 flex items-center justify-between gap-4">
        <legend className="label">{title}</legend>
        <label className="flex items-center gap-2 text-[13px] text-fog">
          All
          <Switch checked={all} onChange={onAll} label={`${title}: all`} />
        </label>
      </div>
      {!all &&
        (items.length ? (
          <div className="flex flex-wrap gap-2">
            {items.map((it) => {
              const on = selected.includes(it.id);
              return (
                <button
                  key={it.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onToggle(it.id)}
                  className={cn(
                    "flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] transition",
                    on ? "border-proxy/50 bg-proxy/15 text-paper" : "border-line text-fog hover:text-paper",
                  )}
                >
                  {on && <Check className="size-3.5 text-proxy" />}
                  {it.label}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[13px] text-haze">Nothing to pick yet.</p>
        ))}
      {!all && selected.length === 0 && items.length > 0 && <p className="mt-2 text-[12px] text-amber">None picked: admins with this role can't use any.</p>}
    </fieldset>
  );
}
