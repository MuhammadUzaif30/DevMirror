import { isUtf8 } from "node:buffer";

/**
 * How code of a repository looks when it is sent to the AI: only text files of a
 * normal size, every line with its number, and without what looks like a secret or
 * an email address. The limits in the patterns are there because a stranger wrote
 * the code: without them, a long line could keep the worker busy for minutes.
 */

export const MAX_CODE_FILE_BYTES = 200_000;
const MAX_LINE_LENGTH = 400;

/** Files that exist to hold secrets. Never sent, whatever is in them. */
const SECRET_FILE =
  /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|\.htpasswd|id_[a-z0-9]+|[^/]*\.(?:pem|key|p12|pfx|jks|keystore))$/i;

const SECRETS = [
  /\b(?:sk|pk|rk|whsec)_(?:live|test)?_?[A-Za-z0-9]{12,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bAIza[\w-]{30,}/g,
  /\bAQ\.[\w-]{20,}/g,
  /\bGOCSPX-[\w-]{10,}/g,
  /\bya29\.[\w-]{10,}/g,
  /\bgh[a-z]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\bSG\.[\w-]{10,200}\.[\w-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{12,}/g,
  /\beyJ[\w-]{10,500}\.[\w-]{5,}\.?[\w-]*/g,
  /-----BEGIN [A-Z0-9 ]{1,40}-----[\s\S]{0,8000}?-----END [A-Z0-9 ]{1,40}-----/g,
];
/** The password in "mongodb+srv://name:password@host". */
const IN_ADDRESS = /([a-z+]{1,20}:\/\/[^\s:/@"'`]{0,200}:)[^\s@"'`$]{1,500}(?=@)/g;
/** `apiKey: "…"`, `JWT_SECRET = '…'`. */
const NAMED =
  /((?:secret|passw(?:or)?d|pass|api_?key|token|auth)\w{0,40}["']?\s{0,20}[:=]\s{0,20})(["'`])[^"'`\s]{8,}\2/gi;
/** A password that a page shows as an example. */
const SHOWN_PASSWORD = /\b(passw(?:or)?d\s{0,20}:\s{0,20})[^\s<{"'`,;()]{1,200}(?=\s{0,20}<)/gi;
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,100}\.[\w.]{0,100}\w/g;
const QUOTED_BLOB = /(["'`])([\w+=-]{32,})\1/g;
const REMOVED = "[removed]";

/** Letters and digits without a meaning: more likely a key than a name. */
const looksRandom = (text: string) => /\d/.test(text) && /[a-z]/i.test(text);

export function withoutSecrets(text: string): string {
  let clean = text;

  for (const secret of SECRETS) {
    clean = clean.replace(secret, REMOVED);
  }

  return clean
    .replace(IN_ADDRESS, `$1${REMOVED}`)
    .replace(NAMED, `$1$2${REMOVED}$2`)
    .replace(SHOWN_PASSWORD, `$1${REMOVED}`)
    .replace(EMAIL, "[email removed]")
    .replace(QUOTED_BLOB, (all: string, _quote: string, blob: string) =>
      looksRandom(blob) ? `"${REMOVED}"` : all,
    );
}

/** Whether a file may be a part of a question at all, from what the analysis knows. */
export const maySend = (path: string, sizeBytes: number): boolean =>
  sizeBytes <= MAX_CODE_FILE_BYTES && !SECRET_FILE.test(path);

/** The lines of a file, or undefined if it is not a text. */
export function codeLines(bytes: Uint8Array): string[] | undefined {
  if (bytes.byteLength > MAX_CODE_FILE_BYTES || !isUtf8(bytes)) {
    return undefined;
  }

  return (
    withoutSecrets(Buffer.from(bytes).toString("utf8"))
      // Long lists of CSS classes and drawings say nothing about what something is for.
      .replace(/className=(["'])[^"']{25,}\1/g, 'className="…"')
      .replace(/\bd="[^"]{60,}"/g, 'd="…"')
      .split("\n")
      .map((line) => line.trimEnd().slice(0, MAX_LINE_LENGTH))
  );
}

export const numbered = (lines: readonly string[]): string =>
  lines.map((line, index) => `${index + 1}| ${line}`).join("\n");
