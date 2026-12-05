import "@fontsource-variable/unbounded";
import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { applyLook } from "./lib/theme";

applyLook();

import * as Tooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Shell } from "./components/Shell";
import { ToastProvider } from "./components/ui";
import { SessionProvider } from "./lib/session";
import { Admins } from "./pages/Admins";
import { Login } from "./pages/Login";
import { Nodes } from "./pages/Nodes";
import { Overview } from "./pages/Overview";
import { PortalPage } from "./pages/Portal";
import { Routing } from "./pages/Routing";
import { SettingsPage } from "./pages/Settings";
import { Statistics } from "./pages/Statistics";
import { Templates } from "./pages/Templates";
import { Users } from "./pages/Users";

const qc = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: 1 } },
});

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center">
      <span className="size-2 animate-pulse-dot rounded-full bg-proxy" />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <MotionConfig reducedMotion="user">
        <Tooltip.Provider>
          <ToastProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/sub/:token" element={<PortalPage />} />
                <Route
                  path="*"
                  element={
                    <SessionProvider>
                      {(me, loading) =>
                        loading ? (
                          <Splash />
                        ) : (
                          <Routes>
                            <Route path="/login" element={me ? <Navigate to="/" replace /> : <Login />} />
                            <Route element={me ? <Shell /> : <Navigate to="/login" replace />}>
                              <Route index element={<Overview />} />
                              <Route path="users" element={<Users />} />
                              <Route path="templates" element={me?.is_sudo ? <Templates /> : <Navigate to="/" replace />} />
                              <Route path="statistics" element={<Statistics />} />
                              <Route path="nodes" element={me?.is_sudo ? <Nodes /> : <Navigate to="/" replace />} />
                              <Route path="routing" element={me?.is_sudo ? <Routing /> : <Navigate to="/" replace />} />
                              <Route path="admins" element={me?.is_sudo ? <Admins /> : <Navigate to="/" replace />} />
                              <Route path="settings" element={<SettingsPage />} />
                              <Route path="*" element={<Navigate to="/" replace />} />
                            </Route>
                          </Routes>
                        )
                      }
                    </SessionProvider>
                  }
                />
              </Routes>
            </BrowserRouter>
          </ToastProvider>
        </Tooltip.Provider>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
);
