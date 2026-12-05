import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Globe, KeyRound, Plus, Recycle, Save, Server, UserRound, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Appearance } from "../components/Shell";
import { Button, Card, CardHeader, Field, IconButton, PageHeader, Segmented, Skeleton, Switch, cn, useToast } from "../components/ui";
import { api, type NodeSettings, type Profile } from "../lib/api";
import { useCan, useMe } from "../lib/session";
import { ApiKeys, Cleanup, Health, PortalSettings, Section, TwoFactor } from "./SettingsParts";

type Tab = { id: string; label: string; icon: ReactNode; show: boolean; body: () => ReactNode };

export function SettingsPage() {
  const me = useMe();
  const can = useCan();
  const loc = useLocation();
  const navigate = useNavigate();
  const tabs: Tab[] = [
    {
      id: "account",
      label: "Account",
      icon: <UserRound />,
      show: true,
      body: () => (
        <div className="grid gap-3 md:gap-4 2xl:grid-cols-2">
          <div className="flex flex-col gap-3 md:gap-4">
            <TwoFactor />
            <Card className="p-5" delay={80}>
              <CardHeader eyebrow="This browser" title="Appearance" />
              <div className="mt-5 max-w-sm">
                <Appearance large />
              </div>
            </Card>
          </div>
          <Account />
        </div>
      ),
    },
    { id: "api-keys", label: "API keys", icon: <KeyRound />, show: can("api_keys"), body: () => <ApiKeys /> },
    { id: "portal", label: "Subscription page", icon: <Globe />, show: me.is_sudo, body: () => <PortalSettings /> },
    {
      id: "nodes",
      label: "Nodes",
      icon: <Server />,
      show: me.is_sudo,
      body: () => (
        <div className="grid gap-3 md:gap-4 2xl:grid-cols-[1.4fr_1fr]">
          <NodeDefaults />
          <div className="self-start">
            <Health />
          </div>
        </div>
      ),
    },
    { id: "cleanup", label: "Cleanup", icon: <Recycle />, show: me.is_sudo, body: () => <Cleanup /> },
  ].filter((t) => t.show);
  const hash = loc.hash.slice(1) === "security" ? "account" : loc.hash.slice(1);
  const current = tabs.find((t) => t.id === hash) ?? tabs[0];

  return (
    <div>
      <PageHeader title="Settings" sub={me.is_sudo ? "Your account, the subscription page, and rules every node follows." : "Your account and how the panel looks."} />
      <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8">
        <nav aria-label="Settings sections" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 lg:sticky lg:top-8 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0">
          {tabs.map((t) => {
            const on = t.id === current.id;
            return (
              <button
                key={t.id}
                aria-current={on ? "page" : undefined}
                onClick={() => navigate({ hash: t.id }, { replace: true })}
                className={cn(
                  "relative flex h-11 shrink-0 items-center gap-3 rounded-2xl px-4 text-[14px] font-medium whitespace-nowrap transition-colors [&_svg]:size-[17px]",
                  on ? "text-paper" : "text-fog hover:text-paper",
                )}
              >
                {on && <motion.span layoutId="settings-tab" className="absolute inset-0 rounded-2xl border border-line-2 bg-panel-3" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
                <span className={cn("relative", on && "text-proxy")}>{t.icon}</span>
                <span className="relative">{t.label}</span>
              </button>
            );
          })}
        </nav>
        <motion.div key={current.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="min-w-0">
          {current.body()}
        </motion.div>
      </div>
    </div>
  );
}

function NodeDefaults() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["node-settings"], queryFn: () => api.get<NodeSettings>("/api/settings/node") });
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: () => api.get<Profile[]>("/api/profiles") });
  const [s, setS] = useState<NodeSettings | null>(null);
  const [add, setAdd] = useState("");
  useEffect(() => {
    if (q.data) setS(q.data);
  }, [q.data]);
  const dirty = !!s && !!q.data && JSON.stringify(s) !== JSON.stringify(q.data);

  const save = useMutation({
    mutationFn: () => api.put<NodeSettings>("/api/settings/node", s),
    onSuccess: (d) => {
      qc.setQueryData(["node-settings"], d);
      toast("Settings saved. Nodes update on the next sync.");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  if (!s) return <Skeleton className="h-[520px] rounded-[20px]" />;

  const addUpstream = () => {
    const v = add.trim();
    if (!v || s.upstreams.includes(v)) return;
    setS({ ...s, upstreams: [...s.upstreams, v] });
    setAdd("");
  };

  return (
    <Card className="flex flex-col p-0">
      <div className="p-5">
        <CardHeader eyebrow="Nodes" title="Resolver defaults" />
      </div>
      <div className="flex flex-col divide-y divide-line border-t border-line">
        {/* upstreams */}
        <Section title="Upstream resolvers" body="Direct queries go to these servers. The node asks the first one and adds the next after 150 ms without an answer.">
          <ol className="flex flex-col gap-2">
            <AnimatePresence initial={false}>
              {s.upstreams.map((u, i) => (
                <motion.li
                  key={u}
                  layout
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: 12 }}
                  className="flex items-center gap-3 rounded-2xl border border-line bg-panel-2 py-1.5 pr-1.5 pl-4"
                >
                  <span className="font-mono text-[11px] text-haze">{i + 1}</span>
                  <span className="flex-1 font-mono text-[13px]">{u}</span>
                  <IconButton label={`Remove ${u}`} disabled={s.upstreams.length === 1} onClick={() => setS({ ...s, upstreams: s.upstreams.filter((x) => x !== u) })}>
                    <X className="size-4" />
                  </IconButton>
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addUpstream();
            }}
          >
            <input className="field flex-1 font-mono text-[13px]" placeholder="1.0.0.1 or 1.0.0.1:53" value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Upstream address" />
            <Button type="submit" icon={<Plus className="size-4" />} disabled={!add.trim()}>
              Add
            </Button>
          </form>
        </Section>

        <Section title="Blocked names" body="What a node answers for a domain set to Block.">
          <Segmented
            label="Block answer"
            value={s.block_mode}
            onChange={(v) => setS({ ...s, block_mode: v })}
            options={[
              { value: "zero_ip", label: "0.0.0.0" },
              { value: "nxdomain", label: "NXDOMAIN" },
            ]}
          />
          <p className="mt-2.5 text-[13px] text-haze">
            {s.block_mode === "zero_ip" ? "Apps get an address that leads nowhere and fail fast." : "Apps are told the name does not exist. Some retry more often."}
          </p>
        </Section>

        <Section title="Default profile" body="Used for users without a profile of their own.">
          <Field label="Profile">
            {(id) => (
              <select
                id={id}
                className="field max-w-sm"
                value={s.default_profile ?? ""}
                onChange={(e) => setS({ ...s, default_profile: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">None: users without a profile only get direct answers</option>
                {profiles.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </Section>

        <Section
          title="Public mode"
          body="Answer queries from any IP with the default profile, not only registered users."
          aside={<Switch checked={s.public_mode} onChange={(v) => setS({ ...s, public_mode: v })} label="Public mode" />}
        >
          <AnimatePresence>
            {s.public_mode && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                <div className="flex gap-3 rounded-2xl border border-amber/30 bg-amber/10 px-4 py-3 text-[13px] text-amber">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>Anyone who finds an open resolver can use it for DNS amplification attacks and send traffic through its relay. Leave this off unless a firewall limits who can reach port 53.</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Section>
      </div>
      <div className="flex items-center justify-end gap-3 border-t border-line px-5 py-4">
        {dirty && (
          <Button variant="ghost" onClick={() => setS(q.data!)}>
            Discard
          </Button>
        )}
        <Button variant="primary" icon={<Save className="size-4" />} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
          Save settings
        </Button>
      </div>
    </Card>
  );
}

function Account() {
  const toast = useToast();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: () => {
      if (next.length < 8) throw new Error("The new password needs at least 8 characters.");
      if (next !== again) throw new Error("The two new passwords differ.");
      return api.post("/api/admin/password", { current_password: cur, new_password: next });
    },
    onSuccess: () => {
      setCur("");
      setNext("");
      setAgain("");
      setErr(null);
      toast("Password changed");
    },
    onError: (e: Error) => setErr(e.message),
  });
  return (
    <Card className="self-start p-5" delay={80}>
      <CardHeader eyebrow="Sign-in" title="Password" />
      <form
        className="mt-5 flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate();
        }}
      >
        <Field label="Current password">
          {(id) => <input id={id} type="password" className="field" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />}
        </Field>
        <Field label="New password" hint="At least 8 characters.">
          {(id) => <input id={id} type="password" className="field" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />}
        </Field>
        <Field label="New password again" error={err ?? undefined}>
          {(id) => <input id={id} type="password" className="field" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />}
        </Field>
        <Button type="submit" variant="primary" loading={change.isPending} className="self-start">
          Change password
        </Button>
      </form>
    </Card>
  );
}
