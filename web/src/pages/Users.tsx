import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Layers,
  MonitorSmartphone,
  Plus,
  Search,
  SlidersHorizontal,
  UserRoundX,
  UsersRound,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, Card, Empty, Menu, MenuItem, PageHeader, Skeleton, StatusBadge, UsageBar, cn, statusMeta } from "../components/ui";
import { api, type Admin, type Profile, type SystemStats, type Template, type User, type UserStatus } from "../lib/api";
import { bytes, isOnline, relative, shortDate } from "../lib/format";
import { useServers } from "../components/ServerPicker";
import { flag } from "../lib/countries";
import { useCan, useMe } from "../lib/session";
import { BulkActionBar, BulkCreate } from "./UserBulk";
import { UserDetail, UserForm } from "./UserDrawers";
import { Avatar } from "./Overview";

const PAGE = 50;
const SORTS: { value: string; label: string }[] = [
  { value: "created", label: "Newest" },
  { value: "usage", label: "Most data used" },
  { value: "expire", label: "Expiring soonest" },
  { value: "online", label: "Recently online" },
  { value: "username", label: "Username A–Z" },
];
const STATUSES: (UserStatus | "all")[] = ["all", "active", "on_hold", "limited", "expired", "disabled"];

type Column = "owner" | "expires" | "devices" | "seen" | "template" | "created";
const COLUMNS: { key: Column; label: string; sudo?: boolean }[] = [
  { key: "expires", label: "Expires" },
  { key: "devices", label: "Devices" },
  { key: "seen", label: "Last seen" },
  { key: "owner", label: "Owner", sudo: true },
  { key: "template", label: "Template" },
  { key: "created", label: "Created" },
];
const COL_KEY = "smartdns.user-columns";

function useColumns(sudo: boolean) {
  const [cols, setCols] = useState<Column[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(COL_KEY) ?? "null");
      if (Array.isArray(v)) return v;
    } catch {
      /* first visit */
    }
    return sudo ? ["expires", "devices", "seen", "owner"] : ["expires", "devices", "seen"];
  });
  const toggle = (c: Column) => {
    const next = cols.includes(c) ? cols.filter((x) => x !== c) : [...cols, c];
    setCols(next);
    localStorage.setItem(COL_KEY, JSON.stringify(next));
  };
  return [cols, toggle] as const;
}

/** URL parameters that narrow the list, besides search and status. */
const FILTER_KEYS = ["admin_id", "profile_id", "template_id", "node_id", "expiring_days", "online"] as const;

export function Users() {
  const me = useMe();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") ?? "all") as UserStatus | "all";
  const sort = params.get("sort") ?? "created";
  const page = Number(params.get("page") ?? 0);
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [debounced, setDebounced] = useState(search);
  const [showFilters, setShowFilters] = useState(() => FILTER_KEYS.some((k) => params.get(k)));
  const [cols, toggleCol] = useColumns(me.is_sudo);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [bulkCreate, setBulkCreate] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if ((params.get("search") ?? "") !== debounced) set({ search: debounced || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const filter = useMemo(() => {
    const f: Record<string, string> = {};
    if (debounced) f.search = debounced;
    if (status !== "all") f.status = status;
    for (const k of FILTER_KEYS) {
      const v = params.get(k);
      if (v) f[k] = v;
    }
    return f;
  }, [debounced, status, params]);

  const qs = useMemo(() => new URLSearchParams({ ...filter, sort, offset: String(page * PAGE), limit: String(PAGE) }).toString(), [filter, sort, page]);
  const filterKey = JSON.stringify(filter);
  // A new filter starts a new selection.
  useEffect(() => {
    setSelected(new Set());
    setAllMatching(false);
  }, [filterKey]);

  const list = useQuery({
    queryKey: ["users", qs],
    queryFn: () => api.get<{ users: User[]; total: number }>(`/api/users?${qs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 20_000,
  });
  const stats = useQuery({ queryKey: ["system"], queryFn: () => api.get<SystemStats>("/api/system") });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.get<Template[]>("/api/templates") });
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles"), enabled: me.is_sudo });
  const admins = useQuery({ queryKey: ["admins"], queryFn: () => api.get<Admin[]>("/api/admins"), enabled: me.is_sudo });
  const servers = useServers();
  const tplName = (id: number | null) => templates.data?.find((t) => t.id === id)?.name;

  const openId = params.get("open");
  const creating = params.get("new") === "1";
  const [editing, setEditing] = useState<User | null>(null);
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const rows = list.data?.users ?? [];
  const pageAll = rows.length > 0 && rows.every((u) => selected.has(u.id));
  const pageSome = rows.some((u) => selected.has(u.id));
  const selectedCount = allMatching ? total : selected.size;
  const show = (c: Column) => cols.includes(c) && (c !== "owner" || me.is_sudo);
  const activeFilters = FILTER_KEYS.filter((k) => params.get(k));
  const canBulk = can("users.bulk");

  const toggle = (id: number) => {
    setAllMatching(false);
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const togglePage = () => {
    setAllMatching(false);
    setSelected((s) => {
      const n = new Set(s);
      for (const u of rows) {
        if (pageAll) n.delete(u.id);
        else n.add(u.id);
      }
      return n;
    });
  };
  const clearSelection = () => {
    setSelected(new Set());
    setAllMatching(false);
  };

  const filterLabel = (k: (typeof FILTER_KEYS)[number]) => {
    const v = params.get(k)!;
    if (k === "admin_id") return `Owner: ${admins.data?.find((a) => String(a.id) === v)?.username ?? v}`;
    if (k === "node_id") {
      const n = servers.data?.find((x) => String(x.id) === v);
      return `Server: ${n ? `${flag(n.country)} ${n.name}`.trim() : v}`;
    }
    if (k === "profile_id") return `Profile: ${profiles.data?.find((p) => String(p.id) === v)?.name ?? v}`;
    if (k === "template_id") return `Template: ${tplName(Number(v)) ?? v}`;
    if (k === "expiring_days") return `Expires within ${v} days`;
    return v === "true" ? "Online now" : "Offline";
  };

  return (
    <div>
      <PageHeader
        title="Users"
        sub={stats.data ? `${stats.data.total_users} accounts · ${stats.data.online_users} online` : " "}
        actions={
          <div className="flex gap-2">
            {can("users.create") && canBulk && (
              <Button icon={<Layers className="size-4" />} onClick={() => setBulkCreate(true)} className="max-sm:hidden">
                Create many
              </Button>
            )}
            {can("users.create") && (
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => set({ new: "1" })}>
                New user
              </Button>
            )}
          </div>
        }
      />

      {/* toolbar */}
      <div className="mb-3 flex flex-col gap-3 xl:flex-row xl:items-center">
        <label className="relative xl:w-80">
          <span className="sr-only">Search users</span>
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-haze" />
          <input className="field rounded-full pl-11" placeholder="Search by username or note" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 xl:mx-0 xl:flex-1 xl:px-0 xl:pb-0" role="tablist" aria-label="Status">
          {STATUSES.map((f) => {
            const n = f === "all" ? stats.data?.total_users : (stats.data?.users_by_status[f] ?? 0);
            const on = status === f;
            return (
              <button
                key={f}
                role="tab"
                aria-selected={on}
                onClick={() => set({ status: f === "all" ? null : f, page: null })}
                className={cn(
                  "relative flex h-10 shrink-0 items-center gap-2 rounded-full border px-4 text-[13px] font-medium transition",
                  on ? "border-paper bg-paper text-ink" : "border-line bg-panel text-fog hover:border-line-2 hover:text-paper",
                )}
              >
                {f === "all" ? "All" : statusMeta[f].label}
                <span className={cn("font-mono text-[11px]", on ? "text-ink/60" : "text-haze")}>{n ?? "·"}</span>
              </button>
            );
          })}
        </div>
        <div className="flex gap-2">
          <Button
            size="md"
            icon={<SlidersHorizontal className="size-4" />}
            onClick={() => setShowFilters(!showFilters)}
            className={cn(activeFilters.length > 0 && "border-proxy/40 text-proxy")}
            aria-expanded={showFilters}
          >
            Filters{activeFilters.length > 0 && <span className="font-mono text-[11px]">{activeFilters.length}</span>}
          </Button>
          <Menu
            trigger={
              <Button size="md" icon={<ArrowDownUp className="size-4" />}>
                <span className="max-sm:hidden">{SORTS.find((s) => s.value === sort)?.label}</span>
                <span className="sm:hidden">Sort</span>
              </Button>
            }
          >
            {SORTS.map((s) => (
              <MenuItem key={s.value} icon={s.value === sort ? <Check /> : <span className="block size-4" />} onSelect={() => set({ sort: s.value === "created" ? null : s.value, page: null })}>
                {s.label}
              </MenuItem>
            ))}
          </Menu>
          <Menu
            trigger={
              <Button size="md" icon={<Columns3 className="size-4" />} className="max-md:hidden" aria-label="Columns">
                Columns
              </Button>
            }
          >
            {COLUMNS.filter((c) => !c.sudo || me.is_sudo).map((c) => (
              <MenuItem key={c.key} icon={cols.includes(c.key) ? <Check /> : <span className="block size-4" />} onSelect={() => toggleCol(c.key)}>
                {c.label}
              </MenuItem>
            ))}
          </Menu>
        </div>
      </div>

      {/* advanced filters */}
      <AnimatePresence initial={false}>
        {showFilters && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mb-3 grid grid-cols-1 gap-3 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              {me.is_sudo && (
                <FilterSelect label="Owner" value={params.get("admin_id")} onChange={(v) => set({ admin_id: v, page: null })}>
                  {admins.data?.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.username}
                    </option>
                  ))}
                </FilterSelect>
              )}
              {me.is_sudo && (
                <FilterSelect label="Routing profile" value={params.get("profile_id")} onChange={(v) => set({ profile_id: v, page: null })}>
                  {profiles.data?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </FilterSelect>
              )}
              <FilterSelect label="Template" value={params.get("template_id")} onChange={(v) => set({ template_id: v, page: null })}>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </FilterSelect>
              <FilterSelect label="Server" value={params.get("node_id")} onChange={(v) => set({ node_id: v, page: null })}>
                {servers.data?.map((n) => (
                  <option key={n.id} value={n.id}>
                    {`${flag(n.country)} ${n.name}`.trim()}
                  </option>
                ))}
              </FilterSelect>
              <FilterSelect label="Expires within" value={params.get("expiring_days")} onChange={(v) => set({ expiring_days: v, page: null })}>
                {[1, 3, 7, 14, 30].map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? "1 day" : `${d} days`}
                  </option>
                ))}
              </FilterSelect>
              <FilterSelect label="Connection" value={params.get("online")} onChange={(v) => set({ online: v, page: null })}>
                <option value="true">Online now</option>
                <option value="false">Offline</option>
              </FilterSelect>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {activeFilters.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {activeFilters.map((k) => (
            <button
              key={k}
              onClick={() => set({ [k]: null, page: null })}
              className="flex h-8 items-center gap-1.5 rounded-full border border-proxy/30 bg-proxy/10 pr-2 pl-3 text-[12px] font-medium text-proxy transition hover:bg-proxy/15"
            >
              {filterLabel(k)}
              <X className="size-3.5" />
            </button>
          ))}
          <button className="h-8 px-2 text-[12px] text-fog hover:text-paper" onClick={() => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, null])))}>
            Clear all
          </button>
        </div>
      )}

      <Card className="overflow-hidden p-0">
        {list.isLoading && (
          <div className="flex flex-col gap-3 p-5">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14" />
            ))}
          </div>
        )}
        {list.data && rows.length === 0 && (
          <Empty
            icon={<UserRoundX />}
            title={Object.keys(filter).length ? "No users match" : "No users yet"}
            body={Object.keys(filter).length ? "Clear the search or filters, or pick another status." : "Each user gets a subscription link where they register their device."}
            action={
              !Object.keys(filter).length &&
              can("users.create") && (
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => set({ new: "1" })}>
                  New user
                </Button>
              )
            }
          />
        )}
        {rows.length > 0 && (
          <>
            {/* select-all banner */}
            <AnimatePresence>
              {canBulk && pageAll && total > rows.length && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden border-b border-line bg-panel-2 text-center text-[13px] text-fog"
                >
                  <div className="px-4 py-2.5">
                    {allMatching ? (
                      <>
                        All {total} matching users are selected.{" "}
                        <button className="font-semibold text-proxy hover:underline" onClick={clearSelection}>
                          Clear selection
                        </button>
                      </>
                    ) : (
                      <>
                        {rows.length} users on this page are selected.{" "}
                        <button className="font-semibold text-proxy hover:underline" onClick={() => setAllMatching(true)}>
                          Select all {total} matching
                        </button>
                      </>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* desktop table */}
            <table className="hidden w-full text-left md:table">
              <thead>
                <tr className="border-b border-line">
                  {canBulk && (
                    <th className="w-12 py-3 pl-5">
                      <Check3 checked={pageAll} mixed={!pageAll && pageSome} onChange={togglePage} label="Select all on this page" />
                    </th>
                  )}
                  <th className={cn("label py-3 pr-5 font-normal", !canBulk && "pl-5")}>User</th>
                  <th className="label px-5 py-3 font-normal">Status</th>
                  <th className="label w-[24%] px-5 py-3 font-normal">Data</th>
                  {show("expires") && <th className="label px-5 py-3 font-normal">Expires</th>}
                  {show("owner") && <th className="label hidden px-5 py-3 font-normal lg:table-cell">Owner</th>}
                  {show("template") && <th className="label hidden px-5 py-3 font-normal lg:table-cell">Template</th>}
                  {show("devices") && <th className="label hidden px-5 py-3 font-normal lg:table-cell">Devices</th>}
                  {show("seen") && <th className="label hidden px-5 py-3 font-normal lg:table-cell">Last seen</th>}
                  {show("created") && <th className="label hidden px-5 py-3 font-normal xl:table-cell">Created</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((u, i) => {
                  const sel = allMatching || selected.has(u.id);
                  return (
                    <motion.tr
                      key={u.id}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: Math.min(i, 12) * 0.02 }}
                      onClick={() => set({ open: String(u.id) })}
                      className={cn("cursor-pointer border-b border-line/70 transition last:border-0", sel ? "bg-proxy/[0.05] hover:bg-proxy/[0.08]" : "hover:bg-panel-2")}
                    >
                      {canBulk && (
                        <td className="py-2.5 pl-5" onClick={(e) => e.stopPropagation()}>
                          <Check3 checked={sel} onChange={() => toggle(u.id)} label={`Select ${u.username}`} />
                        </td>
                      )}
                      <td className={cn("py-2.5 pr-5", !canBulk && "pl-5")}>
                        <div className="flex items-center gap-3">
                          <Avatar name={u.username} online={isOnline(u.online_at)} />
                          <div className="min-w-0">
                            <button className="block max-w-[220px] truncate text-left text-[14px] font-semibold outline-none focus-visible:underline" onClick={() => set({ open: String(u.id) })}>
                              {u.username}
                            </button>
                            {u.note && <div className="max-w-[220px] truncate text-[12px] text-haze">{u.note}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="px-5">
                        <StatusBadge status={u.status} />
                      </td>
                      <td className="px-5">
                        <div className="flex items-baseline justify-between gap-2 font-mono text-[12px]">
                          <span>{bytes(u.used_bytes)}</span>
                          <span className="text-haze">{u.data_limit ? bytes(u.data_limit) : "Unlimited"}</span>
                        </div>
                        <UsageBar used={u.used_bytes} limit={u.data_limit} className="mt-2" />
                      </td>
                      {show("expires") && (
                        <td className="px-5 text-[13px]">
                          <Expiry u={u} />
                        </td>
                      )}
                      {show("owner") && <td className="hidden px-5 text-[13px] text-fog lg:table-cell">{u.admin_username ?? "—"}</td>}
                      {show("template") && <td className="hidden max-w-[160px] truncate px-5 text-[13px] text-fog lg:table-cell">{tplName(u.template_id) ?? "—"}</td>}
                      {show("devices") && (
                        <td className="hidden px-5 font-mono text-[13px] text-fog lg:table-cell">
                          {u.ips.length + u.devices.length}
                          {u.device_limit != null && <span className="text-haze"> / {u.device_limit}</span>}
                        </td>
                      )}
                      {show("seen") && <td className="hidden px-5 text-[13px] text-fog lg:table-cell">{isOnline(u.online_at) ? <span className="text-proxy">Online</span> : relative(u.online_at)}</td>}
                      {show("created") && <td className="hidden px-5 text-[13px] text-fog xl:table-cell">{shortDate(u.created_at)}</td>}
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>

            {/* mobile cards */}
            <ul className="divide-y divide-line md:hidden">
              {rows.map((u) => {
                const sel = allMatching || selected.has(u.id);
                return (
                  <li key={u.id} className={cn("flex items-start", sel && "bg-proxy/[0.05]")}>
                    {canBulk && (
                      <div className="py-[26px] pl-4">
                        <Check3 checked={sel} onChange={() => toggle(u.id)} label={`Select ${u.username}`} />
                      </div>
                    )}
                    <button className="flex min-w-0 flex-1 flex-col gap-2.5 px-4 py-3 text-left active:bg-panel-2" onClick={() => set({ open: String(u.id) })}>
                      <div className="flex w-full items-center gap-3">
                        <Avatar name={u.username} online={isOnline(u.online_at)} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold">{u.username}</div>
                          <div className="text-[12px] text-haze">
                            <Expiry u={u} />
                          </div>
                        </div>
                        <StatusBadge status={u.status} />
                      </div>
                      <div className="w-full">
                        <div className="flex justify-between font-mono text-[12px]">
                          <span>{bytes(u.used_bytes)}</span>
                          <span className="text-haze">{u.data_limit ? bytes(u.data_limit) : "Unlimited"}</span>
                        </div>
                        <UsageBar used={u.used_bytes} limit={u.data_limit} className="mt-2" />
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] text-fog">
                        <MonitorSmartphone className="size-3.5" />
                        {u.ips.length + u.devices.length}
                        {u.device_limit != null ? ` of ${u.device_limit}` : ""} devices
                        {me.is_sudo && u.admin_username && <span className="ml-auto truncate text-haze">{u.admin_username}</span>}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* pagination */}
            <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3 text-[13px] text-fog">
              <span>
                {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => set({ page: page - 1 ? String(page - 1) : null })} aria-label="Previous page">
                  <ChevronLeft className="size-4" />
                </Button>
                <Button size="sm" variant="ghost" disabled={page + 1 >= pages} onClick={() => set({ page: String(page + 1) })} aria-label="Next page">
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {me.is_sudo && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-haze">
          <UsersRound className="size-4" />
          Plans you reuse live in <Link to="/templates" className="text-fog underline-offset-2 hover:text-paper hover:underline">Templates</Link>.
        </p>
      )}

      <BulkActionBar
        count={selectedCount}
        target={allMatching ? { filter } : { ids: [...selected] }}
        onClear={clearSelection}
        onDone={clearSelection}
      />
      <BulkCreate open={bulkCreate} onClose={() => setBulkCreate(false)} />

      <UserDetail id={openId ? Number(openId) : null} onClose={() => set({ open: null })} onEdit={(u) => setEditing(u)} />
      <UserForm
        open={creating || editing != null}
        user={editing}
        onClose={() => {
          setEditing(null);
          if (creating) set({ new: null });
        }}
        onCreated={(u) => set({ new: null, open: String(u.id) })}
      />
    </div>
  );
}

function FilterSelect({ label, value, onChange, children }: { label: string; value: string | null; onChange: (v: string | null) => void; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="label">{label}</span>
      <span className="relative">
        <select className="field appearance-none pr-10" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Any</option>
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-haze" />
      </span>
    </label>
  );
}

/** A checkbox drawn to match the panel; `mixed` shows a dash. */
export function Check3({ checked, mixed, onChange, label }: { checked: boolean; mixed?: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={mixed ? "mixed" : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className={cn(
        "grid size-5 place-items-center rounded-md border transition",
        checked || mixed ? "border-proxy bg-proxy text-ink" : "border-line-2 bg-panel-2 hover:border-fog",
      )}
    >
      {checked ? <Check className="size-3.5" strokeWidth={3} /> : mixed ? <span className="h-0.5 w-2.5 rounded bg-ink" /> : null}
    </button>
  );
}

function Expiry({ u }: { u: User }) {
  if (u.status === "on_hold") {
    const d = u.on_hold_duration_secs ? Math.round(u.on_hold_duration_secs / 86400) : null;
    return <span className="text-violet">Starts on first use{d ? ` · ${d}d` : ""}</span>;
  }
  if (!u.expire_at) return <span className="text-fog">Never</span>;
  const left = new Date(u.expire_at).getTime() - Date.now();
  const soon = left > 0 && left < 3 * 86400_000;
  return (
    <span className={cn(left <= 0 ? "text-block" : soon ? "text-amber" : "text-paper")} title={shortDate(u.expire_at)}>
      {left <= 0 ? `Ended ${relative(u.expire_at)}` : relative(u.expire_at)}
    </span>
  );
}

