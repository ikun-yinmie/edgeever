import { lazy, Suspense, useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, Route, Routes, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ReleaseUpdateNotice } from "@/components/ReleaseUpdateNotice";
import { PwaInstallProvider } from "@/components/PwaInstallContext";
import { PwaIosPrompt } from "@/components/PwaIosPrompt";
import { Button } from "@/components/ui/button";
import { LoadingSurface } from "@/components/ui/LoadingSurface";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  api,
  ApiRequestError,
  cacheDesktopSession,
  clearCachedDesktopSession,
  getConfiguredDesktopApiBaseUrl,
  getCachedDesktopSession,
  resolveLoginClientKind,
  saveDesktopApiBaseUrl,
  selectActiveDesktopApiBaseUrl,
} from "@/lib/api";
import { lazyWithChunkRetry } from "@/lib/lazy-retry";
import { classifyLoginError, getConflictDomain, getLoginProblemMessageKey, type SessionPlatformConflict } from "@/lib/login-error";
import { ADMIN_CONSOLE_PATH, EVERNOTE_MIGRATION_PATH } from "@/lib/routes";
import { isBrowserOffline } from "@/lib/network-status";
import { getSiteDisplayName, refreshSiteBranding, useSiteBranding } from "@/lib/site-branding";
import type { AuthSession } from "@edgeever/shared";

const EvernoteImportGuidePane = lazy(() =>
  import("@/components/EvernoteImportGuidePane").then((module) => ({ default: module.EvernoteImportGuidePane }))
);
const LoginScreen = lazy(() => import("@/components/LoginScreen").then((module) => ({ default: module.LoginScreen })));
const RegisterScreen = lazy(() => import("@/components/RegisterScreen").then((module) => ({ default: module.RegisterScreen })));
const WorkspaceApp = lazy(() => import("@/components/WorkspaceApp").then((module) => ({ default: module.WorkspaceApp })));
const PublicSharePage = lazyWithChunkRetry("PublicSharePage", () =>
  import("@/components/PublicSharePage").then((module) => ({ default: module.PublicSharePage }))
);
const PublicLinkedSharePage = lazyWithChunkRetry("PublicLinkedSharePage", () =>
  import("@/components/PublicSharePage").then((module) => ({ default: module.PublicLinkedSharePage }))
);
const AdminConsolePane = lazy(() => import("@/components/AdminConsolePane").then((module) => ({ default: module.AdminConsolePane })));

const AuthLoadingScreen = ({ title, detail }: { title?: string; detail?: string }) => {
  const branding = useSiteBranding();
  const { t } = useTranslation();
  const [slowNetwork, setSlowNetwork] = useState(false);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const slowTimer = window.setTimeout(() => setSlowNetwork(true), 10000);
    const stalledTimer = window.setTimeout(() => setStalled(true), 30000);
    return () => {
      window.clearTimeout(slowTimer);
      window.clearTimeout(stalledTimer);
    };
  }, []);

  return (
    <LoadingSurface
      className="h-[100dvh]"
      variant="startup"
      label={t("appLoading.waiting")}
      title={title ?? getSiteDisplayName(branding)}
      detail={detail ?? (slowNetwork ? t("appLoading.slowNetwork") : t("appLoading.waiting"))}
      action={stalled ? (
        <Button className="mt-4" size="sm" variant="outline" onClick={() => window.location.reload()}>
          {t("appLoading.reload")}
        </Button>
      ) : undefined}
    />
  );
};

const EvernoteMigrationRoute = () => {
  const navigate = useNavigate();

  return (
    <Suspense fallback={<AuthLoadingScreen />}>
      <EvernoteImportGuidePane
        onClose={() => {
          if (window.opener) {
            window.close();
            return;
          }

          navigate("/");
        }}
      />
    </Suspense>
  );
};

const AuthEntryScreen = ({
  desktopBridgeAvailable,
  instanceUrl,
  loginError,
  loginPending,
  onLogin,
}: {
  desktopBridgeAvailable: boolean;
  instanceUrl?: string;
  loginError: { message: string; diagnosticCode: string; rayId?: string; conflict?: SessionPlatformConflict } | null;
  loginPending: boolean;
  onLogin: (payload: { instanceUrl?: string; username: string; password: string; revokeConflictSessionId?: string }) => void;
}) => {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [registrationConfig, setRegistrationConfig] = useState<{ enabled: boolean; codeRequired: boolean; inviteRequired: boolean } | null>(null);

  useEffect(() => {
    if (mode !== "login" || registrationConfig) return;
    let active = true;
    api
      .getRegistrationConfig()
      .then((data) => {
        if (active) setRegistrationConfig(data.registration);
      })
      .catch(() => {
        if (active) setRegistrationConfig({ enabled: false, codeRequired: false, inviteRequired: false });
      });
    return () => {
      active = false;
    };
  }, [mode, registrationConfig]);

  if (mode === "register") {
    return (
      <RegisterScreen
        codeRequired={registrationConfig?.codeRequired ?? false}
        inviteRequired={registrationConfig?.inviteRequired ?? false}
        onBackToLogin={() => setMode("login")}
        onSuccess={() => {
          setMode("login");
          setRegistrationConfig(null);
        }}
      />
    );
  }

  return (
    <LoginScreen
      error={loginError}
      instanceUrl={instanceUrl}
      isSubmitting={loginPending}
      onRegister={registrationConfig?.enabled && !desktopBridgeAvailable ? () => setMode("register") : undefined}
      onSubmit={onLogin}
    />
  );
};

const SESSION_REQUEST_TIMEOUT_MS = 15000;

class SessionRequestTimeoutError extends Error {
  constructor() {
    super("session request timed out");
    this.name = "SessionRequestTimeoutError";
  }
}

/**
 * A session request that never reached the API says nothing about whether the
 * session is still valid. Treat tunnel/gateway failures like an outage so the
 * cached session keeps working instead of forcing a re-login.
 */
const isServerUnreachableError = (error: unknown) => {
  if (error instanceof SessionRequestTimeoutError) return true;
  if (isBrowserOffline()) return true;
  if (error instanceof ApiRequestError) return error.status === 0 || error.status >= 500;
  return error instanceof TypeError || error instanceof SyntaxError;
};

const getSessionWithTimeout = async (): Promise<AuthSession> => {
  let timer: number | undefined;
  try {
    return await Promise.race([
      api.getSession(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(new SessionRequestTimeoutError()),
          SESSION_REQUEST_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
};

const AuthenticatedWorkspace = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const desktopBridge = window.edgeeverDesktop;
  const [desktopScopeReady, setDesktopScopeReady] = useState(() => !desktopBridge?.isAvailable);
  const [desktopScopeError, setDesktopScopeError] = useState<Error | null>(null);
  const [desktopScopeAttempt, setDesktopScopeAttempt] = useState(0);
  const configuredDesktopApiBaseUrl = getConfiguredDesktopApiBaseUrl();

  const sessionQuery = useQuery({
    queryKey: ["auth", "session"],
    queryFn: async () => {
      try {
        const session = await getSessionWithTimeout();
        await cacheDesktopSession(session);
        return session;
      } catch (error) {
        const cached = getCachedDesktopSession();
        if (cached?.authenticated && isServerUnreachableError(error)) {
          return cached;
        }
        throw error;
      }
    },
    enabled: !desktopBridge?.isAvailable || Boolean(configuredDesktopApiBaseUrl),
    retry: false,
  });

  const desktopAccountId = sessionQuery.data?.authenticated ? sessionQuery.data.user?.id ?? null : null;

  useEffect(() => {
    if (!desktopBridge?.isAvailable || sessionQuery.isLoading) return;
    let active = true;
    setDesktopScopeReady(false);
    setDesktopScopeError(null);
    void desktopBridge.setAccountScope(desktopAccountId).then(
      () => {
        if (active) setDesktopScopeReady(true);
      },
      (error) => {
        console.error("Failed to switch desktop account scope", error);
        if (active) setDesktopScopeError(error instanceof Error ? error : new Error(String(error)));
      },
    );
    return () => {
      active = false;
    };
  }, [desktopAccountId, desktopBridge, desktopScopeAttempt, sessionQuery.isLoading]);

  const loginMutation = useMutation({
    mutationFn: async (payload: { instanceUrl?: string; instanceActiveUrl?: string; username: string; password: string; revokeConflictSessionId?: string }) => {
      if (desktopBridge?.isAvailable && payload.instanceUrl !== undefined) {
        await saveDesktopApiBaseUrl(payload.instanceUrl);
      }
      if (desktopBridge?.isAvailable && payload.instanceActiveUrl) {
        await selectActiveDesktopApiBaseUrl(payload.instanceActiveUrl);
      }
      const session = await api.login({
        username: payload.username,
        password: payload.password,
        ...(payload.revokeConflictSessionId ? { revokeConflictSessionId: payload.revokeConflictSessionId } : {}),
      });
      await cacheDesktopSession(session);
      return session;
    },
    onSuccess: (session) => {
      queryClient.clear();
      queryClient.setQueryData(["auth", "session"], session);
      navigate("/", { replace: true });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      clearCachedDesktopSession();
      queryClient.clear();
      queryClient.setQueryData<AuthSession>(["auth", "session"], {
        authRequired: true,
        authenticated: false,
        demoMode: sessionQuery.data?.demoMode ?? false,
        user: null,
      });
      navigate("/", { replace: true });
    },
  });

  useEffect(() => {
    const handleUnauthorized = () => {
      const current = queryClient.getQueryData<AuthSession>(["auth", "session"]);
      clearCachedDesktopSession();
      queryClient.clear();
      queryClient.setQueryData<AuthSession>(["auth", "session"], {
        authRequired: current?.authRequired ?? true,
        authenticated: false,
        demoMode: current?.demoMode ?? false,
        user: null,
      });
    };

    window.addEventListener("edgeever:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("edgeever:unauthorized", handleUnauthorized);
  }, [queryClient]);

  if (sessionQuery.isLoading) {
    return desktopBridge?.isAvailable
      ? <AuthLoadingScreen title={t("login.desktopStarting")} detail={t("login.desktopStartingDescription")} />
      : <AuthLoadingScreen />;
  }

  const session = sessionQuery.data;
  const problem = loginMutation.error
    ? classifyLoginError(loginMutation.error, "login")
    : sessionQuery.error
      ? classifyLoginError(sessionQuery.error, "session")
      : null;
  const conflict = problem?.kind === "sessionPlatformConflict" ? problem.conflict : undefined;
  const conflictDomain = conflict ? getConflictDomain(conflict) : null;
  const loginError = problem
    ? {
        message: t(
          getLoginProblemMessageKey(problem),
          problem.kind === "terminalIpConflict"
            ? { terminal: t(`loginDevices.terminal_${resolveLoginClientKind()}`) }
            : problem.kind === "sessionPlatformConflict"
              ? { domain: conflictDomain ?? t("login.revokeConflictUnknownDomain") }
              : "status" in problem
                ? { status: problem.status }
                : undefined,
        ),
        diagnosticCode: problem.diagnosticCode,
        rayId: problem.rayId,
        ...(conflict ? { conflict } : {}),
      }
    : null;

  if (desktopBridge?.isAvailable && !desktopScopeReady) {
    if (desktopScopeError) {
      return (
        <main className="flex h-[100dvh] items-center justify-center bg-slate-50 px-4 text-slate-900">
          <section className="w-full max-w-md rounded-xl border border-rose-200 bg-card p-6 shadow-sm">
            <p className="text-sm leading-6 text-rose-800">{t("login.desktopScopeUnavailable")}</p>
            <Button className="mt-4" variant="outline" onClick={() => setDesktopScopeAttempt((value) => value + 1)}>
              {t("login.desktopScopeRetry")}
            </Button>
          </section>
        </main>
      );
    }
    return <AuthLoadingScreen title={t("login.desktopPreparingData")} detail={t("login.desktopPreparingDataDescription")} />;
  }

  if (!session?.authenticated) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <AuthEntryScreen
          desktopBridgeAvailable={Boolean(desktopBridge?.isAvailable)}
          instanceUrl={desktopBridge?.isAvailable ? configuredDesktopApiBaseUrl : undefined}
          loginError={loginError}
          loginPending={loginMutation.isPending}
          onLogin={(payload) => loginMutation.mutate(payload)}
        />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<AuthLoadingScreen />}>
      <WorkspaceApp
        authRequired={session.authRequired}
        demoMode={session.demoMode}
        isLoggingOut={logoutMutation.isPending}
        user={session.user}
        onLogout={() => logoutMutation.mutate()}
      />
    </Suspense>
  );
};

const AdminConsoleRoute = () => {
  const queryClient = useQueryClient();
  const sessionQuery = useQuery({
    queryKey: ["auth", "session"],
    queryFn: () => api.getSession(),
    retry: false,
  });

  if (sessionQuery.isLoading) return <AuthLoadingScreen />;
  const session = sessionQuery.data;
  if (!session?.authenticated || !session.user) return <Navigate to="/" replace />;

  return (
    <Suspense fallback={<AuthLoadingScreen />}>
      <AdminConsolePane user={session.user} />
    </Suspense>
  );
};

export const App = () => {
  useEffect(() => {
    const bridge = window.edgeeverDesktop;
    const baseUrl = getConfiguredDesktopApiBaseUrl();
    if (bridge?.isAvailable && baseUrl) void bridge.setApiBaseUrl(baseUrl);
  }, []);

  useEffect(() => {
    void refreshSiteBranding();
  }, []);

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <PwaInstallProvider>
        <Routes>
          <Route path="/share/:token" element={<><Suspense fallback={<AuthLoadingScreen />}><PublicSharePage /></Suspense><ReleaseUpdateNotice surface="share" /></>} />
          <Route path="/share/:token/linked/:memoId" element={<><Suspense fallback={<AuthLoadingScreen />}><PublicLinkedSharePage /></Suspense><ReleaseUpdateNotice surface="share" /></>} />
          <Route path={EVERNOTE_MIGRATION_PATH} element={<EvernoteMigrationRoute />} />
          <Route path="/" element={<AuthenticatedWorkspace />} />
          <Route path={ADMIN_CONSOLE_PATH} element={<AdminConsoleRoute />} />
          <Route path="/settings" element={<AuthenticatedWorkspace />} />
          <Route path="/plugins" element={<AuthenticatedWorkspace />} />
          <Route path="/plugins/:pluginId" element={<AuthenticatedWorkspace />} />
          <Route path="/templates" element={<AuthenticatedWorkspace />} />
          <Route path="/ai-prompts" element={<AuthenticatedWorkspace />} />
          <Route path="/execution-center" element={<AuthenticatedWorkspace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <PwaIosPrompt />
      </PwaInstallProvider>
    </TooltipProvider>
  );
};
