import { type Code, K } from "./code.js";
import type {
  EndingFact,
  GapCode,
  LockFact,
  ModelFact,
  RouteFact,
  Spot,
  StepFact,
} from "./facts.js";
import { asJson } from "./json.js";
import { modelKey, routeKey } from "./keys.js";
import { type Host, type Machine, Machine as Tracer, sourceName } from "./machine.js";
import {
  isDirectStep,
  isModelWork,
  isQuietCall,
  isSetup,
  kindOf,
  makesClient,
  makesMiddleware,
} from "./packages.js";
import {
  type Rules,
  type Shape,
  canBeFalse,
  nextRule,
  nextShape,
  passes,
  proofOf,
  proofOfShape,
  provesTest,
  rulesFor,
} from "./rules.js";
import { statusCall, statusConstant } from "./status.js";
import { isRoleField, isRoleName, roleOfFlag, textAllowed } from "./texts.js";
import {
  type Control,
  type Fn,
  type Lib,
  type List,
  type Nat,
  type Obj,
  type Prim,
  type Proof,
  type Site,
  type StepNode,
  type Thrown,
  type Unk,
  type Val,
  type Where,
  FALSE,
  HOLE,
  NO_BODY,
  NOTHING,
  NULL,
  PAGE,
  TRUE,
  UNDEF,
  arr,
  holdsNobody,
  isCallable,
  isCredential,
  isNullish,
  isNum,
  isStr,
  itemsOf,
  join,
  lib,
  list,
  nat,
  noteOf,
  obj,
  optionsOf,
  prim,
  prom,
  snapshot,
  stepsOf,
  tidy,
  truth,
  unk,
} from "./values.js";

/** What Express, Mongoose and the usual packages of a server mean for a request. */

const METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);
/** Packages that look at tokens of a login. */
const TOKENS = new Set(["jsonwebtoken", "jose", "firebase-admin", "google-auth-library"]);
const ROUTE_STEPS = 400_000;
const MAX_ROUTES = 2_000;
const MAX_MESSAGES = 10;
/** Names in one `populate()`. */
const MAX_POPULATED = 20;
const MAX_FIELDS = 40;
/** An address where somebody logs in: "/login?next=…", "https://example.com/auth/sign-in". */
const LOGIN_ADDRESS = /(^|[/_-])(log[-_]?in|sign[-_]?in|auth|authenticate)([/_.?#-]|$)/i;
/** The pages for people who have no login yet. `/events/:id/register` is not one. */
/** A token in there proves who got a mail, or is only looked at: nobody has to be logged in. */
const LINK_ADDRESS = /verif|reset|confirm|activat|refresh|invit|forgot|check-?auth|check-?token/i;
const ENTRY_ADDRESS = /^[^:]*\/(log[-_]?in|sign[-_]?(in|up)|register)\/?$/i;
/** `/auth/google/callback`, but not `/auth/profile`. */
const PROVIDER_ADDRESS =
  /\/auth(enticate)?(\/(google|github|facebook|twitter|linkedin|apple|microsoft|discord))?(\/(callback|redirect))?\/?$/i;
const LOGOUT_ADDRESS = /\/(log[-_]?(out|off)|sign[-_]?out)\/?$/i;
/** Ways of Passport that are the login itself. They ask for none that somebody already has. */
const SIGN_IN =
  /^(local|google|github|facebook|twitter|linkedin|apple|microsoft|discord|saml|openidconnect)(-(log-?in|sign-?in|sign-?up|register|oauth\d*))?$/i;
/** Where `res.location("/login")` is kept. No name that a project can use. */
const NONE: ReadonlySet<EndingFact> = new Set();
/** The same way out of the same route. */
const placeOf = ({ status, place, handler, messages }: EndingFact) =>
  JSON.stringify([status, place, handler, messages]);
const MOVED = " to";
/** What changes the head of an answer and gives the answer back. */
const CHAINED =
  "cookie clearCookie set header setHeader append type contentType vary links attachment".split(
    " ",
  );
/** They say nothing about who is asking. `x-forwarded-proto` is asked before HTTPS. */
const PLAIN_HEADERS = [
  "host",
  "x-forwarded-proto",
  "x-forwarded-host",
  "user-agent",
  "referer",
  "origin",
  "accept",
  "accept-language",
];
const isLocal = (name: Val) => isStr(name) && /^local/i.test(name.v);
/** What a session says about who it belongs to. A cart or a language says nothing about that. */
const WHO = /user|log|auth|admin|account|member|token|uid|passport|role|mail|name|customer|^id$/i;

interface Registration {
  kind: "use" | "route";
  method: string;
  paths: string[];
  handlers: readonly Handler[];
  place: Spot;
}
interface Handler {
  value: Val;
  at: Spot;
  /** What it is called where it is registered, if nothing else is known about it. */
  name?: string;
  /** Where the router is mounted that it was given to. */
  prefix?: string;
}
interface FoundRoute {
  method: string;
  path: string;
  before: Handler[];
  handlers: Handler[];
  errors: Handler[];
  place: Spot;
  isDirect: boolean;
}
interface Answer {
  status: Val;
  body: Val | null;
  /** What the website gets if the code gives no body. */
  instead: Val;
  /** Where it sends the browser; null if it stays. */
  to: Val | null;
  where: Where;
  via: { thrown: Thrown; handler: Spot | null } | null;
}
export interface ModelInfo {
  name: string;
  place: Spot;
  fields: string[];
  unique: string[][];
  schema: Obj | null;
}

export class Backend implements Host {
  readonly apps: Obj[] = [];
  readonly models = new Map<string, ModelInfo>();
  /** What each answer contains, for the browser that gets it. Never leaves the scanner. */
  readonly bodies = new Map<EndingFact, Val>();
  /** Something was registered that could not be followed, so routes may be missing. */
  hasUnknownRoutes = false;
  #machine!: Machine;
  #answers: Answer[] = [];
  #thrown: Thrown[] = [];
  #via: Answer["via"] = null;
  #next: (() => void) | null = null;
  #res: Val | null = null;
  /** The answer of the request that is followed now, also of somebody without a login. */
  #reply: Obj | null = null;
  #req: Val | null = null;

  constructor(
    /** Express 5 and express-async-errors wait for handlers and pass on what they throw. */
    readonly catchesAsync: boolean,
  ) {}

  start(machine: Machine): void {
    this.#machine = machine;
    machine.adopt = (fn, [req, res], { node, fn: outer }) => {
      if (node?.kind !== "check" && node?.kind !== "controller") return false;
      if (outer?.k !== "fn" || res === undefined || res !== this.#res || req !== this.#req) {
        return false;
      }
      // `(req, res) => users.create(req, res)`, or a wrapper that was given the real function.
      if (node.name === "") return true;
      return (
        outer.alias?.isMade === true &&
        [...(outer.scope.vars.values() ?? [])].some(
          (value) => value === fn || (value.k === "fn" && value.code === fn.code),
        )
      );
    };
  }

  /* ---------------------------------------------------------- Properties */

  get(value: Lib | Obj, name: string, machine: Machine): Val | undefined {
    if (value.k === "lib") return this.#libGet(value, name, machine);

    switch (value.tag) {
      case "req":
        // No check of the project puts it there, and none that nobody knows has run.
        return value.props.has(HOLE) || this.isPutInRequest(name)
          ? undefined
          : { ...UNDEF, isMissing: true };
      case "router":
        return this.#routerGet(value, name);
      case "model":
        return this.#modelGet(value, name, machine);
      case "doc":
        return this.#docGet(value, name, machine);
      case "schema":
        return [
          "pre",
          "post",
          "index",
          "plugin",
          "virtual",
          "set",
          "add",
          "path",
          "method",
          "static",
        ].includes(name)
          ? this.#schemaMethod(value, name)
          : undefined;
      case "session":
        return ["regenerate", "destroy", "save", "reload"].includes(name)
          ? nat(name, ([fn], site) => this.#callback("library", site, fn, machine))
          : // Every visitor has a session. It says nothing about who they are.
            name === "id" || name === "cookie"
            ? unk({ auth: true, truthy: true, nobody: machine.isVisitor || undefined })
            : this.#ofSession(name, machine);
      default:
        return undefined;
    }
  }

  #ofSession(name: string, machine: Machine): Val {
    if (!machine.isVisitor) return unk({ auth: true });
    if (!WHO.test(name)) this.#asksOther = true;
    return { ...UNDEF, nobody: true };
  }

  set(value: Lib | Obj): boolean {
    return value.k === "lib";
  }

  #libGet(value: Lib, name: string, machine: Machine): Val | undefined {
    const [root] = value.chain;

    if (value.pkg === "") {
      if (root === "process" && value.chain.length === 1) {
        if (name === "env") return obj({}, { open: true, notes: { part: "env" }, site: "env" });
        if (name === "exit") return nat(name, () => machine.stop());
        if (name === "nextTick")
          return nat(name, ([fn], site) => machine.call(fn ?? UNDEF, [], site));
        return name === "cwd" ? nat(name, () => prim(HOLE)) : undefined;
      }
      return undefined;
    }

    if (value.pending && (name === "then" || name === "catch" || name === "finally")) {
      const settled = this.settle(value, machine);
      return machine.builtin(settled.k === "prom" ? settled : prom(settled), name);
    }

    const status = statusConstant(value.pkg, value.chain, name);
    if (status) return status;
    if (value.pkg === "mongoose" && root === "models") return UNDEF;
    if (value.pkg === "mongoose" && name === "readyState") return unk({ type: "number" });
    return undefined;
  }

  /* --------------------------------------------------------------- Calls */

  call(value: Lib, args: Val[], site: Site, machine: Machine): Val | undefined {
    const { pkg, chain } = value;
    const last = chain.at(-1) ?? "";

    const status = statusCall(pkg, last, args);
    if (status) return status;
    switch (pkg) {
      case "":
        return this.#globalCall(value, args, site, machine);
      case "express":
        if (chain.length === 0) return this.#router(true, site);
        if (last === "Router") return this.#router(false, site);
        return lib(pkg, [...chain, "()"]);
      case "mongoose":
        return this.#mongoose(last, args, site, machine);
      case "mongodb":
        if (last === "collection" && args[0]) return this.#collection(args[0], site);
        return lib(pkg, chain);
      case "express-rate-limit":
        return this.#limiter(args[0], site, machine);
      case "express-async-handler":
        return args[0]?.k === "fn"
          ? { ...args[0], props: new Map([["isSafe", TRUE as Val]]) }
          : (args[0] ?? unk());
      case "zod":
      case "joi":
      case "yup":
        return this.#validation(value, last, args, site, machine);
      case "express-validator":
        return this.#checkRequest(value, last, args, site);
      case "validator": {
        const [input] = args;
        if (!input || args.length !== 1 || !/^is[A-Z]/.test(last)) break;
        if (passes(input, last)) return TRUE;
        return unk({
          type: "boolean",
          steps: stepsOf(input),
          ...(input.k === "unk" ? provesTest(input, last) : {}),
        });
      }
      case "util":
        return last === "promisify" ? this.#promisify(args[0], site, machine) : unk();
      case "http-errors":
        return this.#httpError(args, last);
      case "passport":
        return last === "authenticate" ? this.#passport(args, site) : lib(pkg, chain);
      case "http":
      case "https":
        return lib(pkg, chain);
      default:
    }

    // Somebody who is not logged in has no valid token, unless the server has just made it.
    const isMade = TOKENS.has(pkg) && (last === "sign" || (args[0] && noteOf(args[0], "issued")));
    const isToken = TOKENS.has(pkg) && /verif/i.test(last);
    // What somebody types in to log in is no login that they already have.
    const isTyped = this.#isTyping && !args.some((one) => holdsNobody(one));
    if (machine.isVisitor && pkg === "crypto" && /^createH(ash|mac)$/.test(last)) {
      // Only who knows the key can make the second one.
      const wrong = unk({ auth: true, nobody: true, keyed: last === "createHmac" || undefined });
      const update = nat("update", ([text]) => (text && holdsNobody(text) ? wrong : unk()));
      return isTyped ? obj({ update }, { open: true }) : wrong;
    }
    if (pkg === "crypto" && /^createDecipher(iv)?$/.test(last)) return this.#decipher(machine);
    if (
      machine.isVisitor &&
      !isMade &&
      ((isToken && !isTyped) || args.some((one) => holdsNobody(one)))
    ) {
      return this.#refused(pkg, last, args, site, machine);
    }

    const name = site.name === "" ? [pkg, ...chain].join(".") : site.name;
    if (makesMiddleware(pkg)) return lib(pkg, ["()"]);
    const kind = isQuietCall(pkg, name) ? null : kindOf(pkg);
    if (kind === null)
      return isSetup(pkg) && args.length <= 1 && chain.length === 0 ? lib(pkg, ["()"]) : unk();
    if (makesClient(last)) return lib(pkg, chain, { data: value.data });
    const callback = args.findLast((one) => isCallable(one));

    if (callback && !/\.(on|once|addListener|use|pipe)$/.test(name)) {
      return this.#callback(kind, { ...site, name }, callback, machine, pkg);
    }

    if (pkg === "jsonwebtoken" && last === "verify" && args[0]) {
      const field = noteOf(args[0], "field");
      this.#opensToken ||=
        field === undefined
          ? noteOf(args[0], "auth") === true
          : /^body\..*(token|jwt)$/i.test(field);
    }
    if (isDirectStep(pkg, name)) {
      const { result, errors } = this.#step(
        last === "constructEvent" ? "library" : kind,
        { ...site, name },
        machine,
        pkg,
      );
      if (/Sync$/.test(name) || pkg === "jsonwebtoken" || pkg === "stripe") {
        for (const error of errors) machine.mayFail(error);
        return pkg === "jsonwebtoken" && last === "sign" && result.k === "unk"
          ? { ...result, type: "string", truthy: true, issued: machine.isVisitor || undefined }
          : result;
      }
      return prom(result, errors);
    }

    return lib(pkg, chain, { pending: { name, place: site.place }, data: value.data });
  }

  /** A token that the project opens by itself. Nobody knows what it does with a wrong one. */
  #decipher(machine: Machine): Val {
    const update = nat("update", ([text]) => {
      const isCheck = machine.where().some(({ node }) => node?.kind === "check");
      if (isCheck || (text && noteOf(text, "auth"))) this.#isByHand = true;
      return unk();
    });
    return obj({ update }, { open: true });
  }

  /** What a package makes of a token that is missing or wrong. */
  #refused(pkg: string, last: string, args: Val[], site: Site, machine: Machine): Val {
    const callback = args.findLast((one) => isCallable(one));
    const give = (value: Val | null, errors: Thrown[] = []): Val => {
      if (!callback) return prom(value, errors);
      machine.tell(callback, value, errors, site);
      return UNDEF;
    };
    if (/compare|equal/i.test(last) || pkg === "argon2") {
      return /Sync$/.test(last) || pkg === "crypto" ? FALSE : give(FALSE);
    }
    // Nobody checks it: what somebody made up is read, too.
    if (pkg === "jsonwebtoken" && last === "decode") return join(NULL, unk({ auth: true }));
    // A hash of a wrong token is a wrong one, too, and so are headers in another form.
    const isOther = !/verif/i.test(last) && /token|header|cookie/i.test(last);
    if (kindOf(pkg) === null || pkg === "crypto" || isOther) {
      return !isOther && /^(get|find|load|lookup|check|validate|introspect)/i.test(last)
        ? give(NOTHING)
        : unk({ auth: true, nobody: true });
    }
    const error: Thrown = { value: this.#error("library", pkg, []), where: null, steps: [] };

    if (/verif/i.test(last) || pkg === "axios") {
      if (pkg === "jsonwebtoken" && !callback) machine.fail(error);
      return give(null, [error]);
    }
    // Nobody knows if it throws an error, or says that it found nothing.
    return give(NOTHING, [error]);
  }

  /** `promisify(jwt.verify)(token)` is a call to `jwt.verify`. */
  #promisify(target: Val | undefined, { code }: Site, machine: Machine): Val {
    if (target?.k !== "lib") return unk();
    const [written] = code[0] === K.Call ? (code[4] as Code[]) : [];
    const name = written ? sourceName(written) : "";
    return nat("promisify", (args, site) => machine.call(target, args, { ...site, name }));
  }

  make(value: Lib | Obj, args: Val[], site: Site, machine: Machine): Val | undefined {
    if (value.k === "obj") {
      if (value.tag !== "model") return undefined;
      const [first] = args;
      const own = first && optionsOf(first).find((one): one is Obj => one.k === "obj");
      const doc = this.#doc(value.data as ModelInfo, []);
      if (own) doc.props = new Map(own.props);
      doc.notes = undefined;
      return doc;
    }

    const { pkg, chain } = value;

    if (pkg === "") {
      const name = chain[0] ?? "";
      if (/Error$/.test(name)) {
        return obj(
          { message: args[0] ?? prim(""), name: prim(name) },
          { tag: "thrown", data: { name } },
        );
      }
      return undefined;
    }

    if (pkg === "mongoose") {
      if (chain.at(-1) === "Schema") return this.#schema(args);
      return unk({ truthy: true });
    }

    if (pkg === "express" || pkg === "express-rate-limit")
      return this.call(value, args, site, machine);
    return kindOf(pkg) === null ? unk({ truthy: true }) : lib(pkg, chain);
  }

  /** Someone waited for the call: it is a step. */
  settle(value: Lib, machine: Machine): Val {
    const { pending, pkg } = value;
    const kind = kindOf(pkg);
    if (!pending || kind === null) return unk();
    const site: Site = { ...pending, code: [K.Unknown] };
    const { result, errors } = this.#step(kind, site, machine, pkg);
    return prom(result, errors);
  }

  jsx(): Val {
    return unk({ truthy: true });
  }

  #step(
    kind: StepNode["kind"],
    { name, place }: Pick<Site, "name" | "place">,
    machine: Machine,
    pkg: string,
  ): { result: Val; thrown: Thrown; errors: Thrown[]; steps: number[] } {
    const steps = machine.watching ? [machine.step(kind, name, place, null).id] : [];
    const thrown: Thrown = { value: this.#error(kind, pkg, steps), where: null, steps };
    return {
      result: unk({
        steps,
        auth: pkg === "jsonwebtoken" || undefined,
        // It never gives back nothing: a wrong token is an error.
        ...(pkg === "jsonwebtoken" && /verify$/i.test(name)
          ? { truthy: true, claims: this.claims }
          : {}),
      }),
      thrown,
      // Outside of a request nothing is known about when it runs.
      errors: machine.watching ? [thrown] : [],
      steps,
    };
  }

  #error(kind: StepNode["kind"], pkg: string, steps: number[]): Obj {
    const text = () => unk({ type: "string", truthy: true, steps });
    const number = () => unk({ type: "number", steps });
    return obj(
      {
        name: text(),
        message: text(),
        code: text(),
        ...(kind === "outside"
          ? {
              status: number(),
              statusCode: number(),
              http_code: number(),
              response: unk({ steps }),
            }
          : {}),
      },
      { tag: "error", data: { name: "", pkg }, notes: { steps } },
    );
  }

  /** `call(…, (error, result) => …)`: it answers with either of them. */
  #callback(
    kind: StepNode["kind"],
    site: Site,
    fn: Val | undefined,
    machine: Machine,
    pkg = "",
  ): Val {
    const { result, thrown } = this.#step(kind, site, machine, pkg);
    if (!fn || !isCallable(fn)) return prom(result, [thrown]);
    machine.tell(fn, result, [thrown], site);
    return lib(pkg, ["()"]);
  }

  #globalCall(value: Lib, args: Val[], site: Site, machine: Machine): Val | undefined {
    const [root] = value.chain;

    if (root === "console") return UNDEF;
    if (root === "fetch") {
      const { thrown, steps } = this.#step("outside", { ...site, name: "fetch" }, machine, "");
      if (machine.isVisitor && args.some((one) => holdsNobody(one))) {
        const nothing = nat("json", () => prom(NOTHING));
        const refused = { ok: FALSE, status: prim(401), json: nothing, text: nothing };
        return prom(obj(refused, { open: true }), [thrown]);
      }
      const answer = () => nat("json", () => prom(unk({ steps })));
      const response = obj(
        {
          ok: unk({ type: "boolean", steps }),
          status: unk({ type: "number", steps }),
          json: answer(),
          text: answer(),
          arrayBuffer: answer(),
          blob: answer(),
        },
        { open: true, notes: { steps } },
      );
      const error = machine.error("TypeError");
      return prom(response, [{ ...thrown, value: { ...error, notes: { steps } } }]);
    }

    if (root === "setTimeout" || root === "setImmediate" || root === "setInterval") {
      const [fn] = args;
      if (fn && isCallable(fn)) machine.maybe(() => machine.call(fn, [], site));
      return unk({ truthy: true });
    }

    if (root !== undefined && /Error$/.test(root) && value.chain.length === 1) {
      return this.make(value, args, site, machine);
    }

    return undefined;
  }

  /** IDs that are in every token of the project, and names that nothing makes. Set by trace.ts. */
  claims: readonly string[] = [];
  isUnmade: (path: string, name: string) => boolean = () => false;
  isPutInRequest: (name: string) => boolean = () => true;

  /** What `express-validator` has asked about this request so far. */
  #ran: Proof[] = [];

  /** A field that a model keeps as a number or as yes and no can be 0 or `false`. */
  #proofOf(rules: Rules): Proof[] {
    return proofOf(rules, (field) => {
      if (canBeFalse(field)) return true;
      const name = field.slice(field.lastIndexOf(".") + 1);
      return [...this.models.values()].some(({ schema }) => {
        const own = (schema?.data.fields as Map<string, Val> | undefined)?.get(name);
        const type = own?.k === "obj" ? own.props.get("type") : own;
        const made = type?.k === "nat" ? type.name : type?.k === "lib" ? type.chain.at(-1) : "";
        return made === "Number" || made === "Boolean";
      });
    });
  }

  /** `body("email").isEmail()`, and the question what came out of it. */
  #checkRequest(value: Lib, last: string, args: Val[], site: Site): Val {
    const { pkg, chain } = value;
    if (last === "validationResult") return unk({ truthy: true, outcome: [...this.#ran] });
    if (last === "matchedData") return unk({ truthy: true, part: "body", field: "body" });
    const before = (value.data as { rules?: Rules[] } | undefined)?.rules;

    if (before) {
      if (last === "run") {
        const proofs = before.flatMap((one) => this.#proofOf(one));
        this.#ran.push(...proofs);
        return prom(unk({ truthy: true, outcome: proofs }));
      }
      return lib(pkg, chain, { data: { rules: before.map((one) => nextRule(one, last, args)) } });
    }
    if (last === "checkSchema" && args[0]?.k === "obj") {
      const rules = [...args[0].props].flatMap(([name, asked]): Rules[] => {
        if (asked.k !== "obj" || name === HOLE) return [];
        const where = asked.props.get("in");
        const first = where?.k === "arr" ? itemsOf(where).items[0] : where;
        const place = first && isStr(first) ? first.v.replace(/^params$/, "param") : "check";
        let one = rulesFor(place, [prim(name)]);
        for (const [rule, options] of asked.props) {
          if (one && rule !== "in" && truth(options) !== false) {
            const own = options.k === "obj" ? options.props.get("options") : undefined;
            one = nextRule(one, rule, own ? flattenOnce(rule, own) : []);
          }
        }
        return one ? [one] : [];
      });
      return lib(pkg, chain, { data: { rules } });
    }
    const rules = chain.length === 1 ? rulesFor(last, args) : undefined;
    return lib(pkg, chain, rules ? { data: { rules: [rules] } } : { data: { place: site.place } });
  }

  #validation(value: Lib, last: string, args: Val[], site: Site, machine: Machine): Val {
    const [input = UNDEF] = args;
    const checked = unk({
      truthy: true,
      part: noteOf(input, "part"),
      field: noteOf(input, "field"),
    });
    const shape = (value.data as { shape?: Shape } | undefined)?.shape;
    const proofs = proofsFor(shape, input);
    const proves = { yes: proofs, no: [] };
    const isWrong = { yes: [], no: proofs };
    const failure = (name: string) => {
      const error = obj(
        {
          name: prim(name),
          message: unk({ type: "string", truthy: true }),
          errors: unk({ truthy: true }),
          issues: unk({ truthy: true }),
          details: unk({ truthy: true }),
          inner: unk({ truthy: true }),
        },
        { tag: "error", data: { name, pkg: value.pkg, isKnown: true } },
      );
      if (machine.frame.node) machine.frame.node.keep = true;
      return { value: error, where: machine.where(site.place), steps: [] };
    };

    if (value.pkg === "zod") {
      if (last === "safeParse" || last === "safeParseAsync") {
        const result = obj({
          success: unk({ type: "boolean", proves }),
          data: checked,
          error: unk({ proves: isWrong }),
        });
        return last === "safeParse" ? result : prom(result);
      }
      if (last === "parse") {
        machine.mayFail(failure("ZodError"));
        machine.learn(proofs);
        return checked;
      }
      if (last === "parseAsync") return { ...prom(checked, [failure("ZodError")]), proofs };
    }

    if (value.pkg === "joi" && last === "validate") {
      return obj({ error: unk({ proves: isWrong }), value: checked });
    }
    if (
      (value.pkg === "joi" && last === "validateAsync") ||
      (value.pkg === "yup" && last === "validate")
    ) {
      return { ...prom(checked, [failure("ValidationError")]), proofs };
    }
    const next = nextShape(value.pkg, shape, last, args);
    return lib(value.pkg, value.chain, next ? { data: { shape: next } } : {});
  }

  #httpError([first, second]: Val[], last: string): Val {
    const named: Record<string, number> = {
      BadRequest: 400,
      Unauthorized: 401,
      Forbidden: 403,
      NotFound: 404,
      Conflict: 409,
      InternalServerError: 500,
    };
    const status = named[last] !== undefined ? prim(named[last]) : (first ?? prim(500));
    const message = named[last] !== undefined ? first : second;
    return obj(
      { status, statusCode: status, message: message ?? unk({ type: "string" }), expose: TRUE },
      { tag: "thrown", data: { name: "HttpError" } },
    );
  }

  #limiter(options: Val | undefined, site: Site, machine: Machine): Val {
    const read = (name: string) => (options ? machine.get(options, name) : UNDEF);
    const limiter = nat("rateLimit", ([req = unk(), res = unk(), next = UNDEF], at) => {
      const handler = read("handler");
      machine.fork(
        () => {
          if (isCallable(handler))
            return machine.call(handler, [req, res, next, options ?? UNDEF], at);
          const status = read("statusCode");
          const message = read("message");
          this.#answer(
            isNum(status) ? status : prim(429),
            truth(message) === false || isNullish(message)
              ? prim("Too many requests, please try again later.")
              : message,
            machine.where(site.place),
          );
          return machine.stop();
        },
        () => machine.call(next, [], at),
      );
      return UNDEF;
    });
    limiter.tag = "check";
    limiter.data = { name: site.name, place: site.place };
    return limiter;
  }

  #isGet(req: Obj): boolean {
    const method = req.props.get("method");
    return method !== undefined && isStr(method) && method.v === "GET";
  }

  #passport(options: readonly Val[], site: Site): Val {
    const { place } = site;
    const own = options.find(isCallable);
    const names = options[0] ? optionsOf(options[0]).flatMap((one) => flatten(one)) : [];
    const check = nat("passport.authenticate", ([req, , next = UNDEF], at) => {
      const machine = this.#machine;
      const isSignIn = names.length > 0 && names.every((one) => isStr(one) && SIGN_IN.test(one.v));
      const { node } = machine.frame;
      // Only if Passport itself is the check. An own check that starts a login still asks for one.
      // A page gets no password: `app.get("/home", passport.authenticate("local"))`.
      const isPage = req?.k === "obj" && this.#isGet(req) && names.some(isLocal);
      if (isSignIn && !isPage && node && at.code[0] === K.Unknown) this.#signsIn.add(node);
      if (machine.isVisitor && (own || !isSignIn)) {
        // `passport.authenticate("jwt", (error, user) => …)`: the project decides itself.
        if (own) return machine.call(own, [NULL, FALSE, unk({ truthy: true })], at);
        if (names.some((one) => isStr(one) && one.v === "anonymous")) {
          return machine.call(next, [], at);
        }
        this.#answer(prim(401), prim("Unauthorized"), machine.where(place));
        return machine.stop();
      }
      machine.fork(
        () => {
          this.#answer(prim(401), prim("Unauthorized"), machine.where(place));
          return machine.stop();
        },
        () => {
          if (req) machine.set(req, "user", unk({ truthy: true, auth: true }));
          return machine.call(next, [], at);
        },
      );
      return UNDEF;
    });
    check.tag = "check";
    check.data = { name: "passport.authenticate", place };
    return check;
  }

  /* ------------------------------------------------------------- Mongoose */

  #mongoose(last: string, args: Val[], site: Site, machine: Machine): Val | undefined {
    if (last === "model") {
      const [name, schema] = args;
      if (!name || !isStr(name)) return unk({ truthy: true });
      if (!schema) return this.#modelByName(name.v) ?? unk({ truthy: true });
      const own = optionsOf(schema).find(
        (one): one is Obj => one.k === "obj" && one.tag === "schema",
      );
      const fields = own ? [...(own.data.fields as Map<string, Val>).keys()] : [];
      const info: ModelInfo = {
        name: name.v,
        place: site.place,
        fields: fields.slice(0, 200),
        unique: own ? (own.data.unique as string[][]) : [],
        schema: own ?? null,
      };
      this.models.set(name.v, info);
      return obj({}, { tag: "model", data: info, site: info });
    }

    if (last === "Schema") return this.#schema(args);
    if (last === "isValid" || last === "isValidObjectId") {
      const [id] = args;
      if (id && passes(id, "isMongoId")) return TRUE;
      return unk({
        type: "boolean",
        ...(id?.k === "unk" ? provesTest(id, "isMongoId") : {}),
      });
    }
    if (last === "startSession") {
      return prom(
        obj(
          {
            withTransaction: nat("withTransaction", ([fn = UNDEF], at) =>
              machine.call(fn, [unk()], at),
            ),
            startTransaction: nat("startTransaction", () => UNDEF),
            commitTransaction: nat("commitTransaction", () => prom(UNDEF)),
            abortTransaction: nat("abortTransaction", () => prom(UNDEF)),
            endSession: nat("endSession", () => prom(UNDEF)),
          },
          { open: true },
        ),
      );
    }
    if (last === "connect") return prom(unk({ truthy: true }));
    return unk({ truthy: true });
  }

  #modelByName(name: string): Obj | undefined {
    const info = this.models.get(name);
    return info && obj({}, { tag: "model", data: info, site: info });
  }

  #collection(name: Val, site: Site): Val {
    const own = isStr(name) && !name.v.includes(HOLE) ? name.v : "collection";
    const info: ModelInfo = this.models.get(own) ?? {
      name: own,
      place: site.place,
      fields: [],
      unique: [],
      schema: null,
    };
    this.models.set(own, info);
    return obj({}, { tag: "model", data: info, site: info });
  }

  #schema([definition]: Val[]): Obj {
    const fields = new Map<string, Val>();
    const unique: string[][] = [];
    const own = definition && optionsOf(definition).find((one): one is Obj => one.k === "obj");

    for (const [name, type] of own?.props ?? []) {
      fields.set(name, type);
      if (type.k === "obj" && truth(type.props.get("unique") ?? FALSE) === true)
        unique.push([name]);
    }

    return obj(
      {
        methods: obj({}, { site: "methods" }),
        statics: obj({}, { site: "statics" }),
        obj: definition ?? UNDEF,
      },
      { tag: "schema", data: { fields, unique, before: [] as Val[] }, open: true },
    );
  }

  #schemaMethod(schema: Obj, name: string): Val {
    return nat(name, (args) => {
      const [first, second] = args;
      if (name === "pre" && second && isCallable(second)) {
        const events = first?.k === "arr" ? itemsOf(first).items : [first];
        if (events.some((one) => one && isStr(one) && one.v === "save"))
          schema.data.before.push(second);
      } else if (name === "index" && first?.k === "obj" && second?.k === "obj") {
        if (truth(second.props.get("unique") ?? FALSE) === true) {
          schema.data.unique.push([...first.props.keys()]);
        }
      } else if (name === "add" && first?.k === "obj") {
        for (const [field, type] of first.props) schema.data.fields.set(field, type);
      } else if ((name === "method" || name === "static") && first && isStr(first) && second) {
        const holder = schema.props.get(name === "method" ? "methods" : "statics");
        if (holder?.k === "obj") holder.props.set(first.v, second);
      } else if (name === "virtual") {
        const chain: Obj = obj();
        for (const key of ["get", "set"])
          chain.props.set(
            key,
            nat(key, () => chain),
          );
        return chain;
      }
      return UNDEF;
    });
  }

  #modelGet(model: Obj, name: string, machine: Machine): Val | undefined {
    const info = model.data as ModelInfo;

    if (isModelWork(name)) {
      return nat(name, (args, site) => this.#operation(info, name, args, site, machine));
    }

    const statics = info.schema?.props.get("statics");
    const own = statics?.k === "obj" ? statics.props.get(name) : undefined;
    if (own?.k === "fn") return { ...own, self: model };
    if (name === "modelName" || name === "name") return prim(info.name);
    if (name === "schema") return info.schema ?? unk();
    if (name === "populate")
      return nat(name, ([value = UNDEF, what], site) => {
        this.#populate(info, what, site, machine);
        return prom(value);
      });
    return unk({ truthy: true });
  }

  #operation(info: ModelInfo, name: string, args: Val[], site: Site, machine: Machine): Val {
    const [first, second] = args;
    const isCreate = name === "create" || name === "insertMany" || name === "insertOne";

    if (isCreate && first) {
      const doc = optionsOf(first).find((one): one is Obj => one.k === "obj");
      this.#beforeSave(info, doc, site, machine);
    }

    const byId = name.startsWith("findById");
    const filter = byId ? ["_id"] : name === "distinct" && first && isStr(first) ? [first.v] : [];
    const found =
      name === "aggregate" ? [] : byId || name === "distinct" ? [] : keysOf(first, isCreate);
    const changed =
      name === "distinct" || /^(update|find(One|ById)And(Update|Replace)|replace)/.test(name)
        ? keysOf(second)
        : [];
    const fields = [...new Set([...filter, ...found, ...changed])];
    const node = machine.watching
      ? machine.step("database", `${info.name}.${name}`, site.place, null)
      : null;
    for (const field of fields.slice(0, MAX_FIELDS)) node?.fields.add(field);
    const steps = node ? [node.id] : [];
    const errors = this.#databaseErrors(info, steps, {
      isWrite: isCreate,
      byId: fields.includes("_id"),
      unique: isCreate
        ? info.unique
        : info.unique.filter((keys) => keys.some((key) => changed.includes(key))),
    });
    const value =
      machine.isVisitor && first && this.#findsNobody(name, first, args)
        ? /^find(One|ById)/.test(name) || name === "exists"
          ? NULL
          : /count/i.test(name)
            ? prim(0)
            : arr([])
        : this.#result(info, name, first, steps);
    // Older versions of Mongoose: `Order.find({}, (error, orders) => …)`
    const callback = args.length > 0 ? args.at(-1) : undefined;
    if (callback && isCallable(callback)) {
      machine.tell(callback, value, errors, site);
      return UNDEF;
    }
    const more = (args: readonly Val[], at: Site) => this.#populate(info, args[0], at, machine);
    return { ...prom(value, errors), query: { node, more } };
  }

  /**
   * `Order.find().populate("user")` also reads the users: the schema says what an id belongs to.
   * Without any id there is nothing to read, so it only happens sometimes.
   */
  #populate(info: ModelInfo, what: Val | undefined, site: Site, machine: Machine, depth = 0): void {
    if (!machine.watching || !what || depth > 3) return;
    const all = what.k === "arr" ? itemsOf(what).items : optionsOf(what);
    for (const one of all.slice(0, MAX_POPULATED)) {
      machine.tick();
      const path = one.k === "obj" ? one.props.get("path") : one;
      if (!path || !isStr(path) || path.v.includes(HOLE)) continue;
      for (const own of path.v.split(/\s+/).filter(Boolean).slice(0, MAX_POPULATED)) {
        const model = this.#meant(info, own, one.k === "obj" ? one.props.get("model") : undefined);
        if (!model) continue;
        machine.step("database", `${model.name}.find`, site.place, null).sometimes = true;
        if (one.k === "obj")
          this.#populate(model, one.props.get("populate"), site, machine, depth + 1);
      }
    }
  }

  /** The model that the ids at this place belong to: `{ type: ObjectId, ref: "User" }`. */
  #meant({ schema }: ModelInfo, path: string, named: Val | undefined): ModelInfo | undefined {
    const inside = (value: Val | undefined): Val | undefined => {
      const one = value?.k === "arr" ? itemsOf(value).items[0] : value;
      if (one?.k !== "obj") return undefined;
      const type = one.props.get("type");
      return !one.props.has("ref") && (type?.k === "arr" || type?.k === "obj") ? inside(type) : one;
    };
    const [first = "", ...rest] = path.split(".");
    let field = inside((schema?.data.fields as Map<string, Val> | undefined)?.get(first));
    for (const name of rest) {
      if (field?.k !== "obj") return undefined;
      const own: Val | undefined =
        field.tag === "schema"
          ? (field.data.fields as Map<string, Val>).get(name)
          : field.props.get(name);
      field = inside(own);
    }
    const ref = named ?? (field?.k === "obj" ? field.props.get("ref") : undefined);
    if (ref?.k === "obj" && ref.tag === "model") return ref.data as ModelInfo;
    return ref && isStr(ref) ? this.models.get(ref.v) : undefined;
  }

  /** It looks for somebody with a token that nobody has. */
  #findsNobody(name: string, filter: Val, args: readonly Val[]): boolean {
    if (!/^(find|exists|count)/.test(name)) return false;
    // It makes the entry if there is none.
    const makes = (one: Val) =>
      one.k === "obj" && truth(one.props.get("upsert") ?? UNDEF) !== false;
    if (args.slice(1).some(makes)) return false;
    return holdsNobody(filter) || (name.startsWith("findById") && isNullish(filter));
  }

  #doc(info: ModelInfo, steps: readonly number[], props: Record<string, Val> = {}): Obj {
    return obj(props, {
      tag: "doc",
      data: info,
      open: true,
      notes: { steps, model: info.name },
      site: info,
    });
  }

  #result(info: ModelInfo, name: string, first: Val | undefined, steps: number[]): Val {
    const doc = this.#doc(info, steps);
    const missing: Val = { ...NULL, steps };

    if (name === "find" || name === "aggregate" || name === "distinct" || name === "insertMany") {
      const all = arr([], true, info);
      all.data = { steps, item: doc };
      return all;
    }

    if (name === "create" || name === "insertOne") {
      return first?.k === "arr" ? arr([], true) : { ...doc, notes: { model: info.name } };
    }

    if (/^(findOne|findById|exists|findOneAnd|findByIdAnd)/.test(name)) return join(missing, doc);
    if (/count/i.test(name)) return unk({ type: "number", steps });
    return unk({ truthy: true, steps });
  }

  #beforeSave(info: ModelInfo, doc: Obj | undefined, site: Site, machine: Machine): void {
    const hooks = (info.schema?.data.before ?? []) as Val[];
    for (const hook of hooks.slice(0, 5)) {
      if (hook.k !== "fn") continue;
      const self = doc ?? this.#doc(info, []);
      const next = nat("next", ([error]) => {
        if (error && truth(error) !== false) {
          machine.mayFail({ value: error, where: machine.where(site.place), steps: [] });
        }
        return UNDEF;
      });
      const saved: Obj = { ...self, tag: "doc", data: info, open: true };
      machine.maybe(() =>
        machine.settle(machine.invoke({ ...hook, self: saved }, [next], site, saved)),
      );
    }
  }

  #databaseErrors(
    info: ModelInfo,
    steps: number[],
    about: { isWrite: boolean; byId: boolean; unique: string[][] },
  ): Thrown[] {
    const make = (name: string, props: Record<string, Val> = {}): Thrown => ({
      value: obj(
        { name: prim(name), message: unk({ type: "string", truthy: true, steps }), ...props },
        { tag: "error", data: { name, pkg: "mongoose", isKnown: true }, notes: { steps } },
      ),
      where: null,
      steps,
    });
    // Outside of a request nothing is known about when it runs.
    if (!this.#machine.watching) return [];
    const errors = [make("MongoNetworkError")];

    for (const keys of about.unique.slice(0, 4)) {
      const named = (value: () => Val) =>
        obj(Object.fromEntries(keys.map((key) => [key, value()])));
      errors.push(
        make("MongoServerError", {
          code: prim(11000),
          keyPattern: named(() => prim(1)),
          keyValue: named(() => unk({ truthy: true })),
        }),
      );
    }

    if (about.isWrite && info.schema) {
      errors.push(make("ValidationError", { errors: unk({ truthy: true, type: "object" }) }));
    }

    if (about.byId) {
      errors.push(
        make("CastError", {
          path: prim("_id"),
          kind: prim("ObjectId"),
          value: unk({ truthy: true }),
        }),
      );
    }

    return errors;
  }

  #docGet(doc: Obj, name: string, machine: Machine): Val | undefined {
    const info = doc.data as ModelInfo;
    const methods = info.schema?.props.get("methods");
    const own = methods?.k === "obj" ? methods.props.get(name) : undefined;
    if (own?.k === "fn") return { ...own, self: doc };

    switch (name) {
      case "save":
        return nat(name, ([callback], site) => {
          this.#beforeSave(info, doc, site, machine);
          const node = machine.watching
            ? machine.step("database", `${info.name}.save`, site.place, null)
            : null;
          const fields = [...doc.props.keys()].filter((key) => !key.startsWith("$"));
          for (const field of fields.slice(0, MAX_FIELDS)) node?.fields.add(field);
          const steps = node ? [node.id] : [];
          const isNew = doc.notes?.steps === undefined;
          const errors = this.#databaseErrors(info, steps, {
            isWrite: true,
            byId: false,
            unique: isNew
              ? info.unique
              : info.unique.filter((keys) => keys.some((key) => doc.props.has(key))),
          });
          if (!callback || !isCallable(callback)) return prom(doc, errors);
          machine.tell(callback, doc, errors, site);
          return UNDEF;
        });
      case "deleteOne":
      case "remove":
      case "updateOne":
        return nat(name, (args, site) => this.#operation(info, name, args, site, machine));
      case "populate":
        return nat(name, ([what], site) => {
          this.#populate(info, what, site, machine);
          return prom(doc);
        });
      case "execPopulate":
      case "validate":
        return nat(name, () => prom(doc));
      case "toObject":
      case "toJSON":
        return nat(name, () => doc);
      case "set":
        return nat(name, ([first, second]) => {
          for (const one of first ? optionsOf(first) : []) {
            if (one.k === "obj") {
              for (const [key, value] of one.props) machine.write(doc.props, key, value);
            } else if (isStr(one) && second && /^[\w.]{1,100}$/.test(one.v)) {
              machine.write(doc.props, one.v, second);
            }
          }
          return doc;
        });
      case "_id":
      case "id":
        return unk({
          truthy: true,
          type: "object",
          steps: doc.notes?.steps,
          auth: doc.notes?.auth,
        });
      case "isModified":
      case "equals":
        return nat(name, () => unk({ type: "boolean" }));
      default:
        return undefined;
    }
  }

  /* --------------------------------------------------------------- Express */

  #router(isApp: boolean, site: Site): Obj {
    const router = obj(
      {},
      {
        tag: "router",
        data: { place: site.place, isApp, store: new Map([["all", list([])]]) },
        site: site.code,
      },
    );
    if (isApp) this.apps.push(router);
    return router;
  }

  #register(router: Obj, registration: Registration): void {
    const store = router.data.store as Map<string, Val>;
    const { items, open } = store.get("all") as List;
    this.#machine.write(
      store,
      "all",
      list([...items, obj({}, { tag: "registration", data: registration })], open),
    );
  }

  #routerGet(router: Obj, name: string): Val | undefined {
    if (name === "use" || METHODS.has(name)) {
      return nat(name, (args, site) => {
        if (name === "get" && args.length === 1 && router.data.isApp) return unk();
        const [first] = args;
        // `app.use(check)` with a check that is not known: a path alone would do nothing.
        const hasPath = first !== undefined && args.length > 1 && isPath(first);
        const paths = hasPath ? pathsOf(first) : [""];
        const handlers = args.slice(hasPath ? 1 : 0).flatMap((value, at) => {
          const place = placeOfArgument(site, at + (hasPath ? 1 : 0));
          const name = nameOfArgument(site, at + (hasPath ? 1 : 0));
          return flatten(value).map((one) => handlerOf(one, place, name));
        });
        this.#register(router, {
          kind: name === "use" ? "use" : "route",
          method: name === "all" ? "ALL" : name.toUpperCase(),
          paths,
          handlers,
          place: site.place,
        });
        return router;
      });
    }

    if (name === "route") {
      return nat(name, ([path = UNDEF]) => {
        const paths = pathsOf(path);
        const chain: Obj = obj();
        for (const method of METHODS) {
          chain.props.set(
            method,
            nat(method, (args, site) => {
              this.#register(router, {
                kind: "route",
                method: method === "all" ? "ALL" : method.toUpperCase(),
                paths,
                handlers: args.flatMap((value, at) =>
                  flatten(value).map((one) =>
                    handlerOf(one, placeOfArgument(site, at), nameOfArgument(site, at)),
                  ),
                ),
                place: site.place,
              });
              return chain;
            }),
          );
        }
        return chain;
      });
    }

    return name === "listen" ? nat(name, () => unk({ truthy: true })) : nat(name, () => router);
  }

  /** Apps that are not a part of another one. */
  get mainApps(): Obj[] {
    const inner = new Set(
      this.apps.flatMap((app) =>
        ((app.data.store as Map<string, Val>).get("all") as List).items.flatMap((item) =>
          ((item as Obj).data as Registration).handlers.flatMap(({ value }) => optionsOf(value)),
        ),
      ),
    );
    return this.apps.filter((app) => !inner.has(app));
  }

  /** Every route of an app, with everything that runs before it. */
  routesOf(app: Obj): FoundRoute[] {
    const routes: FoundRoute[] = [];
    const visit = (
      router: Obj,
      prefix: string,
      before: readonly (Handler & { prefix: string })[],
      after: readonly Handler[],
      seen: readonly Obj[],
    ): void => {
      const { items } = (router.data.store as Map<string, Val>).get("all") as List;
      const all = items.map((item) => (item as Obj).data as Registration);
      const ready = [...before];

      for (const [at, registration] of all.entries()) {
        // Error handlers that come later in this router, then those of the routers around it.
        const errors = [
          ...all
            .slice(at + 1)
            .filter(({ kind }) => kind === "use")
            .flatMap(({ handlers }) => handlers.filter(({ value }) => isErrorHandler(value))),
          ...after,
        ];

        for (const path of registration.paths) {
          const full = joinPaths(prefix, path);

          if (registration.kind === "route") {
            if (routes.length >= MAX_ROUTES) return;
            // `app.options("*", cors())` only answers what browsers ask before a request.
            const isSetupOnly = registration.handlers.every(
              ({ value }) => value.k === "lib" && isSetup(value.pkg),
            );
            if (registration.method === "OPTIONS" && isSetupOnly) continue;
            routes.push({
              method: registration.method,
              path: full === "" ? "/" : full,
              before: ready.filter((one) => covers(one.prefix, full)),
              handlers: [...registration.handlers],
              errors,
              place: registration.place,
              isDirect: router.data.isApp === true,
            });
            continue;
          }

          for (const handler of registration.handlers) {
            const { value } = handler;
            const routers = optionsOf(value).filter(
              (one): one is Obj => one.k === "obj" && one.tag === "router",
            );
            for (const inner of routers) {
              if (!seen.includes(inner) && seen.length < 12) {
                visit(inner, full, ready, errors, [...seen, inner]);
              }
            }
            if (routers.length > 0 || isErrorHandler(value)) continue;
            // `app.use("/api/auth", handlerOf(auth))`: a package that answers below a path.
            const answers = value.k === "lib" && !isSetup(value.pkg) && joinPaths("", path) !== "";
            if (value.k === "unk" || answers) this.hasUnknownRoutes = true;
            // Below a path it is more likely a part of the server than a check.
            const isCheck = value.k === "unk" ? joinPaths("", path) === "" : value.k !== "prim";
            if (isCheck) ready.push({ ...handler, prefix: full });
          }
        }
      }
    };
    visit(app, "", [], [], [app]);
    return routes;
  }

  /* ------------------------------------------------------------ One route */

  #answer(
    status: Val,
    body: Val | null,
    where: Where,
    instead: Val = PAGE,
    address: Val | null = null,
    /** From a header. It only counts if the status says so, too. */
    header: Val = unk(),
  ): void {
    const { seen } = this.#machine;
    const codes = optionsOf(status).filter(isNum);
    const isMoved = codes.some(({ v }) => v >= 300 && v < 400 && v !== 304);
    const to = address ?? (isMoved ? header : null);
    if (codes.length > 0 && codes.every(({ v }) => v >= 400)) seen.bad += 1;
    else if (saysNo(body)) seen.bad += 1;
    else seen.good += 1;
    const own = { status, body: body && snapshot(body), instead, to, where, via: this.#via };
    this.#answers.push(own);
  }

  status(): Val | undefined {
    return this.#reply?.props.get("statusCode");
  }

  #response(): Obj {
    const machine = this.#machine;
    const res = obj(
      { statusCode: prim(200), headersSent: FALSE, locals: obj({}, { open: true }) },
      { tag: "res" },
    );
    this.#reply = res;
    const send = (body: Val | null, status?: Val, instead?: Val, to?: Val): Val => {
      if (truth(res.props.get("headersSent") as Val) !== true) {
        const own = status ?? (res.props.get("statusCode") as Val);
        this.#answer(own, body, machine.where(), instead, to ?? null, res.props.get(MOVED));
        machine.write(res.props, "headersSent", TRUE);
      }
      return res;
    };
    const add = (name: string, run: Nat["call"]) => res.props.set(name, nat(name, run));

    add("status", ([status = unk()]) => {
      machine.write(res.props, "statusCode", status);
      return res;
    });
    add("writeHead", ([status = unk(), headers]) => {
      machine.write(res.props, "statusCode", status);
      const to = headers?.k === "obj" ? headers.props.get("Location") : undefined;
      if (to) machine.write(res.props, MOVED, to);
      return res;
    });
    add("location", ([to = unk()]) => {
      machine.write(res.props, MOVED, to);
      return res;
    });
    // `res.cookie("token", token).json(user)`
    for (const name of CHAINED) add(name, () => res);
    // The place of the answer is where it is sent.
    const at = (run: (args: Val[]) => Val) => (args: Val[], site: Site) => {
      machine.frame.place = site.place;
      return run(args);
    };
    const both = ([first, second]: Val[], instead?: Val, isText = false): Val => {
      const change = (body: Val) => (isText ? asSent(body, machine) : asJson(body, machine));
      // Express 5 only looks at the first one.
      if (!first || !second || this.catchesAsync)
        return send(first ? change(first) : null, undefined, instead);
      // `json(body, 201)` and `json(201, body)` are the same. Anything else is no status.
      const [body, status] = isNum(second) ? [first, second] : [second, first];
      if (optionsOf(status).every((one) => one.k !== "unk" && !isNum(one))) {
        machine.fail({ value: machine.error("RangeError"), where: null, steps: [] });
      }
      return send(change(body), status, instead);
    };
    add(
      "json",
      at((args) => both(args)),
    );
    add(
      "jsonp",
      at(([body]) => both(body ? [body] : [])),
    );
    add(
      "send",
      at((args) => both(args, NO_BODY, true)),
    );
    add(
      "end",
      at(([body]) =>
        send(body && !isCallable(body) ? asSent(body, machine) : null, undefined, NO_BODY),
      ),
    );
    add(
      "sendStatus",
      at(([status = unk()]) => send(null, status)),
    );
    add(
      "redirect",
      at(([first, second]) =>
        send(null, second && first ? first : prim(302), unk(), second ?? first ?? unk()),
      ),
    );
    for (const name of ["render", "sendFile", "download", "sendfile"])
      add(
        name,
        at(() => send(null)),
      );
    return res;
  }

  #request(path: string, method: string): Obj {
    const { isVisitor } = this.#machine;
    const known = isVisitor ? addressOf(path) : undefined;
    const text = unk({ type: "string", truthy: true });
    const jar = () =>
      obj({}, { open: true, notes: { auth: true, about: "", nobody: isVisitor || undefined } });
    const params = obj({}, { open: false, notes: { part: "params" }, tag: "params" });
    for (const [, name = ""] of path.matchAll(/:(\w+)/g)) {
      const field = `params.${name}`;
      params.props.set(name, unk({ type: "string", truthy: true, about: "", field }));
    }
    // About nothing: what somebody sends does not say which role they have.
    const headers = obj(
      Object.fromEntries(PLAIN_HEADERS.map((name) => [name, unk({ about: "" })])),
      {
        open: true,
        notes: { auth: true, about: "" },
        tag: "headers",
      },
    );
    const header = nat("get", ([name]) =>
      unk({
        about: "",
        auth: name && isStr(name) ? /auth|token|cookie/i.test(name.v) || undefined : undefined,
        nobody: (isVisitor && name && isStr(name) && isCredential(name.v)) || undefined,
      }),
    );
    return obj(
      {
        body: unk({ part: "body", truthy: true, field: "body" }),
        query: unk({ part: "query", truthy: true, field: "query" }),
        params,
        headers,
        cookies: jar(),
        signedCookies: jar(),
        session: obj({}, { open: !isVisitor, notes: { auth: true }, tag: "session" }),
        sessionID: unk({ auth: true, truthy: true, nobody: isVisitor || undefined }),
        get: header,
        header,
        ip: unk({ type: "string", truthy: true }),
        // A check that lets `OPTIONS` or "/login" pass says nothing about other requests.
        method:
          isVisitor && method !== "ALL" ? prim(method) : unk({ type: "string", truthy: true }),
        path: text,
        originalUrl: known === undefined ? text : prim(known),
        url: text,
        file: unk({ about: "" }),
        files: unk({ about: "" }),
        // Of a form with files: `express-formidable`.
        fields: unk({ part: "body", truthy: true, field: "body" }),
        isAuthenticated: nat("isAuthenticated", () =>
          isVisitor ? FALSE : unk({ type: "boolean", auth: true }),
        ),
        logout: nat("logout", ([fn], site) => this.#callback("library", site, fn, this.#machine)),
        logOut: nat("logOut", ([fn], site) => this.#callback("library", site, fn, this.#machine)),
        login: nat("login", (args, site) =>
          this.#callback("library", site, args.at(-1), this.#machine),
        ),
      },
      { tag: "req", open: false },
    );
  }

  /** What one handler does. True if the next one runs. */
  #handle(handler: Handler, kind: "check" | "controller", args: Val[]): boolean {
    const machine = this.#machine;
    const { value, at } = handler;
    const site: Site = { place: at, name: handler.name ?? "", code: [K.Unknown] };

    return machine.stage((pass) => {
      const before = this.#next;
      this.#next = pass;

      try {
        const { value: result, errors } = machine.guard(() =>
          this.#invoke(value, args, site, kind),
        );
        this.#thrown.push(...errors);
        const failed = result ? this.#rejected(result) : [];

        if (this.catchesAsync || (value.k === "fn" && value.props.has("isSafe"))) {
          this.#thrown.push(...failed);
        } else {
          for (const thrown of failed) this.#uncaught(thrown);
        }
      } finally {
        this.#next = before;
      }
    });
  }

  readonly #lost = new Set<StepNode>();
  #uncaught(thrown: Thrown): void {
    const { nodes } = this.#machine.seen;
    for (const step of thrown.steps) this.#lost.add(nodes[step] as StepNode);
    const node = thrown.where?.find((level) => level.node !== null)?.node;
    if (node) this.#lost.add(node);
  }

  #rejected(value: Val): readonly Thrown[] {
    return optionsOf(value).flatMap((one) => (one.k === "prom" ? one.errors : []));
  }

  #invoke(value: Val, args: Val[], site: Site, kind: "check" | "controller"): Val {
    const machine = this.#machine;

    if (value.k === "any") {
      return machine.fork(
        ...value.options.slice(0, 6).map((one) => () => this.#invoke(one, args, site, kind)),
      );
    }

    if (value.k === "fn") return machine.invoke(value, args, site, value.self, kind);

    if (value.k === "nat" && value.tag === "check") {
      const name = value.alias?.name ?? (value.data.name as string);
      const node = machine.step(
        kind,
        name,
        value.alias?.place ?? (value.data.place as Spot),
        site.place,
      );
      return this.#inside(node, () => value.call(args, site, UNDEF));
    }

    if (value.k === "lib") {
      const [req, , next = UNDEF] = args;
      const node = machine.step(
        kind,
        site.name || [value.pkg, ...value.chain].filter((part) => part !== "()").join("."),
        site.place,
        null,
      );

      if (value.pkg === "multer") {
        return this.#inside(node, () => {
          const steps = [node.id];
          machine.mayFail({ value: this.#error("library", value.pkg, steps), where: null, steps });
          if (req) machine.set(req, "file", unk());
          return machine.call(next, [], site);
        });
      }

      return this.#unseen(node, req, () => machine.call(next, [], site));
    }

    if (value.k === "nat") return value.call(args, site, UNDEF);
    const goOn = () => machine.call(args[2] ?? UNDEF, [], site);
    if (value.k !== "unk" || kind !== "check") return goOn();
    return this.#unseen(machine.step(kind, site.name, site.place, null), args[0], goOn);
  }

  /** Checks from packages: what they do is not known. */
  readonly #open = new Set<StepNode>();
  /** Somebody without a login came to a check of which nobody knows what it does. */
  #isUnseen = false;
  /** A check has already answered, and the request still went on. */
  #wentOn = false;
  /** Checks that are the login itself: `passport.authenticate("google")`. */
  readonly #signsIn = new WeakSet<StepNode>();
  /** What the checks answered somebody without a login, if they also let some through. */
  #asked: readonly Answer[] = [];
  /** The checks let nobody without a login through. */
  #isStopped = false;
  /** Something in the session decides that says nothing about a login. */
  #asksOther = false;
  /** The work itself is compared: only what was sent along with the request can be a login. */
  #isTyping = false;
  #isComparing = false;
  /** The second look took too long. */
  #isCut = false;
  /** The project opens a token by itself. */
  #isByHand = false;
  /** The work itself asks for the token of a login: `jwt.verify(req.body.token, …)`. */
  #opensToken = false;

  /** Such a check can stop the request, or leave something in it: `req.user`. */
  #unseen(node: StepNode, req: Val | undefined, run: () => Val): Val {
    this.#open.add(node);
    if (this.#machine.isVisitor) this.#isUnseen = true;
    if (req?.k === "obj") {
      for (const name of ["user", "auth", "userId", "account", "role"]) {
        // It leaves nothing for somebody who is not logged in.
        if (!this.#machine.isVisitor) this.#machine.write(req.props, name, unk({ auth: true }));
        else if (!req.props.has(name)) this.#machine.write(req.props, name, UNDEF);
      }
      // Anything else can be there as well, such as the `req.fields` of a form.
      this.#machine.write(req.props, HOLE, unk());
    }
    return run();
  }

  #inside(node: StepNode, run: () => Val): Val {
    const { frames, frame } = this.#machine;
    frames.push({ ...frame, node, control: [], returns: [], around: [], site: null, maybe: false });
    try {
      return run();
    } finally {
      frames.pop();
    }
  }

  /** What is known about the request before the first check. */
  #given: readonly Proof[] = [];
  readonly #routes = new Map<string, readonly [found: FoundRoute, app: string, nth: number]>();
  readonly #never = new Map<string, ReadonlySet<EndingFact>>();

  /**
   * Failures that a request never gets if this is so about its fields. The page has asked first:
   * `if (!email) return;`. So the route is followed once more, with what the page knows.
   */
  neverEnding(route: RouteFact, proofs: readonly Proof[]): ReadonlySet<EndingFact> {
    const failures = route.endings.filter(({ ok }) => !ok);
    const own = this.#routes.get(route.key);
    if (!own || proofs.length === 0 || failures.length === 0 || route.gap !== null) return NONE;
    const key = JSON.stringify([route.key, proofs]);
    const known = this.#never.get(key);
    if (known) return known;
    const nodes = this.#machine.seen;
    this.#given = proofs;
    try {
      const again = this.trace(...own);
      const left = new Set(again.endings.map(placeOf));
      const never = new Set(
        again.gap === null ? failures.filter((one) => !left.has(placeOf(one))) : [],
      );
      this.#never.set(key, never);
      return never;
    } finally {
      this.#given = [];
      this.#machine.seen = nodes;
    }
  }

  trace(found: FoundRoute, app: string, nth: number): RouteFact {
    const machine = this.#machine;
    const { method, path, place } = found;
    const shown = path.replaceAll(HOLE, "…");
    const fact: RouteFact = {
      key: routeKey(app, method, shown, nth),
      app,
      method,
      path: shown,
      place,
      purpose: "api",
      lock: { login: "not_required", role: null, place: null },
      steps: [],
      endings: [],
      gap: path.includes(HOLE) ? "dynamic_code" : null,
    };
    if (this.#given.length === 0) this.#routes.set(fact.key, [found, app, nth]);
    const last = found.handlers.at(-1);
    this.#answers = [];
    this.#thrown = [];
    this.#via = null;
    this.#lost.clear();
    this.#open.clear();
    this.#isByHand = false;
    this.#opensToken = false;
    machine.seen = { nodes: [], good: 0, bad: 0 };
    let reached = false;

    if (!last || !optionsOf(last.value).some((one) => isCallable(one) || one.k === "lib")) {
      fact.gap = "handler_unknown";
    }

    const follow = (): void => {
      machine.watching = true;
      const req = this.#request(path, method);
      const res = this.#response();
      this.#res = res;
      this.#req = req;
      const next = nat("next", ([error], site) => this.#pass(error, site));
      const args = [req, res, next];
      const all = [...found.before, ...found.handlers.slice(0, -1)];
      const checks = all.filter(({ value }) => !(value.k === "lib" && isPreparing(value)));
      this.#ran = all.flatMap(({ value }) => {
        const rules =
          value.k === "lib" && value.pkg === "express-validator"
            ? (value.data as { rules?: Rules[] } | undefined)?.rules
            : undefined;
        return rules?.flatMap((one) => this.#proofOf(one)) ?? [];
      });
      // `passport.session()` leaves the user in the request, if there is one.
      if (all.some(({ value }) => value.k === "lib" && isPassportSession(value))) {
        machine.write(req.props, "user", unk({ auth: true }));
      }

      machine.learn(this.#given);

      for (const handler of checks) {
        const from = machine.seen.nodes.length;
        const known = this.#answers.length + this.#thrown.length;
        const goesOn = this.#handle(handler, "check", args);
        const isQuiet =
          this.#answers.length + this.#thrown.length === known &&
          machine.seen.nodes.slice(from + 1).every(({ kind }) => kind === "service") &&
          !this.#open.has(machine.seen.nodes[from] as StepNode);

        // It only prepares something, like a logger. It cannot stop a request.
        if (isQuiet && goesOn) {
          for (const node of machine.seen.nodes.slice(from)) node.keep = false;
        }
        if (!goesOn) return;
      }

      reached = true;
      // A check before it that only looks has gone on already.
      this.#opensToken = false;
      if (last) this.#handle(last, "controller", args);
      const thrown = this.#thrown;

      for (const one of thrown.slice(0, 60)) {
        this.#fails(one, found.errors, req, res);
      }
    };
    const finish = (isOver: boolean): void => {
      if (isOver) fact.gap ??= "limit_reached";
      if (!reached && !isOver && this.#answers.length === 0) fact.gap ??= "check_unknown";
      this.#finish(fact, found);
    };
    // What a request changes is taken back: it leaves nothing for the next one.
    const { isOver } = machine.attempt(ROUTE_STEPS, () =>
      machine.aside(() => {
        machine.guard(() => {
          follow();
          return UNDEF;
        });
        finish(false);
      }),
    );
    if (isOver) finish(true);
    if (fact.lock.login === "required") {
      const refused = this.#answers.filter((one) => checkOf(one) !== null);
      const isIn = this.#letsVisitorsIn(found);
      // `if (req.session.user) return res.redirect("/")` before the page of the login.
      const isForGuests =
        isIn === true &&
        ENTRY_ADDRESS.test(found.path) &&
        refused.every((one) => one.to !== null && sendsAway(one) !== "login") &&
        [...this.#asked, ...this.#answers].every((one) => sendsAway(one) === null);
      // With a place, the check is known and does not stop everybody. Without, nobody knows.
      if (isForGuests) fact.lock = { login: "not_required", role: null, place: null };
      else if (isIn !== false)
        fact.lock = { login: "unknown", role: null, place: isIn ? fact.lock.place : null };
    } else if (fact.lock.login === "not_required") {
      fact.lock = this.#isReallyOpen(found, fact, reached);
    }
    return fact;
  }

  /**
   * Nothing said so far that this route needs a login. If it sends somebody away, or the project
   * reads a token by itself, that is only believed after a second look.
   */
  #isReallyOpen(found: FoundRoute, { lock, steps, place }: RouteFact, reached: boolean): LockFact {
    const unseen: LockFact = { login: "unknown", role: null, place: null };
    const required = (at: Spot): LockFact => ({ login: "required", role: null, place: at });
    const isLink = LINK_ADDRESS.test(found.path);
    const otherwise = this.#isByHand || (this.#opensToken && !isLink) ? unseen : lock;
    const first = this.#answers;
    if (!first.some((one) => one.to !== null || sendsAway(one) !== null)) return otherwise;

    this.#isComparing = true;
    this.#letsVisitorsIn(found);
    this.#isComparing = false;
    const second = this.#answers;
    if (this.#isCut) return unseen;

    if (this.#isStopped) {
      const sent = second.filter((one) => one.to !== null || sendsAway(one) !== null);
      if (sent.length === 0) return reached ? unseen : otherwise;
      const check = sent.map(checkOf).find((one) => one !== null) ?? { place };
      const isMoved = sent.some(({ to }) => to !== null);
      if (sent.some((one) => one.to !== null && sendsAway(one) === "login"))
        return required(check.place);
      // With a login it goes on, without one it does not.
      return isMoved && reached && !this.#asksOther ? required(check.place) : unseen;
    }

    const isLogin = ENTRY_ADDRESS.test(found.path) || PROVIDER_ADDRESS.test(found.path);
    const work = first.filter((one) => checkOf(one) === null);
    const known = new Set(second.map(keyOf));
    /** What only somebody with a login gets. */
    const missing = work.filter((one) => isGood(one) && !known.has(keyOf(one)));
    // For a visitor, a session is simply empty. The first look knows that it was about a login.
    const why = new Map(first.map((one) => [keyOf(one), sendsAway(one)]));
    const reasons = second.map((one) => sendsAway(one) ?? why.get(keyOf(one)) ?? null);
    const isLost = missing.some(({ to }) => to === null);
    // Asking the database can always fail. That says nothing about a login.
    const whole = second.filter((one) => !isBroken(one));
    const isMoved = whole.length > 0 && whole.every(({ to }) => to !== null);
    const isLeaving = LOGOUT_ADDRESS.test(found.path);

    if (
      !isLeaving &&
      missing.length > 0 &&
      (reasons.some((one) => one !== null) || (isMoved && (isLost || found.method !== "GET")))
    ) {
      const isAlways = second.every(
        (one, at) => reasons[at] !== null || one.to !== null || isBroken(one),
      );
      const isSure = reasons.includes("login") || (isLost && !this.#asksOther);
      // Who logs in may also be asked where they wanted to go: `req.session.returnTo`.
      const isEntry = isLogin && second.some(isGood);
      if (isAlways && isSure && !this.#isUnseen && !isEntry) {
        return required(steps.find(({ kind }) => kind === "controller")?.place ?? place);
      }
      if (!isEntry) return unseen;
    }
    // The work sends some people to a login, and nobody knows whom. After a form was sent, that
    // can also be the way on: only a question about a cookie or a session counts there.
    const isPage = (one: Answer) =>
      found.method === "GET" &&
      (work.some((other) => isGood(other) && other.to === null) ||
        fromOf(one).some(({ control }) => control.some((by) => !by.open && by.caught === null)));
    const isSent = work.some(
      (one) => one.to !== null && sendsAway(one) === "login" && (isPage(one) || asksWho(one)),
    );
    const isAsked = this.#asked.some((one) => {
      const check = checkOf(one);
      const reason = sendsAway(one) ?? why.get(keyOf(one)) ?? null;
      return reason !== null && !(check && this.#signsIn.has(check));
    });
    return (isAsked || (isSent && !isLeaving)) && !isLogin ? unseen : otherwise;
  }

  /**
   * Follows the same request once more, from somebody who is not logged in: without any token
   * or with a wrong one. True: some of these requests get through to a good answer. Undefined:
   * that could not be followed to the end.
   */
  #letsVisitorsIn(found: FoundRoute): boolean | undefined {
    const machine = this.#machine;
    let isIn: boolean | undefined = false;
    this.#answers = [];
    this.#thrown = [];
    this.#via = null;
    this.#isUnseen = false;
    this.#wentOn = false;
    this.#isStopped = false;
    this.#asksOther = false;
    this.#asked = [];
    machine.seen = { nodes: [], good: 0, bad: 0 };
    machine.isVisitor = true;

    try {
      const { isOver } = machine.attempt(ROUTE_STEPS, () =>
        machine.aside(() => {
          machine.guard(() => {
            isIn = this.#visit(found);
            return UNDEF;
          });
        }),
      );
      this.#isCut = isOver;
      return isOver ? undefined : isIn;
    } finally {
      machine.isVisitor = false;
      this.#isTyping = false;
    }
  }

  #visit({ path, method, before, handlers, errors }: FoundRoute): boolean | undefined {
    const machine = this.#machine;
    const last = handlers.at(-1);
    machine.watching = true;
    const req = this.#request(path, method);
    const res = this.#response();
    const next = nat("next", ([error], site) => {
      if (truth(res.props.get("headersSent") as Val) === true) this.#wentOn = true;
      return this.#pass(error, site);
    });
    const args = [req, res, next];
    const text = unk({ type: "string", truthy: true });
    // What the error handlers answer is only for the comparison with the first look.
    const fail = (): void => {
      if (!this.#isComparing) return;
      for (const one of this.#thrown.slice(0, 60)) this.#fails(one, errors, req, res);
    };

    for (const handler of [...before, ...handlers.slice(0, -1)]) {
      const { value, prefix } = handler;
      if (value.k === "lib" && isPreparing(value)) continue;
      const known = prefix === undefined ? undefined : addressOf(path, prefix);
      // Below a mounted router both are only the rest of the address.
      for (const name of ["path", "url"]) {
        machine.write(req.props, name, known === undefined ? text : prim(known));
      }
      if (!this.#handle(handler, "check", args)) {
        this.#isStopped = true;
        fail();
        return false;
      }
      // `res.status(401).json(…)` without `return`: the work is done all the same.
      if (this.#wentOn) {
        this.#asked = this.#answers;
        return true;
      }
    }
    // Nobody knows if such a check stopped it.
    const passes = this.#isUnseen ? undefined : true;

    // The checks let it through. Now only the work itself can still refuse it.
    this.#isTyping = this.#isComparing;
    fail();
    this.#asked = this.#answers;
    this.#answers = [];
    this.#thrown = [];
    this.#lost.clear();
    if (!last) return passes;
    this.#handle(last, "controller", args);
    const answers = [...this.#answers];
    fail();
    const kinds = answers.map(({ status, body }) => {
      const codes = optionsOf(status);
      if (codes.length > 0 && codes.every((one) => isNum(one) && [401, 403].includes(one.v)))
        return "refused";
      if (saysNo(body)) return "other";
      if (codes.some((one) => isNum(one) && one.v < 400)) return "good";
      return codes.every((one) => isNum(one) && one.v >= 500) ? "failed" : "other";
    });
    if (kinds.includes("good")) return passes;
    if (kinds.includes("refused")) return false;
    // "Not found" or "wrong input" says nothing about a login.
    if (kinds.includes("other")) return undefined;
    const hasFailed = this.#thrown.length > 0 || this.#lost.size > 0 || kinds.includes("failed");
    return hasFailed ? false : passes;
  }

  /** `next()` and `next(error)`. */
  #pass(error: Val | undefined, { place }: Site): Val {
    const machine = this.#machine;
    if (error === undefined || truth(error) === false || (isStr(error) && error.v === "route")) {
      machine.seen.good += 1;
      this.#next?.();
      return UNDEF;
    }
    const { errors } = machine.guard(() => machine.throwValue(error, place));
    machine.seen.bad += 1;
    this.#thrown.push(...errors);
    return UNDEF;
  }

  /** What the error handlers make of an error. */
  #fails(thrown: Thrown, handlers: readonly Handler[], req: Obj, res: Obj): void {
    const machine = this.#machine;
    const run = (at: number): void => {
      const handler = handlers[at];
      machine.watching = false;

      if (!handler || handler.value.k !== "fn") {
        this.#via = { thrown, handler: null };
        const status = join(
          ...["status", "statusCode"].flatMap((name) => {
            const own = machine.get(thrown.value, name);
            return isNum(own) ? [own] : [];
          }),
        );
        const before = res.props.get("statusCode") as Val;
        const isSet = isNum(before) && before.v >= 400 && before.v < 600;
        this.#answer(isNum(status) ? status : isSet ? before : prim(500), null, machine.where());
        return;
      }

      const fn = handler.value;
      this.#via = { thrown, handler: Tracer.placeOf(fn) };
      const next = nat("next", ([error]) => {
        run(error ? at + 1 : handlers.length);
        this.#via = { thrown, handler: Tracer.placeOf(fn) };
        return UNDEF;
      });
      const site: Site = { place: handler.at, name: "", code: [K.Unknown] };
      const { value } = machine.guard(() =>
        machine.invoke(fn, [thrown.value, req, res, next], site, fn.self),
      );
      if (value) machine.guard(() => machine.settle(value));
    };
    machine.aside(() => {
      machine.write(res.props, "headersSent", FALSE);
      machine.write(res.props, "statusCode", thrown.status ?? prim(200));
      return run(0);
    });
    machine.watching = true;
    this.#via = null;
  }

  /* -------------------------------------------------------------- Results */

  #finish(fact: RouteFact, found: FoundRoute): void {
    const { nodes } = this.#machine.seen;
    const isStep = (node: StepNode) => node.kind !== "service" && node.kind !== "browser";

    for (const node of nodes) {
      if (!isStep(node) || node.kind === "check" || node.kind === "controller" || !node.keep)
        continue;
      for (let at = node.parent; at !== null; at = at.parent) {
        if (at.kind === "service") at.keep = true;
      }
    }

    const position = new Map<StepNode, number>();
    const byKey = new Map<string, number>();

    for (const node of nodes) {
      if (!node.keep) continue;
      const key = [
        node.kind,
        node.name,
        ...node.place,
        ...(node.kind === "check" ? (node.at ?? []) : []),
      ].join("\0");
      const known = byKey.get(key);

      if (known !== undefined) {
        position.set(node, known);
        const step = fact.steps[known] as StepFact;
        step.sometimes &&= node.sometimes;
        step.fields = [...new Set([...step.fields, ...node.fields])];
        continue;
      }

      let depth = 0;
      for (let at = node.parent; at !== null; at = at.parent) depth += at.keep ? 1 : 0;
      const gap: GapCode | null = this.#lost.has(node)
        ? "error_not_caught"
        : this.#open.has(node)
          ? "check_unknown"
          : null;
      const isCall = !["check", "controller", "service"].includes(node.kind);
      position.set(node, fact.steps.length);
      byKey.set(key, fact.steps.length);
      fact.steps.push({
        kind: node.kind as StepFact["kind"],
        name: node.name,
        place: node.place,
        at:
          isCall || node.at === null || (node.at[0] === node.place[0] && node.name === "")
            ? null
            : node.at,
        depth: node.kind === "check" || node.kind === "controller" ? 0 : Math.max(depth, 1),
        sometimes: node.kind === "check" || node.kind === "controller" ? false : node.sometimes,
        fields:
          node.kind === "check"
            ? []
            : [...node.fields].filter((name) => name !== "__v").slice(0, MAX_FIELDS),
        gap,
      });
    }

    const decided = (where: Where): { place: Spot | null; steps: StepNode[] } => {
      const at = where.findIndex(({ node }) => node !== null && node.keep);
      const level = where[at];
      if (!level) return { place: where[0]?.place ?? null, steps: [] };
      const control = where
        .slice(at)
        .filter(({ node }) => node === level.node)
        .map((one) => one.control);
      const own = control.flatMap((all) => [...all].reverse());
      const caught = own.find((one) => one.caught !== null)?.caught;

      if (caught) {
        const steps = caught.where
          ? decided(caught.where).steps
          : caught.steps.map((id) => nodes[id] as StepNode);
        return { place: level.place, steps: steps.length > 0 ? steps : [level.node as StepNode] };
      }

      const first = control.find((all) => all.length > 0)?.at(-1);
      return {
        place: level.place,
        steps: [level.node as StepNode, ...(first?.steps ?? []).map((id) => nodes[id] as StepNode)],
      };
    };

    const endings = new Map<string, EndingFact>();
    const bodies = new Map<string, Val>();
    const locks: Refusal[] = [];

    for (const { status, body, instead, where, via } of this.#answers) {
      const own = via
        ? via.thrown.where
          ? decided(via.thrown.where)
          : {
              place: where.at(-1)?.place ?? null,
              steps: via.thrown.steps.map((id) => nodes[id] as StepNode),
            }
        : decided(where);
      const sentAt =
        via && !via.thrown.where && via.handler
          ? (where.find(
              ({ place }) =>
                place[0] === via.handler?.[0] &&
                place[1] >= via.handler[1] &&
                place[2] <= via.handler[2],
            )?.place ?? own.place)
          : own.place;
      const place = via && via.handler === null && !via.thrown.where ? null : sentAt;
      const codes = optionsOf(status);
      const numbers = [...new Set(codes.filter(isNum).map(({ v }) => v))].filter(
        (code) => Number.isInteger(code) && code >= 100 && code < 600,
      );
      const isSure = codes.every(isNum) && numbers.length > 0 && numbers.length <= 4;
      const { messages, more, fields } = read(body);
      const steps = own.steps
        .map((node) => position.get(node))
        .filter((at): at is number => at !== undefined);
      const isNo = saysNo(body);

      for (const code of isSure ? numbers : [null]) {
        // A check that answers stops the request, whatever its status is called.
        const stops = where.some(({ node }) => node?.kind === "check" && !this.#signsIn.has(node));
        const ok = code === null ? via === null && !isNo && !stops : code < 400 && !isNo;
        const key = JSON.stringify([place, via?.handler ?? null, code, messages, ok]);
        const known = endings.get(key);
        const before = bodies.get(key);
        const own = body ?? instead;
        bodies.set(key, before ? join(before, own) : own);

        if (known) {
          known.steps = [...new Set([...known.steps, ...steps])].sort((a, b) => a - b);
          known.more ||= more;
          known.fields = [...new Set([...known.fields, ...fields])];
        } else {
          endings.set(key, {
            status: code,
            ok,
            messages,
            more,
            fields,
            place,
            handler: via?.handler ?? null,
            steps: [...new Set(steps)].sort((a, b) => a - b),
          });
        }

        const from = via ? via.thrown.where : where;
        const node = from?.map((level) => level.node).find((one) => one?.kind === "check") ?? null;
        // `passport.authenticate("google")` is the login. It asks for none.
        if (node && this.#signsIn.has(node)) continue;
        locks.push({
          control: (from ?? []).flatMap(({ control }) => [...control]),
          reason: node === null ? [] : reasonsOf(from ?? []),
          status: code,
          node,
        });
      }
    }

    fact.endings = [...endings]
      .map(([key, ending]) => {
        // Something always leads to an answer: at least the controller.
        const steps =
          ending.steps.length > 0
            ? ending.steps
            : fact.steps.length > 0
              ? [firstOf(fact.steps)]
              : [];
        const known = { ...ending, steps };
        this.bodies.set(known, bodies.get(key) ?? UNDEF);
        return known;
      })
      .sort((a, b) => (a.steps[0] ?? 0) - (b.steps[0] ?? 0));
    const isCut = fact.gap === "limit_reached" || fact.gap === "check_unknown";
    fact.lock = lockOf(locks, fact, position, this.#open.size === 0 && !isCut);
    fact.purpose = purposeOf(fact, found);
    if (fact.endings.length === 0) fact.gap ??= "no_answer";
  }

  modelFacts(): ModelFact[] {
    return [...this.models.values()].map(({ name, place, fields }) => ({
      key: modelKey(place[0], name),
      name,
      place,
      fields,
    }));
  }
}

/* ------------------------------------------------------------------ Helpers */

const firstOf = (steps: readonly StepFact[]) =>
  Math.max(
    steps.findIndex(({ kind }) => kind === "controller"),
    0,
  );

const isPath = (value: Val): boolean =>
  isStr(value) ||
  (value.k === "unk" && value.truthy === true) ||
  (value.k === "arr" && itemsOf(value).items.length > 0 && itemsOf(value).items.every(isPath)) ||
  (value.k === "any" && value.options.every(isStr));

const pathsOf = (value: Val): string[] =>
  value.k === "arr"
    ? itemsOf(value).items.flatMap(pathsOf)
    : optionsOf(value).map((one) => (isStr(one) ? one.v : HOLE));

/** `isIn: { options: [["a", "b"]] }`: the options are the arguments. */
const flattenOnce = (rule: string, options: Val): readonly Val[] => {
  if (options.k !== "arr") return [options];
  const { items } = itemsOf(options);
  return rule === "isIn" && items[0]?.k !== "arr" ? [options] : items;
};

/** What is known if `input` fits the shape: `schema.parse(req.body)`, `parse({ body: req.body })`. */
function proofsFor(shape: Shape | undefined, input: Val): Proof[] {
  if (input.k === "unk") return input.field === undefined ? [] : proofOfShape(shape, input.field);
  if (input.k !== "obj") return [];
  return [...(shape?.parts ?? [])].flatMap(([name, one]) => {
    const own = input.props.get(name);
    if (own?.k !== "unk" || own.field === undefined || one.isOptional) return [];
    return [{ field: own.field, known: one.known }, ...proofOfShape(one, own.field)];
  });
}

const flatten = (value: Val): Val[] =>
  value.k === "arr"
    ? [
        ...itemsOf(value).items.flatMap(flatten),
        ...(itemsOf(value).open && itemsOf(value).items.length === 0 ? [unk()] : []),
      ]
    : [value];

function placeOfArgument({ place, code }: Site, at: number): Spot {
  const lines = code[0] === K.Call ? (code[6] as number[] | undefined) : undefined;
  const [start, end] = [lines?.[2 * at], lines?.[2 * at + 1]];
  return start === undefined || end === undefined ? place : [place[0], start, end];
}

const nameOfArgument = ({ code }: Site, at: number): string => {
  const argument = code[0] === K.Call ? (code[4] as Code[])[at] : undefined;
  return argument ? sourceName(argument) : "";
};

const handlerOf = (value: Val, at: Spot, name: string): Handler =>
  value.k === "unk" && name !== "" ? { value, at, name } : { value, at };

const isErrorHandler = (value: Val): value is Fn =>
  value.k === "fn" && (value.code[4] as Code[]).length === 4;

export function joinPaths(prefix: string, path: string): string {
  const parts = tidy(`${prefix}/${path}`)
    .split("/")
    .filter((part) => part !== "");
  return parts.length === 0 ? "" : `/${parts.join("/")}`;
}

const covers = (prefix: string, path: string) =>
  prefix === "" || path === prefix || path.startsWith(`${prefix}/`) || prefix.includes(HOLE);

/** The names in a filter or in new data. `$set` and `$or` are looked into. */
export function keysOf(value: Val | undefined, isData = false, depth = 0): string[] {
  if (!value || depth > 4) return [];
  if (value.k === "any") return value.options.flatMap((one) => keysOf(one, isData, depth + 1));
  if (value.k === "arr")
    return itemsOf(value).items.flatMap((one) => keysOf(one, isData, depth + 1));
  if (value.k !== "obj") return [];
  return [...value.props].flatMap(([name, item]) =>
    name.startsWith("$")
      ? keysOf(item, isData, depth + 1)
      : /^[\w.-]{1,100}$/.test(name)
        ? [name]
        : [],
  );
}

/**
 * An address as somebody would send it, with an example for every parameter, and only the part
 * below `prefix`. Undefined if nobody knows: `/:page` could be any page.
 */
function addressOf(path: string, prefix = ""): string | undefined {
  const fill = (text: string) =>
    text.replace(/:\w+(\([^()]*\))?/g, "64b7f3a2c9e1d04f5a6b7c81").replace(/\?$/, "");
  const [whole, above] = [fill(path), fill(prefix)];
  if (/^\/?:/.test(path) || /[*(){}+?[\]]/.test(whole) || whole.includes(HOLE)) return undefined;
  return whole.startsWith(above) ? whole.slice(above.length) || "/" : undefined;
}

/** `{ success: false }`: an answer that says no, whatever its status is. */
function saysNo(body: Val | null): boolean {
  const own = body?.k === "obj" ? body.props.get("success") : undefined;
  return own !== undefined && truth(own) === false;
}

/** Messages and names of fields in the body of an answer. */
/** `send("Saved")` is a text. An object becomes JSON. */
function asSent(body: Val, machine: Machine): Val {
  const options = optionsOf(body).map((one) => {
    // `send("true")` can be read as JSON as well.
    if (isStr(one)) return /^\s*([[{"\d-]|(true|false|null)\b)/.test(one.v) ? one : plain(one);
    return one.k === "unk" && one.type === "string" ? plain(one) : asJson(one, machine);
  });
  return options.length === 1 ? (options[0] as Val) : { k: "any", options };
}
const plain = <T extends Prim | Unk>(value: T): T => ({ ...value, isPlain: true });

function read(body: Val | null): Pick<EndingFact, "messages" | "more" | "fields"> {
  const messages = new Set<string>();
  const fields = new Set<string>();
  let more = false;

  const take = (value: Val | undefined): void => {
    for (const one of value ? optionsOf(value) : []) {
      if (isStr(one)) {
        const text = textAllowed(one.raw ?? one.v);
        if (text === null) more ||= one.v !== "";
        else messages.add(text);
      } else if (one.k === "obj" && (one.props.has("message") || one.props.has("msg"))) {
        take(one.props.get("message") ?? one.props.get("msg"));
      } else if (one.k === "arr") {
        // `errors: [{ msg: "Wrong password" }]`, written like the ones of `express-validator`.
        const { items, open } = itemsOf(one);
        for (const item of items) if (isStr(item) || item.k === "obj") take(item);
        more ||= open || items.some((item) => !isStr(item) && item.k !== "obj");
      } else if (!isNullish(one) && !(one.k === "prim" && typeof one.v === "boolean")) {
        more = true;
      }
    }
  };

  for (const one of body ? optionsOf(body) : []) {
    if (one.k === "prim") {
      take(one);
      continue;
    }

    if (one.k !== "obj" || one.tag === "doc") {
      if (one.k === "unk" && one.type === "string") more = true;
      continue;
    }

    for (const [name, value] of one.props) {
      const isMissing = value.k === "prim" && value.v === undefined;
      if (isMissing || !/^[\w$-]{1,100}$/.test(name)) continue;
      const inner =
        name === "data"
          ? optionsOf(value).filter((part): part is Obj => part.k === "obj" && part.tag !== "doc")
          : [];
      const names = inner.flatMap((part) => [...part.props.keys()]);
      if (names.length === 0) fields.add(name);
      for (const own of names) if (/^[\w$-]{1,100}$/.test(own)) fields.add(`${name}.${own}`);
    }

    const [text] = ["message", "error", "msg", "errors"]
      .map((name) => one.props.get(name))
      .filter((value) => value && !isNullish(value));
    take(text);
  }

  return {
    messages: [...messages].slice(0, MAX_MESSAGES),
    more: more || messages.size > MAX_MESSAGES,
    fields: [...fields].slice(0, MAX_FIELDS),
  };
}

const isPassportSession = ({ pkg, chain }: Lib) => pkg === "passport" && chain[0] === "session";

const fromOf = ({ via, where }: Answer): Where => (via ? via.thrown.where : where) ?? [];

/** The check that gave this answer. */
const checkOf = (answer: Answer): StepNode | null =>
  fromOf(answer)
    .map(({ node }) => node)
    .find((node) => node?.kind === "check") ?? null;

/** It depends on a cookie, a header or a session. */
const asksWho = (answer: Answer): boolean =>
  fromOf(answer).some(({ control }) => control.some(({ auth }) => auth));

const isBroken = ({ status }: Answer) =>
  optionsOf(status).every((one) => isNum(one) && one.v >= 500);

const addressesOf = (to: Val) => optionsOf(to).map((one) => (isStr(one) ? one.v : HOLE));

/** The same answer, found by another way through the code. */
const keyOf = ({ status, to, where }: Answer): string =>
  JSON.stringify([
    where[0]?.place,
    optionsOf(status).map((one) => (isNum(one) ? one.v : null)),
    to && addressesOf(to),
  ]);

/**
 * Whether an answer turns somebody away because of a login. "login": it says so. "maybe": it
 * depends on who is asking, or a check sends to an address that nobody knows.
 */
function sendsAway(answer: Answer): "login" | "maybe" | null {
  const { status, to } = answer;
  const control = fromOf(answer).flatMap((level) => [...level.control]);
  const thrown = [answer.via?.thrown, ...control.map(({ caught }) => caught)];
  const isCheck = checkOf(answer) !== null;
  if (optionsOf(status).some((one) => isNum(one) && (one.v === 401 || one.v === 403)))
    return "login";
  if (
    (to !== null || isCheck) &&
    thrown.some((one) => one?.value.k === "obj" && TOKENS.has(one.value.data?.pkg as string))
  )
    return "login";
  if (to === null) return null;
  const addresses = addressesOf(to);
  if (addresses.some((one) => LOGIN_ADDRESS.test(one))) return "login";
  if (control.some(({ auth }) => auth)) return "maybe";
  if (isCheck && fromOf(answer).some(({ asked }) => asked)) return "maybe";
  return isCheck && addresses.includes(HOLE) ? "maybe" : null;
}

/** An answer that gives what was asked for. */
const isGood = (answer: Answer): boolean =>
  !saysNo(answer.body) &&
  sendsAway(answer) !== "login" &&
  optionsOf(answer.status).some((one) => isNum(one) && one.v < 400);

/** Middleware that lets everybody through: `passport.initialize()` is one as well. */
const isPreparing = ({ pkg, chain }: Lib): boolean =>
  isSetup(pkg) || (pkg === "passport" && /^(initialize|session)$/.test(chain[0] ?? ""));

interface Refusal {
  control: readonly Control[];
  /** The same, and what led to an error that was caught before: an own `asyncHandler`. */
  reason: readonly Control[];
  status: number | null;
  /** The check that answered. Null: it was the work itself. */
  node: StepNode | null;
}

/** What decided, also if it was an error that somebody caught and made an answer of. */
function reasonsOf(where: Where, depth = 0): Control[] {
  const control = where.flatMap((level) => [...level.control]);
  const before = control.flatMap(({ caught }) =>
    caught?.where && depth < 4 ? reasonsOf(caught.where, depth + 1) : [],
  );
  return [...before, ...control];
}

function lockOf(
  answers: readonly Refusal[],
  fact: RouteFact,
  position: ReadonlyMap<StepNode, number>,
  /** Every check could be followed to its end. */
  isComplete: boolean,
): LockFact {
  const at = fact.steps.find(({ kind }) => kind === "controller")?.place ?? fact.place;
  let place: Spot | null = null;
  let role: string | null = null;
  /** Something can turn a request away, but not for certain because of a login. */
  let isOpen = !isComplete;

  for (const { control, reason, status, node } of answers) {
    if (!node) {
      // The controller looks itself: nothing but the login may decide about it.
      if (status !== 401 && status !== 403) continue;
      const asked = control.filter(({ caught }) => caught === null);
      const own = asked.filter((one) => one.auth);
      if (own.length > 0 && own.length === asked.length) place ??= at;
      else if (own.length > 0) isOpen = true;
      continue;
    }
    const step = fact.steps[position.get(node) ?? -1];
    if (!step) continue;
    const isAuth = reason.some((one) => one.auth);
    const isNo = status !== null && status >= 400 && status !== 429;

    if (status === 401 || (isAuth && status !== null && status !== 429)) place ??= step.place;
    const last = reason.filter(({ caught }) => caught === null).at(0);

    if ((isAuth || isNo) && last?.holds === (last?.isNot === true)) {
      // A compared text is a role only if the field it is compared with holds one.
      const known =
        last?.cmp !== undefined && isRoleField(last.cmpOf)
          ? last.cmp
          : [...(last?.names ?? [])].map(roleOfFlag).find(Boolean);
      if (known !== undefined && isRoleName(known)) {
        role ??= known;
        place ??= step.place;
      }
    }
  }

  return place === null
    ? { login: isOpen ? "unknown" : "not_required", role: null, place: null }
    : { login: "required", role, place };
}

const HEALTH = /^(health|healthz|healthcheck|health-check|ping|ready|readyz|live|livez|status)$/i;

function purposeOf(fact: RouteFact, found: FoundRoute): RouteFact["purpose"] {
  const parts = fact.path.split("/").filter((part) => part !== "");
  if (
    parts.some((part) => /webhook/i.test(part)) ||
    fact.steps.some(({ name }) => /webhooks?\.constructEvent$/.test(name))
  ) {
    return "webhook";
  }
  if (fact.method === "GET" && HEALTH.test(parts.at(-1) ?? "") && parts.length <= 3)
    return "health";
  const isAnything = parts.length === 0 || /^(\*|\/?\{?\*)/.test(parts[0] ?? "");
  return (fact.method === "GET" || fact.method === "ALL") && isAnything && found.isDirect
    ? "website"
    : "api";
}

export type { FoundRoute };
