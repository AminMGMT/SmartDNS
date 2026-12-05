import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { api, auth, type HealthSettings, type Me, type Node } from "./api";
import type { Health } from "../components/charts";

const Ctx = createContext<Me | null>(null);

export function SessionProvider({ children }: { children: (me: Me | null, loading: boolean) => ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => api.get<Me>("/api/admin"),
    enabled: !!auth.token,
    retry: false,
  });
  useEffect(() => {
    const out = () => {
      qc.clear();
      navigate("/login", { replace: true });
    };
    window.addEventListener("smartdns:logout", out);
    return () => window.removeEventListener("smartdns:logout", out);
  }, [qc, navigate]);
  const value = auth.token ? (me.data ?? null) : null;
  return <Ctx.Provider value={value}>{children(value, !!auth.token && me.isLoading)}</Ctx.Provider>;
}

export function useMe(): Me {
  const me = useContext(Ctx);
  if (!me) throw new Error("useMe outside a session");
  return me;
}

/** Whether the signed-in admin may take an action (sudo admins may take all). */
export function useCan() {
  const me = useMe();
  return (perm: string) => me.is_sudo || me.permissions?.[perm] !== false;
}

export function logout() {
  auth.clear();
  window.dispatchEvent(new Event("smartdns:logout"));
}

export function nodeHealth(n: Node, slowMs = 800): Health {
  if (n.disabled) return "off";
  if (n.status === "error") return "down";
  if (n.status !== "connected") return "slow";
  return (n.stats.latency_ms ?? 0) > slowMs ? "slow" : "healthy";
}

/** The "slow" latency from the health settings (sudo only; 800 ms otherwise). */
export function useSlowMs(): number {
  const me = useMe();
  const q = useQuery({
    queryKey: ["health-settings"],
    queryFn: () => api.get<HealthSettings>("/api/settings/health"),
    enabled: me.is_sudo,
    staleTime: 60_000,
  });
  return q.data?.slow_ms ?? 800;
}
