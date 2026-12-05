import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import clsx from "clsx";
import { Check, Copy, Loader2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import type { Action, UserStatus } from "../lib/api";

export const cn = clsx;

// ---------- buttons ----------

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: "sm" | "md";
  loading?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-full font-semibold transition",
        "disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]",
        size === "md" ? "h-10 px-4 text-[14px]" : "h-8 px-3 text-[13px]",
        variant === "primary" && "bg-proxy text-ink hover:bg-[#d4fa6a] shadow-[0_0_0_1px_rgb(198_242_78/0.4),0_8px_30px_-8px_rgb(198_242_78/0.5)]",
        variant === "secondary" && "border border-line bg-panel-2 text-paper hover:border-line-2 hover:bg-panel-3",
        variant === "ghost" && "text-fog hover:bg-panel-2 hover:text-paper",
        variant === "danger" && "border border-block/30 bg-block/10 text-block hover:bg-block/20",
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        {...rest}
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-full text-fog transition hover:bg-panel-3 hover:text-paper",
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

// ---------- surfaces ----------

export function Card({
  className,
  children,
  delay = 0,
  ...rest
}: { className?: string; children: ReactNode; delay?: number } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn("card animate-rise", className)} style={{ animationDelay: `${delay}ms`, ...rest.style }}>
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  eyebrow,
  actions,
  className,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <div className="min-w-0">
        {eyebrow && <div className="label mb-1">{eyebrow}</div>}
        <h2 className="truncate text-[16px] font-semibold tracking-tight">{title}</h2>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-[22px] font-medium tracking-tight md:text-[26px]">{title}</h1>
        {sub && <p className="mt-1 text-[13px] text-fog">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// ---------- badges ----------

const STATUS: Record<UserStatus, { label: string; cls: string; dot: string }> = {
  active: { label: "Active", cls: "text-proxy bg-proxy/10 border-proxy/25", dot: "bg-proxy" },
  on_hold: { label: "On hold", cls: "text-violet bg-violet/10 border-violet/25", dot: "bg-violet" },
  limited: { label: "Limited", cls: "text-amber bg-amber/10 border-amber/25", dot: "bg-amber" },
  expired: { label: "Expired", cls: "text-block bg-block/10 border-block/25", dot: "bg-block" },
  disabled: { label: "Disabled", cls: "text-fog bg-panel-3 border-line-2", dot: "bg-haze" },
};

export function StatusBadge({ status }: { status: UserStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider", s.cls)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

export const statusMeta = STATUS;

export const ACTION_META: Record<Action | "rewrite" | "off", { label: string; text: string; bg: string; ring: string }> = {
  proxy: { label: "Proxy", text: "text-proxy", bg: "bg-proxy", ring: "border-proxy/30 bg-proxy/10" },
  direct: { label: "Direct", text: "text-direct", bg: "bg-direct", ring: "border-direct/30 bg-direct/10" },
  block: { label: "Block", text: "text-block", bg: "bg-block", ring: "border-block/30 bg-block/10" },
  rewrite: { label: "Rewrite", text: "text-violet", bg: "bg-violet", ring: "border-violet/30 bg-violet/10" },
  off: { label: "Off", text: "text-fog", bg: "bg-haze", ring: "border-line-2 bg-panel-3" },
};

export function ActionBadge({ action }: { action: keyof typeof ACTION_META }) {
  const m = ACTION_META[action];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider", m.ring, m.text)}>
      {m.label}
    </span>
  );
}

// ---------- form ----------

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (id: string) => ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-[13px] font-semibold text-paper/90">
        {label}
      </label>
      {children(id)}
      {error ? <p className="text-[12px] text-block">{error}</p> : hint ? <p className="text-[12px] leading-snug text-haze">{hint}</p> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "md",
  className,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; activeClass?: string }[];
  size?: "sm" | "md";
  className?: string;
  label?: string;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-full border border-line bg-panel-2 p-1", className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative rounded-full font-mono font-medium uppercase tracking-wider transition-colors",
              size === "md" ? "h-7 px-3 text-[10.5px]" : "h-6 px-2.5 text-[10px]",
              active ? (o.activeClass ?? "text-ink") : "text-fog hover:text-paper",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                className={cn("absolute inset-0 rounded-full", o.activeClass ? "bg-panel-3 ring-1 ring-current/30" : "bg-paper")}
                transition={{ type: "spring", stiffness: 500, damping: 38 }}
              />
            )}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn("relative h-6 w-10 shrink-0 rounded-full border transition-colors", checked ? "border-proxy/50 bg-proxy/20" : "border-line-2 bg-panel-3")}
    >
      <motion.span
        className={cn("absolute top-[3px] size-4 rounded-full", checked ? "bg-proxy" : "bg-fog")}
        animate={{ left: checked ? 19 : 3 }}
        transition={{ type: "spring", stiffness: 600, damping: 35 }}
      />
    </button>
  );
}

export function UsageBar({ used, limit, className }: { used: number; limit: number | null; className?: string }) {
  const p = limit ? Math.min(1, used / limit) : null;
  const color = p == null ? "bg-direct/70" : p >= 1 ? "bg-block" : p >= 0.85 ? "bg-amber" : "bg-proxy";
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-panel-3", className)}>
      <motion.div
        className={cn("h-full rounded-full", color)}
        initial={{ width: 0 }}
        animate={{ width: p == null ? (used > 0 ? "100%" : "0%") : `${Math.max(p * 100, used > 0 ? 2 : 0)}%` }}
        transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
        style={p == null ? { opacity: 0.25 } : undefined}
      />
    </div>
  );
}

// ---------- overlays ----------

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              onOpenAutoFocus={(e) => {
                // Focus the panel itself, so the close button's tooltip does not pop up on open.
                e.preventDefault();
                (e.currentTarget as HTMLElement | null)?.focus();
              }}
            >
              <motion.div
                tabIndex={-1}
                className={cn(
                  "fixed z-50 flex flex-col border-line bg-panel shadow-2xl outline-none",
                  "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-[28px] border-t",
                  "md:inset-y-3 md:right-3 md:left-auto md:bottom-3 md:max-h-none md:rounded-[20px] md:border",
                  wide ? "md:w-[640px]" : "md:w-[520px]",
                )}
                initial={{ opacity: 0, y: 40, x: 0 }}
                animate={{ opacity: 1, y: 0, x: 0 }}
                exit={{ opacity: 0, y: 40 }}
                transition={{ type: "spring", stiffness: 380, damping: 36 }}
              >
                <div className="flex items-start justify-between gap-4 border-b border-line px-5 pt-5 pb-4">
                  <div className="min-w-0">
                    <Dialog.Title className="truncate font-display text-[18px] font-medium tracking-tight">{title}</Dialog.Title>
                    {description ? (
                      <Dialog.Description className="mt-1 text-[13px] text-fog">{description}</Dialog.Description>
                    ) : (
                      <Dialog.Description className="sr-only">Details</Dialog.Description>
                    )}
                  </div>
                  <Dialog.Close asChild>
                    <IconButton label="Close">
                      <X className="size-4" />
                    </IconButton>
                  </Dialog.Close>
                </div>
                <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
                {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">{footer}</div>}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
            </Dialog.Overlay>
            <div className="fixed inset-0 z-50 grid place-items-center p-4">
              <Dialog.Content asChild forceMount>
                <motion.div
                  className="w-full max-w-md rounded-[20px] border border-line bg-panel p-5 shadow-2xl outline-none"
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32 }}
                >
                  <Dialog.Title className="font-display text-[17px] font-medium tracking-tight">{title}</Dialog.Title>
                  <Dialog.Description asChild>
                    <div className="mt-2.5 text-[14px] leading-relaxed text-fog">{children}</div>
                  </Dialog.Description>
                  {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

export function Menu({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-50 min-w-44 rounded-xl border border-line-2 bg-panel-2 p-1 shadow-2xl animate-rise"
          style={{ animationDuration: "0.18s" }}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MenuItem({
  onSelect,
  icon,
  children,
  danger,
}: {
  onSelect: () => void;
  icon?: ReactNode;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none transition",
        danger ? "text-block data-[highlighted]:bg-block/10" : "text-paper data-[highlighted]:bg-panel-3",
      )}
    >
      <span className="text-fog [&>svg]:size-4">{icon}</span>
      {children}
    </DropdownMenu.Item>
  );
}

export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root delayDuration={300}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} className="z-50 rounded-lg border border-line-2 bg-panel-3 px-2.5 py-1 text-[12px] text-paper shadow-xl">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

// ---------- feedback ----------

type Toast = { id: number; text: string; tone: "ok" | "error" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, tone }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[max(5.5rem,env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              className={cn(
                "pointer-events-auto flex items-center gap-2.5 rounded-full border bg-panel-2/95 px-4 py-2.5 text-[14px] shadow-2xl backdrop-blur",
                t.tone === "ok" ? "border-proxy/30" : "border-block/40",
              )}
            >
              <span className={cn("size-2 rounded-full", t.tone === "ok" ? "bg-proxy" : "bg-block")} />
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

export function CopyButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={done ? "Copied" : label}
      className={className}
      onClick={async () => {
        await navigator.clipboard?.writeText(value).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? <Check className="size-4 text-proxy" /> : <Copy className="size-4" />}
    </IconButton>
  );
}

export function Empty({ icon, title, body, action }: { icon: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-4 grid size-14 place-items-center rounded-2xl border border-line bg-panel-2 text-fog [&>svg]:size-6">{icon}</div>
      <p className="text-[16px] font-semibold">{title}</p>
      {body && <p className="mt-1.5 max-w-sm text-[14px] text-fog">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xl bg-panel-3/70", className)} />;
}
