import { useEffect, useState } from "react";

/** Below this width there is no room for boxes and arrows: the list takes their place. */
export const MAP_MIN_WIDTH = "(min-width: 900px)";
/** Below this one, there is none for the tree. */
export const TREE_MIN_WIDTH = "(min-width: 1200px)";

/** Whether the window is like that now. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}
