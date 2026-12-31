import type { FlowDetail, FlowEnding, FlowStep, FlowTarget, RouteSummary } from "@devmirror/shared";
import { type Focus, type Item, type LandKey, type ProjectMap, urlOf } from "./model";
import { plainNamesOf, readable } from "./naming";
import { sentenceOf } from "./flow-text";
import type { ProjectData } from "./source";

/**
 * "Quiz me": short questions about this project, made by plain code from traced facts. Two rules
 * hold for all of them. The right answer is a fact that the analysis is certain about. Every
 * other choice is surely wrong: where something could not be followed, nothing is asked. No name
 * or text of an AI is used, because it could be wrong.
 */

export const QUIZ_LENGTH = 5;
/** Three of the same kind in a row would be no quiz. */
const MOST_OF_A_KIND = 2;
const LEAST_KINDS = 3;
const LEAST_WRONG = 2;
const MOST_WRONG = 3;

export type QuestionKind =
  "page" | "check" | "controller" | "model" | "stop" | "affected" | "login";

export interface Choice {
  text: string;
  /** Tells two with a similar name apart: an address or a file. */
  detail: string | null;
  isRight: boolean;
}

export interface Question {
  kind: QuestionKind;
  text: string;
  /** What it is about: "POST /api/auth/login". */
  about: { name: string; detail: string };
  choices: readonly Choice[];
  /** Why this is so, from the code. */
  why: string;
  /** What the map shows then. */
  lit: Focus;
  /** The thing that can be opened: its key, because the map is built again when texts arrive. */
  item: string;
  /** What it is called in the question: on the map it can have a name by an AI. */
  thing: string;
}

/** From 0 to 1, like Math.random. */
type Random = () => number;

function shuffled<T>(all: readonly T[], random: Random): T[] {
  const list = [...all];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j] as T, list[i] as T];
  }
  return list;
}

/** A request that was followed from its start to its end, without a gap anywhere. */
interface Traced {
  flow: FlowDetail;
  target: FlowTarget;
  route: RouteSummary;
  thread: string;
}

const hasGap = (steps: readonly FlowStep[]) =>
  steps.some(({ gap, ifItFails }) => gap !== null || (ifItFails?.gap ?? null) !== null);

function tracedOf({ flows, overview }: ProjectData): Map<string, Traced> {
  const routes = new Map(overview.routes.map((route) => [route.id, route]));
  const summaries = new Map(overview.flows.map((flow) => [flow.id, flow]));
  const found = new Map<string, Traced>();
  for (const flow of flows) {
    const [target, ...others] = flow.targets;
    const route = routes.get(target?.routeId ?? "");
    if (
      !target ||
      !route ||
      others.length > 0 ||
      target.certainty !== "certain" ||
      target.gap !== null ||
      route.gap !== null ||
      summaries.get(flow.id)?.gap !== null ||
      flow.starts.length === 0 ||
      hasGap([...target.steps, ...flow.starts.flatMap(({ steps }) => steps)])
    )
      continue;
    found.set(flow.id, { flow, target, route, thread: `${flow.id} ${route.id}` });
  }
  return found;
}

const SAVES = /\.(create|save|insert(One|Many)?)$/;
/** "User not found." and "user not found" are the same for whoever reads them. */
const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/:]+/gu, " ")
    .trim();
const modelOf = ({ name }: FlowStep) => name.slice(0, name.indexOf("."));
/** A calculation can end with saving its result, so it is not one of them. */
const ONLY_READS = /\.(find(One|ById)?|count\w*|estimated\w*|exists|distinct)$/;
/** The models that could be different afterwards. */
const changes = (steps: readonly FlowStep[]) =>
  new Set(
    steps
      .filter(({ kind, name }) => kind === "database" && !ONLY_READS.test(name))
      .map((step) => modelOf(step)),
  );
/** Two of the same kind of refusal mean the same to somebody who reads them. */
const ALIKE: ReadonlySet<number | null> = new Set([401, 403, 429]);
/** "…" stands for a part that is only known when the app runs. */
const isWhole = (text: string) => text !== "" && !text.includes("…");

/** All questions that can be asked fairly. */
export function questionsOf(data: ProjectData, map: ProjectMap, random: Random): Question[] {
  const { overview } = data;
  // Something was left out: then what looks wrong could be right.
  if (
    overview.state !== "ready" ||
    overview.limits.length > 0 ||
    data.flows.length !== overview.flows.length
  )
    return [];

  const names = plainNamesOf(data);
  const traced = tracedOf(data);
  const found: Question[] = [];
  const land = (key: LandKey) => map.byLand.get(key) ?? [];
  const pageOf = new Map(land("pages").flatMap((item) => item.ids.map((id) => [id, item])));
  const nameOf = (item: Item) => names.page(item.ids[0] ?? "");
  const aPage = (item: Item): Omit<Choice, "isRight"> => {
    const [text, only] = [nameOf(item), item.addresses.length === 1 ? item.addresses[0] : null];
    const detail = only ? urlOf(only.path) : item.code;
    return { text, detail: detail === text ? null : detail };
  };
  /** The sentences use the names of the code. */
  const inCode = (item: Item) =>
    readable(item.code).toLowerCase() === nameOf(item).toLowerCase()
      ? ""
      : ` “${item.code}” is what the code calls ${nameOf(item)}.`;

  /** Everything on the way of these requests. */
  const lightOf = (threads: ReadonlySet<string>, item: Item): Focus => {
    const isOn = (own: ReadonlySet<string>) => [...own].some((one) => threads.has(one));
    return {
      items: new Map(
        [...map.items.values()]
          .filter((one) => one === item || isOn(one.threads))
          .map((one) => [one.key, one === item ? 0 : 1]),
      ),
      links: new Map(
        map.links.filter((link) => isOn(link.threads)).map(({ key }) => [key, 0] as const),
      ),
    };
  };

  const ask = (
    question: Omit<Question, "choices">,
    right: Omit<Choice, "isRight">,
    wrong: readonly Omit<Choice, "isRight">[],
  ) => {
    const label = (one: Omit<Choice, "isRight">) => bare(`${one.text} ${one.detail ?? ""}`);
    const labels = new Set([label(right)]);
    // Two choices that read the same: one of them would be right and wrong.
    const others = shuffled(wrong, random)
      .filter((one) => !labels.has(label(one)) && labels.add(label(one)))
      .slice(0, MOST_WRONG);
    if (others.length < LEAST_WRONG) return;
    found.push({
      ...question,
      choices: shuffled(
        [{ ...right, isRight: true }, ...others.map((one) => ({ ...one, isRight: false }))],
        random,
      ),
    });
  };

  /** Requests whose route is not sure, or whose start was not found: they could be anywhere. */
  const unsure = overview.flows.filter(({ id }) => !traced.has(id));
  const isLost = unsure.some(({ pageIds, sharedIds }) => pageIds.length + sharedIds.length === 0);
  /** All that this page asks for is known. */
  const isClear = (item: Item) =>
    !isLost &&
    overview.pages.every(
      ({ flowIds, id }) => !item.ids.includes(id) || flowIds.every((flow) => traced.has(flow)),
    );
  const clearPages = land("pages").filter(isClear);

  /** How many requests can end like this. */
  const spread = ({ messages }: FlowEnding) =>
    [...traced.values()].filter(({ target }) =>
      target.endings.some((one) => one.messages[0] === messages[0]),
    ).length;

  for (const { flow, route, target, thread } of traced.values()) {
    const starts = flow.starts.map((start) => ({ start, page: pageOf.get(start.pageId ?? "") }));
    const [first] = starts;
    // Only what this website does: the map shows no other.
    if (!first || starts.some(({ page, start }) => !page && start.sharedId === null)) continue;
    const about = {
      name: names.action(flow.id, first.start.id),
      detail: `${route.method} ${route.path}`,
    };
    const threads = new Set([thread]);
    const isOff = (item: Item) => !item.threads.has(thread);
    const question = (kind: QuestionKind, text: string, why: string, item: Item) => ({
      kind,
      text,
      about,
      why,
      item: item.key,
      thing: item.land === "pages" ? nameOf(item) : item.code,
      lit: lightOf(threads, item),
    });

    /* Which page starts this request? */
    const { page } = first;
    // Another request to the same route is the same thing for everybody who does not read code.
    const isOnly = route.flowIds.length === 1;
    if (page && isOnly && starts.every((one) => one.page === page)) {
      ask(
        question(
          "page",
          "Which page starts this request?",
          first.start.sentence + inCode(page),
          page,
        ),
        aPage(page),
        clearPages.filter((one) => one !== page && isOff(one)).map(aPage),
      );
    }

    /* What does it pass before it reaches the database? */
    const steps = target.steps;
    const firstWork = steps.findIndex(({ kind }) => kind === "database");
    const checks = steps
      .slice(0, Math.max(0, firstWork))
      .filter(({ kind, sometimes }) => kind === "check" && !sometimes);
    const check = shuffled(checks, random)[0];
    const checkItem = check && map.items.get(`checks:${check.place?.path}`);
    /** They take part in other requests, so they would have been seen in this one. */
    const elsewhere = (key: LandKey) =>
      land(key).flatMap((item) =>
        [...item.functions]
          // The same name in another file would be right for whoever reads only the name.
          .filter(([name, own]) => !own.has(thread) && steps.every((one) => one.name !== name))
          .map(([name]) => ({ text: name, detail: item.code })),
      );
    if (check && checkItem?.functions.get(check.name)?.has(thread)) {
      const others = elsewhere("checks");
      ask(
        question(
          "check",
          "What does this request pass before it reaches the database?",
          `The request goes through “${check.name}” in ${checkItem.code} first, and only then to the database.`,
          checkItem,
        ),
        { text: check.name, detail: checkItem.code },
        others.length < LEAST_WRONG ? [...others, ...elsewhere("controllers")] : others,
      );
    }

    /* Which file decides? */
    const controller = map.items.get(`controllers:${route.controller?.place?.path}`);
    if (controller && route.controller && !isOff(controller)) {
      ask(
        question(
          "controller",
          "Which controller decides what happens with this request?",
          `The route hands the request to “${route.controller.name}” in ${controller.code}.`,
          controller,
        ),
        { text: controller.code, detail: null },
        land("controllers")
          .filter((item) => item.functions.size > 0 && isOff(item))
          .map((item) => ({ text: item.code, detail: null })),
      );
    }

    /* Which model is saved? */
    const saving = steps.filter(({ kind, name }) => kind === "database" && SAVES.test(name));
    const saved = new Set(saving.map(modelOf));
    const save = saving.find(({ sometimes }) => !sometimes);
    const model = save && map.items.get(`models:${modelOf(save)}`);
    const written = (item: Item) => changes(steps).has(item.code);
    if (save && model && saved.size === 1) {
      ask(
        question("model", "Which model does this request save directly?", sentenceOf(save), model),
        { text: model.code, detail: null },
        [
          ...land("models")
            .filter((item) => item !== model && !written(item))
            .map((item) => ({ text: item.code, detail: null })),
          { text: "None: it only reads", detail: null },
        ],
      );
    }

    /* What can stop it? */
    const own = target.endings.flatMap(({ messages }) => messages);
    const said = new Set(own.map(bare));
    const failures = target.endings.filter(
      ({ kind, messages, outcome }) =>
        outcome === "failure" &&
        kind === "answer" &&
        messages.length > 0 &&
        messages.every(isWhole),
    );
    // With a message that nobody knows, no other one is surely wrong.
    if (target.endings.every(({ otherMessages }) => !otherMessages) && own.every(isWhole)) {
      // What is special about this request says more than what can happen everywhere.
      const failure = shuffled(failures, random).sort((a, b) => spread(a) - spread(b))[0];
      const statuses = new Set(target.endings.map(({ status }) => status));
      const words = failure?.messages[0];
      const at = failure && steps.find(({ id }) => failure.stepIds.includes(id));
      const place = failure?.place?.path ?? at?.place?.path;
      const item =
        map.items.get(`checks:${place}`) ??
        map.items.get(`controllers:${place}`) ??
        map.items.get(`services:${place}`);
      if (failure && words !== undefined && item && !isOff(item)) {
        ask(
          question(
            "stop",
            "What can stop this request? One of these messages can come back.",
            failure.sentence,
            item,
          ),
          { text: `“${words}”`, detail: null },
          [...traced.values()]
            .flatMap((one) => one.target.endings)
            .filter(
              ({ errorHandler, kind, outcome, status }) =>
                kind === "answer" &&
                outcome === "failure" &&
                // For every error that nobody expected: it could come from here, too.
                errorHandler === null &&
                status !== null &&
                status < 500 &&
                !(ALIKE.has(status) && statuses.has(status)),
            )
            .flatMap(({ messages }) => messages)
            .filter((one) => isWhole(one) && !said.has(bare(one)))
            .map((one) => ({ text: `“${one}”`, detail: null })),
        );
      }
    }
  }

  /* Which page could be affected if this breaks? */
  for (const key of ["checks", "controllers"] as const) {
    for (const item of land(key)) {
      for (const [name, threads] of item.functions) {
        const through = [...traced.values()].filter(({ thread }) => threads.has(thread));
        const isOn = (page: Item) => [...page.threads].some((one) => threads.has(one));
        // On every page: then no page is surely safe.
        if (land("shared").some(isOn)) continue;
        // The other choices send no request through it. Those where its data is missing, or where a
        // login is needed, would be right in another way: nobody has to argue about them.
        const saves = new Set(through.flatMap(({ target }) => [...changes(target.steps)]));
        const reads = (page: Item) =>
          [...traced.values()].some(
            ({ target, thread }) =>
              page.threads.has(thread) &&
              target.steps.some((step) => step.kind === "database" && saves.has(modelOf(step))),
          );
        const start = shuffled(through, random).flatMap(({ flow }) =>
          flow.starts.flatMap(({ id, pageId }) => {
            const page = pageOf.get(pageId ?? "");
            return page ? [{ page, action: names.action(flow.id, id) }] : [];
          }),
        )[0];
        if (!start) continue;
        ask(
          {
            kind: "affected",
            text: "If this breaks, which of these pages could lose a request?",
            about: { name, detail: item.path },
            why: `${nameOf(start.page)} starts “${start.action}”, and this request goes through “${name}”.`,
            lit: lightOf(threads, item),
            item: item.key,
            thing: item.code,
          },
          aPage(start.page),
          clearPages
            .filter((page) => page.lock?.login === "not_required" && !isOn(page) && !reads(page))
            .map(aPage),
        );
      }
    }
  }

  /* Who may open this page? */
  // Only where the code names a role. "Open to everyone" can also mean that a check was not
  // recognised, and "any account" that there is one more condition.
  const rolesOf = (role: string) => role.split(" or ");
  const roles = new Set(
    [...overview.pages, ...overview.routes].flatMap(({ lock }) => rolesOf(lock.role ?? "")),
  );
  for (const item of land("pages")) {
    const { lock } = item;
    // Two addresses of one page can ask for two roles.
    if (item.addresses.length !== 1 || lock?.login !== "required" || lock.role === null) continue;
    const own = rolesOf(lock.role);
    const others = [...roles].filter((role) => role !== "" && !own.includes(role));
    ask(
      {
        kind: "login",
        text: "Do you need a login to open this page?",
        about: { name: nameOf(item), detail: urlOf(item.addresses[0]?.path ?? item.code) },
        why: lock.sentence,
        lit: { items: new Map([[item.key, 0]]), links: new Map() },
        item: item.key,
        thing: nameOf(item),
      },
      { text: `Yes, as ${lock.role}`, detail: null },
      [
        "No, everybody can open it",
        "Yes, with any account",
        ...others.map((one) => `Yes, as ${one}`),
      ].map((text) => ({ text, detail: null })),
    );
  }
  return found;
}

/** Five different ones, or null: then there is too little that is certain. */
export function quizOf(
  data: ProjectData,
  /** Everything. */
  map: ProjectMap,
  /** Without what the user has hidden. */
  shown: Pick<ProjectMap, "items"> = map,
  random: Random = Math.random,
): Question[] | null {
  const left = new Map<QuestionKind, Question[]>();
  const asked = new Set<string>();
  for (const one of shuffled(questionsOf(data, map, random), random)) {
    // Two requests to one route can ask the same.
    const key = `${one.kind} ${one.about.name} ${one.about.detail}`;
    if (!shown.items.has(one.item) || asked.has(key)) continue;
    asked.add(key);
    left.set(one.kind, [...(left.get(one.kind) ?? []), one]);
  }
  if (left.size < LEAST_KINDS) return null;
  const chosen: Question[] = [];
  const used = new Set<string>();
  for (let round = 0; round < MOST_OF_A_KIND; round += 1) {
    for (const kind of shuffled([...left.keys()], random)) {
      if (chosen.length === QUIZ_LENGTH) break;
      const all = left.get(kind) ?? [];
      // Something new each time, if there is something.
      const one = all.find(({ about }) => !used.has(about.name + about.detail)) ?? all[0];
      if (!one) continue;
      used.add(one.about.name + one.about.detail);
      left.set(
        kind,
        all.filter((other) => other !== one),
      );
      chosen.push(one);
    }
  }
  return chosen.length === QUIZ_LENGTH ? chosen : null;
}
