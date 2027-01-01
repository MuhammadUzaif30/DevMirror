import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeAiConfig, loadAiConfig } from "../src/config/ai.js";
import { redactSecrets } from "../src/github/redact.js";

const FAKE_KEY = "AIza-fake-key-for-tests";

describe("the AI settings", () => {
  let folder: string;
  let keyFile: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "devmirror-ai-config-"));
    keyFile = join(folder, "ai_provider_key");
    writeFileSync(keyFile, `${FAKE_KEY}\n`);
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const load = (environment: NodeJS.ProcessEnv) =>
    loadAiConfig({ AI_PROVIDER_KEY_FILE: keyFile, DEVMIRROR_AI: "on", ...environment });

  it("is off without a key, and says so", () => {
    const config = loadAiConfig({ DEVMIRROR_AI: "on" });
    expect(config).toEqual({ enabled: false, reason: "no_key" });
    expect(describeAiConfig(config)).toBe("DevMirror worker: AI is off (no key).");
  });

  it("is off until somebody turns it on, also with a key, and then reads no file", () => {
    for (const path of [keyFile, "/does/not/exist"]) {
      for (const wanted of [undefined, "", "off"]) {
        const config = loadAiConfig({ AI_PROVIDER_KEY_FILE: path, DEVMIRROR_AI: wanted });
        expect(config).toEqual({ enabled: false, reason: "turned_off" });
        expect(describeAiConfig(config)).toContain("AI is off (DEVMIRROR_AI is not on)");
      }
    }
  });

  it("has defaults that fit the free tier", () => {
    expect(load({})).toEqual({
      enabled: true,
      key: FAKE_KEY,
      model: "gemini-helium",
      instructions: "v6",
      requestsPerDay: 18,
      requestsPerMinute: 5,
    });
  });

  it("takes the model and the limits from the settings", () => {
    const config = load({
      DEVMIRROR_AI_MODEL: "gemini-3.5-flash-lite",
      DEVMIRROR_AI_INSTRUCTIONS: "v5",
      DEVMIRROR_AI_REQUESTS_PER_DAY: "200",
      DEVMIRROR_AI_REQUESTS_PER_MINUTE: "10",
    });
    expect(config).toMatchObject({
      model: "gemini-3.5-flash-lite",
      instructions: "v5",
      requestsPerDay: 200,
      requestsPerMinute: 10,
    });
    expect(describeAiConfig(config)).toBe(
      "DevMirror worker: AI is on (model gemini-3.5-flash-lite, instructions v5, at most 200 requests per day and 10 per minute).",
    );
  });

  it.each([
    [{ DEVMIRROR_AI: "no" }, 'DEVMIRROR_AI must be "on" or "off".'],
    [{ DEVMIRROR_AI_MODEL: "https://example.com/x" }, "DEVMIRROR_AI_MODEL"],
    [{ DEVMIRROR_AI_INSTRUCTIONS: "../../secrets" }, "DEVMIRROR_AI_INSTRUCTIONS"],
    [{ DEVMIRROR_AI_REQUESTS_PER_DAY: "0" }, "DEVMIRROR_AI_REQUESTS_PER_DAY"],
    [{ DEVMIRROR_AI_REQUESTS_PER_DAY: "18.5" }, "DEVMIRROR_AI_REQUESTS_PER_DAY"],
    [{ DEVMIRROR_AI_REQUESTS_PER_MINUTE: "1001" }, "DEVMIRROR_AI_REQUESTS_PER_MINUTE"],
    [{ AI_PROVIDER_KEY_FILE: "relative/key" }, "AI_PROVIDER_KEY_FILE must be an absolute path"],
  ])("refuses %j", (environment, message) => {
    expect(() => load(environment)).toThrow(message);
  });

  it("refuses a file that holds no key, without showing it or its path", () => {
    for (const contents of ["short", "two words in one file, no key", `${FAKE_KEY}\nsecond line`]) {
      writeFileSync(keyFile, contents);
      let message = "";

      try {
        load({});
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toBe("AI_PROVIDER_KEY_FILE must hold one key without spaces or line breaks.");
    }
  });

  it("never names the key, and texts with a key are redacted", () => {
    expect(describeAiConfig(load({}))).not.toContain(FAKE_KEY);
    expect(redactSecrets(`failed with ${FAKE_KEY}.`)).toBe("failed with [REDACTED].");
    expect(redactSecrets("x-goog-api-key: AQ.fake_key-123")).toBe("x-goog-api-key: [REDACTED]");
  });
});
