import { HOLE } from "./values.js";

/**
 * The only texts of the source that may leave the scanner (ADR 0008): messages
 * of traced answers and errors. The worker checks every one of them again.
 */

export const MAX_MESSAGE = 200;

/** Printable characters only: no line breaks, control or direction characters, no gaps in Unicode. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;

const SECRETS: readonly RegExp[] = [
  // Well-known shapes: keys of GitHub, Stripe, AWS, Google, Slack, OpenAI and others.
  /\b(gh[pousr]_|github_pat_|sk_|pk_|rk_|whsec_|sk-|xox[abeoprs]-|AKIA|ASIA|AIza|ya29\.|glpat-|npm_|SG\.)[\w.-]{8,}/,
  /-----BEGIN/,
  /\beyJ[\w-]{8,}\.[\w-]{4,}/,
  // An address with a password in it, or any address of a database.
  /\b[a-z][a-z\d+.-]*:\/\/[^\s/@]*:[^\s/@]*@/i,
  /\b(mongodb(\+srv)?|postgres(ql)?|mysql|redis|amqp)s?:\/\//i,
  // password=…, "token: …" with something that is not a word after it.
  /\b(pass(word|wd|phrase)?|secret|token|api[_-]?key|auth|credential)s?\s*[=:]\s*["']?(?=\S*\d)\S{6,}/i,
];

/** Long runs of letters and digits without a blank are keys, not words. */
const randomRuns = (text: string): string[] =>
  (text.match(/[A-Za-z\d+/_=-]{20,}/g) ?? []).filter((run) => {
    const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(run)).length;
    return run.length >= 32 ? kinds >= 2 || /^[\da-f]+$/i.test(run) : kinds === 3;
  });

const hasShape = (text: string): boolean => SECRETS.some((pattern) => pattern.test(text));

export const looksSecret = (text: string): boolean => hasShape(text) || randomRuns(text).length > 0;

/**
 * Names in code and paths have no blanks: `/teachers/changeApprovalStatus/:id` is as
 * long as a key, but made of words. The words of a random text have two or three
 * letters on average.
 */
const MIN_WORD = 3.6;

function isMadeOfWords(run: string): boolean {
  const words = run.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? [];
  return words.join("").length >= MIN_WORD * words.length;
}

/** The same question for a name in code, or the path of a page or a route. */
export const isSecretName = (name: string): boolean =>
  hasShape(name) || randomRuns(name).some((run) => !isMadeOfWords(run));

/** `admin`, `super-admin`, `Clinic Manager`: the name of a role, as a lock shows it. */
export const isRoleName = (name: unknown): name is string =>
  typeof name === "string" &&
  /^[A-Za-z][A-Za-z\d]*([ _-][A-Za-z\d]+){0,3}$/.test(name) &&
  name.length <= 40 &&
  !isSecretName(name);

/**
 * `user.isAdmin` names a role. `user.isActive` and `user.isRefunded` do not, and
 * `isOwner` or `isAuthor` mostly asks whether something belongs to the user.
 */
const ROLE_FLAG =
  /^is((?:Super)?(?:Admin|Administrator)|Seller|Vendor|Supplier|Doctor|Nurse|Patient|Teacher|Instructor|Tutor|Student|Moderator|Manager|Staff|Employee|Employer|Recruiter|Candidate|Driver|Captain|Rider|Editor|Customer|Buyer|Agent|Librarian|Landlord|Tenant)$/;

/** The role in the name of a field: `isAdmin` is "admin". */
export const roleOfFlag = (name: string): string | undefined =>
  ROLE_FLAG.exec(name)?.[1]?.toLowerCase();

/** What says which role somebody has: `user.role`, `req.user.userType`. */
export const isRoleField = (names: string | undefined): boolean =>
  (names ?? "")
    .split(" ")
    .some((name) => /^((user|account|member)?_?(roles?|type)|rank|permissions?)$/i.test(name));

/** True for a text that may be stored and shown. */
export const isMessage = (text: unknown): text is string =>
  typeof text === "string" &&
  text !== "" &&
  text.trim() === text &&
  // By characters, not by halves of them.
  [...text].length <= MAX_MESSAGE &&
  !UNPRINTABLE.test(text) &&
  !looksSecret(text);

/** The text with "…" for what is only known at runtime, or null if it must not leave. */
export function textAllowed(raw: string): string | null {
  const text = raw
    .replaceAll("…", "...")
    .replace(/[\s]+/g, " ")
    .replaceAll(HOLE, "…")
    .replace(/…(\s*…)+/g, "…")
    .trim();
  // Only a gap says nothing.
  return /[\p{L}\p{N}]/u.test(text) && isMessage(text) ? text : null;
}
