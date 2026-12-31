import { createContext, useContext, useSyncExternalStore } from "react";
import type { Side } from "./arrange";
import type { MapNode } from "./model";

/**
 * What is looked at on the map right now. It changes with every move of the mouse, so
 * it lives outside of React's tree: only the marks that change are drawn again.
 */
export interface Look {
  /** The box under the mouse or with the keyboard. */
  hovered: string | undefined;
  /** The boxes and lines that belong to what is looked at; undefined: to nothing. */
  near:
    | {
        boxes: ReadonlySet<string>;
        lines: ReadonlySet<string>;
        /** By box: what connects it with the selected one; without it, the lines say so. */
        notes?: ReadonlyMap<string, string>;
      }
    | undefined;
  /** Whether everything else steps back. */
  active: boolean;
  /** The names there is room for. */
  named: ReadonlySet<string>;
  /** Those of them that only have room at another side of their box. */
  moved: ReadonlyMap<string, Side>;
  /** By area: how far its name moves on the screen, so that the edge does not cut it. */
  nudged: ReadonlyMap<string, number>;
}

export function createLook() {
  let look: Look = {
    hovered: undefined,
    near: undefined,
    active: false,
    named: new Set(),
    moved: new Map(),
    nudged: new Map(),
  };
  const listeners = new Set<() => void>();

  return {
    get: () => look,
    set(change: Partial<Look>) {
      look = { ...look, ...change };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const LookContext = createContext(createLook());

/** One plain value of it; the component is drawn again only when that changes. */
export function useLook<T>(pick: (look: Look) => T): T {
  const store = useContext(LookContext);
  return useSyncExternalStore(store.subscribe, () => pick(store.get()));
}

/** What the marks of the map do. */
export const Actions = createContext<{
  onOpen: (node: MapNode) => void;
  onSource: (node: MapNode) => void;
  onLook: (key: string | undefined) => void;
}>({ onOpen: () => undefined, onSource: () => undefined, onLook: () => undefined });
