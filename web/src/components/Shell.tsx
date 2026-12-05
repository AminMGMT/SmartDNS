import { useQuery } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  BarChart3,
  Check,
  ChevronsUpDown,
  Command as CommandIcon,
  Ellipsis,
  KeyRound,
  LayoutGrid,
  LayoutTemplate,
  LogOut,
  Moon,
  Monitor,
  Plus,
  Route as RouteIcon,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  UserPlus,
  Users,
} from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api, type SystemStats } from "../lib/api";
import { logout, useCan, useMe } from "../lib/session";
import { useLook, type Accent, type Theme } from "../lib/theme";
import { Palette, usePaletteHotkey, type Command } from "./Palette";
import { cn, Menu, MenuItem } from "./ui";

type Item = { to: string; label: string; icon: ReactNode; group: "Accounts" | "Network" | "Panel"; sudo?: boolean; tab?: boolean };

/** `tab` marks the pages that get a slot of their own in the mobile tab bar. */
const NAV: Item[] = [
  { to: "/", label: "Overview", icon: <LayoutGrid />, group: "Accounts", tab: true },
  { to: "/users", label: "Users", icon: <Users />, group: "Accounts", tab: true },
  { to: "/templates", label: "Templates", icon: <LayoutTemplate />, group: "Accounts", sudo: true },
  { to: "/statistics", label: "Statistics", icon: <BarChart3 />, group: "Accounts", tab: true },
  { to: "/nodes", label: "Nodes", icon: <Server />, group: "Network", sudo: true, tab: true },
  { to: "/routing", label: "Routing", icon: <RouteIcon />, group: "Network", sudo: true },
  { to: "/admins", label: "Admins", icon: <ShieldCheck />, group: "Panel", sudo: true },
  { to: "/settings", label: "Settings", icon: <Settings />, group: "Panel" },
];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="10" fill="#181c25" />
        <circle cx="10" cy="16" r="3.2" fill="#C6F24E" />
        <circle cx="22.5" cy="9.5" r="2.8" fill="#3FD8C8" />
        <circle cx="22.5" cy="22.5" r="2.8" fill="#FF6B5B" />
        <path d="M12.8 14.5 19.8 11M12.8 17.5l7 3.5" stroke="#E9ECF2" strokeOpacity=".55" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      {!compact && <span className="font-display text-[17px] font-medium tracking-tight">SmartDNS</span>}
    </div>
  );
}

export function Shell() {
  const me = useMe();
  const can = useCan();
  const navigate = useNavigate();
  const [, setLook] = useLook();
  const items = NAV.filter((i) => !i.sudo || me.is_sudo);
  // Four slots in the tab bar; whatever is left goes behind "More".
  const tabs = items.filter((i) => i.tab).slice(0, 4);
  const rest = items.filter((i) => !tabs.includes(i));
  const [palette, setPalette] = useState(false);
  const openPalette = useCallback(() => setPalette(true), []);
  usePaletteHotkey(openPalette);
  const commands = useMemo<Command[]>(() => {
    const c: Command[] = items.map((i) => ({ id: `go-${i.to}`, label: i.label, icon: i.icon, group: "Go to", run: () => navigate(i.to) }));
    if (can("users.create")) {
      c.push({ id: "new-user", label: "New user", icon: <UserPlus />, group: "Create", keywords: "add create", run: () => navigate("/users?new=1") });
    }
    if (me.is_sudo) {
      c.push({ id: "new-template", label: "New template", icon: <LayoutTemplate />, group: "Create", keywords: "plan", run: () => navigate("/templates?new=1") });
      c.push({ id: "new-node", label: "Add node", icon: <Plus />, group: "Create", keywords: "server", run: () => navigate("/nodes?new=1") });
    }
    c.push(
      { id: "light", label: "Light theme", icon: <Sun />, group: "Account", keywords: "appearance", run: () => setLook({ theme: "light", accent: lookAccent() }) },
      { id: "dark", label: "Dark theme", icon: <Moon />, group: "Account", keywords: "appearance", run: () => setLook({ theme: "dark", accent: lookAccent() }) },
      { id: "2fa", label: "Two-step sign-in", icon: <KeyRound />, group: "Account", keywords: "2fa totp security password", run: () => navigate("/settings#security") },
      { id: "logout", label: "Sign out", icon: <LogOut />, group: "Account", keywords: "logout", run: logout },
    );
    return c;
    // items is derived from me, so me covers it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, can, navigate, setLook]);
  const stats = useQuery({
    queryKey: ["system"],
    queryFn: () => api.get<SystemStats>("/api/system"),
    refetchInterval: 10_000,
  });

  return (
    <div className="min-h-dvh lg:pl-[236px]">
      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[236px] flex-col p-3 lg:flex">
        <div className="card flex h-full flex-col px-2.5 py-4">
          <div className="px-2.5">
            <Logo />
          </div>
          <button
            onClick={openPalette}
            className="mt-5 flex h-9 items-center gap-2.5 rounded-xl border border-line bg-panel-2 px-3 text-[13px] text-haze transition hover:border-line-2 hover:text-fog"
          >
            <Search className="size-3.5" />
            <span className="flex-1 text-left">Jump to…</span>
            <kbd className="flex items-center gap-0.5 rounded-md border border-line-2 px-1.5 py-0.5 font-mono text-[10px]">
              {isMac ? <CommandIcon className="size-2.5" /> : "Ctrl"} K
            </kbd>
          </button>
          <nav className="mt-3 flex flex-col" aria-label="Main">
            {(["Accounts", "Network", "Panel"] as const).map((g) => {
              const group = items.filter((i) => i.group === g);
              if (!group.length) return null;
              return (
                <div key={g} className="mt-3 flex flex-col gap-0.5 first:mt-1">
                  <div className="label px-2.5 pb-1 text-[9.5px] text-haze">{g}</div>
                  {group.map((i) => (
                    <SideLink key={i.to} item={i} badge={i.to === "/users" ? stats.data?.total_users : undefined} />
                  ))}
                </div>
              );
            })}
          </nav>
          <div className="mt-auto">
            {me.is_sudo && stats.data?.nodes_total != null && (
              <div className="mb-2 rounded-xl border border-line bg-panel-2 px-3 py-2.5">
                <div className="label">Nodes online</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="num text-[18px]">{stats.data.nodes_connected}</span>
                  <span className="text-[13px] text-fog">of {stats.data.nodes_total}</span>
                </div>
                <div className="mt-2 flex gap-1">
                  {Array.from({ length: stats.data.nodes_total }, (_, i) => (
                    <span key={i} className={cn("h-1.5 flex-1 rounded-full", i < (stats.data!.nodes_connected ?? 0) ? "bg-proxy" : "bg-block/70")} />
                  ))}
                </div>
              </div>
            )}
            <AccountMenu />
          </div>
        </div>
      </aside>

      {/* mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-ink/80 px-4 py-2 backdrop-blur-xl lg:hidden">
        <Logo />
        <div className="flex items-center gap-1">
          <button onClick={openPalette} aria-label="Jump to" className="grid size-10 place-items-center rounded-full text-fog transition hover:bg-panel-2 hover:text-paper">
            <Search className="size-5" />
          </button>
          <AccountMenu compact />
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] px-3.5 pt-4 pb-28 sm:px-5 lg:px-7 lg:pt-6 lg:pb-10">
        <Outlet />
      </main>

      {/* mobile tab bar */}
      <nav
        aria-label="Main"
        className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex justify-around rounded-[20px] border border-line-2 bg-panel/90 p-1 shadow-2xl backdrop-blur-xl lg:hidden"
      >
        {(rest.length === 1 ? items : tabs).map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.to === "/"}
            aria-label={i.label}
            className={({ isActive }) =>
              cn(
                "relative grid h-11 flex-1 place-items-center rounded-2xl transition [&_svg]:size-5",
                isActive ? "text-ink" : "text-fog",
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && <motion.span layoutId="tab" className="absolute inset-0 rounded-2xl bg-proxy" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
                <span className="relative">{i.icon}</span>
              </>
            )}
          </NavLink>
        ))}
        {rest.length > 1 && <MoreTab items={rest} />}
      </nav>
      <Palette open={palette} onOpenChange={setPalette} commands={commands} />
    </div>
  );
}

function lookAccent(): Accent {
  return (document.documentElement.dataset.accent as Accent) ?? "lime";
}

function MoreTab({ items }: { items: Item[] }) {
  const loc = useLocation();
  const navigate = useNavigate();
  const active = items.some((i) => loc.pathname.startsWith(i.to));
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button aria-label="More pages" className={cn("relative grid h-11 flex-1 place-items-center rounded-2xl transition [&_svg]:size-5", active ? "text-ink" : "text-fog")}>
          {active && <motion.span layoutId="tab" className="absolute inset-0 rounded-2xl bg-proxy" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
          <span className="relative">
            <Ellipsis />
          </span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="end" sideOffset={10} className="z-50 min-w-52 rounded-2xl border border-line-2 bg-panel-2 p-1.5 shadow-2xl animate-rise" style={{ animationDuration: "0.18s" }}>
          {items.map((i) => {
            const on = loc.pathname.startsWith(i.to);
            return (
              <DropdownMenu.Item
                key={i.to}
                onSelect={() => navigate(i.to)}
                className={cn("flex h-12 cursor-pointer items-center gap-3 rounded-xl px-3 text-[14px] outline-none data-[highlighted]:bg-panel-3 [&_svg]:size-[18px]", on ? "text-paper" : "text-fog")}
              >
                <span className={on ? "text-proxy" : ""}>{i.icon}</span>
                {i.label}
                {on && <Check className="ml-auto text-proxy" />}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function SideLink({ item, badge }: { item: Item; badge?: number }) {
  return (
    <NavLink
      to={item.to}
      end={item.to === "/"}
      className={({ isActive }) =>
        cn(
          "group relative flex h-9 items-center gap-3 rounded-xl px-2.5 text-[13.5px] font-medium transition-colors [&_svg]:size-[17px]",
          isActive ? "text-paper" : "text-fog hover:text-paper",
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.span
              layoutId="side"
              className="absolute inset-0 rounded-xl border border-line-2 bg-panel-3"
              transition={{ type: "spring", stiffness: 500, damping: 40 }}
            />
          )}
          <span className={cn("relative transition-colors", isActive && "text-proxy")}>{item.icon}</span>
          <span className="relative">{item.label}</span>
          {badge != null && <span className="relative ml-auto font-mono text-[11px] text-haze">{badge}</span>}
        </>
      )}
    </NavLink>
  );
}

function AccountMenu({ compact }: { compact?: boolean }) {
  const me = useMe();
  const initials = me.username.slice(0, 2).toUpperCase();
  return (
    <Menu
      trigger={
        <button
          className={cn(
            "flex items-center gap-2.5 rounded-xl text-left transition hover:bg-panel-2",
            compact ? "p-1" : "w-full px-2.5 py-2",
          )}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet to-direct font-display text-[11px] text-ink">{initials}</span>
          {!compact && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold">{me.username}</span>
                <span className="block text-[11px] text-fog">{me.is_sudo ? "Sudo admin" : "Reseller"}</span>
              </span>
              <ChevronsUpDown className="size-4 text-haze" />
            </>
          )}
        </button>
      }
    >
      <div className="px-3 pt-2 pb-2.5">
        <div className="text-[14px] font-semibold">{me.username}</div>
        <div className="text-[12px] text-fog">{me.is_sudo ? "Sudo admin" : "Reseller"}</div>
      </div>
      <Appearance />
      <DropdownMenu.Separator className="my-1.5 h-px bg-line" />
      <MenuItem icon={<LogOut />} onSelect={logout}>
        Sign out
      </MenuItem>
    </Menu>
  );
}

const THEMES: { id: Theme; label: string; icon: ReactNode }[] = [
  { id: "dark", label: "Dark", icon: <Moon /> },
  { id: "light", label: "Light", icon: <Sun /> },
  { id: "system", label: "Auto", icon: <Monitor /> },
];
const ACCENTS: { id: Accent; label: string; dot: string }[] = [
  { id: "lime", label: "Lime", dot: "#C6F24E" },
  { id: "sky", label: "Sky", dot: "#6cb6ff" },
  { id: "orchid", label: "Orchid", dot: "#e58cf5" },
];

/** Theme and accent pickers, also used on the Settings page. */
export function Appearance({ large }: { large?: boolean }) {
  const [look, setLook] = useLook();
  return (
    <div className={cn(large ? "space-y-4" : "space-y-2.5 border-t border-line px-2 pt-3 pb-2")}>
      {!large && <div className="label px-1">Appearance</div>}
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-panel p-1">
        {THEMES.map((t) => (
          <button
            key={t.id}
            role="radio"
            aria-checked={look.theme === t.id}
            onClick={() => setLook({ ...look, theme: t.id })}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg font-medium transition [&_svg]:size-3.5",
              large ? "h-10 text-[14px]" : "h-8 text-[12px]",
              look.theme === t.id ? "bg-panel-3 text-paper" : "text-fog hover:text-paper",
            )}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Accent colour" className="flex items-center gap-2 px-1">
        {ACCENTS.map((a) => (
          <button
            key={a.id}
            role="radio"
            aria-checked={look.accent === a.id}
            aria-label={a.label}
            title={a.label}
            onClick={() => setLook({ ...look, accent: a.id })}
            className={cn(
              "grid place-items-center rounded-full border-2 transition",
              large ? "size-9" : "size-7",
              look.accent === a.id ? "border-paper" : "border-transparent hover:border-line-2",
            )}
          >
            <span className={cn("rounded-full", large ? "size-6" : "size-[18px]")} style={{ background: a.dot }} />
          </button>
        ))}
        {large && <span className="ml-2 text-[13px] text-fog">{ACCENTS.find((a) => a.id === look.accent)?.label}</span>}
      </div>
    </div>
  );
}
