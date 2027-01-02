import type { Code } from "./code.js";
import type { Spot } from "./facts.js";

/**
 * What the tracer knows about a value. Nothing here is a real value of the
 * repository's program: it is what can be said without running it.
 */

/** Stands for the part of a text that is only known when the app runs. */
export const HOLE = "\uE000";
/** More possible values than this are "unknown". */
const MAX_OPTIONS = 12;
const MAX_TEXT = 1_000;
const MAX_ITEMS = 200;
/** How long a list gets that only perhaps has these entries: `setMessages([...messages, one])`. */
const MAX_JOINED = 24;

/** Everything that can change lives in a store, so that a branch can be undone. */
export type Store = Map<string, Val>;
/** The names of one block of code. A name that a branch did not reach does not exist there. */
export class Names extends Map<string, Val> {}

export type Part = "body" | "params" | "query" | "event" | "answer" | "env";

/** What a check has already said about a value. */
export interface Known {
  truthy?: boolean | undefined;
  /** How long it is, and how large: from, to. */
  size?: readonly [number, number] | undefined;
  range?: readonly [number, number] | undefined;
  /** It is one of these texts. */
  oneOf?: readonly string[] | undefined;
  /** Tests that it has passed: "isEmail". */
  passed?: readonly string[] | undefined;
  /** Somebody can have typed only spaces: then nothing is left after `trim()`. */
  spaces?: boolean | undefined;
}
/** Something that is known about a field of the request: "body.email". */
export interface Proof {
  field: string;
  known: Known;
}

/** What is remembered about where an unknown value comes from. */
export interface Notes extends Known {
  type?: "string" | "number" | "boolean" | "object" | "function" | undefined;
  /** Results of these steps (numbers of the trace). */
  steps?: readonly number[] | undefined;
  /** The whole body, or a value of the event. */
  part?: Part | undefined;
  /** What somebody has typed: the same number is the same input. */
  typed?: number | undefined;
  /** It was compared with this text. */
  cmp?: string | undefined;
  /** The name of the property that was compared: `user.role === "admin"`. */
  cmpOf?: string | undefined;
  /** It was compared with another value that is not known either. */
  isMatch?: boolean | undefined;
  /** It is true if they are different: `role !== "admin"`, `!isAdmin`. */
  isNot?: boolean | undefined;
  /** The name of the property that it was read from. "" and all that is in it: the request sent it. */
  about?: string | undefined;
  /** It says who is logged in: a session, a token, a header. */
  auth?: boolean | undefined;
  /** A token or cookie of somebody who is not logged in: there is none, or it is a wrong one. */
  nobody?: boolean | undefined;
  /** Made from it with a secret key. Nobody without the key can send the same. */
  keyed?: boolean | undefined;
  /** A token that the server has just made: it is a right one, whoever gets it. */
  issued?: boolean | undefined;
  /** A pattern as it is written: `/^\/(login|signup)/`. */
  pattern?: string | undefined;
  /** An entry of this model. */
  model?: string | undefined;
  /** It comes from the answer to the request with this number. */
  told?: number | undefined;
  /** Where it was handed to a component. */
  from?: Spot | undefined;
  /** The name of the setting that it is: `import.meta.env.VITE_API`. */
  setting?: string | undefined;
  /** Its place in the request: "body.email". */
  field?: string | undefined;
  /** It is the length of this field. */
  sizeOf?: string | undefined;
  /** What is known about the request if it is true, and if it is not. */
  proves?: { yes: readonly Proof[]; no: readonly Proof[] } | undefined;
  /** What a package found out about the request: what is known if there was nothing wrong. */
  outcome?: readonly Proof[] | undefined;
  /** It was sent as plain text, not as JSON. */
  isPlain?: boolean | undefined;
  /** What is in it for sure: `id` in a token that was verified. */
  claims?: readonly string[] | undefined;
}

export interface Unk extends Notes {
  k: "unk";
}
export interface Prim {
  k: "prim";
  v: string | number | boolean | null | undefined;
  /** The text as it is written: every inserted value is a hole, even a known one. */
  raw?: string | undefined;
  told?: number | undefined;
  /** Undefined because a chain ended early: `a?.b.c` without `a`. */
  cut?: boolean | undefined;
  /** A text of the browser's own code that was put on the screen because of an answer. */
  own?: boolean | undefined;
  from?: Spot | undefined;
  steps?: readonly number[] | undefined;
  /** Undefined because nobody is logged in: `req.session.userId`. */
  nobody?: boolean | undefined;
  /** Undefined because nothing in the whole project ever sets it: `req.student`. */
  isMissing?: boolean | undefined;
  /** Null because the browser keeps nothing under this name yet. */
  stored?: string | undefined;
  /** The text begins with this setting. */
  setting?: string | undefined;
  /** A setting stands somewhere else in it: whoever builds the website wrote one word there. */
  isFixed?: boolean | undefined;
  /** It was sent as plain text, not as JSON. */
  isPlain?: boolean | undefined;
}
export interface Obj {
  k: "obj";
  props: Store;
  /** It can have more properties than those. */
  open: boolean;
  /** Where it is made: objects from the same place are the same kind of thing. */
  site: unknown;
  cls?: Cls | undefined;
  /** What it stands for: "app", "req", "error"… */
  tag?: string | undefined;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  notes?: Notes | undefined;
}
/** The items of an array, or registrations. Never changed, only replaced. */
export interface List {
  k: "list";
  items: readonly Val[];
  /** There can be more items, or fewer. */
  open: boolean;
  /** Those that are there for sure although the list is open. */
  sure?: ReadonlySet<Val> | undefined;
}
export interface Arr {
  k: "arr";
  store: Store;
  site: unknown;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export interface Scope {
  vars: Store;
  parent: Scope | null;
  /** The function whose names these are. */
  fn?: Fn;
  /** Names that an import gives to a module. */
  links?: Map<string, { from: string; name: string }>;
  path?: string;
  /** Names of a block that is over: nobody can use them here. */
  hidden?: ReadonlySet<string>;
}
export interface Fn {
  k: "fn";
  code: Code;
  path: string;
  scope: Scope;
  self: Val | undefined;
  home: Cls | undefined;
  props: Store;
  /** The name it was given by a declaration around it: `const get = wrap(…)`. */
  alias?: { name: string; place: Spot; isMade?: boolean; wraps?: boolean } | undefined;
  /** The component that made it, and the JSX attribute that passed it on. */
  owner?: unknown;
  given?: Spot | undefined;
}
export interface Nat {
  k: "nat";
  name: string;
  call: (args: Val[], site: Site, self: Val) => Val;
  props?: Store | undefined;
  tag?: string | undefined;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  alias?: { name: string; place: Spot; isMade?: boolean; wraps?: boolean } | undefined;
  owner?: unknown;
  given?: Spot | undefined;
}
export interface Cls {
  k: "cls";
  code: Code;
  path: string;
  scope: Scope;
  parent: Val | undefined;
  props: Store;
  name: string;
}
export interface Any {
  k: "any";
  options: readonly Val[];
}
/** Something from a package, or a global of the platform (`pkg` is ""). */
export interface Lib {
  k: "lib";
  pkg: string;
  chain: readonly string[];
  /** The result of a call that nobody has waited for yet. */
  pending?: { name: string; place: Spot } | undefined;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export interface Prom {
  k: "prom";
  /** Null: it never succeeds. */
  value: Val | null;
  errors: readonly Thrown[];
  /** A query that is not sent yet can still be refined: `.sort()`. */
  query?:
    | {
        node: StepNode | null;
        /** `.populate("user")`: it reads from another model as well. */
        more?: (args: readonly Val[], site: Site) => void;
      }
    | undefined;
  /** What is known about the request once it has succeeded. */
  proofs?: readonly Proof[];
  /** In a browser: another request than the one that is followed, sent after that one. */
  isOther?: boolean | undefined;
  /** It was sent side by side: waiting for it is not waiting for the answer that is followed. */
  isAside?: boolean | undefined;
  /** What `.unwrap()` gives, for a promise of Redux. */
  inner?: Prom | undefined;
}
export interface Elem {
  k: "elem";
  type: Val | string | null;
  props: Obj;
  place: Spot;
  key: string;
  /** Places of its attributes. */
  attrs: ReadonlyMap<string, Spot>;
  /** Places and texts of its children, in the order of `children`. */
  owner?: unknown;
  /** The conditions around it: `token ? <Orders /> : <LoggedOut />`. */
  control?: readonly Control[] | undefined;
  /** `<PrivateRoute component={Orders} />`: it is made somewhere else, from what was given. */
  isGiven?: boolean;
  /** `<Route component={Orders} />`: the router makes it, and gives it what it knows. */
  isRouted?: boolean;
}
export type Val = Unk | Prim | Obj | List | Arr | Fn | Nat | Cls | Any | Lib | Prom | Elem;

/** Where a call is, and what it looks like there: "stripe.customers.create". */
export interface Site {
  place: Spot;
  name: string;
  code: Code;
}

/** One step that was seen, in the order in which it runs. */
export interface StepNode {
  id: number;
  kind:
    | "check"
    | "controller"
    | "service"
    | "database"
    | "library"
    | "outside"
    | "browser"
    | "component";
  name: string;
  place: Spot;
  at: Spot | null;
  parent: StepNode | null;
  fields: Set<string>;
  sometimes: boolean;
  /** A function that does nothing worth a step is left out. */
  keep: boolean;
}

/** A condition, or a caught error, that led to where the code is now. */
export interface Control {
  steps: readonly number[];
  cmp: string | undefined;
  cmpOf?: string | undefined;
  /** The condition says that something is not so. */
  isNot?: boolean | undefined;
  /** Two values of which nobody knows either: `user._id === id`. */
  isMatch?: boolean | undefined;
  /** The name of the property that decided, also if a variable holds it now. */
  about?: string | undefined;
  /** Names that the condition says "no" to: `!user && loading` gives user. */
  denied?: ReadonlySet<string> | undefined;
  auth: boolean;
  /** It depends on the answer that is looked at. */
  told?: boolean;
  names: ReadonlySet<string>;
  /** The condition was true. */
  holds: boolean;
  /** It is unknown, so the other way is possible as well. */
  open: boolean;
  caught: Thrown | null;
}

/** Where something was decided: the functions from the inside to the outside. */
export type Where = readonly {
  node: StepNode | null;
  place: Spot;
  control: readonly Control[];
  /** An earlier way out was about a login: `if (req.user || isOpen) return next();`. */
  asked?: boolean | undefined;
}[];

/** An error on its way, with what decided about it. */
export interface Thrown {
  value: Val;
  /** The `throw`; null for errors of packages and the database. */
  where: Where | null;
  /** The steps that failed, if it is not a `throw`. */
  steps: readonly number[];
  /** What was changed on the good way since: `ask().then(good).catch(bad)`. */
  undo?: readonly (readonly [Store, string, Val | undefined])[] | undefined;
  /** What the answer had as its status then: `res.status(401); throw new Error("No token.");`. */
  status?: Val | undefined;
}

export const prim = (v: Prim["v"]): Prim => ({ k: "prim", v });
/** An answer without a body, and one that is a page or a plain text of Express. */
export const NO_BODY: Prim = { k: "prim", v: "" };
export const PAGE: Prim = { k: "prim", v: HOLE };
export const UNDEF = prim(undefined);
export const NULL = prim(null);
export const TRUE = prim(true);
export const FALSE = prim(false);
export const bool = (value: boolean) => (value ? TRUE : FALSE);
export const unk = (notes: Notes = {}): Unk => ({ k: "unk", ...notes });
export const list = (
  items: readonly Val[],
  open = false,
  sure?: ReadonlySet<Val> | undefined,
): List =>
  open && sure && sure.size > 0 ? { k: "list", items, open, sure } : { k: "list", items, open };

export const arr = (
  items: readonly Val[],
  open = false,
  site: unknown = null,
  sure?: ReadonlySet<Val> | undefined,
): Arr => ({
  k: "arr",
  store: new Map([["items", list(items, open, sure)]]),
  site,
});

export const isSure = ({ open, sure }: List, item: Val): boolean =>
  !open || sure?.has(item) === true;

/** The same list with every item changed. */
export function mapped(all: List, change: (item: Val) => Val): List {
  const pairs = all.items.map((item) => [item, change(item)] as const);
  return list(
    pairs.map(([, item]) => item),
    all.open,
    new Set(pairs.flatMap(([before, item]) => (all.sure?.has(before) ? [item] : []))),
  );
}
export const itemsOf = (value: Arr): List => value.store.get("items") as List;

export const obj = (
  props: Record<string, Val> = {},
  rest: Partial<Omit<Obj, "k" | "props">> = {},
): Obj => ({
  k: "obj",
  props: new Map(Object.entries(props)),
  open: false,
  site: null,
  ...rest,
});

export const nat = (name: string, call: Nat["call"], rest: Partial<Nat> = {}): Nat => ({
  k: "nat",
  name,
  call,
  ...rest,
});
export const lib = (pkg: string, chain: readonly string[] = [], rest: Partial<Lib> = {}): Lib => ({
  k: "lib",
  pkg,
  chain,
  ...rest,
});
export const prom = (value: Val | null, errors: readonly Thrown[] = []): Prom => ({
  k: "prom",
  value,
  errors,
});

export const isStr = (value: Val): value is Prim & { v: string } =>
  value.k === "prim" && typeof value.v === "string";
export const isNum = (value: Val): value is Prim & { v: number } =>
  value.k === "prim" && typeof value.v === "number";
export const isNullish = (value: Val): value is Prim & { v: null | undefined } =>
  value.k === "prim" && (value.v === null || value.v === undefined);
export const isCallable = (value: Val): value is Fn | Nat => value.k === "fn" || value.k === "nat";

export const optionsOf = (value: Val): readonly Val[] =>
  value.k === "any" ? value.options : [value];

/** Ordinary text of a value inside of another text. */
export function textOf(value: Val): string {
  if (value.k === "prim") {
    return String(value.v);
  }

  return HOLE;
}

/** A part of a text, and the setting that it begins with. */
export interface Piece {
  text: string;
  setting?: string | undefined;
  isFixed?: boolean | undefined;
}

export function pieceOf(value: Val): Piece {
  const text = textOf(value);
  if (value.k === "unk") return { text, setting: value.setting };
  return value.k === "prim" ? { text, setting: value.setting, isFixed: value.isFixed } : { text };
}

export function glue(a: Piece, b: Piece): Piece {
  const text = a.text + b.text;
  // `${VITE_API}${VITE_PREFIX}/users`: both together are the beginning.
  const isBoth = a.text === HOLE && b.text.startsWith(HOLE);
  return {
    text,
    setting:
      a.text === ""
        ? b.setting
        : isBoth
          ? a.setting && b.setting && `${a.setting} ${b.setting}`
          : a.setting,
    isFixed:
      a.isFixed ||
      b.isFixed ||
      // Behind "?" it says nothing about the route.
      (a.text !== "" && !isBoth && b.setting !== undefined && !a.text.includes("?")) ||
      undefined,
  };
}

/** Without those that say the same. */
export function distinct(pieces: readonly Piece[]): Piece[] {
  const key = ({ text, setting, isFixed }: Piece) => JSON.stringify([text, setting, isFixed]);
  return [...new Map(pieces.map((one) => [key(one), one])).values()];
}

/** The text with all that is known about its settings. */
export const textFrom = ({ text, setting, isFixed }: Piece): Prim => ({
  ...prim(cut(tidy(text))),
  ...(setting === undefined ? {} : { setting }),
  ...(isFixed ? { isFixed } : {}),
});

/** What an error makes of its message. */
export function asText(value: Val | undefined): Val {
  if (value === undefined || (value.k === "prim" && value.v === undefined)) return prim("");
  if (value.k === "any") return join(...value.options.map(asText));
  return value.k === "unk" ? { ...value, type: "string" } : value;
}

export const cut = (text: string): string =>
  text.length <= MAX_TEXT ? text : text.slice(0, MAX_TEXT) + HOLE;

/** Neighbouring holes are one hole. */
export const tidy = (text: string): string => text.replace(/\uE000{2,}/g, HOLE);

/** `/\/$/`, `/\/+$/` */
export const LAST_SLASH = /^\/\\\/[+*]?\$\/[gu]*$/;

/** The opposite answer says the opposite. */
export const flipped = (value: Val): Notes["proves"] => {
  const proves = value.k === "unk" ? provenBy(value) : undefined;
  return proves && { yes: proves.no, no: proves.yes };
};

/** What is known about the request if this is something, and if it is not. */
export function provenBy({ proves, field, sizeOf }: Notes): Notes["proves"] {
  if (proves) return proves;
  if (sizeOf !== undefined) {
    const known: Known = { size: [1, Infinity], truthy: true };
    return { yes: [{ field: sizeOf, known }], no: [] };
  }
  return field === undefined
    ? undefined
    : {
        yes: [{ field, known: { truthy: true } }],
        no: [{ field, known: { truthy: false } }],
      };
}

/** True, false, or undefined if it can be both. */
export function truth(value: Val): boolean | undefined {
  switch (value.k) {
    case "prim":
      return typeof value.v === "string" && value.v.includes(HOLE)
        ? value.v.replaceAll(HOLE, "") === ""
          ? undefined
          : true
        : Boolean(value.v);
    case "unk":
      return value.truthy;
    case "any": {
      const [first, ...rest] = value.options.map(truth);
      return rest.every((one) => one === first) ? first : undefined;
    }
    case "lib":
      return value.pkg === "" && value.chain.length > 1 ? undefined : true;
    default:
      return true;
  }
}

const mergeSteps = (a: readonly number[] = [], b: readonly number[] = []) =>
  a.length + b.length === 0 ? undefined : [...new Set([...a, ...b])];

export function stepsOf(value: Val): readonly number[] {
  switch (value.k) {
    case "unk":
    case "prim":
      return value.steps ?? [];
    case "obj":
      return value.notes?.steps ?? [];
    case "any":
      return value.options.reduce<readonly number[]>(
        (all, one) => mergeSteps(all, stepsOf(one)) ?? [],
        [],
      );
    default:
      return [];
  }
}

export function noteOf<Name extends keyof Notes>(value: Val, name: Name): Notes[Name] {
  switch (value.k) {
    case "unk":
      return value[name];
    case "obj":
      return value.notes?.[name];
    case "any":
      return value.options.map((one) => noteOf(one, name)).find((note) => note !== undefined);
    default:
      return undefined;
  }
}

const hull = (a: Known["size"], b: Known["size"]): Known["size"] =>
  a && b && [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

/** Nothing new: then it stays the very same value, and the next comparison is over at once. */
function kept<V extends object>(made: V, ...known: V[]): V {
  const names = Object.keys(made) as (keyof V)[];
  return known.find((one) => names.every((name) => one[name] === made[name])) ?? made;
}

const joinUnk = (a: Unk, b: Unk): Unk => kept(joinedUnk(a, b), b, a);

const joinedUnk = (a: Unk, b: Unk): Unk => ({
  k: "unk",
  type: a.type === b.type ? a.type : undefined,
  truthy: a.truthy === b.truthy ? a.truthy : undefined,
  steps: mergeSteps(a.steps, b.steps),
  part: a.part === b.part ? a.part : undefined,
  cmp: a.cmp ?? b.cmp,
  cmpOf: a.cmpOf ?? b.cmpOf,
  isNot: a.cmp === undefined ? b.isNot : a.isNot,
  isMatch: a.isMatch || b.isMatch || undefined,
  about: a.about === b.about ? a.about : undefined,
  auth: a.auth || b.auth || undefined,
  nobody: (a.nobody && b.nobody) || undefined,
  keyed: (a.keyed && b.keyed) || undefined,
  issued: a.issued || b.issued || undefined,
  model: a.model === b.model ? a.model : undefined,
  told: a.told ?? b.told,
  from: a.from ?? b.from,
  setting: a.setting === b.setting ? a.setting : undefined,
  isPlain: (a.isPlain && b.isPlain) || undefined,
  claims: a.claims === b.claims ? a.claims : undefined,
  field: a.field === b.field ? a.field : undefined,
  sizeOf: a.sizeOf === b.sizeOf ? a.sizeOf : undefined,
  size: hull(a.size, b.size),
  range: hull(a.range, b.range),
  oneOf: a.oneOf && b.oneOf && [...new Set([...a.oneOf, ...b.oneOf])],
  passed: a.passed?.filter((one) => b.passed?.includes(one)),
  spaces: a.spaces || b.spaces || undefined,
  typed: a.typed === b.typed ? a.typed : undefined,
  // The same question, asked in the same words.
  proves: a.proves === b.proves ? a.proves : undefined,
  outcome: a.outcome === b.outcome ? a.outcome : undefined,
});

function joinLists(a: List, b: List): List {
  if (a === b) return a;
  let same = 0;

  while (
    same < a.items.length &&
    same < b.items.length &&
    isSame(a.items[same] as Val, b.items[same] as Val)
  ) {
    same += 1;
  }

  if (same === a.items.length && same === b.items.length) {
    return a.open === b.open ? a : list(a.items, true);
  }

  // One is the other with more at its end: keep the longer one.
  if (same === a.items.length) return a.open || !b.open ? list(b.items, true) : b;
  if (same === b.items.length) return list(a.items, true);
  // A long list is joined again and again: look for the very same entry first.
  const known = new Set(a.items);
  const most = Math.max(MAX_JOINED, a.items.length, Math.min(b.items.length, MAX_ITEMS));
  const room = most - a.items.length;
  const more: Val[] = [];
  for (const one of b.items.slice(same)) {
    if (more.length >= room) break;
    if (!known.has(one) && !a.items.some((own) => isAlike(own, one))) more.push(one);
  }
  return a.open && more.length === 0 ? a : list([...a.items, ...more], true);
}

/** Two entries of a list that say the same: `{ id: 1, text: "Saved" }` twice. */
function isAlike(a: Val, b: Val): boolean {
  if (a.k !== "obj" || b.k !== "obj" || a.site === null || a.site !== b.site)
    return sameValue(a, b);
  let count = 0;
  for (const [name, one] of a.props) {
    if (isPlainNumber(one)) continue;
    const other = b.props.get(name);
    if (other === undefined || !sameValue(one, other)) return false;
    count += 1;
  }
  for (const one of b.props.values()) if (!isPlainNumber(one)) count -= 1;
  return count === 0;
}
const isPlainNumber = (value: Val) =>
  (value.k === "prim" && typeof value.v === "number") ||
  (value.k === "unk" && (value.type === "number" || value.type === undefined));

export function isSame(a: Val, b: Val): boolean {
  if (a === b) return true;
  if (a.k === "prim" && b.k === "prim") {
    return (
      a.v === b.v &&
      a.raw === b.raw &&
      a.told === b.told &&
      a.setting === b.setting &&
      a.isPlain === b.isPlain
    );
  }
  if (a.k === "fn" && b.k === "fn") return a.code === b.code && a.scope === b.scope;
  if (a.k === "lib" && b.k === "lib") {
    return a.pkg === b.pkg && a.chain.join(".") === b.chain.join(".") && a.data === b.data;
  }
  return false;
}

let joinDepth = 0;

/**
 * Objects that were joined already, until one of them changes. A page with a large form asks for
 * the same two objects thousands of times.
 */
let joined = new WeakMap<Val, WeakMap<Val, Val>>();
let isJoined = false;

/** Something inside an object has changed. Names of variables are no part of a value. */
export function changed(store: Store): void {
  if (!isJoined || store instanceof Names) return;
  joined = new WeakMap();
  isJoined = false;
}

function remember(a: Val, b: Val, both: Val): Val {
  const others = joined.get(a) ?? new WeakMap<Val, Val>();
  joined.set(a, others.set(b, both));
  isJoined = true;
  return both;
}

function joinPair(a: Val, b: Val): Val | undefined {
  if (isSame(a, b)) return a;
  if (a.k === "unk" && b.k === "unk") return joinUnk(a, b);
  if (a.k === "list" && b.k === "list") return joinLists(a, b);
  if (a.k === "prom" && b.k === "prom") {
    return {
      k: "prom",
      value: a.value && b.value ? join(a.value, b.value) : (a.value ?? b.value),
      errors: [...a.errors, ...b.errors],
    };
  }

  // The same function made again, for example by rendering twice.
  if (a.k === "fn" && b.k === "fn" && a.code === b.code) return b;
  if (a.k === "elem" && b.k === "elem" && a.place === b.place) return b;
  if (joinDepth > 4) return undefined;

  if (a.k === "obj" && b.k === "obj" && a.site !== null && a.site === b.site && a.tag === b.tag) {
    // Deeper inside, less is joined.
    const known = joinDepth === 0 ? joined.get(a)?.get(b) : undefined;
    if (known) return known;
    joinDepth += 1;
    try {
      const props: Store = new Map();
      let isNew = a.open && !b.open;
      for (const name of new Set([...a.props.keys(), ...b.props.keys()])) {
        const [one, other] = [a.props.get(name) ?? UNDEF, b.props.get(name)];
        const both = one === other ? one : join(one, other ?? UNDEF);
        isNew ||= other === undefined || !isSame(both, other);
        props.set(name, both);
      }
      const both = isNew ? { ...b, props, open: a.open || b.open } : b;
      if (joinDepth === 1) {
        remember(a, b, both);
      }
      return both;
    } finally {
      joinDepth -= 1;
    }
  }

  if (a.k === "arr" && b.k === "arr" && a.site !== null && a.site === b.site) {
    const known = joined.get(a)?.get(b);
    if (known) return known;
    const items = joinLists(itemsOf(a), itemsOf(b));
    return remember(a, b, items === itemsOf(b) ? b : { ...b, store: new Map([["items", items]]) });
  }

  return undefined;
}

/** A value that is one of these. */
export function join(...values: Val[]): Val {
  const options: Val[] = [];

  for (const value of values.flatMap(optionsOf)) {
    let done = options.includes(value);
    if (done) continue;

    for (const [at, known] of options.entries()) {
      const both = joinPair(known, value);
      if (both !== undefined) {
        options[at] = both;
        done = true;
        break;
      }
    }

    if (!done) options.push(value);
  }

  if (options.length === 1) return options[0] as Val;
  if (options.length > MAX_OPTIONS) {
    return unk({
      steps: mergeSteps(options.flatMap((one) => [...stepsOf(one)])),
      truthy: truth({ k: "any", options }),
      auth: options.some((one) => noteOf(one, "auth")) || undefined,
    });
  }

  return options.length === 0 ? UNDEF : { k: "any", options };
}

/**
 * The value as it is now. What a branch does to an object is undone when the
 * branch is over, but an answer or an error that left it stays what it was.
 */
export function snapshot(value: Val, depth = 0): Val {
  if (depth > 4) return value;
  switch (value.k) {
    case "any":
      return { k: "any", options: value.options.map((one) => snapshot(one, depth + 1)) };
    case "obj":
      return {
        ...value,
        props: new Map(
          [...value.props].map(([name, one]) => [name, snapshot(one, depth + 1)] as const),
        ),
      };
    case "arr": {
      const items = mapped(itemsOf(value), (one) => snapshot(one, depth + 1));
      return { ...value, store: new Map([["items", items]]) };
    }
    default:
      return value;
  }
}

/** Properties whose names are only known when the app runs are kept under this name. */
export const isOpen = (value: Obj): boolean => value.open || value.props.has(HOLE);

/** The value, if it is known to be truthy or falsy. Undefined: that cannot be. */
export function narrow(value: Val, truthy: boolean): Val | undefined {
  const known = truth(value);

  if (known !== undefined) return known === truthy ? value : undefined;
  if (value.k === "unk") return { ...value, truthy };
  if (value.k === "any") {
    const options = value.options.flatMap((one) => narrow(one, truthy) ?? []);
    return options.length === 0 ? undefined : join(...options);
  }
  return value;
}

/** A header that says who is asking. Other headers say nothing about that. */
export const isCredential = (name: string) =>
  /auth|token|cookie|secret|signature|session|jwt|key|password/i.test(name);

/** Every way it can be is a wrong token, or nothing at all. */
export const isNobody = (value: Val): boolean => {
  const all = optionsOf(value);
  return (
    all.some((one) => one.k === "unk" && one.nobody) &&
    all.every((one) =>
      one.k === "unk" ? one.nobody : isNullish(one) || (isStr(one) && one.v === ""),
    )
  );
};

export const isKeyed = (value: Val): boolean =>
  optionsOf(value).every((one) => one.k === "unk" && one.keyed === true);

/**
 * What was found for a wrong token: nothing at all, or an answer that says so. Everything that
 * is read from it is missing, except what says that something is wrong.
 */
export const NOTHING: Unk = { k: "unk", auth: true, nobody: true, truthy: false };

/** `found.rows.length`, `{ error }`, `answer.status` of such an answer. */
export function partOfNothing(name: string): Val | undefined {
  if (/^(length|size|count|total|rowCount|affectedRows)$/.test(name)) return prim(0);
  if (/^(error|err)$/.test(name)) return unk({ truthy: true });
  return /^status(Code)?$/.test(name) ? prim(401) : undefined;
}

/**
 * Whether a function with this name finds or checks somebody: it finds nobody for a wrong
 * token. `isPublic(request)` and `skipsLogin(request)` ask something else.
 */
export function asksWhoItIs(name: string): boolean {
  const last = name.split(".").at(-1) ?? "";
  if (/^(skip|allow|bypass|ignore|exempt)|public|guest|optional|disabled|route|path/i.test(last))
    return false;
  return (
    !/^(is|has|can|may|are|should|must)(?![a-z])/.test(last) ||
    /auth|valid|log|verif|token|sess|user|admin|member|role|sign/i.test(last)
  );
}

/**
 * Whether a simple pattern fits: letters, signs, `^`, `$` and choices in brackets. It is taken
 * apart into the texts that it stands for. Patterns of a project are never run.
 */
export function fitsPattern(pattern: string, text: string): boolean | undefined {
  const [, source = "", flag] = /^\/(.*)\/(i?)$/s.exec(pattern) ?? [];
  const [START, END] = ["\u0001", "\u0002"];
  let at = 0;
  const choices = (depth: number): string[] | undefined => {
    const all: string[] = [];
    let now = [""];
    for (; at < source.length; at += 1) {
      let sign = source[at] as string;
      if (sign === ")") break;
      if (sign === "|") {
        all.push(...now);
        now = [""];
        continue;
      }
      let parts: string[] | undefined;
      if (sign === "(") {
        at += source.startsWith("(?:", at) ? 3 : 1;
        parts = depth < 3 ? choices(depth + 1) : undefined;
        if (source[at] !== ")") return undefined;
      } else {
        if (sign === "\\") {
          at += 1;
          sign = source[at] ?? "";
          if (!/^[^\w\s]$/.test(sign)) return undefined;
        } else if (sign === "^") sign = START;
        else if (sign === "$") sign = END;
        else if (/[.*+?[\]{}]/.test(sign)) return undefined;
        parts = [sign];
      }
      if (!parts || /[*+?{]/.test(source[at + 1] ?? "")) return undefined;
      if (now.length * parts.length > 50) return undefined;
      const added = parts;
      now = now.flatMap((one) => added.map((part) => one + part));
    }
    return [...all, ...now];
  };
  const found = choices(0);
  if (found === undefined || at < source.length) return undefined;
  const same = (one: string) => (flag === "i" ? one.toLowerCase() : one);
  return found.some((one) => same(START + text + END).includes(same(one)));
}

/** A wrong token is in it somewhere: `{ headers: { authorization: token } }`, or the request. */
export const holdsNobody = (value: Val, depth = 0): boolean =>
  optionsOf(value).some((one) => {
    if (one.k === "unk" || one.k === "prim") return one.nobody === true;
    if (depth > 3) return false;
    if (one.k === "arr") return itemsOf(one).items.some((item) => holdsNobody(item, depth + 1));
    return (
      one.k === "obj" &&
      (one.notes?.nobody === true ||
        one.tag === "headers" ||
        [...one.props.values()].some((item) => holdsNobody(item, depth + 1)))
    );
  });

/** Both say the same. */
export function sameValue(a: Val, b: Val, depth = 0, deepest = false): boolean {
  if (isSame(a, b)) return true;
  if (a.k !== b.k) return false;
  if (depth > 3) return deepest;
  if (a.k === "fn" && b.k === "fn") return a.code === b.code;
  if (a.k === "nat" && b.k === "nat") return a.name === b.name;
  if (a.k === "obj" && b.k === "obj") {
    return (
      a.props.size === b.props.size &&
      a.open === b.open &&
      [...a.props].every(([name, one]) => {
        const other = b.props.get(name);
        return other !== undefined && sameValue(one, other, depth + 1, deepest);
      })
    );
  }
  if (a.k === "arr" && b.k === "arr") {
    const [x, y] = [itemsOf(a), itemsOf(b)];
    return (
      x.open === y.open &&
      x.items.length === y.items.length &&
      x.items.every((one, at) => sameValue(one, y.items[at] as Val, depth + 1, deepest))
    );
  }
  if (a.k === "unk" && b.k === "unk")
    return a.told === b.told && a.truthy === b.truthy && a.type === b.type;
  return a.k === "any" && b.k === "any" && a.options.length === b.options.length
    ? a.options.every((one, at) => sameValue(one, b.options[at] as Val, depth + 1, deepest))
    : deepest && a.k !== "prim" && a.k !== "any";
}
