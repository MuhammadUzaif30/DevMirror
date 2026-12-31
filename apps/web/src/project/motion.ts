/** Leaves fast and arrives softly. */
export const SOFT = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Moves something once, on top of its styles. Nothing happens for who wants no motion. */
export function move(
  element: Element | null | undefined,
  frames: Keyframe[],
  duration: number,
  easing = SOFT,
): Animation | undefined {
  // Some browsers, and the tests, have no animations.
  if (!element || typeof element.animate !== "function") return undefined;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
  return element.animate(frames, { duration, easing });
}

/** The parts slide like neighbors in one row: the old one leaves where the new one does not come from. */
export function slide(
  row: HTMLElement,
  from: HTMLElement | null,
  to: HTMLElement | null,
  way: 1 | -1,
): () => void {
  const moves = [
    move(to, [{ transform: `translateX(${way * 100}%)` }, { transform: "none" }], 480),
    move(from, [{ transform: "none" }, { transform: `translateX(${way * -100}%)` }], 480),
  ];
  const [arriving] = moves;
  if (!arriving || !from) return () => undefined;
  row.dataset.moving = "";
  // Still seen, but no longer in use.
  from.dataset.leaving = "";
  from.inert = true;
  const end = () => {
    delete row.dataset.moving;
    delete from.dataset.leaving;
    from.inert = false;
    for (const one of moves) one?.cancel();
  };
  arriving.onfinish = end;
  return end;
}
