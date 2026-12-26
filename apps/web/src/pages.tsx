import type { ReactNode } from "react";
import { Constellation } from "./Constellation";
import { signInErrorMessage } from "./sign-in-errors";

function Brand() {
  return (
    <span className="flex items-center gap-2.5 text-[15px] font-semibold">
      <svg aria-hidden="true" className="size-6" viewBox="0 0 24 24">
        <path
          className="fill-none stroke-ink"
          d="M12 12 4.5 6M12 12l8-4M12 12l3 8"
          strokeLinecap="round"
          strokeWidth="1.5"
        />
        <circle className="fill-ink" cx="12" cy="12" r="4.5" />
        <circle className="hue-blue fill-(--hue)" cx="4.5" cy="6" r="2.5" />
        <circle className="hue-gold fill-(--hue)" cx="20" cy="8" r="2.5" />
        <circle className="hue-coral fill-(--hue)" cx="15" cy="20" r="2.5" />
      </svg>
      DevMirror
    </span>
  );
}

/** A page with one thing to say, next to the drawing. */
export function CenteredPage({
  children,
  hasDrawing = true,
}: {
  children: ReactNode;
  /** Not on a page that is gone in a moment. */
  hasDrawing?: boolean;
}) {
  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-canvas px-6 py-6 text-ink sm:px-8">
      {hasDrawing && (
        <Constellation className="mx-auto mt-6 h-[38vh] w-full max-w-xl lg:absolute lg:top-1/2 lg:left-[40%] lg:mt-0 lg:h-[92vh] lg:w-[62vw] lg:max-w-none lg:-translate-y-1/2" />
      )}
      <header className="absolute top-6 left-6 sm:left-8">
        <Brand />
      </header>
      <section
        className={`relative mx-auto flex w-full max-w-sm flex-col justify-center py-8 lg:mx-0 lg:ml-[7vw] lg:flex-1 ${hasDrawing ? "" : "flex-1"}`}
      >
        {children}
      </section>
    </main>
  );
}

const headingClass = "text-[34px] leading-[1.15] font-semibold tracking-[-0.02em] text-balance";
const linkClass =
  "flex items-center justify-between rounded-full border border-line-strong bg-surface px-5 py-3 font-medium outline-none hover:border-accent hover:bg-accent hover:text-on-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas";

const Arrow = () => (
  <svg aria-hidden="true" className="size-4" fill="none" stroke="currentColor" viewBox="0 0 16 16">
    <path d="M3 8h10M9 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
  </svg>
);

/**
 * Plain links: sign-in is a full-page navigation to the API, which answers
 * with a redirect to the provider. The ?error= value is only mapped to a
 * fixed message (sign-in-errors.ts); it is never rendered.
 */
export function SignInPage({ search }: { search: string }) {
  const message = signInErrorMessage(new URLSearchParams(search).get("error"));

  return (
    <CenteredPage>
      <h1 className={headingClass}>Sign in to DevMirror</h1>
      <p className="mt-3 text-muted">
        See how a public repository fits together: its folders, its files, and what uses what.
      </p>
      {message !== undefined && (
        <p className="mt-4 rounded-xl border border-danger bg-surface p-3 text-sm" role="alert">
          {message}
        </p>
      )}
      <div className="mt-8 flex flex-col gap-3">
        <a className={linkClass} href="/api/v1/auth/google">
          Sign in with Google
          <Arrow />
        </a>
        <a className={linkClass} href="/api/v1/auth/github">
          Sign in with GitHub
          <Arrow />
        </a>
      </div>
    </CenteredPage>
  );
}

export function NotConfiguredPage() {
  return (
    <CenteredPage>
      <h1 className={headingClass}>Sign-in is not configured</h1>
      <p className="mt-4 text-muted">
        The server administrator has not finished setting up sign-in for this DevMirror instance.
      </p>
    </CenteredPage>
  );
}

export function LoadingPage({ text = "Checking your sign-in..." }: { text?: string }) {
  return (
    <CenteredPage hasDrawing={false}>
      <p aria-live="polite" className="text-muted" role="status">
        {text}
      </p>
    </CenteredPage>
  );
}

export function UnavailablePage({ onRetry }: { onRetry: () => void }) {
  return (
    <CenteredPage>
      <h1 className={headingClass}>DevMirror is unavailable</h1>
      <p className="mt-4 text-muted" role="alert">
        Could not check your sign-in. Check that the API service is running.
      </p>
      <button
        className="mt-6 self-start rounded-full border border-line-strong px-5 py-2 font-medium outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent"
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
    <Frame className="relative flex flex-wrap items-center justify-between gap-4">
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
          className="rounded-full border border-line-strong px-4 py-1.5 text-sm font-medium outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent"
          onClick={onSignOut}
          type="button"
        >
          Sign out
        </button>
      </div>
    </Frame>
  );
}
