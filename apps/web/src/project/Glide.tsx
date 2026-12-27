import { type ComponentProps, useLayoutEffect, useRef } from "react";

const CHOSEN = ':scope > [aria-selected="true"], :scope > [aria-pressed="true"]';

/**
 * Buttons of which one is chosen. The mark of the chosen one is a single thing that glides:
 * its front edge leaves first and the other one follows, so it stretches on the way.
 */
export function Glide({ children, ...props }: ComponentProps<"div">) {
  const root = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const left = useRef<number | undefined>(undefined);

  // After every render: the chosen button may be another one, or have other words.
  useLayoutEffect(() => {
    const row = root.current;
    const own = mark.current;
    if (!row || !own) return;
    const place = () => {
      const chosen = row.querySelector<HTMLElement>(CHOSEN);
      if (!chosen) return;
      const at = chosen.offsetLeft;
      const end = row.clientWidth - at - chosen.offsetWidth;
      if (left.current !== undefined && Math.abs(at - left.current) > 1) {
        own.dataset.way = at > left.current ? "on" : "back";
      }
      own.style.left = `${at}px`;
      own.style.right = `${end}px`;
      left.current = at;
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    // Another width, or the font has arrived: no way to go, so it does not glide.
    const observer = new ResizeObserver(() => {
      delete own.dataset.way;
      place();
    });
    let isFirst = true;
    const start = requestAnimationFrame(() => {
      if (isFirst) observer.observe(row);
      isFirst = false;
    });
    return () => {
      isFirst = false;
      cancelAnimationFrame(start);
      observer.disconnect();
    };
  });

  return (
    <div {...props} ref={root}>
      <span aria-hidden="true" className="dp-mark" ref={mark} />
      {children}
    </div>
  );
}
