import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, MoreHorizontal, Pencil, Plus, Stamp, Trash2, Users as UsersIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, Card, Drawer, Empty, Field, Menu, MenuItem, Modal, PageHeader, Segmented, Skeleton, Switch, cn, useToast } from "../components/ui";
import { api, type Profile, type ResetStrategy, type Template } from "../lib/api";
import { bytesParts, GB } from "../lib/format";
import { ServerPicker, serverSummary, useServers } from "../components/ServerPicker";
import { Chip } from "./UserDrawers";

const RESET: Record<ResetStrategy, string> = { no_reset: "Never", day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" };

export function Templates() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates") });
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles") });
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("new") === "1") {
      setEditing("new");
      setParams({}, { replace: true });
    }
  }, [params, setParams]);
  const [copyOf, setCopyOf] = useState<Template | null>(null);
  const [removing, setRemoving] = useState<Template | null>(null);
  const remove = useMutation({
    mutationFn: (t: Template) => api.del(`/api/templates/${t.id}`),
    onSuccess: (_, t) => {
      qc.invalidateQueries({ queryKey: ["templates"] });
      setRemoving(null);
      toast(`${t.name} deleted`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const list = q.data ?? [];
  const servers = useServers();
  const profileName = (id: number | null) => (id ? (profiles.data?.find((p) => p.id === id)?.name ?? "Removed profile") : "Panel default");

  return (
    <div>
      <PageHeader
        title="Templates"
        sub="Plans you sell again and again. Pick one when creating users, in bulk, or as a next plan."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
            New template
          </Button>
        }
      />
      {q.isLoading && <Skeleton className="h-64 rounded-[20px]" />}
      {q.data && list.length === 0 && (
        <Card>
          <Empty
            icon={<Stamp />}
            title="No templates yet"
            body="A template holds a data limit, duration, device limit and routing profile, so a new account takes one click."
            action={
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
                New template
              </Button>
            }
          />
        </Card>
      )}
      <div className="grid gap-4 sm:grid-cols-2 md:gap-4 2xl:grid-cols-3">
        {list.map((t, i) => {
          const [v, u] = t.data_limit ? bytesParts(t.data_limit) : ["∞", ""];
          return (
            <Card key={t.id} className={cn("flex flex-col p-5", t.disabled && "opacity-60")} delay={i * 40}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-[15px] font-semibold">{t.name}</h3>
                  {t.disabled && <span className="mt-1 inline-block rounded-full border border-line-2 bg-panel-3 px-2.5 py-0.5 font-mono text-[10px] tracking-wider text-fog uppercase">Off</span>}
                </div>
                <Menu
                  trigger={
                    <button aria-label={`Actions for ${t.name}`} className="grid size-9 shrink-0 place-items-center rounded-full text-fog transition hover:bg-panel-3 hover:text-paper">
                      <MoreHorizontal className="size-5" />
                    </button>
                  }
                >
                  <MenuItem icon={<Pencil />} onSelect={() => setEditing(t)}>
                    Edit
                  </MenuItem>
                  <MenuItem
                    icon={<Copy />}
                    onSelect={() => {
                      setCopyOf(t);
                      setEditing("new");
                    }}
                  >
                    Duplicate
                  </MenuItem>
                  <MenuItem icon={<Trash2 />} danger onSelect={() => setRemoving(t)}>
                    Delete
                  </MenuItem>
                </Menu>
              </div>
              {/* the plan, as a price tag without a price */}
              <div className="mt-5 flex items-end gap-5">
                <div>
                  <div className="num text-[32px] leading-none">{v}</div>
                  <div className="mt-1.5 text-[13px] text-fog">{u ? `${u} of data` : "Unlimited data"}</div>
                </div>
                <div className="h-12 w-px bg-line" />
                <div>
                  <div className="num text-[32px] leading-none">{t.duration_days ?? "∞"}</div>
                  <div className="mt-1.5 text-[13px] text-fog">{t.duration_days ? (t.start_on_first_use ? "days from first use" : "days") : "No expiry"}</div>
                </div>
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line pt-4 text-[13px]">
                <div>
                  <dt className="label">Devices</dt>
                  <dd className="mt-1">{t.device_limit ?? "No limit"}</dd>
                </div>
                <div>
                  <dt className="label">Data reset</dt>
                  <dd className="mt-1">{RESET[t.reset_strategy]}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="label">Profile</dt>
                  <dd className="mt-1 truncate">{profileName(t.profile_id)}</dd>
                </div>
                <div className="col-span-2 min-w-0">
                  <dt className="label">Servers</dt>
                  <dd className="mt-1 truncate">{serverSummary(t.node_ids, servers.data)}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="label">Usernames</dt>
                  <dd className="mt-1 truncate font-mono text-[12px]">{t.username_prefix || t.username_suffix ? `${t.username_prefix}name${t.username_suffix}` : "As typed"}</dd>
                </div>
              </dl>
              <Link to={`/users?template_id=${t.id}`} className="mt-5 flex items-center gap-2 text-[13px] text-fog transition hover:text-paper">
                <UsersIcon className="size-4" />
                {t.users_created ?? 0} {(t.users_created ?? 0) === 1 ? "user" : "users"} on this plan
              </Link>
            </Card>
          );
        })}
      </div>

      <TemplateForm
        template={editing === "new" ? null : editing}
        base={copyOf}
        open={editing != null}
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
              Delete template
            </Button>
          </>
        }
      >
        Users created from it keep their plan. Next plans that name it keep the numbers they copied when they were set.
      </Modal>
    </div>
  );
}

interface TF {
  name: string;
  gb: string;
  days: string;
  firstUse: boolean;
  reset: ResetStrategy;
  devices: string;
  profile: string;
  nodes: number[] | null;
  prefix: string;
  suffix: string;
  disabled: boolean;
}

function toForm(t: Template | null, copy = false): TF {
  if (!t) return { name: "", gb: "50", days: "30", firstUse: false, reset: "no_reset", devices: "2", profile: "", nodes: null, prefix: "", suffix: "", disabled: false };
  return {
    name: copy ? `${t.name} copy` : t.name,
    gb: t.data_limit ? String(+(t.data_limit / GB).toFixed(2)) : "",
    days: t.duration_days ? String(t.duration_days) : "",
    firstUse: t.start_on_first_use,
    reset: t.reset_strategy,
    devices: t.device_limit == null ? "" : String(t.device_limit),
    profile: t.profile_id ? String(t.profile_id) : "",
    nodes: t.node_ids,
    prefix: t.username_prefix,
    suffix: t.username_suffix,
    disabled: t.disabled,
  };
}

function TemplateForm({ template, base, open, profiles, onClose }: { template: Template | null; base: Template | null; open: boolean; profiles: Profile[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState<TF>(() => toForm(template));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF(template ? toForm(template) : toForm(base, true));
      setErr(null);
    }
  }, [open, template, base]);
  const up = <K extends keyof TF>(k: K, v: TF[K]) => setF((x) => ({ ...x, [k]: v }));

  const save = useMutation({
    mutationFn: () => {
      const gb = f.gb.trim() === "" ? null : Number(f.gb);
      const days = f.days.trim() === "" ? null : Number(f.days);
      const devices = f.devices.trim() === "" ? null : Number(f.devices);
      if (!f.name.trim()) throw new Error("Give the template a name.");
      if (gb != null && !(gb > 0)) throw new Error("Data must be above zero, or empty for unlimited.");
      if (days != null && !(Number.isInteger(days) && days > 0)) throw new Error("Days must be a whole number, or empty for no expiry.");
      if (devices != null && !(Number.isInteger(devices) && devices >= 1)) throw new Error("Devices must be at least 1, or empty for no limit.");
      const body = {
        name: f.name.trim(),
        data_limit: gb == null ? null : Math.round(gb * GB),
        duration_days: days,
        start_on_first_use: days != null && f.firstUse,
        reset_strategy: f.reset,
        device_limit: devices,
        profile_id: f.profile ? Number(f.profile) : null,
        node_ids: f.nodes,
        username_prefix: f.prefix.trim(),
        username_suffix: f.suffix.trim(),
        disabled: f.disabled,
      };
      return template ? api.put<Template>(`/api/templates/${template.id}`, body) : api.post<Template>("/api/templates", body);
    },
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ["templates"] });
      toast(template ? "Template saved" : `${t.name} created`);
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={template ? `Edit ${template.name}` : "New template"}
      description={template ? "Changes apply to users created from now on." : undefined}
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {template ? "Save template" : "Create template"}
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
        <Field label="Name" hint="Shown to admins when they pick a plan.">
          {(id) => <input id={id} className="field" value={f.name} onChange={(e) => up("name", e.target.value)} placeholder="Gamer · 1 month" autoFocus />}
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Data (GB)" hint="Empty: unlimited">
            {(id) => <input id={id} className="field" inputMode="decimal" value={f.gb} onChange={(e) => up("gb", e.target.value)} placeholder="Unlimited" />}
          </Field>
          <Field label="Duration (days)" hint="Empty: no expiry">
            {(id) => <input id={id} className="field" inputMode="numeric" value={f.days} onChange={(e) => up("days", e.target.value)} placeholder="Never" />}
          </Field>
        </div>
        <div className="-mt-3 flex flex-wrap gap-2">
          {[
            [30, 30],
            [100, 30],
            [250, 90],
          ].map(([g, d]) => (
            <Chip key={`${g}-${d}`} on={f.gb === String(g) && f.days === String(d)} onClick={() => setF((x) => ({ ...x, gb: String(g), days: String(d) }))}>
              {g} GB · {d} days
            </Chip>
          ))}
        </div>
        {f.days.trim() !== "" && (
          <label className="flex items-center justify-between gap-4 rounded-2xl border border-line bg-panel-2 px-4 py-3">
            <span>
              <span className="block text-[14px]">Start counting on first use</span>
              <span className="block text-[13px] text-haze">The days begin when the user sends their first query.</span>
            </span>
            <Switch checked={f.firstUse} onChange={(v) => up("firstUse", v)} label="Start counting on first use" />
          </label>
        )}
        <Field label="Data reset">
          {() => (
            <Segmented label="Data reset" value={f.reset} onChange={(v) => up("reset", v)} size="sm" className="flex-wrap" options={(Object.keys(RESET) as ResetStrategy[]).map((k) => ({ value: k, label: RESET[k] }))} />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Device limit" hint="Empty: no limit">
            {(id) => <input id={id} className="field" inputMode="numeric" value={f.devices} onChange={(e) => up("devices", e.target.value)} placeholder="No limit" />}
          </Field>
          <Field label="Routing profile">
            {(id) => (
              <select id={id} className="field" value={f.profile} onChange={(e) => up("profile", e.target.value)}>
                <option value="">Panel default</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <div className="flex flex-col gap-2">
          <div>
            <div className="text-[13px] font-semibold text-paper/90">Servers</div>
            <p className="mt-0.5 text-[12px] text-haze">Users on this plan can use these locations.</p>
          </div>
          <ServerPicker value={f.nodes} onChange={(v) => up("nodes", v)} allLabel="Leave servers as they are" allHint="New users get every server; existing users keep theirs." />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Username prefix">
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.prefix} onChange={(e) => up("prefix", e.target.value)} placeholder="gm-" />}
          </Field>
          <Field label="Username suffix">
            {(id) => <input id={id} className="field font-mono text-[13px]" value={f.suffix} onChange={(e) => up("suffix", e.target.value)} placeholder="" />}
          </Field>
        </div>
        {template && (
          <label className="flex items-center justify-between gap-4 rounded-2xl border border-line bg-panel-2 px-4 py-3">
            <span>
              <span className="block text-[14px]">Turned off</span>
              <span className="block text-[13px] text-haze">Hidden from pickers. Existing users are not affected.</span>
            </span>
            <Switch checked={f.disabled} onChange={(v) => up("disabled", v)} label="Turned off" />
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}
