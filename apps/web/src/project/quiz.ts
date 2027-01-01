import type {
  FlowDetail,
  FlowGap,
  FlowStart,
  FlowStep,
  FlowTarget,
  RouteSummary,
} from "@devmirror/shared";
import { listed } from "./explain";
import { byImportance, isAboutLogin, isOnPurpose } from "./importance";
import { type Focus, type Item, type LandKey, type ProjectMap, urlOf } from "./model";
import { one as aOr, plainNamesOf, readable } from "./naming";
import type { ProjectData } from "./source";

/**
 * "Quiz me": short questions about this project, made by plain code from traced facts. They ask
 * what happens and why, not how a file is called or what a message says. Three rules hold for all
 * of them. The right answer is a fact that the analysis is certain about. Every other choice is
 * surely wrong, and still something that this project really does somewhere. No name or text of an
 * AI is used, because it could be wrong.
 *
 * What can be guessed from the words, or always has the same answer, is not asked: a student who
 * took ten quizzes without knowing the projects had 47 of 50 answers right before these rules.
 * Three good questions are better than five of which two teach nothing.
 */

export const QUIZ_LENGTH = 5;
export const LEAST_LENGTH = 3;
/** Three of the same kind in a row would be no quiz. */
const MOST_OF_A_KIND = 2;
const LEAST_KINDS = 2;
const LEAST_WRONG = 2;
const MOST_WRONG = 3;
/** How far chance can move a question behind a less important one. */
const LUCK = 3;
const TRIES_TO_FIT = 24;
const SETS = 3;

export type QuestionKind =
  /** Which check stops a request if nobody is logged in. */
  | "login"
  /** Whose request the server accepts. */
  | "who"
  /** What still works if nobody is logged in. */
  | "open"
  /** What the server does for an account with another role. */
  | "role"
  /** What is different in the database afterwards. */
  | "saved"
  /** What comes right after a check. */
  | "next"
  /** On which page a request could fail if a part breaks. */
  | "pages"
  /** What needs this part. */
  | "actions";
/** Two of these in one quiz would be the same lesson. */
const ONCE: ReadonlySet<QuestionKind> = new Set(["login", "open", "next"]);
/** What a question teaches, next to what it is about: nobody needs to hear it twice in a quiz. */
const NO_LOGIN = "a request that needs no login";
const ROLE = "a request for one kind of account";
const GUARD = "which check guards what";
const CHECKS = "checks";

export interface Choice {
  text: string;
  /** Where it is in the code, or its address. */
  detail: string | null;
  isRight: boolean;
}
type Option = Omit<Choice, "isRight">;

export interface Question {
  kind: QuestionKind;
  text: string;
  /** What it is about: what people do, or what a part is for. In the code it is `detail`. */
  about: { name: string; detail: string };
  choices: readonly Choice[];
  /** Why this is so, from the code. */
  why: string;
  /** What the map shows then. Only worked out for a question that is asked. */
  light: () => Focus;
  /** The thing that can be opened: its key, because the map is built again when texts arrive. */
  item: string;
  /** What it is called in the question: on the map it can have a name by an AI. */
  thing: string;
  /** 0 is about the most important thing that people do. */
  rank: number;
  /** The requests, functions and lessons in it. Another question with one could tell its answer. */
  touches: readonly string[];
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

/** These say what happens after an error. What was asked about here is known all the same. */
const AFTER_ERRORS: ReadonlySet<string> = new Set([
  "error_not_caught",
  "no_answer",
  "screen_unknown",
  "checked_before",
]);
const isGap = (gap: FlowGap | null | undefined) => gap != null && !AFTER_ERRORS.has(gap.code);
const hasGap = (steps: readonly FlowStep[]) =>
  steps.some(({ gap, ifItFails }) => isGap(gap) || isGap(ifItFails?.gap));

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
      isGap(target.gap) ||
      isGap(route.gap) ||
      isGap(summaries.get(flow.id)?.gap) ||
      flow.starts.length === 0 ||
      hasGap([...target.steps, ...flow.starts.flatMap(({ steps }) => steps)])
    )
      continue;
    found.set(flow.id, { flow, target, route, thread: `${flow.id} ${route.id}` });
  }
  return found;
}

const modelOf = ({ name }: FlowStep) => name.slice(0, name.indexOf("."));
const ONLY_READS = /\.(find(One|ById)?|count\w*|estimated\w*|exists|distinct|aggregate)$/;
/** A calculation can end with saving its result somewhere. The facts do not say if it does. */
const CAN_SAVE = /\.aggregate$/;
/**
 * Getting in and out: everybody knows what these do. And whoever has forgotten a password proves
 * in another way who they are, so that "nothing asks for a login" would be half of the truth.
 */
const IN_OR_OUT = (flow: FlowDetail) =>
  isAboutLogin(flow) ||
  /log-?out|sign-?out|passw|forg[eo]t|\breset|verif|\botp\b|confirm-?email/i.test(
    [flow.title, ...flow.paths].join(" "),
  );
const changing = (steps: readonly FlowStep[]) =>
  steps.filter(({ kind, name }) => kind === "database" && !ONLY_READS.test(name));
const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((name) => b.has(name));

const rolesOf = (role: string | null | undefined) => (role ? role.split(" or ") : []);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/**
 * Two names for what people do can be made from the code: by the address, and by the function
 * that sends the request. The address wins, unless it says less or something else: "Change an
 * approvestudent", or "Delete an admin" at the address that admins use to delete a teacher.
 */
function deedName(
  byAddress: string,
  title: string,
  models: ReadonlySet<string>,
  roles: readonly string[],
): string {
  const plain = byAddress.replace(/ \([A-Z]+ \/.*\)$/, "");
  const words = title.toLowerCase().split(" ");
  if (words.length < 2) return plain;
  const own = wordsOf(plain.replace(/ \(as .*\)$/, ""));
  const isGlued = words.some((word, i) =>
    [...own].some((one) => one.includes(word + (words[i + 1] ?? " "))),
  );
  const says = (name: ReadonlySet<string>, what: Iterable<string>) =>
    [...what].some((one) => [...wordsOf(one)].some((word) => name.has(word)));
  const isTitle =
    plain !== byAddress ||
    isGlued ||
    (says(wordsOf(title), models) && !says(own, models)) ||
    roles.some((role) => says(own, [role]) && !says(wordsOf(title), [role]));
  return isTitle ? title.replace(/^(get|fetch|list|load) /i, "See ") : plain;
}

/** The check that the lock of this request comes from. */
const loginCheckOf = ({ route, target }: Traced) => {
  const { login, place } = target.lock ?? route.lock;
  // One that lets some people through without a login is no login check.
  if (login !== "required") return undefined;
  return target.steps.find(
    ({ kind, place: own }) =>
      kind === "check" &&
      own !== null &&
      own.path === place?.path &&
      own.startLine === place.startLine,
  );
};

/** Where it says "who are you?" or "not you". */
const refusalsOf = ({ endings }: FlowTarget) =>
  endings.filter(
    ({ kind, outcome, status }) =>
      kind === "answer" && outcome === "failure" && (status === 401 || status === 403),
  );

/** The steps that this one calls, directly or not. */
function insideOf(step: FlowStep, steps: readonly FlowStep[]): FlowStep[] {
  const after = steps.slice(steps.indexOf(step) + 1);
  const end = after.findIndex(({ depth }) => depth <= step.depth);
  return end < 0 ? after : after.slice(0, end);
}

const functionOf = ({ name, place }: FlowStep) => `${name} in ${place?.path}`;
/**
 * What the login checks of this project are called. If there is more than one, each is named by the
 * account that only this one looks up: a captain and a passenger are not the same.
 */
function guardNamesOf(all: Iterable<Traced>): Map<string, string> {
  const looked = new Map<string, Set<string>>();
  for (const one of all) {
    const guard = loginCheckOf(one);
    if (!guard) continue;
    const models = insideOf(guard, one.target.steps).filter(({ kind }) => kind === "database");
    looked.set(functionOf(guard), new Set(models.map(modelOf)));
  }
  const names = new Map<string, string>();
  for (const [key, models] of looked) {
    const own = [...models].filter((model) =>
      [...looked].every(([other, theirs]) => other === key || !theirs.has(model)),
    );
    if (looked.size === 1) names.set(key, "the check that somebody is logged in");
    else if (own.length === 1) {
      names.set(
        key,
        `the login check that looks up ${aOr(readable(own[0] as string).toLowerCase())}`,
      );
    }
  }
  return names;
}

const TRIES = "the check against too many tries";
const SENT = "the check of what was sent";
/**
 * What a check is for, if the facts say so: the login is known, and the others are known by what
 * they answer when they stop a request. Null: only its name is known.
 */
function purposeOf(
  step: FlowStep,
  traced: Traced,
  guards: ReadonlyMap<string, string>,
): string | null {
  if (step === loginCheckOf(traced)) return guards.get(functionOf(step)) ?? null;
  const statuses = traced.target.endings
    .filter(({ stepIds }) => stepIds.includes(step.id))
    .map(({ status }) => status);
  if (statuses.length === 0) return null;
  if (statuses.every((status) => status === 429)) return TRIES;
  if (statuses.every((status) => status !== null && [400, 413, 415, 422].includes(status))) {
    return SENT;
  }
  return null;
}

/** What a function does, if its name says it: "find doctor". "session" says nothing. */
const TESTS = /^(assert|validate|verify)\b/i;
const DOES =
  /^(add|book|build|calculate|cancel|check|compare|confirm|count|create|delete|find|generate|get|make|notify|remove|save|send|start|stop|update|upload)\b/i;
function doingOf(name: string): string | null {
  const words = readable(name).replace(TESTS, "check");
  return DOES.test(words) && words.includes(" ") ? words.toLowerCase() : null;
}

/** In what is asked and in what can be chosen: words that say something. */
const SMALL = new Set(["the", "and", "for", "get", "all", "see", "api", "page", "its", "with"]);
const wordsOf = (text: string) =>
  new Set(
    text
      .replace(/([a-z\d])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .map((word) => word.replace(/ies$/, "y").replace(/s$/, ""))
      .filter((word) => word.length > 2 && !SMALL.has(word)),
  );
const sharesWord = (a: string, b: string) => {
  const own = wordsOf(a);
  return [...wordsOf(b)].some((word) => own.has(word));
};
/** "/api/v1/rides/:id" is about rides. */
const areaOf = ({ path }: RouteSummary) =>
  path.split("/").find((part) => part !== "" && !/^(api|v\d+)$|^:/.test(part)) ?? "";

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
  const aPage = (item: Item): Option => {
    const [text, only] = [nameOf(item), item.addresses.length === 1 ? item.addresses[0] : null];
    const detail = only ? urlOf(only.path) : item.code;
    return { text, detail: detail === text ? null : detail };
  };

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

  /** The other choices that are really offered. The first ones of `wrong` are the best ones. */
  const pick = (right: Option, wrong: readonly Option[]): Option[] => {
    const texts = new Set([right.text.toLowerCase()]);
    return wrong
      .filter(({ text }) => !texts.has(text.toLowerCase()) && texts.add(text.toLowerCase()))
      .slice(0, MOST_WRONG);
  };
  const ask = (
    question: Omit<Question, "choices">,
    right: Option,
    wrong: readonly Option[],
    least = LEAST_WRONG,
  ): boolean => {
    const others = pick(right, wrong);
    if (others.length < least) return false;
    found.push({
      ...question,
      choices: shuffled(
        [{ ...right, isRight: true }, ...others.map((one) => ({ ...one, isRight: false }))],
        random,
      ),
    });
    return true;
  };
  const only = (text: string): Option => ({ text, detail: null });

  const roles = [...new Set(overview.routes.flatMap(({ lock }) => rolesOf(lock.role)))];
  const guards = guardNamesOf(traced.values());

  /** Every check that stands before some work, once. */
  const allChecks = new Map<string, { step: FlowStep; isLogin: boolean; purpose: string | null }>();
  for (const one of traced.values()) {
    const guard = loginCheckOf(one);
    for (const step of one.target.steps) {
      if (step.depth !== 0 || step.kind !== "check" || allChecks.has(functionOf(step))) continue;
      const purpose = purposeOf(step, one, guards);
      allChecks.set(functionOf(step), { step, isLogin: step === guard, purpose });
    }
  }

  /* What people do on this website, the most important first. What a page asks for by itself, or
     while somebody types, is no question. */
  interface Deed extends Traced {
    start: FlowStart;
    name: string;
    rank: number;
  }
  const nameIn = ({ flow, target }: Traced, start: FlowStart) => {
    const name = names.action(flow.id, start.id);
    const models = target.steps.filter(({ kind }) => kind === "database").map(modelOf);
    return isAboutLogin(flow) ? name : deedName(name, flow.title, new Set(models), roles);
  };
  const parts = new Set(land("shared").flatMap(({ ids }) => ids));
  const isHere = ({ pageId, sharedId }: FlowStart) =>
    pageOf.has(pageId ?? "") || parts.has(sharedId ?? "");
  const deeds: Deed[] = [...traced.values()]
    .flatMap((one) => {
      const { starts } = one.flow;
      const start = starts.find(({ trigger }) => trigger !== "change");
      return start && starts.every((own) => isOnPurpose(own) && isHere(own))
        ? [{ ...one, start, name: nameIn(one, start) }]
        : [];
    })
    .sort(byImportance)
    .map((one, rank) => ({ ...one, rank }));

  const addressOf = ({ route }: Traced) => `${route.method} ${route.path}`;
  const aDeed = (deed: Traced & { name: string }): Option => ({
    text: deed.name,
    detail: addressOf(deed),
  });
  /** Models that hold what the app is about, and not who has logged out. */
  const things = new Set(
    deeds
      .filter(({ flow }) => !IN_OR_OUT(flow))
      .flatMap(({ target }) => changing(target.steps).map(modelOf))
      .filter((model) => map.items.has(`models:${model}`)),
  );

  for (const deed of deeds) {
    const { flow, name, rank, route, target, thread } = deed;
    const { steps } = target;
    const lock = target.lock ?? route.lock;
    const about = { name, detail: addressOf(deed) };
    const question = (
      kind: QuestionKind,
      text: string,
      why: string,
      item: Item,
      lessons: readonly string[] = [],
    ) => ({
      kind,
      text,
      about,
      why,
      rank,
      item: item.key,
      thing: item.code,
      // What is saved, and which checks are on its way, do not tell each other.
      touches: [`${about.detail} ${kind === "saved" ? kind : CHECKS}`, ...lessons],
      light: () => lightOf(new Set([thread]), item),
    });
    const itemOf = (step: FlowStep | undefined, key: LandKey) => {
      const item = step && map.items.get(`${key}:${step.place?.path}`);
      return item?.threads.has(thread) ? item : undefined;
    };
    const work = steps.find(({ kind }) => kind === "controller");
    const controller = itemOf(work, "controllers") ?? itemOf(work, "checks");
    const guard = loginCheckOf(deed);
    const guardItem = itemOf(guard, "checks") ?? itemOf(guard, "controllers");
    const isFirst =
      guard !== undefined &&
      !guard.sometimes &&
      changing(steps.slice(0, steps.indexOf(guard))).length === 0;

    /** Its checks and its work, one after the other. */
    const line = steps.filter(
      ({ depth, kind }) => depth === 0 && (kind === "check" || kind === "controller"),
    );

    /* Whose request is accepted? If a name tells the role, there is nothing to find out. */
    const own = rolesOf(lock.role);
    const isTold = sharesWord(own.join(" "), `${name} ${about.detail}`);
    const anybody = only("Everybody, also without a login");
    const account = only("Only people who are logged in, with any account");
    const forOnly = (all: readonly string[]) => only(`Only ${all.join(" or ")} accounts`);
    const theirs = overview.routes
      .map((other) => rolesOf(other.lock.role))
      .filter((other) => other.length > 0 && !isSame(new Set(other), new Set(own)))
      .map(forOnly);
    const isGuarded = lock.login === "required" && guard && guardItem && isFirst;
    /* The work can refuse somebody as well: because it is not their order, or because an admin is
       not enough here. Then the checks before it do not say who is let in. */
    const checks = line.filter(({ kind }) => kind === "check");
    const inChecks = new Set(
      checks.flatMap((step) => [step.id, ...insideOf(step, steps).map(({ id }) => id)]),
    );
    const refusals = refusalsOf(target);
    const isAllKnown = refusals.every(({ stepIds }) => stepIds.every((id) => inChecks.has(id)));
    /** Nothing on its way asks who somebody is, and other requests do. */
    const isOpen =
      lock.login === "not_required" &&
      controller !== undefined &&
      guards.size > 0 &&
      refusals.length === 0 &&
      !IN_OR_OUT(flow);
    /** The one that refuses other accounts. It can be another one than the login check. */
    const strict = checks.filter((step) =>
      refusals.some(({ status, stepIds }) => status === 403 && stepIds.includes(step.id)),
    );
    const roleCheck = strict.length === 1 ? strict[0] : undefined;
    const roleItem = itemOf(roleCheck, "checks") ?? itemOf(roleCheck, "controllers");
    const byWhom =
      roleCheck && roleItem
        ? `“${roleCheck.name}” in ${roleItem.code} looks at this for every request`
        : "The server looks at this for every request";
    const ruled = roleItem ?? controller;
    if (isGuarded && isAllKnown && own.length > 0 && !isTold && ruled) {
      ask(
        question(
          "who",
          "Whose request does the server accept?",
          `${lock.sentence} ${byWhom}, because a request can also be sent without the page.`,
          ruled,
          [ROLE],
        ),
        forOnly(own),
        [...shuffled(theirs, random).slice(0, 1), account, anybody],
      );
    } else if (isOpen && controller) {
      ask(
        question(
          "who",
          "Whose request does the server accept?",
          "Nothing on the way of this request asks for a login. Whoever knows its address can send it, also without the page.",
          controller,
          [NO_LOGIN],
        ),
        anybody,
        [account, ...shuffled(theirs, random)],
      );
    }

    /* Which check stops it if nobody is logged in? They are called as in the code here: what
       each of them is for is the answer. */
    if (!IN_OR_OUT(flow) && (isGuarded || isOpen)) {
      const aCheck = ({ name: text, place }: FlowStep): Option => ({
        text,
        detail: place?.path.split("/").at(-1) ?? null,
      });
      const none = only("None: the server does what was asked for");
      const onWay = new Set(checks.map(functionOf));
      const others = shuffled([...allChecks.values()], random).sort(
        // Another login check, then what is on this way, too.
        (a, b) =>
          Number(b.isLogin) - Number(a.isLogin) ||
          Number(onWay.has(functionOf(b.step))) - Number(onWay.has(functionOf(a.step))),
      );
      const text = "Nobody is logged in. Which check stops this request?";
      if (isGuarded) {
        const real = others.filter(({ step }) => step.name !== guard.name);
        if (real.length > 0) {
          ask(
            question(
              "login",
              text,
              `“${guard.name}” looks at who is asking, before “${work?.name ?? "the work"}” starts and anything is changed. What the page has checked does not matter: a request can also be sent without the page.`,
              guardItem,
            ),
            aCheck(guard),
            [
              ...pick(
                aCheck(guard),
                real.map(({ step }) => aCheck(step)),
              ).slice(0, MOST_WRONG - 1),
              none,
            ],
          );
        }
      } else if (controller) {
        ask(
          question(
            "login",
            text,
            `Other requests of this project have a check for that. ${checks.length === 0 ? "This one goes straight to its work" : "Nothing on the way of this one asks who somebody is"}, so whoever knows its address can send it.`,
            controller,
            [NO_LOGIN],
          ),
          none,
          others.map(({ step }) => aCheck(step)),
        );
      }
    }

    /* And with an account of another kind? Many people think that an admin may do everything. */
    const mayNot = shuffled(
      roles.filter((role) => !own.includes(role)),
      random,
    ).sort((a, b) => Number(/admin/i.test(b)) - Number(/admin/i.test(a)));
    const tells = (role: string) => sharesWord(role, `${name} ${about.detail}`);
    if (isGuarded && isAllKnown && own.length > 0 && ruled) {
      const letIn =
        own.length > 1
          ? shuffled(
              own.filter((role) => !tells(role)),
              random,
            )[0]
          : undefined;
      const kept = own.length > 1 || !isTold ? mayNot.find((role) => !tells(role)) : undefined;
      // That somebody is let in is the rarer answer.
      const isLetIn = letIn !== undefined;
      const who = letIn ?? kept;
      const third = isLetIn ? mayNot[0] : mayNot[1];
      const accounts = (all: readonly string[]) => `${all.join(" or ")} accounts`;
      if (who !== undefined && mayNot.length > 0) {
        ask(
          question(
            "role",
            `What does the server do if somebody who is logged in as ${who} sends this request?`,
            `${lock.sentence} ${byWhom}, not only on the page.`,
            ruled,
            [ROLE],
          ),
          only(
            isLetIn
              ? `It does the work: this is for ${accounts(own)}`
              : `It stops: this is only for ${accounts(own)}`,
          ),
          [
            only("It does the work: any account is enough"),
            isLetIn
              ? only(`It stops: this is only for ${accounts(own.filter((role) => role !== who))}`)
              : only(`It does the work: this is for ${accounts([...own, who])}`),
            ...(third === undefined ? [] : [only(`It stops: this is only for ${third} accounts`)]),
          ],
        );
      }
    }

    /* What is different in the database afterwards? */
    const changes = changing(steps);
    const models = new Set(changes.map(modelOf));
    const sure = new Set(changes.filter(({ sometimes }) => !sometimes).map(modelOf));
    const [main] = models;
    const model = main === undefined ? undefined : map.items.get(`models:${main}`);
    if (
      model &&
      isSame(models, sure) &&
      !steps.some(({ name: step }) => CAN_SAVE.test(step)) &&
      [...models].every((one) => map.items.has(`models:${one}`))
    ) {
      const some = (all: readonly string[]): Option => ({
        text: upper(listed(all.map((one) => aOr(readable(one).toLowerCase())))),
        detail: all.map((one) => map.items.get(`models:${one}`)?.path.split("/").at(-1)).join(", "),
      });
      // What the login check looks up says nothing about this request.
      const checked = new Set(guard ? insideOf(guard, steps) : []);
      const reads = steps.filter((step) => step.kind === "database" && !checked.has(step));
      const read = new Set(
        reads.map(modelOf).filter((one) => !models.has(one) && map.items.has(`models:${one}`)),
      );
      const more = shuffled([...read], random);
      const others = shuffled(
        [...things].filter((one) => !models.has(one) && !read.has(one)),
        random,
      );
      // One thing alone is said by the name: only something else that is always looked up, too,
      // could be mistaken for it.
      const isTempting = reads.some((step) => !step.sometimes && read.has(modelOf(step)));
      if (models.size > 1 || isTempting) {
        const alone = [...models].map((one) => some([one]));
        const ran = [
          ...new Set(
            changes.filter(({ sometimes }) => !sometimes).map(({ name: step }) => `“${step}”`),
          ),
        ];
        ask(
          question(
            "saved",
            "If this works, what does its code change in the database?",
            `Its code runs ${listed(ran)}. ${read.size > 0 ? `It only looks at ${listed(more.map((one) => aOr(readable(one).toLowerCase())))}, and changes nothing there.` : ""}`.trim(),
            model,
          ),
          some([...models]),
          [
            ...more.slice(0, 1).map((one) => some([...models, one])),
            ...(models.size > 1 ? alone : more.slice(0, 1).map((one) => some([one]))),
            ...others.map((one) => some([...models, one])),
            ...others.map((one) => some([one])),
          ],
        );
      }
    }

    /* What comes right after this check? */
    const labels = line.map((step) =>
      step.kind === "controller"
        ? "the server does what was asked for"
        : purposeOf(step, deed, guards),
    );
    const isClear = line.every(({ sometimes }) => !sometimes) && line.at(-1)?.kind === "controller";
    const isLogin = (one: string | null | undefined) =>
      one != null && [...guards.values()].includes(one);
    /** Who is asking, then what was sent, then the work: that is so nearly everywhere. */
    const isSpecial = (label: string, next: string | null | undefined) =>
      (isLogin(label) && next === TRIES) || (label === SENT && (isLogin(next) || next === TRIES));
    const places = labels.flatMap((label, i) =>
      isClear &&
      line[i]?.kind === "check" &&
      label !== null &&
      isSpecial(label, labels[i + 1]) &&
      labels.filter((one) => one === label).length === 1
        ? [i]
        : [],
    );
    const at = shuffled(places, random)[0];
    const subject = at === undefined ? undefined : line[at];
    const item = itemOf(subject, "checks");
    if (at !== undefined && subject && item) {
      const label = labels[at] as string;
      const next = labels[at + 1] as string;
      const elsewhere = [...allChecks.values()].map(({ purpose }) => purpose);
      const isOffered = (one: string | null): one is string =>
        one !== null &&
        one !== label &&
        // Who logs in is checked as well, and somebody could mean that.
        !(IN_OR_OUT(flow) && isLogin(one));
      const looksAt = (one: string) =>
        one === TRIES
          ? "how often somebody has tried"
          : one === SENT
            ? "what was sent"
            : "who is asking";
      ask(
        question(
          "next",
          `What comes right after ${label}?`,
          `“${subject.name}” looks at ${looksAt(label)}. After it comes “${line[at + 1]?.name}”, which looks at ${looksAt(next)}: whoever is stopped before does not get that far.`,
          item,
        ),
        only(upper(next)),
        [...labels, ...shuffled(elsewhere, random)]
          .filter(isOffered)
          .map((one) => only(upper(one))),
      );
    }
  }

  /* What still works if nobody is logged in? The most serious ones first. */
  const every = [...traced.values()].flatMap((one) => {
    const start = one.flow.starts.find(isHere);
    const { login } = one.target.lock ?? one.route.lock;
    return start && !IN_OR_OUT(one.flow)
      ? [{ ...one, start, login, name: nameIn(one, start) }]
      : [];
  });
  const harmOf = ({ route, target }: Traced) =>
    changing(target.steps).length === 0 ? 2 : route.method === "DELETE" ? 0 : 1;
  const refused = every.filter(({ login }) => login === "required");
  const tellsRole = (one: Traced & { name: string }) =>
    sharesWord(roles.join(" "), `${one.name} ${addressOf(one)}`);
  const free = every
    // One that can refuse somebody all the same looks at something else than a login.
    .filter(({ login, target }) => login === "not_required" && refusalsOf(target).length === 0)
    .sort((a, b) => harmOf(a) - harmOf(b));
  for (const [rank, one] of free.entries()) {
    const place = one.target.steps.find(({ kind }) => kind === "controller")?.place?.path;
    const item = map.items.get(`controllers:${place}`) ?? map.items.get(`checks:${place}`);
    if (!item?.threads.has(one.thread)) continue;
    const isReading = harmOf(one) === 2;
    const wrong = pick(
      aDeed(one),
      shuffled(refused, random)
        // The same words for something else would be right and wrong.
        .filter(({ name }) => every.every((own) => own.login === "required" || own.name !== name))
        .filter((own) => tellsRole(one) || !tellsRole(own))
        // "See own account (as patient)": that this needs a login can be read.
        .filter((own) => !/\b(own|mine|me)\b|\(as /.test(`${own.name} ${addressOf(own)}`))
        // Reading among things that are changed would be the odd one out.
        .filter((own) => (harmOf(own) === 2) === isReading)
        .map(aDeed),
    );
    ask(
      {
        kind: "open",
        text: "Nobody is logged in. Which of these does the server still do?",
        about: { name: "Without a login", detail: "" },
        why: `Nothing on the way of “${one.name}” asks for a login, so whoever knows its address can send it${isReading ? "" : ", also without the page"}. The others have to pass a login check first.`,
        light: () => lightOf(new Set([one.thread]), item),
        item: item.key,
        thing: item.code,
        rank,
        // Another question about one of the others would say that it needs a login.
        touches: [NO_LOGIN, ...[aDeed(one), ...wrong].map(({ detail }) => `${detail} ${CHECKS}`)],
      },
      aDeed(one),
      wrong,
    );
  }

  /* What needs this part? */
  const unsure = overview.flows.filter(({ id }) => !traced.has(id));
  const isLost = unsure.some(({ pageIds, sharedIds }) => pageIds.length + sharedIds.length === 0);
  const sentFrom = (item: Item) =>
    [...traced.values()].filter(({ flow }) =>
      flow.starts.some(({ pageId }) => item.ids.includes(pageId ?? "")),
    );
  /** Pages that send requests of their own, not only to get in or out, and all of these are known. */
  const clearPages = land("pages").filter(
    (item) =>
      !isLost &&
      item.addresses.length > 0 &&
      item.addresses.every(({ path }) => path !== "*") &&
      !/not ?found|404/i.test(`${item.code} ${nameOf(item)}`) &&
      sentFrom(item).some(({ flow }) => !IN_OR_OUT(flow)) &&
      overview.pages.every(
        ({ flowIds, id }) => !item.ids.includes(id) || flowIds.every((flow) => traced.has(flow)),
      ),
  );
  const modelsOf = ({ target }: Traced) =>
    new Set(target.steps.filter(({ kind }) => kind === "database").map(modelOf));
  /** About the same things: otherwise the right one is the odd one out. */
  const isNear = (a: Traced, b: Traced) =>
    areaOf(a.route) === areaOf(b.route) || isSame(modelsOf(a), modelsOf(b));
  for (const key of ["checks", "controllers", "services"] as const) {
    for (const item of land(key)) {
      for (const [name, threads] of item.functions) {
        const uses = [...traced.values()]
          .filter(({ thread }) => threads.has(thread))
          .flatMap((one) =>
            one.target.steps
              .filter((step) => step.name === name && step.place?.path === item.path)
              .map((step) => ({ one, step })),
          );
        // A part of one request says what it is for with its name.
        if (new Set(uses.map(({ one }) => one.route.id)).size < 2) continue;
        const isGuard = uses.some(({ one, step }) => step === loginCheckOf(one));
        const purposes = new Set(
          uses.map(({ one, step }) =>
            step.kind !== "check"
              ? doingOf(name)
              : isGuard
                ? purposeOf(step, one, guards)
                : // Nearly every form needs a check of what was sent.
                  null,
          ),
        );
        const [purpose = null] = purposes;
        // Nobody can say what depends on something that has only a name.
        if (purposes.size !== 1 || purpose === null) continue;
        const label = upper(purpose);
        const about = { name: label, detail: `${name} in ${item.code}` };
        // It is on their way every time, and not only after an error.
        const always = new Set(uses.filter(({ step }) => !step.sometimes).map(({ one }) => one));
        const mine = deeds.filter(
          ({ flow, name: own, thread }) =>
            [...always].some((one) => one.thread === thread) &&
            !IN_OR_OUT(flow) &&
            !sharesWord(own, `${label} ${name}`),
        );
        const deed = shuffled(mine.slice(0, 3), random)[0];
        if (!deed) continue;
        const common = {
          about,
          rank: deed.rank,
          light: () => lightOf(threads, item),
          item: item.key,
          thing: item.code,
          touches: [about.detail, ...(isGuard ? [GUARD, `${addressOf(deed)} ${CHECKS}`] : [])],
        };
        const workOf = ({ target }: Traced) =>
          target.steps.find(({ kind }) => kind === "controller")?.name;
        const otherWayOf = (one: Deed) => {
          const other = loginCheckOf(one);
          return isGuard && other
            ? `“${one.name}” is guarded by another one, “${other.name}”.`
            : `“${one.name}” does not: it is done by “${workOf(one) ?? one.flow.title}”, and that never calls it.`;
        };

        const safe = shuffled(
          deeds.filter(
            (one) =>
              !threads.has(one.thread) &&
              !IN_OR_OUT(one.flow) &&
              // That it can be changed without a login is a question of its own.
              !(
                isGuard &&
                (one.target.lock ?? one.route.lock).login !== "required" &&
                changing(one.target.steps).length > 0
              ),
          ),
          random,
        ).sort((a, b) => Number(isNear(b, deed)) - Number(isNear(a, deed)));
        const wrongDeeds = pick(aDeed(deed), safe.map(aDeed));
        const [tempting] = safe;
        if (tempting && isNear(tempting, deed)) {
          ask(
            {
              ...common,
              kind: "actions",
              text: isGuard
                ? "Which of these does this check guard?"
                : "If this breaks, which of these could fail?",
              why: `“${deed.name}” goes through “${name}”. ${otherWayOf(tempting)}`,
            },
            aDeed(deed),
            wrongDeeds,
          );
        }

        const page = pageOf.get(deed.start.pageId ?? "");
        // On every page: then no page is surely safe.
        const isEverywhere = land("shared").some((part) =>
          [...part.threads].some((one) => threads.has(one)),
        );
        if (isEverywhere || !page || sharesWord(nameOf(page), `${label} ${name}`)) continue;
        const wrongPages = shuffled(
          clearPages.filter(
            (one) =>
              [...one.threads].every((thread) => !threads.has(thread)) &&
              sentFrom(one).some((own) => isNear(own, deed)),
          ),
          random,
        );
        const [other] = wrongPages;
        const sends = other && sentFrom(other).find((own) => isNear(own, deed));
        const start = sends?.flow.starts.find(({ pageId }) => other?.ids.includes(pageId ?? ""));
        if (!other || !sends || !start) continue;
        ask(
          {
            ...common,
            kind: "pages",
            text: "If this breaks, on which of these pages could a request fail?",
            why: `On ${nameOf(page)}, “${deed.name}” goes through “${name}”. ${nameOf(other)} sends other requests, such as “${nameIn(sends, start)}”.`,
          },
          aPage(page),
          wrongPages.map(aPage),
          MOST_WRONG,
        );
      }
    }
  }
  return found;
}

/** The same question again, in this quiz or a later one. */
export const keyOf = ({ about, choices, kind }: Question) => {
  const right = choices.find(({ isRight }) => isRight);
  // Which check asks for a login is the same for every request. Which one is open is not.
  if (kind === "login") return `${kind} ${right?.text}`;
  return kind === "open"
    ? `${kind} ${right?.detail}`
    : `${kind} ${ONCE.has(kind) ? "" : `${about.name} ${about.detail}`}`;
};

/** Three to five different ones, or null: then there is too little that is certain. */
export function quizOf(
  data: ProjectData,
  /** Everything. */
  map: ProjectMap,
  /** Without what the user has hidden. */
  shown: Pick<ProjectMap, "items"> = map,
  random: Random = Math.random,
  /** What was asked before. When too little is left, it starts again. */
  before: ReadonlySet<string> = new Set(),
): Question[] | null {
  const fair = () =>
    questionsOf(data, map, random)
      .filter(({ item }) => shown.items.has(item))
      .map((question) => ({ question, at: question.rank + random() * LUCK }))
      .sort((a, b) => a.at - b.at)
      .map(({ question }) => question);

  const choose = (from: readonly Question[]): Question[] | null => {
    const chosen: Question[] = [];
    const touched = new Set<string>();
    const answers = new Set<string>();
    const answerOf = ({ choices, kind }: Question) =>
      `${kind} ${choices.find(({ isRight }) => isRight)?.text}`;
    const kinds = shuffled([...new Set(from.map(({ kind }) => kind))], random);
    for (let round = 0; round < MOST_OF_A_KIND; round += 1) {
      for (const kind of kinds) {
        if (chosen.length === QUIZ_LENGTH || (round > 0 && ONCE.has(kind))) continue;
        const next = from.find(
          (question) =>
            question.kind === kind &&
            // The same answer to the same question a second time would teach nothing.
            !answers.has(answerOf(question)) &&
            !chosen.some((one) => keyOf(one) === keyOf(question)) &&
            question.touches.every((one) => !touched.has(one)),
        );
        if (!next) continue;
        for (const one of next.touches) touched.add(one);
        answers.add(answerOf(next));
        chosen.push(next);
      }
    }
    return chosen.length >= LEAST_LENGTH &&
      new Set(chosen.map(({ kind }) => kind)).size >= LEAST_KINDS
      ? chosen
      : null;
  };
  // Which ones fit together depends on chance. Making them takes time, and choosing takes none.
  const sets: Question[][] = [];
  const longest = (order: (all: Question[]) => Question[]): Question[] | null => {
    let best: Question[] | null = null;
    for (let i = 0; i < TRIES_TO_FIT && best?.length !== QUIZ_LENGTH; i += 1) {
      const next = choose(order((sets[i % SETS] ??= fair())));
      if (next && next.length > (best?.length ?? 0)) best = next;
    }
    return best;
  };
  const isNew = (question: Question) => !before.has(keyOf(question));
  return (
    longest((all) => all.filter(isNew)) ??
    longest((all) => [...all.filter(isNew), ...all.filter((question) => !isNew(question))])
  );
}
