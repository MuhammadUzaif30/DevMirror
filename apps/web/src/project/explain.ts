import type {
  AccessLock,
  FlowDetail,
  FlowEnding,
  FlowStart,
  FlowStep,
  FlowTarget,
  RouteSummary,
} from "@devmirror/shared";
import { count } from "../analysis-text";
import type { Closed } from "./closed";
import { isEnd } from "./closed";
import { type Item, type ProjectMap, flowsOf, urlOf } from "./model";
import { askedIn, inside, namesOf, one, readable, several } from "./naming";
import type { ProjectData } from "./source";

/** One plain sentence about something, only from what was found in the code. */
export interface Fact {
  /** What the sentence is about: a function, or something a user can do. */
  name?: string;
  text: string;
  /** What follows from it, or where it was found. Quieter. */
  more?: string;
  /** The shape that it is about. */
  item?: string;
  /** The name is a function of this shape, which can be broken alone. */
  isFunction?: boolean;
  /** It can be so, but the code does not say for sure. Always shown with this word. */
  isPossible?: boolean;
}

export interface FactGroup {
  title: string;
  facts: readonly Fact[];
  /** True for most of the project, so only shown when asked for. */
  others?: readonly Fact[];
  kind?: "failure" | "words";
}

type Asked = Pick<ProjectData, "overview" | "flows" | "pages" | "actions" | "routes">;

/** "a, b and c" */
export function listed(all: readonly string[], last = "and"): string {
  return all.length < 2
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} ${last} ${all.at(-1) ?? ""}`;
}

/** "stripeCustomerId" as people read it: "stripe customer id". */
export const words = (field: string) => readable(field).toLowerCase();

const unique = (all: readonly string[]) => [...new Set(all)];
const quoted = (messages: readonly string[]) =>
  listed(
    messages.map((message) => `“${message}”`),
    "or",
  );
/** With a full stop, unless the message already has one. */
const stopped = (text: string) => (/[.!?…]”?$/.test(text) ? text : `${text}.`);

/* -------------------------------------------------------- What the code does */

const CHANGES =
  /^(create|save|insert|update|replace|delete|remove|bulkWrite|findOneAnd|findByIdAnd)/;

/** What the work with the database means, by the name of the method. */
const DATABASE: readonly (readonly [RegExp, (name: string) => string])[] = [
  [/^(count|estimated)/, (name) => `Counts ${several(name)}.`],
  [/^distinct/, (name) => `Reads single values from the ${several(name)}.`],
  [/^aggregate/, (name) => `Works out numbers from the ${several(name)}.`],
  [/^(find\w*(delete|remove)|delete|remove)/i, (name) => `Deletes ${one(name)}.`],
  [/^(find\w*(update|replace)|update|replace)/i, (name) => `Changes ${one(name)}.`],
  [/^(create|save|insert)/, (name) => `Saves ${one(name)}.`],
  [/^(findOne|findById|exists)/, (name) => `Looks up ${one(name)}.`],
  [/^find/, (name) => `Reads a list of ${several(name)}.`],
];

/** "Changes an appointment.", without the names of the fields. */
function phrase({ kind, name, sentence }: FlowStep): string {
  const dot = name.indexOf(".");
  if (kind === "outside" && dot > 0) {
    return `Asks ${readable(name.slice(0, dot))}, an outside service.`;
  }
  const known = DATABASE.find(([method]) => method.test(name.slice(dot + 1)));
  if (kind === "database" && dot > 0 && known) return known[1](words(name.slice(0, dot)));
  return sentence.replace(/, using .*$/, ".").replace(/ (in|from) the database\.$/, ".");
}

/** The most telling first, but said in the order in which they happen. */
function doing(steps: readonly FlowStep[], most = 3): string {
  const rank = ({ kind, name }: FlowStep) =>
    kind === "outside"
      ? 1
      : kind === "library"
        ? 3
        : CHANGES.test(name.slice(name.indexOf(".") + 1))
          ? 0
          : 2;
  const known = new Map<string, { rank: number; at: number }>();
  steps.forEach((step, at) => {
    if (step.kind !== "database" && step.kind !== "outside" && step.kind !== "library") return;
    const text = phrase(step);
    if (!known.has(text)) known.set(text, { rank: rank(step), at });
  });
  return [...known]
    .sort(([, a], [, b]) => a.rank - b.rank || a.at - b.at)
    .slice(0, most)
    .sort(([, a], [, b]) => a.at - b.at)
    .map(([text]) => text)
    .join(" ");
}

/** What a step calls, and what that calls. */
function below(steps: readonly FlowStep[], at: number): FlowStep[] {
  const { depth } = steps[at] as FlowStep;
  const end = steps.findIndex((step, i) => i > at && step.depth <= depth);
  return steps.slice(at + 1, end === -1 ? undefined : end);
}

/** Without the checks in front of it. */
function ofController({ steps }: FlowTarget): FlowStep[] {
  const at = steps.findIndex(({ kind }) => kind === "controller");
  return at === -1 ? [] : below(steps, at);
}

/** Names of what comes back, without the wrapping that all answers have. */
const comesBack = (endings: readonly FlowEnding[]) =>
  unique(
    endings
      .filter(({ outcome }) => outcome === "success")
      .flatMap(({ fields }) => fields)
      .filter((field) => field !== "message" && field !== "success")
      .map((field) => words(field.slice(field.lastIndexOf(".") + 1))),
  );

function givesBack(endings: readonly FlowEnding[]): string {
  const fields = comesBack(endings);
  if (fields.length === 0) return "";
  const shown = fields.length > 5 ? [...fields.slice(0, 4), "more"] : fields;
  return `Sends back: ${listed(shown)}.`;
}

/* ----------------------------------------------------------- What people see */

/** What follows on the page. It is known only for the page of the first start. */
function follows({ screen }: FlowEnding): string {
  const said = screen.effects.flatMap(({ kind, text, certain }) => {
    switch (kind) {
      case "message":
        return `${certain ? "The user sees" : "The user could see"} ${text === null ? "a message." : stopped(`“${text}”`)}`;
      case "go_to":
        return text === null
          ? `Another page ${certain ? "opens" : "can open"}.`
          : `The app ${certain ? "goes" : "can go"} to ${text}.`;
      case "reload":
        return `The page ${certain ? "loads" : "can load"} fresh data.`;
      default:
        return [];
    }
  });
  return unique(said).slice(0, 3).join(" ");
}

const IN_WORDS: Record<FlowStart["trigger"], string> = {
  load: "",
  click: "With a click.",
  submit: "By sending the form.",
  change: "By changing a field.",
  timer: "Again after a while, by itself.",
  other: "",
};

/**
 * A page that hides itself in a way that was not recognised looks like an open one. Of a route,
 * every check was followed, or it says that this is not known.
 */
const whoMayOpen = (lock: AccessLock) =>
  lock.login === "not_required"
    ? "Everyone, as far as the code shows. No login check was found."
    : whoMay(lock);

export function whoMay({ login, role, sentence }: AccessLock): string {
  if (role !== null) return `Only somebody who is logged in as ${role}.`;
  switch (login) {
    case "not_required":
      return "Everyone. No login is needed.";
    case "required":
      return "Anybody who is logged in.";
    case "partly":
      return "Everyone can open it, but some of it works only after logging in.";
    case "unknown":
      return sentence;
  }
}

interface Failure extends Fact {
  isCommon: boolean;
  /** Routes that can fail like this: the fewer, the more it says about this one. */
  spread: number;
  isCheck: boolean;
}

const failureKey = ({ kind, status, messages }: FlowEnding) =>
  kind === "no_answer" ? "no answer" : `${status} ${messages.join("\0")}`;

/** By failure: how many routes can end like this. */
function spreadOf(flows: readonly FlowDetail[]) {
  const routes = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const { targets } of flows) {
    for (const { routeId, endings, id } of targets) {
      all.add(routeId ?? id);
      for (const ending of endings) {
        if (ending.outcome !== "failure") continue;
        const key = failureKey(ending);
        routes.set(key, (routes.get(key) ?? new Set()).add(routeId ?? id));
      }
    }
  }
  return { routes, total: all.size };
}

function failuresOf(
  ends: readonly { target: FlowTarget; name: string; isSeen: boolean; isPossible?: boolean }[],
  flows: readonly FlowDetail[],
): FactGroup | undefined {
  const { routes, total } = spreadOf(flows);
  const found = new Map<string, Failure>();

  for (const { target, name, isSeen, isPossible = false } of ends) {
    const kinds = new Map(target.steps.map(({ id, kind }) => [id, kind]));
    for (const ending of target.endings) {
      if (ending.outcome !== "failure") continue;
      const { kind, messages, otherMessages, status, sentence, screen, stepIds } = ending;
      const key = failureKey(ending);
      const before = found.get(key);
      if (before) {
        // One request that surely can end like this is enough.
        if (!isPossible) delete before.isPossible;
        if (name !== "" && before.name && !before.name.split(", ").includes(name)) {
          before.name += `, ${name}`;
        }
        continue;
      }
      const spread = routes.get(key)?.size ?? 1;
      const isCheck = stepIds.length > 0 && stepIds.every((id) => kinds.get(id) === "check");
      const text =
        kind === "no_answer"
          ? "The server cannot be reached."
          : messages.length === 0
            ? sentence
            : `${quoted(messages)}${otherMessages ? " or another message" : ""}`;
      const told = screen.effects.filter((one) => one.kind === "message");
      const seen = told.find((one) => one.text !== null);
      const isSilent = told.length === 0 && screen.effects.some((one) => one.kind === "nothing");
      found.set(key, {
        ...(name === "" ? {} : { name }),
        text,
        ...(!isSeen
          ? {}
          : isSilent
            ? { more: "The user is not told." }
            : seen?.text != null && !messages.includes(seen.text)
              ? {
                  more: `The user ${seen.certain ? "sees" : "could see"} ${stopped(`“${seen.text}”`)}`,
                }
              : {}),
        ...(isPossible ? { isPossible } : {}),
        spread,
        isCheck,
        isCommon:
          kind === "no_answer" ||
          (total > 3 && spread / total >= 0.3) ||
          (status === 401 && target.lock?.login === "required") ||
          (status !== null && status >= 500 && spread > 2) ||
          (status === 400 && isCheck && otherMessages),
      });
    }
  }
  if (found.size === 0) return undefined;
  const all = [...found.values()].sort(
    (a, b) =>
      Number(a.isCommon) - Number(b.isCommon) ||
      Number(a.isCheck) - Number(b.isCheck) ||
      a.spread - b.spread,
  );
  const own = all.filter(({ isCommon }) => !isCommon).slice(0, 3);
  return {
    title: "What can go wrong",
    kind: "failure",
    facts:
      own.length > 0 ? own : [{ text: "Nothing special. Only what can happen to every request." }],
    others: all.filter((one) => !own.includes(one)),
  };
}

/* ------------------------------------------------------------ Kind by kind */

/** More messages of one check are too much to read. */
const MOST_STOPS = 3;

const routeKey = ({ method, path }: Pick<RouteSummary, "method" | "path">) =>
  `api:${method} ${path}`;

const some = (title: string, facts: readonly Fact[], rest: Partial<FactGroup> = {}) =>
  facts.length > 0 ? [{ title, facts, ...rest }] : [];

/** Where the knowledge ends, in the same words everywhere. */
export const endWords = ({ isHere, name, why }: Closed) =>
  isHere
    ? `It goes to the ${name}. ${why}, so what happens there is not known.`
    : "It goes to a server that is not in this repository, so what happens there is not known.";

/** Of a page, or of a part that is on every page. */
function ofScreen(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const { overview, flows } = data;
  const names = namesOf(data);
  const isPage = item.land === "pages";
  const ids = new Set(item.ids);
  const own = (start: FlowStart | undefined) =>
    start !== undefined && ids.has(start.pageId ?? start.sharedId ?? "");
  const opens: Fact[] = [];
  const does: Fact[] = [];
  const ends: { target: FlowTarget; name: string; isSeen: boolean; isPossible: boolean }[] = [];
  let isEnding = false;

  for (const flow of flows) {
    const starts = flow.starts.filter(own);
    const triggers = unique(starts.map(({ trigger }) => trigger)) as FlowStart["trigger"][];
    if (triggers.length === 0) continue;
    const isSeen = own(flow.starts[0]);
    for (const target of flow.targets) {
      const route = overview.routes.find(({ id }) => id === target.routeId);
      const [start] = starts;
      // Two buttons of a page can do different things with the same answer. Then nothing is said.
      const isAlike = starts.every((one) =>
        target.otherScreens.every(({ startIds }) => !startIds.includes(one.id)),
      );
      const name =
        flow.targets.length === 1 && start
          ? names.action(flow.id, start.id)
          : route
            ? names.route(route.id)
            : names.flow(flow.id);
      const success = target.endings.find(({ outcome }) => outcome === "success");
      // The same sentence for each of them would hide what is different. It is said once, below.
      const isClosed = map.closed !== null && isEnd(target.gap);
      isEnding ||= isClosed;
      const address = `${flow.method} ${target.path}`;
      const asked = map.isAsked ? map.items.get(`api:${address}`) : undefined;
      const text =
        (isClosed ? `Asks for ${address}${address.endsWith("…") ? "" : "."}` : "") ||
        doing(ofController(target), 2) ||
        givesBack(target.endings) ||
        target.gap?.sentence ||
        flow.sentence;
      // Without a route, the sentence itself says what is not known.
      const isPossible = route !== undefined && target.certainty === "possible";
      const isLoad = triggers.every((one) => one === "load" || one === "timer");
      const opening = starts.filter(({ trigger }) => trigger === "load");
      const more = [
        !isLoad && opening.length > 0
          ? opening.every(({ sometimes }) => sometimes)
            ? "In some cases also when the page opens."
            : "Also when the page opens."
          : "",
        isLoad && starts.every(({ sometimes, trigger }) => sometimes || trigger !== "load")
          ? "Only in some cases."
          : "",
        ...triggers.map((one) =>
          isLoad && one === "timer" ? IN_WORDS.timer : isLoad ? "" : IN_WORDS[one],
        ),
        isPossible
          ? flow.targets.length > 1
            ? "It goes to one of several routes, and the code does not say which."
            : "It is not certain that this route answers."
          : "",
        isSeen && isAlike && success && !isPossible ? follows(success) : "",
      ]
        .filter((one) => one !== "")
        .join(" ");
      (isLoad ? opens : does).push({
        name,
        text,
        ...(more === "" ? {} : { more }),
        ...(route && map.items.has(routeKey(route)) ? { item: routeKey(route) } : {}),
        ...(asked ? { item: asked.key } : {}),
        ...(isPossible ? { isPossible } : {}),
      });
      ends.push({ target, name, isSeen: isSeen && isAlike, isPossible });
    }
  }

  for (const facts of [opens, does]) facts.sort(sureFirst);
  const failures = failuresOf(ends, flows);
  return [
    {
      title: isPage ? "When it opens" : "When a page opens",
      facts:
        opens.length > 0
          ? opens
          : [{ text: "It shows up right away. It asks the server for nothing." }],
    },
    ...some("What people can do here", does),
    ...(isEnding && map.closed
      ? some("Where the knowledge ends", [
          {
            text:
              opens.length + does.length === 1
                ? endWords(map.closed)
                : endWords(map.closed).replace(/^It goes/, "All of this goes"),
            item: "server:",
          },
        ])
      : []),
    ...(isPage && item.lock
      ? [
          {
            title: "Who may open it",
            facts:
              new Set(item.addresses.map(({ lock }) => whoMayOpen(lock))).size > 1
                ? item.addresses.map(({ path, lock }) => ({
                    name: urlOf(path),
                    text: whoMayOpen(lock),
                  }))
                : [{ text: whoMayOpen(item.lock) }],
          },
        ]
      : []),
    ...(isPage
      ? []
      : [{ title: "Where it is", facts: [{ text: "On every page of this website." }] }]),
    ...(failures ? [failures] : []),
    ...(item.addresses.length > 1
      ? some("Its URLs", [{ text: item.addresses.map(({ path }) => urlOf(path)).join("\n") }], {
          kind: "words",
        })
      : []),
  ];
}

const sureFirst = (a: Fact, b: Fact) =>
  Number(a.isPossible ?? false) - Number(b.isPossible ?? false);

/** The pages and the parts of pages that start one of these requests. */
function callersOf(
  data: Asked,
  map: ProjectMap,
  ids: readonly string[],
  /** Requests that only possibly go there. */
  possible: readonly string[] = [],
): Fact[] {
  const { overview } = data;
  const callers = new Map<string, Fact>();
  for (const part of [...overview.pages, ...overview.shared]) {
    const isSure = part.flowIds.some((id) => ids.includes(id));
    if (!isSure && !part.flowIds.some((id) => possible.includes(id))) continue;
    const found = [...map.items.values()].find(({ ids }) => ids.includes(part.id));
    const where = map.sites.length > 1 ? map.siteNames.get(part.appId) : undefined;
    callers.set(`${part.name} ${part.appId}`, {
      name: found?.name ?? namesOf(data).page(part.id),
      text:
        "path" in part ? (where ? `A page of the ${where}.` : "A page.") : "It is on every page.",
      ...(found ? { item: found.key } : {}),
      ...(isSure
        ? {}
        : { isPossible: true, more: "The code does not say for sure that its request goes here." }),
    });
  }
  return [...callers.values()].sort(sureFirst);
}

/** What a page asks for, where nothing is known about who answers. */
function ofAsked(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const ids = [...flowsOf(item)];
  const own = data.flows.filter(({ id }) => ids.includes(id));
  const sent = unique(own.flatMap(({ fields }) => fields).map(words));
  const others = own.some(({ otherFields }) => otherFields) ? " There can be more." : "";
  const isClosed = data.overview.flows.some(({ id, gap }) => ids.includes(id) && isEnd(gap));
  return [
    ...some("Who asks for it", callersOf(data, map, ids)),
    ...some(
      "What is sent along",
      sent.length > 0 ? [{ text: `${sentence(listed(sent))}.${others}` }] : [],
    ),
    ...some(
      "Where the knowledge ends",
      isClosed && map.closed
        ? [{ text: endWords(map.closed), item: "server:" }]
        : item.sentence === ""
          ? []
          : [{ text: item.sentence }],
    ),
  ];
}

/** The server that nobody could look into. */
function ofServer(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const { closed } = map;
  if (!closed) return [];
  const { why, isHere, about } = closed;
  const flows = data.overview.flows.filter(({ gap }) => isEnd(gap));
  // As they are counted on the map: one page can have many addresses.
  const pages = (map.byLand.get("pages") ?? []).filter(({ threads }) =>
    [...threads].some((thread) => item.threads.has(thread)),
  ).length;
  const asked = new Set(flows.flatMap((flow) => askedIn(flow).map(({ address }) => address))).size;
  return [
    {
      title: "What is known",
      facts: [
        {
          text: isHere
            ? about === ""
              ? "It is in this repository."
              : `It is ${about}.`
            : "The pages send their requests to it. Its code is somewhere else.",
        },
        ...(flows.length > 0
          ? [
              {
                text: `${count(flows.length, "request")} ${flows.length === 1 ? "ends" : "end"} here${pages > 0 ? `, from ${count(pages, "page")}` : ""}. Together ${pages === 1 ? "it asks" : "they ask"} for ${asked === 1 ? "1 address" : `${asked} addresses`}.`,
              },
            ]
          : [{ text: "No request of a page was found that goes there." }]),
      ],
    },
    {
      title: "Where the knowledge ends",
      facts: [
        {
          text: `${isHere ? `${why}.` : "This server is not in this repository."} So its checks, its controllers and what it saves are not shown here.`,
        },
      ],
    },
    ...(item.sentence === "" || flows.length === 0
      ? []
      : some("What can still be learned", [
          {
            text: "Which page asks for what, when it asks, and what it sends along.",
          },
        ])),
  ];
}

function ofRoute(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const { overview, flows } = data;
  const route = overview.routes.find(({ id }) => id === item.ids[0]);
  if (!route) return ofAsked(data, map, item);
  const own = flows.filter(({ id }) => route.flowIds.includes(id));
  // What the route does is the same, whoever calls it.
  const targets = flows.flatMap(({ targets: all }) =>
    all.filter(({ routeId }) => routeId === route.id),
  );
  const callers = callersOf(data, map, route.flowIds, route.possibleFlowIds);
  const inUrl = [...route.path.matchAll(/:(\w+)/g)].map(([, name]) => words(name ?? ""));
  const sent = unique(own.flatMap(({ fields }) => fields).map(words));
  const others = own.some(({ otherFields }) => otherFields) ? " There can be more." : "";
  const success = targets
    .flatMap(({ endings }) => endings)
    .filter((one) => one.outcome === "success");
  const messages = unique(success.flatMap((one) => one.messages)).filter((one) => one !== "OK");
  const back = givesBack(success).replace(/^Sends back: (.)/, (_, first: string) =>
    first.toUpperCase(),
  );
  const work = doing(targets.flatMap(ofController));
  const controller = route.controller?.place
    ? [...map.items.values()].find(
        ({ land, path }) => land === "controllers" && path === route.controller?.place?.path,
      )
    : undefined;
  const failures = failuresOf(
    targets.slice(0, 1).map((target) => ({ target, name: "", isSeen: false })),
    flows,
  );
  const OUTSIDE = {
    webhook: "Another service on the internet, never a page.",
    health: "The service that keeps the server running, never a page.",
    website: "Anybody who opens this URL in a browser.",
    api: "No page of this project was found that calls it.",
  };

  return [
    {
      title: "Who calls it",
      facts: callers.length > 0 ? callers : [{ text: OUTSIDE[route.purpose] }],
    },
    ...some(
      "What it receives",
      own.length === 0
        ? []
        : [
            {
              text:
                sent.length + inUrl.length === 0
                  ? "Nothing. The URL alone says what is wanted."
                  : [
                      sent.length > 0 ? `${sentence(listed(sent))}.${others}` : "",
                      inUrl.length > 0 ? `${sentence(listed(inUrl))}, as a part of the URL.` : "",
                    ]
                      .filter((one) => one !== "")
                      .join(" "),
            },
          ],
    ),
    ...some(
      "What happens then",
      work === "" && !controller
        ? []
        : [
            {
              ...(route.controller?.name ? { name: route.controller.name } : {}),
              text: work || worksWith(route) || "Answers right away.",
              ...(controller ? { item: controller.key, more: `In ${controller.name}.` } : {}),
            },
          ],
    ),
    ...some(
      "What it answers",
      back === "" && messages.length === 0
        ? []
        : [
            {
              text: [back, messages.length > 0 ? `It says ${stopped(quoted(messages))}` : ""]
                .filter(Boolean)
                .join(" "),
            },
          ],
    ),
    {
      title: "Who may use it",
      facts: [
        {
          text:
            route.purpose === "webhook" || route.purpose === "health"
              ? "No login is needed, because no person calls it."
              : whoMay(route.lock),
        },
      ],
    },
    ...(failures ? [failures] : []),
  ];
}

/** All that is known of a route that no page starts. */
const worksWith = ({ models }: RouteSummary) =>
  models.length > 0 ? `Works with ${listed(models.map((name) => several(words(name))))}.` : "";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Everything a file with functions does: a controller, a service or a check. */
function ofFile(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const { overview, flows } = data;
  const names = namesOf(data);
  const facts: Fact[] = [];
  const targets = flows.flatMap((flow) => flow.targets);

  for (const name of item.functions.keys()) {
    const steps: FlowStep[] = [];
    const callers = new Set<string>();
    const stops = new Set<string>();
    const answers: FlowEnding[] = [];
    for (const target of targets) {
      target.steps.forEach((step, at) => {
        if (step.name !== name || step.place?.path !== item.path) return;
        steps.push(...below(target.steps, at));
        if (step.kind === "controller") answers.push(...target.endings);
        const caller = target.steps.slice(0, at).findLast(({ depth }) => depth < step.depth);
        if (caller) callers.add(caller.name);
        // Also what fails in the work that it has done: `jwt.verify` in a `try`.
        const ends = new Set(
          [step, ...below(target.steps, at)].flatMap(({ ifItFails }) => ifItFails?.endingIds ?? []),
        );
        for (const { id, outcome, messages } of target.endings) {
          if (outcome === "failure" && ends.has(id)) {
            for (const message of messages) stops.add(message);
          }
        }
      });
    }
    const routes = overview.routes.filter(
      ({ controller }) => controller?.name === name && controller.place?.path === item.path,
    );
    const route = routes[0];
    const isCheck = item.personal.role === "check";
    const work = doing(steps, 3);
    const stop =
      stops.size > 0 && (isCheck || work === "")
        ? `Can stop a request with ${stopped(quoted([...stops].slice(0, MOST_STOPS)))}${stops.size > MOST_STOPS ? " There are more." : ""}`
        : "";
    const text =
      [work, stop].filter((one) => one !== "").join(" ") ||
      givesBack(answers) ||
      (route ? worksWith(route) : "") ||
      "A small helper. It needs neither the database nor another service.";
    facts.push({
      name,
      text,
      isFunction: true,
      ...(route
        ? {
            more: `For “${listed(routes.map(({ id }) => names.route(id)))}”`,
            item: routeKey(route),
          }
        : callers.size > 0
          ? {
              more: `Called by ${listed([...callers].slice(0, 5))}${callers.size > 5 ? " and others" : ""}`,
            }
          : {}),
    });
  }

  if (item.personal.role !== "check") return some("What each function does", facts);
  const before = map.links
    .filter(({ to, from }) => to === item.key && from.startsWith("api:"))
    .flatMap(({ from }) => map.items.get(from) ?? []);
  const isAll =
    before.length > 3 &&
    before.length >= overview.routes.filter(({ purpose }) => purpose === "api").length;
  return [
    ...some("What each check does", facts),
    ...some(
      "Runs before",
      isAll
        ? [{ text: "Every route that a page calls." }]
        : before.slice(0, 6).map(({ name, key, detail }) => ({ name, text: detail, item: key })),
      before.length > 6 && !isAll
        ? {
            others: before
              .slice(6)
              .map(({ name, key, detail }) => ({ name, text: detail, item: key })),
          }
        : {},
    ),
    ...(facts.length === 0 && item.sentence !== ""
      ? some("What it does", [{ text: item.sentence }])
      : []),
  ];
}

function ofModel({ overview, flows }: Asked, map: ProjectMap, item: Item): FactGroup[] {
  const model = overview.models.find(({ id }) => id === item.ids[0]);
  if (!model) return [];
  const readers = new Map<string, Set<string>>();
  const writers = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const byPath = (path: string | undefined) =>
    [...map.items.values()].find(
      (one) =>
        one.path === path &&
        (one.land === "controllers" || one.land === "services" || one.personal.role === "check"),
    );
  const note = (into: Map<string, Set<string>>, key: string, name: string) => {
    into.set(key, (into.get(key) ?? new Set()).add(name));
    seen.add(`${key} ${name}`);
  };

  for (const { steps } of flows.flatMap(({ targets }) => targets)) {
    steps.forEach((step, at) => {
      const [name = "", work = ""] = step.name.split(".");
      if (step.kind !== "database" || name !== model.name) return;
      const caller = steps.slice(0, at).findLast(({ depth }) => depth < step.depth);
      const file = byPath(caller?.place?.path);
      if (caller && file) note(CHANGES.test(work) ? writers : readers, file.key, caller.name);
    });
  }
  // Without a page that starts it, only the route says which data is used.
  const others = overview.routes.flatMap((route) => {
    const isCalled = route.flowIds.length + route.possibleFlowIds.length > 0;
    if (isCalled || !route.models.includes(model.name)) return [];
    const file = byPath(route.controller?.place?.path);
    return file && route.controller ? [{ key: file.key, name: route.controller.name }] : [];
  });
  const facts = (from: ReadonlyMap<string, ReadonlySet<string>>): Fact[] =>
    [...from].flatMap(([key, names]) => {
      const file = map.items.get(key);
      return file ? [{ name: file.name, text: `In ${listed([...names])}.`, item: key }] : [];
    });

  return [
    ...some(
      "What is stored",
      model.fields.length > 0 ? [{ text: model.fields.map(words).join("\n") }] : [],
      { kind: "words" },
    ),
    ...some("Who changes it", facts(writers)),
    ...some("Who reads it", facts(readers)),
    ...some("Also used by", facts(new Map(others.map(({ key, name }) => [key, new Set([name])])))),
  ];
}

/** "Book an appointment, log in and 4 more" */
function shortly(all: readonly string[], most = 3): string {
  const names = unique(all).map((name, i) => (i === 0 ? name : inside(name)));
  const rest = names.length - most;
  return rest > 0 ? `${names.slice(0, most).join(", ")} and ${rest} more` : listed(names);
}

/**
 * What `shortOf` says about a thing that nobody has described is made of the names of others:
 * what people do on a page, or what the routes of a controller are for. An AI can have written
 * these names.
 */
export function isShortByAi(data: Asked, item: Item): boolean {
  if (item.purpose) return item.purpose.writtenBy === "ai";
  const { isByAi } = namesOf(data);
  const flows = flowsOf(item);
  switch (item.land) {
    case "controllers":
      return data.overview.routes.some(
        ({ controller, id }) => controller?.place?.path === item.path && isByAi.route(id),
      );
    case "api":
      // With routes, it is what the analysis says about each. Without, it is who asks.
      return data.overview.routes.length > 0
        ? false
        : data.overview.pages.some(
            ({ flowIds, id }) => isByAi.page(id) && flowIds.some((one) => flows.has(one)),
          );
    case "pages":
    case "shared":
      return data.flows.some(
        ({ id, starts }) => flows.has(id) && starts.some((start) => isByAi.action(id, start.id)),
      );
    default:
      return false;
  }
}

/** One line about a shape: what it is for. What somebody has written about it comes first. */
export function shortOf(data: Asked, map: ProjectMap, item: Item): string {
  if (item.purpose) return item.purpose.text;
  const facts = new Map(explain(data, map, item).map((group) => [group.title, group.facts]));
  const all = (title: string) => facts.get(title) ?? [];
  const named = (title: string) => all(title).flatMap(({ name }) => name ?? []);
  const texts = (title: string) => unique(all(title).map(({ text }) => text));
  switch (item.land) {
    case "pages":
    case "shared": {
      const does = named("What people can do here");
      if (does.length > 0) return `${shortly(does)}.`;
      const opens = named(item.land === "pages" ? "When it opens" : "When a page opens");
      return opens.length > 0 ? `When it opens: ${inside(shortly(opens))}.` : item.sentence;
    }
    case "server":
      return `${map.closed?.why ?? ""}.`;
    case "api":
      if (map.isAsked) {
        const all = unique(named("Who asks for it"));
        const rest = all.length - 3;
        return all.length === 0
          ? item.sentence || "Which page asks for it is not known."
          : `Asked for by ${rest > 0 ? `${all.slice(0, 3).join(", ")} and ${rest} more` : listed(all)}.`;
      }
      return item.sentence || (texts("What happens then")[0] ?? "");
    case "models":
      return item.detail === "" ? "" : `Keeps ${item.detail}.`;
    case "controllers": {
      const names = namesOf(data);
      const answers = data.overview.routes
        .filter(({ controller }) => controller?.place?.path === item.path)
        .map(({ id }) => names.route(id));
      return answers.length > 0
        ? `${shortly(answers)}.`
        : (texts("What each function does")[0] ?? "");
    }
    case "checks":
      return texts("What each check does").slice(0, 2).join(" ") || item.sentence;
    default:
      return texts("What each function does")
        .filter((text) => !text.startsWith("A small helper"))
        .slice(0, 2)
        .join(" ");
  }
}

/** What is known about a shape, in plain words and without any guess. */
export function explain(data: Asked, map: ProjectMap, item: Item): FactGroup[] {
  switch (item.land) {
    case "pages":
      return ofScreen(data, map, item);
    case "api":
      return ofRoute(data, map, item);
    case "models":
      return ofModel(data, map, item);
    case "server":
      return ofServer(data, map, item);
    case "shared":
      return item.ids.length > 0 ? ofScreen(data, map, item) : ofFile(data, map, item);
    default:
      return ofFile(data, map, item);
  }
}
