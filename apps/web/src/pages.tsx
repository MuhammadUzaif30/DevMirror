import type { ReactNode } from "react";
import { signInErrorMessage } from "./sign-in-errors";

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <div
        aria-hidden="true"
        className="grid size-10 place-items-center rounded-xl bg-cyan-400 font-bold text-slate-950"
      >
        D
      </div>
      <span className="text-lg font-semibold tracking-wide">DEVMIRROR</span>
    </div>
  );
}

export function CenteredPage({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-slate-950 px-6 py-16 text-slate-100 sm:px-10">
      <section className="mx-auto flex max-w-md flex-col gap-10">
        <header>
          <Brand />
        </header>
        <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-8 shadow-2xl">
          {children}
        </div>
      </section>
    </main>
  );
}

const linkClass =
  "block rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-medium hover:border-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400";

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
        <p
          className="mt-4 rounded-xl border border-rose-800 bg-rose-950/60 p-3 text-sm"
          role="alert"
        >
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
      <p className="mt-4 text-slate-300">
        The server administrator has not finished setting up sign-in for this DevMirror instance.
      </p>
    </CenteredPage>
  );
}

export function LoadingPage() {
  return (
    <CenteredPage>
      <p aria-live="polite" role="status">
        Checking your sign-in...
      </p>
    </CenteredPage>
  );
}

export function UnavailablePage({ onRetry }: { onRetry: () => void }) {
  return (
    <CenteredPage>
      <h1 className="text-2xl font-semibold">DevMirror is unavailable</h1>
      <p className="mt-4 text-slate-300" role="alert">
        Could not check your sign-in. Check that the API service is running.
      </p>
      <button
        className="mt-6 rounded-xl border border-slate-700 px-4 py-2 font-medium hover:border-cyan-400"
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
}: {
  displayName: string;
  onSignOut: () => void;
  signOutFailed: boolean;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <Brand />
      <div className="flex items-center gap-4">
        {signOutFailed && (
          <span className="text-sm text-rose-300" role="alert">
            Sign-out failed. Please try again.
          </span>
        )}
        <span className="text-sm text-slate-300" data-testid="display-name">
          {displayName}
        </span>
        <button
          className="rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium hover:border-cyan-400"
          onClick={onSignOut}
          type="button"
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
