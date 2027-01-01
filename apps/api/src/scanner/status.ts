import { type Val, isNum, optionsOf, prim, unk } from "./values.js";

/** The official texts. The scanner may not load `node:http`, which could open a connection. */
const STATUS_CODES: Record<string, string> = {
  "100": "Continue",
  "101": "Switching Protocols",
  "102": "Processing",
  "103": "Early Hints",
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "203": "Non-Authoritative Information",
  "204": "No Content",
  "205": "Reset Content",
  "206": "Partial Content",
  "207": "Multi-Status",
  "208": "Already Reported",
  "226": "IM Used",
  "300": "Multiple Choices",
  "301": "Moved Permanently",
  "302": "Found",
  "303": "See Other",
  "304": "Not Modified",
  "305": "Use Proxy",
  "307": "Temporary Redirect",
  "308": "Permanent Redirect",
  "400": "Bad Request",
  "401": "Unauthorized",
  "402": "Payment Required",
  "403": "Forbidden",
  "404": "Not Found",
  "405": "Method Not Allowed",
  "406": "Not Acceptable",
  "407": "Proxy Authentication Required",
  "408": "Request Timeout",
  "409": "Conflict",
  "410": "Gone",
  "411": "Length Required",
  "412": "Precondition Failed",
  "413": "Payload Too Large",
  "414": "URI Too Long",
  "415": "Unsupported Media Type",
  "416": "Range Not Satisfiable",
  "417": "Expectation Failed",
  "418": "I'm a Teapot",
  "421": "Misdirected Request",
  "422": "Unprocessable Entity",
  "423": "Locked",
  "424": "Failed Dependency",
  "425": "Too Early",
  "426": "Upgrade Required",
  "428": "Precondition Required",
  "429": "Too Many Requests",
  "431": "Request Header Fields Too Large",
  "451": "Unavailable For Legal Reasons",
  "500": "Internal Server Error",
  "501": "Not Implemented",
  "502": "Bad Gateway",
  "503": "Service Unavailable",
  "504": "Gateway Timeout",
  "505": "HTTP Version Not Supported",
  "506": "Variant Also Negotiates",
  "507": "Insufficient Storage",
  "508": "Loop Detected",
  "509": "Bandwidth Limit Exceeded",
  "510": "Not Extended",
  "511": "Network Authentication Required",
};

/** Packages that only give names to the numbers of HTTP: `StatusCodes.UNAUTHORIZED` is 401. */
const PACKAGES = /^(http-status-codes|http-status|statuses|http-response-status-code)$/;

/** Names that do not come from the official text. */
const OTHERS: Record<string, number> = {
  IM_A_TEAPOT: 418,
  INSUFFICIENT_SPACE_ON_RESOURCE: 419,
  METHOD_FAILURE: 420,
  MOVED_TEMPORARILY: 302,
  REQUESTED_RANGE_NOT_SATISFIABLE: 416,
  REQUEST_ENTITY_TOO_LARGE: 413,
  REQUEST_TOO_LONG: 413,
  REQUEST_URI_TOO_LONG: 414,
  SERVER_ERROR: 500,
};

const named = new Map<string, number>([
  ...Object.entries(STATUS_CODES).map(
    ([code, text = ""]) =>
      [
        text
          .replaceAll("'", "")
          .replace(/[^a-z]+/gi, "_")
          .toUpperCase(),
        Number(code),
      ] as const,
  ),
  ...Object.entries(OTHERS),
]);

/** A constant of such a package, or its text for a number. Undefined: it is not one of them. */
export function statusConstant(
  pkg: string,
  chain: readonly string[],
  name: string,
): Val | undefined {
  if (!PACKAGES.test(pkg)) return undefined;
  if (/^[1-5]\d\d(_(NAME|MESSAGE))?$/.test(name)) {
    const text = STATUS_CODES[name.slice(0, 3)];
    return text === undefined ? undefined : prim(text);
  }
  const code = named.get(name);
  if (code === undefined) return undefined;
  return chain.at(-1) === "ReasonPhrases" ? prim(STATUS_CODES[code]) : prim(code);
}

/** `getReasonPhrase(404)` */
export function statusCall(pkg: string, last: string, [first]: readonly Val[]): Val | undefined {
  if (!PACKAGES.test(pkg)) return undefined;
  if (last !== "getReasonPhrase" && last !== "getStatusText") return unk();
  const all = first ? optionsOf(first) : [];
  const [only] = all;
  return all.length === 1 && only && isNum(only) && STATUS_CODES[only.v]
    ? prim(STATUS_CODES[only.v])
    : unk({ type: "string", truthy: true });
}
