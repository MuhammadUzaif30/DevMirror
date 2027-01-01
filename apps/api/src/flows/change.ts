import type { AffectedCode, AffectedFlow, ChangeCheckResponse } from "@devmirror/shared";
import type { FlowFact, RoleFact, RouteFact, Spot, UseFact } from "../scanner/facts.js";
import { flowTitle, type FileIds, type Identity, isSure } from "./present.js";
import { counted, readable } from "./words.js";

/** What could be affected by changing a file or one function in it. */

export const MAX_AFFECTED = 500;
const MAX_EXAMPLES = 5;

/** A flow with the functions it runs through. "" stands for the file as a whole. */
export interface FlowCode {
  key: string;
  title: string;
  /** `1`: only if the request goes to a route that is not certain. */
  code: readonly CodePart[];
}

export type CodePart = readonly [path: string, symbol: string, possible?: 1];

const FUNCTIONS: ReadonlySet<string> = new Set([
  "page",
  "shared_part",
  "component",
  "browser_function",
  "check",
  "controller",
  "service",
]);

/** The functions of a flow, and the models it uses. */
export function codeOfFlow(
  flow: Pick<FlowFact, "key" | "name" | "method" | "place" | "starts" | "targets">,
  routes: ReadonlyMap<string, Pick<RouteFact, "steps" | "endings" | "place">>,
  models: ReadonlyMap<string, Spot>,
): FlowCode {
  const seen = new Map<string, CodePart>();
  let isPossible = false;
  const add = (path: string | undefined, symbol: string) => {
    const key = `${path}\0${symbol}`;
    if (path !== undefined && !seen.has(key)) {
      seen.set(key, isPossible ? [path, symbol, 1] : [path, symbol]);
    }
  };
  add(flow.place[0], flow.name);

  for (const step of flow.starts.flatMap(({ steps }) => steps)) {
    add(step.place?.[0], step.name);
  }

  // What the browser does is certain in any case.
  isPossible = !isSure(flow);

  for (const { route: key } of flow.targets) {
    const route = key === null ? undefined : routes.get(key);

    for (const step of route?.steps ?? []) {
      if (FUNCTIONS.has(step.kind)) {
        add(step.place?.[0], step.name);
      } else if (step.kind === "database") {
        const model = step.name.slice(0, Math.max(step.name.lastIndexOf("."), 0));
        add(models.get(model)?.[0], model);
      }
    }

    // A route without a named function still lives in the file that registers it.
    add(route?.place[0], "");
  }

  return { key: flow.key, title: flowTitle(flow, routes), code: [...seen.values()] };
}

/** The code of a flow as it is stored: inside what one row may hold, whatever the names are. */
export function withinBytes(code: FlowCode["code"], max: number): FlowCode["code"] {
  let left = max;
  return code.filter((one) => (left -= Buffer.byteLength(JSON.stringify(one)) + 2) >= 0);
}

export interface ChangeFacts {
  uses: readonly UseFact[];
  roles: readonly RoleFact[];
  flows: readonly FlowCode[];
  untraced: number;
}

const keyOf = (path: string, symbol: string) => `${path}\0${symbol}`;
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

interface Reached {
  path: string;
  symbol: string;
  distance: number;
  /** The name of what it uses. */
  via: string;
}

/**
 * Walks from the changed code to everything that uses it, nearest first. Code
 * outside of functions runs when its file is loaded, so everything in that file
 * could be affected by it: `widen` follows that. Flows are matched without it,
 * because one route would otherwise stand for all routes of its file.
 */
function reach(
  facts: Pick<ChangeFacts, "uses">,
  path: string,
  symbol: string | null,
  widen: boolean,
): Map<string, Reached> {
  const users = new Map<string, UseFact["from"][]>();
  const inFile = new Map<string, Set<string>>();
  const know = ([file, name]: readonly [string, string]) => {
    const names = inFile.get(file) ?? new Set();
    names.add(name);
    inFile.set(file, names);
  };

  for (const { from, to } of facts.uses) {
    const key = keyOf(...to);
    const list = users.get(key) ?? [];
    list.push(from);
    users.set(key, list);
    know(from);
    know(to);
  }

  const reached = new Map<string, Reached>();
  const queue: Reached[] = [];
  const visit = (next: Reached) => {
    const key = keyOf(next.path, next.symbol);
    if (!reached.has(key)) {
      reached.set(key, next);
      queue.push(next);
    }
  };
  const all = (file: string, distance: number, via: string) => {
    for (const name of inFile.get(file) ?? []) {
      visit({ path: file, symbol: name, distance, via });
    }
  };

  visit({ path, symbol: symbol ?? "", distance: 0, via: "" });

  if (symbol === null) {
    all(path, 0, "");
  }

  for (let at = 0; at < queue.length; at += 1) {
    const { path: file, symbol: name, distance, via } = queue[at] as Reached;

    if (name === "" && widen && distance > 0) {
      all(file, distance, via);
    }

    for (const [from, user] of users.get(keyOf(file, name)) ?? []) {
      visit({ path: from, symbol: user, distance: distance + 1, via: name || fileName(file) });
    }
  }

  return reached;
}

export function presentChange(
  identity: Identity,
  target: { path: string; symbol: string | null },
  facts: ChangeFacts,
  fileId: FileIds,
): ChangeCheckResponse {
  const { path, symbol } = target;
  const roleOf = new Map(facts.roles.map((role) => [role.path, role.role]));
  const affected: AffectedCode[] = [];
  const tests: AffectedCode[] = [];
  const reachedFiles = new Set([path]);

  for (const code of reach(facts, path, symbol, true).values()) {
    const id = fileId(code.path);

    if (code.distance === 0 || id === undefined) {
      continue;
    }

    reachedFiles.add(code.path);
    const role = roleOf.get(code.path) ?? "other";
    (role === "test" ? tests : affected).push({
      fileId: id,
      path: code.path,
      symbol: code.symbol === "" ? null : code.symbol,
      role,
      distance: code.distance,
      sentence:
        code.distance === 1
          ? `It uses ${code.via} directly.`
          : `It uses ${code.via}, which could be affected.`,
    });
  }

  const run = reach(facts, path, symbol, false);
  const runBy = (flow: FlowCode, isPossible: boolean): AffectedFlow[] => {
    let nearest: { name: string; distance: number } | undefined;

    for (const [file, name, possible] of flow.code) {
      if ((possible === 1) !== isPossible) continue;
      const distance = file === path && symbol === null ? 0 : run.get(keyOf(file, name))?.distance;

      // A file as a whole only counts if it is the changed file itself.
      if (
        distance !== undefined &&
        (name !== "" || file === path) &&
        distance < (nearest?.distance ?? Infinity)
      ) {
        nearest = { name, distance };
      }
    }

    return nearest === undefined
      ? []
      : [
          {
            flowId: flow.key,
            title: flow.title,
            distance: nearest.distance,
            sentence: isPossible
              ? `Possibly: it is not certain that this request runs ${nearest.distance === 0 ? "the changed code" : nearest.name}.`
              : nearest.distance === 0
                ? "The changed code is a part of it."
                : `It runs ${nearest.name}, which could be affected.`,
          },
        ];
  };
  const inOrder = (all: AffectedFlow[]) =>
    all.sort((a, b) => a.distance - b.distance || (a.title < b.title ? -1 : 1));
  const flows = inOrder(facts.flows.flatMap((flow) => runBy(flow, false)));
  const sure = new Set(flows.map(({ flowId }) => flowId));
  // Not counted: only what is certain is a number.
  const possibleFlows = inOrder(
    facts.flows.filter(({ key }) => !sure.has(key)).flatMap((flow) => runBy(flow, true)),
  );

  const files = new Set(affected.map((code) => code.path));
  const safe = facts.roles.filter((role) => !reachedFiles.has(role.path));
  const important = safe.filter(({ role }) =>
    ["page", "controller", "service", "model"].includes(role),
  );
  const safeFlows = facts.flows.length - flows.length - possibleFlows.length;
  const what = symbol === null ? fileName(path) : readable(symbol) && symbol;
  const extra = tests.length === 0 ? "" : ` ${counted(tests.length, "test")} could notice it.`;

  return {
    ...identity,
    target: { fileId: fileId(path) ?? "", path, symbol },
    sentence:
      files.size === 0 && flows.length === 0
        ? `DevMirror found nothing else that could be affected by changing ${what}.${extra}`
        : `Changing ${what} could affect ${counted(files.size, "file")} and ${counted(flows.length, "flow")}.${extra}`,
    affected: affected.slice(0, MAX_AFFECTED),
    flows: flows.slice(0, MAX_AFFECTED),
    possibleFlows: possibleFlows.slice(0, MAX_AFFECTED),
    tests: tests.slice(0, MAX_AFFECTED),
    unaffected: {
      sentence: `DevMirror found no way from here to ${counted(safe.length, "other file")} and ${counted(safeFlows, "other flow")}.`,
      files: safe.length,
      flows: safeFlows,
      examples: (important.length > 0 ? important : safe)
        .slice(0, MAX_EXAMPLES)
        .map((role) => role.path),
    },
    untraced: {
      count: facts.untraced,
      sentence:
        facts.untraced === 0
          ? "Code that is only found by a name made up while the app runs would not be listed here."
          : `${counted(facts.untraced, "place")} in the code could not be followed, so more could be affected.`,
    },
    truncated: [affected, flows, possibleFlows, tests].some(({ length }) => length > MAX_AFFECTED),
  };
}
