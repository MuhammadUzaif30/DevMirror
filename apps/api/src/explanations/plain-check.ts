/**
 * What an AI may not say about a project, checked by plain code. A text that
 * fails is dropped, and the page shows only the traced facts.
 *
 * 1. Topics where a small mistake does harm: login, permissions and roles,
 *    whether a payment succeeded, and security. The facts say these better.
 *    That people type in a password may be said, and nothing else about it.
 * 2. Things that the traced facts contradict: a number that is nowhere, an
 *    email that nothing sends, a deletion that does not happen, a page that
 *    sends nothing, a role that the route does not ask for.
 *
 * It cannot see if a text is right. It has no imports, so that the model test
 * outside of this repository can use exactly this file.
 */

export type TextProblem =
  | "login"
  | "permission"
  | "payment"
  | "security"
  | "unknown_number"
  | "no_email_sent"
  | "nothing_deleted"
  | "nothing_sent"
  | "other_role"
  | "other_script";

/** What is known about the thing that a text describes. Null: not known, so not checked. */
export interface TextFacts {
  /** What the AI was given about this thing: every number has to be in there or in `code`. */
  given: string;
  /** What it was given about everything in the same question. Read once for all its texts. */
  code?: string;
  /** Names of everything the server does for it, if it was traced without a gap. */
  serverSteps: readonly string[] | null;
  /** How many requests a page can start, if no request of the project is without a start. */
  requests: number | null;
  /** The role that its lock asks for, or "" if it asks for none. */
  role: string | null;
  /** Every role that a lock of the project asks for. */
  projectRoles: readonly string[];
}

const LOGIN =
  /\b(?:(?:log|sign)(?:s|ed|ged|ing|ging)?[ -](?:(?:the |an? )?\w+ )?(?:back )?(?:in|out)|log(?:s|ged|ging)? on|log(?:ins?|outs?|ons?)|(?<!(?:checkout|billing|payment|portal|stripe) )sessions?|passwords?|credentials?|authenticat\w*|tokens?|jwts?|otps?|passcodes?|one-time|identity)\b/i;

const PERMISSION =
  /\b(?:permissions?|permitted|privileges?|(?:un)?authori[sz]\w*|unauthori[sz]ed|(?:gain|get|has|have|give|grant|block|restrict|limit|control)\w* access|access to|(?:not )?allowed to|restrict\w*|roles?|admin\w*|only (?:the |an? |for )?(?:\w+ )?(?:people|persons?|members?|visitors?|owners?|staff|creators?|accounts?)|(?:lets|allows|letting|allowing|open to|available to|for) (?:anyone|anybody|everyone|everybody)|(?:shared with|visible to|shown to|hidden from)|(?:anyone|anybody|everyone|everybody|nobody|no one|owners?|moderators?|managers?|staff|others|other \w+)(?: else)? (?:can|cannot|may)|rights? to)\b/i;

const PAYMENT =
  /\b(?:(?:un)?paid(?! (?:plans?|tiers?|subscriptions?))|refund\w*|money|charg(?:e|es|ed|ing)|free of charge|(?:payment|checkout|purchase)s? (?:\w+ ){0,2}(?:succe\w*|complet\w*|confirm\w*|arriv\w*|receiv\w*|finish\w*|went through|goes through|fail\w*|accept\w*|approv\w*|declin\w*|done|made|is safe)|debit\w*|(?:successful|confirm|verif|finish|complet|receiv|record|process)\w* (?:\w+ ){0,3}(?:payment|purchase|checkout)s?)\b/i;

const SECURITY =
  /\b(?:safe(?:ly|ty|r)?|(?:in)?secur\w*|protect\w*|scrambl\w*|hash\w*|encrypt\w*|attack\w*|hack\w*|abus\w*|inject\w*|steal\w*|stolen|hijack\w*|fraud\w*|malicious|guess\w*|(?:nobody|no one|cannot|can't) (?:can |be )?read)\b/i;

/**
 * Words that look like a rule about people and are none. Each is one narrow way to say it:
 * what is not exactly like this stays forbidden.
 */
const FAST_FOR_EVERYONE =
  /\b(?:responsive|fast|quick|smooth) for (?:everyone|everybody)(?=[.!]|$)/gi;
const CLOSED_PAGE =
  /\b(?:expires?|closes?) (?:the |an? )?(?:\w+ )?page,? so (?:that )?(?:nobody|no one) can (?:use|open) it after (?!that\b|this\b)(?![^.]*\b(?:except|unless|without|but|only|private|owners?|accounts?|links?|codes?|invit\w*|block\w*)\b)/gi;
/**
 * A password that somebody types in is a part of a form, and a text without it would be wrong.
 * Everything else about a password stays forbidden, and nobody can list all of that. So this is
 * the other way round: only a sentence of exactly one known shape may name it. Somebody types
 * in, or a form asks for, a list of fields, and then the sentence ends, or a page opens or
 * something new is saved.
 */
const PASSWORD = String.raw`(?:(?:an?|the|their|his|her|old|new|current|chosen|first) )*passwords?(?: (?:again|twice))?`;
const FIELD = String.raw`(?:(?:an?|the|their|his|her|its|some) (?!old one)(?:[\w'-]+ ){0,2}[\w'-]+(?: from the e-?mail)?|(?:(?:new|old|first|last|full|user|phone|home|street|e-?mail|short) )*(?:names?|address(?:es)?|e-?mails?|numbers?|photos?|pictures?|images?|birthdays?|ages?|gender|city|codes?(?: from the e-?mail)?|subjects?|details|roles?|new one))`;
const AND = String.raw`(?:, (?:and |or )?| and | or )`;
const FIELDS = String.raw`(?:${FIELD}${AND})*${PASSWORD}(?:${AND}(?!an? new \w+ (?:is|are|opens?)\b)${FIELD})*`;
const TYPES = String.raw`(?:takes?|types?(?: in)?|typing(?: in)?|enters?|fill(?:s|ing)? (?:in|out)|puts? in|asks? for|submits?|receives?|chooses?|picks?|collects?|fields for|form (?:for|with)(?: fields for)?|sign up with|(?:creates?|registers?|makes?|adds?) an? (?:new )?(?:[\w-]+ ){1,2}(?:with|from))`;
const PLACE = String.raw`(?: here| first| that (?:[\w'-]+ ){1,3}(?:typed?|have typed|has typed|fills?|filled) in| from (?:the|a) form| in (?:the|a|this) form| (?:for|of) (?:the|an?) new [\w-]+(?: account)?)?`;
const THEN = String.raw`(?:,? (?:and|then)(?: then)? (?:(?:saves?|creates?|adds?|registers?|makes?) an? new (?!password)[\w-]+(?: account)?|(?:opens?|finds?|sees?|go(?:es)? to|leads? to) (?:the|their|an?) (?:[\w'-]+ ){0,4}(?:page|list|dashboard|overview|form)(?: of (?:[\w'-]+ ){0,2}[\w'-]+)?(?: next)?|(?:clicks?|press(?:es)?) (?!yes\b)[\w'-]+(?: [\w'-]+){0,3}))?`;
/** The server types nothing. What it does with a password is its own business. */
const MACHINE = String.raw`(?:it|this|that|which|server|app|api|back-?end|code|database|browser|system|program|controller|service|model|function|check|owner|admin|website|site|dashboard|page|list|account|password|key|session)s?`;
const PERSON = String.raw`(?:(?:the|an?|every|each|all|new|other) ){0,2}(?!(?:${MACHINE}|not|never|no|nobody|cannot|without|only|once|if|when|then|whoever|must)\b)[\w-]+`;
/** Who does it, or what they do before it on the same form. */
const BEFORE = String.raw`(?:(?:${PERSON} (?:can )?)?(?:(?:changes?|clicks?|opens?|chooses?|picks?|uploads?) (?:(?!(?:account|password)s?\b)[\w'-]+ ){1,4}and )?|(?:the |this )?(?:page|form) |(?:lets?|helps?) ${PERSON} |(?:here|there),? (?:${PERSON} )?|(?:shows?|has|opens?) (?:an? )?|an? (?:short )?(?=form ))`;
const TYPED_IN = new RegExp(
  `^(?:${BEFORE}${TYPES} ${FIELDS}${PLACE}${THEN}|(?:reads?|gets?|receives?) ${FIELDS} from (?:the|a) form|${FIELDS} are (?:typed|filled) in(?: here)?)[.;:!?]?$`,
  "i",
);
/** What comes after it may only say where people go next: "They see the list of books next." */
const GOES_ON = new RegExp(
  String.raw`^(?:then |after that,? |next,? )?${PERSON} (?:(?:can|then|also|now|next) ){0,2}(?:sees?|opens?|finds?|go(?:es)? (?:on |back )?to|lands? on|comes? to|clicks?|press(?:es)?) (?:the|their|an?) (?![^.!]*\b(?:accounts?|passwords?|once|if|when|after|until|unless|because|since|only|without|verified|correct|right)\b)[\w' -]+[.!]?$`,
  "i",
);
const withoutTypedPassword = (text: string) =>
  text
    .replace(/’/g, "'")
    .split(/(?<=[.;:!?])\s+/)
    .map((sentence, i, all) =>
      TYPED_IN.test(sentence) &&
      all.slice(i + 1).every((next) => GOES_ON.test(next) && !/\bpasswords?\b/i.test(next))
        ? sentence.replace(/\bpasswords?\b/gi, "this")
        : sentence,
    )
    .join(" ");

const withoutLookalikes = (text: string) =>
  text.replace(FAST_FOR_EVERYONE, "").replace(CLOSED_PAGE, "");

const GENUINE = /\bgenuine\b/i;
/** Says that a message is checked, and not that it is so. Never of a person or a payment. */
const CHECKS_IF_GENUINE =
  /\b(?:checks?|asks? (?:\w+ ){1,3}to check) (?:that|if|whether) (?:the|an?|this) (?:confirmation|message|notice|proof) is genuine\b/gi;
/**
 * Functions of libraries that really check who a message is from. A name that the project
 * itself has chosen, such as `verifyPayment`, proves nothing.
 */
const REAL_CHECK = /\b(?:verifyIdToken|constructEvent(?:Async)?)\b/;

const NUMBERS: Record<string, string> = {
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  fifteen: "15",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  hundred: "100",
};

const NEGATED = /\b(?:not|no|never|nothing|without|nobody|cannot|doesn't|isn't)\b/i;
/**
 * "links it by email" says how something is found, and "sent to or from their email"
 * is an address: neither says that the app sends an email.
 */
const MAIL_AS_ADDRESS =
  /\b(?:(?:finds?|matches|links?|identifies|recogni[sz]es|looks? up) (?:it|them|(?:the |an? )?(?:existing )?(?:accounts?|users?|profiles?)) by (?:their |the |an? )?e-?mail|(?:messages?|notes?) (?:that (?:was|were) )?sent (?:to or from|from or to|to and from) (?:their|the|that) e-?mail)\b(?! address)/gi;
const SENDS_MAIL =
  /\b(?:(?:sends?|sent|gets?|receives?|tells?|informs?|notif\w+)\b[^.]{0,40}\be-?mails?\b(?!,| (?:and|or|address))|e-?mails (?:the|a|an|all|every)|by e-?mail)/i;
const DELETES = /(?<!-)\b(?:delet(?:es?|ing)|(?:is|are|gets?) deleted|eras(?:es?|ing))\b/i;
const FOR_GOOD = /\b(?:permanent\w*|for good|forever)\b/i;
const SENDS =
  /\b(?:(?:sends?|submits?|orders?|books?|buys?) (?:(?:an?|the|their) )?(?:\w+ )?(?:messages?|feedback|forms?|requests?|questions?|reviews?|comments?|orders?|appointments?|tickets?)|saves?|stores?|uploads?|contacts?)\b/i;

/** "administrator" and "admin" are one role; "teachers" and "teacher" as well. */
const sameRole = (a: string, b: string) => {
  const short = (role: string) => role.toLowerCase().replace(/s$/, "");
  return short(a) === short(b);
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface KnownNumbers {
  digits: ReadonlySet<string>;
  words: ReadonlySet<string>;
}

function numbersOf(given: string): KnownNumbers {
  const lower = given.toLowerCase();
  return {
    digits: new Set(given.match(/\d+/g)),
    words: new Set(Object.keys(NUMBERS).filter((word) => new RegExp(`\\b${word}\\b`).test(lower))),
  };
}

/** Of the last code: up to 180 texts of one answer are compared with the same one. */
let last: { code: string; numbers: KnownNumbers } | undefined;

function numbersOfCode(code: string): KnownNumbers {
  if (last?.code !== code) {
    last = { code, numbers: numbersOf(code) };
  }

  return last.numbers;
}

function hasUnknownNumber(text: string, { given, code = "" }: TextFacts): boolean {
  const digits = text.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+/g) ?? [];
  const words = Object.keys(NUMBERS).filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));

  // Most texts have none, and what the AI was given can be long.
  if (digits.length === 0 && words.length === 0) {
    return false;
  }

  const known = [numbersOf(given), numbersOfCode(code)];
  const isKnown = (number: string) => known.some((one) => one.digits.has(number));
  return (
    digits.some((number) => !isKnown(number)) ||
    words.some(
      (word) => !isKnown(NUMBERS[word] as string) && !known.some((one) => one.words.has(word)),
    )
  );
}

function namesOtherRole(text: string, { role, projectRoles }: TextFacts): boolean {
  if (role === null) {
    return false;
  }

  return projectRoles.some(
    (other) =>
      !role.split(/\W+/).some((mine) => mine !== "" && sameRole(mine, other)) &&
      new RegExp(
        `\\b(?:(?:lets|allows|only|requires) (?:the |an? )?${escaped(other)}s?|for (?:the )?${escaped(other)}s?\\b(?= (?:only|to))|${escaped(other)}s? (?:can|may) )\\b`,
        "i",
      ).test(text),
  );
}

/**
 * One way to write everything, so that "can’t", "sign‑in" and "ádmin" are found
 * like "can't", "sign-in" and "admin".
 */
const inPlainLetters = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-");
/** Letters of other alphabets look like ours: a word with them would not be found. */
const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/u;

/** "Genuine" may be said about a check that the traced facts name, and in no other way. */
const claimsGenuine = (text: string, { given, serverSteps }: TextFacts) =>
  GENUINE.test(
    REAL_CHECK.test(`${given} ${serverSteps?.join(" ") ?? ""}`)
      ? text.replace(CHECKS_IF_GENUINE, "")
      : text,
  );

/** Every reason not to show this text. Empty: nothing speaks against it. */
export function problemsOf(written: string, facts: TextFacts): TextProblem[] {
  const text = inPlainLetters(written);
  const { serverSteps, requests } = facts;
  const steps = serverSteps?.join(" ") ?? "";
  const negated = NEGATED.test(text);
  const found: [TextProblem, boolean][] = [
    ["other_script", OTHER_SCRIPT.test(text)],
    ["login", LOGIN.test(withoutTypedPassword(text))],
    ["permission", PERMISSION.test(withoutLookalikes(text))],
    ["payment", PAYMENT.test(text)],
    ["security", SECURITY.test(text) || claimsGenuine(text, facts)],
    ["unknown_number", hasUnknownNumber(text, facts)],
    [
      "no_email_sent",
      serverSteps !== null &&
        !negated &&
        SENDS_MAIL.test(text.replace(MAIL_AS_ADDRESS, "")) &&
        !/mail/i.test(steps),
    ],
    [
      "nothing_deleted",
      serverSteps !== null &&
        !negated &&
        DELETES.test(text) &&
        !(
          FOR_GOOD.test(text)
            ? /delete|remove|unlink|destroy|\brm/i
            : /delete|remove|unlink|destroy|\brm|save|update|pull/i
        ).test(steps),
    ],
    ["nothing_sent", requests === 0 && !negated && SENDS.test(text)],
    ["other_role", namesOtherRole(text, facts)],
  ];
  return found.flatMap(([problem, isTrue]) => (isTrue ? [problem] : []));
}

/**
 * A name of two or three words ("Log in") only says what a thing is called. So
 * the login may be named, but nothing may be claimed.
 */
export const problemsOfName = (name: string, facts: TextFacts): TextProblem[] =>
  problemsOf(name, facts).filter((problem) => problem !== "login");

/** One text of the AI. `about` is only for actions; pages, routes, actions and steps have a name. */
export interface WrittenText {
  /** `thing`: a page, a route or a file. Its name and its text can stand alone. */
  kind: "thing" | "action" | "step";
  name: string | null;
  /** "" if the AI had nothing to say that it is allowed to say. */
  text: string;
  about: string | null;
}

export interface ShownText {
  name: string | null;
  text: string | null;
  about: string | null;
  problems: TextProblem[];
}

/** What stays of a text after the check. All null: only the facts are shown. */
export function shownPartsOf(written: WrittenText, facts: TextFacts): ShownText {
  const inName = written.name === null ? [] : problemsOfName(written.name, facts);
  const inText = problemsOf(written.text, facts);
  const inAbout = written.about === null ? [] : problemsOf(written.about, facts);
  const problems = [...new Set([...inName, ...inText, ...inAbout])];
  const name = inName.length === 0 ? written.name : null;
  const text = inText.length === 0 && written.text !== "" ? written.text : null;

  // The page shows the name and the text of an action or a step together or not at all.
  if (written.kind !== "thing" && (text === null || name === null)) {
    return { name: null, text: null, about: null, problems };
  }

  return { name, text, about: inAbout.length === 0 ? written.about : null, problems };
}
