import { useEffect, useState } from "react";

/**
 * Hand-rolled client-side paths (no router dependency). The app knows "/",
 * "/sign-in" and "/map/<analysis ID>"; navigation uses the History API and a
 * custom event so every hook here re-renders.
 */

export const SIGN_IN_PATH = "/sign-in";
export const HOME_PATH = "/";

const NAVIGATION_EVENT = "devmirror:navigate";

export function currentPathname(): string {
  return window.location.pathname;
}

/** Changes the address bar without a page load. */
export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (path === window.location.pathname + window.location.search) {
    // Already there: another entry would only make Back seem to do nothing.
    return;
  }

  if (options.replace) {
    window.history.replaceState(null, "", path);
  } else {
    window.history.pushState(null, "", path);
  }

  window.dispatchEvent(new Event(NAVIGATION_EVENT));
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
