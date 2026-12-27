import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";

/** Near: only while the pointer is there. Held: until somebody closes it. */
type Is = "closed" | "near" | "held";

/** When each of them rises: one after the other, that is the wave. */
const LATE = ["0s", "0.13s", "0.26s"];
/** Long enough to read what they are. Who only passes opens nothing. */
const REST_MS = 450;

/** Three dots at the end of the header. They open what is needed less often. */
export function Menu({ children }: { children: (close: () => void) => ReactNode }) {
  const [is, setIs] = useState<Is>("closed");
  /** A new one has none of its lists open. */
  const [visit, setVisit] = useState(0);
  const root = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const isByKey = useRef(false);
  const id = useId();

  const close = () => {
    setIs("closed");
    setVisit((before) => before + 1);
  };

  // Whatever was going to happen belongs to how it was before.
  useEffect(() => () => window.clearTimeout(timer.current), [is]);

  useEffect(() => {
    if (is !== "held") return;
    if (isByKey.current) panel.current?.querySelector<HTMLElement>("button:enabled")?.focus();
    isByKey.current = false;
    const onDown = ({ target }: Event) => {
      if (root.current?.contains(target as Node)) return;
      setIs("closed");
      setVisit((before) => before + 1);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [is]);

  return (
    <nav
      aria-label="Menu"
      className="dp-menu"
      data-is={is}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (is === "held" && relatedTarget && !currentTarget.contains(relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || is === "closed") return;
        event.stopPropagation();
        close();
        button.current?.focus();
      }}
      onPointerEnter={({ pointerType, buttons }) => {
        window.clearTimeout(timer.current);
        if (pointerType !== "mouse" || is !== "closed" || buttons > 0) return;
        timer.current = window.setTimeout(() => setIs("near"), REST_MS);
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer.current);
        // A short way around a corner does not close it.
        if (is === "near") timer.current = window.setTimeout(close, 280);
      }}
      ref={root}
    >
      <button
        aria-controls={id}
        aria-expanded={is !== "closed"}
        aria-label="Menu"
        className="dp-dots"
        onClick={({ detail }) => {
          window.clearTimeout(timer.current);
          if (is === "held") return close();
          isByKey.current = detail === 0;
          setIs("held");
        }}
        ref={button}
        type="button"
      >
        {LATE.map((late) => (
          <i key={late} style={{ "--late": late } as CSSProperties} />
        ))}
      </button>
      <span aria-hidden="true" className="dp-tip">
        Menu
      </span>
      <div className="dp-menu-panel" id={id} key={visit} ref={panel}>
        {children(close)}
      </div>
    </nav>
  );
}
