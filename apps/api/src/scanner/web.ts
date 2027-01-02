import {
  type Browser,
  type Cell,
  type Instance,
  type Reply,
  type Sent,
  addressOf,
  bothProve,
  isAboutLogin,
  isWaiting,
  isAboutWho,
  isSentence,
  isShortError,
  isTold,
} from "./browser.js";
import type {
  EffectFact,
  EndingFact,
  FlowFact,
  FormFact,
  GapCode,
  LockFact,
  PageFact,
  RouteFact,
  ScreenFact,
  SharedFact,
  Spot,
  StartFact,
  StepFact,
} from "./facts.js";
import { flowKey, pageKey, sharedKey } from "./keys.js";
import { Machine } from "./machine.js";
import { isRoleField, isRoleName, roleOfFlag } from "./texts.js";
import {
  type Page,
  type React,
  type Rendering,
  type Trigger,
  isRouterPart,
  typesOf,
} from "./react.js";
import {
  type Control,
  type Fn,
  type Store,
  type Val,
  NULL,
  isStr,
  itemsOf,
  join,
  optionsOf,
  sameValue,
  snapshot,
  unk,
  UNDEF,
  type Piece,
  type Proof,
} from "./values.js";

/**
 * Goes through a website: opens every page, does everything that can be done
 * on it, and notes which requests leave and what comes of each answer.
 */

const PAGE_STEPS = 400_000;
const START_STEPS = 120_000;
const MAX_ROUNDS = 6;
/** `if (step === 3) await register()` */
const STEPS: ReadonlySet<unknown> = new Set([0, 1, 2, 3, 4]);
/** The part of the time after which nothing new is looked for. */
const EXPLORING = 0.5;
const MAX_PAGES = 300;
const MAX_SCREENS = 6_000;

export interface Target {
  route: RouteFact | null;
  path: string;
  gap: GapCode | null;
  /** False if the address of the server is not known, and only the end of the path fits. */
  certain: boolean;
}

export interface Server {
  targets(method: string, urls: readonly Piece[]): Target[];
  /** All requests of the website, before the first one is compared with the routes. */
  learn(sent: readonly { method: string; urls: readonly Piece[] }[]): void;
  body(ending: EndingFact): Val;
  /** Answers that a request does not get if this is so about its fields. */
  never(route: RouteFact, proofs: readonly Proof[]): ReadonlySet<EndingFact>;
}

export interface Website {
  pages: PageFact[];
  shared: SharedFact[];
  flows: FlowFact[];
  forms: FormFact[];
  list: Spot | null;
  entry: Spot | null;
  isCut: boolean;
  /** Functions that are shown or used, for the roles of files. */
  parts: Spot[];
}

interface Mounted {
  page: Page;
  fact: PageFact;
  rendering: Rendering;
}

interface Found {
  sent: Sent;
  mounted: Mounted;
  trigger: Trigger;
}

const ORDER: readonly StartFact["trigger"][] = [
  "load",
  "click",
  "submit",
  "change",
  "timer",
  "other",
];
const LOGIN_PATH = /(^|[/_-])(log-?in|sign-?in|auth|authenticate)([/_-]|$)/i;

export class Walk {
  readonly #machine: Machine;
  #isCut = false;
  #screens = 0;
  /** State that the page shows as a message. */
  #told = new Set<Cell>();
  #mounted: readonly Mounted[] = [];
  /** With this answer, showing the page ends with an error. */
  #isBroken = false;
  /** Nobody can say that the page does not react: it may break, or does something by itself. */
  #hasDoubt = false;

  constructor(
    readonly browser: Browser,
    readonly react: React,
    readonly app: string,
    readonly server: Server,
  ) {
    this.#machine = browser.machine;
  }

  run(): Website {
    const root = this.react.roots.at(-1);
    const empty: Website = {
      pages: [],
      shared: [],
      flows: [],
      forms: [],
      list: null,
      entry: root?.place ?? null,
      isCut: false,
      parts: [],
    };
    if (!root) return empty;

    let mounted: Mounted[] = [];
    let found: Found[] = [];

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const pages = this.#pages(root.elem);
      const before = { mounted, found };
      mounted = [];
      found = [];
      let changed = false;
      let isWhole = true;

      for (const page of pages) {
        const rendering = this.#open(root.elem, page);
        if (!rendering) continue;
        const one = { page, fact: this.#pageFact(page), rendering };
        mounted.push(one);

        for (const trigger of rendering.triggers) {
          // Without time, a page is at least in the list.
          if (this.#isShort()) {
            isWhole = false;
            break;
          }
          this.browser.sent = [];
          const { lasting } = this.#follow(trigger);
          for (const sent of this.browser.sent) found.push({ sent, mounted: one, trigger });
          changed = this.#keep(lasting, round) || changed;
        }
      }

      // What the last whole round has found is more than half of a new one.
      if (!isWhole && round > 0) ({ mounted, found } = before);
      if (!isWhole || (changed && this.#isShort())) {
        this.#isCut = true;
        break;
      }
      if (!changed) break;
    }

    this.#mounted = mounted;
    const shared = this.#shared(mounted);
    for (const one of mounted) one.fact.lock = this.#lock(one);
    const flows = this.#flows(found, shared);
    const parts = new Map<string, Spot>();
    for (const { rendering } of mounted) {
      for (const { fn } of rendering.instances)
        parts.set(Machine.placeOf(fn).join(":"), Machine.placeOf(fn));
    }

    const starting = new Set(flows.flatMap(({ starts }) => starts.map((start) => start.shared)));
    return {
      pages: [...new Map(mounted.map(({ fact }) => [fact.key, fact])).values()],
      // `App` around all pages is the whole website, and no part of it, unless it asks for something.
      shared: [...shared.values()].filter(({ key, name }) => !APP.test(name) || starting.has(key)),
      flows,
      forms: this.#forms(mounted, found),
      list: mounted.find(({ page }) => page.place)?.page.place ?? null,
      entry: root.place,
      isCut: this.#isCut || mounted.some(({ rendering }) => rendering.isCut),
      parts: [...parts.values()],
    };
  }

  /** Looking for more takes half of the time at most: the rest is for what the pages show. */
  #isShort(): boolean {
    return this.#machine.isLate(EXPLORING);
  }

  /* --------------------------------------------------------------- Pages */

  /** Every page of the app. A list of routes inside of a page adds more of them. */
  #pages(root: Val): Page[] {
    const pages: Page[] = [];
    const seen = new Set<string>();
    const queue: Page[] = [{ path: "", chain: [], shown: null, place: null }];

    while (queue.length > 0 && pages.length < MAX_PAGES) {
      const page = queue.shift() as Page;
      const rendering = this.#open(root, page);
      const found = rendering?.found ?? [];

      for (const one of found) {
        const key =
          one.chain
            .map(
              ({ list, records }) =>
                `${list}>${records.map(({ path, place }) => `${path}@${place?.join(":") ?? ""}`).join()}`,
            )
            .join("|") + one.path;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(one);
      }

      if (found.length > 0) continue;
      if (page.chain.length === 0) {
        // No router: the app is one page.
        const first = rendering?.instances.at(0);
        pages.push({ ...page, path: "", shown: first?.elem ?? null });
      } else if (!this.#isRedirect(page)) {
        pages.push(page);
      }
    }

    if (queue.length > 0) this.#isCut = true;
    return pages;
  }

  /** `<Route path="/" element={<Navigate to="/home" />} />` shows nothing. */
  #isRedirect({ shown }: Page): boolean {
    return (
      shown !== null &&
      typesOf(shown).some(
        (one) =>
          one.k === "lib" && (isRouterPart(one, "Navigate") || isRouterPart(one, "Redirect")),
      )
    );
  }

  #open(root: Val, page: Page): Rendering | undefined {
    const { value, isOver } = this.#machine.attempt(PAGE_STEPS, () =>
      this.react.render(root, page),
    );
    if (isOver) this.#isCut = true;
    return value;
  }

  #pageFact({ path, shown }: Page): PageFact {
    const fn = shown ? typesOf(shown).find((one): one is Fn => one.k === "fn") : undefined;
    const name = fn ? Machine.nameOf(fn) : "";
    const address = (path === "" ? "/" : path).replaceAll("\uE000", "…");
    return {
      key: pageKey(this.app, address, name),
      app: this.app,
      path: address,
      name,
      place: fn ? Machine.placeOf(fn) : (shown?.place ?? null),
      lock: { login: "not_required", role: null, place: null },
    };
  }

  /* -------------------------------------------------------------- Starts */

  #follow(trigger: Trigger): { lasting: Map<Store, Map<string, Val>> } {
    const machine = this.#machine;
    const { browser } = this;
    browser.leaves = false;
    const { value, isOver } = machine.attempt(START_STEPS, () => {
      machine.watching = true;
      return machine.explore(() => browser.begin(trigger.start, trigger.run));
    });
    if (isOver) this.#isCut = true;
    return { lasting: value ?? new Map() };
  }

  /** What a start can do to the state can have happened before any other one. */
  #keep(lasting: Map<Store, Map<string, Val>>, round: number): boolean {
    let changed = false;
    for (const [store, names] of lasting) {
      for (const [name, value] of names) {
        const before = store.get(name);
        // Beyond some depth it no longer matters, or this would never come to an end.
        const isNew = (one: Val) =>
          !before ||
          !optionsOf(before).some(
            (known) =>
              sameValue(known, one, 0, true) ||
              // A list that grows with every message says nothing new.
              (round > 1 && shapeOf(known) === shapeOf(one)),
          );
        if (!optionsOf(value).some(isNew)) continue;
        const next = before ? join(before, value) : value;
        // A menu with very many items: the first of them say more than "it can be anything".
        if (next.k === "unk" && before?.k === "any") continue;
        store.set(name, next);
        changed = true;
      }
    }
    return changed;
  }

  /* -------------------------------------------------------- Shared parts */

  /** What every page has: the frames around the pages, and what stands right inside of them. */
  #shared(mounted: readonly Mounted[]): Map<unknown, SharedFact> {
    const all = new Map<unknown, { count: number; fn: Fn }>();
    if (mounted.length < 2) return new Map();

    for (const { rendering } of mounted) {
      const { instances, listers } = rendering;
      const isLister = (one: Instance) => listers.some(({ id }) => id === one.id);
      const page = instances.find(({ isPage }) => isPage);
      const frames = new Set<string>();
      for (let at = (page ?? listers.at(-1))?.parent ?? null; at; at = at.parent) frames.add(at.id);
      for (const one of listers) frames.add(one.id);
      const own = new Set<unknown>();

      for (const one of instances) {
        if (one === page || isLister(one)) continue;
        const maker = one.elem.owner as Instance | null | undefined;
        const isInside = page ? this.#within(one, page) : false;
        if (isInside) continue;
        if (frames.has(one.id) || !maker || frames.has(maker.id)) own.add(one.fn.code);
        if (own.has(one.fn.code) && !all.has(one.fn.code))
          all.set(one.fn.code, { count: 0, fn: one.fn });
      }
      for (const code of own) (all.get(code) as { count: number }).count += 1;
    }

    const shared = new Map<unknown, SharedFact>();
    for (const [code, { count, fn }] of all) {
      if (count < mounted.length) continue;
      const place = Machine.placeOf(fn);
      const name = Machine.nameOf(fn);
      shared.set(code, { key: sharedKey(this.app, place[0], name), app: this.app, name, place });
    }
    return shared;
  }

  #isFrame({ id }: Instance, { rendering }: Mounted): boolean {
    const page = rendering.instances.find(({ isPage }) => isPage);
    for (let at = page?.parent ?? null; at; at = at.parent) if (at.id === id) return true;
    return false;
  }

  #within(instance: Instance, outer: Instance): boolean {
    for (let at: Instance | null = instance; at; at = at.parent)
      if (at.id === outer.id) return true;
    return false;
  }

  /* --------------------------------------------------------------- Locks */

  /** A page that sends a visitor without a login to the login page. */
  #lock({ rendering, fact }: Mounted): LockFact {
    const { browser, react } = this;
    const away: { to: Val; place: Spot; control: readonly Control[] }[] = [];
    if (LOGIN_PATH.test(fact.path)) return fact.lock;

    for (const one of [...rendering.redirects, ...rendering.moves]) {
      const { to, instance, place, control, isCertain } = one;
      // A page that always goes on to another one has nothing to protect.
      if (isCertain) continue;
      away.push({ to, place: instance ? Machine.placeOf(instance.fn) : place, control });
    }

    react.leaving = (to, place, control) => away.push({ to, place, control });
    try {
      for (const trigger of rendering.triggers) {
        if (!trigger.isEffect) continue;
        this.#machine.attempt(START_STEPS, () => {
          this.#machine.explore(() => browser.begin(trigger.start, trigger.run));
        });
      }
    } finally {
      react.leaving = null;
    }

    const login = away.find(({ to }) =>
      optionsOf(to).some((one) => LOGIN_PATH.test(addressOf(one) ?? "")),
    );
    const roles = away.flatMap(({ control, place, to }) => {
      const role = control.map(roleIn).findLast((one) => one !== undefined);
      return role === undefined || optionsOf(to).every((one) => addressOf(one) === fact.path)
        ? []
        : [{ role, place }];
    });
    const [first] = roles;
    if (!login && !first) {
      // `token ? <Orders /> : <LoggedOut />`: nobody is sent away, but the page is not shown.
      const page = rendering.instances.find(({ isPage }) => isPage);
      const asked = (page?.elem.control ?? []).filter(
        (one) =>
          one.open &&
          one.caught === null &&
          one.holds !== (one.isNot === true) &&
          isAboutLogin(one) &&
          !isWaiting(one),
      );
      if (page && asked.length > 0 && !LOGIN_PATH.test(fact.path)) {
        // Only a login that the browser keeps is surely missing for a visitor. State with such a
        // name can also mean that something still loads, and `/` often has another page for them.
        return asked.some(({ auth }) => auth) && fact.path !== "/"
          ? { login: "required", role: null, place: page.elem.place }
          : { login: "unknown", role: null, place: null };
      }
      // `!token ? <Login /> : <Cart />`: this is what visitors get, and there is another page.
      // `user ? <Navigate to="/" /> : <Register />` is open to all of them.
      const isForVisitors = (page?.elem.control ?? []).some(
        (one) => one.open && !isWaiting(one) && isAboutLogin({ ...one, holds: !one.holds }),
      );
      if (isForVisitors && away.length === 0) return { login: "unknown", role: null, place: null };
      // It breaks without something that the browser keeps, for example after a login.
      const [need] = rendering.needs;
      if (need) return { login: "unknown", role: null, place: null };
      // It sends people away who may not have a login, or nobody knows where to.
      const isOpen = !away.some(({ to, control }) => mayAskForLogin(to, control));
      return isOpen ? fact.lock : { login: "unknown", role: null, place: null };
    }
    // A page for visitors sends everyone else away, to a page that is not the login page.
    if (!login)
      return { login: "required", role: first?.role ?? null, place: first?.place ?? null };
    return { login: "required", role: first?.role ?? null, place: login.place };
  }

  /* --------------------------------------------------------------- Flows */

  #flows(found: readonly Found[], shared: ReadonlyMap<unknown, SharedFact>): FlowFact[] {
    const groups = new Map<string, { method: string; targets: Target[]; found: Found[] }>();

    this.server.learn(found.map(({ sent }) => sent));
    for (const one of found) {
      const { sent } = one;
      const targets = this.server.targets(sent.method, sent.urls);
      const key = JSON.stringify([sent.place, sent.method, targets.map(({ path }) => path).sort()]);
      const group = groups.get(key);
      if (group) group.found.push(one);
      else groups.set(key, { method: sent.method, targets, found: [one] });
    }

    const later: (() => void)[] = [];
    const flows = [...groups.values()].map(({ method, targets, found: all }): FlowFact => {
      const [{ sent }] = all as [Found];
      const starts = new Map<string, { fact: StartFact; from: Found }>();
      const cached = new Map<string, StartFact>();
      for (const one of all) {
        const fact = this.#startFact(one, shared);
        // Two parts of a page ask the same question: the library sends it once.
        const question = `${fact.page} ${fact.shared} ${one.sent.cache}`;
        const asked = one.sent.cache !== null ? cached.get(question) : undefined;
        if (asked) {
          asked.sometimes &&= fact.sometimes;
          continue;
        }
        cached.set(question, fact);
        const key = JSON.stringify({ ...fact, sometimes: null });
        const known = starts.get(key);
        if (known) {
          known.fact.sometimes &&= fact.sometimes;
          const proofs = bothProve(known.from.sent.proofs, one.sent.proofs);
          known.from = { ...known.from, sent: { ...known.from.sent, proofs } };
        } else starts.set(key, { fact, from: one });
      }
      const sorted = [...starts.values()].sort(
        ({ fact: a }, { fact: b }) =>
          ORDER.indexOf(a.trigger) - ORDER.indexOf(b.trigger) ||
          Number(a.shared !== null) - Number(b.shared !== null),
      );
      const [first, ...others] = sorted.map(({ from }) => from) as [Found, ...Found[]];
      const facts = targets.map((target) => this.#target(target, first));
      // The first start of every request comes before the second one of any: there is a limit.
      later.push(() => {
        for (const [at, target] of targets.entries()) {
          const fact = facts[at] as FlowFact["targets"][number];
          fact.others = this.#others(target, others, fact);
        }
      });
      return {
        // The caller makes it unique among all apps.
        key: flowKey(
          sent.place[0],
          sent.name,
          method,
          targets.map(({ path }) => path),
        ),
        app: this.app,
        method,
        name: sent.name,
        place: sent.place,
        fields: [...new Set(all.flatMap((one) => one.sent.fields))],
        more: all.some((one) => one.sent.more),
        starts: sorted.map(({ fact }) => fact),
        targets: facts,
      };
    });
    for (const run of later) run();
    return flows;
  }

  /** What the other starts do with the answers, if it is not the same. */
  #others(
    target: Target,
    starts: readonly Found[],
    first: FlowFact["targets"][number],
  ): FlowFact["targets"][number]["others"] {
    const keyOf = (screens: readonly ScreenFact[], offline: ScreenFact) =>
      JSON.stringify([screens, offline]);
    const same = keyOf(first.screens, first.offline);
    const ways = new Map<string, FlowFact["targets"][number]["others"][number]>();
    for (const [at, from] of starts.entries()) {
      const { screens, offline } = this.#target(target, from);
      const key = keyOf(screens, offline);
      if (key === same) continue;
      const way = ways.get(key) ?? { starts: [], screens, offline };
      way.starts.push(at + 1);
      ways.set(key, way);
    }
    return [...ways.values()];
  }

  #startFact(
    { sent, mounted, trigger }: Found,
    shared: ReadonlyMap<unknown, SharedFact>,
  ): StartFact {
    const { start } = sent;
    let part: SharedFact | undefined;
    let page: Instance | null = null;
    let top: Instance | null = null;
    for (let at: Instance | null = start.instance; at; at = at.parent) {
      top = at;
      if (at.isPage) {
        page = at;
        break;
      }
      part = shared.get(at.fn.code);
      // A frame around the page is only meant if it does the work itself.
      if (part && at !== start.instance && this.#isFrame(at, mounted)) part = undefined;
      if (part) break;
    }

    const { fact } = mounted;
    const steps: StepFact[] = [
      {
        kind: part ? "shared_part" : "page",
        name: part?.name ?? fact.name,
        place: part ? part.place : fact.place,
        at: null,
        depth: 0,
        sometimes: false,
        fields: [],
        gap: null,
      },
    ];
    const add = (kind: StepFact["kind"], name: string, place: Spot, at: Spot | null) =>
      steps.push({
        kind,
        name,
        place,
        at,
        depth: steps.length,
        sometimes: false,
        fields: [],
        gap: null,
      });
    const { node } = start.instance;
    if (start.instance !== (part ? top : page) && node) {
      add("component", node.name, node.place, node.at);
    }
    const { chain } = sent;
    for (const [index, { name, place, at }] of chain.entries()) {
      // A function that calls itself is one step.
      const before = chain[index - 1];
      if (before?.name === name && before.place.join() === place.join()) continue;
      add("browser_function", name, place, at);
    }

    return {
      page: part ? null : fact.key,
      shared: part?.key ?? null,
      trigger: start.trigger,
      place: start.place,
      // A click nearly always depends on what was typed. Nobody would expect that here.
      sometimes:
        start.trigger === "load" && (trigger.open > (page?.open ?? top?.open ?? 0) || !sent.isSure),
      steps,
    };
  }

  /* ------------------------------------------------------------- Screens */

  #target({ route, path, gap, certain }: Target, from: Found): FlowFact["targets"][number] {
    const never = route ? this.server.never(route, from.sent.proofs) : undefined;
    const screens = (route?.endings ?? []).map((ending) =>
      never?.has(ending)
        ? { effects: [], gap: "checked_before" as const }
        : this.#screen(from, { kind: "ending", ending, body: this.server.body(ending) }),
    );
    return {
      route: route?.key ?? null,
      path,
      gap,
      certain,
      screens,
      offline: this.#screen(from, { kind: "offline" }),
      others: [],
    };
  }

  /** Follows the start again, up to one answer, and looks at what the page does with it. */
  #screen({ sent, mounted, trigger }: Found, reply: Reply): ScreenFact {
    const { browser } = this;
    // Nobody knows whether it is a success: both can do something else on the page.
    if (reply.kind === "ending" && reply.ending.status === null && reply.ending.ok) {
      return { effects: [], gap: "screen_unknown" };
    }
    const machine = this.#machine;
    this.#screens += 1;
    if (this.#screens > MAX_SCREENS) return { effects: [], gap: "limit_reached" };
    const root = this.react.roots.at(-1)?.elem as Val;
    browser.goal = { sign: sent.sign, url: null, reply };
    browser.effects = [];
    browser.changes = [];
    browser.toasters = toastersOf(mounted);
    browser.unseen = [];
    browser.hasDoubt = false;
    this.#told = new Set();

    try {
      const { value, isOver } = machine.attempt(START_STEPS + 2 * PAGE_STEPS, () =>
        machine.aside((): ScreenFact => {
          machine.watching = true;
          const goal = { reached: false, base: 0 };
          machine.goal = goal;
          machine.explore(() => browser.begin(trigger.start, trigger.run));
          if (!goal.reached) return { effects: [], gap: "screen_unknown" };
          machine.goal = null;
          browser.isDone = false;
          this.#look(root, mounted, trigger, sent.start.instance);
          this.#seenLater();
          // The page breaks with this answer. What is there then cannot be said.
          if (this.#isBroken) return { effects: [], gap: "screen_unknown" };
          return this.#surely(this.#effects());
        }),
      );
      return isOver || !value
        ? { effects: [], gap: isOver ? "limit_reached" : "screen_unknown" }
        : value;
    } finally {
      browser.goal = null;
      browser.isAfter = false;
      browser.isQuiet = false;
      browser.isDone = false;
    }
  }

  /**
   * What somebody sees is only told if it surely happens. Checks with projects of strangers have
   * shown that half of the sentences with "could" were wrong, and that "the user is not told"
   * was wrong where the page is shown again. Then it is left out.
   */
  #surely(effects: readonly EffectFact[]): ScreenFact {
    const isReaction = ({ kind }: EffectFact) => kind === "message" || kind === "go_to";
    const sure = effects.filter((one) => one.certain || !isReaction(one));
    const isLeftOut = sure.length < effects.length;
    const hasDoubt = this.#hasDoubt || this.browser.hasDoubt;
    // After a success, "The page updates …" stays true, whatever else happens.
    const isOpen = hasDoubt && (this.browser.isFailure || effects.length === 0);
    if (!sure.some(isReaction) && (isLeftOut || isOpen)) {
      return { effects: [], gap: "screen_unknown" };
    }
    return { effects: sure, gap: null };
  }

  /** A message that this page has no place for waits for the next page, if that one has one. */
  #seenLater(): void {
    const { browser } = this;
    const ways = browser.effects.filter(({ kind }) => kind === "go_to");
    if (ways.length === 0 || browser.unseen.length === 0) return;
    for (const { pkg, text, certain, place } of browser.unseen) {
      const has = this.#mounted.filter(({ rendering }) => rendering.toasters.has(pkg));
      const pages = ways.flatMap((way) =>
        way.text === null ? has : this.#mounted.filter(({ fact }) => leadsTo(way.text, fact.path)),
      );
      if (!pages.some((one) => has.includes(one))) continue;
      const isSure = ways.every((way) => way.certain) && pages.every((one) => has.includes(one));
      browser.effects.push({
        kind: "message",
        text,
        names: [],
        place,
        certain: certain && isSure,
      });
    }
  }

  /** Shows the page again with everything that the answer has changed. */
  #look(root: Val, { page, rendering }: Mounted, trigger: Trigger, from: Instance): void {
    this.#isBroken = false;
    this.#hasDoubt = rendering.isSending;
    const { browser, react } = this;
    const machine = this.#machine;
    const sure: [Store, string, Val][] = [];
    const unsure: [Store, string, Val][] = [];

    for (const [store, names] of machine.written) {
      for (const [name, { sure: value, perhaps }] of names) {
        const before = store.get(name) ?? NULL;
        if (value && !sameValue(before, value)) sure.push([store, name, snapshot(value)]);
        const others = perhaps.filter((one) => !sameValue(value ?? before, one));
        if (others.length > 0) unsure.push([store, name, snapshot(join(...others))]);
      }
    }
    // What was done before the answer came is there as well.
    for (const [store, names] of machine.before) {
      for (const [name, value] of names) {
        if (!machine.written.get(store)?.has(name)) machine.write(store, name, value);
      }
    }
    machine.written.clear();

    if (sure.length + unsure.length === 0) return;
    browser.isAfter = true;
    const known = new Set(
      rendering.redirects.filter(({ isCertain }) => isCertain).map(({ place }) => place.join(":")),
    );
    // The part of the page where it started is there, whatever it depends on.
    const isCertainIn = ({ instances, triggers }: Rendering) => {
      const own = instances.find(({ id }) => id === from.id);
      const base = triggers.find(({ key }) => key === trigger.key)?.open ?? own?.open ?? 0;
      return ({ open, instance }: Rendering["texts"][number]) =>
        open === 0 ||
        (own !== undefined && instance !== null && open <= base && this.#within(instance, own));
    };
    const already = new Set(
      rendering.texts.filter(isCertainIn(rendering)).map(({ place }) => place.join(":")),
    );

    // `if (error) return <p>It failed.</p>; return <button …/>`: where the button is, it was not there.
    const sometimes = new Set(
      rendering.texts.filter(({ open }) => open > 0).map(({ place }) => place.join(":")),
    );
    const isNew = ({ value, open, place }: Rendering["texts"][number]) =>
      open === 0 && sometimes.has(place.join(":")) && isStr(value) && ABOUT_ERROR.test(value.v);

    for (const [writes, isSure] of [
      [sure, true],
      [unsure, false],
    ] as const) {
      if (writes.length === 0) continue;
      for (const [store, name, value] of writes) machine.write(store, name, value);
      const after = react.render(root, page);
      this.#hasDoubt ||= after.hasDoubt || isGivenMore(rendering, after);
      const wasBroken = new Set(rendering.broken.map(({ id }) => id));
      this.#isBroken ||=
        isSure && after.broken.some(({ id, isCertain }) => isCertain && !wasBroken.has(id));

      for (const { to, place, isCertain, control } of after.redirects) {
        const isTold = control.some(({ told }) => told);
        if ((isCertain || isTold) && !known.has(place.join(":"))) {
          known.add(place.join(":"));
          browser.goTo(to, place, isSure && isCertain);
        }
      }

      const isCertain = isCertainIn(after);
      for (const text of after.texts) this.#shown(text, isSure && isCertain(text));
      if (
        browser.isFailure &&
        isSure &&
        !browser.effects.some(({ kind }) => kind === "message" || kind === "go_to")
      ) {
        // Nothing tells the reason: take the first text that only an error shows.
        const only = after.texts.find(
          (text) =>
            isCertain(text) &&
            isStr(text.value) &&
            (isSentence(text.value.v) || isShortError(text.value.v)) &&
            (!already.has(text.place.join(":")) || isNew(text)),
        );
        // While something loads, other texts are missing as well: a title is no message.
        const isMessage =
          only &&
          (trigger.start.trigger !== "load" ||
            (isStr(only.value) && (ABOUT_ERROR.test(only.value.v) || isShortError(only.value.v))));
        if (isMessage) browser.message(only.value, only.place);
        else if (only) this.#hasDoubt = true;
      }

      this.#again(rendering, after, isSure);
    }
  }

  #shown({ value, place, instance }: Rendering["texts"][number], isCertain: boolean): void {
    const { browser } = this;
    const told = optionsOf(value).filter(isTold);
    if (told.length === 0 || told.some((one) => one.k === "prim" && !isStr(one))) return;
    // What an answer brings along is shown everywhere. Only words are messages.
    const isMessage = (one: Val) =>
      isStr(one) &&
      (isSentence(one.v) || (browser.isFailure && isShortError(one.v))) &&
      (one.own === true || one.raw === undefined);
    if (!browser.isFailure && !told.every(isMessage)) return;
    const change = browser.changes.find(({ cell }) => contains(cell.store.get("value"), value));
    if (change) this.#told.add(change.cell);
    const isOwner = change?.cell.instance && change.cell.instance.id === instance?.id;
    browser.message(value, isOwner && change.via ? change.via : place, isCertain);
  }

  /** Effects that run again because what they depend on has changed: `if (user) navigate("/")`. */
  #again(before: Rendering, after: Rendering, isSure: boolean): void {
    const { browser } = this;
    browser.isQuiet = true;
    const old = new Map(before.triggers.map((one) => [one.key, one]));

    for (const trigger of after.triggers) {
      const known = old.get(trigger.key);
      if (!trigger.isEffect || !known?.deps || !trigger.deps || sameValue(known.deps, trigger.deps))
        continue;
      const from = browser.effects.length;
      const changes = [...browser.changes];
      this.#machine.explore(() => {
        const { value, errors } = this.#machine.guard(() =>
          browser.begin(trigger.start, trigger.run),
        );
        // `useEffect(() => setCount(orders.filter(…).length), [orders])` with an answer that is no list
        this.#isBroken ||= isSure && value === null && errors.length > 0;
      });
      browser.changes = changes;
      browser.effects = browser.effects.filter(
        ({ kind }, at) => at < from || kind === "go_to" || kind === "message",
      );
      if (!isSure) for (const one of browser.effects.slice(from)) one.certain = false;
    }
    browser.isQuiet = false;
  }

  #effects(): EffectFact[] {
    const { effects } = this.browser;
    const changes = this.browser.changes.filter(({ cell }) => !this.#told.has(cell));
    const sure = changes.filter(({ isCertain }) => isCertain);
    const first = sure[0] ?? changes[0];
    if (!first) return effects;
    const names = [...new Set(changes.flatMap((one) => one.names))].filter((name) =>
      /^[\w$.-]{1,100}$/.test(name),
    );
    const known = effects.find(({ kind }) => kind === "update");
    if (known) known.names = names;
    else
      effects.push({
        kind: "update",
        text: null,
        names,
        certain: sure.length > 0,
        place: first.place,
      });
    return effects;
  }

  /* --------------------------------------------------------------- Forms */

  /** A form that says that something was sent, although nothing leaves the page. */
  #forms(mounted: readonly Mounted[], found: readonly Found[]): FormFact[] {
    const forms = new Map<string, FormFact>();
    const sending = new Set(found.map(({ trigger }) => trigger.key));

    for (const { rendering, fact } of mounted) {
      for (const trigger of rendering.triggers) {
        if (!trigger.isForm || sending.has(trigger.key)) continue;
        if (!this.#claims(trigger)) continue;
        const { instance, place } = trigger.start;
        forms.set(place.join(":"), {
          page: fact.key,
          name: instance.node?.name ?? "",
          place,
        });
      }
    }
    return [...forms.values()];
  }

  #claims(trigger: Trigger): boolean {
    const { browser } = this;
    const machine = this.#machine;
    // A made-up answer that is there from the start, so that messages are noted.
    browser.goal = {
      sign: "",
      url: null,
      reply: {
        kind: "ending",
        ending: {
          status: 200,
          ok: true,
          messages: [],
          more: false,
          fields: [],
          place: null,
          handler: null,
          steps: [],
        },
        body: unk(),
      },
    };
    browser.effects = [];
    browser.changes = [];
    browser.leaves = false;
    try {
      machine.attempt(START_STEPS, () => {
        machine.watching = true;
        machine.goal = { reached: true, base: 0 };
        machine.explore(() => browser.begin(trigger.start, trigger.run));
      });
      const { effects, changes, leaves } = browser;
      const isOwn = !leaves && effects.every(({ kind }) => kind === "message");
      // One more line of a list: another button can send all of them.
      const isKept = changes.some(({ cell }) =>
        optionsOf(cell.store.get("value") ?? UNDEF).some(({ k }) => k === "arr"),
      );
      const says = effects.some(
        ({ kind, place }) => kind === "message" && !browser.complaints.has((place ?? []).join(":")),
      );
      const marks = changes.some(({ names }) =>
        names.some((name) => /^(is)?(sent|submitted|success|done|thank)/i.test(name)),
      );
      return isOwn && !isKept && (says || marks);
    } finally {
      browser.goal = null;
    }
  }
}

const ABOUT_ERROR =
  /\b(errors?|failed|failure|could ?n[o'’]t|can ?not|can['’]t|unable|wrong|not found|try again|oops)\b/i;
/** What everybody calls the component around everything. */
const APP = /^(App|Application|Root)$/;
const ROLE = /^(?!.*(log|sign|auth|true|false|null|undefined))[a-z][a-z _-]{1,30}$/i;

/** `user.role === "admin"`, `user.isAdmin` */
function roleIn({ cmp, cmpOf, names, holds, isNot }: Control): string | undefined {
  // Whoever has this role is the one that is sent away.
  if (holds !== (isNot === true)) return undefined;
  if (cmp !== undefined && ROLE.test(cmp) && isRoleName(cmp) && isRoleField(cmpOf)) return cmp;
  return [...names].map(roleOfFlag).find(Boolean);
}

/** `if (!token)`, or an address that nobody knows. `if (token)` is for who has a login. */
function mayAskForLogin(to: Val, control: readonly Control[]): boolean {
  const isMissing = ({ holds, isNot }: Control) => holds === (isNot === true);
  const own = control.filter((one) => one.caught === null && isAboutWho(one));
  if (own.length > 0) return own.some(isMissing);
  return optionsOf(to).some((one) => one.k === "unk");
}

/** Null: a part of the page could not be followed, so nobody knows. */
/** A part of a package gets something new: nobody can say that it does not show it. */
const isGivenMore = (before: Rendering, after: Rendering) =>
  [...after.given].some(([at, values]) => {
    const known = before.given.get(at);
    return !known || values.some((one, index) => !sameValue(known[index] ?? UNDEF, one));
  });

const toastersOf = ({ rendering }: Mounted): ReadonlySet<string> | null =>
  rendering.isCut || rendering.hasUnknown ? null : rendering.toasters;

/** `/users/7` is the page `/users/:id`. */
function leadsTo(to: string | null, path: string): boolean {
  const [a, b] = [to ?? "", path].map((one) => one.replace(/\/+$/, "").split("/"));
  return (
    a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    b.every((part, at) => part.startsWith(":") || part === a[at] || a[at] === "…")
  );
}

/** What a value looks like, without what is in it. */
function shapeOf(value: Val): string {
  switch (value.k) {
    case "prim":
      // A number that counts up would never come to an end. The steps of a form are only a few.
      return typeof value.v === "number" && !STEPS.has(value.v)
        ? "number"
        : `${typeof value.v} ${value.v}`;
    case "arr":
      return `arr ${itemsOf(value).items.length > 0}`;
    case "obj":
      return `obj ${[...value.props]
        .map(([name, one]) => `${name}${one.k === "prim" ? shapeOf(one) : ""}`)
        .sort()
        .join()}`;
    default:
      return value.k;
  }
}

/** The value, or one that says the same, is somewhere in there. */
function contains(value: Val | undefined, part: Val, depth = 0): boolean {
  if (!value || depth > 5) return false;
  if (value === part) return true;
  if (part.k === "any") return part.options.some((one) => contains(value, one, depth + 1));
  switch (value.k) {
    case "prim":
      return part.k === "prim" && value.told !== undefined && value.v === part.v;
    case "unk":
      return part.k === "unk" && value.told !== undefined && value.told === part.told;
    case "any":
      return value.options.some((one) => contains(one, part, depth + 1));
    case "obj":
      return [...value.props.values()].some((one) => contains(one, part, depth + 1));
    case "arr": {
      const items = value.store.get("items");
      return items?.k === "list" && items.items.some((one) => contains(one, part, depth + 1));
    }
    default:
      return false;
  }
}
