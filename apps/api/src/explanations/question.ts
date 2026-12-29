import { randomBytes } from "node:crypto";
import type { AskedItem } from "./answer.js";
import { numbered, withoutSecrets } from "./code-text.js";
import type { PlannedGroup, PlannedItem } from "./plan.js";

/** Far more than real facts have; a stranger decides how long names and messages are. */
const MAX_FACTS_LENGTH = 4_000;

/** One line for each item: facts hold names and messages from a stranger's code. */
const factsOf = ({ facts }: PlannedItem) =>
  withoutSecrets(facts).replace(/\s+/g, " ").trim().slice(0, MAX_FACTS_LENGTH);

/**
 * The question about one group, in the form of the test of the instructions. The
 * marks around the code are random, so that nothing in the code can end it.
 */
export function questionOf(group: PlannedGroup, code: ReadonlyMap<string, readonly string[]>) {
  const mark = randomBytes(6).toString("hex");
  const files = [...code].map(([path, lines]) => `=== file ${path}\n${numbered(lines)}`);
  return [
    `ITEMS AND FACTS\n${group.items.map((item) => `${item.id}: ${factsOf(item)}`).join("\n")}`,
    `CODE ${mark}\n${files.join("\n")}\nEND OF CODE ${mark}`,
    `Write the texts for exactly these ids: ${group.items.map(({ id }) => id).join(", ")}`,
  ].join("\n\n");
}

/** The same items for the check of the answer, with everything that the AI was given. */
export function askedItems(
  group: PlannedGroup,
  code: ReadonlyMap<string, readonly string[]>,
): AskedItem[] {
  const all = [...code.values()].map((lines) => lines.join("\n")).join("\n");
  return group.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    facts: {
      ...item.known,
      // Line numbers of places are no numbers that a text may use.
      given: `${factsOf(item).replace(/ at \S+:\d+/g, "")}\n${all}`,
    },
  }));
}
