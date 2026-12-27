import { type Code, K, childrenOf } from "./code.js";
import type { Spot } from "./facts.js";
import type { FileLinks } from "./links.js";
import { HOLE } from "./values.js";

/**
 * Requests that are written in the code, found without following anything. Those
 * that no page starts are still shown, with the gap "start_unknown".
 */

export interface Request {
  method: string;
  url: string;
  name: string;
  place: Spot;
}

const VERBS = /^(get|post|put|patch|delete|head|options)$/;

/** Names at the top of a file that hold `axios.create(…)`, with their base address. */
export function clientsOf(code: readonly Code[], links: FileLinks): Map<string, string> {
  const clients = new Map<string, string>();
  const constants = constantsOf(code);
  for (const node of code) {
    if (node[0] !== K.Var) continue;
    for (const [pattern, value] of node[1] as [Code, Code | 0][]) {
      if (value === 0 || pattern[0] !== K.Id || value[0] !== K.Call) continue;
      const callee = value[3] as Code;
      const holder = callee[0] === K.Member ? (callee[1] as Code) : null;
      if (callee[2] !== "create" || holder?.[0] !== K.Id) continue;
      if (links.imports.get(holder[1] as string)?.from !== "axios") continue;
      const [given] = value[4] as Code[];
      const settings = given?.[0] === K.Id ? constants.get(given[1] as string) : given;
      const base = settings && property(settings, "baseURL");
      const isKnown = !given || settings?.[0] === K.Obj;
      const name = pattern[1] as string;
      clients.set(name, base ? textOf(base, constants) : isKnown ? "" : HOLE);
    }
  }
  // `client.defaults.baseURL = address`
  for (const node of code) {
    const change = node[0] === K.Expr ? (node[1] as Code) : null;
    if (change?.[0] !== K.Assign || change[1] !== "=") continue;
    const [kind, holder, name] = change[2] as Code;
    const client = kind === K.Member && name === "baseURL" ? (holder as Code) : null;
    if (client?.[0] !== K.Member || client[2] !== "defaults") continue;
    const [root, own] = client[1] as Code;
    if (root === K.Id && clients.has(own as string)) {
      clients.set(own as string, textOf(change[3] as Code, constants));
    }
  }
  return clients;
}

/** Names at the top of a file, with what they stand for. */
function constantsOf(code: readonly Code[]): Map<string, Code> {
  const constants = new Map<string, Code>();
  for (const node of code) {
    if (node[0] !== K.Var) continue;
    for (const [pattern, value] of node[1] as [Code, Code | 0][]) {
      if (value !== 0 && pattern[0] === K.Id) constants.set(pattern[1] as string, value);
    }
  }
  return constants;
}

const property = (code: Code, name: string): Code | undefined =>
  code[0] === K.Obj ? (code[3] as [unknown, Code][]).find(([key]) => key === name)?.[1] : undefined;

function textOf(code: Code, constants: ReadonlyMap<string, Code>, depth = 0): string {
  if (depth > 5) return HOLE;
  switch (code[0]) {
    case K.Str:
      return code[1] as string;
    case K.Tpl: {
      const texts = code[1] as string[];
      const values = code[2] as Code[];
      return texts
        .map((text, at) => {
          const value = values[at];
          return value ? text + textOf(value, constants, depth + 1) : text;
        })
        .join("");
    }
    case K.Binary:
      return code[1] === "+"
        ? textOf(code[2] as Code, constants, depth + 1) +
            textOf(code[3] as Code, constants, depth + 1)
        : HOLE;
    case K.Id: {
      const known = constants.get(code[1] as string);
      return known ? textOf(known, constants, depth + 1) : HOLE;
    }
    default:
      return HOLE;
  }
}

export function requestsIn(
  path: string,
  code: readonly Code[],
  /** The base address of a client by its name in this file; undefined: not a client. */
  clientOf: (name: string) => string | undefined,
): Request[] {
  const requests: Request[] = [];
  const constants = constantsOf(code);

  const read = (call: Code): { method: string; url: string } | null => {
    const callee = call[3] as Code;
    const values = call[4] as Code[];
    const [first, second] = values;
    const methodIn = (settings: Code | undefined) => {
      const method = settings && property(settings, "method");
      return method ? (method[0] === K.Str ? (method[1] as string).toUpperCase() : "ANY") : "GET";
    };
    if (callee[0] === K.Id) {
      const base = callee[1] === "fetch" ? "" : clientOf(callee[1] as string);
      if (base === undefined || !first) return null;
      if (first[0] === K.Obj) {
        const url = property(first, "url");
        return url ? { method: methodIn(first), url: base + textOf(url, constants) } : null;
      }
      return { method: methodIn(second), url: base + textOf(first, constants) };
    }
    if (callee[0] !== K.Member || (callee[1] as Code)[0] !== K.Id || !first) return null;
    const verb = callee[2] as string;
    const holder = (callee[1] as Code)[1] as string;
    if (holder === "window" && verb === "fetch") {
      return { method: methodIn(second), url: textOf(first, constants) };
    }
    const base = VERBS.test(verb) ? clientOf(holder) : undefined;
    return base === undefined
      ? null
      : { method: verb.toUpperCase(), url: base + textOf(first, constants) };
  };

  const walk = (value: Code, name: string): void => {
    if (value[0] === K.Call) {
      const found = read(value);
      if (found && requests.length < 500) {
        requests.push({ ...found, name, place: [path, value[1] as number, value[2] as number] });
      }
    }
    const own = value[0] === K.Fn && value[3] ? (value[3] as string) : name;
    for (const part of childrenOf(value)) walk(part, own);
  };
  for (const node of code) walk(node, "");
  return requests;
}
