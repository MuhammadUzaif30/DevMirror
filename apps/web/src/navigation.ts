import { useEffect, useState } from "react";

/**
 * Hand-rolled client-side paths (no router dependency). The app knows "/",
 * "/sign-in", "/project/<analysis ID>" and "/map/<analysis ID>"; navigation uses the History API and a
 * custom event so every hook here re-renders.
 */

export const SIGN_IN_PATH = "/sign-in";
export const HOME_PATH = "/";

const NAVIGATION_EVENT = "devmirror:navigate";

export function currentPathname(): string {
  return window.location.pathname;
}

/** The state of an entry that only opened something over the page of the entry before it. */
const OVERLAY = "devmirror:overlay";

export interface NavigateOptions {
  replace?: boolean;
  /** Opens something over this page, so that closing it is going back. */
  overlay?: boolean;
}

/** Changes the address bar without a page load. */
export function navigate(path: string, options: NavigateOptions = {}): void {
  if (path === window.location.pathname + window.location.search) {
    // Already there: another entry would only make Back seem to do nothing.
    return;
  }

  if (options.replace) {
    window.history.replaceState(window.history.state, "", path);
  } else {
    window.history.pushState(options.overlay ? OVERLAY : null, "", path);
  }

  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

let closing = false;

/**
 * Closes what was opened over the page: back to the entry before it, or, if it was
 * opened by its address, to the given path. Neither leaves an entry that Back would
 * open again.
 */
export function closeOverlay(path: string): void {
  if (window.history.state !== OVERLAY) {
    navigate(path, { replace: true });
  } else if (!closing) {
    // Going back takes a moment: a second Escape must not go back twice.
    closing = true;
    window.addEventListener("popstate", () => (closing = false), { once: true });
    window.history.back();
  }
}

/** Follows a part of the address through every navigation, Back and Forward. */
function useAddress(read: () => string): string {
  const [value, setValue] = useState(read);

  useEffect(() => {
    const update = () => setValue(read());

    window.addEventListener("popstate", update);
    window.addEventListener(NAVIGATION_EVENT, update);

    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAVIGATION_EVENT, update);
    };
  }, [read]);

  return value;
}

const currentSearch = () => window.location.search;

export const usePathname = () => useAddress(currentPathname);
export const useSearch = () => useAddress(currentSearch);
