import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { navigate } from "./navigation";

/** A link inside of the app: no page load, but a real address for a new tab or a bookmark. */
export function Link({
  to,
  onClick,
  ...rest
}: { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);

        if (
          !event.defaultPrevented &&
          event.button === 0 &&
          !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        ) {
          event.preventDefault();
          navigate(to);
        }
      }}
    />
  );
}
