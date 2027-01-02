import { keysOf } from "./express.js";
import type { EffectFact, EndingFact, Spot, StartFact } from "./facts.js";
import { type Frame, Machine } from "./machine.js";
import { statusConstant } from "./status.js";
import { textAllowed } from "./texts.js";
import {
  type Control,
  type Elem,
  type Fn,
  type Lib,
  type Nat,
  type Obj,
  type Prim,
  type Proof,
  type Site,
  type StepNode,
  type Store,
  type Thrown,
  type Val,
  HOLE,
  NO_BODY,
  PAGE,
  NULL,
  TRUE,
  UNDEF,
  arr,
  bool,
  isCallable,
  isNullish,
  isNum,
  isStr,
  itemsOf,
  join,
  lib,
  nat,
  mapped,
  noteOf,
  obj,
  optionsOf,
  prim,
  prom,
  truth,
  unk,
  type Piece,
  pieceOf,
  glue,
  distinct,
  textFrom,
} from "./values.js";

/**
 * What a page does besides showing things: requests, messages, going to another
 * page, changing its state. One start (a click, a page that opens) is followed
 * at a time. First every request it can send is collected; then it is followed
 * again for every answer of the server, to see what the user gets to see.
 */

/** The number of the one answer that is looked at. */
export const ANSWER = 1;

/** A component at one place of the screen. */
export interface Instance {
  id: string;
  fn: Fn;
  elem: Elem;
  parent: Instance | null;
  /** Its step in a flow. */
  node: StepNode | null;
  contexts: ReadonlyMap<unknown, Val>;
  isPage: boolean;
  /** How many conditions that are not known have to be true to see it. */
  open: number;
}

export interface Start {
  trigger: StartFact["trigger"];
  place: Spot;
  instance: Instance;
  node: StepNode | null;
}

/** A request that a start can send. */
export interface Sent {
  /** The same request of the same start has the same sign every time. */
  sign: string;
  method: string;
  place: Spot;
  /** The function in whose code it stands. */
  name: string;
  /** Addresses as texts with holes. */
  urls: Piece[];
  fields: string[];
  more: boolean;
  start: Start;
  /** From the outside to the inside. */
  chain: StepNode[];
  /** Nothing that is not known decides whether it leaves. */
  isSure: boolean;
  /** A library keeps the answer under this name, and does not ask a second time. */
  cache: string | null;
  /** What is surely so about the fields that it sends: the page has asked for them. */
  proofs: readonly Proof[];
}

/** What a form asks for before the browser lets it go: `<input name="email" value={…} required>`. */
export interface Asked {
  names: readonly string[];
  value: Val | undefined;
}

export type Reply =
  /** An ending of a route. */
  { kind: "ending"; ending: EndingFact; body: Val } | { kind: "offline" };

/** Names in a condition about who somebody is: `isLoggedIn`, `user`, `authToken`. */
const WHO = /user|token|auth|log(ged)?_?in|session|account|^me$/i;

export const isAboutWho = ({ auth, names }: Control) =>
  auth || [...names].some((one) => WHO.test(one));

/** `currentUser`, `authToken`, `isLoggedIn`, `user?._id`, but not `selectedUser` or `users`. */
const LOGIN =
  /^(user|me|token|auth|authenticated|authorized|authorised|jwt|session|account|login|logged)$/;
const BESIDE =
  /^(is|has|get|use|current|my|the|in|info|data|details|id|access|refresh|stored|saved|local|storage|item|cookies?|json|parse|[a-z])$/;
const WAITS = /^(loading|checking|pending|ready|loaded|initiali[sz](ed|ing))$/;

const wordsOf = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);

/**
 * Only whether somebody is logged in, and this is the way of somebody who is. A role, another
 * user or a list of users decides about more than that.
 */
export function isAboutLogin(one: Control): boolean {
  const { auth, caught, cmp, isMatch, about, holds, isNot, names, denied } = one;
  if (caught !== null || cmp !== undefined || isMatch) return false;
  const words = [...names, ...(about ? [about] : [])].map(wordsOf);
  const isLogin = (one: string) => LOGIN.test(one);
  const isWaiting = words.flat().some((one) => WAITS.test(one));
  const isOther = (own: string[]) =>
    !own.every((one) => isLogin(one) || BESIDE.test(one) || WAITS.test(one));
  // `const stored = localStorage.getItem("token")`: what it is says more than its name.
  const isOne = auth && names.size < 2 && !(about && isOther(wordsOf(about)));
  if (!isOne && (words.some(isOther) || !(auth || words.flat().some(isLogin)))) return false;
  if (!isWaiting) return holds !== (isNot === true);
  // `if (loading || !user) return;`: whether it still loads does not count.
  const who = [...names].filter((name) => wordsOf(name).every((own) => !WAITS.test(own)));
  const own = who.filter((name) => wordsOf(name).some(isLogin));
  return own.length === 0 || own.some((name) => denied?.has(name) === true) !== holds;
}

/** Only whether something is still loading: `authReady`, `!authLoading`. Later it is there. */
export const isWaiting = ({ names }: Control) =>
  names.size > 0 && [...names].every((name) => wordsOf(name).some((one) => WAITS.test(one)));

/** State that outlives a call: `useState`, the cache of a library, a store. */
export interface Cell {
  store: Store;
  /** Names of the variables it is known by. */
  name: string;
  instance: Instance | null;
}

interface Change {
  cell: Cell;
  place: Spot;
  names: string[];
  /** Where the page called the function that did it, if another component owns the state. */
  via: Spot | null;
  isCertain: boolean;
  frame: Frame;
}

const EVENT_NAMES = /^on[A-Z]/;
export const isHandlerName = (name: string) => EVENT_NAMES.test(name);

const itemsIn = (value: Val | undefined): ReadonlySet<Val> =>
  new Set(
    (value ? optionsOf(value) : []).flatMap((one) => (one.k === "arr" ? itemsOf(one).items : [])),
  );

/** Which kind of start an attribute such as `onClick` is. */
export function triggerOf(name: string, tag: string): StartFact["trigger"] {
  if (/^on(Submit|Finish)$/.test(name) || (name === "action" && tag === "form")) return "submit";
  if (/^on(Click|Press|DoubleClick|MouseDown|PointerDown)$/.test(name)) return "click";
  if (/^on(Change|Input|ValueChange|CheckedChange)$/.test(name)) return "change";
  return "other";
}

/** Packages that show a short message, and how they are called. */
const TOASTS = new Set([
  "react-hot-toast",
  "react-toastify",
  "sonner",
  "notistack",
  "sweetalert2",
  "sweetalert",
  "react-notifications",
  "react-notifications-component",
  "alertifyjs",
  "izitoast",
  "toastr",
  "vanilla-toast",
  "@sonner/react",
]);
/** They show nothing without a part of their own on the page. */
const NEEDS_TOASTER = new Set(["react-hot-toast", "react-toastify", "sonner", "notistack"]);
export const isToaster = (pkg: string, name: string): boolean =>
  NEEDS_TOASTER.has(pkg) && /^(ToastContainer|Toaster|SnackbarProvider)$/.test(name);
const TOAST_CALLS =
  /^(toast|success|error|info|warning|warn|loading|message|custom|fire|swal|enqueueSnackbar|addNotification|notify|alert|show|open|default)$/;

/** Methods of texts, lists and so on: they show nothing. */
const OF_VALUES: ReadonlySet<string> = new Set(
  [String, Array, Object, Number, Date, RegExp, Map, Set, Promise, Function].flatMap((one) =>
    Object.getOwnPropertyNames(one.prototype).concat(Object.getOwnPropertyNames(one)),
  ),
);
/** `toaster.push("…")`, `classList.remove("hidden")`: a list that nobody knows can be on the page. */
const CHANGES_A_LIST = /^(add|push|unshift|remove|append|set|replace)$/;
/** Neither do these, whoever has written them. */
const SHOWS_NOTHING =
  /^(value|disabled|checked|title|cookie|scroll\w*|(reset|clear|revoke|log|capture|invalidate|stop|prevent)([A-Z]\w*)?|focus|blur|abort|cancel|done|close|hide|dismiss|destroy|disconnect|json|text|stringify|toJSON|decode|jwtDecode|parse|format|get[A-Z]\w*|is[A-Z]\w*|has[A-Z]\w*)$/;

/** Set as soon as a file or an image was asked for. */
const LOADED = "readyState";

export class Browser {
  machine!: Machine;
  readonly cells = new Map<string, Cell>();
  start: Start | null = null;
  /** Everything that the current start sends. */
  sent: Sent[] = [];
  /** Follows one request to its answer. */
  goal: { sign: string; url: string | null; reply: Reply } | null = null;
  effects: EffectFact[] = [];
  changes: Change[] = [];
  /** The page is shown again with what an answer has changed. */
  isAfter = false;
  /** A start only wants to know where it leads: requests do not count. */
  isQuiet = false;
  /** The fields that the browser has asked for before this form is sent. */
  asked: readonly Asked[] = [];
  /** A part of the page sends a request while it is shown. Nobody follows what comes of it. */
  onSending: () => void = () => undefined;
  /** Whatever comes now is not a result of the answer. */
  isDone = false;
  /** After the answer, something got to work that nobody can look into: it may tell the user. */
  hasDoubt = false;
  /** Something of the start could not be followed, or left the page in another way. */
  leaves = false;
  /** Places of messages that say that something is wrong or missing. */
  readonly complaints = new Set<string>();

  get isReached(): boolean {
    return this.isAfter || this.machine.goal?.reached === true;
  }

  get isFailure(): boolean {
    const reply = this.goal?.reply;
    return reply !== undefined && (reply.kind === "offline" || !reply.ending.ok);
  }

  onUnknown(path: string): void {
    const name = path.slice(path.lastIndexOf(".") + 1);
    // While the page is only shown again, no start runs.
    if (!this.start || !this.goal || !this.isReached || this.isDone || this.#isAway) return;
    if (this.machine.isEarly) return;
    const isQuiet = OF_VALUES.has(name) || SHOWS_NOTHING.test(name);
    if (!isQuiet || CHANGES_A_LIST.test(name)) this.hasDoubt = true;
  }

  /* -------------------------------------------------------------- Starts */

  /** Runs `run` for the start. What was called before is not part of it. */
  begin<T>(start: Start, run: () => T): T {
    const { machine } = this;
    const before = { start: this.start, owner: machine.owner };
    this.start = start;
    machine.owner = start.instance;
    try {
      return machine.apart(start.node, run);
    } finally {
      this.start = before.start;
      machine.owner = before.owner;
    }
  }

  /**
   * A component calls a function that a component around it has given to it:
   * for the reader, the start is where it was given.
   */
  handover(fn: Fn | Nat, site: Site, run: (site: Site) => Val): Val {
    const { start } = this;
    const owner = fn.owner as Instance | null | undefined;
    const given = fn.given;
    if (!start || !owner || !given || owner.id === start.instance.id) return run(site);
    let above = start.instance.parent;
    while (above && above.id !== owner.id) above = above.parent;
    if (!above) return run(site);
    return this.begin({ ...start, instance: owner, place: given, node: owner.node }, () => {
      this.machine.frame.place = given;
      return run({ ...site, place: given });
    });
  }

  /** Something that runs on its own, and began after the request that is followed. */
  #later = false;
  /** It has sent a request of its own: what comes now belongs to that one. */
  #isAway = false;
  get isAway(): boolean {
    return this.#isAway;
  }

  /**
   * `isEvent`: it waits for something else, such as a click. That is no result of the request.
   * A timer runs by itself.
   */
  onItsOwn(run: () => Val, isEvent = true): Val {
    const before = [this.#later, this.#isAway] as const;
    const isLater = this.isReached;
    if (isLater && isEvent) return UNDEF;
    this.#later ||= isLater;
    try {
      return run();
    } finally {
      if (isLater) [this.#later, this.#isAway] = before;
    }
  }

  /** Something that happens later, on its own: a timer, an event of the window. */
  later(trigger: Start["trigger"], fn: Val | undefined, args: Val[], site: Site): Val {
    const { start, machine } = this;
    if (!fn || !start) return UNDEF;
    const wasReached = this.isReached;
    this.onItsOwn(
      () =>
        this.begin({ ...start, trigger, place: site.place }, () =>
          machine.maybe(() => machine.call(fn, args, site)),
        ),
      trigger !== "timer",
    );
    if (this.goal && this.isReached && !wasReached) {
      // What stands below in the code has long been done when this happens.
      this.isDone = true;
      machine.stop();
    }
    return UNDEF;
  }

  /** A timer that runs once: what it changes comes after everything else. */
  #soon(fn: Val, args: Val[], site: Site, isLater: boolean): void {
    const { machine } = this;
    const run = () => this.onItsOwn(() => machine.call(fn, args, site), false);
    if (!isLater) run();
    else if (this.goal && this.isReached) {
      const changes = [...this.changes];
      machine.aside(() => machine.maybe(run));
      this.changes = changes;
    } else machine.maybe(run);
  }

  /* --------------------------------------------------------------- State */

  cell(key: string, initial: () => Val, name = "", instance: Instance | null = null): Cell {
    const known = this.cells.get(key);
    if (known) return known;
    const store: Store = new Map([["value", initial()]]);
    const cell = { store, name, instance };
    this.machine.lasting.add(store);
    this.cells.set(key, cell);
    return cell;
  }

  read(cell: Cell): Val {
    return cell.store.get("value") ?? UNDEF;
  }

  /** `isShown`: the change is something that a reader of the page notices. */
  change(cell: Cell, value: Val, site: Site, names = [cell.name], isShown = true): void {
    if (this.isReached && this.goal && !this.isDone && !this.machine.isEarly) {
      if (isShown && !this.machine.frames.some(({ late }) => late)) {
        this.changes.push({
          cell,
          place: site.place,
          names,
          via: this.#outside(cell),
          isCertain: this.machine.isCertain,
          frame: this.machine.frame,
        });
      }
      value = this.#own(value, itemsIn(cell.store.get("value")));
    }
    this.machine.write(cell.store, "value", value);
  }

  /** Where code outside of the component that owns the state called into it. */
  #outside({ instance }: Cell): Spot | null {
    if (!instance) return null;
    let place: Spot | null = null;
    for (const { fn, site } of [...this.machine.frames].reverse()) {
      if (fn === null) continue;
      if ((fn.owner as Instance | null)?.id !== instance.id) return place;
      place = site?.place ?? null;
    }
    return null;
  }

  /** Marks texts of the page that it is going to show because of the answer. */
  #own(value: Val, known: ReadonlySet<Val>, depth = 0): Val {
    // `[...messages, next]`: the others are not new.
    if (depth > 4 || known.has(value)) return value;
    switch (value.k) {
      case "any":
        return { k: "any", options: value.options.map((one) => this.#own(one, known, depth + 1)) };
      case "prim":
        return isStr(value) && value.told === undefined && isSentence(value.v)
          ? { ...value, told: ANSWER, own: true }
          : value;
      case "obj":
        return value.tag
          ? value
          : {
              ...value,
              props: new Map(
                [...value.props].map(([name, one]) => [name, this.#own(one, known, depth + 1)]),
              ),
            };
      case "arr": {
        const items = mapped(itemsOf(value), (one) => this.#own(one, known, depth + 1));
        return { ...value, store: new Map([["items", items]]) };
      }
      default:
        return value;
    }
  }

  /* ------------------------------------------------------------- Effects */

  effect(kind: EffectFact["kind"], place: Spot, rest: Partial<EffectFact> = {}): void {
    if (!this.goal || !this.isReached || this.isDone || this.machine.isEarly) return;
    if (this.#isAway) return;
    const known = this.effects.find(
      (one) =>
        one.kind === kind &&
        (kind === "reload" ||
          (one.place?.[0] === place[0] && one.place[1] === place[1] && one.place[2] === place[2])),
    );
    const certain = rest.certain ?? this.machine.isCertain;
    if (known) {
      known.certain ||= certain;
      if (known.text !== (rest.text ?? null)) known.text = null;
      return;
    }
    this.effects.push({ kind, text: null, names: [], place, ...rest, certain });
  }

  /**
   * Packages whose messages are shown by a part that the project puts on the page itself:
   * `<ToastContainer />`. Without it nobody sees them. Null: nobody knows whether it is there.
   */
  toasters: ReadonlySet<string> | null = null;
  /** Messages that nobody sees on this page. They are kept until another one shows them. */
  unseen: { pkg: string; text: string | null; certain: boolean; place: Spot }[] = [];

  #isShown(pkg: string): boolean {
    return !this.toasters || !NEEDS_TOASTER.has(pkg) || this.toasters.has(pkg);
  }

  /** A message of a package: `toast.error("…")` or `open({ type: "error", content: "…" })`. */
  notice(kind: string, args: readonly Val[], place: Spot, pkg = ""): void {
    const [first, second] = args;
    const kinds = [first, second].flatMap((one) =>
      one?.k === "obj"
        ? ["type", "status", "variant", "severity"].map((name) => one.props.get(name))
        : [],
    );
    const names = /^(error|warn|warning|info|destructive)$/;
    const isComplaint =
      names.test(kind) || kinds.some((one) => one && isStr(one) && names.test(one.v));
    if (isComplaint) this.complaints.add(place.join(":"));
    const takesObject = pkg === "notistack" || !NEEDS_TOASTER.has(pkg);
    const value = takesObject ? messageIn(args) : first;
    if (isComplaint && this.machine.isOther && !(value && isTold(value))) return;
    // It shows texts and elements only. An object, a list or nothing at all does not appear.
    const options = NEEDS_TOASTER.has(pkg) ? optionsOf(value ?? UNDEF) : [];
    const shown = options.filter((one) => !isNoText(one, pkg));
    if (options.length > 0 && shown.length === 0) return;
    // `toast.error(data.error)`: it can be a list as well, and then nothing appears.
    const isAll =
      shown.length === options.length &&
      !(NEEDS_TOASTER.has(pkg) && shown.some((one) => one.k === "unk" && one.type !== "string"));
    this.message(isAll ? value : join(...shown), place, isAll, pkg);
  }

  message(value: Val | undefined, place: Spot, isCertain = true, pkg = ""): void {
    if (!this.goal || !this.isReached) return;
    const { machine } = this;
    // What another request brought is told where that request is shown.
    if (machine.isOther && (!value || optionsOf(value).every((one) => !isStr(one) && !isTold(one))))
      return;
    if (machine.isOther && machine.frames.some(({ control }) => control.some(isOfOther))) return;
    const text = this.textOf(value);
    const certain = isCertain && machine.isCertain;
    if (this.#isShown(pkg)) this.effect("message", place, { text, certain });
    else if (!this.isDone && !machine.isEarly && !this.#isAway) {
      this.unseen.push({ pkg, text, certain, place });
    }
  }

  /** The one text that the user sees; null if it is not known or if there can be several. */
  textOf(value: Val | undefined): string | null {
    const texts = new Set(
      (value ? optionsOf(value) : []).map((one) => {
        if (!isStr(one)) return null;
        // What a page says about a success is its own business: it is not a message of an error.
        const isOwn = one.told === undefined || one.own;
        if ((isOwn || one.raw !== undefined) && !this.isFailure) return null;
        return textAllowed(isOwn ? (one.raw ?? one.v) : one.v);
      }),
    );
    const [only = null] = texts;
    return texts.size === 1 ? only : null;
  }

  /** The code left the page with `window.location`. Set by react.ts. */
  moved: ((to: Val | undefined, place: Spot) => void) | null = null;

  goTo(target: Val | undefined, place: Spot, isCertain = true): void {
    const options = target ? optionsOf(target) : [];
    const known = new Set(options.flatMap((one) => addressOf(one) ?? []));
    const [only = null] = known;
    this.effect("go_to", place, {
      text: known.size === 1 ? only : null,
      certain: isCertain && options.length <= 1 && this.machine.isCertain,
    });
  }

  /* ------------------------------------------------------------ Requests */

  /** What a library that asks now keeps the answer under. */
  cache: string | null = null;

  /** `kind`: how a refusal of the server is told. */
  send(
    {
      method,
      url,
      body,
      query,
      place,
      name: known,
      isJson = true,
    }: {
      method: Val | undefined;
      url: Val;
      body?: Val;
      query?: Val;
      place: Spot;
      /** The name of the request, if it is not the one of a function around it. */
      name?: string;
      /** False if the server may not read the body as it is written here. */
      isJson?: boolean;
    },
    kind: "axios" | "fetch",
  ): Val {
    const { machine, start, goal } = this;
    const name = methodOf(method);
    const urls = distinct(
      optionsOf(url).map((one) => {
        if (!isStr(one)) return { text: HOLE };
        // `/api/users/${user?.id}` before the user is known
        const text = one.v.replace(/(?<=[/=])(undefined|null)(?=$|[/?&#])/g, HOLE);
        return { ...pieceOf(one), text };
      }),
    ).slice(0, 8);
    const chain: StepNode[] = [];
    for (let at = machine.frame.node; at && at.kind !== "component"; at = at.parent) {
      chain.unshift(at);
    }

    if (!start) {
      this.onSending();
      return prom(this.#anyAnswer(kind), [this.#refusal(kind, null)]);
    }
    const sign = JSON.stringify([
      name,
      place,
      urls.map(({ text, setting }) => `${text} ${setting ?? ""}`).sort(),
      start.trigger,
      start.place,
      start.instance.id,
      chain.map(({ name: own, at }) => [own, at]),
    ]);

    if (goal) {
      if (this.isReached) {
        if (!this.isQuiet) this.effect("reload", place);
        this.#isAway ||= this.#later;
        const { frame } = machine;
        // `if (!user) { clear(); return; }` before it belongs to the other request as well.
        this.changes = this.changes.filter((one) => one.isCertain || one.frame !== frame);
        const isAside = machine.isAside || undefined;
        return { ...prom(this.#anyAnswer(kind)), isOther: true, isAside };
      }
      if (sign !== goal.sign) return prom(this.#anyAnswer(kind));
      machine.reach();
      this.effects = [];
      this.changes = [];
      const answer = this.#answer(goal.reply, kind);
      machine.early(true);
      return answer;
    }

    const again = this.sent.find((one) => one.sign === sign);
    const proofs = isJson ? this.#provenBy(body) : [];
    if (again) again.proofs = bothProve(again.proofs, proofs);
    else {
      const parts = [body, query].map(dataOf);
      const names = new Set(parts.flatMap((part) => keysOf(part, true)));
      for (const { text } of urls) {
        for (const [, own = ""] of text.matchAll(/[?&]([\w.-]{1,100})=/g)) names.add(own);
      }
      this.sent.push({
        sign,
        method: name,
        place,
        name: known ?? this.#lexical(),
        urls,
        fields: [...names].filter((one) => /^[\w$.-]{1,100}$/.test(one)).slice(0, 40),
        more: parts.some((part) => isUnclear(part)),
        start,
        chain,
        isSure: machine.conditions?.every(isAboutLogin) ?? false,
        cache: this.cache,
        proofs,
      });
    }

    return prom(this.#anyAnswer(kind), [this.#refusal(kind, null)]);
  }

  /** What the server surely finds in the body. */
  #provenBy(body: Val | undefined): Proof[] {
    const all = optionsOf(dataOf(body) ?? UNDEF);
    const objects = all.filter((one): one is Obj => one.k === "obj" && one.tag === undefined);
    const [first] = objects;
    if (!first || objects.length < all.length) return [];
    const isTyped = objects.every(({ props }) => props.has(HOLE));
    const names = new Set([
      ...first.props.keys(),
      ...(isTyped ? this.asked : []).flatMap((one) => one.names),
    ]);
    return [...names].flatMap((name): Proof[] => {
      if (!/^[\w$-]{1,100}$/.test(name)) return [];
      const values = objects.map(({ props }) => props.get(name));
      const others = objects.flatMap(({ props }) =>
        [...props].flatMap(([key, value]) => (key === name ? [] : [value])),
      );
      const isAsked = this.asked.some((one) => {
        const shown = one.value;
        if (one.names.includes(name)) {
          return values.every((value) =>
            value === undefined ? isTyped : shown !== undefined && isPartOf(value, shown),
          );
        }
        // Without a name, it has to be what was typed there, and nowhere else.
        const inputs = typedIn(shown);
        const isOnly = !others.some((other) => typedIn(other).some((id) => inputs.includes(id)));
        return (
          shown !== undefined &&
          inputs.length > 0 &&
          isOnly &&
          values.every((value) => value !== undefined && isPartOf(value, shown))
        );
      });
      const options = values.flatMap((value) => optionsOf(value ?? UNDEF));
      const isThere = options.every((one) => !isCallable(one) && truth(one) === true);
      if (!isAsked && !isThere) return [];
      const least = Math.min(...options.map((one) => (one.k === "unk" ? (one.size?.[0] ?? 0) : 0)));
      const size = least > 0 ? ([least, Infinity] as const) : undefined;
      const spaces = options.some((one) => one.k === "unk" && one.spaces) || undefined;
      return [{ field: `body.${name}`, known: { truthy: true, size, spaces } }];
    });
  }

  /** The nearest function with a name around the code that runs now. */
  #lexical(): string {
    const { fn } = this.machine.frame;
    const nameOf = (one: Fn) => (one.alias?.isMade ? "" : Machine.nameOf(one));
    if (!fn) return this.start ? nameOf(this.start.instance.fn) : "";
    if (nameOf(fn) !== "") return nameOf(fn);
    for (let scope: Fn["scope"] | null = fn.scope; scope; scope = scope.parent) {
      if (scope.fn && nameOf(scope.fn) !== "") return nameOf(scope.fn);
    }
    return "";
  }

  #anyAnswer(kind: "axios" | "fetch"): Val {
    return this.#response(kind, unk({ part: "answer", truthy: true }), unk({ type: "number" }));
  }

  /** `isText`: whether the answer is a text that nobody can read as JSON. */
  #response(
    kind: "axios" | "fetch",
    data: Val,
    status: Val,
    isOk?: boolean,
    isText: "all" | "some" | "none" = "none",
  ): Val {
    const open = unk({ truthy: true, type: "object" });
    if (kind === "axios") {
      return obj(
        { data, status, statusText: unk({ type: "string" }), headers: open, config: open },
        { site: "response" },
      );
    }
    const { machine } = this;
    const text = nat("text", () => prom(data));
    const message = unk({ type: "string", truthy: true, told: ANSWER });
    const read = nat("json", () =>
      prom(
        isText === "all" ? null : data,
        isText === "none"
          ? []
          : [
              {
                value: { ...machine.error("SyntaxError", { message }), notes: { told: ANSWER } },
                where: null,
                steps: [],
              },
            ],
      ),
    );
    const ok = isOk === undefined ? unk({ type: "boolean" }) : bool(isOk);
    const response: Obj = obj(
      { ok, status, statusText: unk({ type: "string" }), headers: open, json: read, text },
      { site: "response", open: true },
    );
    response.props.set(
      "clone",
      nat("clone", () => response),
    );
    for (const name of ["blob", "arrayBuffer", "formData"]) {
      response.props.set(
        name,
        nat(name, () => prom(unk({ truthy: true }))),
      );
    }
    return response;
  }

  /** The error of a request that was refused, or that never got to the server. */
  #refusal(kind: "axios" | "fetch", reply: { status: Val; data: Val } | "offline" | null): Thrown {
    const { machine } = this;
    const told = reply === null ? undefined : ANSWER;
    const message = unk({ type: "string", truthy: true, told });
    const response =
      reply === "offline"
        ? { ...UNDEF, told }
        : reply
          ? this.#response(kind, reply.data, reply.status)
          : join(
              UNDEF,
              this.#response(kind, unk({ truthy: true, part: "answer" }), unk({ type: "number" })),
            );
    const open = unk({ truthy: true, type: "object" });
    const value =
      kind === "fetch"
        ? machine.error("TypeError", { message })
        : machine.error("AxiosError", {
            message,
            response,
            code: unk({ type: "string" }),
            config: open,
            request: open,
            isAxiosError: bool(true),
            toJSON: nat("toJSON", () => open),
          });
    if (value.k === "obj") value.site ??= "refusal";
    value.notes = { told };
    return { value, where: null, steps: [] };
  }

  #answer(reply: Reply, kind: "axios" | "fetch"): Val {
    if (reply.kind === "offline") return prom(null, [this.#refusal(kind, "offline")]);
    const { ending, body } = reply;
    const isRefused = ending.status === null ? !ending.ok : ending.status >= 400;
    const status = ending.status === null ? unk({ type: "number" }) : prim(ending.status);
    const data = toldValue(body);
    if (kind === "fetch") {
      // `await response.json()` is an error if the answer is a text or a page.
      const isText = (one: Val) =>
        one === NO_BODY || one === PAGE || ((one.k === "prim" || one.k === "unk") && one.isPlain);
      const texts = optionsOf(body).filter(isText).length;
      const isAll = texts === optionsOf(body).length;
      return prom(
        this.#response(kind, data, status, !isRefused, isAll ? "all" : texts > 0 ? "some" : "none"),
      );
    }
    return isRefused
      ? prom(null, [this.#refusal(kind, { status, data })])
      : prom(this.#response(kind, data, status));
  }

  /* --------------------------------------------------------------- axios */

  readonly #main = this.#instance(undefined);

  #instance(options: Val | undefined): Obj {
    const own = options?.k === "obj" ? options.props : new Map<string, Val>();
    const defaults = obj({ baseURL: own.get("baseURL") ?? own.get("url") ?? UNDEF });
    defaults.props.set("headers", obj({ common: obj({}, { open: true }) }, { open: true }));
    return obj(
      { defaults },
      { tag: "axios", data: { good: arr([]), bad: arr([]) }, site: "axios" },
    );
  }

  axiosGet(instance: Obj, name: string): Val | undefined {
    const method = /^(get|delete|head|options|post|put|patch)(Form)?$/.exec(name)?.[1];
    if (method) {
      const hasBody = /^p/.test(method);
      return nat(name, ([url = UNDEF, first, second], site) =>
        this.#axiosSend(
          instance,
          prim(method),
          url,
          hasBody ? first : undefined,
          hasBody ? second : first,
          site,
        ),
      );
    }
    switch (name) {
      case "request":
        return nat(name, (args, site) => this.axiosCall(instance, args, site));
      case "create":
        return nat(name, ([options]) => this.#instance(options));
      case "interceptors":
        return obj({
          request: obj({ use: nat("use", () => UNDEF), eject: nat("eject", () => UNDEF) }),
          response: obj({
            use: nat("use", ([good = UNDEF, bad = UNDEF]) => {
              for (const [store, fn] of [
                [instance.data.good, good],
                [instance.data.bad, bad],
              ] as const) {
                const { items } = itemsOf(store);
                if (items.length < 5)
                  store.store.set("items", { k: "list", items: [...items, fn], open: false });
              }
              return unk({ type: "number" });
            }),
            eject: nat("eject", () => UNDEF),
          }),
        });
      case "isAxiosError":
        return nat(name, ([value]) =>
          value?.k === "obj" && value.props.has("isAxiosError")
            ? bool(true)
            : unk({ type: "boolean" }),
        );
      case "isCancel":
        return nat(name, () => bool(false));
      case "all":
        return nat(name, ([value], site) =>
          this.machine.call(
            this.machine.get(this.machine.global("Promise"), "all"),
            [value ?? UNDEF],
            site,
          ),
        );
      case "spread":
        return nat(name, ([fn = UNDEF]) => fn);
      default:
        return undefined;
    }
  }

  axiosCall(instance: Obj, [first = UNDEF, second]: Val[], site: Site): Val {
    const options = first.k === "obj" ? first : second;
    const url = first.k === "obj" ? (first.props.get("url") ?? UNDEF) : first;
    const get = (name: string) => (options?.k === "obj" ? options.props.get(name) : undefined);
    return this.#axiosSend(instance, get("method"), url, get("data"), options, site);
  }

  #axiosSend(
    instance: Obj,
    method: Val | undefined,
    path: Val,
    body: Val | undefined,
    options: Val | undefined,
    site: Site,
  ): Val {
    const { machine } = this;
    const own = options?.k === "obj" ? options.props : new Map<string, Val>();
    const defaults = instance.props.get("defaults");
    const base =
      own.get("baseURL") ?? (defaults ? machine.get(defaults, "baseURL") : undefined) ?? UNDEF;
    const request: Parameters<Browser["send"]>[0] = {
      method,
      url: withBase(base, path),
      place: site.place,
    };
    const data = body ?? own.get("data");
    const query = own.get("params");
    if (data) request.body = data;
    if (query) request.query = query;
    const answer = this.send(request, "axios");
    return this.machine.unwaited(() => {
      this.machine.early(false);
      return this.#intercepted(instance, answer, site);
    });
  }

  /** An error is handled right now, before the page hears of it: what that sends is not handled again. */
  #isRepairing = false;

  /** `api.interceptors.response.use((r) => r.data, (error) => …)` */
  #intercepted(instance: Obj, answer: Val, site: Site): Val {
    const { machine } = this;
    let result = answer;
    const bad = itemsOf(instance.data.bad).items;

    for (const [at, good] of itemsOf(instance.data.good).items.entries()) {
      const before = result;
      if (before.k !== "prom") return result;
      const followed = machine.guard(() => {
        const value = before.value;
        return value === null
          ? machine.stop()
          : isCallable(good)
            ? machine.settle(machine.call(good, [value], site))
            : value;
      });
      let value = followed.value;
      const errors = [...followed.errors];
      const handler = bad[at];

      for (const thrown of before.errors) {
        // `if (config._retried) throw error`: what it repeats itself is not repeated once more.
        if (!handler || !isCallable(handler) || this.#isRepairing) {
          errors.push(thrown);
          continue;
        }
        this.#isRepairing = true;
        let rescued: ReturnType<Machine["guard"]>;
        try {
          rescued = machine.guard(() => {
            const control = {
              steps: thrown.steps,
              cmp: undefined,
              auth: false,
              names: new Set<string>(),
              holds: true,
              open: true,
              caught: thrown,
            };
            const run = () => machine.settle(machine.call(handler, [thrown.value], site));
            return machine.under(control, () =>
              before.value === null ? run() : machine.maybe(run),
            );
          });
        } finally {
          this.#isRepairing = false;
        }
        errors.push(...rescued.errors);
        // Most of these functions only pass the error on. One that repairs it gives a value.
        if (rescued.value && !(isNullish(rescued.value) && before.value !== null)) {
          value = value ? join(value, rescued.value) : rescued.value;
        }
      }

      result = prom(value, errors);
    }

    return result;
  }

  /* ------------------------------------------------------------ Platform */

  /** Properties of packages and of the window. */
  get(value: Lib, name: string): Val | undefined {
    const { pkg, chain } = value;

    if (pkg === "axios") {
      if (name === "default" || name === "axios") return value;
      return chain.length === 0
        ? (this.axiosGet(this.#main, name) ??
            (name === "defaults" ? this.#main.props.get(name) : undefined))
        : undefined;
    }

    if (pkg !== "") {
      return name === "default" ? value : statusConstant(pkg, chain, name);
    }
    const [root] = chain;
    if (chain.length === 1 && /^(window|globalThis|self)$/.test(root as string)) {
      return this.machine.global(name);
    }
    if (chain.length === 1 && root === "location") {
      if (name === "assign" || name === "replace") {
        return nat(name, ([to], site) => {
          this.goTo(to, site.place);
          this.moved?.(to, site.place);
          return UNDEF;
        });
      }
      if (name === "reload") {
        return nat(name, (_, site) => {
          this.effect("reload", site.place);
          return UNDEF;
        });
      }
      return unk({ type: "string" });
    }
    if (chain.length === 1 && /^(localStorage|sessionStorage)$/.test(root as string)) {
      if (name === "getItem") {
        return nat(name, ([key]) => this.read(this.#stored(root as string, key)));
      }
      if (name === "setItem" || name === "removeItem" || name === "clear") {
        return nat(name, ([key, value = UNDEF]) => {
          this.leaves = true;
          if (name !== "clear") {
            const { store } = this.#stored(root as string, key);
            this.machine.write(store, "value", name === "removeItem" ? NULL : value);
          }
          return UNDEF;
        });
      }
    }
    if (name === "getItem" && /Storage$/.test(chain.at(-1) ?? "")) {
      return this.get(lib("", [chain.at(-1) as string]), name);
    }
    return undefined;
  }

  /** What the browser keeps under a name. */
  #stored(root: string, key: Val | undefined): Cell {
    const name = key && isStr(key) ? key.v : HOLE;
    return this.cell(`${root}:${name}`, () =>
      join({ ...NULL, stored: name }, unk({ type: "string", truthy: true, auth: isLoginKey(key) })),
    );
  }

  /** `window.location = …`, `window.location.href = …` */
  /** `reader.onload = …` after `reader.readAsText(file)`, and `image.src = url` after `image.onload = …` */
  setOf(reader: Obj, name: string, to: Val, site: Site): boolean {
    if (reader.tag !== "reader" || !(name === "src" || name.startsWith("onload"))) return false;
    this.machine.write(reader.props, name, to);
    if (name === "src") this.#loaded(reader, site);
    else if (reader.props.has(LOADED)) this.#loaded(reader, site, [name]);
    return true;
  }

  set(value: Lib, name: string, to: Val, site: Site): boolean {
    if (value.pkg === "axios" && name === "defaults") return true;
    if (value.pkg !== "") return true;
    const last = value.chain.at(-1);
    if ((last === "location" && name === "href") || (last === "window" && name === "location")) {
      this.goTo(to, site.place);
      this.moved?.(to, site.place);
    } else if (value.chain[0] === "document") this.onUnknown(name);
    return true;
  }

  call(value: Lib, args: Val[], site: Site): Val | undefined {
    const { pkg, chain } = value;
    const last = chain.at(-1) ?? "";
    const [first] = args;

    if (pkg === "axios" && chain.length === 0) return this.axiosCall(this.#main, args, site);

    if (TOASTS.has(pkg)) {
      if (last === "useSnackbar") {
        return obj({
          enqueueSnackbar: lib(pkg, ["enqueueSnackbar"]),
          closeSnackbar: nat("", () => UNDEF),
        });
      }
      if (last === "promise" || (last === "toast" && first?.k === "prom")) {
        return this.#toastPromise(args, site, pkg);
      }
      // It has only these. Anything else is an error, and no message.
      if (pkg === "react-hot-toast" && /^(info|warn|warning|message|show|open)$/.test(last)) {
        this.machine.fail({ value: this.machine.error("TypeError"), where: null, steps: [] });
      }
      // Older versions of `react-toastify` can do without the part on the page.
      if (pkg === "react-toastify" && last === "configure") this.toasters = null;
      if (chain.length === 0 || TOAST_CALLS.test(last)) this.notice(last, args, site.place, pkg);
      return unk();
    }

    const shown = this.#notice(pkg, chain, args, site);
    if (shown) return shown;

    if (pkg === "node-fetch" || pkg === "cross-fetch" || pkg === "isomorphic-fetch") {
      return this.#fetch(args, site);
    }

    if (
      /^(lodash|lodash-es|underscore|use-debounce|debounce|throttle-debounce)([./].*)?$/.test(pkg)
    ) {
      if (
        /^(debounce|throttle|once|memoize|useDebouncedCallback|useThrottledCallback)$/i.test(
          last || pkg,
        )
      ) {
        const fn = args.find(isCallable) ?? UNDEF;
        return last === "useDebouncedCallback" ? arr([fn, unk()]) : fn;
      }
      if (/^useDebounce$/.test(last)) return arr([first ?? UNDEF, unk()]);
      return undefined;
    }

    if (/^(zod|yup|joi)$/.test(pkg)) {
      if (/^(parse|parseAsync|validate|validateSync|cast)$/.test(last)) return first ?? unk();
      if (/^safeParse(Async)?$/.test(last)) {
        return obj({ success: unk({ type: "boolean" }), data: first ?? unk(), error: unk() });
      }
      return lib(pkg, [...chain, ""], { data: value.data });
    }

    if (/^(jwt-decode|js-cookie|universal-cookie)$/.test(pkg)) {
      if (/^(set|remove)$/.test(last)) {
        this.leaves = true;
        return UNDEF;
      }
      return join(
        UNDEF,
        unk({ truthy: true, auth: pkg !== "jwt-decode" ? isLoginKey(first) : true }),
      );
    }

    if (pkg !== "") return undefined;

    switch (last) {
      case "fetch":
        return this.#fetch(args, site);
      case "alert":
        this.message(first, site.place);
        return UNDEF;
      case "confirm":
        this.onUnknown(last);
        return unk({ type: "boolean" });
      case "prompt":
        return unk({ type: "string" });
      case "setTimeout":
      case "requestAnimationFrame":
      case "requestIdleCallback":
      case "queueMicrotask":
      case "startTransition":
        if (first) this.#soon(first, args.slice(2), site, last === "setTimeout");
        return unk({ type: "number", truthy: true });
      case "setInterval":
        this.later("timer", first, args.slice(2), site);
        return unk({ type: "number", truthy: true });
      case "clearInterval":
      case "clearTimeout":
      case "cancelAnimationFrame":
        return UNDEF;
      case "addEventListener":
      case "addListener":
        this.later("other", args[1] ?? first, [this.event(null)], site);
        return UNDEF;
      case "removeEventListener":
      case "preventDefault":
        return UNDEF;
      case "open":
        if (chain.length === 1) this.goTo(first, site.place);
        return unk({ truthy: true });
      case "createElement":
      case "getElementById":
        return unk({ truthy: true, type: "object" });
      default: {
        if (chain[0] === "console") return UNDEF;
        this.onUnknown(last);
        // Something that a script of another website brings along calls back later.
        const inner = args.flatMap((one) =>
          one.k === "obj"
            ? [...one.props.values()].filter(isCallable)
            : isCallable(one)
              ? [one]
              : [],
        );
        // `navigator.geolocation.getCurrentPosition(save)` after a click is still that click.
        const { start } = this;
        const isOnce = start && (start.trigger !== "load" || chain[0] === "navigator");
        for (const fn of inner.slice(0, 6)) {
          const values = [unk({ truthy: true }), unk()];
          if (isOnce) this.later(start.trigger, fn, values, { ...site, place: start.place });
          else this.later("other", fn, values, site);
        }
        return unk();
      }
    }
  }

  /** `reader.readAsText(file)`, `image.src = url`: what waits for it runs, also if it is set later. */
  #loaded(reader: Obj, site: Site, events: readonly string[] = ["onload", "onloadend"]): void {
    const { machine } = this;
    machine.write(reader.props, LOADED, TRUE);
    for (const event of events) {
      const fn = reader.props.get(event);
      if (fn && isCallable(fn)) machine.call(fn, [unk({ truthy: true })], site);
    }
  }

  make(value: Lib, args: Val[], site: Site): Val | undefined {
    if (value.pkg !== "") return undefined;
    const name = value.chain.at(-1) ?? "";
    const [first] = args;

    if (/Error$/.test(name)) {
      const message = first ? join(...optionsOf(first)) : prim("");
      const error = this.machine.error(name, { message });
      error.tag = "thrown";
      return error;
    }

    switch (name) {
      case "FormData":
        return this.#formData(first, site);
      case "URLSearchParams":
        return this.#searchParams(first, site);
      case "AbortController":
        return obj({ signal: unk({ truthy: true }), abort: nat("abort", () => UNDEF) });
      case "FileReader":
      case "Image": {
        const reader: Obj = obj({}, { open: true, site: site.code, tag: "reader" });
        for (const method of ["readAsDataURL", "readAsText", "readAsArrayBuffer", "decode"]) {
          reader.props.set(
            method,
            nat(method, (_, at) => {
              this.#loaded(reader, at);
              return prom(UNDEF);
            }),
          );
        }
        return reader;
      }
      case "IntersectionObserver":
      case "ResizeObserver":
      case "MutationObserver": {
        const seen = nat("observe", (_, at) =>
          this.later("other", first, [arr([unk({ truthy: true })], true), unk()], at),
        );
        return obj({ observe: seen, disconnect: nat("", () => UNDEF) }, { open: true });
      }
      default:
        return undefined;
    }
  }

  /** Messages of the big component libraries. */
  #notice(pkg: string, chain: readonly string[], args: Val[], site: Site): Val | undefined {
    const [root = "", last = ""] = chain;
    const say = nat("toast", (given, at) => {
      this.notice(last, given, at.place);
      return unk();
    });

    switch (pkg) {
      case "antd":
        if (root === "App" && last === "useApp") {
          const parts = ["message", "notification", "modal"];
          return obj(Object.fromEntries(parts.map((name) => [name, lib(pkg, [name])])));
        }
        if (!/^(message|notification|modal)$/i.test(root)) return undefined;
        if (/^use(Message|Notification|Modal)$/.test(last)) return arr([lib(pkg, [root]), NULL]);
        if (/^(success|error|info|warning|warn|open)$/.test(last))
          return say.call(args, site, UNDEF);
        return unk();
      case "@chakra-ui/react":
      case "@chakra-ui/toast":
        if (root === "useToast") return say;
        if (root === "createStandaloneToast") return obj({ toast: say });
        return root === "createToaster" ? obj({ create: say }, { open: true }) : undefined;
      case "@mantine/notifications":
        return /^(show|showNotification)$/.test(last || root)
          ? say.call(args, site, UNDEF)
          : undefined;
      default:
        return undefined;
    }
  }

  #toastPromise([promise = UNDEF, texts]: Val[], site: Site, pkg: string): Val {
    const { machine } = this;
    const say = (name: string, given: Val) => {
      const text = texts?.k === "obj" ? texts.props.get(name) : undefined;
      if (!text) return;
      const value = isCallable(text) ? machine.call(text, [given], site) : text;
      this.message(value, site.place, true, pkg);
    };
    const result = isCallable(promise) ? machine.call(promise, [], site) : promise;
    if (result.k !== "prom") return result;
    if (this.isReached) {
      machine.unwaited(() => {
        machine.early(false);
        if (result.value) say("success", result.value);
        for (const { value } of result.errors) say("error", value);
      });
    }
    return result;
  }

  #fetch([first = UNDEF, options]: Val[], site: Site): Val {
    const url =
      first.k === "obj" ? (first.props.get("href") ?? first.props.get("url") ?? UNDEF) : first;
    const get = (name: string) => (options ? this.machine.get(options, name) : undefined);
    const request: Parameters<Browser["send"]>[0] = {
      method: get("method"),
      url: withBase(UNDEF, url),
      place: site.place,
    };
    const body = get("body");
    if (body && !isNullish(body)) request.body = body;
    // Without this header, Express does not read the body at all.
    request.isJson = this.#saysJson(get("headers"));
    return this.send(request, "fetch");
  }

  /** `{ "Content-Type": "application/json" }` */
  #saysJson(headers: Val | undefined): boolean {
    const all = optionsOf(headers ?? UNDEF);
    return all.every(
      (one) =>
        one.k === "obj" &&
        [...one.props].some(
          ([name, value]) =>
            /^content-type$/i.test(name) && isStr(value) && /^application\/json\b/i.test(value.v),
        ),
    );
  }

  /** The names that are put into a form or into an address. */
  #formData(from: Val | undefined, site: Site): Obj {
    const names: ReadonlySet<string> | undefined =
      from?.k === "obj" && from.data?.form instanceof Set ? from.data.form : undefined;
    const data = obj({}, { tag: "form", site: site.code });
    for (const name of names ?? []) data.props.set(name, unk({ type: "string" }));
    // A form whose inputs are not known.
    if (from && !isNullish(from) && !names?.size) data.open = true;
    return this.#collection(data);
  }

  #searchParams(from: Val | undefined, site: Site): Obj {
    const data = obj({}, { tag: "form", site: site.code, data: { isQuery: true } });
    if (from?.k === "obj") for (const [name, value] of from.props) data.props.set(name, value);
    else if (from && !isNullish(from)) data.open = true;
    return this.#collection(data);
  }

  #collection(data: Obj): Obj {
    return data;
  }

  /** Methods of FormData and URLSearchParams. Their entries are the properties of the object. */
  formGet(data: Obj, name: string): Val | undefined {
    const { machine } = this;
    switch (name) {
      case "append":
      case "set":
        return nat(name, ([key = UNDEF, value = UNDEF]) => {
          machine.setAt(data, key, value);
          return UNDEF;
        });
      case "get":
        return nat(name, ([key = UNDEF]) =>
          isStr(key) && !key.v.includes(HOLE)
            ? (data.props.get(key.v) ?? (data.open ? join(NULL, unk({ type: "string" })) : NULL))
            : unk(),
        );
      case "has":
        return nat(name, () => unk({ type: "boolean" }));
      case "delete":
        return nat(name, ([key = UNDEF]) => {
          if (isStr(key)) machine.write(data.props, key.v, UNDEF);
          return UNDEF;
        });
      case "toString":
        return nat(name, () => {
          const names = [...data.props].filter(([, value]) => !isNullish(value));
          const isSure = names.every(([, value]) =>
            optionsOf(value).every((one) => !isNullish(one)),
          );
          const text = prim(names.map(([key]) => `${key}=${HOLE}`).join("&"));
          if (data.open) return prim(HOLE);
          return isSure ? text : join(prim(""), text);
        });
      case "entries":
      case "forEach":
      case "keys":
      case "values":
        return nat(name, () => unk({ truthy: true }));
      default:
        return undefined;
    }
  }

  #typed = 0;
  /** What somebody types. `isTidy`: the browser takes spaces away, as it does for an email. */
  typed(isTidy = false): Val {
    this.#typed += 1;
    const spaces = isTidy ? undefined : true;
    return unk({ type: "string", part: "event", typed: this.#typed, spaces });
  }

  /**
   * What a handler gets. `form`: the names of the inputs of a form. `chosen`: what somebody can
   * choose there, if the code says it.
   */
  event(form: ReadonlySet<string> | null, chosen?: Val): Obj {
    const target = obj(
      { value: chosen ?? this.typed(), name: prim(HOLE) },
      { open: true, notes: { part: "event" }, data: { form } },
    );
    for (const name of form ?? []) {
      if (!target.props.has(name)) {
        target.props.set(
          name,
          obj({ value: unk({ type: "string", part: "event" }) }, { open: true }),
        );
      }
    }
    return obj(
      {
        target,
        currentTarget: target,
        preventDefault: nat("", () => UNDEF),
        stopPropagation: nat("", () => UNDEF),
      },
      { open: true, notes: { part: "event" }, data: { form } },
    );
  }
}

/* -------------------------------------------------------------- Helpers */

/** `react-toastify` shows texts, numbers and elements. An object breaks the others. */
function isNoText(value: Val, pkg: string): boolean {
  if (value.k === "elem") return false;
  if (pkg === "react-toastify" && (isNullish(value) || value.k === "arr")) return true;
  if (value.k === "prim") return typeof value.v === "boolean";
  if (value.k === "arr") return itemsOf(value).items.some(({ k }) => k === "obj");
  return value.k === "obj" || (value.k === "unk" && /^(object|boolean)$/.test(value.type ?? ""));
}

/** The way where another request has failed. */
const isOfOther = ({ caught }: Control): boolean =>
  caught?.value.k === "obj" &&
  /^(AxiosError|TypeError|SyntaxError)$/.test(String(caught.value.data?.name ?? "")) &&
  caught.value.notes?.told === undefined;

/** At least two words. */
export const isSentence = (text: string) => /\p{L}{2,}.*\s+.*\p{L}/u.test(text);
/** One word is enough where only an error can bring it up: `<h1>ERROR</h1>`. */
export const isShortError = (text: string) =>
  /^(an? )?(errors?|failed|failure|not found|oops)[.!]*$/i.test(text.trim());

const isLoginKey = (key: Val | undefined): true | undefined =>
  key && isStr(key) && /token|jwt|user|auth|session|login/i.test(key.v) ? true : undefined;

/** `toast({ title, description })`, `Swal.fire(title, text)` */
function messageIn(args: readonly Val[]): Val | undefined {
  const [first] = args;
  if (first?.k !== "obj" || first.tag) return first;
  for (const name of ["description", "text", "message", "content", "title"]) {
    const value = first.props.get(name);
    if (value && !isNullish(value)) return value;
  }
  return undefined;
}

function methodOf(value: Val | undefined): string {
  if (!value || isNullish(value)) return "GET";
  const names = new Set(
    optionsOf(value).map((one) => (isStr(one) ? one.v.toUpperCase() : isNullish(one) ? "GET" : "")),
  );
  const [only = ""] = names;
  return names.size === 1 && /^[A-Z]{3,7}$/.test(only) ? only : "ANY";
}

/** The inputs that it comes from. */
const typedIn = (value: Val | undefined): number[] =>
  (value ? optionsOf(value) : []).flatMap((one) =>
    one.k === "unk" && one.typed !== undefined ? [one.typed] : [],
  );

/** Everything that it can be, the other one can be as well: both come from the same input. */
const isPartOf = (value: Val, shown: Val): boolean => {
  const all = optionsOf(shown);
  const isSame = (one: Val, other: Val) =>
    one.k === "prim"
      ? other.k === "prim" && one.v === other.v
      : one.k === "unk" && one.typed !== undefined
        ? other.k === "unk" && one.typed === other.typed
        : one === other;
  return optionsOf(value).every((one) => all.some((other) => isSame(one, other)));
};

/** What is so whichever of both happens. */
export const bothProve = (some: readonly Proof[], others: readonly Proof[]): Proof[] =>
  some.flatMap(({ field, known }) => {
    const other = others.find((one) => one.field === field);
    const size = [known.size, other?.known.size];
    return other
      ? [
          {
            field,
            known: {
              truthy: true,
              spaces: known.spaces || other.known.spaces || undefined,
              size: size.every((one) => one !== undefined)
                ? [Math.min(...size.map((one) => one?.[0] ?? 0)), Infinity]
                : undefined,
            },
          },
        ]
      : [];
  });

/** What JSON.stringify was given. */
const dataOf = (value: Val | undefined): Val | undefined =>
  value?.k === "obj" && value.tag === "json" ? (value.data.value as Val) : value;

/** There can be more fields than the ones that are known. */
const isUnclear = (value: Val | undefined): boolean =>
  value !== undefined &&
  optionsOf(value).some(
    (one) =>
      (one.k === "unk" && one.type !== "string") ||
      (one.k === "obj" && (one.open || one.props.has(HOLE))),
  );

/** One slash between them. */
export const asPath = (start: Piece, end: Piece): Piece =>
  glue(
    { ...start, text: `${start.text.replace(/\/+$/, "")}/` },
    { ...end, text: end.text.replace(/^\/+/, "") },
  );

/** `baseURL` and a path, the way axios puts them together. */
function withBase(base: Val, path: Val): Val {
  const texts = (value: Val): Piece[] =>
    optionsOf(value).map((one) =>
      isNullish(one)
        ? { text: "" }
        : one.k === "obj" && one.tag === "url"
          ? { text: textOfUrl(one) }
          : isStr(one) || one.k === "unk"
            ? pieceOf(one)
            : { text: HOLE },
    );
  const urls = texts(path).flatMap((end) =>
    texts(base).map((start) =>
      /^[a-z][a-z\d+.-]*:\/\//i.test(end.text) || start.text === "" ? end : asPath(start, end),
    ),
  );
  return join(...distinct(urls).map(textFrom));
}

const textOfUrl = (value: Obj): string => {
  const href = value.props.get("href");
  return href && isStr(href) ? href.v : HOLE;
};

/** The path of a page, without what follows a question mark. Undefined if it is not known. */
export function addressOf(value: Val): string | undefined {
  const text = value.k === "obj" ? value.props.get("pathname") : value;
  if (!text || !isStr(text)) return undefined;
  const [path = ""] = text.v.split(/[?#]/);
  if (!path.startsWith("/") || path.startsWith("//")) return undefined;
  return textAllowed(path) ?? (path === "/" ? "/" : undefined);
}

const MESSAGE_NAME = /^(message|msg|errors?|detail|reason)$/i;

/** The body of an answer as the browser gets it. */
export function toldValue(value: Val, name = "message", depth = 0): Val {
  const notes = { told: ANSWER };
  if (depth > 5) return unk(notes);
  switch (value.k) {
    case "prim": {
      if (!isStr(value)) return { k: "prim", v: value.v, told: ANSWER };
      const text = MESSAGE_NAME.test(name) ? textAllowed(value.raw ?? value.v) : null;
      if (text !== null) return { ...prim(text.replaceAll("…", HOLE)), told: ANSWER } as Prim;
      return value.v !== "" && (MESSAGE_NAME.test(name) || value.v.includes(HOLE))
        ? unk({ ...notes, type: "string", truthy: true })
        : prim(value.v);
    }
    case "obj": {
      if (value.tag !== undefined) return unk({ ...notes, type: "object", truthy: true });
      const result = obj({}, { open: value.open, notes });
      // `errors: { email: "This email is taken." }`
      const isList = /^(errors|fieldErrors|fields|details|issues)$/.test(name);
      for (const [key, one] of value.props) {
        result.props.set(key, toldValue(one, isList ? "message" : key, depth + 1));
      }
      return result;
    }
    case "arr": {
      const { items, open } = itemsOf(value);
      return arr(
        items.map((one) => toldValue(one, name, depth + 1)),
        open,
      );
    }
    case "any":
      return join(...value.options.map((one) => toldValue(one, name, depth + 1)));
    case "unk":
      return unk({ ...notes, type: value.type, truthy: value.truthy });
    default:
      return unk({ ...notes, truthy: truth(value) });
  }
}

export const isTold = (value: Val): boolean =>
  value.k === "prim" ? value.told === ANSWER : noteOf(value, "told") === ANSWER;

export { isNum };
