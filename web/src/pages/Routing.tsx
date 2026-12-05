import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { ACTION_META, Button, Card, Drawer, Empty, Field, IconButton, Modal, PageHeader, Segmented, Skeleton, cn, useToast } from "../components/ui";
import { api, type Action, type NodeSettings, type Profile, type Rule, type Service } from "../lib/api";

const CATEGORY: Record<string, string> = {
  gaming: "Gaming",
  media: "Media",
  ai: "AI",
  developer: "Developer",
  block: "Blocklists",
  general: "General",
};
const catLabel = (c: string) => CATEGORY[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

type Choice = Action | "off";
const CHOICES: { value: Choice; label: string; activeClass?: string }[] = [
  { value: "off", label: "Off" },
  { value: "proxy", label: "Proxy", activeClass: "text-proxy" },
  { value: "direct", label: "Direct", activeClass: "text-direct" },
  { value: "block", label: "Block", activeClass: "text-block" },
];

export function Routing() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") ?? "profiles") as "profiles" | "services";
  return (
    <div>
      <PageHeader
        title="Routing"
        sub={tab === "profiles" ? "Profiles decide, per domain, whether a query is proxied, answered directly or blocked." : "Services group the domains of one app or game."}
        actions={
          <Segmented
            label="Section"
            value={tab}
            onChange={(v) => setParams(v === "profiles" ? {} : { tab: v })}
            options={[
              { value: "profiles", label: "Profiles" },
              { value: "services", label: "Services" },
            ]}
          />
        }
      />
      {tab === "profiles" ? <Profiles /> : <Services />}
    </div>
  );
}

// ---------------------------------------------------------------- profiles

interface Draft {
  name: string;
  description: string;
  services: Record<number, Action>;
  rules: { pattern: string; kind: Action | "rewrite"; ip: string }[];
}

const toDraft = (p: Profile): Draft => ({
  name: p.name,
  description: p.description,
  services: Object.fromEntries(p.services.map((s) => [s.service_id, s.action])),
  rules: p.rules.map((r) =>
    typeof r.action === "string" ? { pattern: r.pattern, kind: r.action, ip: "" } : { pattern: r.pattern, kind: "rewrite" as const, ip: r.action.rewrite },
  ),
});

const fromDraft = (d: Draft) => ({
  name: d.name.trim(),
  description: d.description.trim(),
  services: Object.entries(d.services).map(([id, action]) => ({ service_id: Number(id), action })),
  rules: d.rules
    .filter((r) => r.pattern.trim())
    .map((r): Rule => ({ pattern: r.pattern.trim(), action: r.kind === "rewrite" ? { rewrite: r.ip.trim() } : r.kind })),
});

function Profiles() {
  const qc = useQueryClient();
  const toast = useToast();
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles") });
  const services = useQuery({ queryKey: ["services"], queryFn: () => api.get<Service[]>("/api/services") });
  const settings = useQuery({ queryKey: ["node-settings"], queryFn: () => api.get<NodeSettings>("/api/settings/node") });
  const [selected, setSelected] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState(false);

  const list = profiles.data ?? [];
  const current = selected === "new" ? null : (list.find((p) => p.id === selected) ?? null);

  useEffect(() => {
    if (selected == null && list.length) setSelected(list[0].id);
  }, [list, selected]);
  useEffect(() => {
    if (selected === "new") setDraft({ name: "", description: "", services: {}, rules: [] });
    else if (current) setDraft(toDraft(current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, current?.id, profiles.dataUpdatedAt]);

  const dirty = useMemo(() => {
    if (!draft) return false;
    if (selected === "new") return true;
    return current ? JSON.stringify(fromDraft(draft)) !== JSON.stringify(fromDraft(toDraft(current))) : false;
  }, [draft, current, selected]);

  const save = useMutation({
    mutationFn: () => {
      const body = fromDraft(draft!);
      for (const r of body.rules) {
        if (typeof r.action === "object" && !r.action.rewrite) throw new Error(`Enter the address that ${r.pattern} should resolve to.`);
      }
      return selected === "new" ? api.post<Profile>("/api/profiles", body) : api.put<Profile>(`/api/profiles/${selected}`, body);
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      toast(selected === "new" ? `${p.name} created` : "Profile saved. Nodes update on the next sync.");
      setSelected(p.id);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/profiles/${selected}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      setRemoving(false);
      setSelected(null);
      toast("Profile deleted");
    },
    onError: (e: Error) => {
      setRemoving(false);
      toast(e.message, "error");
    },
  });

  const grouped = useMemo(() => {
    const m = new Map<string, Service[]>();
    for (const s of services.data ?? []) m.set(s.category, [...(m.get(s.category) ?? []), s]);
    return [...m.entries()].sort(([a], [b]) => (a === "block" ? 1 : b === "block" ? -1 : a.localeCompare(b)));
  }, [services.data]);

  if (profiles.isLoading || services.isLoading) return <Skeleton className="h-[600px] rounded-[20px]" />;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
      {/* list */}
      <div className="flex flex-col gap-3">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
          {list.map((p) => (
            <ProfileTab key={p.id} p={p} active={selected === p.id} isDefault={settings.data?.default_profile === p.id} onClick={() => setSelected(p.id)} />
          ))}
          {selected === "new" && (
            <div className="shrink-0 rounded-2xl border border-proxy/40 bg-panel-2 px-5 py-4 lg:w-full">
              <div className="text-[14px] font-semibold">{draft?.name || "New profile"}</div>
              <div className="mt-1 text-[12px] text-fog">Not saved yet</div>
            </div>
          )}
        </div>
        <Button icon={<Plus className="size-4" />} onClick={() => setSelected("new")} disabled={selected === "new"} className="self-start lg:w-full">
          New profile
        </Button>
      </div>

      {/* editor */}
      {draft && (
        <Card className="relative flex flex-col p-0" key={String(selected)}>
          <div className="grid gap-4 border-b border-line p-5 md:grid-cols-[1fr_1.4fr]">
            <Field label="Profile name">{(id) => <input id={id} className="field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Gamers" />}</Field>
            <Field label="Description">
              {(id) => <input id={id} className="field" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Who this profile is for" />}
            </Field>
          </div>

          <div className="flex flex-col gap-8 p-5">
            {grouped.length === 0 && <Empty icon={<Layers />} title="No services in the catalog" body="Add services in the Services tab, then turn them on here." />}
            {grouped.map(([cat, items]) => (
              <section key={cat}>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="label">{catLabel(cat)}</h3>
                  <span className="font-mono text-[11px] text-haze">{items.filter((s) => draft.services[s.id]).length} on</span>
                </div>
                <ul className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-panel-2">
                  {items.map((s) => {
                    const v: Choice = (draft.services[s.id] as Action | undefined) ?? "off";
                    return (
                      <li key={s.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className={cn("size-2 shrink-0 rounded-full transition-colors", ACTION_META[v].bg, v === "off" && "opacity-40")} />
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-semibold">{s.name}</div>
                            <div className="truncate font-mono text-[11px] text-haze">
                              {s.domains.slice(0, 3).join(" · ")}
                              {s.domains.length > 3 ? ` +${s.domains.length - 3}` : ""}
                            </div>
                          </div>
                        </div>
                        <Segmented
                          size="sm"
                          label={`${s.name} route`}
                          value={v}
                          onChange={(nv) => {
                            const next = { ...draft.services };
                            if (nv === "off") delete next[s.id];
                            else next[s.id] = nv;
                            setDraft({ ...draft, services: next });
                          }}
                          options={CHOICES}
                          className="self-start sm:self-auto"
                        />
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}

            {/* custom rules */}
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="label">Custom rules</h3>
                <span className="text-[12px] text-haze">Checked after services. The most specific domain wins.</span>
              </div>
              <div className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {draft.rules.map((r, i) => (
                    <motion.div
                      key={i}
                      layout
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex flex-col gap-2 rounded-[18px] border border-line bg-panel-2 p-2 sm:flex-row sm:items-center"
                    >
                      <input
                        className="field flex-1 border-transparent bg-transparent font-mono text-[13px]"
                        placeholder="example.com"
                        value={r.pattern}
                        aria-label="Domain"
                        onChange={(e) => {
                          const rules = [...draft.rules];
                          rules[i] = { ...r, pattern: e.target.value };
                          setDraft({ ...draft, rules });
                        }}
                      />
                      <div className="flex items-center gap-2">
                        <Segmented
                          size="sm"
                          label="Rule action"
                          value={r.kind}
                          onChange={(kind) => {
                            const rules = [...draft.rules];
                            rules[i] = { ...r, kind };
                            setDraft({ ...draft, rules });
                          }}
                          options={[
                            { value: "proxy", label: "Proxy", activeClass: "text-proxy" },
                            { value: "direct", label: "Direct", activeClass: "text-direct" },
                            { value: "block", label: "Block", activeClass: "text-block" },
                            { value: "rewrite", label: "Rewrite", activeClass: "text-violet" },
                          ]}
                        />
                        <IconButton
                          label="Remove rule"
                          onClick={() => setDraft({ ...draft, rules: draft.rules.filter((_, j) => j !== i) })}
                        >
                          <X className="size-4" />
                        </IconButton>
                      </div>
                      {r.kind === "rewrite" && (
                        <input
                          className="field font-mono text-[13px] sm:w-44"
                          placeholder="10.0.0.5"
                          value={r.ip}
                          aria-label="Rewrite address"
                          onChange={(e) => {
                            const rules = [...draft.rules];
                            rules[i] = { ...r, ip: e.target.value };
                            setDraft({ ...draft, rules });
                          }}
                        />
                      )}
                    </motion.div>
                  ))}
                </AnimatePresence>
                {draft.rules.length === 0 && <p className="rounded-[18px] border border-dashed border-line-2 px-4 py-3.5 text-[13px] text-fog">No custom rules. Add one for a domain that is not in a service.</p>}
              </div>
              <Button
                size="sm"
                icon={<Plus className="size-4" />}
                className="mt-3"
                onClick={() => setDraft({ ...draft, rules: [...draft.rules, { pattern: "", kind: "proxy", ip: "" }] })}
              >
                Add rule
              </Button>
            </section>
          </div>

          {/* action bar */}
          <div className="sticky bottom-24 z-10 mt-auto flex items-center justify-between gap-3 rounded-b-[20px] border-t border-line bg-panel/95 px-5 py-3.5 backdrop-blur lg:bottom-0">
            {selected !== "new" ? (
              <Button
                variant="ghost"
                icon={<Trash2 className="size-4" />}
                onClick={() => setRemoving(true)}
                disabled={settings.data?.default_profile === selected}
                title={settings.data?.default_profile === selected ? "The default profile cannot be deleted" : undefined}
              >
                Delete
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => setSelected(list[0]?.id ?? null)}>
                Discard
              </Button>
            )}
            <div className="flex items-center gap-3">
              <AnimatePresence>
                {dirty && selected !== "new" && (
                  <motion.span initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="hidden text-[13px] text-amber sm:inline">
                    Unsaved changes
                  </motion.span>
                )}
              </AnimatePresence>
              <Button variant="primary" icon={<Save className="size-4" />} loading={save.isPending} disabled={!dirty || !draft.name.trim()} onClick={() => save.mutate()}>
                {selected === "new" ? "Create profile" : "Save profile"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Modal
        open={removing}
        onOpenChange={setRemoving}
        title={`Delete ${current?.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              Delete profile
            </Button>
          </>
        }
      >
        Users on this profile move to the panel default profile.
      </Modal>
    </div>
  );
}

function ProfileTab({ p, active, isDefault, onClick }: { p: Profile; active: boolean; isDefault: boolean; onClick: () => void }) {
  const counts: Record<Action, number> = { proxy: 0, direct: 0, block: 0 };
  for (const s of p.services) counts[s.action]++;
  for (const r of p.rules) if (typeof r.action === "string") counts[r.action]++;
  const total = counts.proxy + counts.direct + counts.block;
  return (
    <button
      onClick={onClick}
      className={cn(
        "relative w-56 shrink-0 rounded-2xl border px-5 py-4 text-left transition lg:w-full",
        active ? "border-line-2 bg-panel-3" : "border-line bg-panel hover:bg-panel-2",
      )}
    >
      {active && <motion.span layoutId="profile-active" className="absolute top-4 bottom-4 left-0 w-[3px] rounded-full bg-proxy" />}
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[14px] font-semibold">{p.name}</span>
        {isDefault && <span className="rounded-full border border-line-2 px-2 py-0.5 font-mono text-[10px] tracking-wider text-fog uppercase">Default</span>}
      </div>
      <div className="mt-1 truncate text-[12px] text-fog">{p.description || `${p.services.length} services · ${p.rules.length} rules`}</div>
      <div className="mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-panel-3">
        {(["proxy", "direct", "block"] as Action[]).map((a) =>
          counts[a] ? <span key={a} className={cn("h-full rounded-full", ACTION_META[a].bg)} style={{ flex: counts[a] }} /> : null,
        )}
        {total === 0 && <span />}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------- services

function Services() {
  const qc = useQueryClient();
  const toast = useToast();
  const services = useQuery({ queryKey: ["services"], queryFn: () => api.get<Service[]>("/api/services") });
  const [editing, setEditing] = useState<Service | "new" | null>(null);
  const [removing, setRemoving] = useState<Service | null>(null);
  const [cat, setCat] = useState<string>("all");

  const cats = useMemo(() => [...new Set((services.data ?? []).map((s) => s.category))].sort(), [services.data]);
  const shown = (services.data ?? []).filter((s) => cat === "all" || s.category === cat);

  const remove = useMutation({
    mutationFn: (s: Service) => api.del(`/api/services/${s.id}`),
    onSuccess: (_, s) => {
      qc.invalidateQueries({ queryKey: ["services"] });
      qc.invalidateQueries({ queryKey: ["profiles"] });
      setRemoving(null);
      toast(`${s.name} deleted`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
          {["all", ...cats].map((c) => (
            <button
              key={c}
              onClick={() => setCat(c)}
              className={cn(
                "h-10 shrink-0 rounded-full border px-4 text-[13px] font-medium transition",
                cat === c ? "border-paper bg-paper text-ink" : "border-line bg-panel text-fog hover:text-paper",
              )}
            >
              {c === "all" ? "All" : catLabel(c)}
            </button>
          ))}
        </div>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
          New service
        </Button>
      </div>

      {services.isLoading && <Skeleton className="h-96 rounded-[20px]" />}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {shown.map((s, i) => (
          <Card key={s.id} className="group flex flex-col p-5" delay={Math.min(i, 12) * 30}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="label">{catLabel(s.category)}</div>
                <h3 className="mt-1.5 truncate text-[16px] font-semibold">{s.name}</h3>
              </div>
              <div className="flex opacity-100 transition md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                <IconButton label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                  <Pencil className="size-4" />
                </IconButton>
                <IconButton label={`Delete ${s.name}`} onClick={() => setRemoving(s)} className="hover:text-block">
                  <Trash2 className="size-4" />
                </IconButton>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {s.domains.slice(0, 6).map((d) => (
                <span key={d} className="rounded-lg border border-line bg-panel-2 px-2 py-1 font-mono text-[11px] text-fog">
                  {d}
                </span>
              ))}
              {s.domains.length > 6 && <span className="rounded-lg px-2 py-1 font-mono text-[11px] text-haze">+{s.domains.length - 6} more</span>}
            </div>
            <div className="mt-auto pt-4 font-mono text-[11px] text-haze">{s.domains.length === 1 ? "1 domain" : `${s.domains.length} domains`}, subdomains included</div>
          </Card>
        ))}
      </div>

      <ServiceForm service={editing} cats={cats} onClose={() => setEditing(null)} />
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
              Delete service
            </Button>
          </>
        }
      >
        Profiles that use it stop routing its domains. Custom rules are not affected.
      </Modal>
    </div>
  );
}

function ServiceForm({ service, cats, onClose }: { service: Service | "new" | null; cats: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const open = service != null;
  const s = service === "new" ? null : service;
  const [name, setName] = useState("");
  const [category, setCategory] = useState("general");
  const [domains, setDomains] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(s?.name ?? "");
    setCategory(s?.category ?? "general");
    setDomains(s?.domains.join("\n") ?? "");
    setErr(null);
  }, [open, s]);

  const list = domains
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), category: category.trim().toLowerCase() || "general", domains: list };
      return s ? api.put(`/api/services/${s.id}`, body) : api.post("/api/services", body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["services"] });
      qc.invalidateQueries({ queryKey: ["profiles"] });
      toast(s ? "Service saved" : "Service added");
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={s ? `Edit ${s.name}` : "New service"}
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim() || list.length === 0} onClick={() => save.mutate()}>
            {s ? "Save service" : "Add service"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Name">{(id) => <input id={id} className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Steam" />}</Field>
        <Field label="Category">
          {(id) => (
            <>
              <input id={id} className="field" list="service-cats" value={category} onChange={(e) => setCategory(e.target.value)} />
              <datalist id="service-cats">
                {cats.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="Domains" hint={`${list.length === 1 ? "1 domain" : `${list.length} domains`}. One per line. Subdomains match automatically, so steampowered.com covers store.steampowered.com.`}>
          {(id) => (
            <textarea
              id={id}
              className="field min-h-56 py-3 font-mono text-[13px] leading-relaxed"
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              placeholder={"steampowered.com\nsteamcommunity.com\nsteamstatic.com"}
              spellCheck={false}
            />
          )}
        </Field>
      </div>
    </Drawer>
  );
}
