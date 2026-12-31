import { type ReactNode, useEffect, useId, useRef, useState } from "react";

/** Three dots in the corner of a card: what is needed less often. */
export function CardMenu({
  name,
  children,
}: {
  name: string;
  children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const isByKey = useRef(false);
  const id = useId();

  const entries = () => [
    ...(panel.current?.querySelectorAll<HTMLElement>("a, button:enabled") ?? []),
  ];
  useEffect(() => {
    if (!isOpen) return;
    if (isByKey.current) entries()[0]?.focus();
    isByKey.current = false;
    const onDown = ({ target }: Event) => {
      if (!root.current?.contains(target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [isOpen]);

  return (
    <nav
      aria-label={`More for ${name}`}
      className="dl-menu"
      onBlur={({ currentTarget, relatedTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={(event) => {
        if (!isOpen) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          setIsOpen(false);
          button.current?.focus();
          return;
        }
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const all = entries();
        const at = all.indexOf(document.activeElement as HTMLElement);
        all.at(at === -1 ? (step === 1 ? 0 : -1) : (at + step) % all.length)?.focus();
      }}
      ref={root}
    >
      <button
        aria-controls={id}
        aria-expanded={isOpen}
        aria-label={`More for ${name}`}
        className="dl-dots"
        onClick={({ detail }) => {
          isByKey.current = detail === 0;
          setIsOpen(!isOpen);
        }}
        ref={button}
        type="button"
      >
        <i />
        <i />
        <i />
      </button>
      {isOpen && (
        <div className="dl-menu-panel" id={id} ref={panel}>
          {children(() => setIsOpen(false))}
        </div>
      )}
    </nav>
  );
}
