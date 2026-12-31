import type { ReactNode } from "react";
import { Constellation } from "./Constellation";
import { Link } from "./Link";
import { HOME_PATH } from "./navigation";
import { signInErrorMessage } from "./sign-in-errors";
import "./project/project.css";
import "./list/list.css";
import "./home/home.css";

export function Brand() {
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
    <div className="dl-page dh-page dh-sign">
      {hasDrawing && <Constellation />}
      <header className="dl-bar">
        <Link aria-label="DevMirror, to the homepage" to={HOME_PATH}>
          <Brand />
        </Link>
      </header>
      <main>
        <section>{children}</section>
      </main>
    </div>
  );
}

const Arrow = () => (
  <svg aria-hidden="true" className="size-4" fill="none" stroke="currentColor" viewBox="0 0 16 16">
    <path d="M3 8h10M9 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
  </svg>
);

/** Only what the code does: ADR 0002 (signing in), 0004 and 0006 (what is stored), 0009 (AI). */
const FACTS = [
  {
    name: "Google",
    text: "DevMirror asks for your email address and the ID of your account. Nothing else.",
  },
  {
    name: "GitHub",
    text: "DevMirror reads your name or user name, the ID of your account and, if GitHub gives it, your email address. Then it gives back the key it used for that. It gets no access to your repositories.",
  },
  {
    name: "What it keeps",
    text: "These details, to know you again. No password, and no key to your account. A cookie keeps you signed in, for 24 hours at most.",
  },
  {
    name: "What it reads",
    text: "The files of public GitHub projects that you choose. It cannot change them. It keeps names, short texts and connections, not the files. If AI texts are turned on, parts of this public code go to an AI service.",
  },
];

/**
 * Plain links: sign-in is a full-page navigation to the API, which answers
 * with a redirect to the provider. The ?error= value is only mapped to a
 * fixed message (sign-in-errors.ts); it is never rendered.
 */
export function SignInPage({ search }: { search: string }) {
  const message = signInErrorMessage(new URLSearchParams(search).get("error"));

  return (
    <CenteredPage>
      <h1>Sign in to DevMirror</h1>
      <p>
        Signing in only tells DevMirror who you are. For now, only its owner can sign in. Every
        other account is turned away.
      </p>
      {message !== undefined && (
        <p className="dh-error" role="alert">
          {message}
        </p>
      )}
      <div className="dh-ways">
        <a href="/api/v1/auth/google">
          Sign in with Google
          <Arrow />
        </a>
        <a href="/api/v1/auth/github">
          Sign in with GitHub
          <Arrow />
        </a>
      </div>
      <dl className="dh-facts">
        {FACTS.map(({ name, text }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </CenteredPage>
  );
}

/** There is something to see without signing in, too. */
const ToExample = () => (
  <Link className="dp-button" to={HOME_PATH}>
    See the example project
  </Link>
);

export function NotConfiguredPage() {
  return (
    <CenteredPage>
      <h1>Sign-in is not configured</h1>
      <p>
        The server administrator has not finished setting up sign-in for this DevMirror instance.
      </p>
      <div className="dh-actions">
        <ToExample />
      </div>
    </CenteredPage>
  );
}

export function LoadingPage({ text = "Checking your sign-in..." }: { text?: string }) {
  return (
    <CenteredPage hasDrawing={false}>
      <p aria-live="polite" role="status">
        {text}
      </p>
    </CenteredPage>
  );
}

export function UnavailablePage({ onRetry }: { onRetry: () => void }) {
  return (
    <CenteredPage>
      <h1>DevMirror is unavailable</h1>
      <p role="alert">Could not check your sign-in. Check that the API service is running.</p>
      <div className="dh-actions">
        <button className="dp-button dp-strong" onClick={onRetry} type="button">
          Try again
        </button>
        <ToExample />
      </div>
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
    <header className="dl-bar">
      <Brand />
      <div>
        {signOutFailed && (
          <span className="text-danger" role="alert">
            Sign-out failed. Please try again.
          </span>
        )}
        <span data-testid="display-name">{displayName}</span>
        <button className="dp-button" onClick={onSignOut} type="button">
          Sign out
        </button>
      </div>
    </header>
  );
}
