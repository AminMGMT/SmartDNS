import { useQuery } from "@tanstack/react-query";
import { Check, Globe2 } from "lucide-react";
import { api, type NodeBrief } from "../lib/api";
import { flag } from "../lib/countries";
import { cn, Switch } from "./ui";

export function useServers(enabled = true) {
  return useQuery({ queryKey: ["nodes-brief"], queryFn: () => api.get<NodeBrief[]>("/api/nodes/brief"), enabled, staleTime: 30_000 });
}

/** "Every server" or a chosen set. `null` means every server, including ones added later. */
export function ServerPicker({
  value,
  onChange,
  allLabel = "Every server",
  allHint = "Includes servers you add later.",
  allowAll = true,
}: {
  value: number[] | null;
  onChange: (v: number[] | null) => void;
  allLabel?: string;
  allHint?: string;
  /** Off when a reseller's role limits their servers: they always pick. */
  allowAll?: boolean;
}) {
  const q = useServers();
  const servers = q.data ?? [];
  const all = value == null;
  const chosen = value ?? [];
  const toggle = (id: number) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  return (
    <div className="flex flex-col gap-2.5">
      {allowAll && (
        <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-line bg-panel-2 px-3.5 py-2.5">
          <span className="flex items-center gap-2.5">
            <Globe2 className="size-4 text-fog" />
            <span>
              <span className="block text-[14px]">{allLabel}</span>
              <span className="block text-[12px] text-haze">{allHint}</span>
            </span>
          </span>
          <Switch checked={all} onChange={(v) => onChange(v ? null : servers.filter((s) => !s.disabled).map((s) => s.id))} label={allLabel} />
        </label>
      )}
      {(!all || !allowAll) && (
        <div className="flex flex-wrap gap-1.5">
          {servers.map((s) => {
            const on = chosen.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(s.id)}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition",
                  on ? "border-proxy/50 bg-proxy/15 text-paper" : "border-line text-fog hover:text-paper",
                  s.disabled && "opacity-60",
                )}
              >
                {on ? <Check className="size-3.5 text-proxy" /> : <span className="text-[14px] leading-none">{flag(s.country) || "🌐"}</span>}
                {s.name}
                {s.disabled && <span className="text-[11px] text-haze">off</span>}
              </button>
            );
          })}
          {q.data && servers.length === 0 && <p className="text-[13px] text-haze">No servers yet.</p>}
        </div>
      )}
      {!all && chosen.length === 0 && <p className="text-[12px] text-amber">Pick at least one server.</p>}
    </div>
  );
}

/** Short text for a server list: "Every server", "🇩🇪 Frankfurt", "3 servers". */
export function serverSummary(ids: number[] | null, servers: NodeBrief[] | undefined): string {
  if (ids == null) return "Every server";
  if (ids.length === 0) return "No servers";
  const names = ids.map((id) => servers?.find((s) => s.id === id)).filter(Boolean) as NodeBrief[];
  if (names.length === 1) return `${flag(names[0].country)} ${names[0].name}`.trim();
  if (names.length <= 3) return names.map((n) => `${flag(n.country)} ${n.name}`.trim()).join(", ");
  return `${ids.length} servers`;
}
