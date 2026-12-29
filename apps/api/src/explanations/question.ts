import { randomBytes } from "node:crypto";
import type { AskedItem } from "./answer.js";
import { numbered, withoutSecrets } from "./code-text.js";
import type { PlannedGroup, PlannedItem } from "./plan.js";

/** Far more than real facts have; a stranger decides how long names and messages are. */
const MAX_FACTS_LENGTH = 4_000;

/** With the instructions, well below what the provider takes: a larger one is never sent. */
const MAX_QUESTION_BYTES = 350_000;

/** One line for each item: facts hold names and messages from a stranger's code. */
const factsOf = ({ facts }: PlannedItem) =>
  withoutSecrets(facts).replace(/\s+/g, " ").trim().slice(0, MAX_FACTS_LENGTH);

/**
 * The question about one group, in the form of the test of the instructions. The
 * marks around the code are random, so that nothing in the code can end it. Undefined:
 * it is too large, and would only cost a request.
 */
export function questionOf(
  group: PlannedGroup,
  code: ReadonlyMap<string, readonly string[]>,
): string | undefined {
  const mark = randomBytes(6).toString("hex");
  const files = [...code].map(([path, lines]) => `=== file ${path}\n${numbered(lines)}`);
  const question = [
    `ITEMS AND FACTS\n${group.items.map((item) => `${item.id}: ${factsOf(item)}`).join("\n")}`,
    `CODE ${mark}\n${files.join("\n")}\nEND OF CODE ${mark}`,
    `Write the texts for exactly these ids: ${group.items.map(({ id }) => id).join(", ")}`,
  ].join("\n\n");
  // Cutting a line can leave half a character, which not every server accepts.
  const wellFormed = Buffer.from(question, "utf8").toString("utf8");
  return Buffer.byteLength(JSON.stringify(wellFormed)) > MAX_QUESTION_BYTES
    ? undefined
    : wellFormed;
}

/** The same items for the check of the answer, with everything that the AI was given. */
export function askedItems(
  group: PlannedGroup,
  code: ReadonlyMap<string, readonly string[]>,
): AskedItem[] {
  // One text for all items: the plain check reads it once.
  const all = [...code.values()].map((lines) => lines.join("\n")).join("\n");
  return group.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    facts: {
      ...item.known,
      // Line numbers of places are no numbers that a text may use.
      given: factsOf(item).replace(/ at \S+:\d+/g, ""),
      code: all,
    },
  }));
}
