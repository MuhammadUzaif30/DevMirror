import { useEffect, useState } from "react";

/**
 * Hand-rolled client-side paths (no router dependency). The app knows two
 * paths, "/" and "/sign-in"; navigation uses the History API and a custom
 * event so every usePathname() hook re-renders.
 */

export const SIGN_IN_PATH = "/sign-in";
export const HOME_PATH = "/";

const NAVIGATION_EVENT = "devmirror:navigate";

export function currentPathname(): string {
  return window.location.pathname;
}

/** Changes the address bar without a page load. */
export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (options.replace) {
    window.history.replaceState(null, "", path);
  } else {
    window.history.pushState(null, "", path);
  }

  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

export function usePathname(): string {
  const [pathname, setPathname] = useState(currentPathname);

  useEffect(() => {
    const update = () => setPathname(currentPathname());

    window.addEventListener("popstate", update);
    window.addEventListener(NAVIGATION_EVENT, update);

    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAVIGATION_EVENT, update);
    };
  }, []);

  return pathname;
}
