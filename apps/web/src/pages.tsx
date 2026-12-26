import type { ReactNode } from "react";
import { signInErrorMessage } from "./sign-in-errors";

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <div
        aria-hidden="true"
        className="grid size-10 place-items-center rounded-xl bg-accent font-bold text-on-accent"
      >
        D
      </div>
      <span className="text-lg font-semibold tracking-wide">DEVMIRROR</span>
    </div>
  );
}

export function CenteredPage({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-canvas px-6 py-16 text-ink sm:px-10">
      <section className="mx-auto flex max-w-md flex-col gap-10">
        <header>
          <Brand />
        </header>
        <div className="rounded-3xl border border-line bg-surface p-8 shadow-sm">{children}</div>
      </section>
    </main>
  );
}

const linkClass =
  "block rounded-xl border border-line-strong/60 bg-canvas px-4 py-3 text-center font-medium hover:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/**
 * Plain links: sign-in is a full-page navigation to the API, which answers
 * with a redirect to the provider. The ?error= value is only mapped to a
 * fixed message (sign-in-errors.ts); it is never rendered.
 */
export function SignInPage({ search }: { search: string }) {
  const message = signInErrorMessage(new URLSearchParams(search).get("error"));

  return (
    <CenteredPage>
      <h1 className="text-2xl font-semibold">Sign in to DevMirror</h1>
      {message !== undefined && (
        <p className="mt-4 rounded-xl border border-danger bg-surface p-3 text-sm" role="alert">
          {message}
        </p>
      )}
      <div className="mt-8 flex flex-col gap-3">
        <a className={linkClass} href="/api/v1/auth/google">
          Sign in with Google
        </a>
        <a className={linkClass} href="/api/v1/auth/github">
          Sign in with GitHub
        </a>
      </div>
    </CenteredPage>
  );
}

export function NotConfiguredPage() {
  return (
    <CenteredPage>
      <h1 className="text-2xl font-semibold">Sign-in is not configured</h1>
      <p className="mt-4 text-muted">
        The server administrator has not finished setting up sign-in for this DevMirror instance.
      </p>
    </CenteredPage>
  );
}

export function LoadingPage({ text = "Checking your sign-in..." }: { text?: string }) {
  return (
    <CenteredPage>
      <p aria-live="polite" role="status">
        {text}
      </p>
    </CenteredPage>
  );
}

export function UnavailablePage({ onRetry }: { onRetry: () => void }) {
  return (
    <CenteredPage>
      <h1 className="text-2xl font-semibold">DevMirror is unavailable</h1>
      <p className="mt-4 text-muted" role="alert">
        Could not check your sign-in. Check that the API service is running.
      </p>
      <button
        className="mt-6 rounded-xl border border-line-strong/60 px-4 py-2 font-medium hover:border-accent"
        onClick={onRetry}
        type="button"
      >
        Try again
      </button>
    </CenteredPage>
  );
}

export function AppHeader({
  displayName,
  onSignOut,
  signOutFailed,
  compact = false,
}: {
  displayName: string;
  onSignOut: () => void;
  signOutFailed: boolean;
  /** For a page with a header of its own: only the account. */
  compact?: boolean;
}) {
  const Frame = compact ? "div" : "header";

  return (
    <Frame className="flex flex-wrap items-center justify-between gap-4">
      {!compact && <Brand />}
      <div className="flex items-center gap-4">
        {signOutFailed && (
          <span className="text-sm text-danger" role="alert">
            Sign-out failed. Please try again.
          </span>
        )}
        <span className="text-sm text-muted" data-testid="display-name">
          {displayName}
        </span>
        <button
          className="rounded-xl border border-line-strong/60 px-3 py-1.5 text-sm font-medium hover:border-accent"
          onClick={onSignOut}
          type="button"
        >
          Sign out
        </button>
      </div>
    </Frame>
  );
}
