import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Ban,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserRoundX,
  Users as UsersIcon,
  UsersRound,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button, Card, Drawer, Field, Menu, MenuItem, Modal, PageHeader, Segmented, Skeleton, Switch, UsageBar, cn, useToast } from "../components/ui";
import { api, type Admin, type Role } from "../lib/api";
import { bytes, GB, relative, shortDate } from "../lib/format";
import { useMe } from "../lib/session";
import { Avatar } from "./Overview";
import { Roles } from "./Roles";

type BulkAction = "disable" | "enable" | "reset_usage" | "delete" | "reset_count";

const BULK: Record<BulkAction, { title: (a: Admin) => string; body: (a: Admin) => string; button: string; danger?: boolean; done: string }> = {
  disable: {
    title: (a) => `Disable all of ${a.username}'s users?`,
    body: (a) => `${a.users_count} users stop resolving on the next sync. Enable them again any time.`,
    button: "Disable users",
    done: "users disabled",
  },
  enable: {
    title: (a) => `Enable ${a.username}'s disabled users?`,
    body: () => "Every disabled user of this admin becomes active again. Users that ran out of data or time stay as they are.",
    button: "Enable users",
    done: "users enabled",
  },
  reset_usage: {
    title: (a) => `Reset data for all of ${a.username}'s users?`,
    body: (a) => `Used data goes back to zero for ${a.users_count} users, and users that ran out of data become active.`,
    button: "Reset data",
    done: "users reset",
  },
  delete: {
    title: (a) => `Delete all of ${a.username}'s users?`,
    body: (a) => `${a.users_count} users and their links are deleted for good. The admin account stays.`,
    button: "Delete users",
    danger: true,
    done: "users deleted",
  },
  reset_count: {
    title: (a) => `Restart ${a.username}'s data count?`,
    body: () => "Their data cap counts from zero again. Users keep their own usage.",
    button: "Restart count",
    done: "data count restarted",
  },
};

export function Admins() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "roles" ? "roles" : "admins";
  return (
    <div>
      <PageHeader
        title="Admins"
        sub="People who manage users, and the roles that limit what they sell."
        actions={
          <Segmented
            label="View"
            value={tab}
            onChange={(v) => setParams(v === "roles" ? { tab: "roles" } : {}, { replace: true })}
            options={[
              { value: "admins", label: "Admins" },
              { value: "roles", label: "Roles" },
            ]}
          />
        }
      />
      {tab === "roles" ? <Roles /> : <AdminList />}
    </div>
  );
}

function AdminList() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const admins = useQuery({ queryKey: ["admins"], queryFn: () => api.get<Admin[]>("/api/admins") });
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => api.get<Role[]>("/api/roles") });
  const [editing, setEditing] = useState<Admin | "new" | null>(null);
  const [removing, setRemoving] = useState<Admin | null>(null);
  const [bulk, setBulk] = useState<{ admin: Admin; action: BulkAction } | null>(null);
  const runBulk = useMutation({
    mutationFn: ({ admin, action }: { admin: Admin; action: BulkAction }) =>
      action === "reset_count" ? api.post<{ affected?: number }>(`/api/admins/${admin.id}/reset`) : api.post<{ affected: number }>(`/api/admins/${admin.id}/users`, { action }),
    onSuccess: (d, { admin, action }) => {
      qc.invalidateQueries({ queryKey: ["admins"] });
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["system"] });
      setBulk(null);
      toast(action === "reset_count" ? `${admin.username}: ${BULK[action].done}` : `${d.affected ?? 0} ${BULK[action].done}`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const toggle = useMutation({
    mutationFn: (a: Admin) => api.put(`/api/admins/${a.id}`, { disabled: !a.disabled }),
    onSuccess: (_, a) => {
      qc.invalidateQueries({ queryKey: ["admins"] });
      toast(a.disabled ? `${a.username} enabled` : `${a.username} disabled. Their users stop resolving on the next sync.`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: (a: Admin) => api.del(`/api/admins/${a.id}`),
    onSuccess: (_, a) => {
      qc.invalidateQueries({ queryKey: ["admins"] });
      setRemoving(null);
      toast(`${a.username} deleted`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const list = admins.data ?? [];
  const sudo = list.filter((a) => a.is_sudo).length;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-fog">{admins.data ? `${sudo} sudo · ${list.length - sudo} ${list.length - sudo === 1 ? "reseller" : "resellers"}` : " "}</p>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
          New admin
        </Button>
      </div>
      {admins.isLoading && <Skeleton className="h-80 rounded-[20px]" />}
      <div className="grid gap-4 md:grid-cols-2 md:gap-4 2xl:grid-cols-3">
        {list.map((a, i) => (
          <Card key={a.id} className={cn("flex flex-col p-5", a.disabled && "opacity-65")} delay={i * 40}>
            <div className="flex items-start gap-4">
              <Avatar name={a.username} size={40} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[15px] font-semibold">{a.username}</span>
                  {a.id === me.id && <span className="font-mono text-[11px] text-haze">you</span>}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] tracking-wider uppercase",
                      a.is_sudo ? "border-violet/30 bg-violet/10 text-violet" : "border-direct/30 bg-direct/10 text-direct",
                    )}
                  >
                    {a.is_sudo && <ShieldCheck className="size-3" />}
                    {a.is_sudo ? "Sudo" : "Reseller"}
                  </span>
                  {!a.is_sudo && a.role_name && <span className="rounded-full border border-line-2 bg-panel-3 px-2.5 py-0.5 text-[12px] text-paper">{a.role_name}</span>}
                  {a.totp_enabled && (
                    <span title="Two-step sign-in on" className="inline-flex items-center gap-1 rounded-full border border-proxy/30 bg-proxy/10 px-2 py-0.5 text-[11px] text-proxy">
                      <KeyRound className="size-3" /> 2FA
                    </span>
                  )}
                  {a.disabled && <span className="rounded-full border border-line-2 bg-panel-3 px-2.5 py-0.5 font-mono text-[11px] tracking-wider text-fog uppercase">Disabled</span>}
                </div>
              </div>
              {a.id !== me.id && (
                <Menu
                  trigger={
                    <button aria-label={`Actions for ${a.username}`} className="grid size-9 place-items-center rounded-full text-fog transition hover:bg-panel-3 hover:text-paper">
                      <MoreHorizontal className="size-5" />
                    </button>
                  }
                >
                  <MenuItem icon={<Pencil />} onSelect={() => setEditing(a)}>
                    Edit
                  </MenuItem>
                  <MenuItem icon={<UsersIcon />} onSelect={() => navigate(`/users?admin_id=${a.id}`)}>
                    Show users
                  </MenuItem>
                  <MenuItem icon={a.disabled ? <Play /> : <Ban />} onSelect={() => toggle.mutate(a)}>
                    {a.disabled ? "Enable admin" : "Disable admin"}
                  </MenuItem>
                  {!a.is_sudo && (
                    <>
                      <DropdownMenu.Separator className="my-1.5 h-px bg-line" />
                      <DropdownMenu.Label className="label px-3 pt-1 pb-1.5">All their users</DropdownMenu.Label>
                      <MenuItem icon={<UserRoundX />} onSelect={() => setBulk({ admin: a, action: "disable" })}>
                        Disable
                      </MenuItem>
                      <MenuItem icon={<UsersRound />} onSelect={() => setBulk({ admin: a, action: "enable" })}>
                        Enable
                      </MenuItem>
                      <MenuItem icon={<RotateCcw />} onSelect={() => setBulk({ admin: a, action: "reset_usage" })}>
                        Reset data
                      </MenuItem>
                      {a.max_data_bytes != null && (
                        <MenuItem icon={<RotateCcw />} onSelect={() => setBulk({ admin: a, action: "reset_count" })}>
                          Restart data cap count
                        </MenuItem>
                      )}
                      <MenuItem icon={<Trash2 />} danger onSelect={() => setBulk({ admin: a, action: "delete" })}>
                        Delete users
                      </MenuItem>
                      <DropdownMenu.Separator className="my-1.5 h-px bg-line" />
                    </>
                  )}
                  <MenuItem icon={<Trash2 />} danger onSelect={() => setRemoving(a)}>
                    Delete admin
                  </MenuItem>
                </Menu>
              )}
            </div>
            {a.note && <p className="mt-4 line-clamp-2 text-[13px] text-fog">{a.note}</p>}
            <div className="mt-5 flex flex-col gap-4">
              <Meter label={`Users · ${a.active_users} active`} used={a.users_count} limit={a.max_users} fmt={(n) => String(n)} />
              <Meter label="Data used" used={a.used_bytes} limit={a.max_data_bytes} fmt={(n) => bytes(n)} />
            </div>
            <div className="mt-auto flex flex-wrap justify-between gap-x-4 pt-5 text-[12px] text-haze">
              <span>Since {shortDate(a.created_at)}</span>
              <span>{a.last_login_at ? `Signed in ${relative(a.last_login_at)}` : "Never signed in"}</span>
            </div>
          </Card>
        ))}
      </div>

      <AdminForm admin={editing} roles={roles.data ?? []} onClose={() => setEditing(null)} />
      <Modal
        open={bulk != null}
        onOpenChange={(o) => !o && setBulk(null)}
        title={bulk ? BULK[bulk.action].title(bulk.admin) : ""}
        footer={
          <>
            <Button variant="ghost" onClick={() => setBulk(null)}>
              Cancel
            </Button>
            <Button variant={bulk && BULK[bulk.action].danger ? "danger" : "primary"} loading={runBulk.isPending} onClick={() => bulk && runBulk.mutate(bulk)}>
              {bulk ? BULK[bulk.action].button : ""}
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-fog">{bulk ? BULK[bulk.action].body(bulk.admin) : ""}</p>
      </Modal>
      <Modal
        open={removing != null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete ${removing?.username}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>
              Delete admin
            </Button>
          </>
        }
      >
        {removing?.users_count ? `Their ${removing.users_count} users stay, visible to sudo admins only.` : "This admin has no users."}
      </Modal>
    </div>
  );
}

function Meter({ label, used, limit, fmt }: { label: string; used: number; limit: number | null; fmt: (n: number) => string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="label">{label}</span>
        <span className="font-mono text-[12px]">
          {fmt(used)}
          <span className="text-haze"> / {limit == null ? "no cap" : fmt(limit)}</span>
        </span>
      </div>
      <UsageBar used={used} limit={limit} className="mt-2" />
    </div>
  );
}

function AdminForm({ admin, roles, onClose }: { admin: Admin | "new" | null; roles: Role[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const open = admin != null;
  const a = admin === "new" ? null : admin;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"reseller" | "sudo">("reseller");
  const [maxUsers, setMaxUsers] = useState("");
  const [maxData, setMaxData] = useState("");
  const [roleId, setRoleId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [resetTotp, setResetTotp] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setUsername(a?.username ?? "");
    setPassword("");
    setRole(a?.is_sudo ? "sudo" : "reseller");
    setMaxUsers(a?.max_users != null ? String(a.max_users) : "");
    setMaxData(a?.max_data_bytes != null ? String(+(a.max_data_bytes / GB).toFixed(2)) : "");
    setRoleId(a?.role_id ?? null);
    setNote(a?.note ?? "");
    setResetTotp(false);
    setErr(null);
  }, [open, a]);

  const save = useMutation({
    mutationFn: () => {
      const mu = maxUsers.trim() ? Number(maxUsers) : null;
      const md = maxData.trim() ? Math.round(Number(maxData) * GB) : null;
      if (mu != null && (!Number.isInteger(mu) || mu < 0)) throw new Error("User cap must be a whole number.");
      if (md != null && (!Number.isFinite(md) || md < 0)) throw new Error("Data cap must be a number of GB.");
      const body: Record<string, unknown> = { is_sudo: role === "sudo", max_users: mu, max_data_bytes: md, role_id: role === "sudo" ? null : roleId, note: note.trim() };
      if (password) body.password = password;
      if (a && resetTotp) body.reset_totp = true;
      if (a) return api.put(`/api/admins/${a.id}`, body);
      return api.post("/api/admins", { ...body, username: username.trim(), password });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admins"] });
      toast(a ? "Admin saved" : "Admin created");
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={a ? `Edit ${a.username}` : "New admin"}
      description={a ? undefined : "Resellers see and manage only the users they create."}
      footer={
        <>
          {err && <p className="mr-auto max-w-[60%] text-[13px] text-block">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!a && (!username.trim() || password.length < 8)} onClick={() => save.mutate()}>
            {a ? "Save admin" : "Create admin"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {!a && (
          <Field label="Username">{(id) => <input id={id} className="field" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />}</Field>
        )}
        <Field label={a ? "New password" : "Password"} hint={a ? "Leave empty to keep the current password." : "At least 8 characters."}>
          {(id) => <input id={id} type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />}
        </Field>
        <Field label="Role" hint={role === "sudo" ? "Full access: nodes, routing, settings, every user." : "Manages own users within the caps below."}>
          {() => (
            <Segmented
              label="Role"
              value={role}
              onChange={setRole}
              options={[
                { value: "reseller", label: "Reseller" },
                { value: "sudo", label: "Sudo" },
              ]}
            />
          )}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="User cap" hint="Empty for no cap.">
            {(id) => <input id={id} className="field" inputMode="numeric" value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} placeholder="No cap" />}
          </Field>
          <Field label="Data cap (GB)" hint="Lifetime total of their users.">
            {(id) => <input id={id} className="field" inputMode="decimal" value={maxData} onChange={(e) => setMaxData(e.target.value)} placeholder="No cap" />}
          </Field>
        </div>
        {role === "reseller" && (
          <Field label="Permissions" hint={roleId ? roles.find((r) => r.id === roleId)?.description || "Limits come from this role." : "No role: everything except moving users to another admin."}>
            {(id) => (
              <select id={id} className="field" value={roleId ?? ""} onChange={(e) => setRoleId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">No role</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Field label="Note" hint="Only sudo admins see this.">
          {(id) => <textarea id={id} className="field min-h-20 py-3" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Contact, billing day, anything worth remembering" />}
        </Field>
        {a?.totp_enabled && (
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-line bg-panel-2 px-4 py-3">
            <span>
              <span className="block text-[14px]">Turn off two-step sign-in</span>
              <span className="block text-[12px] text-fog">For an admin who lost their phone. They can set it up again.</span>
            </span>
            <Switch checked={resetTotp} onChange={setResetTotp} label="Turn off two-step sign-in" />
          </label>
        )}
      </div>
    </Drawer>
  );
}
