import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Eye, EyeOff, KeyRound, Plus, Save, ShieldCheck, ShieldOff, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, Card, CardHeader, CopyButton, Empty, Field, IconButton, Modal, Segmented, Skeleton, Switch, cn, useToast } from "../components/ui";
import { api, type ApiKey, type CleanupSettings, type HealthSettings, type SubscriptionSettings } from "../lib/api";
import { relative, shortDate } from "../lib/format";
import { useMe } from "../lib/session";
import { GUIDE_LIST } from "./Portal";

/** A titled row inside a settings card. */
export function Section({ title, body, aside, children }: { title: string; body?: ReactNode; aside?: ReactNode; children?: ReactNode }) {
  return (
    <section className="px-5 py-5">
      <div className="flex items-start justify-between gap-5">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold">{title}</h3>
          {body && <p className="mt-1 max-w-xl text-[13px] text-fog">{body}</p>}
        </div>
        {aside}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}

/** Loads one settings document, keeps a local draft and saves it with PUT. */
function useDraft<T>(path: string, key: string, saved: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: [key], queryFn: () => api.get<T>(path) });
  const [draft, setDraft] = useState<T | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data);
  }, [q.data]);
  const dirty = !!draft && !!q.data && JSON.stringify(draft) !== JSON.stringify(q.data);
  const save = useMutation({
    mutationFn: () => api.put<T>(path, draft),
    onSuccess: (d) => {
      qc.setQueryData([key], d);
      toast(saved);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  return { draft, setDraft, dirty, save, reset: () => q.data && setDraft(q.data) };
}

function SaveBar({ dirty, loading, onSave, onDiscard, label = "Save changes" }: { dirty: boolean; loading: boolean; onSave: () => void; onDiscard: () => void; label?: string }) {
  return (
    <div className="flex items-center justify-end gap-3 border-t border-line px-5 py-4">
      {dirty && (
        <Button variant="ghost" onClick={onDiscard}>
          Discard
        </Button>
      )}
      <Button variant="primary" icon={<Save className="size-4" />} disabled={!dirty} loading={loading} onClick={onSave}>
        {label}
      </Button>
    </div>
  );
}

/* ---------------- two-step sign-in ---------------- */

export function TwoFactor() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [setup, setSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [pw, setPw] = useState("");
  const [showSecret, setShowSecret] = useState(false);

  const start = useMutation({
    mutationFn: () => api.post<{ secret: string; otpauth_url: string }>("/api/admin/totp/setup"),
    onSuccess: (d) => {
      setSetup(d);
      setCode("");
      setErr(null);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const enable = useMutation({
    mutationFn: () => api.post("/api/admin/totp/enable", { code: code.replace(/\s/g, "") }),
    onSuccess: () => {
      setSetup(null);
      qc.invalidateQueries({ queryKey: ["me"] });
      toast("Two-step sign-in is on");
    },
    onError: (e: Error) => setErr(e.message),
  });
  const disable = useMutation({
    mutationFn: () => api.post("/api/admin/totp/disable", { password: pw }),
    onSuccess: () => {
      setTurningOff(false);
      setPw("");
      qc.invalidateQueries({ queryKey: ["me"] });
      toast("Two-step sign-in is off");
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Card className="p-5" delay={40}>
      <CardHeader
        eyebrow="Security"
        title="Two-step sign-in"
        actions={
          <span className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium", me.totp_enabled ? "bg-proxy/15 text-proxy" : "bg-panel-3 text-fog")}>
            {me.totp_enabled ? <ShieldCheck className="size-3.5" /> : <ShieldOff className="size-3.5" />}
            {me.totp_enabled ? "On" : "Off"}
          </span>
        }
      />
      <p className="mt-3 max-w-lg text-[14px] text-fog">
        {me.totp_enabled
          ? "Signing in asks for a 6-digit code from your authenticator app after the password."
          : "Ask for a 6-digit code from an authenticator app, such as Google Authenticator, 1Password or Aegis, after the password."}
      </p>

      {!setup && (
        <div className="mt-5">
          {me.totp_enabled ? (
            <Button
              variant="ghost"
              onClick={() => {
                setErr(null);
                setTurningOff(true);
              }}
            >
              Turn off
            </Button>
          ) : (
            <Button variant="primary" icon={<KeyRound className="size-4" />} loading={start.isPending} onClick={() => start.mutate()}>
              Set up
            </Button>
          )}
        </div>
      )}

      <AnimatePresence>
        {setup && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <div className="mt-5 grid gap-5 rounded-2xl border border-line bg-panel-2 p-5 sm:grid-cols-[auto_minmax(0,1fr)]">
              <div className="mx-auto rounded-2xl bg-white p-3">
                <QRCodeSVG value={setup.otpauth_url} size={152} level="M" />
              </div>
              <form
                className="flex min-w-0 flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setErr(null);
                  enable.mutate();
                }}
              >
                <div className="text-[14px]">
                  <span className="font-semibold">1.</span> Scan the code with your authenticator app.
                  <button type="button" className="ml-1 text-proxy hover:underline" onClick={() => setShowSecret((v) => !v)}>
                    {showSecret ? "Hide key" : "Can't scan?"}
                  </button>
                </div>
                {showSecret && (
                  <div className="flex items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2">
                    <code className="min-w-0 flex-1 font-mono text-[13px] break-all">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
                    <CopyButton value={setup.secret} label="Copy key" />
                  </div>
                )}
                <Field label="2. Type the code it shows" error={err ?? undefined}>
                  {(id) => (
                    <input
                      id={id}
                      className="field max-w-[200px] text-center font-mono text-[20px] tracking-[0.3em]"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={7}
                      placeholder="000000"
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ""))}
                      autoFocus
                    />
                  )}
                </Field>
                <div className="flex gap-2">
                  <Button type="submit" variant="primary" disabled={code.replace(/\s/g, "").length !== 6} loading={enable.isPending}>
                    Turn on
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
                    Cancel
                  </Button>
                </div>
              </form>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Modal
        open={turningOff}
        onOpenChange={setTurningOff}
        title="Turn off two-step sign-in?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTurningOff(false)}>
              Keep it on
            </Button>
            <Button variant="danger" disabled={!pw} loading={disable.isPending} onClick={() => disable.mutate()}>
              Turn off
            </Button>
          </>
        }
      >
        <p className="mb-5 text-[14px] text-fog">Anyone with your password could then sign in. Confirm with your password.</p>
        <Field label="Password" error={err ?? undefined}>
          {(id) => <input id={id} type="password" className="field" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />}
        </Field>
      </Modal>
    </Card>
  );
}

/* ---------------- API keys ---------------- */

export function ApiKeys() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["api-keys"], queryFn: () => api.get<ApiKey[]>("/api/api_keys") });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<"never" | "30" | "90" | "365">("90");
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  const create = useMutation({
    mutationFn: () => api.post<{ key: string; api_key: ApiKey }>("/api/api_keys", { name, expires_in_days: expiry === "never" ? null : Number(expiry) }),
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ["api-keys"] });
      setFresh(d.key);
      setName("");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const revoke = useMutation({
    mutationFn: (k: ApiKey) => api.del(`/api/api_keys/${k.id}`),
    onSuccess: (_, k) => {
      qc.invalidateQueries({ queryKey: ["api-keys"] });
      setRevoking(null);
      toast(`${k.name} revoked`);
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const keys = q.data ?? [];
  const live = keys.filter((k) => !k.revoked);
  const expired = (k: ApiKey) => !!k.expires_at && new Date(k.expires_at) < new Date();

  return (
    <Card className="p-0" delay={60}>
      <div className="p-5">
        <CardHeader
          eyebrow="Automation"
          title="API keys"
          actions={
            <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              New key
            </Button>
          }
        />
        <p className="mt-3 max-w-xl text-[14px] text-fog">
          Scripts and bots send a key as <code className="rounded bg-panel-3 px-1.5 py-0.5 font-mono text-[12px]">Authorization: Bearer sdk_…</code>. A key acts as {me.is_sudo ? "the admin who made it" : "you"}, with the same permissions and limits.
        </p>
      </div>
      {q.isLoading ? (
        <Skeleton className="mx-6 mb-6 h-24" />
      ) : live.length === 0 ? (
        <div className="border-t border-line">
          <Empty icon={<KeyRound />} title="No keys" body="Make one for each script, so you can revoke a single script without touching the others." />
        </div>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {live.map((k) => (
            <li key={k.id} className="flex items-center gap-4 px-5 py-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-panel-2 text-fog">
                <KeyRound className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="truncate text-[14px] font-semibold">{k.name}</span>
                  <code className="font-mono text-[12px] text-haze">{k.prefix}…</code>
                  {expired(k) && <span className="rounded-full bg-block/15 px-2 py-0.5 text-[11px] text-block">Expired</span>}
                </div>
                <div className="mt-0.5 text-[12px] text-fog">
                  {me.is_sudo && k.admin_id !== me.id && <>{k.admin_username} · </>}
                  {k.last_used_at ? `Used ${relative(k.last_used_at)}` : "Never used"} · {k.expires_at ? `${expired(k) ? "Expired" : "Expires"} ${shortDate(k.expires_at)}` : "No expiry"}
                </div>
              </div>
              <IconButton label={`Revoke ${k.name}`} onClick={() => setRevoking(k)}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={creating}
        onOpenChange={(o) => {
          setCreating(o);
          if (!o) setFresh(null);
        }}
        title={fresh ? "Copy your key now" : "New API key"}
        footer={
          fresh ? (
            <Button
              variant="primary"
              onClick={() => {
                setCreating(false);
                setFresh(null);
              }}
            >
              Done
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate()}>
                Create key
              </Button>
            </>
          )
        }
      >
        {fresh ? (
          <>
          <p className="mb-4 text-[14px] text-fog">This is the only time the full key is shown. Store it somewhere safe.</p>
          <div className="flex items-center gap-2 rounded-xl border border-proxy/40 bg-proxy/10 px-3 py-2.5">
            <code className="min-w-0 flex-1 font-mono text-[13px] break-all">{fresh}</code>
            <CopyButton value={fresh} label="Copy key" />
          </div>
          </>
        ) : (
          <div className="flex flex-col gap-5">
            <Field label="Name" hint="What uses it, like “billing bot”.">
              {(id) => <input id={id} className="field" maxLength={48} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}
            </Field>
            <Field label="Expires">
              {() => (
                <Segmented
                  label="Expires"
                  value={expiry}
                  onChange={setExpiry}
                  options={[
                    { value: "30", label: "30 days" },
                    { value: "90", label: "90 days" },
                    { value: "365", label: "1 year" },
                    { value: "never", label: "Never" },
                  ]}
                />
              )}
            </Field>
          </div>
        )}
      </Modal>

      <Modal
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Revoke ${revoking?.name}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={revoke.isPending} onClick={() => revoking && revoke.mutate(revoking)}>
              Revoke key
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-fog">Scripts using this key stop working at once. This cannot be undone.</p>
      </Modal>
    </Card>
  );
}

/* ---------------- subscription page ---------------- */

export function PortalSettings() {
  const { draft: s, setDraft: set, dirty, save, reset } = useDraft<SubscriptionSettings>("/api/settings/subscription", "sub-settings", "Subscription page saved");
  if (!s) return <Skeleton className="h-[560px] rounded-[20px]" />;
  const hidden = new Set(s.hidden_guides);

  return (
    <Card className="p-0">
      <div className="p-5">
        <CardHeader eyebrow="What users see" title="Subscription page" />
        <p className="mt-3 max-w-xl text-[14px] text-fog">The page behind every subscription link: usage, setup guides and the networks a user has registered.</p>
      </div>
      <div className="flex flex-col divide-y divide-line border-t border-line">
        <Section title="Name and support">
          <div className="grid gap-5 md:grid-cols-2">
            <Field label="Page title" hint="Shown at the top and in the browser tab.">
              {(id) => <input id={id} className="field" maxLength={60} value={s.title} onChange={(e) => set({ ...s, title: e.target.value })} />}
            </Field>
            <Field label="Support link" hint="https://, mailto: or tg:// link. Leave empty to hide the button.">
              {(id) => <input id={id} className="field" placeholder="https://t.me/yoursupport" value={s.support_url ?? ""} onChange={(e) => set({ ...s, support_url: e.target.value || null })} />}
            </Field>
          </div>
        </Section>

        <Section title="Announcement" body="A note pinned above the usage card, for maintenance windows or price changes. Leave empty to hide it.">
          <textarea className="field min-h-24 py-3" maxLength={500} value={s.announcement} onChange={(e) => set({ ...s, announcement: e.target.value })} placeholder="Frankfurt 2 is down for maintenance on Friday, 02:00–03:00 UTC." />
          <div className="mt-1.5 text-right font-mono text-[11px] text-haze">{s.announcement.length}/500</div>
        </Section>

        <Section
          title="Users add their own network"
          body="Shows a button that registers the IP the page is opened from. Turn off if you add every address yourself."
          aside={<Switch checked={s.allow_self_ip} onChange={(v) => set({ ...s, allow_self_ip: v })} label="Users add their own network" />}
        />

        <Section title="Built-in guides" body="Tap a guide to hide it from the page.">
          <div className="flex flex-wrap gap-2">
            {GUIDE_LIST.map((g) => {
              const on = !hidden.has(g.id);
              return (
                <button
                  key={g.id}
                  aria-pressed={on}
                  onClick={() => set({ ...s, hidden_guides: on ? [...s.hidden_guides, g.id] : s.hidden_guides.filter((x) => x !== g.id) })}
                  className={cn(
                    "flex h-10 items-center gap-2 rounded-full border px-4 text-[13px] font-medium transition [&_svg]:size-4",
                    on ? "border-line-2 bg-panel-3 text-paper" : "border-line bg-transparent text-haze line-through",
                  )}
                >
                  {on ? <Eye /> : <EyeOff />}
                  {g.label}
                </button>
              );
            })}
          </div>
        </Section>

        <Section
          title="Your own guides"
          body="Steps for devices or apps the built-in guides miss. One step per line."
          aside={
            <Button
              size="sm"
              icon={<Plus className="size-4" />}
              disabled={s.extra_guides.length >= 20}
              onClick={() => set({ ...s, extra_guides: [...s.extra_guides, { title: "", steps: [""] }] })}
            >
              Add guide
            </Button>
          }
        >
          {s.extra_guides.length === 0 ? (
            <p className="flex items-center gap-2 text-[13px] text-haze">
              <BookOpen className="size-4" /> None yet.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <AnimatePresence initial={false}>
                {s.extra_guides.map((g, i) => (
                  <motion.div key={i} layout initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 12 }} className="rounded-2xl border border-line bg-panel-2 p-4">
                    <div className="flex items-center gap-2">
                      <input
                        className="field flex-1"
                        placeholder="Smart TV"
                        aria-label="Guide title"
                        maxLength={60}
                        value={g.title}
                        onChange={(e) => set({ ...s, extra_guides: s.extra_guides.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })}
                      />
                      <IconButton label={`Remove ${g.title || "guide"}`} onClick={() => set({ ...s, extra_guides: s.extra_guides.filter((_, j) => j !== i) })}>
                        <X className="size-4" />
                      </IconButton>
                    </div>
                    <textarea
                      className="field mt-2 min-h-28 py-3 font-mono text-[13px]"
                      aria-label={`${g.title || "Guide"} steps`}
                      placeholder={"Settings → Network → DNS\nPrimary: use the address on this page"}
                      value={g.steps.join("\n")}
                      onChange={(e) => set({ ...s, extra_guides: s.extra_guides.map((x, j) => (j === i ? { ...x, steps: e.target.value.split("\n") } : x)) })}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )}
        </Section>
      </div>
      <SaveBar dirty={dirty} loading={save.isPending} onSave={() => save.mutate()} onDiscard={reset} />
    </Card>
  );
}

/* ---------------- cleanup ---------------- */

function DaysInput({ value, onChange, label, min = 1, max = 3650 }: { value: number; onChange: (v: number) => void; label: string; min?: number; max?: number }) {
  return (
    <label className="flex items-center gap-2">
      <span className="sr-only">{label}</span>
      <input type="number" className="field w-24 text-center" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
      <span className="text-[13px] text-fog">days</span>
    </label>
  );
}

export function Cleanup() {
  const { draft: s, setDraft: set, dirty, save, reset } = useDraft<CleanupSettings>("/api/settings/cleanup", "cleanup-settings", "Cleanup rules saved");
  if (!s) return <Skeleton className="h-[420px] rounded-[20px]" />;
  return (
    <Card className="p-0">
      <div className="p-5">
        <CardHeader eyebrow="Housekeeping" title="Cleanup" />
        <p className="mt-3 max-w-xl text-[14px] text-fog">The panel checks these rules every hour. Deleted users and history are gone for good.</p>
      </div>
      <div className="flex flex-col divide-y divide-line border-t border-line">
        <Section
          title="Delete expired users"
          body="Removes accounts that stayed expired this long. A user's own auto-delete setting wins over this one."
          aside={<Switch checked={s.delete_expired_after_days != null} onChange={(v) => set({ ...s, delete_expired_after_days: v ? 30 : null })} label="Delete expired users" />}
        >
          {s.delete_expired_after_days != null && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <DaysInput label="Days after expiry" value={s.delete_expired_after_days} onChange={(v) => set({ ...s, delete_expired_after_days: v })} />
              <label className="flex items-center gap-3 text-[14px]">
                <Switch checked={s.include_limited} onChange={(v) => set({ ...s, include_limited: v })} label="Also users out of data" />
                Also users out of data
              </label>
            </div>
          )}
        </Section>
        <Section
          title="Keep daily usage"
          body="Per-user traffic history behind charts and statistics. Totals on each user stay either way."
          aside={<Switch checked={s.usage_retention_days != null} onChange={(v) => set({ ...s, usage_retention_days: v ? 365 : null })} label="Limit usage history" />}
        >
          {s.usage_retention_days != null ? (
            <DaysInput label="Keep usage for" value={s.usage_retention_days} onChange={(v) => set({ ...s, usage_retention_days: v })} />
          ) : (
            <p className="text-[13px] text-haze">Kept forever.</p>
          )}
        </Section>
        <Section title="Keep node history" body="Per-minute load samples behind the node charts.">
          <DaysInput label="Keep node history for" max={365} value={s.node_stats_retention_days} onChange={(v) => set({ ...s, node_stats_retention_days: v })} />
        </Section>
      </div>
      <SaveBar dirty={dirty} loading={save.isPending} onSave={() => save.mutate()} onDiscard={reset} />
    </Card>
  );
}

/* ---------------- node health ---------------- */

function Stepper({ value, onChange, min, max, label, unit }: { value: number; onChange: (v: number) => void; min: number; max: number; label: string; unit: string }) {
  return (
    <div className="inline-flex items-center rounded-full border border-line bg-panel-2 p-1" role="group" aria-label={label}>
      <button className="grid size-9 place-items-center rounded-full text-[18px] text-fog hover:bg-panel-3 hover:text-paper disabled:opacity-40" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={`Fewer ${unit}`}>
        −
      </button>
      <span className="num min-w-24 text-center text-[14px]">
        {value} {unit}
      </span>
      <button className="grid size-9 place-items-center rounded-full text-[18px] text-fog hover:bg-panel-3 hover:text-paper disabled:opacity-40" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={`More ${unit}`}>
        +
      </button>
    </div>
  );
}

export function Health() {
  const { draft: s, setDraft: set, dirty, save, reset } = useDraft<HealthSettings>("/api/settings/health", "health-settings", "Health checks saved");
  if (!s) return <Skeleton className="h-[360px] rounded-[20px]" />;
  return (
    <Card className="p-0" delay={60}>
      <div className="p-5">
        <CardHeader eyebrow="Nodes" title="Health checks" />
        <p className="mt-3 max-w-xl text-[14px] text-fog">The panel polls every node on each sync. These rules decide when a node counts as down, back up, or slow.</p>
      </div>
      <div className="flex flex-col divide-y divide-line border-t border-line">
        <Section title="Mark down after" body="Failed checks in a row before a node is shown as down. One failure is often a blip.">
          <Stepper label="Failed checks" unit={s.fail_threshold === 1 ? "check" : "checks"} min={1} max={20} value={s.fail_threshold} onChange={(v) => set({ ...s, fail_threshold: v })} />
        </Section>
        <Section title="Mark up after" body="Good checks in a row before a down node is trusted again.">
          <Stepper label="Good checks" unit={s.recover_threshold === 1 ? "check" : "checks"} min={1} max={20} value={s.recover_threshold} onChange={(v) => set({ ...s, recover_threshold: v })} />
        </Section>
        <Section title="Slow above" body="A node answering slower than this is shown in amber.">
          <label className="flex items-center gap-2">
            <span className="sr-only">Slow threshold</span>
            <input type="number" className="field w-28 text-center" min={50} max={10000} step={50} value={s.slow_ms} onChange={(e) => set({ ...s, slow_ms: Math.max(50, Math.min(10000, Number(e.target.value) || 50)) })} />
            <span className="text-[13px] text-fog">ms</span>
          </label>
        </Section>
      </div>
      <SaveBar dirty={dirty} loading={save.isPending} onSave={() => save.mutate()} onDiscard={reset} />
    </Card>
  );
}
