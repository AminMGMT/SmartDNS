import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CalendarClock, Check, Gamepad2, Laptop, LifeBuoy, LockKeyhole, Megaphone, MonitorSmartphone, Plus, Router, Smartphone, Wifi, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { Ring } from "../components/charts";
import { QueryField } from "../components/QueryField";
import { Logo } from "../components/Shell";
import { Button, CopyButton, IconButton, Skeleton, StatusBadge, cn, useToast } from "../components/ui";
import { api, ApiError, type Device, type Portal } from "../lib/api";
import { flag } from "../lib/countries";
import { bytes, relative, shortDate } from "../lib/format";

type Guide = { id: string; label: string; icon: React.ReactNode; steps: (p: string, s: string) => string[]; note?: string };

const GUIDES: Guide[] = [
  {
    id: "ps",
    label: "PlayStation",
    icon: <Gamepad2 />,
    steps: (p, s) => [
      "Settings → Network → Settings → Set Up Internet Connection.",
      "Highlight your network, press Options and choose Advanced Settings.",
      "DNS Settings: Manual.",
      `Primary DNS: ${p}`,
      `Secondary DNS: ${s}`,
    ],
  },
  {
    id: "xbox",
    label: "Xbox",
    icon: <Gamepad2 />,
    steps: (p, s) => ["Settings → General → Network settings → Advanced settings.", "DNS settings → Manual.", `Primary IPv4 DNS: ${p}`, `Secondary IPv4 DNS: ${s}`],
  },
  {
    id: "switch",
    label: "Switch",
    icon: <Gamepad2 />,
    steps: (p, s) => ["System Settings → Internet → Internet Settings.", "Pick your network → Change Settings → DNS Settings: Manual.", `Primary DNS: ${p}`, `Secondary DNS: ${s}`, "Save, then run the connection test."],
  },
  {
    id: "windows",
    label: "Windows",
    icon: <Laptop />,
    steps: (p, s) => [
      "Settings → Network & internet → Wi-Fi or Ethernet → your connection.",
      "DNS server assignment → Edit → Manual, turn on IPv4.",
      `Preferred DNS: ${p}`,
      `Alternate DNS: ${s}`,
      "Leave DNS over HTTPS off.",
    ],
  },
  {
    id: "mac",
    label: "macOS",
    icon: <Laptop />,
    steps: (p, s) => ["System Settings → Network → your connection → Details.", "DNS tab → press + and add both servers.", p, s],
  },
  {
    id: "android",
    label: "Android",
    icon: <Smartphone />,
    steps: (p, s) => [
      "Settings → Network & internet → Private DNS: Off.",
      "Wi-Fi → tap and hold your network → Modify → Advanced options.",
      "IP settings: Static.",
      `DNS 1: ${p}`,
      `DNS 2: ${s}`,
    ],
  },
  {
    id: "ios",
    label: "iPhone",
    icon: <Smartphone />,
    steps: (p, s) => ["Settings → Wi-Fi → tap ⓘ next to your network.", "Configure DNS → Manual.", "Delete the existing servers, then Add Server:", p, s],
  },
  {
    id: "router",
    label: "Router",
    icon: <Router />,
    steps: (p, s) => [
      "Open your router's admin page, usually 192.168.1.1 or 192.168.0.1.",
      "Find DNS under Internet, WAN or DHCP settings.",
      `Primary DNS: ${p}`,
      `Secondary DNS: ${s}`,
      "Save and restart the devices on the network.",
    ],
    note: "Every device on your Wi-Fi then uses SmartDNS without setting it one by one.",
  },
];

/** Ids and names of the built-in guides, for the settings page. */
export const GUIDE_LIST = GUIDES.map(({ id, label }) => ({ id, label }));


export function PortalPage() {
  const { token = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const [guide, setGuide] = useState<string | null>(null);
  const [loc, setLoc] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ["portal", token],
    queryFn: () => api.get<Portal>(`/api/portal/${encodeURIComponent(token)}`),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
    refetchInterval: 30_000,
  });
  const set = (d: Portal) => qc.setQueryData(["portal", token], d);
  const bind = useMutation({
    mutationFn: () => api.post<Portal>(`/api/portal/${encodeURIComponent(token)}/ip`),
    onSuccess: (d) => {
      set(d);
      toast("This network is registered");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const unbind = useMutation({
    mutationFn: (ip: string) => api.del<Portal>(`/api/portal/${encodeURIComponent(token)}/ip/${encodeURIComponent(ip)}`),
    onSuccess: (d) => {
      set(d);
      toast("Address removed");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  if (q.error instanceof ApiError && q.error.status === 404) {
    return (
      <Frame>
        <div className="card mt-10 p-8 text-center">
          <h1 className="font-display text-[22px] font-medium">Link not found</h1>
          <p className="mt-2 text-[14px] text-fog">This subscription link was replaced or removed. Ask your provider for the current one.</p>
        </div>
      </Frame>
    );
  }

  const p = q.data;
  const ratio = p?.data_limit ? p.used_bytes / p.data_limit : null;
  const left = p?.data_limit != null ? Math.max(0, p.data_limit - p.used_bytes) : null;
  const all = p?.servers ?? [];
  const here = all.find((s) => s.id === loc) ?? all[0];
  // The second address: another server in the same country first, then any other.
  const other = here && (all.find((s) => s.id !== here.id && s.ipv4 && s.country && s.country === here.country) ?? all.find((s) => s.id !== here.id && s.ipv4));
  const primary = here?.ipv4 ?? "—";
  const secondary = other?.ipv4 ?? primary;
  const full = p?.device_limit != null && (p.ips.length + p.devices.length) >= p.device_limit;
  const page = p?.page;
  const guides: Guide[] = [
    ...GUIDES.filter((x) => !page?.hidden_guides.includes(x.id)),
    ...(page?.extra_guides ?? []).map((x, i) => ({ id: `extra-${i}`, label: x.title, icon: <BookOpen />, steps: () => x.steps })),
  ];
  const g = guides.find((x) => x.id === guide) ?? guides[0];
  const dohServer = here?.dns_domain ? here : all.find((s) => s.dns_domain);
  const usedSlots = (p?.ips.length ?? 0) + (p?.devices.length ?? 0);
  const onHoldDays = p?.on_hold_duration_secs ? Math.round(p.on_hold_duration_secs / 86400) : null;

  return (
    <Frame title={page?.title} support={page?.support_url}>
      {!p && <Skeleton className="mt-5 h-[420px] rounded-[20px]" />}
      {p && (
        <div className="flex flex-col gap-4">
          {page?.announcement && (
            <section className="flex gap-3 rounded-[20px] border border-amber/30 bg-amber/10 p-5 animate-rise">
              <Megaphone className="mt-0.5 size-5 shrink-0 text-amber" />
              <p className="text-[14px] leading-relaxed whitespace-pre-line">{page.announcement}</p>
            </section>
          )}
          {/* usage */}
          <section className="card relative overflow-hidden p-0 animate-rise">
            <QueryField qps={p.status === "active" ? 30 : 2} cacheRate={0.4} refusedRate={p.status === "active" ? 0.02 : 0.5} className="pointer-events-none absolute inset-x-0 bottom-0 h-24 w-full opacity-35" />
            <div className="relative p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="label">Your plan</div>
                  <h1 className="mt-1.5 truncate font-display text-[24px] font-medium tracking-tight">{p.username}</h1>
                </div>
                <StatusBadge status={p.status} />
              </div>
              <div className="mt-5 flex items-center gap-5">
                <Ring value={ratio} size={140} stroke={11}>
                  <div>
                    <div className="num text-[22px] leading-none">{left != null ? bytes(left) : "∞"}</div>
                    <div className="mt-1 text-[11px] text-fog">{left != null ? "left" : "no limit"}</div>
                  </div>
                </Ring>
                <dl className="flex flex-1 flex-col gap-3.5 text-[14px]">
                  <div>
                    <dt className="label">Used</dt>
                    <dd className="mt-1">
                      {bytes(p.used_bytes)}
                      {p.data_limit != null && <span className="text-fog"> of {bytes(p.data_limit)}</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="label">Expires</dt>
                    <dd className="mt-1">
                      {p.status === "on_hold" ? (
                        <>
                          Starts on first use
                          {onHoldDays != null && <span className="block text-[12px] text-fog">then lasts {onHoldDays} days</span>}
                        </>
                      ) : p.expire_at ? (
                        <span title={shortDate(p.expire_at)}>{relative(p.expire_at)}</span>
                      ) : (
                        "Never"
                      )}
                    </dd>
                  </div>
                  {p.reset_strategy !== "no_reset" && (
                    <div>
                      <dt className="label">Data resets</dt>
                      <dd className="mt-1 capitalize">{{ day: "daily", week: "weekly", month: "monthly", year: "yearly", no_reset: "" }[p.reset_strategy]}</dd>
                    </div>
                  )}
                </dl>
              </div>
              {p.next_plan && (
                <div className="mt-5 flex gap-3 rounded-2xl border border-line bg-panel-2/80 px-4 py-3 text-[13px] backdrop-blur">
                  <CalendarClock className="mt-0.5 size-4 shrink-0 text-direct" />
                  <span>
                    <span className="font-semibold">Next plan ready.</span>{" "}
                    <span className="text-fog">
                      When this one ends, a new one starts
                      {p.next_plan.data_limit != null && ` with ${bytes(p.next_plan.data_limit)}`}
                      {p.next_plan.duration_days != null && ` for ${p.next_plan.duration_days} days`}
                      {p.next_plan.add_remaining && ", plus what is left of this one"}.
                    </span>
                  </span>
                </div>
              )}
            </div>
          </section>

          {/* this network */}
          <section className="card p-5 animate-rise" style={{ animationDelay: "60ms" }}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="label">This network</div>
                <div className="mt-1.5 font-mono text-[17px]">{p.your_ip}</div>
              </div>
              {p.your_ip_registered ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-proxy/30 bg-proxy/10 px-3 py-1 text-[12px] font-semibold text-proxy">
                  <Check className="size-3.5" /> Registered
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber/30 bg-amber/10 px-3 py-1 text-[12px] font-semibold text-amber">Not registered</span>
              )}
            </div>
            {!p.your_ip_registered &&
              (p.page.allow_self_ip ? (
                <>
                  <p className="mt-3 text-[14px] text-fog">
                    SmartDNS only answers addresses on your list. Register this one, then set the DNS servers below on your device.
                    {full && " Your device list is full, so the oldest address is replaced."}
                  </p>
                  <Button variant="primary" className="mt-4 w-full" icon={<Wifi className="size-4" />} loading={bind.isPending} onClick={() => bind.mutate()}>
                    Use this network
                  </Button>
                </>
              ) : (
                <p className="mt-3 text-[14px] text-fog">SmartDNS only answers addresses on your list. Send this address to your provider to have it added.</p>
              ))}
            <div className="mt-5 border-t border-line pt-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="label">Registered</span>
                <span className="font-mono text-[11px] text-haze">
                  {p.device_limit != null ? `${usedSlots} of ${p.device_limit} used` : p.ips.length}
                </span>
              </div>
              <ul className="flex flex-col gap-1.5">
                <AnimatePresence initial={false}>
                  {p.ips.map((ip) => (
                    <motion.li
                      key={ip}
                      layout
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: 12 }}
                      className="flex items-center justify-between rounded-2xl bg-panel-2 py-1 pr-1 pl-4"
                    >
                      <span className="flex items-center gap-2 font-mono text-[13px]">
                        <MonitorSmartphone className="size-3.5 text-haze" />
                        {ip}
                        {ip === p.your_ip && <span className="text-[11px] text-proxy">this network</span>}
                      </span>
                      <IconButton label={`Remove ${ip}`} onClick={() => unbind.mutate(ip)}>
                        <X className="size-4" />
                      </IconButton>
                    </motion.li>
                  ))}
                </AnimatePresence>
                {p.ips.length === 0 && <li className="text-[13px] text-fog">None yet.</li>}
              </ul>
              <p className="mt-3 text-[12px] leading-relaxed text-haze">Your home IP can change. If a game or app stops connecting, open this page again from that network.</p>
            </div>
          </section>

          {/* servers */}
          <section className="card p-5 animate-rise" style={{ animationDelay: "120ms" }}>
            <div className="flex items-center justify-between gap-3">
              <div className="label">DNS servers</div>
              {all.length > 1 && <span className="text-[12px] text-haze">{all.length} locations</span>}
            </div>
            {all.length > 1 && (
              <div role="radiogroup" aria-label="Location" className="-mx-5 mt-3 flex gap-1.5 overflow-x-auto px-5 pb-1">
                {all.map((s) => {
                  const on = s.id === here?.id;
                  return (
                    <button
                      key={s.id}
                      role="radio"
                      aria-checked={on}
                      onClick={() => setLoc(s.id)}
                      className={cn(
                        "flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium transition",
                        on ? "border-paper bg-paper text-ink" : "border-line bg-panel-2 text-fog hover:text-paper",
                      )}
                    >
                      <span className="text-[15px] leading-none">{flag(s.country) || "🌐"}</span>
                      {s.name}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="mt-3 grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
              <ServerBox label="Primary" ip={primary} />
              <ServerBox label="Secondary" ip={secondary} />
            </div>
            {here?.ipv6 && (
              <div className="mt-2">
                <ServerBox label="IPv6" ip={here.ipv6} />
              </div>
            )}
            {all.length > 1 && (
              <p className="mt-3 text-[12px] leading-relaxed text-haze">
                Pick the location closest to you, or the one a game or app needs. Your plan works on every location listed here.
              </p>
            )}
          </section>

          {dohServer && <EncryptedDns token={token} domain={dohServer.dns_domain!} place={`${flag(dohServer.country)} ${dohServer.name}`.trim()} devices={p.devices} full={full} onChange={set} />}

          {/* guides */}
          <section className="card p-5 animate-rise" style={{ animationDelay: "180ms" }}>
            <div className="label">Set it up</div>
            <div className="-mx-5 mt-3 flex gap-2 overflow-x-auto px-5 pb-1">
              {guides.map((x) => (
                <button
                  key={x.id}
                  onClick={() => setGuide(x.id)}
                  className={cn(
                    "flex h-10 shrink-0 items-center gap-2 rounded-full border px-4 text-[13px] font-medium transition [&>svg]:size-4",
                    g?.id === x.id ? "border-paper bg-paper text-ink" : "border-line bg-panel-2 text-fog hover:text-paper",
                  )}
                >
                  {x.icon}
                  {x.label}
                </button>
              ))}
            </div>
            {g && (
            <AnimatePresence mode="wait">
              <motion.ol key={g.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }} className="mt-5 flex flex-col gap-3">
                {g.steps(primary, secondary).map((s, i) => (
                  <li key={i} className="flex gap-3 text-[14px] leading-relaxed">
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-panel-3 font-mono text-[11px] text-fog">{i + 1}</span>
                    <span className={cn(/^[\d.:a-f]+$/i.test(s) && "font-mono")}>{s}</span>
                  </li>
                ))}
              </motion.ol>
            </AnimatePresence>
            )}
            {g?.note && <p className="mt-4 rounded-2xl bg-panel-2 px-4 py-3 text-[13px] text-fog">{g.note}</p>}
          </section>
        </div>
      )}
    </Frame>
  );
}

function ServerBox({ label, ip }: { label: string; ip: string }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-2xl border border-line bg-panel-2 py-2 pr-1.5 pl-4">
      <div className="min-w-0">
        <div className="text-[11px] text-haze">{label}</div>
        <div className="truncate font-mono text-[14px]">{ip}</div>
      </div>
      {ip !== "—" && <CopyButton value={ip} label={`Copy ${label.toLowerCase()} DNS`} />}
    </div>
  );
}

function Frame({ children, title, support }: { children: React.ReactNode; title?: string; support?: string | null }) {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
  return (
    <div className="mx-auto min-h-dvh w-full max-w-[520px] px-4 pt-6 pb-16">
      <header className="mb-6 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Logo compact />
          <span className="truncate font-display text-[17px] font-medium tracking-tight">{title ?? "SmartDNS"}</span>
        </div>
        {support && (
          <a href={support} target="_blank" rel="noreferrer" aria-label="Support" className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-line bg-panel-2 px-3 text-[13px] font-medium text-fog transition hover:text-paper">
            <LifeBuoy className="size-4" /> <span className="max-[400px]:hidden">Support</span>
          </a>
        )}
      </header>
      {children}
    </div>
  );
}

/** Per-device tokens for DNS over HTTPS and TLS, which work on any network. */
function EncryptedDns({
  token,
  domain,
  place,
  devices,
  full,
  onChange,
}: {
  token: string;
  domain: string;
  place: string;
  devices: Device[];
  full: boolean;
  onChange: (p: Portal) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<number | null>(devices[0]?.id ?? null);
  const add = useMutation({
    mutationFn: () => api.post<Portal>(`/api/portal/${encodeURIComponent(token)}/devices`, { name: name.trim() }),
    onSuccess: (d) => {
      onChange(d);
      setName("");
      setAdding(false);
      const last = d.devices[d.devices.length - 1];
      if (last) setOpen(last.id);
      toast("Device added");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.del<Portal>(`/api/portal/${encodeURIComponent(token)}/devices/${id}`),
    onSuccess: (d) => {
      onChange(d);
      toast("Device removed");
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  return (
    <section className="card p-5 animate-rise" style={{ animationDelay: "150ms" }}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="label flex items-center gap-1.5">
            <LockKeyhole className="size-3.5" /> Encrypted DNS
          </div>
          <p className="mt-2 text-[14px] text-fog">For phones and laptops that move between networks. Each device gets its own address, so no network needs registering. Addresses below use {place}.</p>
        </div>
      </div>

      <ul className="mt-4 flex flex-col gap-2">
        {devices.map((d) => {
          const on = open === d.id;
          const dot = `${d.token}.${domain}`;
          const doh = `https://${domain}/dns-query/${d.token}`;
          return (
            <li key={d.id} className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              <div className="flex items-center gap-2 py-1 pr-1 pl-4">
                <button className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left text-[14px] font-medium" onClick={() => setOpen(on ? null : d.id)} aria-expanded={on}>
                  <Smartphone className="size-4 shrink-0 text-haze" />
                  <span className="truncate">{d.name}</span>
                </button>
                <IconButton label={`Remove ${d.name}`} onClick={() => remove.mutate(d.id)}>
                  <X className="size-4" />
                </IconButton>
              </div>
              <AnimatePresence initial={false}>
                {on && (
                  <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="overflow-hidden">
                    <div className="flex flex-col gap-3 border-t border-line px-4 py-4">
                      <TokenRow label="Android: Private DNS hostname" value={dot} />
                      <TokenRow label="iPhone, Mac, browsers: DNS over HTTPS" value={doh} />
                      <p className="text-[12px] leading-relaxed text-haze">
                        Android: Settings → Network → Private DNS → Hostname. Browsers: Settings → Privacy → Secure DNS → Custom. Keep the address private: anyone with it uses your plan.
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </li>
          );
        })}
        {devices.length === 0 && !adding && <li className="text-[13px] text-fog">No devices yet.</li>}
      </ul>

      {adding ? (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add.mutate();
          }}
        >
          <input className="field flex-1" placeholder="My phone" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Device name" />
          <Button type="submit" variant="primary" loading={add.isPending} disabled={!name.trim()}>
            Add
          </Button>
        </form>
      ) : (
        <Button className="mt-3 w-full" icon={<Plus className="size-4" />} disabled={full} onClick={() => setAdding(true)}>
          {full ? "Device list is full" : "Add a device"}
        </Button>
      )}
    </section>
  );
}

function TokenRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] text-haze">{label}</div>
      <div className="mt-1 flex items-center gap-2 rounded-xl border border-line bg-panel py-1 pr-1 pl-3">
        <code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{value}</code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}
