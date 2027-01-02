import { type Code, F, K } from "./code.js";
import type { Spot } from "./facts.js";
import {
  type Any,
  type Arr,
  type Cls,
  type Control,
  type Elem,
  type Fn,
  type Lib,
  type Nat,
  type Notes,
  type Obj,
  type Prom,
  type Proof,
  type Scope,
  type Site,
  type StepNode,
  type Store,
  type Thrown,
  type Val,
  type Where,
  FALSE,
  HOLE,
  NULL,
  Names,
  TRUE,
  UNDEF,
  arr,
  changed,
  NOTHING,
  asText,
  asksWhoItIs,
  flipped,
  provenBy,
  bool,
  cut,
  fitsPattern,
  holdsNobody,
  isCallable,
  isCredential,
  isKeyed,
  isNobody,
  isNullish,
  isNum,
  isStr,
  isSure,
  itemsOf,
  join,
  lib,
  narrow,
  nat,
  mapped,
  noteOf,
  obj,
  optionsOf,
  partOfNothing,
  prim,
  prom,
  snapshot,
  stepsOf,
  textOf,
  tidy,
  truth,
  unk,
  type Unk,
  type Piece,
  pieceOf,
  glue,
  distinct,
  textFrom,
  LAST_SLASH,
} from "./values.js";

/**
 * Follows code without running it. A condition that is unknown is followed both
 * ways: changes of each way are undone and then joined. Everything is bounded:
 * the steps of one start, the depth of calls, and the time of the whole trace.
 */

/** This way through the code ends here. */
class Stop {}
const STOP = new Stop();
/** The work of one start, or the time, is over. */
export class Exhausted extends Error {}

const MAX_CALLS = 60;
/** How deep the objects inside of a changed object are looked at. */
const MAX_INSIDE = 4;
const MAX_SAME_CALL = 2;
const MAX_TURNS = 40;
const MAX_THROWN = 24;
const MAX_CALLEES = 6;

type Writes = Map<Store, Map<string, Val | undefined>>;
interface Exit {
  /** What decided that it ends here. */
  control: readonly Control[];
  value: Val;
  writes: Writes;
  length: number;
}
/** What a place holds on one of the ways through a function, and after all of them. */
interface Told {
  store: Store;
  name: string;
  merged: Val;
  value: Val;
}
interface Around {
  isLoop: boolean;
  mark: number;
  breaks: Writes[];
  goesOn: Writes[];
}
export interface Frame {
  fn: Fn | null;
  node: StepNode | null;
  site: Site | null;
  self: Val | undefined;
  home: Cls | undefined;
  mark: number;
  returns: Exit[];
  around: Around[];
  control: Control[];
  /** An earlier way out was a success: the rest only runs sometimes. */
  maybe: boolean;
  /** One of them was not a `return`, so nobody can say what decided it. */
  isUntold?: boolean | undefined;
  /** One of them was about a login. */
  asked?: boolean | undefined;
  /** Where the code is now. */
  place: Spot;
  /** It was given a function. */
  wraps: boolean;
  /** What packages call once these statements are through. */
  callbacks?: (() => void)[] | undefined;
  /** It waits for another request: what comes now is not a result of the first one. */
  late?: boolean;
}
interface Catcher {
  mark: number;
  thrown: (Thrown & { writes: Writes })[];
}

interface Module {
  scope: Scope;
  /** Exported name to a name of the module, or to one of another module. */
  exports: Map<string, { local: string } | { from: string; name: string }>;
  stars: string[];
  cjs: Obj;
  isDone: boolean;
}

export type Resolved = { path: string } | { pkg: string } | null;

/** What packages and the platform mean. The models of the server and the browser fill it in. */
export interface Host {
  get(value: Lib | Obj, name: string, machine: Machine): Val | undefined;
  set(value: Lib | Obj, name: string, to: Val, site: Site, machine: Machine): boolean;
  call(value: Lib, args: Val[], site: Site, machine: Machine): Val | undefined;
  make(value: Lib | Obj, args: Val[], site: Site, machine: Machine): Val | undefined;
  /** Something was waited for that no model knows: a step, or nothing. */
  settle(value: Lib, machine: Machine): Val;
  jsx(elem: Elem, machine: Machine): Val;
  /** In a browser: runs something that began after the request, but is no result of it. */
  onItsOwn?(run: () => Val): Val;
  /** In a browser: what happens now is the result of something else. */
  readonly isAway?: boolean;
  /** On a server: the status that the answer has now. */
  status?(): Val | undefined;
  /** In a browser: something is read from what the browser may not have kept. */
  onNothing?(name: string, place: Spot): void;
  /** In a browser: something is read from nothing. If the code comes here, it ends. */
  onEmpty?(): void;
  /** In a browser: a function of somebody else is called, or an element of the page is changed. */
  onUnknown?(name: string): void;
  /** On a server: names that are used and made nowhere. */
  isUnmade?(path: string, name: string): boolean;
}

export interface Files {
  code(path: string): readonly Code[] | null;
  resolve(from: string, module: string): Resolved;
}

export interface Seen {
  /** Every step, in order. */
  nodes: StepNode[];
  /** Ways that ended well and ways that did not: to tell what runs only sometimes. */
  good: number;
  bad: number;
}

/** `!user`, `user == null` */
function deniedIn(code: Code, isNo = false, into = new Set<string>()): ReadonlySet<string> {
  const [kind, operator] = code;
  if (kind === K.Logic) {
    deniedIn(code[2] as Code, isNo, into);
    deniedIn(code[3] as Code, isNo, into);
  } else if (kind === K.Unary && operator === "!") {
    deniedIn(code[2] as Code, !isNo, into);
  } else if (kind === K.Binary && /^[!=]==?$/.test(operator as string)) {
    const sides = [code[2] as Code, code[3] as Code];
    const isNone = (one: Code) => one[0] === K.Const || namesIn(one).has("undefined");
    if (sides.some(isNone) && (operator as string).startsWith("=") !== isNo) {
      for (const side of sides) for (const name of namesIn(side)) into.add(name);
    }
  } else if (isNo) for (const name of namesIn(code)) into.add(name);
  return into;
}

const namesCache = new WeakMap<Code, ReadonlySet<string>>();

/** The names in a condition: `!user.isAdmin` gives user and isAdmin. */
export function namesIn(code: Code): ReadonlySet<string> {
  const known = namesCache.get(code);
  if (known) return known;
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (!Array.isArray(node)) return;
    if (node[0] === K.Fn) return;
    if (node[0] === K.Id && typeof node[1] === "string") names.add(node[1]);
    if (node[0] === K.Member && typeof node[2] === "string") names.add(node[2]);
    for (const part of node) visit(part);
  };
  visit(code);
  namesCache.set(code, names);
  return names;
}

/** What is left if there is more in it than spaces. */
function filled(value: Val): Val | undefined {
  const options = optionsOf(value).flatMap((one): Val[] => {
    if (one.k === "prim") return typeof one.v === "string" && one.v.trim() !== "" ? [one] : [];
    return [one.k === "unk" ? { ...one, truthy: true, spaces: undefined } : one];
  });
  return options.length > 0 ? join(...options) : undefined;
}

/** What is left if it is not "". */
function withoutNothing(value: Val): Val {
  const options = optionsOf(value).filter((one) => !(one.k === "prim" && one.v === ""));
  return options.length === 0
    ? value
    : join(
        ...options.map((one) =>
          one.k === "unk" && one.type === "string" ? { ...one, truthy: true } : one,
        ),
      );
}

/** A variable outside of all functions. */
function isOfFile(scope: Scope, name: string): boolean {
  let at: Scope | null = scope;
  while (at && !at.vars.has(name)) at = at.parent;
  for (; at; at = at.parent) if (at.fn) return false;
  return true;
}

/** The name in `localStorage.getItem("user")`. */
function keptUnder(code: Code): string | undefined {
  const callee = code[0] === K.Call ? (code[3] as Code) : undefined;
  if (callee?.[0] !== K.Member || callee[2] !== "getItem") return undefined;
  const [key] = code[4] as Code[];
  return key?.[0] === K.Str ? (key[1] as string) : "";
}

const OWN_NAMES = new WeakMap<readonly Code[], ReadonlySet<string>>();

/** What `let` and `const` make directly in a block. */
function ownNames(block: readonly Code[]): ReadonlySet<string> {
  let names = OWN_NAMES.get(block);
  if (!names) {
    names = new Set(
      block.flatMap((one) =>
        one[0] === K.Var && one[2] === 1
          ? (one[1] as [Code][]).flatMap(([pattern]) =>
              pattern[0] === K.Id ? [pattern[1] as string] : [],
            )
          : [],
      ),
    );
    OWN_NAMES.set(block, names);
  }
  return names;
}

/**
 * The field that a value comes from: `req.user?.role.trim()` is "role". What only
 * takes part is none: `keys[user.role]` and `check(user.role)` are other values.
 */
function fieldsIn(code: Code): string[] {
  switch (code[0]) {
    case K.Id:
      return [code[1] as string];
    case K.Member:
      return [code[2] as string];
    case K.Index: {
      const name = code[2] as Code;
      return name[0] === K.Str ? [name[1] as string] : [];
    }
    case K.Call: {
      const callee = code[3] as Code;
      return callee[0] === K.Member &&
        /^(to(Lower|Upper)Case|toString|trim|valueOf)$/.test(callee[2] as string)
        ? fieldsIn(callee[1] as Code)
        : [];
    }
    case K.Logic:
      return [...fieldsIn(code[2] as Code), ...fieldsIn(code[3] as Code)];
    case K.Await:
      return fieldsIn(code[1] as Code);
    default:
      return [];
  }
}

/** `stripe.customers.create` as it is written; "" if it is something else. */
export function sourceName(code: Code): string {
  switch (code[0]) {
    case K.Id:
      return code[1] as string;
    case K.This:
      return "this";
    case K.Member: {
      const before = sourceName(code[1] as Code);
      return before === "" ? (code[2] as string) : `${before}.${code[2] as string}`;
    }
    case K.Call:
      return sourceName(code[3] as Code);
    default:
      return "";
  }
}

/** `sess:${token}` with a wrong token. */
const WRONG_TEXT: Val = unk({ type: "string", truthy: true, auth: true, nobody: true });

/** Where the parts of an object or a list are kept. */
const storesIn = (value: Val): Store[] =>
  optionsOf(value).flatMap((one) =>
    one.k === "obj" ? [one.props] : one.k === "arr" ? [one.store] : [],
  );

export class Machine {
  #journal: [Store, string, Val | undefined][] = [];
  readonly #modules = new Map<string, Module>();
  #catchers: Catcher[] = [];
  /** Errors that were thrown: they do not change any more. */
  readonly #settled = new WeakSet<Obj>();
  #left = Infinity;
  #ticks = 0;
  frames: Frame[] = [];
  seen: Seen = { nodes: [], good: 0, bad: 0 };
  /** The steps of a page are found in what it sends. All of them would fill the memory. */
  keepsSteps = true;
  /** Function calls that become steps: only while a route or a start is followed. */
  watching = false;
  /** Depth of conditions that are open. 0: what happens now always happens. */
  open = 0;
  /** While looking for one request: only the way that reaches it counts. */
  goal: { reached: boolean; base: number } | null = null;
  /** What a call to a function with a name is. */
  stepKind: StepNode["kind"] = "service";
  /** The mark of values that depend on the answer of the request that is followed. */
  toldBy: number | undefined;
  /** A function that was handed to a component is called. */
  handover: ((fn: Fn | Nat, site: Site, run: (site: Site) => Val) => Val) | null = null;
  /** Variables of modules and other state that outlives a call. */
  readonly lasting = new WeakSet<Store>();
  /** Calls and modules that could not be followed. */
  readonly untraced = new Set<string>();
  /** A function without a name that only calls the real one, such as an error wrapper. */
  adopt: ((fn: Fn, args: readonly Val[], outer: Frame) => boolean) | null = null;
  /** The component that is being rendered. */
  owner: unknown = null;
  total = 0;

  constructor(
    readonly files: Files,
    readonly host: Host,
    readonly isLate: (part?: number) => boolean,
  ) {}

  /* ------------------------------------------------------------- Bounds */

  tick(): void {
    this.#left -= 1;
    this.#ticks += 1;
    if (this.#left < 0) throw new Exhausted("steps");
    if ((this.#ticks & 1023) === 0 && this.isLate()) throw new Exhausted("time");
  }

  /** Runs one start with its own budget. Undefined if it was used up, or if every way ends. */
  attempt<T>(steps: number, run: () => T): { value: T | undefined; isOver: boolean } {
    if (this.isLate()) return { value: undefined, isOver: true };
    const before = {
      left: this.#left,
      frames: this.frames,
      catchers: this.#catchers,
      watching: this.watching,
      open: this.open,
      goal: this.goal,
      owner: this.owner,
      mark: this.#journal.length,
      steps: this.seen.nodes.length,
    };
    this.#left = Math.min(steps, before.left);
    const start = this.#left;
    this.frames = [this.#rootFrame()];
    this.#catchers = [{ mark: this.#journal.length, thrown: [] }];
    this.open = 0;

    try {
      return { value: run(), isOver: false };
    } catch (error) {
      if (error === STOP) return { value: undefined, isOver: false };
      // A very deep nesting ends in a full stack. It is a limit like the others.
      if (!(error instanceof Exhausted) && !(error instanceof RangeError)) throw error;
      this.#rollback(before.mark);
      return { value: undefined, isOver: true };
    } finally {
      // Only a route of the server is read from its steps.
      if (!this.keepsSteps) this.seen.nodes.length = before.steps;
      const used = start - Math.max(this.#left, 0);
      this.total += used;
      this.#left = before.left === Infinity ? Infinity : before.left - used;
      this.frames = before.frames;
      this.#catchers = before.catchers;
      this.watching = before.watching;
      this.open = before.open;
      this.goal = before.goal;
      this.owner = before.owner;
    }
  }

  #rootFrame(): Frame {
    return {
      fn: null,
      node: null,
      site: null,
      self: undefined,
      home: undefined,
      mark: this.#journal.length,
      returns: [],
      around: [],
      control: [],
      maybe: false,
      wraps: false,
      place: ["", 1, 1],
    };
  }

  get frame(): Frame {
    return this.frames[this.frames.length - 1] as Frame;
  }

  /* ------------------------------------------------------------ Changes */

  write(store: Store, name: string, value: Val): void {
    if (this.goal?.reached && !this.isEarly && !this.host.isAway && this.lasting.has(store)) {
      this.#note(store, name, value);
    }
    this.#put(store, name, value);
  }

  /** Changes what is known, without a change by the code. */
  #put(store: Store, name: string, value: Val): void {
    this.#journal.push([store, name, store.get(name)]);
    store.set(name, value);
    changed(store);
  }

  #rollback(mark: number): void {
    while (this.#journal.length > mark) {
      const [store, name, old] = this.#journal.pop() as [Store, string, Val | undefined];
      if (old === undefined) store.delete(name);
      else store.set(name, old);
      changed(store);
    }
  }

  #changes(mark: number): Writes {
    const writes: Writes = new Map();
    for (let at = mark; at < this.#journal.length; at += 1) {
      const [store, name] = this.#journal[at] as [Store, string, Val | undefined];
      let names = writes.get(store);
      if (!names) writes.set(store, (names = new Map()));
      if (!names.has(name)) names.set(name, store.get(name));
    }
    return writes;
  }

  #apply(writes: Writes): void {
    for (const [store, names] of writes) {
      for (const [name, value] of names) {
        if (value !== undefined && store.get(name) !== value) this.#put(store, name, value);
      }
    }
  }

  /** The state after one of several ways. */
  #merge(ways: readonly Writes[]): void {
    if (ways.length === 1) {
      this.#apply(ways[0] as Writes);
      return;
    }

    const stores = new Map<Store, Set<string>>();
    for (const writes of ways) {
      for (const [store, names] of writes) {
        const all = stores.get(store) ?? new Set();
        for (const name of names.keys()) all.add(name);
        stores.set(store, all);
      }
    }

    // `dispatch(login(user)); dispatch(ready())`: the object that a variable holds has changed
    // after it was put there. What is inside comes first, or the change would be lost.
    const open = new Set(stores.keys());
    const merge = (store: Store, depth: number): void => {
      if (!open.delete(store)) return;
      const names = [...(stores.get(store) ?? [])].map((name) => {
        const before = store.get(name);
        const values = ways.flatMap((writes) => {
          const own = writes.get(store)?.get(name) ?? before;
          // Nothing was asked on this way.
          if (!own && store === this.#checked) return unk({ field: name });
          return own ?? (store instanceof Names ? [] : UNDEF);
        });
        return { name, before, values };
      });
      if (depth < MAX_INSIDE) {
        for (const { values } of names) {
          for (const inner of values.flatMap(storesIn)) merge(inner, depth + 1);
        }
      }
      for (const { name, before, values } of names) {
        const value = join(...values);
        if (value !== before) this.#put(store, name, value);
      }
    };
    for (const store of stores.keys()) merge(store, 0);
  }

  /** Follows one way and undoes its changes. */
  #isolate(run: () => Val): { value: Val; stopped: boolean; writes: Writes } {
    const mark = this.#journal.length;
    let value: Val = UNDEF;
    let stopped = false;

    try {
      value = run();
    } catch (error) {
      if (error !== STOP) throw error;
      stopped = true;
    }

    const writes = this.#changes(mark);
    this.#rollback(mark);
    return { value, stopped, writes };
  }

  /** Runs `run` and takes back what it changed. Used to look at something that did not happen. */
  /** What was written after the answer: for sure, or only perhaps. */
  /** What the state was when the answer came. */
  before: Map<Store, Map<string, Val>> = new Map();
  #from = 0;
  readonly written = new Map<Store, Map<string, { sure: Val | undefined; perhaps: Val[] }>>();

  #note(store: Store, name: string, value: Val): void {
    const names = this.written.get(store) ?? new Map();
    const known = names.get(name) ?? { sure: undefined, perhaps: [] };
    if (this.isCertain) names.set(name, { sure: value, perhaps: [] });
    else names.set(name, { ...known, perhaps: [...known.perhaps, value] });
    this.written.set(store, names);
  }

  aside<T>(run: () => T): T | undefined {
    const mark = this.#journal.length;
    try {
      return run();
    } catch (error) {
      if (error !== STOP) throw error;
      return undefined;
    } finally {
      this.#rollback(mark);
    }
  }

  /** Both ways are possible. */
  fork(...ways: (() => Val)[]): Val {
    this.tick();
    const { goal, frame, seen } = this;
    const looking = goal !== null && !goal.reached;
    const results: ReturnType<Machine["fork"]>[] = [];
    const alive: Writes[] = [];
    const outcomes: { from: number; to: number; failed: boolean; left: boolean }[] = [];
    const before = frame.returns.length;
    let left = 0;
    this.open += 1;

    try {
      for (const way of ways) {
        const from = seen.nodes.length;
        const { good, bad } = seen;
        const result = this.#isolate(way);

        if (looking && goal.reached) {
          // The request is on this way: the other ones did not happen.
          this.#apply(result.writes);
          if (result.stopped) throw STOP;
          return result.value;
        }

        const failed = result.stopped && seen.bad > bad && seen.good === good;
        outcomes.push({ from, to: seen.nodes.length, failed, left: result.stopped });
        if (result.stopped) left += 1;
        if (!result.stopped) {
          alive.push(result.writes);
          results.push(result.value);
        }
      }
    } finally {
      this.open -= 1;
      if (goal) goal.base = Math.min(goal.base, this.open);
    }

    for (const [at, { from, to }] of outcomes.entries()) {
      if (outcomes.some((other, index) => index !== at && !other.failed)) {
        for (let id = from; id < to; id += 1) (seen.nodes[id] as StepNode).sometimes = true;
      }
    }

    if (outcomes.some(({ left, failed }) => left && !failed)) frame.maybe = true;
    if (left > frame.returns.length - before) frame.isUntold = true;
    if (alive.length === 0) throw STOP;
    this.#merge(alive);
    return join(...results);
  }

  /** The request that was looked for is sent now: what other ways did does not count. */
  reach(): void {
    if (!this.goal) return;
    this.goal.reached = true;
    this.goal.base = this.open;
    this.written.clear();
    this.before = this.#lastingSince(this.#from);
    for (const catcher of this.#catchers) catcher.thrown = [];
    for (const frame of this.frames) {
      frame.maybe = false;
      frame.returns = [];
      for (const around of frame.around) {
        around.breaks = [];
        around.goesOn = [];
      }
    }
  }

  /** What is kept about the time: it belongs to each way through the code. */
  readonly #time: Store = new Map();

  /**
   * The request was sent, but nobody has waited for its answer yet:
   * `send(); close();` closes at once, whatever the answer is.
   */
  get isEarly(): boolean {
    const early = this.#time.get("early");
    return early?.k === "prim" && early.v === true;
  }

  early(isEarly: boolean): void {
    if (this.goal?.reached && this.isEarly !== isEarly)
      this.#put(this.#time, "early", bool(isEarly));
  }

  /** After the answer, the code has waited for another one: what comes now can be because of it. */
  get isOther(): boolean {
    const other = this.#time.get("other");
    return other !== undefined && truth(other) !== false;
  }

  /** A promise that was made while nobody had waited for the answer yet, and did not either. */
  get isAside(): boolean {
    return this.goal?.reached === true && this.isEarly;
  }

  #waitFor({ isAside, isOther }: Prom): void {
    if (!isAside) this.early(false);
    if (isOther) this.#put(this.#time, "other", TRUE);
  }

  /** Runs what comes once the promise is done. */
  afterwards<T>(promise: Prom, run: () => T): T {
    const { frame } = this;
    const wasLate = frame.late;
    return this.unwaited(() => {
      this.#waitFor(promise);
      if (promise.isOther && this.goal?.reached) frame.late = true;
      try {
        return run();
      } finally {
        if (wasLate === undefined) delete frame.late;
        else frame.late = wasLate;
      }
    });
  }

  /** Runs what only happens if all went well: errors from before go back to before it. */
  onGoodWay<T>(errors: readonly Thrown[], run: () => T): { value: T; errors: Thrown[] } {
    const mark = this.#journal.length;
    const value = run();
    const undo: [Store, string, Val | undefined][] = [];
    const seen = new Map<Store, Set<string>>();
    for (const [store, name, old] of this.#journal.slice(mark)) {
      const names = seen.get(store) ?? new Set();
      if (!names.has(name)) undo.push([store, name, old]);
      seen.set(store, names.add(name));
    }
    const back = (one: Thrown) => ({ ...one, undo: [...undo, ...(one.undo ?? [])] });
    return { value, errors: undo.length === 0 ? [...errors] : errors.map(back) };
  }

  /**
   * The errors of an async function that is over. What its good way has changed since `mark` is
   * there now: whoever catches such an error gets what was there when it happened instead. An
   * answer that only the good way has sent does not keep `.catch()` from sending one.
   */
  #asTheyWere(errors: Catcher["thrown"], mark: number): readonly Thrown[] {
    const before = new Map<Store, Map<string, Val | undefined>>();
    for (const [store, name, old] of this.#journal.slice(mark)) {
      const names = before.get(store) ?? new Map<string, Val | undefined>();
      if (!names.has(name)) names.set(name, old);
      before.set(store, names);
    }
    return errors.map((thrown) => {
      const undo: [Store, string, Val | undefined][] = [];
      for (const [store, names] of thrown.writes) {
        for (const [name, value] of names) undo.push([store, name, value]);
      }
      for (const [store, names] of before) {
        for (const [name, old] of names) {
          if (!thrown.writes.get(store)?.has(name)) undo.push([store, name, old]);
        }
      }
      return { ...thrown, undo };
    });
  }

  /** Back to how it was when the error happened. */
  goBack({ undo = [] }: Thrown): void {
    for (const [store, name, old] of undo) {
      this.#journal.push([store, name, store.get(name)]);
      if (old === undefined) store.delete(name);
      else store.set(name, old);
      changed(store);
    }
  }

  /** `find((error, result) => …)`: it is called with the result, or with one of the errors. */
  tell(fn: Val, value: Val | null, errors: readonly Thrown[], site: Site): void {
    // `if (error)`: which way it goes depends on the same steps.
    const none: Val = { ...NULL, steps: errors.flatMap(({ steps }) => [...steps]) };
    const good = value ? [() => this.call(fn, [none, value], site)] : [];
    const bad = errors.slice(0, 4).map(
      (thrown) => () =>
        this.under(
          {
            steps: thrown.steps,
            cmp: undefined,
            auth: false,
            names: new Set(),
            holds: true,
            open: true,
            caught: thrown,
          },
          () => this.call(fn, [thrown.value], site),
        ),
    );
    this.#afterwards(() => this.fork(...good, ...bad));
  }

  /** A callback of a package runs once the statements around the call are through. */
  #afterwards(run: () => Val): void {
    const { frame } = this;
    if (!frame.callbacks) {
      run();
      return;
    }
    const control = [...frame.control];
    const { place, node } = frame;
    frame.callbacks.push(() => {
      this.frames.push({
        ...frame,
        place,
        node,
        control,
        returns: [],
        around: [],
        callbacks: undefined,
      });
      try {
        run();
      } catch (error) {
        if (error !== STOP) throw error;
      } finally {
        this.frames.pop();
      }
    });
  }

  /** Runs something that others do not wait for: what comes after it does not come later. */
  unwaited<T>(run: () => T): T {
    const { goal } = this;
    if (!goal) return run();
    const wasEarly = !goal.reached || this.isEarly;
    const wasOther = this.isOther;
    const value = run();
    this.early(wasEarly);
    if (!wasOther && this.isOther) this.#put(this.#time, "other", FALSE);
    return value;
  }

  /** What happens now happens every time, once the request was sent. */
  get isCertain(): boolean {
    return this.open <= (this.goal?.base ?? 0) && !this.frames.some(({ maybe }) => maybe);
  }

  /** What is not known, and has to be so that the code comes here. Null: nobody can say what it is. */
  get conditions(): Control[] | null {
    if (this.frames.some(({ isUntold }) => isUntold)) return null;
    const open = (all: readonly Control[]) => all.filter((one) => one.open);
    const around = this.frames.flatMap(({ control }) => open(control));
    // A way without a condition: a callback that may never be called, a list that may be empty.
    if (this.open > around.length) return null;
    return [
      ...around,
      // `if (!token) return;`: the code comes here if that is not so.
      ...this.frames.flatMap(({ returns }) =>
        returns.flatMap(({ control }) =>
          open(control).map((one) => ({ ...one, holds: !one.holds })),
        ),
      ),
    ];
  }

  /** Runs `run` as if only `node` had led to it. */
  apart<T>(node: StepNode | null, run: () => T): T {
    this.frames.push({ ...this.#rootFrame(), node, place: this.frame.place });
    try {
      return run();
    } finally {
      this.frames.pop();
    }
  }

  /** The changes that `run` makes to stores that last. They are undone. */
  explore(run: () => void): Map<Store, Map<string, Val>> {
    const mark = this.#journal.length;
    this.#from = mark;
    try {
      run();
    } catch (error) {
      if (error !== STOP) throw error;
    }
    const lasting = this.#lastingSince(mark);
    this.#rollback(mark);
    return lasting;
  }

  #lastingSince(mark: number): Map<Store, Map<string, Val>> {
    const lasting = new Map<Store, Map<string, Val>>();
    for (const [store, names] of this.#changes(mark)) {
      if (!this.lasting.has(store)) continue;
      const values = [...names].flatMap(([name, value]) =>
        value ? [[name, snapshot(value)] as const] : [],
      );
      lasting.set(store, new Map(values));
    }
    return lasting;
  }

  /** It may run, or not. */
  maybe(run: () => Val): Val {
    return this.fork(run, () => UNDEF);
  }

  /** Only things that happen inside of `run` know about the condition. */
  under(control: Control, run: () => Val): Val {
    const { frame } = this;
    frame.control.push(control);
    try {
      return run();
    } finally {
      frame.control.pop();
    }
  }

  /* ------------------------------------------------------------- Errors */

  where(place = this.frame.place): Where {
    return this.frames
      .map((frame, at) => ({
        node: frame.node,
        place: at === this.frames.length - 1 ? place : (this.frames[at + 1]?.site?.place ?? place),
        control: [...frame.control],
        asked: frame.asked,
      }))
      .slice(1)
      .reverse();
  }

  /** An error can happen here, and the code can also go on. */
  mayFail(thrown: Thrown): void {
    const catcher = this.#catchers.at(-1) as Catcher;
    if (catcher.thrown.length < MAX_THROWN) {
      let { value } = thrown;
      if (value.k === "obj" && !this.#settled.has(value)) {
        this.#settled.add((value = snapshot(value) as Obj));
      }
      const mark = this.#journal.length;
      this.goBack(thrown);
      const status = thrown.status ?? this.host.status?.();
      catcher.thrown.push({ ...thrown, value, status, writes: this.#changes(catcher.mark) });
      this.#rollback(mark);
    }
  }

  fail(thrown: Thrown): never {
    this.seen.bad += 1;
    this.mayFail(thrown);
    throw STOP;
  }

  stop(): never {
    throw STOP;
  }

  /** Runs `run` and gives its errors to the caller. `value` is null if it never gets to its end. */
  guard(run: () => Val): { value: Val | null; errors: readonly Thrown[] } {
    const catcher: Catcher = { mark: this.#journal.length, thrown: [] };
    this.#catchers.push(catcher);
    let value: Val | null = null;

    try {
      value = run();
    } catch (error) {
      if (error !== STOP) throw error;
    } finally {
      this.#catchers.pop();
    }

    return { value, errors: catcher.thrown };
  }

  /**
   * Runs one of several functions in a row. The next one starts with what was
   * true when `pass` was called. False: it was never called.
   */
  stage(run: (pass: () => void) => void): boolean {
    const mark = this.#journal.length;
    const ways: Writes[] = [];

    try {
      run(() => ways.push(this.#changes(mark)));
    } catch (error) {
      if (error !== STOP) throw error;
    }

    this.#rollback(mark);
    if (ways.length === 0) return false;
    this.#merge(ways);
    return true;
  }

  /** What `await` gives. */
  settle(value: Val): Val {
    if (value.k === "any") {
      return value.options.some(({ k }) => k === "prom" || k === "lib")
        ? this.fork(...value.options.map((one) => () => this.settle(one)))
        : value;
    }

    if (value.k === "lib" && value.pending) return this.settle(this.host.settle(value, this));
    if (value.k !== "prom") return value;
    this.#waitFor(value);
    // What is done with the answer of another request is told where that one is shown.
    if (value.isOther && this.goal?.reached) this.frame.late = true;
    for (const error of value.errors) this.mayFail(error);
    if (value.proofs) this.learn(value.proofs);

    if (value.value === null) {
      this.seen.bad += 1;
      throw STOP;
    }

    return value.value;
  }

  /* ------------------------------------------------------------- Modules */

  #module(path: string): Module | null {
    const known = this.#modules.get(path);
    if (known) return known;
    const code = this.files.code(path);
    if (code === null) return null;
    const cjs = obj({ exports: obj({}, { site: "exports" }) });
    const scope: Scope = { vars: new Names(), parent: null, links: new Map(), path };
    const module: Module = { scope, exports: new Map(), stars: [], cjs, isDone: false };
    this.#modules.set(path, module);
    this.lasting.add(scope.vars);
    scope.vars.set("module", cjs);
    scope.vars.set("exports", cjs.props.get("exports") as Val);
    scope.vars.set(
      "require",
      nat("require", ([name], site) => this.#require(path, name, site)),
    );

    for (const node of code) {
      if (node[0] === K.ImportFrom) {
        for (const [name, local] of node[2] as [string, string][]) {
          scope.links?.set(local, { from: node[1] as string, name });
        }
      } else if (node[0] === K.ExportNames) {
        const from = node[2] as string | 0;
        for (const [name, exported] of node[1] as [string, string][]) {
          module.exports.set(exported, from === 0 ? { local: name } : { from, name });
        }
      } else if (node[0] === K.ExportAll) {
        if (node[2] === 0) module.stars.push(node[1] as string);
        else module.exports.set(node[2] as string, { from: node[1] as string, name: "*" });
      } else if (node[0] === K.ExportDefault) {
        module.exports.set("default", { local: "*default*" });
      }
    }

    // A module runs once, outside of whatever asked for it: what it does stays,
    // even if the way that asked for it is undone.
    const before = {
      journal: this.#journal,
      frames: this.frames,
      catchers: this.#catchers,
      watching: this.watching,
      open: this.open,
      goal: this.goal,
    };
    this.#journal = [];
    const frame = this.#rootFrame();
    frame.place = [path, 1, 1];
    this.frames = [...before.frames, frame];
    this.#catchers = [{ mark: this.#journal.length, thrown: [] }];
    this.watching = false;
    this.open = 0;
    this.goal = null;

    try {
      // Modules that are only imported for what they do.
      for (const node of code) {
        if (node[0] === K.ImportFrom && (node[2] as unknown[]).length === 0) {
          const target = this.files.resolve(path, node[1] as string);
          if (target !== null && "path" in target) this.#module(target.path);
        }
      }
      this.#run(code, scope);
    } catch (error) {
      if (error !== STOP) throw error;
    } finally {
      this.#journal = before.journal;
      this.frames = before.frames;
      this.#catchers = before.catchers;
      this.watching = before.watching;
      this.open = before.open;
      this.goal = before.goal;
      module.isDone = true;
    }

    return module;
  }

  load(path: string): boolean {
    return this.#module(path) !== null;
  }

  #require(from: string, name: Val | undefined, site: Site): Val {
    if (name === undefined || !isStr(name) || name.v.includes(HOLE)) {
      this.untraced.add(site.place.join(":"));
      return unk();
    }

    const target = this.files.resolve(from, name.v);
    if (target === null) return unk();
    if ("pkg" in target) return lib(target.pkg);
    const module = this.#module(target.path);
    if (!module) return unk();
    return module.exports.size + module.stars.length > 0
      ? this.exported(target.path, "*")
      : (module.cjs.props.get("exports") as Val);
  }

  /** What `import { name } from path` gives. */
  exported(path: string, name: string, depth = 0): Val {
    const module = depth > 20 ? null : this.#module(path);
    if (!module) return unk();
    const own = module.exports.get(name);

    if (own) {
      if ("local" in own) return this.#lookup(module.scope, own.local) ?? unk();
      return this.imported(path, own.from, own.name, depth + 1);
    }

    const isModule = module.exports.size + module.stars.length > 0;

    if (name === "*") {
      if (!isModule) return module.cjs.props.get("exports") as Val;
      const props: Store = new Map();
      for (const from of module.stars) {
        const all = this.imported(path, from, "*", depth + 1);
        if (all.k === "obj") for (const [key, value] of all.props) props.set(key, value);
      }
      for (const key of module.exports.keys()) props.set(key, this.exported(path, key, depth + 1));
      return { k: "obj", props, open: false, site: path };
    }

    for (const from of module.stars) {
      const target = this.files.resolve(path, from);
      if (target !== null && "path" in target) {
        const value = this.exported(target.path, name, depth + 1);
        if (!(value.k === "unk" || isNullish(value))) return value;
      }
    }

    if (isModule) return module.isDone ? UNDEF : unk();
    const all = module.cjs.props.get("exports") as Val;
    return name === "default" ? all : this.get(all, name);
  }

  imported(from: string, module: string, name: string, depth = 0): Val {
    const target = this.files.resolve(from, module);
    if (target === null) return unk({ truthy: true });
    if ("path" in target) return this.exported(target.path, name, depth);
    return name === "*" || name === "default" ? lib(target.pkg) : this.get(lib(target.pkg), name);
  }

  /* ------------------------------------------------------------- Names */

  /** `date.now()` without a `date` anywhere is an error, each time. */
  #unmade(scope: Scope, name: string): Val {
    let isHidden = false;
    for (let one: Scope | null = scope; one && !isHidden; one = one.parent) {
      isHidden = one.hidden?.has(name) === true;
    }
    let at: Scope | null = scope;
    while (at && at.path === undefined) at = at.parent;
    const isUnmade = at?.path !== undefined && this.host.isUnmade?.(at.path, name) === true;
    if (this.watching && (isHidden || isUnmade)) {
      this.fail({ value: this.error("ReferenceError"), where: this.where(), steps: [] });
    }
    return this.global(name);
  }

  #lookup(scope: Scope, name: string): Val | undefined {
    for (let at: Scope | null = scope; at !== null; at = at.parent) {
      const value = at.vars.get(name);
      if (value !== undefined) return value;
      const link = at.links?.get(name);
      if (link) return this.imported(at.path as string, link.from, link.name);
    }

    return undefined;
  }

  #storeOf(scope: Scope, name: string): Store | undefined {
    for (let at: Scope | null = scope; at !== null; at = at.parent) {
      if (at.vars.has(name)) return at.vars;
      if (at.links?.has(name)) return undefined;
    }

    return undefined;
  }

  /** Gives the parts of a value to the names of a pattern. */
  bind(pattern: Code, value: Val, scope: Scope, declares = true): void {
    switch (pattern[0]) {
      case K.Id: {
        const name = pattern[1] as string;
        const store = declares ? scope.vars : this.#storeOf(scope, name);
        if (store) this.write(store, name, value);
        return;
      }
      case K.Default: {
        const given =
          value.k === "prim" && value.v === undefined
            ? this.evaluate(pattern[2] as Code, scope)
            : value.k === "any" &&
                value.options.some((one) => one.k === "prim" && one.v === undefined)
              ? join(
                  ...value.options.filter((one) => !(one.k === "prim" && one.v === undefined)),
                  this.evaluate(pattern[2] as Code, scope),
                )
              : value;
        this.bind(pattern[1] as Code, given, scope, declares);
        return;
      }
      case K.Rest:
        this.bind(pattern[1] as Code, value, scope, declares);
        return;
      case K.ObjPattern: {
        const taken = new Set<string>();
        for (const [key, inner] of pattern[1] as [string | Code, Code][]) {
          const name = typeof key === "string" ? key : textOf(this.evaluate(key, scope));
          taken.add(name);
          this.bind(inner, name.includes(HOLE) ? unk() : this.get(value, name), scope, declares);
        }

        if (pattern[2] !== 0) {
          this.bind(pattern[2] as Code, this.#without(value, taken), scope, declares);
        }
        return;
      }
      case K.ArrPattern: {
        for (const [at, inner] of (pattern[1] as (Code | 0)[]).entries()) {
          if (inner !== 0) this.bind(inner, this.index(value, prim(at)), scope, declares);
        }

        if (pattern[2] !== 0) {
          const from = (pattern[1] as unknown[]).length;
          const rest =
            value.k === "arr"
              ? arr(itemsOf(value).items.slice(from), itemsOf(value).open)
              : arr([], true);
          this.bind(pattern[2] as Code, rest, scope, declares);
        }
        return;
      }
      default:
        this.#assign(pattern, value, scope);
    }
  }

  #without(value: Val, taken: ReadonlySet<string>): Val {
    if (value.k === "any") return join(...value.options.map((one) => this.#without(one, taken)));
    if (value.k !== "obj") return value.k === "unk" ? { ...value, truthy: true } : value;
    const props: Store = new Map([...value.props].filter(([name]) => !taken.has(name)));
    return { k: "obj", props, open: value.open, site: value.site, notes: value.notes };
  }

  #assign(target: Code, value: Val, scope: Scope): void {
    switch (target[0]) {
      case K.Id: {
        const name = target[1] as string;
        const store = this.#storeOf(scope, name);
        if (store) this.write(store, name, value);
        // `memoryState = …` of a whole file: whoever reads it may show it.
        if (value.k === "obj" && isOfFile(scope, name)) this.host.onUnknown?.(name);
        return;
      }
      case K.Member:
        this.set(this.evaluate(target[1] as Code, scope), target[2] as string, value);
        return;
      case K.Index: {
        const holder = this.evaluate(target[1] as Code, scope);
        this.setAt(holder, this.evaluate(target[2] as Code, scope), value);
        return;
      }
      case K.ObjPattern:
      case K.ArrPattern:
      case K.Default:
        this.bind(target, value, scope, false);
        return;
      default:
    }
  }

  /* -------------------------------------------------------- Properties */

  get(value: Val, name: string, isOptional = false): Val {
    switch (value.k) {
      case "any": {
        const real = value.options.filter((one) => !isNullish(one));
        const found = real.map((one) => this.get(one, name));
        const missing = value.options.find(isNullish);
        if (!isOptional && missing) this.host.onEmpty?.();
        if (!isOptional && missing?.stored !== undefined && this.open === 0) {
          this.host.onNothing?.(missing.stored, this.frame.place);
        }
        return isOptional && missing
          ? join(...found, missing.told === undefined ? UNDEF : { ...UNDEF, told: missing.told })
          : found.length === 0
            ? UNDEF
            : join(...found);
      }
      case "obj": {
        const own = value.props.get(name);
        if (value.notes?.part) this.#read(value, name);

        if (own !== undefined) {
          return own.k === "fn" && ((own.code[6] as number) & F.Getter) !== 0
            ? this.call(own, [], this.site(name), value)
            : own;
        }

        const inherited = this.#method(value.cls, name, value);
        if (inherited) return inherited;
        const known = this.host.get(value, name, this);
        if (known) return known;
        const some = value.props.get(HOLE);
        if (some && !value.open) return this.builtin(value, name) ?? join(some, UNDEF);
        if (!value.open) {
          const told = value.notes?.told;
          return this.builtin(value, name) ?? (told === undefined ? UNDEF : { ...UNDEF, told });
        }
        return this.builtin(value, name) ?? unk(this.#partOf(value.notes, name));
      }
      case "fn":
        return value.props.get(name) ?? this.builtin(value, name) ?? UNDEF;
      case "cls": {
        for (let at: Val | undefined = value; at?.k === "cls"; at = at.parent) {
          const own: Val | undefined = at.props.get(name);
          if (own) return own;
        }
        return name === "name" ? prim(value.name) : UNDEF;
      }
      case "nat":
        return value.props?.get(name) ?? this.builtin(value, name) ?? UNDEF;
      case "lib":
        return (
          this.host.get(value, name, this) ??
          this.builtin(value, name) ??
          lib(value.pkg, [...value.chain, name], { data: value.data })
        );
      case "unk":
        this.#read(value, name);
        if (value.outcome) {
          const known = this.#ofOutcome(value.outcome, name);
          if (known) return known;
        }
        if (this.isVisitor) {
          const known = this.#partForVisitor(value, name);
          if (known) return known;
        }
        return (
          this.builtin(value, name) ??
          // `answer.message`, when the answer is a page and not JSON.
          (value.type === "string" && value.told !== undefined && !isTextMember(name)
            ? { ...UNDEF, told: value.told }
            : unk(this.#partOf(value, name)))
        );
      case "elem":
        return name === "props" ? value.props : unk();
      case "prim":
        if (isNullish(value)) {
          if (!isOptional) this.host.onEmpty?.();
          // The page read a part of an answer that never came.
          if ((value.told || value.isMissing) && !isOptional) {
            this.fail({ value: this.error("TypeError"), where: this.where(), steps: [] });
          }
          return value.told === undefined ? UNDEF : { ...UNDEF, told: value.told };
        }
        return this.builtin(value, name) ?? UNDEF;
      default:
        return this.builtin(value, name) ?? UNDEF;
    }
  }

  /** Set by builtins.ts: methods of texts, arrays, promises and objects. */
  builtin: (value: Val, name: string) => Val | undefined = () => undefined;
  /** Set by builtins.ts: `Object`, `JSON`, `Promise`… */
  global: (name: string) => Val = (name) => lib("", [name]);

  /** The request that is followed comes from somebody who is not logged in. */
  isVisitor = false;

  #partOf(notes: Notes | undefined, name: string): Notes {
    const isSent =
      notes?.about === "" ||
      notes?.part === "body" ||
      notes?.part === "query" ||
      notes?.part === "params";
    const isLogin =
      /^(authorization|token|x-auth-token|accessToken|access_token|jwt|userId)$/i.test(name);
    // Who an entry belongs to is no secret, and a role in a cookie can be made up.
    const isSecret =
      (isLogin && name !== "userId") || /^(x-)?(api[-_]?key|secret|access[-_]?key)$/i.test(name);
    // What the work itself is sent can be another token: of a captcha, or of a shared link.
    const isForWork = notes?.part !== undefined && this.frame.node?.kind === "controller";
    const isMadeUp = notes?.about === "" && /^(role|is_?admin|admin)$/i.test(name);
    return {
      steps: notes?.steps,
      // Nothing is in nothing.
      truthy:
        this.isVisitor && notes?.truthy === false
          ? false
          : !this.isVisitor && notes?.claims?.includes(name)
            ? true
            : undefined,
      auth: notes?.auth || isLogin || undefined,
      nobody:
        (this.isVisitor &&
          ((notes?.nobody && !isMadeUp) ||
            (isSent && !isForWork && (isSecret || (notes?.auth && isCredential(name)))))) ||
        undefined,
      keyed: notes?.keyed,
      part: notes?.part === "event" || notes?.part === "answer" ? notes.part : undefined,
      told: notes?.told,
      // What somebody sends says nothing about who they are: `req.body.type !== "invoice"`.
      about: isSent ? "" : name || undefined,
      setting: notes?.part === "env" ? name : undefined,
      field: notes?.field !== undefined && name !== "" ? `${notes.field}.${name}` : undefined,
    };
  }

  /** `validationResult(req)`: if nothing was wrong, all that was asked is so. */
  #ofOutcome(outcome: readonly Proof[], name: string): Val | undefined {
    const proves = { yes: outcome, no: [] };
    switch (name) {
      case "isEmpty":
        return nat(name, () => unk({ type: "boolean", proves }));
      case "array":
      case "mapped":
      case "formatWith":
        // A list of objects, or an object. It is no text that a page could show.
        return nat(name, () => unk({ truthy: true, type: "object", outcome }));
      case "errors":
        return unk({ truthy: true, type: "object", outcome });
      case "length":
        return unk({ type: "number", proves: { yes: [], no: outcome } });
      case "throw":
        return nat(name, () => {
          this.mayFail({
            value: this.error("ValidationError", { errors: unk({ truthy: true }) }),
            where: this.where(),
            steps: [],
          });
          this.learn(outcome);
          return UNDEF;
        });
      default:
        return undefined;
    }
  }

  /** What is known about such a part only because nobody is logged in. */
  #partForVisitor(value: Unk, name: string): Val | undefined {
    if (value.nobody && value.truthy === false) return partOfNothing(name);
    const { pattern } = value;
    if (pattern !== undefined && name === "test") {
      return nat(name, ([text]) => this.#fits(pattern, text));
    }
    // `KEYS.includes(key)`
    return !value.nobody && ["includes", "has", "get"].includes(name) && value.part === undefined
      ? nat(name, (args, site) => {
          const [key] = args;
          if (key && isNobody(key)) return name === "get" ? UNDEF : bool(false);
          const method = this.builtin(value, name);
          return method
            ? this.call(method, args, site, value)
            : this.unknownCall(args, value, site);
        })
      : undefined;
  }

  #fits(pattern: string, text: Val | undefined): Val {
    const known =
      text && isStr(text) && !text.v.includes(HOLE) ? fitsPattern(pattern, text.v) : undefined;
    return known === undefined ? unk({ type: "boolean" }) : bool(known);
  }

  /** The controller read a field of the request. */
  #read(value: Val, name: string): void {
    const part = noteOf(value, "part");
    if (part !== "body" && part !== "params" && part !== "query") return;
    const { node } = this.frame;
    if (node?.kind === "controller" && /^[\w$-]{1,100}$/.test(name)) node.fields.add(name);
  }

  readField(name: string): void {
    this.#read(unk({ part: "params" }), name);
  }

  #method(cls: Cls | undefined, name: string, self: Val): Val | undefined {
    for (let at: Val | undefined = cls; at?.k === "cls"; at = at.parent) {
      for (const [key, code, isStatic] of at.code[5] as [string | Code, Code | 0, number][]) {
        if (
          key === name &&
          isStatic === 0 &&
          code !== 0 &&
          code[0] === K.Fn &&
          name !== "constructor"
        ) {
          const fn: Fn = this.#fn(code, at.path, at.scope, self, at);
          return ((code[6] as number) & F.Getter) !== 0
            ? this.call(fn, [], this.site(name), self)
            : fn;
        }
      }
    }

    return undefined;
  }

  index(value: Val, key: Val, isOptional = false): Val {
    // `sessions[token]`
    if (this.isVisitor && isNobody(key) && !isNobody(value)) return UNDEF;

    if (value.k === "any") {
      const real = value.options.filter((one) => !isNullish(one));
      const found = real.map((one) => this.index(one, key));
      const missing = isOptional ? value.options.find(isNullish) : undefined;
      if (missing) found.push({ ...UNDEF, told: missing.told });
      return found.length === 0 ? UNDEF : join(...found);
    }

    if (key.k === "any") return join(...key.options.map((one) => this.index(value, one)));

    if (value.k === "arr") {
      const { items, open } = itemsOf(value);
      if (isNum(key) && !value.data?.isLoose) {
        return items[key.v] ?? (open ? join(...items, unk()) : UNDEF);
      }
      if (isStr(key) && !key.v.includes(HOLE)) {
        return /^\d+$/.test(key.v) ? (items[Number(key.v)] ?? UNDEF) : this.get(value, key.v);
      }
      return items.length === 0 ? unk() : open ? join(...items, unk()) : join(...items);
    }

    if (key.k === "prim" && !(typeof key.v === "string" && key.v.includes(HOLE))) {
      return this.get(value, String(key.v));
    }

    if (value.k === "obj") {
      const values = [...value.props.values()];
      return values.length === 0 || value.open
        ? unk({ steps: value.notes?.steps })
        : join(...values, UNDEF);
    }

    return value.k === "unk" ? unk(this.#partOf(value, "")) : unk();
  }

  set(holder: Val, name: string, value: Val): void {
    const site = this.site(name);

    for (const one of optionsOf(holder)) {
      if ((one.k === "obj" || one.k === "lib") && this.host.set(one, name, value, site, this)) {
        continue;
      }

      if (one.k === "obj" || one.k === "cls" || one.k === "fn") {
        const before = one.props.get(name);
        // With several holders only one of them changes.
        this.write(one.props, name, holder.k === "any" && before ? join(before, value) : value);
      } else if (one.k === "unk" && one.field !== undefined) {
        // It is another value now: what was asked before says nothing about it.
        const field = `${one.field}.${name}`;
        this.#put(this.#checked, field, unk({ field }));
      } else if (one.k === "unk") {
        this.host.onUnknown?.(name);
      } else if (one.k === "arr" && name === "length") {
        this.write(one.store, "items", { k: "list", items: [], open: false });
      }
    }
  }

  setAt(holder: Val, key: Val, value: Val): void {
    if (key.k === "prim" && !(typeof key.v === "string" && key.v.includes(HOLE))) {
      if (holder.k === "arr" && typeof key.v === "number") {
        const { items, open } = itemsOf(holder);
        const next = [...items];
        if (key.v <= items.length) next[key.v] = value;
        this.write(holder.store, "items", { k: "list", items: next, open });
      } else {
        this.set(holder, String(key.v), value);
      }
      return;
    }

    for (const one of optionsOf(holder)) {
      if (one.k === "arr") {
        const { items } = itemsOf(one);
        this.write(one.store, "items", { k: "list", items: [...items, value], open: true });
      } else if (one.k === "obj") {
        // `form[event.target.name] = …` writes to a field that is already there.
        for (const [name, before] of [...one.props]) {
          this.write(one.props, name, join(before, value));
        }
        const names = optionsOf(key).map((option) =>
          isStr(option) && !option.v.includes(HOLE) ? option.v : HOLE,
        );
        const isNew = one.props.size === 0;
        for (const name of new Set(names)) {
          const before = one.props.get(name);
          if (name !== HOLE || isNew || before) {
            this.write(one.props, name, before ? join(before, value) : value);
          }
        }
      }
    }
  }

  /** An error of the platform or of a package. Its other properties do not exist. */
  error(name: string, props: Record<string, Val> = {}): Obj {
    return obj(
      { name: prim(name), message: unk({ type: "string", truthy: true }), ...props },
      { tag: "error", data: { name } },
    );
  }

  /* ------------------------------------------------------------- Calls */

  site(name: string, code: Code = [K.Unknown]): Site {
    return { place: this.frame.place, name, code };
  }

  #fn(code: Code, path: string, scope: Scope, self?: Val, home?: Cls): Fn {
    return { k: "fn", code, path, scope, self, home, props: new Map(), owner: this.#writer() };
  }

  static nameOf(fn: Fn): string {
    return fn.alias?.name ?? (fn.code[3] as string);
  }

  static placeOf(fn: Fn): Spot {
    return fn.alias?.place ?? [fn.path, fn.code[1] as number, fn.code[2] as number];
  }

  call(callee: Val, args: Val[], site: Site, self: Val = UNDEF): Val {
    this.tick();
    if (this.handover && isCallable(callee) && callee.given) {
      return this.handover(callee, site, (at) => this.#callNow(callee, args, at, self));
    }
    return this.#callNow(callee, args, site, self);
  }

  #callNow(callee: Val, args: Val[], site: Site, self: Val): Val {
    switch (callee.k) {
      case "fn":
        return this.invoke(callee, args, site, callee.self ?? self);
      case "nat":
        return this.#madeFrom(callee.call(args, site, self), [self, ...args]);
      case "lib":
        return this.#madeFrom(
          this.host.call(callee, args, site, this) ?? this.unknownCall(args, callee, site),
          args,
        );
      case "any": {
        const real = callee.options.filter(
          (one) => isCallable(one) || one.k === "lib" || one.k === "unk",
        );
        if (real.length === 0) return UNDEF;
        if (real.length === 1) return this.call(real[0] as Val, args, site, self);
        return this.fork(
          ...real.slice(0, MAX_CALLEES).map((one) => () => this.call(one, args, site, self)),
        );
      }
      case "unk":
        return this.#found(this.unknownCall(args, callee, site), args, site.name);
      case "prim":
        // `orders.map(…)`, but the answer was no list: there is no such function.
        if (isNullish(callee) && callee.told !== undefined) {
          this.fail({ value: this.error("TypeError"), where: this.where(), steps: [] });
        }
        return UNDEF;
      default:
        return UNDEF;
    }
  }

  /** `header.match(/Bearer (.+)/)` of a wrong token is a wrong one, too. */
  #wrongAs(result: Val, sources: readonly Val[]): Val {
    const isText = result.k === "unk" && result.type !== "boolean" && result.type !== "number";
    return isText && sources.some(isNobody) ? { ...result, auth: true, nobody: true } : result;
  }

  /** `sessions.get(token)`: whatever it is, it finds nothing for a wrong token. */
  #found(result: Val, args: readonly Val[], name: string): Val {
    return this.isVisitor &&
      result.k === "unk" &&
      !result.nobody &&
      asksWhoItIs(name) &&
      args.some((one) => holdsNobody(one))
      ? { ...result, ...NOTHING }
      : result;
  }

  /** `decode(answer.token)` still depends on the answer. */
  #madeFrom(result: Val, sources: readonly Val[]): Val {
    if (this.isVisitor) return this.#wrongAs(result, sources);
    if (!this.goal || (result.k !== "unk" && result.k !== "any")) return result;
    const told = sources.map((one) => noteOf(one, "told")).find((one) => one !== undefined);
    if (told === undefined) return result;
    if (result.k === "unk") return { ...result, told: result.told ?? told };
    const options = result.options.map((one) => (one.k === "unk" ? { ...one, told } : one));
    return { k: "any", options };
  }

  /** Nothing is known about the function: it could call back what it was given. */
  unknownCall(args: readonly Val[], callee: Val, site: Site): Val {
    this.host.onUnknown?.(site.name);
    const inner = args.flatMap((one) =>
      one.k === "obj" ? [...one.props.values()].filter(isCallable) : isCallable(one) ? [one] : [],
    );

    for (const fn of inner.slice(0, 10)) {
      if (fn.k !== "fn") continue;
      // Nobody knows when it runs: `google.initialize({ callback })`, after a click somewhere else.
      const run = () => this.call(fn, [unk(), unk(), unk()], site);
      this.maybe(() => (this.host.onItsOwn ? this.host.onItsOwn(run) : run()));
    }

    const steps = stepsOf(callee);
    return unk({
      steps: steps.length > 0 ? steps : undefined,
      auth: noteOf(callee, "auth"),
      nobody: noteOf(callee, "nobody"),
      keyed: noteOf(callee, "keyed"),
      told: noteOf(callee, "told"),
    });
  }

  invoke(
    fn: Fn,
    args: readonly Val[],
    site: Site,
    self: Val | undefined,
    kind: StepNode["kind"] | null = null,
  ): Val {
    if (((fn.code[6] as number) & F.Async) === 0) return this.#invoke(fn, args, site, self, kind);
    const wasAside = this.isAside;
    return this.unwaited(() => {
      const value = this.#invoke(fn, args, site, self, kind);
      const isOther = this.isOther || undefined;
      // `loadOrders(); loadUsers();`: the second one waits for its own request only.
      const isAside = (wasAside && this.isAside) || undefined;
      return value.k === "prom" && (isOther || isAside) ? { ...value, isOther, isAside } : value;
    });
  }

  #invoke(
    fn: Fn,
    args: readonly Val[],
    site: Site,
    self: Val | undefined,
    kind: StepNode["kind"] | null,
  ): Val {
    this.tick();
    const { code } = fn;
    const same = this.frames.reduce((count, frame) => count + (frame.fn?.code === code ? 1 : 0), 0);
    if (this.frames.length > MAX_CALLS || same >= MAX_SAME_CALL) return unk();
    const flags = code[6] as number;
    const outer = this.frame;
    let node = outer.node;

    if (this.watching) {
      // A function made by another one is part of whoever calls it, unless it is a step itself.
      const name = kind === null && fn.alias?.isMade ? "" : Machine.nameOf(fn);
      if (kind === null && node && this.adopt?.(fn, args, outer)) {
        node.name = Machine.nameOf(fn);
        node.place = Machine.placeOf(fn);
      } else if (name !== "" || kind !== null) {
        node = this.step(kind ?? this.stepKind, name, Machine.placeOf(fn), site.place);
        if (kind === null) node.keep = false;
        if (kind === null) for (const field of parametersOf(code)) node.fields.add(field);
      }
    }

    const scope: Scope = { vars: new Names(), parent: fn.scope, path: fn.path, fn };
    const frame: Frame = {
      fn,
      node,
      site,
      self,
      home: fn.home,
      mark: this.#journal.length,
      returns: [],
      around: [],
      control: [],
      maybe: false,
      wraps: args.some(isCallable),
      place: [fn.path, code[1] as number, code[2] as number],
    };
    const isAsync = (flags & F.Async) !== 0;
    if (isAsync) this.#catchers.push({ mark: this.#journal.length, thrown: [] });
    this.frames.push(frame);
    let ended = false;

    try {
      if ((flags & F.Arrow) === 0) scope.vars.set("arguments", arr(args));

      for (const [at, parameter] of (code[4] as Code[]).entries()) {
        this.bind(
          parameter,
          parameter[0] === K.Rest ? arr(args.slice(at)) : (args[at] ?? UNDEF),
          scope,
        );
      }

      if ((flags & F.Expression) !== 0) {
        this.#waiting(() => this.#return(this.#returned(this.evaluate(code[5] as Code, scope))));
      } else {
        this.#run(code[5] as Code[], scope);
        ended = true;
      }
    } catch (error) {
      if (error !== STOP) {
        this.frames.pop();
        if (isAsync) this.#catchers.pop();
        throw error;
      }
    }

    this.frames.pop();
    const errors = isAsync ? (this.#catchers.pop() as Catcher).thrown : [];
    const value = this.#leave(
      frame,
      ended,
      errors.map(({ writes }) => writes),
    );
    if ((flags & F.Generator) !== 0) return arr([], true);
    if (isAsync) return flat(value, this.#asTheyWere(errors, frame.mark));
    if (value === null) throw STOP;
    return value;
  }

  /** Runs a component as the step `node`, which is known already. */
  component(fn: Fn, args: readonly Val[], site: Site, node: StepNode): Val {
    const { adopt } = this;
    this.adopt = (own) => own === fn;
    try {
      return this.apart(node, () => this.invoke(fn, args, site, undefined));
    } finally {
      this.adopt = adopt;
    }
  }

  #return(value: Val): never {
    const { frame } = this;
    frame.returns.push({
      control: [...frame.control],
      value,
      writes: this.#changes(frame.mark),
      length: this.#journal.length,
    });
    throw STOP;
  }

  /** `return service.call()` waits for it as well. */
  #returned(value: Val): Val {
    return value.k === "lib" && value.pending ? this.host.settle(value, this) : value;
  }

  /** The state and the value after a function; null if it never returns. */
  #leave(frame: Frame, ended: boolean, thrown: Writes[]): Val | null {
    const { returns, mark } = frame;
    const [only] = returns;

    if (!ended && returns.length === 1 && only?.length === this.#journal.length) {
      return this.#made(only.value, frame);
    }

    // Nothing came back: after the answer of a request, that is known for sure.
    if (ended && returns.length === 0) {
      return this.goal?.reached ? { ...UNDEF, told: this.toldBy } : UNDEF;
    }
    const ways = returns.map(({ writes }) => writes);
    if (ended) ways.push(this.#changes(mark));
    this.#rollback(mark);
    if (ways.length === 0) {
      if (thrown.length > 0) this.#merge(thrown);
      return null;
    }
    this.#merge(ways);
    const values = [...returns.map(({ value }) => value), ...(ended ? [UNDEF] : [])];
    const value = this.#made(join(...values), frame);
    if (value.k === "any") this.#remember(value, values, ways);
    return value;
  }

  /** Which way a function took is known again as soon as somebody asks for its result. */
  #remember(result: Val, values: readonly Val[], ways: readonly Writes[]): void {
    const answers = values.map(truth);
    if (!answers.includes(true) || !answers.includes(false)) return;
    const after = (isYes: boolean): Told[] => {
      const own = ways.filter((_, at) => answers[at] !== !isYes);
      return [...new Set(own.flatMap((writes) => [...writes.keys()]))].flatMap((store) =>
        [...new Set(own.flatMap((writes) => [...(writes.get(store)?.keys() ?? [])]))].flatMap(
          (name): Told[] => {
            const merged = store.get(name);
            const found = own.map((writes) => writes.get(store)?.get(name));
            // On one of these ways nothing was asked or written.
            if (!merged || found.some((one) => one === undefined)) return [];
            return [{ store, name, merged, value: join(...(found as Val[])) }];
          },
        ),
      );
    };
    this.#ways.set(result, { yes: after(true), no: after(false) });
  }

  /** `validate(schema)` gives a function without a name: it is known by who made it. */
  #made(value: Val, { fn, wraps }: Frame): Val {
    const isUnnamed =
      value.k === "fn"
        ? value.code[3] === "" && value.path === fn?.path
        : value.k === "nat" && value.tag === "check";
    if (fn && isUnnamed && isCallable(value) && value.alias === undefined) {
      const name = Machine.nameOf(fn);
      if (name !== "") {
        value.alias = { name, place: Machine.placeOf(fn), isMade: true, wraps };
      }
    }
    return value;
  }

  make(callee: Val, args: Val[], site: Site): Val {
    if (callee.k === "lib" || callee.k === "obj") {
      return this.host.make(callee, args, site, this) ?? unk({ truthy: true });
    }
    if (callee.k === "nat") return callee.call(args, site, UNDEF);
    if (callee.k === "fn") {
      const self = obj({}, { site: callee.code });
      const value = this.invoke(callee, args, site, self);
      return value.k === "obj" ? value : self;
    }
    if (callee.k !== "cls") return unk({ truthy: true });
    const self = obj({}, { cls: callee, site: callee.code });
    this.#construct(callee, self, args, site);
    return self;
  }

  #construct(cls: Cls, self: Obj, args: Val[], site: Site): void {
    const members = cls.code[5] as [string | Code, Code | 0, number][];
    const start = members.find(([name, , isStatic]) => name === "constructor" && isStatic === 0);

    if (!start) this.#superCall(cls, self, args, site);
    const scope: Scope = { vars: new Names(), parent: cls.scope, path: cls.path };

    this.#as(self, cls, () => {
      for (const [key, code, isStatic] of members) {
        if (isStatic === 0 && code !== 0 && key !== "constructor") {
          if (code[0] === K.Fn && ((code[6] as number) & F.Arrow) === 0) continue;
          const name = typeof key === "string" ? key : textOf(this.evaluate(key, scope));
          self.props.set(name, this.evaluate(code, scope));
          changed(self.props);
        }
      }
    });

    if (start) {
      this.invoke(this.#fn(start[1] as Code, cls.path, cls.scope, self, cls), args, site, self);
    }
  }

  #as(self: Val, home: Cls, run: () => void): void {
    const frame = this.#rootFrame();
    this.frames.push({ ...frame, self, home, node: this.frame.node, place: this.frame.place });
    try {
      run();
    } finally {
      this.frames.pop();
    }
  }

  #superCall(cls: Cls, self: Obj, args: Val[], site: Site): void {
    const { parent } = cls;
    if (parent?.k === "cls") {
      this.#construct(parent, self, args, site);
    } else if (parent?.k === "lib" && parent.pkg === "" && /Error$/.test(parent.chain[0] ?? "")) {
      this.write(self.props, "message", asText(args[0]));
      if (!self.props.has("name")) this.write(self.props, "name", prim("Error"));
      self.data = {
        name: "Error",
        hasMessage: args[0] !== undefined && !isNullish(args[0]),
      };
    } else if (parent) {
      self.open = true;
    }
  }

  isErrorClass(cls: Cls | undefined): boolean {
    for (let at: Val | undefined = cls; at; at = at.k === "cls" ? at.parent : undefined) {
      if (at.k === "lib") return at.pkg === "" && /Error$/.test(at.chain[0] ?? "");
    }
    return false;
  }

  /** Remembers a step. Its position is its number. */
  step(kind: StepNode["kind"], name: string, place: Spot, at: Spot | null): StepNode {
    const { frame, seen } = this;
    const node: StepNode = {
      id: seen.nodes.length,
      kind,
      name,
      place,
      at,
      parent: frame.node,
      fields: new Set(),
      sometimes: this.frames.some(({ maybe }) => maybe),
      keep: true,
    };
    seen.nodes.push(node);
    return node;
  }

  /* -------------------------------------------------------- Statements */

  #run(statements: readonly Code[], scope: Scope): void {
    for (const node of statements) {
      if (node[0] === K.FnDecl) {
        const code = node[1] as Code;
        this.write(scope.vars, code[3] as string, this.#fn(code, scope.path as string, scope));
      }
    }

    this.#waiting(() => {
      for (const node of statements) this.#statement(node, scope);
    });
  }

  /** Runs statements, and then the callbacks that packages got from them. */
  #waiting(run: () => void): void {
    const { frame } = this;
    if (frame.fn === null) return run();
    const { callbacks: outer, returns } = frame;
    const before = returns.length;
    const own: (() => void)[] = [];
    frame.callbacks = own;
    let isOver = false;
    try {
      run();
    } catch (error) {
      if (error !== STOP) throw error;
      isOver = true;
    } finally {
      frame.callbacks = outer;
    }
    for (const callback of own) callback();
    if (!isOver) return;
    // What they changed is part of the way that has just returned.
    const last = returns.at(-1);
    if (own.length > 0 && last && returns.length > before) {
      last.writes = this.#changes(frame.mark);
      last.length = this.#journal.length;
    }
    throw STOP;
  }

  #block(statements: readonly Code[], scope: Scope): Val {
    this.#run(statements, { vars: new Names(), parent: scope, path: scope.path as string });
    return UNDEF;
  }

  #here(line: number, end: number): Spot {
    const { frame } = this;
    return (frame.place = [frame.place[0], line, end]);
  }

  #statement(node: Code, scope: Scope): void {
    this.tick();

    switch (node[0]) {
      case K.Expr:
        this.evaluate(node[1] as Code, scope);
        return;
      case K.Var:
        for (const [pattern, start, line, end] of node[1] as [Code, Code | 0, number, number][]) {
          const value = start === 0 ? UNDEF : this.evaluate(start, scope);
          const path = scope.path as string;
          if (start !== 0 && pattern[0] === K.Id && start[0] === K.Call) {
            this.#name(value, pattern[1] as string, [path, line, end]);
          }

          if (value.k === "arr" && value.data?.cell && value.data.cell.name === "") {
            const first = pattern[0] === K.ArrPattern ? (pattern[1] as (Code | 0)[])[0] : 0;
            if (first && first[0] === K.Id) value.data.cell.name = first[1] as string;
          }

          this.bind(pattern, value, scope);
        }
        return;
      case K.Return:
        if (node[1] !== 0) {
          const value = this.#returned(this.evaluate(node[1] as Code, scope));
          this.#return(value);
        }
        this.#return(UNDEF);
        return;
      case K.Throw: {
        const place: Spot = [this.frame.place[0], node[2] as number, node[3] as number];
        const value = this.evaluate(node[1] as Code, scope);
        this.frame.place = place;
        this.throwValue(value, place);
        return;
      }
      case K.If:
        this.#if(
          node[1] as Code,
          scope,
          () => this.#block(node[2] as Code[], scope),
          () => this.#block(node[3] as Code[], scope),
        );
        return;
      case K.Block:
        this.#block(node[1] as Code[], scope);
        return;
      case K.Try:
        this.#try(node, scope);
        return;
      case K.For:
        this.#for(node, scope);
        return;
      case K.ForOf:
        this.#forOf(node, scope);
        return;
      case K.While:
        this.#loop(
          (turn) => {
            if (node[3] === 1 && turn === 0) return true;
            return truth(this.evaluate(node[1] as Code, scope));
          },
          () => this.#block(node[2] as Code[], scope),
        );
        return;
      case K.Switch:
        this.#switch(node, scope);
        return;
      case K.Break:
      case K.Continue: {
        const { around } = this.frame;
        const at = around.findLast((one) => node[0] === K.Break || one.isLoop);
        if (at) (node[0] === K.Break ? at.breaks : at.goesOn).push(this.#changes(at.mark));
        throw STOP;
      }
      case K.ClassDecl: {
        const code = node[1] as Code;
        this.write(scope.vars, code[3] as string, this.#class(code, scope));
        return;
      }
      case K.ExportDefault: {
        const value = this.evaluate(node[1] as Code, scope);
        this.write(scope.vars, "*default*", value);
        return;
      }
      default:
    }
  }

  /** A caught error that is thrown again stays the same error. */
  throwValue(value: Val, place: Spot): never {
    const again = this.frames
      .flatMap(({ control }) => control)
      .findLast(({ caught }) => caught !== null && caught.value === value);
    if (again?.caught) this.fail({ ...again.caught, status: undefined });
    if (this.frame.node) this.frame.node.keep = true;
    this.fail({ value, where: this.where(place), steps: [] });
  }

  #name(value: Val, name: string, place: Spot): void {
    if (!isCallable(value) || name === "") return;
    // A function that already has a name keeps it: `const save = handlers.save`.
    if (value.k === "fn" && value.code[3] !== "") return;
    // `const admin = requireRole("admin")` is still known as requireRole.
    if (value.alias === undefined || (value.alias.isMade && value.alias.wraps)) {
      value.alias = { name, place };
    }
  }

  #control(test: Code, value: Val, holds: boolean, open: boolean): Control {
    return {
      steps: stepsOf(value),
      cmp: noteOf(value, "cmp"),
      cmpOf: noteOf(value, "cmpOf"),
      isNot: noteOf(value, "isNot"),
      isMatch: noteOf(value, "isMatch"),
      about: noteOf(value, "about"),
      denied: deniedIn(test),
      auth: noteOf(value, "auth") === true,
      told: noteOf(value, "told") !== undefined,
      names: namesIn(test),
      holds,
      open,
      caught: null,
    };
  }

  #if(test: Code, scope: Scope, yes: () => Val, no: () => Val): Val {
    const value = this.evaluate(test, scope);
    const known = truth(value);

    if (known !== undefined) {
      return this.under(this.#control(test, value, known, false), known ? yes : no);
    }

    const { frame } = this;
    const before = frame.asked;
    let ends = 0;
    /** What one way was asked says nothing about the other one. */
    const way = (holds: boolean, run: () => Val) => () => {
      frame.asked = before;
      const result = this.under(this.#control(test, value, holds, true), () => {
        this.#assume(test, holds, scope);
        return run();
      });
      ends += 1;
      return result;
    };
    const result = this.fork(way(true, yes), way(false, no));
    if (ends === 1 && noteOf(value, "auth")) frame.asked = true;
    return result;
  }

  /** What is known about the fields of the request so far. */
  readonly #checked: Store = new Map();
  /** What the parts of a condition were, when they were asked last. */
  readonly #asked = new WeakMap<Code, Unk>();
  /** `if (!email) return false; return true;`: what is so if the function has said yes, and no. */
  readonly #ways = new WeakMap<Val, { yes: Told[]; no: Told[] }>();
  /** The result of such a function, where it was asked for last. */
  readonly #waysOf = new WeakMap<Code, Val>();

  /** A value of the request, with all that was asked about it since it was read. */
  #now(value: Val): Val {
    if (value.k !== "unk" || value.field === undefined) return value;
    const known = this.#checked.get(value.field);
    if (known?.k !== "unk") return value;
    const { truthy, size, range, oneOf, passed, spaces } = known;
    return {
      ...value,
      truthy: truthy ?? value.truthy,
      size: size ?? value.size,
      range: range ?? value.range,
      oneOf: oneOf ?? value.oneOf,
      passed: passed ?? value.passed,
      spaces: spaces ?? value.spaces,
    };
  }

  /** Who was refused for a reason does not get to the same question again. */
  learn(proofs: readonly Proof[]): void {
    for (const { field, known } of proofs) {
      const before = this.#checked.get(field);
      const old = before?.k === "unk" ? before : unk();
      const both = (a: Unk["size"], b: Unk["size"]): Unk["size"] =>
        a && b ? [Math.max(a[0], b[0]), Math.min(a[1], b[1])] : (a ?? b);
      this.#put(
        this.#checked,
        field,
        unk({
          field,
          truthy: known.truthy ?? old.truthy,
          size: both(old.size, known.size),
          range: both(old.range, known.range),
          oneOf: known.oneOf ?? old.oneOf,
          passed: [...new Set([...(old.passed ?? []), ...(known.passed ?? [])])],
          spaces: known.spaces ?? old.spaces,
        }),
      );
    }
  }

  /** What a condition says about the values in it. */
  #assume(test: Code, holds: boolean, scope: Scope): void {
    const asked = this.#asked.get(test);
    const proves = asked && provenBy(asked);
    if (proves) this.learn(holds ? proves.yes : proves.no);
    this.#assumeWay(this.#waysOf.get(test), holds);
    switch (test[0]) {
      case K.Id: {
        const name = test[1] as string;
        const store = this.#storeOf(scope, name);
        const value = store?.get(name);
        const next = value && narrow(value, holds);
        if (store && next && next !== value) this.#put(store, name, next);
        return;
      }
      case K.Member: {
        this.#assumeMember(test, scope, (value) => narrow(value, holds));
        return;
      }
      case K.Unary:
        if (test[1] === "!") this.#assume(test[2] as Code, !holds, scope);
        return;
      case K.Logic:
        if (test[1] === "&&" ? holds : test[1] === "||" && !holds) {
          this.#assume(test[2] as Code, holds, scope);
          this.#assume(test[3] as Code, holds, scope);
        }
        return;
      case K.Assign:
        this.#assume(test[2] as Code, holds, scope);
        return;
      case K.Call: {
        const args = test[4] as Code[];
        const callee = test[3] as Code;
        if (sourceName(callee) === "Boolean" && args[0]) {
          this.#assume(args[0], holds, scope);
        }
        // `if (email.trim())`: nothing comes out of nothing.
        if (holds && callee[0] === K.Member && callee[2] === "trim") {
          this.#change(callee[1] as Code, scope, filled);
        }
        return;
      }
      case K.Binary: {
        const operator = test[1] as string;
        this.#assumeLength(test, holds, scope);
        if (!["===", "==", "!==", "!="].includes(operator)) return;
        const isEqual = operator.startsWith("=") === holds;
        const [left, right] = [test[2] as Code, test[3] as Code];
        const known = this.#literal(right, scope);
        const other = known ? left : right;
        const literal = known ?? this.#literal(left, scope);
        if (!literal) return;
        // `if (validate() === true)`
        if (isEqual && typeof literal.v === "boolean") {
          this.#assumeWay(this.#waysOf.get(other), literal.v);
        }
        // `if (email === "") return;`
        if (!isEqual && literal.v === "") {
          this.#change(other, scope, withoutNothing);
          this.#assumeTrimmed(other, scope);
        }
        if (other[0] !== K.Id) return;
        const name = other[1] as string;
        const store = this.#storeOf(scope, name);
        const value = store?.get(name);
        if (!store || !value) return;
        const isLoose = operator.length === 2 && isNullish(literal);
        const matches = (one: Val) =>
          one.k === "prim" && (one.v === literal.v || (isLoose && isNullish(one)));

        if (isEqual) {
          this.#put(store, name, value.k === "unk" ? { ...literal, steps: value.steps } : literal);
        } else if (value.k === "any") {
          const options = value.options.filter((one) => !matches(one));
          if (options.length > 0) this.#put(store, name, join(...options));
        }
        return;
      }
      default:
    }
  }

  /** Nothing has changed since the function came back: then it is as it was on this way. */
  #assumeWay(result: Val | undefined, holds: boolean): void {
    const ways = result && this.#ways.get(result);
    for (const { store, name, merged, value } of ways?.[holds ? "yes" : "no"] ?? []) {
      if (store.get(name) === merged && value !== merged) this.#put(store, name, value);
    }
  }

  /** `if (!form.email) return;`: whatever `form` is, it has one from here on. */
  #assumeMember(test: Code, scope: Scope, change: (value: Val) => Val | undefined): void {
    const [, of, name] = test as [unknown, Code, string];
    const holder = this.#plain(of, scope);
    if (!holder) return;
    const all = optionsOf(holder);
    const isForm = all.length > 0 && all.every((one) => one.k === "obj" && one.cls === undefined);
    const can = all.filter((one) => {
      if (one.k !== "obj") return true;
      // What was typed is put there under a name that the code does not say.
      const typed = isForm && this.#isTyped(one) ? one.props.get(HOLE) : undefined;
      const none = isForm && this.toldBy !== undefined && !one.open && !typed ? UNDEF : undefined;
      const value = one.props.get(name) ?? (typed ? join(typed, UNDEF) : none);
      const next = value && change(value);
      if (next && next !== value) this.#put(one.props, name, next);
      return !value || next !== undefined;
    });
    if (can.length < all.length && can.length > 0 && of[0] === K.Id) {
      const store = this.#storeOf(scope, of[1] as string);
      if (store) this.#put(store, of[1] as string, join(...can));
    }
  }

  /** `setForm({ ...form, [event.target.name]: event.target.value })` */
  #isTyped(value: Obj): boolean {
    return this.toldBy !== undefined && value.tag === undefined && value.props.has(HOLE);
  }

  /** `email.trim() === ""` */
  #assumeTrimmed(test: Code, scope: Scope): void {
    const callee = test[0] === K.Call ? (test[3] as Code) : undefined;
    if (callee?.[0] !== K.Member || callee[2] !== "trim") return;
    this.#change(callee[1] as Code, scope, filled);
  }

  #change(code: Code, scope: Scope, change: (value: Val) => Val | undefined): void {
    if (code[0] === K.Member) this.#assumeMember(code, scope, change);
    if (code[0] !== K.Id) return;
    const store = this.#storeOf(scope, code[1] as string);
    const value = store?.get(code[1] as string);
    const next = value && change(value);
    if (store && next && next !== value) this.#put(store, code[1] as string, next);
  }

  /** `if (password.length < 6) return;` */
  #assumeLength(test: Code, holds: boolean, scope: Scope): void {
    const [, operator, left, right] = test as [unknown, string, Code, Code];
    const isLeft = left[0] === K.Member && left[2] === "length";
    const of = isLeft ? left : right;
    if (of[0] !== K.Member || of[2] !== "length") return;
    const by = this.#literal(isLeft ? right : left, scope)?.v;
    if (typeof by !== "number") return;
    const own = isLeft ? operator : (MIRRORED[operator] ?? operator);
    const isEmpty = /^===?$/.test(own)
      ? by === 0 && !holds
      : /^!==?$/.test(own) && by === 0 && holds;
    const least = isEmpty
      ? 1
      : holds
        ? own === ">"
          ? by + 1
          : own === ">="
            ? by
            : 0
        : own === "<"
          ? by
          : own === "<="
            ? by + 1
            : 0;
    if (least < 1) return;
    const text = of[1] as Code;
    const long = (value: Val): Val | undefined => {
      const options = optionsOf(value).flatMap((one): Val[] => {
        if (one.k === "prim")
          return typeof one.v === "string" && one.v.length >= least ? [one] : [];
        if (one.k !== "unk" || one.field !== undefined) return [one];
        return [{ ...one, truthy: true, size: [Math.max(least, one.size?.[0] ?? 0), Infinity] }];
      });
      return options.length > 0 ? join(...options) : undefined;
    };
    this.#change(text, scope, long);
  }

  #literal(code: Code, scope: Scope) {
    const value =
      code[0] === K.Str || code[0] === K.Num || code[0] === K.Const
        ? this.evaluate(code, scope)
        : code[0] === K.Id || code[0] === K.Member
          ? this.#plain(code, scope)
          : undefined;
    return value?.k === "prim" && !(typeof value.v === "string" && value.v.includes(HOLE))
      ? value
      : undefined;
  }

  /** `a.b.c`, only if looking at it changes nothing. */
  #plain(code: Code, scope: Scope): Val | undefined {
    if (code[0] === K.Id) return this.#lookup(scope, code[1] as string);
    if (code[0] === K.This) return this.#self();
    if (code[0] !== K.Member) return undefined;
    const holder = this.#plain(code[1] as Code, scope);
    return holder?.k === "obj" ? holder.props.get(code[2] as string) : undefined;
  }

  #self(): Val {
    return this.frames.findLast(({ self }) => self !== undefined)?.self ?? UNDEF;
  }

  #try(node: Code, scope: Scope): void {
    const block = node[1] as Code[];
    const parameter = node[2] as Code | 0;
    const handler = node[3] as Code[] | 0;
    const finalizer = node[4] as Code[] | 0;
    const { frame } = this;
    const firstReturn = frame.returns.length;
    const catcher: Catcher = { mark: this.#journal.length, thrown: [] };
    const from = this.seen.nodes.length;
    this.#catchers.push(catcher);
    const ways: Writes[] = [];
    // `try { let done = false; … } catch { if (done) … }`: `done` is not there any more.
    const outside: Scope = {
      vars: new Names(),
      parent: scope,
      path: scope.path as string,
      hidden: ownNames(block),
    };

    try {
      const result = this.#isolate(() => this.#block(block, scope));
      if (!result.stopped) ways.push(result.writes);
    } finally {
      this.#catchers.pop();
    }

    const wasOver = this.goal?.reached === true && ways.length > 0 && catcher.thrown.length === 0;
    const middle = this.seen.nodes.length;
    const { good, bad } = this.seen;
    let handled = 0;

    for (const thrown of wasOver ? [] : catcher.thrown) {
      const result = this.#isolate(() => {
        this.#apply(thrown.writes);
        if (handler === 0) {
          this.fail(thrown);
        }

        return this.under(
          {
            steps: thrown.steps,
            cmp: undefined,
            auth: false,
            names: new Set(),
            holds: true,
            open: true,
            caught: thrown,
          },
          () => {
            const inner: Scope = { vars: new Names(), parent: outside, path: scope.path as string };
            if (parameter !== 0) this.bind(parameter, thrown.value, inner);
            return this.#block(handler, inner);
          },
        );
      });

      if (!result.stopped) {
        handled += 1;
        ways.push(result.writes);
      }
    }

    if (handler !== 0) {
      for (let id = middle; id < this.seen.nodes.length; id += 1) {
        (this.seen.nodes[id] as StepNode).sometimes = true;
      }
      // Errors that were handled quietly are not the end of anything.
      if (handled > 0 && this.seen.good === good && this.seen.bad > bad && from >= 0) {
        this.seen.bad = bad;
      }
    }

    if (finalizer !== 0) {
      for (const exit of frame.returns.slice(firstReturn)) {
        const { writes } = this.#isolate(() => {
          this.#apply(exit.writes);
          return this.#block(finalizer, outside);
        });
        exit.writes = writes;
        exit.length = -1;
      }
    }

    if (ways.length === 0) {
      if (finalizer !== 0) this.#isolate(() => this.#block(finalizer, outside));
      throw STOP;
    }

    this.#merge(ways);
    if (finalizer !== 0) this.#block(finalizer, outside);
  }

  /** `more`: true, false, or undefined if it is not known. */
  #loop(
    more: (turn: number) => boolean | undefined,
    body: (turn: number) => Val,
    next?: () => void,
  ) {
    const { frame } = this;
    const around: Around = {
      isLoop: true,
      mark: this.#journal.length,
      breaks: [],
      goesOn: [],
    };
    frame.around.push(around);
    let stopped = false;

    const turnOnce = (turn: number): void => {
      const mark = this.#journal.length;
      around.goesOn = [];
      const before = this.#changes(around.mark);
      let ended = true;
      try {
        body(turn);
      } catch (error) {
        if (error !== STOP) throw error;
        ended = false;
      }
      if (around.goesOn.length > 0) {
        const ways = [...around.goesOn];
        if (ended) ways.push(this.#changes(around.mark));
        this.#rollback(around.mark);
        this.#merge(ways);
      } else if (!ended) {
        this.#rollback(mark);
        if (around.breaks.length === 0) throw STOP;
        stopped = true;
        this.#rollback(around.mark);
        this.#apply(before);
      }
    };

    try {
      for (let turn = 0; ; turn += 1) {
        const goes = turn >= MAX_TURNS ? undefined : more(turn);
        if (goes === false) break;

        if (goes === undefined) {
          this.maybe(() => {
            turnOnce(turn);
            if (stopped) throw STOP;
            return UNDEF;
          });
          stopped = false;
          break;
        }

        turnOnce(turn);
        if (stopped) break;
        next?.();
      }
    } finally {
      frame.around.pop();
    }

    if (around.breaks.length > 0) {
      const ways = [...around.breaks];
      if (!stopped) ways.push(this.#changes(around.mark));
      this.#rollback(around.mark);
      this.#merge(ways);
    }
  }

  #for(node: Code, scope: Scope): void {
    const inner: Scope = { vars: new Names(), parent: scope, path: scope.path as string };
    if (node[1] !== 0) this.#statement(node[1] as Code, inner);
    this.#loop(
      () => (node[2] === 0 ? undefined : truth(this.evaluate(node[2] as Code, inner))),
      () => this.#block(node[4] as Code[], inner),
      () => {
        if (node[3] !== 0) this.evaluate(node[3] as Code, inner);
      },
    );
  }

  #forOf(node: Code, scope: Scope): void {
    const source = this.settle(this.evaluate(node[2] as Code, scope));
    const isIn = node[4] === 1;
    const run = (value: Val): Val => {
      const inner: Scope = { vars: new Names(), parent: scope, path: scope.path as string };
      this.bind(node[1] as Code, value, inner);
      return this.#block(node[3] as Code[], inner);
    };
    let items: readonly Val[] = [];
    let isOpen = true;

    if (isIn && source.k === "obj") {
      items = [...source.props.keys()].map(prim);
      isOpen = source.open || source.props.has(HOLE);
    } else if (source.k === "arr") {
      const all = itemsOf(source);
      items = isIn ? all.items.map((_, at) => prim(String(at))) : all.items;
      isOpen = all.open;
    }

    if (!isOpen && items.length <= MAX_TURNS) {
      this.#loop(
        (turn) => turn < items.length,
        (turn) => run(items[turn] as Val),
      );
      return;
    }

    this.#loop(
      () => undefined,
      () => run(isIn ? prim(HOLE) : join(...items, unk({ steps: stepsOf(source) }))),
    );
  }

  #switch(node: Code, scope: Scope): void {
    const value = this.evaluate(node[1] as Code, scope);
    const cases = node[2] as [Code | 0, Code[]][];
    const { frame } = this;
    const around: Around = { isLoop: false, mark: this.#journal.length, breaks: [], goesOn: [] };
    const inner: Scope = { vars: new Names(), parent: scope, path: scope.path as string };
    frame.around.push(around);
    let ended = true;

    /** From this case on, as code without `break` goes on into the next one. */
    const from = (at: number): Val => {
      for (const [, statements] of cases.slice(at)) this.#run(statements, inner);
      return UNDEF;
    };
    const otherwise = (): Val => {
      const at = cases.findIndex(([test]) => test === 0);
      return at === -1 ? UNDEF : from(at);
    };
    const visit = (at: number): Val => {
      const entry = cases[at];
      if (!entry) return otherwise();
      const [test] = entry;
      if (test === 0) return visit(at + 1);
      const same = this.compare("===", value, this.evaluate(test, inner));
      const known = truth(same);
      if (known === true) return from(at);
      if (known === false) return visit(at + 1);
      const condition: Code = [K.Binary, "===", node[1], test];
      return this.fork(
        () =>
          this.under(this.#control(condition, same, true, true), () => {
            this.#assume(condition, true, inner);
            return from(at);
          }),
        () => this.under(this.#control(condition, same, false, true), () => visit(at + 1)),
      );
    };

    try {
      visit(0);
    } catch (error) {
      if (error !== STOP) throw error;
      ended = false;
    } finally {
      frame.around.pop();
    }

    if (around.breaks.length > 0) {
      const ways = [...around.breaks];
      if (ended) ways.push(this.#changes(around.mark));
      this.#rollback(around.mark);
      this.#merge(ways);
    } else if (!ended) {
      throw STOP;
    }
  }

  #class(code: Code, scope: Scope): Cls {
    const path = scope.path as string;
    const parent = code[4] === 0 ? undefined : this.evaluate(code[4] as Code, scope);
    const cls: Cls = {
      k: "cls",
      code,
      path,
      scope,
      parent,
      props: new Map(),
      name: code[3] as string,
    };

    this.#as(cls, cls, () => {
      for (const [key, member, isStatic] of code[5] as [string | Code, Code | 0, number][]) {
        if (isStatic === 1 && member !== 0) {
          const name = typeof key === "string" ? key : textOf(this.evaluate(key, scope));
          cls.props.set(
            name,
            member[0] === K.Fn ? this.#fn(member, path, scope, cls) : this.evaluate(member, scope),
          );
        }
      }
    });
    return cls;
  }

  /* ------------------------------------------------------- Expressions */

  evaluate(node: Code, scope: Scope): Val {
    const value = this.#now(this.#evaluate(node, scope));
    if (this.#ways.has(value)) this.#waysOf.set(node, value);
    else this.#waysOf.delete(node);
    if (value.k === "unk" && (value.proves ?? value.field ?? value.sizeOf) !== undefined) {
      this.#asked.set(node, value);
    } else {
      this.#asked.delete(node);
    }
    return value;
  }

  #evaluate(node: Code, scope: Scope): Val {
    this.tick();

    switch (node[0]) {
      case K.Id:
        return this.#lookup(scope, node[1] as string) ?? this.#unmade(scope, node[1] as string);
      case K.Str:
        return prim(node[1] as string);
      case K.AnyStr:
        return prim(HOLE);
      case K.Num:
        return prim(node[1] as number);
      case K.Const:
        return [UNDEF, NULL, TRUE, FALSE][node[1] as number] as Val;
      case K.Tpl:
        return this.#template(node, scope);
      case K.Arr: {
        const items: Val[] = [];
        const sure = new Set<Val>();
        let isOpen = false;
        for (const item of node[1] as (Code | 0)[]) {
          if (item === 0) {
            items.push(UNDEF);
          } else if (item[0] === K.Spread) {
            const all = this.evaluate(item[1] as Code, scope);
            for (const one of optionsOf(all)) {
              if (one.k === "arr") {
                const inner = itemsOf(one);
                items.push(...inner.items);
                if (all.k !== "any") {
                  for (const own of inner.items) if (isSure(inner, own)) sure.add(own);
                }
                isOpen ||= inner.open || all.k === "any";
              } else if (!isNullish(one)) {
                isOpen = true;
                if (one.k === "unk") items.push(unk({ steps: one.steps }));
              }
            }
          } else {
            const own = this.evaluate(item, scope);
            items.push(own);
            sure.add(own);
          }
        }
        return arr(items.slice(0, 200), isOpen, node, sure);
      }
      case K.Obj:
        return this.#object(node, scope);
      case K.Fn: {
        const isArrow = ((node[6] as number) & F.Arrow) !== 0;
        return this.#fn(
          node,
          scope.path as string,
          scope,
          isArrow ? this.#self() : undefined,
          isArrow ? this.frame.home : undefined,
        );
      }
      case K.Class:
        return this.#class(node, scope);
      case K.Call:
        return this.#call(node, scope);
      case K.New: {
        const callee = this.evaluate(node[3] as Code, scope);
        const args = this.#arguments(node[4] as Code[], scope);
        const place = this.#here(node[1] as number, node[2] as number);
        const name = sourceName(node[3] as Code);
        const made = optionsOf(callee).map((one) =>
          this.make(one, args, { place, name, code: node }),
        );
        return join(...made);
      }
      case K.Member: {
        const holder = this.evaluate(node[1] as Code, scope);
        return (
          cutOff(holder, node[3] as number) ?? this.get(holder, node[2] as string, node[3] === 1)
        );
      }
      case K.Index: {
        const holder = this.evaluate(node[1] as Code, scope);
        return (
          cutOff(holder, node[3] as number) ??
          this.index(holder, this.evaluate(node[2] as Code, scope), node[3] === 1)
        );
      }
      case K.Unary:
        return this.#unary(node[1] as string, node[2] as Code, scope);
      case K.Binary: {
        const left = this.evaluate(node[2] as Code, scope);
        return this.#binary(node[1] as string, left, this.evaluate(node[3] as Code, scope), node);
      }
      case K.Logic:
        return this.#logic(node, scope);
      case K.Cond:
        return this.#if(
          node[1] as Code,
          scope,
          () => this.evaluate(node[2] as Code, scope),
          () => {
            const other = this.evaluate(node[3] as Code, scope);
            const key = keptUnder(node[1] as Code);
            // `localStorage.getItem("user") ? JSON.parse(…) : null`: null, because nothing is kept.
            return key !== undefined && isNullish(other) ? { ...other, stored: key } : other;
          },
        );
      case K.Assign:
        return this.#assignment(node, scope);
      case K.Await: {
        const value = this.evaluate(node[1] as Code, scope);
        if (value.k !== "prom") this.early(false);
        return this.settle(value);
      }
      case K.Seq: {
        let value: Val = UNDEF;
        for (const one of node[1] as Code[]) value = this.evaluate(one, scope);
        return value;
      }
      case K.Jsx:
        return this.#jsx(node, scope);
      case K.JsxExpr:
        return this.evaluate(node[3] as Code, scope);
      case K.JsxText:
        return prim(node[2] as string);
      case K.This:
        return this.#self();
      case K.Import: {
        const name = this.evaluate(node[1] as Code, scope);
        const from = scope.path as string;
        if (!isStr(name) || name.v.includes(HOLE)) {
          this.untraced.add(this.frame.place.join(":"));
          return prom(unk());
        }
        return prom(this.imported(from, name.v, "*"));
      }
      case K.Meta:
        return obj(
          {
            env: obj({}, { open: true, notes: { part: "env", type: "string" } }),
            url: prim("file:///"),
          },
          { open: true },
        );
      case K.Yield:
        if (node[1] !== 0) this.settle(this.evaluate(node[1] as Code, scope));
        return unk();
      case K.Update:
        this.#update(node[1] as Code, scope);
        return unk({ type: "number" });
      case K.Spread:
        return this.evaluate(node[1] as Code, scope);
      default:
        return node[0] === K.Regex
          ? unk({
              truthy: true,
              pattern:
                this.isVisitor || LAST_SLASH.test(String(node[1]))
                  ? (node[1] as string)
                  : undefined,
            })
          : unk();
    }
  }

  #update(target: Code, scope: Scope): void {
    const value = this.evaluate(target, scope);
    this.#assign(target, isNum(value) ? prim(value.v + 1) : unk({ type: "number" }), scope);
  }

  #template(node: Code, scope: Scope): Val {
    const texts = node[1] as string[];
    let options: Piece[] = [{ text: texts[0] ?? "" }];
    let steps: number[] = [];
    let told: number | undefined;
    let hasNobody = false;

    for (const [at, code] of (node[2] as Code[]).entries()) {
      const value = this.evaluate(code, scope);
      hasNobody ||= this.isVisitor && isNobody(value);
      const parts = distinct(optionsOf(value).map(pieceOf));
      steps = [...steps, ...stepsOf(value)];
      told ??= toldBy(value);
      const after = { text: texts[at + 1] ?? "" };
      const own = options.length * parts.length > 8 ? [{ text: HOLE }] : parts;
      options = options.flatMap((one) => own.map((part) => glue(glue(one, part), after)));
    }

    if (hasNobody) return WRONG_TEXT;
    // Without a value that is inserted it is an ordinary text.
    const raw = texts.length > 1 ? cut(tidy(texts.join(HOLE))) : undefined;
    return join(
      ...distinct(options).map((one) => ({
        ...textFrom(one),
        ...(raw === undefined ? {} : { raw }),
        ...(told === undefined ? {} : { told }),
      })),
    );
  }

  #object(node: Code, scope: Scope): Val {
    const value: Obj = { k: "obj", props: new Map(), open: false, site: node };
    let options: Obj[] = [value];

    for (const [key, code] of node[3] as [string | Code | 0, Code][]) {
      if (key === 0) {
        const from = this.evaluate(code, scope);
        const real = optionsOf(from).filter((one) => !isNullish(one) && truth(one) !== false);
        const isSure = real.length === optionsOf(from).length;

        for (const target of options) {
          for (const one of real) {
            if (one.k === "obj") {
              for (const [name, item] of one.props) {
                const before = target.props.get(name);
                const single = real.length === 1 && isSure;
                target.props.set(name, single ? item : join(item, before ?? UNDEF));
              }
              target.open ||= one.open;
              target.notes ??= one.notes;
            } else if (one.k !== "prim" && one.k !== "nat" && one.k !== "arr") {
              target.open = true;
              target.notes ??= one.k === "unk" ? { steps: one.steps, part: one.part } : undefined;
            }
          }
        }
        continue;
      }

      const item = this.evaluate(code, scope);

      if (typeof key === "string") {
        for (const target of options) target.props.set(key, item);
        continue;
      }

      const name = this.evaluate(key, scope);

      for (const target of options) {
        if (name.k === "prim" && !(typeof name.v === "string" && name.v.includes(HOLE))) {
          target.props.set(String(name.v), item);
        } else {
          this.setAt(target, name, item);
        }
      }
      options = [...options];
    }

    return options[0] as Obj;
  }

  #arguments(codes: readonly Code[], scope: Scope): Val[] {
    return codes.flatMap((code): Val[] => {
      if (code[0] !== K.Spread) return [this.evaluate(code, scope)];
      const value = this.evaluate(code[1] as Code, scope);
      return value.k === "arr" && !itemsOf(value).open ? [...itemsOf(value).items] : [unk()];
    });
  }

  #call(node: Code, scope: Scope): Val {
    const target = node[3] as Code;
    let self: Val = UNDEF;
    let callee: Val;

    if (target[0] === K.Super) {
      const args = this.#arguments(node[4] as Code[], scope);
      const { home } = this.frames.findLast((frame) => frame.home !== undefined) ?? {};
      const own = this.#self();
      if (home && own.k === "obj") {
        this.#superCall(home, own, args, this.site("super", node));
      }
      return UNDEF;
    }

    if (target[0] === K.Member) {
      if ((target[1] as Code)[0] === K.Super) {
        self = this.#self();
        const home = this.frames.findLast((frame) => frame.home !== undefined)?.home;
        const parent = home?.parent;
        callee = (parent?.k === "cls" && this.#method(parent, target[2] as string, self)) || unk();
      } else {
        self = this.evaluate(target[1] as Code, scope);
        const cut = cutOff(self, target[3] as number);
        if (cut) return cut;
        callee = this.get(self, target[2] as string, target[3] === 1);
      }
    } else if (target[0] === K.Index) {
      self = this.evaluate(target[1] as Code, scope);
      const cut = cutOff(self, target[3] as number);
      if (cut) return cut;
      callee = this.index(self, this.evaluate(target[2] as Code, scope), target[3] === 1);
    } else {
      callee = this.evaluate(target, scope);
    }

    const cut = cutOff(callee, node[5] as number);
    if (cut) return cut;
    const args = this.#arguments(node[4] as Code[], scope);
    const place = this.#here(node[1] as number, node[2] as number);
    const value = this.call(callee, args, { place, name: sourceName(target), code: node }, self);
    this.frame.place = place;
    return value;
  }

  #unary(operator: string, code: Code, scope: Scope): Val {
    if (operator === "typeof" && code[0] === K.Id) {
      const known = this.#lookup(scope, code[1] as string);
      if (known === undefined)
        return prim(code[1] === "window" || code[1] === "document" ? "object" : HOLE);
    }

    const value = this.evaluate(code, scope);

    if (operator === "!") {
      const known = truth(value);
      return known !== undefined
        ? bool(!known)
        : unk({
            type: "boolean",
            steps: stepsOf(value),
            cmp: noteOf(value, "cmp"),
            cmpOf: noteOf(value, "cmpOf"),
            isNot: !noteOf(value, "isNot"),
            auth: noteOf(value, "auth"),
            proves: flipped(value),
          });
    }

    if (operator === "typeof") {
      return value.k === "prim"
        ? prim(typeof value.v)
        : isCallable(value) || value.k === "cls"
          ? prim("function")
          : value.k === "unk" && value.type
            ? prim(value.type)
            : value.k === "obj" || value.k === "arr"
              ? prim("object")
              : prim(HOLE);
    }

    if (operator === "void" || operator === "delete") {
      if (operator === "delete" && code[0] === K.Member) {
        const holder = this.#plain(code[1] as Code, scope);
        if (holder?.k === "obj") this.write(holder.props, code[2] as string, UNDEF);
      }
      return UNDEF;
    }

    if (isNum(value))
      return prim(operator === "-" ? -value.v : operator === "+" ? value.v : ~value.v);
    return unk({ type: "number" });
  }

  #binary(operator: string, left: Val, right: Val, node: Code): Val {
    if (["===", "!==", "==", "!="].includes(operator)) {
      const same = this.compare(operator.length === 3 ? "===" : "==", left, right);
      // `session.role === role` with a role of this page
      if (same.k === "unk" && same.cmp !== undefined) {
        const isText = (value: Val) => isStr(value) && !value.v.includes(HOLE);
        same.cmpOf ??= [isText(left) ? [] : node[2], isText(right) ? [] : node[3]]
          .flatMap((side) => fieldsIn(side as Code))
          .join(" ")
          .slice(0, 200);
      }
      if (operator.startsWith("=")) return same;
      const known = truth(same);
      return known !== undefined
        ? bool(!known)
        : same.k === "unk"
          ? { ...same, isNot: !same.isNot, proves: flipped(same) }
          : same;
    }

    if (operator === "instanceof") return this.#instance(left, right);
    if (operator === "in") {
      if (this.isVisitor && isNobody(left)) return bool(false);
      return isStr(left) && right.k === "obj" && !right.open
        ? bool(right.props.has(left.v))
        : unk({ type: "boolean", steps: stepsOf(right) });
    }

    if (operator === "+") {
      const texts = (value: Val) =>
        optionsOf(value).some((one) => isStr(one) || (one.k === "unk" && one.type === "string"));

      if (texts(left) || texts(right)) {
        if (this.isVisitor && (isNobody(left) || isNobody(right))) return WRONG_TEXT;
        const options = optionsOf(left).flatMap((a) =>
          optionsOf(right).map((b) => glue(pieceOf(a), pieceOf(b))),
        );
        const raw = cut(tidy(this.#written(node[2] as Code) + this.#written(node[3] as Code)));
        return options.length > 8
          ? { ...prim(HOLE), raw }
          : join(
              ...distinct(options).map((one) => ({
                ...textFrom(one),
                raw,
                told: toldBy(left) ?? toldBy(right),
              })),
            );
      }

      return isNum(left) && isNum(right) ? prim(left.v + right.v) : unk();
    }

    const isTest = ["<", ">", "<=", ">="].includes(operator);

    if (isNum(left) && isNum(right)) {
      const [a, b] = [left.v, right.v];
      switch (operator) {
        case "-":
          return prim(a - b);
        case "*":
          return prim(a * b);
        case "/":
          return prim(a / b);
        case "%":
          return prim(a % b);
        case "**":
          return prim(a ** b);
        case "<":
          return bool(a < b);
        case ">":
          return bool(a > b);
        case "<=":
          return bool(a <= b);
        case ">=":
          return bool(a >= b);
        default:
          return prim(NaN);
      }
    }

    if (!isTest) return unk({ type: "number" });
    const known = answerOf(operator, left, right);
    return known !== undefined
      ? bool(known)
      : unk({
          type: "boolean",
          steps: [...stepsOf(left), ...stepsOf(right)],
          proves: isNum(right)
            ? provenByTest(operator, left, right.v)
            : isNum(left)
              ? provenByTest(MIRRORED[operator] as string, right, left.v)
              : undefined,
        });
  }

  /** A text as it stands in the code, with a hole for everything that is put into it. */
  #written(code: Code | undefined): string {
    if (code?.[0] === K.Str) return code[1] as string;
    if (code?.[0] === K.Tpl) return (code[1] as string[]).join(HOLE);
    if (code?.[0] === K.Binary && code[1] === "+") {
      return this.#written(code[2] as Code) + this.#written(code[3] as Code);
    }
    return HOLE;
  }

  compare(operator: "===" | "==", left: Val, right: Val): Val {
    // A wrong token is not the right one. That it starts with "Bearer" is possible.
    const against = isNobody(left) ? right : isNobody(right) ? left : undefined;
    if (
      against &&
      !isNobody(against) &&
      optionsOf(against).every((one) =>
        isStr(one)
          ? !/^(|bearer|basic|token|jwt|undefined|null|guest|anonymous|public|demo)\s*$/i.test(
              one.v,
            )
          : one.k !== "prim",
      )
    ) {
      return bool(false);
    }
    // A signature that somebody made up is not the one that the server makes with its key.
    if (isNobody(left) && isNobody(right) && isKeyed(left) !== isKeyed(right)) return bool(false);
    const answers = optionsOf(left).flatMap((a) =>
      optionsOf(right).map((b) => sameValue(a, b, operator === "==")),
    );
    const [first] = answers;
    if (first !== undefined && answers.every((one) => one === first)) return bool(first);
    const known = [left, right].find((one) => isStr(one) && !one.v.includes(HOLE)) as
      (Val & { v: string }) | undefined;
    // `isAdmin === false`, `token == null`
    // `user.isAdmin === null` is no question whether somebody is one.
    const isFlag = [left, right].some((one) => /^is[A-Z]/.test(noteOf(one, "about") ?? ""));
    const isNone = (one: Val) =>
      (isNullish(one) && !isFlag) || (one.k === "prim" && one.v === false);
    const other = known === left || (known === undefined && isNone(left)) ? right : left;
    return unk({
      type: "boolean",
      steps: [...stepsOf(left), ...stepsOf(right)],
      cmp: known?.v ?? noteOf(other, "cmp"),
      isMatch: ![left, right].some((one) => one.k === "prim") || undefined,
      cmpOf: noteOf(other, "about") ?? noteOf(other, "cmpOf"),
      isNot: [left, right].some(isNone)
        ? !noteOf(other, "isNot")
        : known
          ? undefined
          : noteOf(other, "isNot"),
      auth: noteOf(left, "auth") || noteOf(right, "auth") || undefined,
      proves: provenByText(left, right) ?? provenByText(right, left),
    });
  }

  #instance(left: Val, right: Val): Val {
    const test = (one: Val): boolean | undefined => {
      if (one.k === "prim") return false;
      if (one.k !== "obj") return undefined;

      if (right.k === "cls") {
        for (let at: Val | undefined = one.cls; at?.k === "cls"; at = at.parent) {
          if (at.code === right.code) return true;
        }
        return one.open && one.tag !== "error" ? undefined : false;
      }

      if (right.k === "lib") {
        const name = right.chain.at(-1) ?? "";
        const isError = one.tag === "error" || one.tag === "thrown" || this.isErrorClass(one.cls);
        if (right.pkg === "" && name === "Error") return isError ? true : undefined;
        if (one.cls) return false;
        if (one.tag === "thrown") return right.pkg === "" && one.data?.name === name;
        if (one.tag === "error") {
          const own = (one.data?.name as string | undefined) ?? "";
          if (one.data?.isKnown === true || right.pkg === "") return own === name;
          return one.data?.pkg !== right.pkg ? false : undefined;
        }
      }

      return undefined;
    };
    const answers = optionsOf(left).map(test);
    const [first] = answers;
    return first !== undefined && answers.every((one) => one === first)
      ? bool(first)
      : unk({ type: "boolean", steps: stepsOf(left) });
  }

  /** The text that is used because the answer has none belongs to that answer. */
  #instead(left: Val, value: Val): Val {
    const told = optionsOf(left).find((one) => one.k === "prim" && !one.v && one.told) as
      { told?: number } | undefined;
    if (told === undefined) return value;
    return join(
      ...optionsOf(value).map((one) =>
        isStr(one) && one.told === undefined ? { ...one, told: told.told, own: true } : one,
      ),
    );
  }

  #logic(node: Code, scope: Scope): Val {
    const [, operator, first, second] = node as readonly [number, string, Code, Code];
    const left = this.evaluate(first, scope);

    if (operator === "??") {
      const options = optionsOf(left);
      const missing = options.filter(isNullish);
      const isOpen = options.some(
        (one) => one.k === "unk" && one.truthy !== true && one.type === undefined,
      );
      if (missing.length === 0 && !isOpen) return left;
      if (missing.length === options.length) {
        return this.#instead(left, this.evaluate(second, scope));
      }
      const real = options.filter((one) => !isNullish(one));
      return this.fork(
        () => join(...real),
        () => this.#instead(left, this.evaluate(second, scope)),
      );
    }

    const known = truth(left);
    const goesOn = operator === "&&";
    if (known !== undefined) {
      if (known !== goesOn) return left;
      const right = this.under(this.#control(first, left, known, false), () =>
        this.evaluate(second, scope),
      );
      return goesOn ? right : this.#instead(left, right);
    }

    return this.fork(
      () =>
        this.under(this.#control(first, left, goesOn, true), () => {
          this.#assume(first, goesOn, scope);
          const right = this.evaluate(second, scope);
          const steps = stepsOf(left);
          // A test of two things depends on both.
          return right.k === "unk" && (steps.length > 0 || noteOf(left, "cmp") !== undefined)
            ? {
                ...right,
                steps: [...new Set([...steps, ...(right.steps ?? [])])],
                cmp: right.cmp ?? noteOf(left, "cmp"),
                cmpOf: right.cmp ? right.cmpOf : noteOf(left, "cmpOf"),
                isNot:
                  right.cmp === undefined ? (right.isNot ?? noteOf(left, "isNot")) : right.isNot,
              }
            : right;
        }),
      () => narrow(left, !goesOn) ?? left,
    );
  }

  #assignment(node: Code, scope: Scope): Val {
    const operator = node[1] as string;
    const target = node[2] as Code;
    let value: Val;

    if (operator === "=") {
      value = this.evaluate(node[3] as Code, scope);
    } else if (operator === "??=" || operator === "||=" || operator === "&&=") {
      value = this.#logic([K.Logic, operator.slice(0, 2), target, node[3]], scope);
    } else {
      const before = this.evaluate(target, scope);
      value = this.#binary(
        operator.slice(0, -1),
        before,
        this.evaluate(node[3] as Code, scope),
        node,
      );
    }

    const path = scope.path as string;
    if ((node[3] as Code)[0] === K.Call && target[0] === K.Member) {
      this.#name(value, target[2] as string, [path, node[4] as number, node[5] as number]);
    }

    this.#here(node[4] as number, node[5] as number);
    this.#assign(target, value, scope);
    return value;
  }

  /**
   * The component whose code this is. `{(items) => <button …/>}` can be called by
   * another component than the one that wrote it.
   */
  #writer(): unknown {
    const fn = this.frames.at(-1)?.fn;
    const isOwn = fn?.code === (this.owner as { fn?: Fn } | null)?.fn?.code;
    return (isOwn ? null : fn?.owner) ?? this.owner;
  }

  #jsx(node: Code, scope: Scope): Val {
    const path = scope.path as string;
    const place: Spot = [path, node[1] as number, node[2] as number];
    const tag = node[3] as Code | string | 0;
    const type = tag === 0 ? null : typeof tag === "string" ? tag : this.evaluate(tag, scope);
    const props = obj({}, { site: node });
    const attrs = new Map<string, Spot>();
    // The first component that gets something is the one that a reader looks for.
    const isPlain = typeof type === "string" || (type?.k === "obj" && type.tag === "provider");
    let key = "";

    for (const [name, code, line, end] of node[4] as [string | 0, Code, number, number][]) {
      const at: Spot = [path, line, end];
      const value = this.evaluate(code, scope);

      if (name === 0) {
        for (const one of optionsOf(value)) {
          if (one.k === "obj") {
            for (const [own, item] of one.props) {
              props.props.set(own, isPlain ? item : handed(item, at));
              attrs.set(own, at);
            }
            props.open ||= one.open;
          } else if (one.k === "unk") {
            props.open = true;
          }
        }
        continue;
      }

      if (name === "key") key = textOf(value);

      props.props.set(name, isPlain ? value : handed(value, at));
      attrs.set(name, at);
    }

    const children = (node[5] as Code[]).map((code): Val => {
      const value = this.evaluate(code, scope);
      if (code[0] === K.JsxText) return value;
      const at: Spot = code[0] === K.JsxExpr ? [path, code[1] as number, code[2] as number] : place;
      // `<Loaded>{(data) => …}</Loaded>` is called by the component, not shown.
      if (optionsOf(value).some(isCallable)) return value;
      return code[0] === K.JsxExpr && value.k !== "elem"
        ? obj({ value }, { tag: "child", data: { place: at } })
        : value;
    });

    if (children.length === 1) props.props.set("children", children[0] as Val);
    else if (children.length > 1) props.props.set("children", arr(children, false, node));

    const owner = this.#writer();
    return this.host.jsx({ k: "elem", type, props, place, key, attrs, owner }, this);
  }
}

/** Remembers where a function or a text was given to a component. */
function handed(value: Val, at: Spot, depth = 0): Val {
  switch (value.k) {
    case "any":
      return { k: "any", options: value.options.map((one) => handed(one, at, depth)) };
    case "fn":
    case "nat":
      return value.given ? value : { ...value, given: at };
    case "prim":
      return typeof value.v !== "string" || value.from ? value : { ...value, from: at };
    case "unk":
      return value.from ? value : { ...value, from: at };
    case "arr": {
      // `items={[{ label: "Log out", onSelect: () => … }]}`
      const all = itemsOf(value);
      return depth < 2 && value.data === undefined && all.items.length <= 40
        ? {
            ...value,
            store: new Map([["items", mapped(all, (one) => handed(one, at, depth + 1))]]),
          }
        : value;
    }
    case "obj":
      if (depth === 0 || depth > 2 || value.tag || value.cls || value.props.size > 20) return value;
      if (![...value.props.values()].some(isCallable)) return value;
      return {
        ...value,
        props: new Map([...value.props].map(([name, one]) => [name, handed(one, at, depth + 1)])),
      };
    default:
      return value;
  }
}

/** The request whose answer the value comes from. */
export const toldBy = (value: Val): number | undefined =>
  value.k === "prim"
    ? value.told
    : value.k === "any"
      ? value.options.map(toldBy).find((one) => one !== undefined)
      : noteOf(value, "told");

/** `return save()` in an async function: the promise becomes its own. */
function flat(value: Val | null, errors: readonly Thrown[]): Val {
  const inner = value ? optionsOf(value) : [];
  const promises = inner.filter((one): one is Prom => one.k === "prom");
  if (promises.length === 0) return prom(value, errors);
  const values = inner.flatMap((one) => (one.k === "prom" ? (one.value ?? []) : [one]));
  return prom(values.length === 0 ? null : join(...values), [
    ...errors,
    ...promises.flatMap((one) => one.errors),
  ]);
}

/** What a chain gives if there is nothing before the `?.`, or undefined if it goes on. */
function cutOff(value: Val, chain: number): Val | undefined {
  if (chain === 0 || !isNullish(value) || (chain === 2 && !value.cut)) return undefined;
  return { ...UNDEF, told: value.told, cut: true };
}

const MIRRORED: Record<string, string> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" };

/** `password.length < 6`, if the length was checked before. */
function answerOf(operator: string, left: Val, right: Val): boolean | undefined {
  const rangeOf = (one: Val) =>
    isNum(one) ? ([one.v, one.v] as const) : one.k === "unk" ? one.range : undefined;
  const [a, b] = [rangeOf(left), rangeOf(right)];
  if (!a || !b) return undefined;
  const less = operator.startsWith("<") ? [a, b] : [b, a];
  const [x, y] = less as [readonly [number, number], readonly [number, number]];
  const isStrict = operator.length === 1;
  if (isStrict ? x[0] >= y[1] : x[0] > y[1]) return false;
  // What is missing is not smaller than anything, and not larger either.
  const isThere = [left, right].every((one) => isNum(one) || truth(one) === true);
  return isThere && (isStrict ? x[1] < y[0] : x[1] <= y[0]) ? true : undefined;
}

/** What is known after `rating < 1`, or after `password.length < 6`. */
function provenByTest(operator: string, value: Val, by: number): Notes["proves"] {
  if (value.k !== "unk") return undefined;
  const { field, sizeOf } = value;
  // `errors.array().length > 0`
  if (value.proves && value.type === "number") {
    const isSome = (operator === ">" && by === 0) || (operator === ">=" && by === 1);
    const isNone = (operator === "<=" && by === 0) || (operator === "<" && by === 1);
    return isSome ? value.proves : isNone ? flipped(value) : undefined;
  }
  const of = sizeOf ?? field;
  if (of === undefined) return undefined;
  // A length is a whole number. Of others, "more than 5" is at least known as "from 5 on".
  const step = sizeOf === undefined ? 0 : 1;
  const [from, to] = (
    {
      "<": [by, by - step],
      "<=": [by + step, by],
      ">": [by + step, by],
      ">=": [by, by - step],
    } as Record<string, [number, number]>
  )[operator] as [number, number];
  const proof = (range: readonly [number, number]): Proof[] => [
    {
      field: of,
      known: sizeOf === undefined ? { range } : { size: range, truthy: range[0] > 0 || undefined },
    },
  ];
  const [up, down] = [proof([from, Infinity]), proof([-Infinity, to])];
  return operator.startsWith("<") ? { yes: down, no: up } : { yes: up, no: down };
}

/** `type === "admin"` */
function provenByText(value: Val, by: Val): Notes["proves"] {
  if (value.k !== "unk") return undefined;
  if (value.proves && value.type === "number" && isNum(by) && by.v === 0) return flipped(value);
  if (value.sizeOf !== undefined && isNum(by) && by.v === 0) {
    const known = { size: [1, Infinity] as const, truthy: true };
    return { yes: [], no: [{ field: value.sizeOf, known }] };
  }
  const { field, oneOf } = value;
  if (field === undefined || !isStr(by) || by.v === "" || by.v.includes(HOLE)) return undefined;
  const others = oneOf?.filter((one) => one !== by.v) ?? [];
  return {
    yes: [{ field, known: { oneOf: [by.v], truthy: true } }],
    no: others.length > 0 ? [{ field, known: { oneOf: others } }] : [],
  };
}

const isTextMember = (name: string) => name in String.prototype || /^\d+$/.test(name);

/** True, false, or undefined if it depends. */
function sameValue(a: Val, b: Val, isLoose: boolean): boolean | undefined {
  if (a.k === "prim" && b.k === "prim") {
    if (isLoose && isNullish(a) && isNullish(b)) return true;
    if (typeof a.v === "string" && typeof b.v === "string") {
      if (!a.v.includes(HOLE) && !b.v.includes(HOLE)) return a.v === b.v;
      const [x, y] = [a.v.split(HOLE)[0] as string, b.v.split(HOLE)[0] as string];
      return x.startsWith(y) || y.startsWith(x) ? undefined : false;
    }
    return a.v === b.v;
  }

  for (const [one, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (one.k !== "prim") continue;
    if (other.k === "unk") {
      if (isNullish(one))
        return other.truthy === true || other.type !== undefined ? false : undefined;
      if (other.type !== undefined && other.type !== typeof one.v) return false;
      if (!one.v && other.truthy === true) return false;
      if (isStr(one) && !one.v.includes(HOLE) && other.oneOf) {
        return !other.oneOf.includes(one.v) ? false : other.oneOf.length === 1 ? true : undefined;
      }
      if (isNum(one) && other.range && (one.v < other.range[0] || one.v > other.range[1])) {
        return false;
      }
      return undefined;
    }
    if (other.k === "lib") return isNullish(one) && other.pkg !== "" ? false : undefined;
    return other.k === "any" ? undefined : false;
  }

  return a === b ? true : undefined;
}

const PLUMBING = new Set(["req", "res", "next", "_req", "_res", "_next"]);
const LONG_PLUMBING = new Set([...PLUMBING, "request", "response"]);
const parameterCache = new WeakMap<Code, string[]>();

/** The names of the data that a function takes. */
export function parametersOf(code: Code): string[] {
  const known = parameterCache.get(code);
  if (known) return known;
  const names: string[] = [];
  const own = new Set((code[4] as Code[]).map((one) => one[1] as unknown));
  const plumbing = own.has("request") && own.has("response") ? LONG_PLUMBING : PLUMBING;
  const visit = (pattern: Code): void => {
    switch (pattern[0]) {
      case K.Id:
        if (!plumbing.has(pattern[1] as string)) names.push(pattern[1] as string);
        return;
      case K.Default:
      case K.Rest:
        visit(pattern[1] as Code);
        return;
      case K.ObjPattern:
        for (const [key, inner] of pattern[1] as [string | Code, Code][]) {
          if (typeof key === "string" && !plumbing.has(key)) names.push(key);
          else if (typeof key !== "string") visit(inner);
        }
        return;
      default:
    }
  };
  for (const parameter of code[4] as Code[]) visit(parameter);
  parameterCache.set(code, names);
  return names;
}

export type { Any, Arr, Prom };
