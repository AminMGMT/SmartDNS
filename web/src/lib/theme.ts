import { useEffect, useState } from "react";

// Theme and accent, kept in localStorage and applied as attributes on <html>.

export type Theme = "dark" | "light" | "system";
export type Accent = "lime" | "sky" | "orchid";

const KEY = "smartdns.theme";

export interface Look {
  theme: Theme;
  accent: Accent;
}

export function getLook(): Look {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (v && typeof v === "object") return { theme: v.theme ?? "dark", accent: v.accent ?? "lime" };
  } catch {
    /* default */
  }
  return { theme: "dark", accent: "lime" };
}

function resolved(t: Theme): "dark" | "light" {
  if (t !== "system") return t;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function applyLook(l: Look = getLook()) {
  const root = document.documentElement;
  const t = resolved(l.theme);
  root.dataset.theme = t;
  root.dataset.accent = l.accent;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#F3F4F7" : "#0B0D12");
}

export function setLook(l: Look) {
  localStorage.setItem(KEY, JSON.stringify(l));
  applyLook(l);
  window.dispatchEvent(new Event("smartdns:look"));
}

window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => applyLook());

/** Current look, re-rendering when it changes anywhere in the app. */
export function useLook(): [Look, (l: Look) => void] {
  const [look, set] = useState(getLook);
  useEffect(() => {
    const on = () => set(getLook());
    window.addEventListener("smartdns:look", on);
    return () => window.removeEventListener("smartdns:look", on);
  }, []);
  return [look, setLook];
}
