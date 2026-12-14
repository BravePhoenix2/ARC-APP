"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PrivySessionContext, unconfiguredSession, usePrivySession, type PrivyLoginOptions, type PrivySession } from "@/hooks/usePrivySession";
import { privyAppId, PRIVY_SETUP_MESSAGE } from "@/lib/privyClient";
import { AppAccessGate } from "@/components/AppEntry";

type WalletRuntime = ComponentType<{ children: ReactNode }>;

/** Resume a home-page action after its explicitly requested SDK has loaded. */
function ResumeLogin({ request, onHandled }: { request: PrivyLoginOptions | null; onHandled: () => void }) {
  const { ready, authenticated, login } = usePrivySession();
  useEffect(() => {
    if (!request || !ready) return;
    onHandled();
    if (!authenticated) login(request);
  }, [authenticated, login, onHandled, ready, request]);
  return null;
}

/** The public landing page never needs the wallet SDK just to render. */
export default function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const needsWallets = pathname !== "/";
  const [queryClient] = useState(() => new QueryClient());
  const [Runtime, setRuntime] = useState<WalletRuntime | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loginRequest, setLoginRequest] = useState<PrivyLoginOptions | null>(null);
  const pendingImport = useRef<Promise<void> | null>(null);
  const loadWallets = useCallback(() => {
    if (!privyAppId) { setError(PRIVY_SETUP_MESSAGE); return; }
    if (pendingImport.current) return;
    setError(null);
    setLoading(true);
    pendingImport.current = import("./wallet-providers").then((module) => setRuntime(() => module.default)).catch(() => {
      pendingImport.current = null;
      setError("Sign-in could not load. Check your connection and try again.");
    }).finally(() => setLoading(false));
  }, []);
  const requestLogin = useCallback((options?: PrivyLoginOptions) => {
    setLoginRequest(options ?? {});
    loadWallets();
  }, [loadWallets]);
  const clearLoginRequest = useCallback(() => setLoginRequest(null), []);

  useEffect(() => {
    if (!needsWallets) return;
    setLoginRequest(null);
    if (!Runtime) loadWallets();
  }, [Runtime, loadWallets, needsWallets]);

  const waiting = !error && (needsWallets || loading);
  const loadingSession: PrivySession = {
    ...unconfiguredSession,
    configured: Boolean(privyAppId),
    ready: !waiting,
    isLoading: waiting,
    authenticationState: waiting ? "loading" : "signed-out",
    error,
    login: requestLogin,
    connectWallet: requestLogin,
  };

  return <QueryClientProvider client={queryClient}>
    {Runtime ? <Runtime>{children}<ResumeLogin request={needsWallets ? null : loginRequest} onHandled={clearLoginRequest} /></Runtime> : <PrivySessionContext.Provider value={loadingSession}>
      <AppAccessGate>{children}</AppAccessGate>
    </PrivySessionContext.Provider>}
  </QueryClientProvider>;
}
