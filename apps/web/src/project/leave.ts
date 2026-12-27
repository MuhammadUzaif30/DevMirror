/**
 * Something that is closed fades away, and is not simply gone. The page has let go of it already:
 * what is seen is a picture of it, that nobody can use or hear.
 */
export function leave(element: Element | null | undefined): void {
  if (!element?.parentElement || typeof element.animate !== "function") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const own = element as HTMLElement;
  const { offsetHeight, offsetLeft, offsetTop, offsetWidth } = own;
  const picture = own.cloneNode(true) as HTMLElement;
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  for (const one of [picture, ...picture.querySelectorAll("[id]")]) one.removeAttribute("id");
  Object.assign(picture.style, {
    position: "absolute",
    top: `${offsetTop}px`,
    left: `${offsetLeft}px`,
    width: `${offsetWidth}px`,
    height: `${offsetHeight}px`,
    margin: "0",
    pointerEvents: "none",
  });
  // What is inside has come in already: it does not come in again. A list stays where it was.
  const inside = own.querySelectorAll<HTMLElement>("*");
  const copies = [...picture.querySelectorAll<HTMLElement>("*")];
  for (const one of [picture, ...copies]) one.style.animation = "none";
  element.parentElement.append(picture);
  copies.forEach((copy, index) => {
    const scrolled = inside[index]?.scrollTop ?? 0;
    if (scrolled > 0) copy.scrollTop = scrolled;
  });
  const end = () => picture.remove();
  picture
    .animate(
      [
        { opacity: 1, scale: 1 },
        { opacity: 0, scale: 0.97 },
      ],
      {
        duration: 200,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
        fill: "forwards",
      },
    )
    .finished.then(end, end);
}
