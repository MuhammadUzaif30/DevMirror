import { useCallback, useEffect, useState } from "react";
import { type MeResult, UNAUTHENTICATED_EVENT, fetchMe, signOut } from "./api";
import { Home } from "./Home";
import { HOME_PATH, SIGN_IN_PATH, currentPathname, navigate, usePathname } from "./navigation";
import { AppHeader, LoadingPage, NotConfiguredPage, SignInPage, UnavailablePage } from "./pages";

type AuthState = { kind: "loading" } | MeResult;

/**
 * On load the app asks GET /api/v1/auth/me (the document itself never needs
 * the session cookie): 200 shows the app, 401 goes to /sign-in, 503 shows
 * the "not configured" page.
 */
export function App() {
  const pathname = usePathname();
  const [auth, setAuth] = useState<AuthState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [signOutFailed, setSignOutFailed] = useState(false);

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
    if (auth.kind === "signed-out" && pathname !== SIGN_IN_PATH) {
      navigate(SIGN_IN_PATH, { replace: true });
    } else if (auth.kind === "signed-in" && pathname !== HOME_PATH) {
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
    case "signed-in":
      return (
        <Home
          header={
            <AppHeader
              displayName={auth.user.displayName}
              onSignOut={() => void handleSignOut()}
              signOutFailed={signOutFailed}
            />
          }
        />
      );
  }
}
