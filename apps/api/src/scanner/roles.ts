import type { FileLinks } from "./links.js";
import type {
  FlowFact,
  ModelFact,
  PageFact,
  RoleFact,
  RouteFact,
  SharedFact,
  Spot,
} from "./facts.js";
import type { Resolved } from "./machine.js";
import { isModelWork } from "./packages.js";
import { testReason } from "./project.js";

/**
 * The role of every file. What the code does in a traced page or route comes
 * first; its name only decides where nothing was traced.
 */

export interface RoleInput {
  files: readonly string[];
  links: ReadonlyMap<string, FileLinks>;
  used: ReadonlyMap<string, ReadonlySet<string>>;
  resolve(from: string, module: string): Resolved;
  pages: readonly PageFact[];
  shared: readonly SharedFact[];
  routes: readonly RouteFact[];
  models: readonly ModelFact[];
  flows: readonly FlowFact[];
  /** Files in which an app starts, or that list its pages. */
  starts: ReadonlySet<string>;
}

const SCHEMAS =
  /^(zod|yup|joi|@hapi\/joi|valibot|superstruct|express-validator|@sinclair\/typebox)$/;
const SETTINGS = /(^|\/)[\w.-]+\.config\.[cm]?[jt]s$|(^|\/)\.[\w-]+rc\.[cm]?js$|\.d\.[cm]?ts$/;
const REQUESTS = /^(axios|ky|superagent|got)$/;

export function rolesOf(input: RoleInput): RoleFact[] {
  const found = new Map<string, RoleFact>();
  const set = (
    role: RoleFact["role"],
    reason: RoleFact["reason"],
    about: string,
    place: Spot | null,
  ) => {
    if (place && !found.has(place[0])) {
      found.set(place[0], { path: place[0], role, reason, about, place });
    }
  };

  for (const path of input.files) {
    const test = testReason(path, input.links.get(path)?.loads.keys() ?? []);
    if (test) found.set(path, { path, role: "test", ...test, place: null });
  }
  for (const page of input.pages) set("page", "shown_at", page.path, page.place);
  for (const model of input.models) set("model", "defines_model", model.name, model.place);

  const registered = new Map<string, RouteFact[]>();
  for (const route of input.routes) {
    const list = registered.get(route.place[0]);
    if (list) list.push(route);
    else registered.set(route.place[0], [route]);
  }
  for (const list of registered.values()) {
    set("api_route", "registers_routes", String(list.length), (list[0] as RouteFact).place);
  }

  const steps = (kind: string) =>
    input.routes.flatMap((route) =>
      route.steps.flatMap((step, at) => (step.kind === kind ? [{ route, step, at }] : [])),
    );
  for (const { step } of steps("check")) set("check", "runs_before_route", step.name, step.place);
  for (const { endings } of input.routes) {
    for (const { handler } of endings) {
      const name = handler ? nameAt(input, handler) : "";
      if (handler) set("check", "handles_errors", name, handler);
    }
  }
  for (const { route, step } of steps("controller")) {
    set("controller", "answers_route", `${route.method} ${route.path}`, step.place);
  }
  for (const { route, step, at } of steps("service")) {
    const caller = route.steps
      .slice(0, at)
      .findLast(({ kind, depth }) => kind === "controller" && depth < step.depth);
    set("service", "called_by_controller", caller?.name || step.name, step.place);
  }

  const usersOf = new Map<string, number>();
  for (const [path, targets] of input.used) {
    if (found.get(path)?.role === "test") continue;
    for (const target of targets) usersOf.set(target, (usersOf.get(target) ?? 0) + 1);
  }

  // Code of the server that uses a model, although no traced route leads to it.
  const running = reachable(input, [
    ...registered.keys(),
    ...[...input.starts].filter((path) => input.used.has(path)),
  ]);
  const modelFiles = new Set(input.models.map(({ place }) => place[0]));
  for (const [path, { references, imports }] of input.links) {
    if (!running.has(path) || found.has(path) || input.starts.has(path)) continue;
    const asks = references.some(({ name, member }) => {
      const from = imports.get(name)?.from;
      const target =
        from !== undefined && member && isModelWork(member) ? input.resolve(path, from) : null;
      return target !== null && "path" in target && modelFiles.has(target.path);
    });
    if (asks) {
      found.set(path, { path, role: "service", reason: "database_work", about: "", place: null });
    }
  }

  for (const part of input.shared) set("shared", "on_every_page", "", part.place);

  const senders = new Set(input.flows.map(({ place }) => place[0]));
  return input.files.map((path): RoleFact => {
    const known = found.get(path);
    if (known) return known;
    const links = input.links.get(path);
    const functions = [...(links?.functions ?? [])];
    const loads = [...(links?.loads.keys() ?? [])];
    const other = (reason: RoleFact["reason"]): RoleFact => ({
      path,
      role: "other",
      reason,
      about: "",
      place: null,
    });
    if (input.starts.has(path)) return other("starts_app");
    if (SETTINGS.test(path)) return other("settings");
    if (functions.some(([name, { hasJsx }]) => hasJsx && /^([A-Z]|$)/.test(name))) {
      return other(usersOf.has(path) ? "component" : "not_reached");
    }
    if (!usersOf.has(path)) return other("not_reached");
    if (functions.some(([name]) => /^use[A-Z]/.test(name) && links?.exports.size)) {
      return other("hook");
    }
    if (senders.has(path) || loads.some((name) => REQUESTS.test(name))) {
      return other("sends_requests");
    }
    if (loads.some((name) => SCHEMAS.test(name) || name === "mongoose") && isSchema(links)) {
      return other("schema");
    }
    return other("helper");
  });
}

const isSchema = (links: FileLinks | undefined) =>
  [...(links?.calls ?? [])].some((name) =>
    /^(object|Schema|strictObject|body|string)$/.test(name),
  ) && !["parse", "safeParse"].some((name) => links?.calls.has(name));

function nameAt({ links }: RoleInput, [path]: Spot): string {
  const names = [...(links.get(path)?.functions.keys() ?? [])];
  return names.find((name) => /err/i.test(name)) ?? names[0] ?? "";
}

function reachable({ used }: RoleInput, from: readonly string[]): Set<string> {
  const seen = new Set(from);
  for (const path of seen) for (const next of used.get(path) ?? []) seen.add(next);
  return seen;
}
