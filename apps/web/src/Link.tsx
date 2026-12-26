import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { type NavigateOptions, navigate } from "./navigation";

/** A link inside of the app: no page load, but a real address for a new tab or a bookmark. */
export function Link({
  to,
  how,
  onClick,
  ...rest
}: {
  to: string;
  /** Asked when the link is followed. */
  how?: () => NavigateOptions;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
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
          navigate(to, how?.());
        }
      }}
    />
  );
}
