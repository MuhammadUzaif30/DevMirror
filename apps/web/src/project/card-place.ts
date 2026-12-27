import { clamp } from "./layout";

interface Size {
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

/** To the edges of the map. */
export const EDGE = 8;
/** All of the card stays on the map. */
export const inside = ({ x, y }: Point, card: Size, map: Size): Point => ({
  x: clamp(x, EDGE, Math.max(EDGE, map.width - card.width - EDGE)),
  y: clamp(y, EDGE, Math.max(EDGE, map.height - card.height - EDGE)),
});

/** So wide is the card. The map stands beside it. */
export const cardWidth = (map: number) => Math.round(clamp(map * 0.27, 290, 380));
