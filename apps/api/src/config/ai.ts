import { INSTRUCTIONS_VERSION_FORM } from "../explanations/instructions.js";
import { readExternalSecretFile, repositoryRoot } from "./secret-file.js";

/**
 * The AI that explains projects. It is optional, and only the worker has it:
 * - AI_PROVIDER_KEY_FILE: an external secret file (in Compose,
 *   /run/secrets/ai_provider_key, mounted into the worker service only by
 *   compose.ai.yaml). Not set: AI is off, and everything else works as before;
 * - DEVMIRROR_AI=on turns it on. A key alone is not enough: nothing is sent to
 *   anybody because a key happens to be there;
 * - DEVMIRROR_AI_MODEL, DEVMIRROR_AI_INSTRUCTIONS (the version of what the AI is
 *   told), DEVMIRROR_AI_REQUESTS_PER_DAY and DEVMIRROR_AI_REQUESTS_PER_MINUTE:
 *   plain settings with defaults. The limits are for the whole app, and requests
 *   that were refused or failed count.
 */
export type AiConfig =
  | { enabled: false; reason: "turned_off" | "no_key" }
  | {
      enabled: true;
      key: string;
      model: string;
      instructions: string;
      requestsPerDay: number;
      requestsPerMinute: number;
    };

export const DEFAULT_AI_MODEL = "gemini-helium";
/** The best instructions so far (ADR 0009). No version has met the goal: v6 just missed it. */
export const DEFAULT_AI_INSTRUCTIONS = "v6";
/** The free tier of Google allows 20 a day for this model; refused ones count there, too. */
export const DEFAULT_AI_REQUESTS_PER_DAY = 18;
export const DEFAULT_AI_REQUESTS_PER_MINUTE = 5;

const KEY_FORM = /^[\x21-\x7e]{20,512}$/;
const MODEL_FORM = /^[a-z0-9][a-z0-9.-]{1,79}$/;

function limit(environment: NodeJS.ProcessEnv, name: string, normal: number, highest: number) {
  const value = environment[name]?.trim() ?? "";

  if (value === "") {
    return normal;
  }

  if (!/^[1-9][0-9]{0,5}$/.test(value) || Number(value) > highest) {
    throw new Error(`${name} must be a whole number from 1 to ${highest}.`);
  }

  return Number(value);
}

/**
 * Reads the AI settings. Throws with messages that never contain the key or
 * the path of its file.
 */
export function loadAiConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): AiConfig {
  const wanted = environment.DEVMIRROR_AI?.trim() ?? "";

  if (!["", "on", "off"].includes(wanted)) {
    throw new Error('DEVMIRROR_AI must be "on" or "off".');
  }

  if (wanted !== "on") {
    return { enabled: false, reason: "turned_off" };
  }

  if ((environment.AI_PROVIDER_KEY_FILE?.trim() ?? "") === "") {
    return { enabled: false, reason: "no_key" };
  }

  const model = environment.DEVMIRROR_AI_MODEL?.trim() || DEFAULT_AI_MODEL;

  if (!MODEL_FORM.test(model)) {
    throw new Error("DEVMIRROR_AI_MODEL does not have the form of a model name.");
  }

  const instructions = environment.DEVMIRROR_AI_INSTRUCTIONS?.trim() || DEFAULT_AI_INSTRUCTIONS;

  if (!INSTRUCTIONS_VERSION_FORM.test(instructions)) {
    throw new Error("DEVMIRROR_AI_INSTRUCTIONS does not have the form of a version.");
  }

  const requestsPerDay = limit(
    environment,
    "DEVMIRROR_AI_REQUESTS_PER_DAY",
    DEFAULT_AI_REQUESTS_PER_DAY,
    100_000,
  );
  const requestsPerMinute = limit(
    environment,
    "DEVMIRROR_AI_REQUESTS_PER_MINUTE",
    DEFAULT_AI_REQUESTS_PER_MINUTE,
    1_000,
  );
  const key = readExternalSecretFile(
    "AI_PROVIDER_KEY_FILE",
    environment.AI_PROVIDER_KEY_FILE,
    workspaceRoot,
  );

  if (!KEY_FORM.test(key)) {
    throw new Error("AI_PROVIDER_KEY_FILE must hold one key without spaces or line breaks.");
  }

  return { enabled: true, key, model, instructions, requestsPerDay, requestsPerMinute };
}

/** The worker's one startup line about AI; never contains the key. */
export function describeAiConfig(config: AiConfig): string {
  if (config.enabled) {
    return `DevMirror worker: AI is on (model ${config.model}, instructions ${config.instructions}, at most ${config.requestsPerDay} requests per day and ${config.requestsPerMinute} per minute).`;
  }

  return config.reason === "turned_off"
    ? "DevMirror worker: AI is off (DEVMIRROR_AI is not on)."
    : "DevMirror worker: AI is off (no key).";
}
