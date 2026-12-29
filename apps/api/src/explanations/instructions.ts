import { readFileSync } from "node:fs";

/**
 * What the AI is told, from the folder `instructions`: `<version>.txt` for every
 * request, and `<version>.project.txt` after it when it is asked what the whole project
 * is about. The version is a setting, and stored texts belong to theirs: so better
 * instructions are a new file with a new name, and never a change of an old file
 * (explanations-instructions.test.ts).
 */
export interface Instructions {
  version: string;
  forItems: string;
  forProject: string;
}

export const INSTRUCTIONS_VERSION_FORM = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Throws if there are no such instructions. */
export function loadInstructions(
  version: string,
  folder: URL = new URL("./instructions/", import.meta.url),
): Instructions {
  const read = (name: string): string => {
    let text = "";

    try {
      text = readFileSync(new URL(name, folder), "utf8").trim();
    } catch {
      // The same as an empty one.
    }

    if (text === "") {
      throw new Error(`There are no instructions for the AI with the version "${version}".`);
    }

    return text;
  };

  if (!INSTRUCTIONS_VERSION_FORM.test(version)) {
    throw new Error("The version of the instructions for the AI does not have the right form.");
  }

  const forItems = read(`${version}.txt`);
  return { version, forItems, forProject: `${forItems}\n\n${read(`${version}.project.txt`)}` };
}
