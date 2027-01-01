import { createHash } from "node:crypto";
import type {
  AccessLock,
  CodePlace,
  ExplanationTexts,
  FlowDetail,
  FlowEnding,
  FlowStart,
  FlowTarget,
  ProjectOverview,
} from "@devmirror/shared";
import type { AskedItem } from "./answer.js";
import { MAX_CODE_FILE_BYTES, maySend } from "./code-text.js";
import type { ShownText, TextFacts } from "./plain-check.js";

/**
 * What the AI is asked about one project, and in which order: what the project is
 * about, pages and actions, then the parts of the server, then the steps of the most
 * important requests. The same facts always give the same plan, so that a worker can
 * go on where another one stopped.
 */

/** A file of the analysis, as the database knows it. */
export interface KnownFile {
  id: string;
  sizeBytes: number;
  lineCount: number;
}

export interface ExplainedProject {
  overview: ProjectOverview;
  flows: readonly FlowDetail[];
  files: ReadonlyMap<string, KnownFile>;
  /** Components that a page imports, by the path of the page. */
  imports: ReadonlyMap<string, readonly string[]>;
}

/** What is saved in the end. */
export interface Written extends ExplanationTexts {
  about?: string;
}

export interface PlannedItem {
  id: string;
  kind: AskedItem["kind"];
  /** What it is, whatever its ID: the same in every plan of the same facts. */
  key: string;
  facts: string;
  /** For the plain check; what the AI was given is added when it is known. */
  known: Omit<TextFacts, "given" | "code">;
  /** Files that the AI has to see for it. */
  needs: string[];
  /** Puts what may be shown into the place where the page finds it. */
  put(shown: ShownText, into: Written): void;
}

export interface PlannedGroup {
  items: PlannedItem[];
  files: string[];
  /** SHA-256 of what is asked. */
  asked: string;
  asksForProject: boolean;
}

export interface Plan {
  groups: PlannedGroup[];
  /** The rest was left out: the project has more than MAX_GROUPS. */
  isCut: boolean;
}

/** As in the test of the instructions: larger questions get worse answers. */
const GROUP_BYTES = 95_000;
const GROUP_ITEMS = 60;
/** One project never takes more answers than this, with 18 requests a day for everybody. */
export const MAX_GROUPS = 12;
/** Requests whose steps get a note. For the others the traced sentences are shown. */
const FLOWS_WITH_STEPS = 5;
/** Every line gets its number: about so many characters. */
const NUMBER_BYTES = 5;

const unique = <T>(list: Iterable<T>): T[] => [...new Set(list)];
const named = <T>(list: readonly (T | null | undefined)[]): T[] =>
  list.filter((one): one is T => one !== null && one !== undefined);
const at = (place: CodePlace | null) =>
  place === null ? "unknown place" : `${place.path}:${place.startLine}`;
const lockText = (lock: AccessLock | null) =>
  lock === null ? "" : `${lock.sentence}${lock.role === null ? "" : ` Role: ${lock.role}.`}`;
const comparing = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function endingText({ kind, status, outcome, messages, fields }: FlowEnding): string {
  const answer = kind === "no_answer" ? "server not reachable" : `${status ?? "?"} ${outcome}`;
  const words = messages.length === 0 ? "" : ` "${messages.join('" or "')}"`;
  return `${answer}${words}${fields.length === 0 ? "" : ` with ${fields.slice(0, 6).join(", ")}`}`;
}

/** Names of all steps on the server, or null if something in it could not be followed. */
const tracedSteps = (target: FlowTarget | undefined): string[] | null =>
  target === undefined ||
  target.gap !== null ||
  target.steps.length === 0 ||
  target.steps.some(({ gap }) => gap !== null)
    ? null
    : target.steps.map(({ name }) => name);

const PART_IDS = { check: "K", controller: "C", service: "V", model: "M" } as const;

interface Draft extends PlannedItem {
  /** The order of the texts; inside a section, items of the same files stay together. */
  section: 0 | 1 | 2;
  order: string;
}

function draftsOf({ overview, flows, imports }: ExplainedProject): Draft[] {
  const drafts: Draft[] = [];
  const projectRoles = unique(
    named([...overview.routes, ...overview.pages].map(({ lock }) => lock.role)).flatMap((role) =>
      role.split(/\W+(?:or\W+)?/).filter((word) => word !== ""),
    ),
  );
  const nothingKnown = { serverSteps: null, requests: null, role: null, projectRoles };
  const byId = new Map(flows.map((flow) => [flow.id, flow]));
  const isLost = flows.some(({ starts }) => starts.length === 0);
  const add = (item: Draft) => drafts.push(item);

  /* ------------------------------------------------ The project, pages, actions */

  const homes = overview.pages.filter(({ path }) => path === "/");
  add({
    id: "X1",
    kind: "file",
    key: "project",
    section: 0,
    // Before every path.
    order: "",
    facts:
      `project. ${overview.sentence}` +
      ` Websites and servers: ${overview.apps.map(({ name, kind }) => `${name} (${kind})`).join(", ")}.` +
      ` Pages: ${
        unique(overview.pages.map(({ name, path }) => `${name} ${path}`))
          .slice(0, 60)
          .join(", ") || "none"
      }.` +
      ` Requests: ${
        unique(overview.flows.map(({ title }) => title))
          .slice(0, 60)
          .join(", ") || "none"
      }.` +
      ` Saved things: ${overview.models.map(({ name, fields }) => `${name} (${fields.slice(0, 12).join(", ")})`).join("; ") || "none found"}.`,
    known: nothingKnown,
    needs: unique(named(homes.map(({ place }) => place?.path))),
    put: ({ text }, into) => {
      if (text !== null) into.about = text;
    },
  });

  // Several addresses of one page are one thing for the reader.
  const pages = new Map<string, ProjectOverview["pages"]>();

  for (const page of overview.pages) {
    const key = `${page.place?.path} ${page.name}`;
    pages.set(key, [...(pages.get(key) ?? []), page]);
  }

  let pageCount = 0;

  for (const group of pages.values()) {
    const [page] = group;

    if (!page?.place) {
      continue;
    }

    const { path } = page.place;
    const { name } = page;
    /** At another address, the same component can ask for another login and send other requests. */
    const about = (one: typeof page) =>
      `${lockText(one.lock)} Requests: ` +
      `${
        named(one.flowIds.map((id) => byId.get(id)))
          .map((flow) => sentText(flow, one.id))
          .join(", ") || "none"
      }.`;
    const isSame = group.every((one) => about(one) === about(page));
    const addresses = group.map((one) => one.path).join(" and ");
    add({
      id: `P${(pageCount += 1)}`,
      kind: "page",
      key: `page ${path} ${name}`,
      section: 0,
      order: path,
      facts:
        `page ${name} of app ${overview.apps.find(({ id }) => id === page.appId)?.name},` +
        ` address ${addresses}, at ${at(page.place)}. ` +
        (isSame ? about(page) : group.map((one) => `At ${one.path}: ${about(one)}`).join(" ")),
      known: {
        ...nothingKnown,
        requests: isLost ? null : group.reduce((sum, { flowIds }) => sum + flowIds.length, 0),
      },
      needs: unique([path, ...(imports.get(path) ?? [])]),
      put: (shown, into) => {
        if (shown.name !== null) {
          for (const { id: pageId } of group) {
            into.pages.push({ pageId, name: shown.name, writtenBy: "ai" });
          }
        }

        if (shown.text !== null) {
          into.purposes.push({ role: "page", path, name, text: shown.text, writtenBy: "ai" });
        }
      },
    });
  }

  let actionCount = 0;

  for (const flow of flows) {
    for (const start of flow.starts) {
      const target = certainOf(flow);
      const where =
        overview.pages.find(({ id }) => id === start.pageId) ??
        overview.shared.find(({ id }) => id === start.sharedId);
      const results = (target?.endings ?? [])
        .slice(0, 9)
        // What the page does with it was followed for the first start only.
        .map((ending) =>
          isSameWork(flow.starts[0], start)
            ? `${endingText(ending)} -> ${ending.screen.sentence}`
            : endingText(ending),
        );
      add({
        id: `A${(actionCount += 1)}`,
        kind: "action",
        key: `action ${flow.id} ${start.id}`,
        section: 0,
        order: where?.place?.path ?? flow.request.place?.path ?? "",
        facts:
          `action (trigger: ${start.trigger}, at ${at(start.place)}): ${start.sentence}` +
          ` It sends ${flow.method} ${flow.paths.join(" or ")}` +
          `${flow.fields.length === 0 ? "" : ` with ${flow.fields.join(", ")}`}.` +
          ` ${lockText(target?.lock ?? null)}` +
          ` On the server: ${
            target === undefined && flow.targets.length > 0
              ? "not certain which route answers, so say nothing about it"
              : (target?.steps ?? []).map(({ name }) => name).join(" > ") || "not traced"
          }.` +
          ` What can happen: ${results.join("; ").slice(0, 1_500) || "not known"}.`,
        known: {
          ...nothingKnown,
          serverSteps: target ? tracedSteps(target) : null,
        },
        needs: unique(
          named([
            where?.place?.path,
            start.place?.path,
            ...start.steps.map(({ place }) => place?.path),
            flow.request.place?.path,
          ]),
        ),
        put: ({ name, text, about }, into) => {
          if (text !== null) {
            into.actions.push({
              flowId: flow.id,
              startId: start.id,
              text,
              label: name,
              about,
              writtenBy: "ai",
            });
          }
        },
      });
    }
  }

  /* -------------------------------------------------- The parts of the server */

  const targets = new Map<string | null, FlowTarget>();

  for (const target of flows.flatMap((flow) => flow.targets)) {
    if (!targets.has(target.routeId)) {
      targets.set(target.routeId, target);
    }
  }

  for (const [index, route] of overview.routes.entries()) {
    const path = `${route.method} ${route.path}`;
    const target = targets.get(route.id);
    const steps = target?.steps ?? [];
    add({
      id: `R${index + 1}`,
      kind: "route",
      key: `route ${path} ${route.place.path}`,
      section: 1,
      order: route.place.path,
      facts:
        `route ${path} at ${at(route.place)}. ${lockText(route.lock)}` +
        ` Checks: ${route.checks.map(({ name }) => name).join(", ") || "none"}.` +
        ` Runs: ${route.controller ? `${route.controller.name} ${at(route.controller.place)}` : "a function written at the route"}.` +
        ` Models: ${route.models.join(", ") || "none"}.` +
        (steps.length === 0
          ? ""
          : ` Steps: ${steps.map(({ kind, name }) => `${kind} ${name}`).join(" > ")}.`) +
        (target ? ` Answers: ${target.endings.map(endingText).join("; ")}.` : "") +
        (route.purpose === "api"
          ? route.flowIds.length > 0
            ? ""
            : route.possibleFlowIds.length > 0
              ? " A page possibly calls it, but that is not certain."
              : " No page calls it."
          : ` Kind: ${route.purpose}.`),
      known: {
        ...nothingKnown,
        role: route.lock.login === "unknown" ? null : (route.lock.role ?? ""),
        serverSteps: tracedSteps(target),
      },
      needs: unique(
        named([
          route.place.path,
          route.controller?.place?.path,
          ...route.checks.map(({ place }) => place?.path),
          ...steps.filter(({ kind }) => kind !== "library").map(({ place }) => place?.path),
        ]),
      ),
      put: ({ name, text }, into) => {
        if (name !== null) {
          into.routes.push({ path, name, writtenBy: "ai" });
        }

        if (text !== null) {
          into.purposes.push({ role: "api_route", path, name: null, text, writtenBy: "ai" });
        }
      },
    });
  }

  const partCounts = { check: 0, controller: 0, service: 0, model: 0 };

  for (const { role, path, reason } of overview.roles) {
    if (role !== "check" && role !== "controller" && role !== "service" && role !== "model") {
      continue;
    }

    const model =
      role === "model" ? overview.models.find(({ place }) => place.path === path) : undefined;
    const name = model?.name ?? null;
    add({
      id: `${PART_IDS[role]}${(partCounts[role] += 1)}`,
      kind: "file",
      key: `${role} ${path}`,
      section: 1,
      order: path,
      facts:
        `${role} file ${path}. ${reason}` +
        (model ? ` Model ${model.name}, fields: ${model.fields.join(", ")}.` : ""),
      known: nothingKnown,
      needs: [path],
      put: ({ text }, into) => {
        if (text !== null) {
          into.purposes.push({ role, path, name, text, writtenBy: "ai" });
        }
      },
    });
  }

  /* --------------------------------- The steps of the most important requests */

  const steps = new Map<string, Draft & { uses: string[] }>();

  for (const flow of importantFlows(flows)) {
    const all = [...(flow.starts[0]?.steps ?? []), flow.request, ...(certainOf(flow)?.steps ?? [])];

    for (const step of all) {
      if (step.place === null) {
        continue;
      }

      const { path, startLine: line } = step.place;
      const { name } = step;
      const key = `step ${path}:${line} ${name}`;
      const seen = steps.get(key);

      if (seen) {
        // One text for all requests that pass here.
        seen.uses.push(flow.title);
        continue;
      }

      steps.set(key, {
        id: `S${steps.size + 1}`,
        kind: "step",
        key,
        section: 2,
        order: path,
        facts:
          `step ${name} (${step.kind}) at ${at(step.place)}. ${step.sentence}` +
          (step.fields.length === 0 ? "" : ` Fields: ${step.fields.join(", ")}.`) +
          (step.ifItFails === null ? "" : ` If it fails: ${step.ifItFails.sentence}`),
        uses: [flow.title],
        known: nothingKnown,
        needs: [path],
        put: (shown, into) => {
          if (shown.text !== null && shown.name !== null) {
            into.steps.push({
              path,
              line,
              name,
              label: shown.name,
              text: shown.text,
              writtenBy: "ai",
            });
          }
        },
      });
    }
  }

  for (const { uses, ...step } of steps.values()) {
    add({ ...step, facts: `${step.facts} Part of: ${unique(uses).join(", ")}.` });
  }

  return drafts;
}

/** Where a request surely goes. What only is possible is no fact for a text. */
/** The same function on the same page. Another one can do something else with the answer. */
function isSameWork(a: FlowStart | undefined, b: FlowStart): boolean {
  const last = ({ steps }: FlowStart) => {
    const step = steps.at(-1);
    return `${step?.name} ${step?.place?.path} ${step?.place?.startLine}`;
  };
  return !a || (a.pageId === b.pageId && a.sharedId === b.sharedId && last(a) === last(b));
}

/** A request of a page. What is not certain says so: the text must not make a fact of it. */
const sentText = ({ title, method, targets, starts }: FlowDetail, pageId: string): string => {
  const paths = unique(targets.map(({ path }) => path));
  const [target] = targets;
  const isOpen =
    targets.length > 1 || (target?.certainty === "possible" && target.routeId !== null);
  const where = isOpen ? `possibly ${paths.join(" or ")}, not certain` : (paths[0] ?? "?");
  const own = starts.filter((start) => start.pageId === pageId);
  const isSometimes = own.length > 0 && own.every(({ sometimes }) => sometimes);
  return `${title} (${method} ${where}${isSometimes ? ", only in some cases" : ""})`;
};

const certainOf = ({ targets }: FlowDetail): FlowTarget | undefined =>
  targets.length === 1 && targets[0]?.certainty === "certain" ? targets[0] : undefined;

/** The longest requests, each to another route: there is the most to explain. */
export function importantFlows(flows: readonly FlowDetail[]): FlowDetail[] {
  const size = (flow: FlowDetail) =>
    (flow.starts[0]?.steps.length ?? 0) +
    (certainOf(flow)?.steps.length ?? 0) +
    (certainOf(flow)?.endings.length ?? 0);
  const seen = new Set<string>();
  return flows
    .filter((flow) => flow.starts.length > 0 && (certainOf(flow)?.routeId ?? null) !== null)
    .sort((a, b) => size(b) - size(a))
    .filter(({ targets }) => {
      const route = targets[0]?.routeId as string;
      return !seen.has(route) && seen.add(route);
    })
    .slice(0, FLOWS_WITH_STEPS);
}

const groupOf = (items: PlannedItem[], files: Iterable<string>): PlannedGroup => ({
  items,
  files: [...files],
  asked: createHash("sha256")
    .update(JSON.stringify(items.map(({ key }) => key)))
    .digest("hex"),
  asksForProject: items.some(({ key }) => key === "project"),
});

/** The same questions in two parts, each only with its own code. Undefined: there is one item. */
export function halvesOf({ items }: PlannedGroup): [PlannedGroup, PlannedGroup] | undefined {
  if (items.length < 2) {
    return undefined;
  }

  const middle = Math.ceil(items.length / 2);
  const half = (part: PlannedItem[]) => groupOf(part, unique(part.flatMap(({ needs }) => needs)));
  return [half(items.slice(0, middle)), half(items.slice(middle))];
}

export function planOf(project: ExplainedProject): Plan {
  const { files } = project;
  const sizeOf = (path: string) => {
    const file = files.get(path);
    return file ? file.sizeBytes + NUMBER_BYTES * file.lineCount : 0;
  };
  const drafts = draftsOf(project).sort(
    (a, b) => a.section - b.section || comparing(a.order, b.order),
  );
  const groups: { section: number; items: Draft[]; files: Set<string>; bytes: number }[] = [];

  for (const item of drafts) {
    let bytes = 0;
    // The first ones are the most important ones, and one file is always there.
    item.needs = item.needs.filter((path) => {
      const size = sizeOf(path);

      if (
        !files.has(path) ||
        !maySend(path, size) ||
        size > MAX_CODE_FILE_BYTES ||
        (bytes > 0 && bytes + size > GROUP_BYTES)
      ) {
        return false;
      }

      bytes += size;
      return true;
    });
    let group = groups.at(-1);
    const extra = item.needs
      .filter((path) => !group?.files.has(path))
      .reduce((sum, path) => sum + sizeOf(path), 0);

    if (
      !group ||
      group.items.length >= GROUP_ITEMS ||
      (group.items.length > 0 && group.bytes + extra > GROUP_BYTES) ||
      // A new section goes into the same question only if there is much room left.
      (group.section !== item.section && group.bytes > GROUP_BYTES / 2)
    ) {
      groups.push((group = { section: 0, items: [], files: new Set(), bytes: 0 }));
    }

    group.section = item.section;
    group.items.push(item);

    for (const path of item.needs) {
      if (!group.files.has(path)) {
        group.files.add(path);
        group.bytes += sizeOf(path);
      }
    }
  }

  return {
    groups: groups.slice(0, MAX_GROUPS).map(({ items, files: needed }) => groupOf(items, needed)),
    isCut: groups.length > MAX_GROUPS,
  };
}
