import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { QueryField } from "../components/QueryField";
import { Logo } from "../components/Shell";
import { Button, Field } from "../components/ui";
import { api, auth, ApiError, type Me } from "../lib/api";

const ROUTES = [
  { color: "bg-proxy", label: "Proxy", text: "Through the node relay" },
  { color: "bg-direct", label: "Direct", text: "Answered by the upstream" },
  { color: "bg-block", label: "Block", text: "Stopped at the resolver" },
];

export function Login() {
  const qc = useQueryClient();
  const setup = useQuery({ queryKey: ["setup"], queryFn: () => api.get<{ needed: boolean }>("/api/setup"), staleTime: Infinity });
  const firstRun = setup.data?.needed === true;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [askCode, setAskCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let r: { access_token: string };
      if (firstRun) {
        if (password.length < 8) throw new Error("Use at least 8 characters.");
        if (password !== again) throw new Error("The two passwords differ.");
        r = await api.post("/api/setup", { username: username.trim(), password });
      } else {
        r = await api.post("/api/admin/token", { username, password, code: askCode ? code : undefined });
      }
      auth.set(r.access_token);
      qc.setQueryData(["me"], await api.get<Me>("/api/admin"));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && /code/i.test(err.message)) {
        setError(askCode ? "That code is wrong. Codes change every 30 seconds." : null);
        setAskCode(true);
        setCode("");
      } else {
        setError(err instanceof ApiError && err.status === 401 ? "Wrong username or password." : (err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.15fr_1fr]">
      {/* visual */}
      <div className="relative flex min-h-[300px] flex-col overflow-hidden border-b border-line p-6 sm:p-10 lg:min-h-0 lg:border-r lg:border-b-0">
        <div className="pointer-events-none absolute -top-40 -left-40 size-[520px] rounded-full bg-violet/15 blur-[120px]" />
        <div className="pointer-events-none absolute -right-20 bottom-0 size-[380px] rounded-full bg-direct/10 blur-[120px]" />
        <div className="relative">
          <Logo />
        </div>
        <QueryField qps={140} cacheRate={0.42} refusedRate={0.06} className="absolute inset-x-0 bottom-0 h-[62%] w-full lg:h-[46%]" />
        <div className="relative mt-[12vh] hidden max-w-md lg:block">
          <motion.h1
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
            className="font-display text-[44px] leading-[1.05] font-medium tracking-tight"
          >
            Per-domain DNS
            <br />
            for games and apps.
          </motion.h1>
          <div className="mt-8 flex flex-col gap-3">
            {ROUTES.map((r, i) => (
              <motion.div
                key={r.label}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.25 + i * 0.1 }}
                className="flex items-center gap-3 text-[14px]"
              >
                <span className={`size-2.5 rounded-full ${r.color}`} />
                <span className="w-14 font-mono text-[11px] tracking-wider text-paper uppercase">{r.label}</span>
                <span className="text-fog">{r.text}</span>
              </motion.div>
            ))}
          </div>
        </div>
      </div>

      {/* form */}
      <div className="flex items-center justify-center p-6 sm:p-10">
        <motion.form
          onSubmit={submit}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}
          className="w-full max-w-[380px]"
        >
          {askCode ? (
            <>
              <div className="grid size-12 place-items-center rounded-2xl border border-proxy/30 bg-proxy/10 text-proxy">
                <ShieldCheck className="size-6" />
              </div>
              <h2 className="mt-5 font-display text-[30px] font-medium tracking-tight">Enter your code</h2>
              <p className="mt-2 text-[14px] text-fog">Open your authenticator app and type the 6-digit code for SmartDNS.</p>
              <div className="mt-9 flex flex-col gap-5">
                <Field label="Code" error={error ?? undefined}>
                  {(id) => (
                    <input
                      id={id}
                      className="field text-center font-mono text-[22px] tracking-[0.5em]"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                      required
                    />
                  )}
                </Field>
                <Button variant="primary" type="submit" loading={busy} disabled={code.length !== 6} className="mt-2 w-full">
                  Verify and sign in
                </Button>
                <button
                  type="button"
                  className="flex items-center justify-center gap-1.5 text-[13px] text-fog hover:text-paper"
                  onClick={() => {
                    setAskCode(false);
                    setError(null);
                  }}
                >
                  <ArrowLeft className="size-3.5" /> Use another account
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="label">{firstRun ? "First run" : "Admin panel"}</div>
              <h2 className="mt-3 font-display text-[30px] font-medium tracking-tight">{firstRun ? "Create the owner account" : "Sign in"}</h2>
              <p className="mt-2 text-[14px] text-fog">
                {firstRun ? "This account can do everything: add nodes, routing and other admins." : "Use the account created on the panel server."}
              </p>
              <div className="mt-9 flex flex-col gap-5">
                <Field label="Username" hint={firstRun ? "Letters, digits, dot, dash and underscore." : undefined}>
                  {(id) => <input id={id} className="field" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required />}
                </Field>
                <Field label="Password" error={!firstRun ? (error ?? undefined) : undefined} hint={firstRun ? "At least 8 characters." : undefined}>
                  {(id) => (
                    <input
                      id={id}
                      type="password"
                      className="field"
                      autoComplete={firstRun ? "new-password" : "current-password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                  )}
                </Field>
                {firstRun && (
                  <Field label="Password again" error={error ?? undefined}>
                    {(id) => <input id={id} type="password" className="field" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />}
                  </Field>
                )}
                <Button variant="primary" type="submit" loading={busy} className="mt-2 w-full">
                  {firstRun ? "Create account and sign in" : "Sign in"}
                  {!busy && <ArrowRight className="size-4" />}
                </Button>
              </div>
              {!firstRun && (
                <p className="mt-8 text-[13px] leading-relaxed text-haze">
                  Lost access? Run <code className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12px] text-fog">smartdns-panel create-admin</code> on the server.
                </p>
              )}
            </>
          )}
        </motion.form>
      </div>
    </div>
  );
}
