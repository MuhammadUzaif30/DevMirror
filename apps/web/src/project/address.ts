import type { View } from "./journey";

/** What is open is in the address, so that a reload, Back and a bookmark find it again. */

export const TABS = ["overview", "flow", "change"] as const;
export type Tab = (typeof TABS)[number];

export interface FlowAddress {
  flow: string | undefined;
  start: string | undefined;
  target: string | undefined;
  ending: string | undefined;
  /** "What if this fails?": the step. */
  failing: string | undefined;
  view: View;
  /** From 0. In the address from 1, as people count. */
  step: number;
}

export interface ChangeAddress {
  path: string | undefined;
  symbol: string | undefined;
}

export function tabOf(search: string): Tab {
  const tab = new URLSearchParams(search).get("tab");
  return TABS.find((one) => one === tab) ?? "overview";
}

const read = (search: string) => {
  const params = new URLSearchParams(search);
  return (name: string) => params.get(name) ?? undefined;
};

export function flowAddress(search: string): FlowAddress {
  const get = read(search);
  const step = Number(get("step"));
  return {
    flow: get("flow"),
    start: get("start"),
    target: get("target"),
    ending: get("ending"),
    failing: get("fails"),
    view: get("view") === "detailed" ? "detailed" : "simple",
    step: Number.isInteger(step) && step > 0 ? step - 1 : 0,
  };
}

export function changeAddress(search: string): ChangeAddress {
  const get = read(search);
  return { path: get("path"), symbol: get("symbol") };
}

const write = (all: Record<string, string | undefined>) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(all)) if (value !== undefined) params.set(name, value);
  return `?${params.toString()}`;
};

export const flowSearch = ({ failing, flow, step, view, ...rest }: FlowAddress) =>
  write({
    tab: "flow",
    flow,
    ...(flow === undefined
      ? {}
      : { ...rest, fails: failing, view, step: step > 0 ? String(step + 1) : undefined }),
  });

export const changeSearch = ({ path, symbol }: ChangeAddress) =>
  write({ tab: "change", path, symbol });
