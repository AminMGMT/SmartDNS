import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { CornerDownLeft, Search, UserRound } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { api, type User } from "../lib/api";
import { bytes } from "../lib/format";
import { cn, StatusBadge } from "./ui";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  /** Extra words to match, like "logout" for "Sign out". */
  keywords?: string;
  run: () => void;
  group: "Go to" | "Create" | "Account";
}

/** Opens with Ctrl/⌘ K (or "/" outside a text field). */
export function usePaletteHotkey(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        open();
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

export function Palette({ open, onOpenChange, commands }: { open: boolean; onOpenChange: (o: boolean) => void; commands: Command[] }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      setQ("");
      setIndex(0);
    }
  }, [open]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);

  const users = useQuery({
    queryKey: ["palette-users", debounced],
    queryFn: () => api.get<{ users: User[] }>(`/api/users?search=${encodeURIComponent(debounced)}&limit=6&sort=online`),
    enabled: open && debounced.length >= 2,
    staleTime: 10_000,
  });

  const matches = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const cmds = needle ? commands.filter((c) => `${c.label} ${c.keywords ?? ""} ${c.group}`.toLowerCase().includes(needle)) : commands;
    const people: Command[] = (users.data?.users ?? []).map((u) => ({
      id: `user-${u.id}`,
      label: u.username,
      hint: u.data_limit ? `${bytes(u.used_bytes)} of ${bytes(u.data_limit)}` : bytes(u.used_bytes),
      icon: <UserRound />,
      group: "Go to" as const,
      run: () => navigate(`/users?open=${u.id}`),
      keywords: u.status,
    }));
    return { cmds, people, all: [...people, ...cmds] };
  }, [q, commands, users.data, navigate]);

  useEffect(() => setIndex(0), [q, users.data]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (c?: Command) => {
    if (!c) return;
    onOpenChange(false);
    c.run();
  };

  const groups: [string, Command[]][] = [];
  if (matches.people.length) groups.push(["Users", matches.people]);
  for (const g of ["Go to", "Create", "Account"] as const) {
    const items = matches.cmds.filter((c) => c.group === g);
    if (items.length) groups.push([g, items]);
  }
  let n = -1;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
            </Dialog.Overlay>
            <div className="fixed inset-x-0 top-[12vh] z-50 flex justify-center px-3">
              <Dialog.Content asChild forceMount aria-describedby={undefined}>
                <motion.div
                  className="flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-[20px] border border-line-2 bg-panel shadow-2xl outline-none"
                  initial={{ opacity: 0, y: -8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.98 }}
                  transition={{ type: "spring", stiffness: 480, damping: 36 }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setIndex((i) => Math.min(matches.all.length - 1, i + 1));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setIndex((i) => Math.max(0, i - 1));
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      run(matches.all[index]);
                    }
                  }}
                >
                  <Dialog.Title className="sr-only">Jump to</Dialog.Title>
                  <div className="flex items-center gap-3 border-b border-line px-5">
                    <Search className="size-5 shrink-0 text-haze" />
                    <input
                      autoFocus
                      className="h-14 flex-1 bg-transparent text-[16px] text-paper outline-none placeholder:text-haze"
                      placeholder="Find a user, page or action"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      aria-label="Search"
                      role="combobox"
                      aria-expanded
                      aria-controls="palette-list"
                      aria-activedescendant={matches.all[index] ? `pal-${matches.all[index].id}` : undefined}
                    />
                    <kbd className="rounded-md border border-line-2 px-1.5 py-0.5 font-mono text-[10px] text-haze">ESC</kbd>
                  </div>
                  <div ref={listRef} id="palette-list" role="listbox" className="flex-1 overflow-y-auto p-2">
                    {groups.length === 0 && <p className="px-3 py-8 text-center text-[14px] text-fog">{users.isFetching ? "Searching…" : "Nothing matches."}</p>}
                    {groups.map(([title, items]) => (
                      <div key={title} className="mb-1">
                        <div className="label px-3 pt-2 pb-1.5">{title}</div>
                        {items.map((c) => {
                          n++;
                          const i = n;
                          const on = i === index;
                          const u = c.id.startsWith("user-") ? users.data?.users.find((x) => `user-${x.id}` === c.id) : undefined;
                          return (
                            <button
                              key={c.id}
                              id={`pal-${c.id}`}
                              role="option"
                              aria-selected={on}
                              data-i={i}
                              onMouseMove={() => setIndex(i)}
                              onClick={() => run(c)}
                              className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors", on ? "bg-panel-3" : "")}
                            >
                              <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-panel-2 [&>svg]:size-4", on ? "text-proxy" : "text-fog")}>{c.icon}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[14px]">{c.label}</span>
                                {c.hint && <span className="block truncate text-[12px] text-haze">{c.hint}</span>}
                              </span>
                              {u && <StatusBadge status={u.status} />}
                              {on && <CornerDownLeft className="size-4 text-haze" />}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-4 border-t border-line px-5 py-2.5 text-[11px] text-haze max-sm:hidden">
                    <span>
                      <kbd className="font-mono">↑↓</kbd> move
                    </span>
                    <span>
                      <kbd className="font-mono">↵</kbd> open
                    </span>
                    <span className="ml-auto">
                      <kbd className="font-mono">/</kbd> or <kbd className="font-mono">Ctrl K</kbd> from anywhere
                    </span>
                  </div>
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
