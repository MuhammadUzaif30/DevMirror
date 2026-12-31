import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { type MeResult, UNAUTHENTICATED_EVENT, fetchMe, signOut } from "./api";
import { Home } from "./Home";
import { HomePage } from "./home/HomePage";
import { HOME_PATH, SIGN_IN_PATH, currentPathname, navigate, usePathname } from "./navigation";
import { mapRunId } from "./map/address";
import { projectRunId } from "./project/address";
import { AppHeader, LoadingPage, NotConfiguredPage, SignInPage, UnavailablePage } from "./pages";

/** React Flow and the layout are loaded with the first map only. */
const MapPage = lazy(() => import("./map/MapPage"));
const AnalysisPage = lazy(() => import("./project/AnalysisPage"));

type AuthState = { kind: "loading" } | MeResult;

/**
 * On load the app asks GET /api/v1/auth/me (the document itself never needs
 * the session cookie): 200 shows the app, 401 goes to /sign-in, 503 shows
 * the "not configured" page. At "/" there is a page for everybody who is not
 * signed in: it waits for no answer, and shows none of these messages. They are
 * at /sign-in, for somebody who wants to sign in.
 */
export function App() {
  const pathname = usePathname();
  const [auth, setAuth] = useState<AuthState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [lastPath, setLastPath] = useState(pathname);

  // The homepage says nothing about a failure. Whoever goes on to sign in gets a new answer, not
  // the old one.
  if (pathname !== lastPath) {
    setLastPath(pathname);
    if (auth.kind === "error" && lastPath === HOME_PATH) {
      setAuth({ kind: "loading" });
      setAttempt((value) => value + 1);
    }
  }

  useEffect(() => {
    const controller = new AbortController();

    fetchMe(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setAuth(result);
        }
      },
      () => {
        // Aborted (unmount or StrictMode's second run): nothing to do.
      },
    );

    return () => controller.abort();
  }, [attempt]);

  // Any 401 from any API call means the session is gone.
  useEffect(() => {
    const onUnauthenticated = () => setAuth({ kind: "signed-out" });

    window.addEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated);

    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated);
  }, []);

  // Keep the address in step with the sign-in state.
  useEffect(() => {
    if (auth.kind === "signed-out" && pathname !== SIGN_IN_PATH && pathname !== HOME_PATH) {
      navigate(SIGN_IN_PATH, { replace: true });
    } else if (
      auth.kind === "signed-in" &&
      pathname !== HOME_PATH &&
      !mapRunId(pathname) &&
      !projectRunId(pathname)
    ) {
      navigate(HOME_PATH, { replace: true });
    }
  }, [auth.kind, pathname]);

  const handleSignOut = useCallback(async () => {
    setSignOutFailed(false);

    if (await signOut()) {
      setAuth({ kind: "signed-out" });

      if (currentPathname() !== SIGN_IN_PATH) {
        navigate(SIGN_IN_PATH);
      }
    } else {
      setSignOutFailed(true);
    }
  }, []);

  if (auth.kind !== "signed-in" && pathname === HOME_PATH) {
    return <HomePage isAsking={auth.kind === "loading"} />;
  }

  switch (auth.kind) {
    case "loading":
      return <LoadingPage />;
    case "not-configured":
      return <NotConfiguredPage />;
    case "error":
      return (
        <UnavailablePage
          onRetry={() => {
            setAuth({ kind: "loading" });
            setAttempt((value) => value + 1);
          }}
        />
      );
    case "signed-out":
      return <SignInPage search={pathname === SIGN_IN_PATH ? window.location.search : ""} />;
    case "signed-in": {
      const account = {
        displayName: auth.user.displayName,
        onSignOut: () => void handleSignOut(),
        signOutFailed,
      };
      const runId = mapRunId(pathname);
      const projectId = projectRunId(pathname);

      if (projectId !== undefined) {
        return (
          <Suspense fallback={<LoadingPage text="Loading the project..." />}>
            <AnalysisPage account={account} key={projectId} runId={projectId} />
          </Suspense>
        );
      }

      return runId === undefined ? (
        <Home header={<AppHeader {...account} />} />
      ) : (
        <Suspense fallback={<LoadingPage text="Loading the map..." />}>
          <MapPage account={account} key={runId} runId={runId} />
        </Suspense>
      );
    }
  }
}
