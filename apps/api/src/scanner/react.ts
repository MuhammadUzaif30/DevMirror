import { K } from "./code.js";
import {
  ANSWER,
  type Asked,
  type Browser,
  type Cell,
  type Instance,
  type Start,
  isHandlerName,
  isSentence,
  isShortError,
  isToaster,
  isTold,
  triggerOf,
} from "./browser.js";
import type { Spot } from "./facts.js";
import { type Kit, kits } from "./kits.js";
import { type Host, Machine } from "./machine.js";
import { type RouteRecord, joinRoute, matchRoute, recordsOf } from "./router.js";
import {
  type Cls,
  type Control,
  type Elem,
  type Fn,
  type Lib,
  type Obj,
  type Site,
  type StepNode,
  type Val,
  HOLE,
  NULL,
  UNDEF,
  arr,
  isCallable,
  isStr,
  isSure,
  itemsOf,
  join,
  nat,
  obj,
  optionsOf,
  prim,
  snapshot,
  truth,
  unk,
  type Prim,
} from "./values.js";

/** What React and React Router mean. A page is rendered as far as its parts are known. */

const MAX_DEPTH = 60;
const NOWHERE: Spot = ["", 1, 1];
/** `memo(Orders)`, `lazy(…)`, `connect(…)(Orders)`, `withRouter(Orders)` */
const WRAPPED: ReadonlySet<string> = new Set(["memo", "lazy", "connected", "routed"]);
const MAX_PARTS = 4_000;
const MAX_SAME = 2;
/** `const Panel = TABS.find(({ id }) => id === tab).component`: so many of them are looked at. */
const MAX_TYPES = 12;
/** What an input or a button has: no words for the user. */
const OF_INPUTS =
  /^(value|checked|disabled|loading|isLoading|isDisabled|pending|default\w*|key|id|name|type|to|href|src|initial|exit|transition|variants)$/;
/** An element of HTML can hide words, and show them: `className={error ? "block" : "hidden"}`. */
const SHOWS = /^(class(Name)?|style|hidden|open|placeholder|title)$/;
/** Buttons that one line of code makes: a menu. */
const MAX_SAME_HANDLERS = 24;

/** The way to one page: which route was taken in every list of routes. */
export interface Page {
  /** "" for an app without a router. */
  path: string;
  /** The routes that lead to it, list by list. */
  chain: readonly { list: string; records: readonly RouteRecord[] }[];
  /** The component that is shown there. */
  shown: Elem | null;
  /** The list of routes. */
  place: Spot | null;
}

/** Something that starts work: an effect, a handler. */
export interface Trigger {
  start: Start;
  key: string;
  run: () => Val;
  /** What an effect depends on. */
  deps: Val | undefined;
  isEffect: boolean;
  isForm: boolean;
  /** How many conditions that are not known have to be true to reach it. */
  open: number;
}

export interface Shown {
  value: Val;
  place: Spot;
  instance: Instance | null;
  /** How many conditions that are not known have to be true to see it. */
  open: number;
}

export interface Redirect {
  to: Val;
  place: Spot;
  /** The component that sends the visitor away. */
  instance: Instance | null;
  isCertain: boolean;
  control: readonly Control[];
}

export interface Rendering {
  page: Page;
  instances: Instance[];
  triggers: Trigger[];
  texts: Shown[];
  redirects: Redirect[];
  /** The same with `window.location`. Only for the question who may open the page. */
  moves: Redirect[];
  /** Components that contain a list of routes. */
  listers: Instance[];
  /** The routes that were found but not chosen. */
  found: Page[];
  isCut: boolean;
  /** Packages whose messages are shown somewhere on it: `<ToastContainer />`. */
  toasters: Set<string>;
  /**
   * Parts that end with an error while they are shown. Without a page that catches it, React
   * takes everything away.
   */
  broken: { id: string; isCertain: boolean }[];
  /** It reads something that the browser has only kept if somebody was here before. */
  needs: Spot[];
  /** It may break, or does more than being shown: nobody can say that nothing happens. */
  hasDoubt: boolean;
  /** It sends something each time it is shown. Nobody follows what comes of that. */
  isSending: boolean;
  /** A part of it comes from somewhere that nobody can look into. */
  hasUnknown: boolean;
  /**
   * What such parts are given: `<Snackbar open={isOpen} message={error} />`, and what makes an
   * element visible. By place.
   */
  given: Map<string, Val[]>;
}

interface Outlet {
  list: string;
  records: readonly RouteRecord[];
  at: number;
  /** The address up to here. */
  path: string;
}

interface FormOf {
  /** The names of its inputs. */
  names: Set<string>;
  /** Inputs that cannot stay empty. */
  asked: Asked[];
  /** How many conditions that are not known have to be true to see it. */
  open: number;
}

interface Around {
  parent: Instance | null;
  contexts: ReadonlyMap<unknown, Val>;
  outlet: Outlet | null;
  /** Position on the screen, for ids that stay the same. */
  id: string;
  form: FormOf | null;
  depth: number;
}

export class React implements Host {
  readonly roots: { elem: Val; place: Spot }[] = [];
  #machine!: Machine;
  rendering: Rendering | null = null;
  #open = 0;
  #count = 0;
  /** Where a function of the page is called while it is rendered. */
  #around: Around | null = null;
  readonly #kits: Kit;

  constructor(readonly browser: Browser) {
    this.#kits = kits(browser, this);
  }

  start(machine: Machine): void {
    this.#machine = machine;
    this.browser.machine = machine;
    machine.stepKind = "browser";
    machine.toldBy = ANSWER;
    machine.handover = (fn, site, run) => this.browser.handover(fn, site, run);
    this.browser.moved = (to, place) => this.#moves(to, place);
    this.browser.onSending = () => {
      if (this.rendering) this.rendering.isSending = true;
    };
  }

  /** The component that is rendered now. */
  get instance(): Instance | null {
    return (this.#machine.owner as Instance | null) ?? null;
  }

  /* ---------------------------------------------------------------- Host */

  get(value: Lib | Obj, name: string, machine: Machine): Val | undefined {
    if (value.k === "obj") {
      switch (value.tag) {
        case "context":
          return name === "Provider" || name === "Consumer"
            ? obj(
                {},
                { tag: name === "Provider" ? "provider" : "consumer", data: { context: value } },
              )
            : undefined;
        case "axios":
          return value.props.get(name) ?? this.browser.axiosGet(value, name);
        case "form":
          return this.browser.formGet(value, name);
        default:
          return this.#kits.get(value, name);
      }
    }
    void machine;
    return this.browser.get(value, name) ?? this.#kits.get(value, name);
  }

  set(value: Lib | Obj, name: string, to: Val, site: Site): boolean {
    if (value.k === "lib") return this.browser.set(value, name, to, site);
    return this.browser.setOf(value, name, to, site);
  }

  call(value: Lib, args: Val[], site: Site, machine: Machine): Val | undefined {
    const { pkg, chain } = value;
    const last = chain.at(-1) ?? "";

    if (pkg === "react" || pkg === "preact/hooks") {
      const known = this.#hook(last, args, site, machine);
      if (known) return known;
    }

    if (/^react-dom(\/client)?$/.test(pkg)) {
      if (last === "createRoot" || last === "hydrateRoot") {
        if (args[1]) this.roots.push({ elem: args[1], place: site.place });
        return obj({
          render: nat("render", ([elem = NULL], at) => {
            this.roots.push({ elem, place: at.place });
            return UNDEF;
          }),
          unmount: nat("unmount", () => UNDEF),
        });
      }
      if (last === "render" || last === "hydrate") {
        this.roots.push({ elem: args[0] ?? NULL, place: site.place });
        return UNDEF;
      }
      if (last === "createPortal") return args[0] ?? NULL;
      if (last === "flushSync") return machine.call(args[0] ?? UNDEF, [], site);
    }

    if (/^react-router(-dom|-native)?(\/dom)?$/.test(pkg)) {
      const known = this.#routerCall(last, args, site);
      if (known) return known;
    }

    return this.#kits.call(value, args, site) ?? this.browser.call(value, args, site);
  }

  make(value: Lib | Obj, args: Val[], site: Site): Val | undefined {
    if (value.k === "obj") return undefined;
    return this.#kits.make(value, args, site) ?? this.browser.make(value, args, site);
  }

  settle(): Val {
    return unk();
  }

  onNothing(_name: string, place: Spot): void {
    // Only what happens while the page is shown breaks it, not what a click does.
    if (this.rendering && !this.browser.start && this.#open === 0) this.rendering.needs.push(place);
  }

  onUnknown(name: string): void {
    this.browser.onUnknown(name);
  }

  onEmpty(): void {
    if (this.rendering && !this.browser.start) this.rendering.hasDoubt = true;
  }

  /** `<Navigate>` remembers the conditions around it, and so does every part of the project. */
  jsx(elem: Elem): Val {
    const { type } = elem;
    if (
      type !== null &&
      typeof type !== "string" &&
      type.k === "lib" &&
      isRouterPart(type, "Navigate")
    ) {
      elem.props.data = { control: this.#machine.frames.flatMap(({ control }) => [...control]) };
    } else if (type !== null && typeof type !== "string") {
      elem.control = this.#machine.frames.flatMap(({ control }) => [...control]);
    }
    return elem;
  }

  /* --------------------------------------------------------------- Hooks */

  /** The same hook of the same component has the same key in every rendering. */
  keyOf(site: Site): string {
    const { frames } = this.#machine;
    const from = frames.findLastIndex(
      ({ node }) => node?.kind === "component" && node === this.instance?.node,
    );
    const path = frames.slice(from + 1).map(({ site: at }) => (at ? this.#nameOf(at) : ""));
    return [this.instance?.id ?? "", ...path, this.#nameOf(site)].join(">");
  }

  /** Several calls can be on one line: `const [a, setA] = useState(); const [b, …`. */
  #nameOf({ place, code }: Site): string {
    const name = place.join(":");
    if (code[0] !== K.Call) return name;
    const calls = this.#sameLine.get(name) ?? [];
    let at = calls.indexOf(code);
    if (at === -1) at = calls.push(code) - 1;
    this.#sameLine.set(name, calls);
    return at === 0 ? name : `${name}#${at}`;
  }

  readonly #sameLine = new Map<string, unknown[]>();

  cell(site: Site, initial: () => Val, name = "", extra = ""): Cell {
    return this.browser.cell(this.keyOf(site) + extra, initial, name, this.instance);
  }

  /** Something that runs when the component appears. */
  effect(fn: Val | undefined, deps: Val | undefined, site: Site, key = this.keyOf(site)): void {
    const { rendering, instance } = this;
    if (!rendering || !instance || !fn) return;
    const { node } = this.#machine.frame;
    rendering.triggers.push({
      start: { trigger: "load", place: site.place, instance, node },
      key,
      run: () => this.#machine.call(fn, [], site),
      deps,
      isEffect: true,
      isForm: false,
      open: instance.open,
    });
  }

  #hook(name: string, args: Val[], site: Site, machine: Machine): Val | undefined {
    const [first = UNDEF, second] = args;
    const { browser } = this;

    switch (name) {
      case "createContext":
        return obj({}, { tag: "context", data: { initial: first, key: site.place.join(":") } });
      case "useContext":
      case "use":
        return first.k === "obj" && first.tag === "context"
          ? (this.instance?.contexts.get(first.data.key) ?? (first.data.initial as Val))
          : first.k === "prom"
            ? machine.settle(first)
            : unk();
      case "useState": {
        const cell = this.cell(site, () =>
          isCallable(first) ? machine.call(first, [], site) : first,
        );
        const set = nat("set", ([next = UNDEF], at) => {
          const now = browser.read(cell);
          browser.change(cell, isCallable(next) ? machine.call(next, [now], at) : next, at);
          return UNDEF;
        });
        set.owner = this.instance;
        const pair = arr([browser.read(cell), set]);
        pair.data = { cell };
        return pair;
      }
      case "useReducer":
      case "useActionState":
      case "useFormState": {
        const isReducer = name === "useReducer";
        const start = second ?? UNDEF;
        const cell = this.cell(site, () =>
          isReducer && args[2] && isCallable(args[2])
            ? machine.call(args[2], [start], site)
            : start,
        );
        const dispatch = nat("dispatch", ([action = UNDEF], at) => {
          const next = machine.call(first, [browser.read(cell), action], at);
          browser.change(cell, isReducer ? next : machine.settle(next), at);
          return UNDEF;
        });
        dispatch.owner = this.instance;
        const pair = arr([browser.read(cell), dispatch, unk({ type: "boolean" })]);
        pair.data = { cell };
        return pair;
      }
      case "useRef":
      case "createRef": {
        const ref = this.cell(
          site,
          () => obj({ current: first }, { tag: "ref", site: "ref" }),
          "",
          "ref",
        );
        const value = browser.read(ref);
        if (value.k === "obj") machine.lasting.add(value.props);
        return value;
      }
      case "useMemo":
        return machine.call(first, [], site);
      case "useCallback":
      case "useEffectEvent":
      case "useDeferredValue":
      case "cache":
        return first;
      case "useEffect":
      case "useLayoutEffect":
      case "useInsertionEffect":
        this.effect(first, second, site);
        return UNDEF;
      case "useImperativeHandle":
      case "useDebugValue":
        return UNDEF;
      case "useSyncExternalStore":
        return machine.call(second ?? UNDEF, [], site);
      case "useTransition":
        return arr([
          unk({ type: "boolean" }),
          nat("start", ([fn = UNDEF], at) => machine.call(fn, [], at)),
        ]);
      case "useOptimistic":
        return arr([first, nat("set", () => UNDEF)]);
      case "useId":
        return unk({ type: "string", truthy: true });
      case "memo":
        return obj({}, { tag: "memo", data: { inner: first } });
      case "forwardRef":
        return obj({}, { tag: "memo", data: { inner: first, hasRef: true } });
      case "lazy":
        return obj({}, { tag: "lazy", data: { load: first, site } });
      case "createElement":
      case "cloneElement":
        return this.#createElement(name, args, site);
      case "startTransition":
        return machine.call(first, [], site);
      default:
        return undefined;
    }
  }

  #createElement(name: string, args: Val[], site: Site): Val {
    const [first = UNDEF, given, ...children] = args;
    if (name === "cloneElement") {
      if (first.k !== "elem") return first;
      const props = new Map(first.props.props);
      if (given?.k === "obj") for (const [key, value] of given.props) props.set(key, value);
      return { ...first, props: { ...first.props, props } };
    }
    const props = obj({}, { site: site.code });
    if (given?.k === "obj") for (const [key, value] of given.props) props.props.set(key, value);
    if (children.length === 1) props.props.set("children", children[0] as Val);
    else if (children.length > 1) props.props.set("children", arr(children));
    const attrs = new Map([...props.props.keys()].map((key) => [key, site.place] as const));
    const type = isStr(first) ? first.v : first;
    return { k: "elem", type, props, place: site.place, key: "", attrs, owner: this.instance };
  }

  /* -------------------------------------------------------------- Router */

  get #path(): string {
    return this.#around?.outlet?.path || this.rendering?.page.path || "";
  }

  #routerCall(name: string, args: Val[], site: Site): Val | undefined {
    const { browser } = this;
    const [first = UNDEF, second] = args;
    const page = this.rendering?.page;
    // An app without routes, or a list of routes that is only being looked for.
    const address = page && page.path !== "" ? page.path : null;
    const text =
      address === null || address.includes("*") ? HOLE : address.replace(/:[\w$]+\??/g, HOLE);

    switch (name) {
      case "createBrowserRouter":
      case "createHashRouter":
      case "createMemoryRouter":
        return obj({}, { tag: "router", data: { routes: first, place: site.place } });
      case "createRoutesFromElements":
      case "createRoutesFromChildren":
        return first;
      case "withRouter":
        return obj({}, { tag: "routed", data: { inner: first } });
      case "useRoutes":
        return obj({}, { tag: "routes", data: { routes: first, place: site.place } });
      case "useNavigate":
        return nat("navigate", ([to], at) => {
          this.#goes(to, at.place);
          return UNDEF;
        });
      case "useHistory":
        return obj(
          Object.fromEntries(
            ["push", "replace", "goBack", "go"].map((method) => [
              method,
              nat(method, ([to], at) => {
                this.#goes(to, at.place);
                return UNDEF;
              }),
            ]),
          ),
        );
      case "redirect":
        browser.goTo(first, site.place);
        return unk({ truthy: true });
      case "useParams": {
        const names = [...(address ?? "").matchAll(/:([\w$]+)/g)].map(([, own = ""]) => own);
        const params = obj(
          Object.fromEntries(names.map((own) => [own, unk({ type: "string", truthy: true })])),
          { open: address === null },
        );
        if (address?.includes("*")) params.props.set("*", unk({ type: "string" }));
        return params;
      }
      case "useLocation":
        return obj({
          pathname: prim(text),
          search: unk({ type: "string" }),
          hash: unk({ type: "string" }),
          state: unk(),
          key: unk({ type: "string" }),
        });
      case "useSearchParams": {
        const params = obj(
          {
            get: nat("get", () => join(NULL, unk({ type: "string" }))),
            getAll: nat("getAll", () => arr([], true)),
            has: nat("has", () => unk({ type: "boolean" })),
          },
          { open: true },
        );
        return arr([params, nat("setSearchParams", () => UNDEF)]);
      }
      case "matchPath": {
        const pattern = first.k === "obj" ? (first.props.get("path") ?? UNDEF) : first;
        const from = second && isStr(second) ? second.v : HOLE;
        if (!isStr(pattern)) return unk();
        const match = matchRoute(pattern.v, from);
        if (match === false) return NULL;
        const params = Object.fromEntries(
          [...pattern.v.matchAll(/:([\w$]+)/g)].map(([, own = ""]) => [
            own,
            unk({ type: "string", truthy: true }),
          ]),
        );
        const found = obj({ params: obj(params), pathname: prim(from) });
        return match === true ? found : join(NULL, found);
      }
      case "useMatch":
        return unk();
      case "useOutlet":
        return obj({}, { tag: "outlet" });
      case "useOutletContext":
        return this.instance?.contexts.get("outlet") ?? unk();
      case "useLoaderData":
      case "useRouteLoaderData":
      case "useActionData":
      case "useRouteError":
        return unk();
      case "useBlocker":
      case "useNavigation":
        return unk({ truthy: true });
      default:
        return undefined;
    }
  }

  /** An effect that sends the visitor to another page. */
  leaving: ((to: Val, place: Spot, control: readonly Control[]) => void) | null = null;
  #goes(to: Val = UNDEF, place: Spot): void {
    const { rendering, instance } = this;
    if (!rendering) {
      this.browser.goTo(to, place);
      this.#leaves(to, place);
      return;
    }
    // `if (!user) return navigate("/login")` while it is shown is a <Navigate>.
    rendering.redirects.push(this.#redirect(to, place, instance));
  }

  #redirect(to: Val, place: Spot, instance: Redirect["instance"]): Redirect {
    const machine = this.#machine;
    return {
      to,
      place,
      instance,
      isCertain: this.#open === 0 && machine.isCertain,
      control: machine.frames.flatMap(({ control }) => [...control]),
    };
  }

  #moves(to: Val = UNDEF, place: Spot): void {
    const { rendering, instance } = this;
    if (rendering) rendering.moves.push(this.#redirect(to, place, instance));
    else this.#leaves(to, place);
  }

  #leaves(to: Val, place: Spot): void {
    this.leaving?.(
      to,
      place,
      this.#machine.frames.flatMap(({ control }) => [...control]),
    );
  }

  /* ----------------------------------------------------------- Rendering */

  render(elem: Val, page: Page): Rendering {
    const rendering: Rendering = {
      page,
      instances: [],
      triggers: [],
      texts: [],
      redirects: [],
      moves: [],
      listers: [],
      found: [],
      isCut: false,
      toasters: new Set(),
      broken: [],
      needs: [],
      hasDoubt: false,
      isSending: false,
      hasUnknown: false,
      given: new Map(),
    };
    const before = this.rendering;
    this.rendering = rendering;
    this.#open = 0;
    this.#count = 0;
    try {
      this.#render(elem, {
        parent: null,
        contexts: new Map(),
        outlet: null,
        id: "",
        form: null,
        depth: 0,
      });
    } finally {
      this.rendering = before;
    }
    return rendering;
  }

  #render(value: Val | undefined, around: Around): void {
    const { rendering } = this;
    if (!value || !rendering) return;
    this.#count += 1;
    if (around.depth > MAX_DEPTH || this.#count > MAX_PARTS) {
      rendering.isCut = true;
      return;
    }

    switch (value.k) {
      case "any": {
        this.#open += 1;
        for (const one of value.options) this.#render(one, around);
        this.#open -= 1;
        return;
      }
      case "arr": {
        const all = itemsOf(value);
        const { items } = all;
        for (const [at, item] of items.slice(0, 60).entries()) {
          const isOpen = !isSure(all, item);
          if (isOpen) this.#open += 1;
          this.#render(item, items.length > 1 ? { ...around, id: `${around.id}.${at}` } : around);
          if (isOpen) this.#open -= 1;
        }
        return;
      }
      case "obj":
        if (value.tag === "child") {
          const inner = value.props.get("value") as Val;
          // One of several messages of the server is still one message.
          if (inner.k === "any" && inner.options.every(isTold)) {
            this.#text(inner, value.data.place as Spot, around);
            return;
          }
          for (const one of optionsOf(inner)) {
            if (one.k === "prim" || one.k === "unk") {
              const isAlone = inner.k !== "any";
              if (!isAlone) this.#open += 1;
              this.#text(one, value.data.place as Spot, around);
              if (!isAlone) this.#open -= 1;
            }
          }
          this.#render(inner, around);
        } else if (value.tag === "outlet") {
          this.#outlet(around);
        } else if (value.tag === "routes") {
          this.#routes(recordsOf(value.data.routes as Val), value.data.place as Spot, around);
        }
        return;
      case "elem":
        this.#element(value, around);
        return;
      default:
    }
  }

  #text(value: Val, place: Spot, { parent }: Around): void {
    if (
      !optionsOf(value).every(isTold) &&
      !(isStr(value) && (isSentence(value.v) || isShortError(value.v)))
    )
      return;
    const from = optionsOf(value)
      .map((one) => (one.k === "prim" || one.k === "unk" ? one.from : undefined))
      .find((one) => one !== undefined);
    this.rendering?.texts.push({
      value,
      place: from ?? place,
      instance: parent,
      open: this.#open,
    });
  }

  #element(elem: Elem, around: Around): void {
    const { type, props } = elem;
    const next: Around = {
      ...around,
      depth: around.depth + 1,
      id: `${around.id}/${elem.place[1]}${elem.key && !elem.key.includes(HOLE) ? `=${elem.key}` : ""}`,
    };

    if (type === null) {
      this.#children(props, next, elem.place);
      return;
    }

    if (typeof type === "string") {
      this.#plain(elem, type, next);
      return;
    }

    const options = optionsOf(type);
    if (options.length > 1) this.#open += 1;
    for (const one of options.slice(0, MAX_TYPES)) this.#typed(elem, one, next);
    if (options.length > 1) this.#open -= 1;
  }

  /** The children, and texts that stand between them. */
  #children(props: Obj, around: Around, place: Spot): void {
    const children = props.props.get("children");
    for (const one of children?.k === "arr"
      ? itemsOf(children).items
      : children
        ? [children]
        : []) {
      if (one.k === "prim" || one.k === "unk") this.#text(one, place, around);
    }
    this.#render(children, around);
  }

  #typed(elem: Elem, type: Val, around: Around): void {
    const { props } = elem;

    switch (type.k) {
      case "fn":
        this.#component(elem, type, around);
        return;
      case "cls":
        this.#classComponent(elem, type, around);
        return;
      case "lib":
        this.#library(elem, type, around);
        return;
      case "obj":
        switch (type.tag) {
          case "provider":
          case "context": {
            const context = (type.tag === "provider" ? type.data.context : type) as Obj;
            const contexts = new Map(around.contexts);
            contexts.set(context.data.key, props.props.get("value") ?? UNDEF);
            this.#children(props, { ...around, contexts }, elem.place);
            return;
          }
          case "consumer": {
            const child = props.props.get("children");
            const inner =
              child?.k === "obj" && child.tag === "child" ? child.props.get("value") : child;
            const context = type.data.context as Obj;
            const value = around.contexts.get(context.data.key) ?? (context.data.initial as Val);
            if (inner) this.#render(this.#calls(inner, [value], elem, around), around);
            return;
          }
          case "memo":
            this.#typed(elem, type.data.inner as Val, around);
            return;
          case "routed":
            this.#typed(this.#routed(elem), type.data.inner as Val, around);
            return;
          case "lazy": {
            const { site } = type.data as { site: Site };
            type.data.inner ??= this.#quietly(() =>
              this.#machine.get(
                this.#machine.settle(this.#machine.call(type.data.load as Val, [], site)),
                "default",
              ),
            );
            this.#typed(elem, type.data.inner as Val, around);
            return;
          }
          default:
            if (
              this.#kits.render(elem, type, (value, contexts) =>
                this.#render(
                  value,
                  contexts
                    ? { ...around, contexts: new Map([...around.contexts, ...contexts]) }
                    : around,
                ),
              )
            )
              return;
        }
        this.#plain(elem, "", around);
        return;
      default:
        if (type.k === "unk" && this.rendering) this.rendering.hasUnknown = true;
        this.#plain(elem, "", around);
    }
  }

  /** Runs something while the page is rendered; an error in it does not stop the rest. */
  #quietly(run: () => Val): Val {
    return this.#machine.guard(run).value ?? NULL;
  }

  /** `children(value)`, `renderItem={…}`: what the function gives is shown here. */
  #calls(fn: Val, args: Val[], elem: Pick<Elem, "owner" | "place">, around: Around): Val {
    const before = { owner: this.#machine.owner, around: this.#around };
    this.#machine.owner = (elem.owner as Instance | null) ?? around.parent;
    this.#around = around;
    try {
      return this.#quietly(() =>
        this.#machine.call(fn, args, { place: elem.place, name: "", code: [0] }),
      );
    } finally {
      this.#machine.owner = before.owner;
      this.#around = before.around;
    }
  }

  #begin(elem: Elem, fn: Fn, around: Around): Instance | null {
    const name = Machine.nameOf(fn);
    let same = 0;
    for (let at = around.parent; at; at = at.parent) if (at.fn.code === fn.code) same += 1;
    if (same >= MAX_SAME) return null;
    const { rendering } = this;
    const node: StepNode = {
      id: -1,
      kind: "component",
      name,
      place: Machine.placeOf(fn),
      at: elem.place,
      parent: null,
      fields: new Set(),
      sometimes: false,
      keep: true,
    };
    const shown = rendering?.page.shown;
    const isPage =
      shown !== null &&
      shown !== undefined &&
      (shown.isGiven === true || shown.place.join() === elem.place.join()) &&
      typesOf(shown).some((one) => one.k === "fn" && one.code === fn.code);
    const instance: Instance = {
      id: `${around.id}:${name}`,
      fn,
      elem,
      parent: around.parent,
      node,
      contexts: around.contexts,
      isPage,
      open: this.#open,
    };
    rendering?.instances.push(instance);
    return instance;
  }

  #component(elem: Elem, fn: Fn, around: Around): void {
    const instance = this.#begin(elem, fn, around);
    if (!instance) return;
    const machine = this.#machine;
    const before = { owner: machine.owner, around: this.#around, watching: machine.watching };
    machine.owner = instance;
    machine.watching = true;
    this.#around = around;
    let result: Val;

    try {
      const node = instance.node as StepNode;
      const site: Site = { place: elem.place, name: node.name, code: [0] };
      const args = [withDefaults(elem.props, fn), elem.props.props.get("ref") ?? UNDEF];
      const { value, errors } = machine.guard(() => machine.component(fn, args, site, node));
      if (errors.length > 0 && this.rendering) this.rendering.hasDoubt = true;
      if (value === null && errors.length > 0) {
        this.rendering?.broken.push({ id: instance.id, isCertain: this.#open === 0 });
      }
      result = value ?? NULL;
      // A component of the server, or one that waits.
      if (result.k === "prom") result = result.value ?? NULL;
    } finally {
      machine.owner = before.owner;
      machine.watching = before.watching;
      this.#around = before.around;
    }

    this.#render(result, { ...around, parent: instance, id: instance.id });
  }

  /** `class App extends React.Component` */
  #classComponent(elem: Elem, cls: Cls, around: Around): void {
    const machine = this.#machine;
    const browser = this.browser;
    const method = (name: string) => {
      for (let at: Val | undefined = cls; at?.k === "cls"; at = at.parent) {
        const code = (at.code[5] as [unknown, unknown, number][]).find(([key]) => key === name);
        if (code) return code[1] as Fn["code"];
      }
      return undefined;
    };
    const code = method("render");
    if (!code) {
      this.#plain(elem, "", around);
      return;
    }
    const fn: Fn = {
      k: "fn",
      code: [code[0], cls.code[1], cls.code[2], cls.name, code[4], code[5], code[6]],
      path: cls.path,
      scope: cls.scope,
      self: undefined,
      home: cls,
      props: new Map(),
    };
    const instance = this.#begin(elem, fn, around);
    if (!instance) return;
    const before = { owner: machine.owner, watching: machine.watching };
    machine.owner = instance;
    machine.watching = true;
    let result: Val = NULL;

    try {
      const node = instance.node as StepNode;
      const site: Site = { place: elem.place, name: cls.name, code: [0] };
      machine.apart(node, () => {
        const self = this.#quietly(() => machine.make(cls, [elem.props], site));
        if (self.k !== "obj") return;
        self.props.set("props", elem.props);
        const cell = browser.cell(
          `${instance.id}>state`,
          () => self.props.get("state") ?? obj({}, { open: true }),
          "state",
          instance,
        );
        self.props.set("state", browser.read(cell));
        self.props.set(
          "setState",
          nat("setState", ([next = UNDEF, done], at) => {
            const now = browser.read(cell);
            const part = isCallable(next) ? machine.call(next, [now, elem.props], at) : next;
            if (part.k !== "obj") return UNDEF;
            const all = now.k === "obj" ? now : obj({}, { open: true });
            const props = new Map([...all.props, ...part.props]);
            browser.change(cell, { ...all, props }, at, [...part.props.keys()]);
            if (done && isCallable(done)) machine.call(done, [], at);
            return UNDEF;
          }),
        );
        const mount = method("componentDidMount");
        if (mount) {
          const place: Spot = [cls.path, mount[1] as number, mount[2] as number];
          this.effect(
            machine.get(self, "componentDidMount"),
            arr([]),
            { ...site, place },
            `${instance.id}>mount`,
          );
        }
        result = this.#quietly(() => machine.call(machine.get(self, "render"), [], site, self));
      });
    } finally {
      machine.owner = before.owner;
      machine.watching = before.watching;
    }

    this.#render(result, { ...around, parent: instance, id: instance.id });
  }

  /** An element of HTML, or of a package that nothing is known about. */
  #plain(elem: Elem, tag: string, around: Around, called = tag): void {
    const { browser } = this;
    const { props, attrs } = elem;
    const isOwn = tag !== "";
    const isForm = tag === "form" || /(^|\.)[Ff]orm$/.test(tag);
    const form: FormOf = { names: new Set(), asked: [], open: this.#open };
    const inner = isForm ? { ...around, form } : around;
    const name = props.props.get("name");

    if (around.form && name && isStr(name) && /^[\w.-]{1,100}$/.test(name.v)) {
      around.form.names.add(name.v);
    }
    // An input that is only there sometimes does not keep the others from being sent.
    if (isOwn && around.form?.open === this.#open) around.form.asked.push(...askedBy(tag, props));

    for (const [key, value] of props.props) {
      const place = attrs.get(key) ?? elem.place;
      if (key === "children" || key === "key") continue;

      if (key === "ref") {
        for (const one of optionsOf(value)) {
          if (one.k === "obj" && one.tag === "ref") {
            one.props.set("current", unk({ truthy: true, type: "object" }));
          }
        }
        continue;
      }

      const isCallback = optionsOf(value).some((one) => isCallable(one) && !isQuiet(one));
      if (isHandlerName(key) || (key === "action" && isForm && isCallback)) {
        if (isCallback) {
          const owner = elem.owner as Instance | null | undefined;
          const asked = tag === "form" && !props.props.has("noValidate") ? form.asked : [];
          const chosen =
            chosenIn(called, props) ?? (isTidy(tag, props) ? browser.typed(true) : undefined);
          const names = inner.form?.names ?? null;
          this.handler(value, key, tag, place, around, names, owner, chosen, asked);
        }
        continue;
      }

      const isGiven = isOwn
        ? SHOWS.test(key) || (key === "value" && props.props.has("readOnly"))
        : value.k !== "fn" && !OF_INPUTS.test(key);
      if (isGiven && this.rendering) {
        const at = `${elem.place.join(":")}>${key}`;
        const { given } = this.rendering;
        const known = given.get(at);
        if (known) known.push(snapshot(value));
        else given.set(at, [snapshot(value)]);
      }
      if (isOwn) continue;
      // Parts of the page that a package shows: `icon={<Star />}`, `renderItem={…}`
      if (isCallback && /^(render|component|children|item|header|footer|cell)/i.test(key)) {
        this.#render(this.#calls(value, [unk({ truthy: true }), unk()], elem, around), around);
      } else if (hasElement(value)) {
        this.#render(value.k === "obj" ? arr([...value.props.values()]) : value, around);
      }
    }

    const children = props.props.get("children");
    const child =
      children?.k === "obj" && children.tag === "child" ? children.props.get("value") : children;
    if (!isOwn && child && isCallable(child)) {
      this.#render(this.#calls(child, [unk({ truthy: true }), unk()], elem, around), around);
      return;
    }
    this.#children(props, inner, elem.place);
  }

  handler(
    value: Val,
    name: string,
    tag: string,
    place: Spot,
    around: Pick<Around, "parent" | "id">,
    form: ReadonlySet<string> | null,
    owner?: Instance | null,
    chosen?: Val,
    asked: readonly Asked[] = [],
  ): void {
    const { rendering, browser } = this;
    // `<Frame><form onSubmit={send}>`: the form belongs to the one who wrote it down.
    let instance = around.parent;
    for (let at = instance; at && owner; at = at.parent) if (at.id === owner.id) instance = at;
    if (!rendering || !instance) return;
    const key = `${instance.id}>${place.join(":")}>${name}`;
    if (rendering.triggers.filter((one) => one.key === key).length >= MAX_SAME_HANDLERS) return;
    const trigger = triggerOf(name, tag);
    rendering.triggers.push({
      start: { trigger, place, instance, node: instance.node },
      key,
      run: () => {
        const site: Site = { place, name: "", code: [0] };
        const before = browser.asked;
        browser.asked = trigger === "submit" ? asked : [];
        try {
          return this.#machine.call(value, [browser.event(form, chosen), unk()], site);
        } finally {
          browser.asked = before;
        }
      },
      deps: undefined,
      isEffect: false,
      isForm: trigger === "submit",
      open: this.#open,
    });
  }

  /* ---------------------------------------------------- Parts of packages */

  #library(elem: Elem, type: Lib, around: Around): void {
    const { pkg, chain } = type;
    const { props } = elem;
    const last = chain.at(-1) ?? "";
    if (isToaster(pkg, last)) this.rendering?.toasters.add(pkg);

    if (pkg === "react") {
      // The page itself, not what is shown while it loads.
      this.#children(props, around, elem.place);
      return;
    }

    if (/^react-router(-dom|-native)?(\/dom)?$/.test(pkg)) {
      switch (last) {
        case "Routes":
        case "Switch":
          this.#routes(recordsOf(props.props.get("children")), elem.place, around, elem);
          return;
        case "Route":
          // Without a list around it, as in older apps: every route stands for itself.
          this.#loneRoute(elem, around);
          return;
        case "RouterProvider": {
          const router = props.props.get("router");
          if (router?.k === "obj" && router.tag === "router") {
            this.#routes(
              recordsOf(router.data.routes as Val),
              router.data.place as Spot,
              around,
              elem,
            );
          }
          return;
        }
        case "Outlet": {
          const value = props.props.get("context");
          const contexts = value
            ? new Map([...around.contexts, ["outlet", value]])
            : around.contexts;
          this.#outlet({ ...around, contexts });
          return;
        }
        case "Navigate":
        case "Redirect":
          this.rendering?.redirects.push({
            to: props.props.get("to") ?? UNDEF,
            place: elem.place,
            instance: around.parent,
            isCertain: this.#open === 0,
            control: (props.data?.control as Control[] | undefined) ?? [],
          });
          return;
        case "Link":
        case "NavLink":
          this.#plain(elem, "a", around);
          return;
        case "Form":
          this.#plain(elem, "form", around);
          return;
        default:
          this.#children(props, around, elem.place);
          return;
      }
    }

    const isDone = this.#kits.render(elem, type, (value, contexts) =>
      this.#render(
        value,
        contexts ? { ...around, contexts: new Map([...around.contexts, ...contexts]) } : around,
      ),
    );
    if (isDone) return;
    // `motion.form` is a form.
    const isKnown = /^(form|input|select|textarea|a|button)$/.test(last);
    this.#plain(elem, isKnown ? last : "", around, last);
  }

  #outlet(around: Around): void {
    const { outlet } = around;
    if (!outlet) return;
    const at = outlet.records.findIndex((one, index) => index > outlet.at && one.elem !== null);
    if (at === -1) return;
    const record = outlet.records[at] as RouteRecord;
    this.#route(record, { ...around, outlet: { ...outlet, at } });
  }

  #loneRoute(elem: Elem, around: Around): void {
    const records = recordsOf(elem);
    const [only, more] = records;
    // `const PrivateRoute = ({ component: Page, ...rest }) => <Route {...rest} render={…} />`:
    // the list has chosen this page already.
    const isChosen =
      only !== undefined &&
      more === undefined &&
      only.elem !== null &&
      around.outlet !== null &&
      joinRoute("", [only]) === around.outlet.path;
    if (isChosen) this.#route(only, around);
    else this.#routes(records, elem.place, around, elem);
  }

  #route(record: RouteRecord, around: Around): void {
    const inner = { ...around, id: `${around.id}~${record.path}` };
    this.#render(this.#shownAt(record.elem as Val, record.place, inner), inner);
  }

  /** `<Route render={(props) => <Orders {...props} />} />`, `<Route component={Orders} />` */
  #shownAt(shown: Val, place: Spot | null, around: Around): Val {
    if (shown.k === "elem" && shown.isRouted) return this.#routed(shown);
    if (!isCallable(shown)) return shown;
    const at = place ?? NOWHERE;
    const props = obj(Object.fromEntries(this.#routeProps(at)));
    return this.#calls(shown, [props], { owner: around.parent, place: at }, around);
  }

  /** What older apps get from `<Route component={…} />` and `withRouter(…)`. */
  #routeProps(place: Spot): [string, Val][] {
    const site: Site = { place, name: "", code: [0] };
    const call = (name: string) => this.#routerCall(name, [], site) ?? unk();
    const match = obj({ params: call("useParams") }, { open: true });
    return [
      ["match", match],
      ["location", call("useLocation")],
      ["history", call("useHistory")],
    ];
  }

  #routed(elem: Elem): Elem {
    const props = new Map([...this.#routeProps(elem.place), ...elem.props.props]);
    return { ...elem, props: { ...elem.props, props } };
  }

  /** A list of routes. The page that is rendered has chosen one of them. */
  #routes(records: readonly RouteRecord[], place: Spot, around: Around, elem?: Elem): void {
    const { rendering } = this;
    if (!rendering) return;
    const { page } = rendering;
    const list = `${place.join(":")}@${around.outlet?.path ?? ""}`;
    const lister = (elem?.owner as Instance | null | undefined) ?? around.parent;
    if (lister && !rendering.listers.includes(lister)) rendering.listers.push(lister);
    const chosen = page.chain.find((one) => one.list === list);

    if (chosen) {
      const outlet = {
        list,
        records: chosen.records,
        at: -1,
        path: fullPath(around, chosen.records),
      };
      this.#outlet({ ...around, outlet });
      return;
    }

    const base = around.outlet ? around.outlet.path.replace(/\/?\*$/, "") : "";
    const isInside = page.chain.length === 0 || around.outlet !== null;
    const leaves = leavesOf(records, []);

    if (isInside && page.chain.length < 4) {
      for (const chain of leaves.slice(0, 500)) {
        const path = joinRoute(base, chain);
        const last = chain.findLast((one) => one.elem !== null);
        const own = last?.elem ? this.#shownAt(last.elem, last.place, around) : null;
        rendering.found.push({
          path,
          chain: [...page.chain, { list, records: chain }],
          shown: own ? shownBy(own) : null,
          place: page.chain[0] ? page.place : place,
        });
      }
      return;
    }

    // Another list next to the first one, for example in the header.
    const same = leaves.find((chain) => joinRoute(base, chain) === page.path);
    if (same) {
      this.#outlet({ ...around, outlet: { list, records: same, at: -1, path: page.path } });
    }
  }

  get path(): string {
    return this.#path;
  }

  /** Loads a component that was given as `() => import(…)`. */
  loaded(load: Val, site: Site): Val {
    return obj({}, { tag: "lazy", data: { load, site } });
  }
}

const fullPath = (around: Around, chain: readonly RouteRecord[]) =>
  joinRoute(around.outlet ? around.outlet.path.replace(/\/?\*$/, "") : "", chain);

export const isRouterPart = (value: Lib, name: string) =>
  /^react-router(-dom|-native)?(\/dom)?$/.test(value.pkg) && value.chain.at(-1) === name;

/** Every way from the top of the list to a page. */
function leavesOf(
  records: readonly RouteRecord[],
  before: readonly RouteRecord[],
): (readonly RouteRecord[])[] {
  return records.flatMap((one) => {
    const chain = [...before, one];
    return one.children.length > 0 ? leavesOf(one.children, chain) : one.elem ? [chain] : [];
  });
}

/** The functions behind the type of an element. */
export function typesOf(elem: Elem): Val[] {
  const inner = (type: Val): Val[] =>
    type.k === "any"
      ? type.options.flatMap(inner)
      : type.k === "obj" && WRAPPED.has(type.tag ?? "") && type.data.inner
        ? inner(type.data.inner as Val)
        : [type];
  return elem.type === null || typeof elem.type === "string" ? [] : inner(elem.type);
}

/** `Orders.defaultProps = { showActions: true }` */
function withDefaults(props: Obj, fn: Fn): Obj {
  const defaults = fn.props.get("defaultProps");
  if (defaults?.k !== "obj") return props;
  const missing = [...defaults.props].filter(([name]) => !props.props.has(name));
  return missing.length === 0 ? props : { ...props, props: new Map([...missing, ...props.props]) };
}

/** The page inside of guards and frames: `<RequireLogin><Orders /></RequireLogin>`. */
export function shownBy(value: Val, depth = 0): Elem | null {
  if (value.k === "any") {
    const found = value.options.flatMap((one) => shownBy(one, depth) ?? []);
    return found.find((one) => !isLeaving(one)) ?? found[0] ?? null;
  }
  if (value.k === "obj" && value.tag === "child")
    return shownBy(value.props.get("value") as Val, depth);
  if (value.k === "arr") {
    const found = itemsOf(value).items.flatMap((one) => shownBy(one, depth) ?? []);
    return found.length === 1 ? (found[0] as Elem) : null;
  }
  if (value.k !== "elem") return null;
  if (depth > 6 || isLeaving(value)) return value;
  const children = value.props.props.get("children");
  const inside = children ? shownBy(children, depth + 1) : null;
  if (inside && (inside.type === null || typeof inside.type !== "string")) return inside;
  for (const name of ["element", "component", "Component"]) {
    const given = value.props.props.get(name);
    if (given?.k === "elem") return shownBy(given, depth + 1);
    if (given?.k === "fn" || (given?.k === "obj" && WRAPPED.has(given.tag ?? ""))) {
      return { ...value, type: given, isGiven: true };
    }
  }
  // `<div><Orders /></div>`
  return value.type === null || typeof value.type === "string" ? null : value;
}

/** Functions of a package that only keep what was typed. */
/**
 * What somebody can choose at `<select>` or a button with a value. Undefined: anything, or the
 * code does not say it.
 */
function chosenIn(tag: string, props: Obj): Val | undefined {
  const isText = (value: Val | undefined): value is Prim =>
    value?.k === "prim" && !String(value.v).includes(HOLE);
  const value = props.props.get("value");
  if (tag === "button" || (tag === "input" && isPicked(props.props.get("type")))) {
    return isText(value) ? prim(String(value.v)) : undefined;
  }
  // `<Form.Control as="select">`
  const as = props.props.get("as");
  if (!/select$/i.test(tag) && !(as && isStr(as) && as.v === "select")) return undefined;
  const found: Val[] = [];
  /** False: there can be others. */
  const visit = (one: Val | undefined, depth: number): boolean => {
    if (!one || one.k === "prim") return true;
    if (depth > 8) return false;
    // `<select>{children}</select>`, `<select>{options.map(…)}</select>`
    if (one.k === "obj" && one.tag === "child") return visit(one.props.get("value"), depth + 1);
    if (one.k === "any") return one.options.map((own) => visit(own, depth + 1)).every(Boolean);
    if (one.k === "arr") {
      const { items, open } = itemsOf(one);
      return items.map((own) => visit(own, depth + 1)).every(Boolean) && !open;
    }
    if (one.k !== "elem") return false;
    const { type } = one;
    // `<MenuItem value="top">` of a package
    const isItem = typeof type !== "string" && type?.k === "lib" && one.props.props.has("value");
    if (type !== null && typeof type !== "string" && type.k !== "lib") return false;
    const children = one.props.props.get("children");
    if (type !== "option" && !isItem) return visit(children, depth + 1);
    const own = one.props.props.get("value") ?? children;
    if (one.props.open || !isText(own)) return false;
    found.push(prim(String(own.v)));
    return true;
  };
  const isAll = visit(props.props.get("children"), 0);
  if (found.length === 0) return undefined;
  return isAll ? join(...found) : join(...found, unk({ type: "string", part: "event" }));
}

/** `<input name="email" value={email} required>`: the browser does not send the form without it. */
function askedBy(tag: string, { props }: Obj): Asked[] {
  const isOn = truth(props.get("required") ?? UNDEF) === true;
  const type = props.get("type");
  const kind = type === undefined ? "" : isStr(type) ? type.v : "?";
  if (!isOn || !/^(input|textarea|select)$/.test(tag)) return [];
  if (/^(checkbox|radio|file|\?)$/.test(kind) || props.has("disabled") || props.has("readOnly"))
    return [];
  const names = ["name", "id"].flatMap((key) => {
    const name = props.get(key);
    return name && isStr(name) && !name.v.includes(HOLE) ? [name.v] : [];
  });
  return [{ names, value: props.get("value") }];
}

/** The browser itself takes the spaces away from these. */
const isTidy = (tag: string, { props }: Obj): boolean => {
  const type = props.get("type");
  return (
    tag === "input" &&
    type !== undefined &&
    isStr(type) &&
    /^(email|url|number|date|time|month|week|datetime-local|color|range)$/.test(type.v)
  );
};

const isPicked = (type: Val | undefined) =>
  type !== undefined && isStr(type) && /^(radio|checkbox|button|submit)$/.test(type.v);

const isQuiet = (value: Val) => value.k === "nat" && value.tag === "quiet";

const isLeaving = (elem: Elem) =>
  typesOf(elem).some((one) => one.k === "lib" && isRouterPart(one, "Navigate"));

function hasElement(value: Val, depth = 0): boolean {
  if (value.k === "elem") return true;
  if (value.k === "any") return value.options.some((one) => hasElement(one, depth));
  if (depth > 1) return false;
  if (value.k === "arr") return itemsOf(value).items.some((one) => hasElement(one, depth + 1));
  return (
    value.k === "obj" &&
    value.tag === undefined &&
    [...value.props.values()].some((one) => hasElement(one, depth + 1))
  );
}
