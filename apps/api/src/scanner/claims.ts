import { type Code, K, childrenOf } from "./code.js";

/**
 * What the whole code of a server says about its tokens and its names. Read once, before
 * anything is followed.
 */

function* piecesOf(code: readonly Code[]): Generator<Code> {
  const queue = [...code];
  for (let piece = queue.pop(); piece; piece = queue.pop()) {
    yield piece;
    // One by one: a list with 200,000 entries is too long for a single call.
    for (const child of childrenOf(piece)) queue.push(child);
  }
}

const isRequest = (code: Code | undefined) =>
  code?.[0] === K.Id && /^_?(req|request|ctx)$/i.test(code[1] as string);

const isNamed = (code: Code | undefined, name: string) =>
  code !== undefined &&
  ((code[0] === K.Id && code[1] === name) || (code[0] === K.Member && code[2] === name));

/** `user._id`, `user.id`, `user._id.toString()`: an entry always has one. */
function isId(value: Code): boolean {
  if (value[0] === K.Member) return value[2] === "_id" || value[2] === "id";
  const callee = value[0] === K.Call ? (value[3] as Code) : undefined;
  return (
    callee?.[0] === K.Member &&
    /^to(String|HexString)$/.test(callee[2] as string) &&
    isId(callee[1] as Code)
  );
}

function usesTokens(code: readonly Code[]): boolean {
  for (const one of piecesOf(code)) {
    if (one[0] === K.ImportFrom && one[1] === "jsonwebtoken") return true;
    if (
      one[0] === K.Call &&
      isNamed(one[3] as Code, "require") &&
      (one[4] as Code[])[0]?.[1] === "jsonwebtoken"
    )
      return true;
  }
  return false;
}

/**
 * The IDs that are in every token the project signs: `jwt.sign({ id: user._id }, …)`. A token
 * that was verified has them, so `if (!req.user.id)` after the login check is never true. Nothing
 * is said if one of the tokens cannot be read here.
 */
export function claimsOf(
  files: Iterable<readonly [path: string, code: readonly Code[]]>,
): readonly string[] {
  let claims: string[] | undefined;
  for (const [, code] of files) {
    if (!usesTokens(code)) continue;
    const pieces = [...piecesOf(code)];
    const given = new Map<string, (Code | 0)[]>();
    for (const one of pieces) {
      if (one[0] !== K.Var) continue;
      for (const [pattern, value] of one[1] as [Code, Code | 0][]) {
        if (pattern[0] !== K.Id) continue;
        const name = pattern[1] as string;
        const values = given.get(name);
        if (values) values.push(value);
        else given.set(name, [value]);
      }
    }

    for (const one of pieces) {
      if (one[0] !== K.Call || !isNamed(one[3] as Code, "sign")) continue;
      const [payload] = one[4] as Code[];
      const all: (Code | 0)[] =
        payload?.[0] === K.Id ? (given.get(payload[1] as string) ?? []) : [payload ?? 0];
      if (all.length === 0) return [];
      for (const value of all) {
        if (value === 0 || value[0] !== K.Obj) return [];
        const ids = (value[3] as [string | Code | 0, Code][]).flatMap(([name, own]) =>
          typeof name === "string" && isId(own) ? [name] : [],
        );
        claims = claims ? claims.filter((name) => ids.includes(name)) : ids;
      }
    }
  }
  return claims ?? [];
}

/** What Node.js gives to every file. */
const GIVEN = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  ..."require module exports __dirname __filename arguments undefined".split(" "),
]);

/** What Node.js, Express and the usual packages put into a request. */
const OF_REQUEST = new Set(
  `_body aborted accepts acceptsCharsets acceptsEncodings acceptsLanguages addListener
    app auth baseUrl body busboy clientIp closed complete compose connection cookies csrfToken
    destroy destroyed device drop emit errored eventNames every fields file files filter
    find fingerprint flash flatMap forEach fresh geoip get getMaxListeners header
    headers headersDistinct host hostname httpVersion i18n id ip ips is isAuthenticated
    isPaused isUnauthenticated iterator language languages listenerCount listeners
    locale log logIn login logOut logout map method next off oidc on once originalUrl
    param params path pause pipe prependListener prependOnceListener protocol push query
    range rateLimit rawBody rawHeaders rawListeners rawTrailers read readable
    readableAborted readableBuffer readableDidRead readableEncoding readableEnded
    readableFlowing readableHighWaterMark readableLength readableObjectMode reduce
    removeAllListeners removeListener res resume route sanitize secret secure session
    sessionID sessionOptions sessionStore setEncoding setMaxListeners setTimeout signal
    signedCookies socket some stale statusCode subdomains t take timedout toArray token
    trailers trailersDistinct unpipe unshift url user useragent wrap xhr`.split(/\s+/),
);

/** `global.io = …` makes a name for every file. */
const isGlobal = (code: Code | undefined) =>
  code?.[0] === K.Id && /^(global|globalThis|window|self|root|GLOBAL)$/.test(code[1] as string);

/** Packages that make names for every file, such as `shelljs/global`. */
const MAKES_NAMES = /\/globals?(\.js)?$|polyfill|isomorphic|(^|[-/])shims?$|^(should|zx)(\/|$)/;

export interface NamesOf {
  /**
   * Names that are used, but made nowhere: `date.now()` is an error. A name without `const` in
   * one file is there for all of them.
   */
  isUnmade: (path: string, name: string) => boolean;
  /** Whether something can put this into a request: `req.student = …`. */
  isPutInRequest: (name: string) => boolean;
}

export function namesOf(files: Iterable<readonly [path: string, code: readonly Code[]]>): NamesOf {
  /** Everything that is given to some object by its name. */
  const put = new Set<string>();
  const unmade = new Map<string, Set<string>>();
  /** Without `const`: there for every file. */
  const loose = new Set<string>();
  let made = new Set<string>();
  /** `req[name] = value` can be anything. */
  let hasOpen = false;
  /** So can `global[name] = value`, or something else that gets all of `global`. */
  let isAnyMade = false;
  const madeBy = (pattern: unknown): void => {
    if (!Array.isArray(pattern) || typeof pattern[0] !== "number") return;
    const code = pattern as unknown as Code;
    if (code[0] === K.Id) made.add(code[1] as string);
    else if (code[0] === K.ObjPattern) {
      for (const [, inner] of code[1] as [unknown, unknown][]) madeBy(inner);
      madeBy(code[2]);
    } else if (code[0] === K.ArrPattern) {
      for (const inner of code[1] as unknown[]) {
        madeBy(Array.isArray(inner) && typeof inner[0] !== "number" ? inner[0] : inner);
      }
      madeBy(code[2]);
    } else if (code[0] === K.Default || code[0] === K.Rest) madeBy(code[1]);
  };

  for (const [path, code] of files) {
    // TypeScript would not accept such a name, and has other ways to make one.
    const isPlain = /\.[cm]?jsx?$/.test(path);
    const used = new Set<string>();
    made = new Set();
    /**
     * How often all of `global` is meant, and not one name of it. `const root = createRoot(…)` is
     * something else with the same name.
     */
    const globals = new Map<string, number>();
    const count = (name: Code, by: number) =>
      globals.set(name[1] as string, (globals.get(name[1] as string) ?? 0) + by);
    for (const one of piecesOf(code)) {
      switch (one[0]) {
        case K.Id:
          if (isPlain) used.add(one[1] as string);
          if (isGlobal(one)) count(one, 1);
          break;
        case K.Member:
          if (isGlobal(one[1] as Code)) {
            count(one[1] as Code, -1);
            loose.add(one[2] as string);
          }
          break;
        case K.Var:
          for (const [pattern] of one[1] as unknown[][]) madeBy(pattern);
          break;
        case K.Fn:
          made.add(one[3] as string);
          for (const pattern of one[4] as unknown[]) madeBy(pattern);
          break;
        case K.Class:
          made.add(one[3] as string);
          break;
        case K.Assign:
          if ((one[2] as Code)[0] === K.Id) loose.add((one[2] as Code)[1] as string);
          else madeBy(one[2]);
          if ((one[2] as Code)[0] === K.Member) put.add((one[2] as Code)[2] as string);
          else if ((one[2] as Code)[0] === K.Index) hasOpen ||= isRequest((one[2] as Code)[1]);
          break;
        case K.Call:
          if (isNamed(one[3] as Code, "require")) {
            isAnyMade ||= MAKES_NAMES.test(String((one[4] as Code[])[0]?.[1]));
          }
          // `Object.assign(req, …)`, `Object.defineProperty(req, …)`
          hasOpen ||=
            /^(assign|definePropert(y|ies))$/.test((one[3] as Code)[2] as string) &&
            isRequest((one[4] as Code[])[0]);
          break;
        case K.ForOf:
          madeBy(one[1]);
          break;
        case K.Try:
          madeBy(one[2]);
          break;
        case K.ImportFrom:
          isAnyMade ||= MAKES_NAMES.test(one[1] as string);
          for (const [, local] of one[2] as [string, string][]) made.add(local);
          break;
        default:
      }
    }
    isAnyMade ||= [...globals].some(([name, times]) => times > 0 && !made.has(name));
    const names = [...used].filter((name) => !made.has(name) && !GIVEN.has(name));
    if (names.length > 0) unmade.set(path, new Set(names));
  }
  return {
    isUnmade: (path, name) =>
      !isAnyMade && unmade.get(path)?.has(name) === true && !loose.has(name),
    isPutInRequest: (name) => hasOpen || put.has(name) || OF_REQUEST.has(name),
  };
}
