import { type ShownText, shownPartsOf, type TextFacts, type TextProblem } from "./plain-check.js";

/** Something the AI is asked about. */
export interface AskedItem {
  /** Our own short ID, for example "R3". Only these come back. */
  id: string;
  kind: "page" | "route" | "file" | "action" | "step";
  facts: TextFacts;
}

export interface CheckedAnswer {
  /** By ID, only items with at least one part that may be shown. */
  shown: Map<string, ShownText>;
  /** Items without a usable answer. For them, asking again can make sense. */
  missing: string[];
  /** How often the plain check dropped something, for the log. */
  problems: Map<TextProblem, number>;
}

/** The longest texts, in characters. The page is made for them. */
export const TEXT_LIMITS = {
  name: 40,
  stepName: 22,
  text: 240,
  actionText: 90,
  stepText: 200,
  about: 320,
} as const;

/** The form of an answer, for the provider. An answer is checked all the same. */
export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string", description: "Only for P, R, A and S items" },
          text: { type: "string" },
          about: { type: "string", description: "Only for A items" },
          sure: { type: "boolean" },
        },
        // As in the test of the instructions: files have no name.
        required: ["id", "text", "sure"],
      },
    },
  },
  required: ["items"],
} as const;

// HTML, code and other markup: the texts are plain sentences.
const MARKUP = /[<>`{}\\]|\*\*|__|\]\(|^\s*[#>|-]/;
// Links of every kind, web addresses and email addresses.
const LINK = /\bwww\.|\b[a-z][a-z0-9+.-]*:(?=[^\s:])|\S@\S|\b[a-z0-9-]+\.[a-z]{2,}\//i;
// Also invisible ones, and those that turn the direction of a text around.
const CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/u;
// No word is that long. A key is.
const LIKE_A_SECRET = /[A-Za-z0-9_+/=-]{32,}/;

/** A plain sentence with single blanks, "" if it is empty, or undefined if it cannot be used. */
function plainText(value: unknown, maxLength: number): string | undefined {
  // Before anything else, so that a huge text costs nothing.
  if (typeof value !== "string" || value.length > 2 * maxLength) {
    return undefined;
  }

  const text = value.replace(/\s+/g, " ").trim();
  const isUsable =
    text.length <= maxLength &&
    !MARKUP.test(text) &&
    !LINK.test(text) &&
    !CONTROL.test(text) &&
    !LIKE_A_SECRET.test(text);
  return isUsable ? text : undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The name, the text and the "about" of one item, or undefined if one of them cannot be used. */
function partsOf(kind: AskedItem["kind"], raw: Record<string, unknown>) {
  const isStep = kind === "step";
  const text = plainText(
    raw.text,
    kind === "action" ? TEXT_LIMITS.actionText : isStep ? TEXT_LIMITS.stepText : TEXT_LIMITS.text,
  );
  const name =
    kind === "file"
      ? null
      : plainText(raw.name, isStep ? TEXT_LIMITS.stepName : TEXT_LIMITS.name) || undefined;
  const about =
    kind === "action" && raw.about !== undefined ? plainText(raw.about, TEXT_LIMITS.about) : null;

  return text === undefined || name === undefined || about === undefined
    ? undefined
    : { text, name, about: about || null };
}

/**
 * Takes from an answer what may be shown. The answer is untrusted, because the
 * code of a stranger was a part of the question: unknown IDs, wrong forms, long
 * texts and markup are dropped here, and then what the plain check forbids. An
 * item that is there twice counts once, the first time.
 */
export function checkAnswer(items: readonly AskedItem[], json: unknown): CheckedAnswer {
  const open = new Map(items.map((item) => [item.id, item]));
  const result: CheckedAnswer = { shown: new Map(), missing: [], problems: new Map() };
  const answers = isObject(json) && Array.isArray(json.items) ? (json.items as unknown[]) : [];

  // An unsure answer says in its own words what stays unclear, so it is shown like the others.
  // Every item once: more than that is not worth looking at.
  for (const raw of answers.slice(0, 2 * items.length)) {
    const item = isObject(raw) && typeof raw.id === "string" ? open.get(raw.id) : undefined;

    if (!item || !isObject(raw) || typeof raw.sure !== "boolean") {
      continue;
    }

    const parts = partsOf(item.kind, raw);

    if (!parts) {
      continue;
    }

    open.delete(item.id);
    const kind = item.kind === "action" || item.kind === "step" ? item.kind : "thing";
    const shown = shownPartsOf({ kind, ...parts }, item.facts);

    for (const problem of shown.problems) {
      result.problems.set(problem, (result.problems.get(problem) ?? 0) + 1);
    }

    if (shown.name !== null || shown.text !== null || shown.about !== null) {
      result.shown.set(item.id, shown);
    }
  }

  result.missing.push(...open.keys());
  return result;
}
