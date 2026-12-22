import { generateKeyPairSync } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  GITHUB_APP_COMPOSE_FILE,
  GITHUB_APP_COMPOSE_VARIABLES,
  resolveGitHubAppKeyFile,
} from "../../../scripts/compose-preflight.mjs";
import {
  GITHUB_APP_SETTINGS,
  describeGitHubAppConfig,
  loadGitHubAppConfig,
} from "../src/config/github.js";
import {
  PRIVATE_KEY_FILE_MAX_BYTES,
  readExternalRsaPrivateKey,
  readExternalSecretFile,
} from "../src/config/secret-file.js";

// Throwaway PEM keys, generated for this run only.
let rsaPem: string;
let smallRsaPem: string;
let ecPem: string;
let rsaPublicPem: string;
let encryptedRsaPem: string;
// A file that looks like a key but is not; its lines are the canary that
// must never appear in a refusal message.
// It is assembled at run time so that the source file never contains a PEM
// header followed by key-like data: the image secret scan
// (scripts/ci/scan-image-secrets.sh) would rightly flag it, because the dev
// images contain the workspace.
const PEM_LABEL = ["PRIVATE", "KEY"].join(" ");
const CANARY_KEY_TEXT = [
  `-----BEGIN ${PEM_LABEL}-----`,
  "Q0FOQVJZa2V5Y29udGVudDFBQkNERUZHSElKS0xNTk9Q",
  "Q0FOQVJZa2V5Y29udGVudDJBQkNERUZHSElKS0xNTk9Q",
  `-----END ${PEM_LABEL}-----`,
  "",
].join("\n");

beforeAll(() => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  rsaPem = rsa.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  rsaPublicPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();
  encryptedRsaPem = rsa.privateKey
    .export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "test-only" })
    .toString();
  smallRsaPem = generateKeyPairSync("rsa", { modulusLength: 1024 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  ecPem = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
});

let workspaceRoot: string;
let secretDirectory: string;
let keyFile: string;

beforeEach(() => {
  workspaceRoot = mkdtempSync(join(tmpdir(), "devmirror-workspace-"));
  secretDirectory = mkdtempSync(join(tmpdir(), "devmirror-github-key-"));
  keyFile = join(secretDirectory, "github_app_private_key.pem");
  writeFileSync(keyFile, rsaPem, { mode: 0o600 });
});

afterEach(() => {
  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(secretDirectory, { recursive: true, force: true });
});

function keyFileMessage(path: string | undefined): string {
  try {
    readExternalRsaPrivateKey("GITHUB_APP_PRIVATE_KEY_FILE", path, workspaceRoot);
    return "accepted";
  } catch (error) {
    return (error as Error).message;
  }
}

/** Every line (8+ characters) of a key file; none may appear in a message. */
function contentLines(text: string): string[] {
  return text.split("\n").filter((line) => line.length >= 8);
}

describe("readExternalRsaPrivateKey", () => {
  it("parses a multi-line RSA PEM key into a private KeyObject (positive control)", () => {
    const key = readExternalRsaPrivateKey("GITHUB_APP_PRIVATE_KEY_FILE", keyFile, workspaceRoot);

    expect(key.type).toBe("private");
    expect(key.asymmetricKeyType).toBe("rsa");
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
  });

  it("accepts PKCS#8 as well as PKCS#1 RSA keys, with Windows line endings", () => {
    writeFileSync(keyFile, rsaPem.replaceAll("\n", "\r\n"));
    expect(keyFileMessage(keyFile)).toBe("accepted");
  });

  // Each case writes a file, expects an exact message, and checks that no
  // line of the file appears in it.
  const refusals: [string, () => string, string][] = [
    ["an EC key", () => ecPem, "GITHUB_APP_PRIVATE_KEY_FILE must contain an RSA private key."],
    [
      "a 1024-bit RSA key",
      () => smallRsaPem,
      "GITHUB_APP_PRIVATE_KEY_FILE must contain an RSA key of at least 2048 bits.",
    ],
    [
      "a public key",
      () => rsaPublicPem,
      "GITHUB_APP_PRIVATE_KEY_FILE must contain an unencrypted PEM private key.",
    ],
    [
      "an encrypted key",
      () => encryptedRsaPem,
      "GITHUB_APP_PRIVATE_KEY_FILE must contain an unencrypted PEM private key.",
    ],
    [
      "text shaped like a key",
      () => CANARY_KEY_TEXT,
      "GITHUB_APP_PRIVATE_KEY_FILE must contain an unencrypted PEM private key.",
    ],
    ["an empty file", () => "", "GITHUB_APP_PRIVATE_KEY_FILE must refer to a non-empty file."],
    [
      "a file over the size limit",
      () => rsaPem + "x".repeat(PRIVATE_KEY_FILE_MAX_BYTES),
      `GITHUB_APP_PRIVATE_KEY_FILE must refer to a file of at most ${PRIVATE_KEY_FILE_MAX_BYTES} bytes.`,
    ],
  ];

  it.each(refusals)(
    "refuses %s with an exact message and no key content",
    (_name, text, message) => {
      const content = text();
      writeFileSync(keyFile, content);
      const actual = keyFileMessage(keyFile);

      // Content first, so a leak fails here rather than on the exact text.
      for (const line of contentLines(content)) {
        expect(actual).not.toContain(line);
      }

      expect(actual).not.toContain(keyFile);
      expect(actual).toBe(message);
    },
  );

  it("checks key content in messages with lines that really exist (non-vacuous)", () => {
    const checkedLines = refusals
      .map(([, text]) => contentLines(text()).length)
      .reduce((sum, count) => sum + count, 0);

    expect(checkedLines).toBeGreaterThan(40);
  });

  it("accepts a key of exactly the size limit's neighbour below and refuses one byte over", () => {
    writeFileSync(keyFile, rsaPem + "\n".repeat(PRIVATE_KEY_FILE_MAX_BYTES - rsaPem.length));
    expect(keyFileMessage(keyFile)).toBe("accepted");

    writeFileSync(keyFile, rsaPem + "\n".repeat(PRIVATE_KEY_FILE_MAX_BYTES - rsaPem.length + 1));
    expect(keyFileMessage(keyFile)).toBe(
      `GITHUB_APP_PRIVATE_KEY_FILE must refer to a file of at most ${PRIVATE_KEY_FILE_MAX_BYTES} bytes.`,
    );
  });

  it("applies the password files' path rules", () => {
    const inside = join(workspaceRoot, "github_app_private_key.pem");
    writeFileSync(inside, rsaPem);
    const linkInside = join(workspaceRoot, "link.pem");
    symlinkSync(keyFile, linkInside);

    expect(keyFileMessage(undefined)).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must be an absolute path to an external secret file.",
    );
    expect(keyFileMessage("relative/key.pem")).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must be an absolute path to an external secret file.",
    );
    expect(keyFileMessage(inside)).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must point outside the repository workspace.",
    );
    expect(keyFileMessage(linkInside)).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must point outside the repository workspace.",
    );
    expect(keyFileMessage(join(secretDirectory, "missing.pem"))).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must refer to a readable external file.",
    );
    expect(keyFileMessage(secretDirectory)).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must refer to a readable external file.",
    );
  });

  it("leaves readExternalSecretFile's behaviour unchanged (shared path rules)", () => {
    const passwordFile = join(secretDirectory, "password");
    writeFileSync(passwordFile, "test-only value\n");

    expect(readExternalSecretFile("EXAMPLE_PASSWORD_FILE", passwordFile, workspaceRoot)).toBe(
      "test-only value",
    );
    expect(() =>
      readExternalSecretFile("EXAMPLE_PASSWORD_FILE", "relative", workspaceRoot),
    ).toThrow("EXAMPLE_PASSWORD_FILE must be an absolute path to an external secret file.");
  });
});

describe("loadGitHubAppConfig", () => {
  function configMessage(environment: NodeJS.ProcessEnv): string {
    try {
      const config = loadGitHubAppConfig(environment, workspaceRoot);
      return config.configured ? "configured" : "not configured";
    } catch (error) {
      return (error as Error).message;
    }
  }

  const complete = () => ({
    GITHUB_APP_ID: "123456",
    GITHUB_APP_INSTALLATION_ID: "7890123",
    GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
  });

  it("is not configured when none of the three settings is set", () => {
    expect(loadGitHubAppConfig({}, workspaceRoot)).toEqual({ configured: false });
    expect(
      configMessage({
        GITHUB_APP_ID: "",
        GITHUB_APP_INSTALLATION_ID: " ",
        GITHUB_APP_PRIVATE_KEY_FILE: "",
      }),
    ).toBe("not configured");
    expect(describeGitHubAppConfig({ configured: false })).toBe(
      "DevMirror worker: GitHub App not configured; analyses will fail with GITHUB_NOT_CONFIGURED.",
    );
  });

  it("is configured when all three are set (positive control)", () => {
    const config = loadGitHubAppConfig(complete(), workspaceRoot);

    expect(config.configured).toBe(true);
    if (!config.configured) return;
    expect(config.appId).toBe(123456);
    expect(config.installationId).toBe(7890123);
    expect(config.privateKey.asymmetricKeyType).toBe("rsa");

    const line = describeGitHubAppConfig(config);
    expect(line).toBe(
      "DevMirror worker: GitHub App configured (app ID 123456, installation ID 7890123).",
    );
    expect(line).not.toContain(keyFile);
  });

  // Every non-empty strict subset of the three settings.
  const partial = [
    ["GITHUB_APP_ID"],
    ["GITHUB_APP_INSTALLATION_ID"],
    ["GITHUB_APP_PRIVATE_KEY_FILE"],
    ["GITHUB_APP_ID", "GITHUB_APP_INSTALLATION_ID"],
    ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY_FILE"],
    ["GITHUB_APP_INSTALLATION_ID", "GITHUB_APP_PRIVATE_KEY_FILE"],
  ];

  it.each(partial)("refuses a partial configuration (set: %s)", (...set: string[]) => {
    const values = complete() as Record<string, string>;
    const environment = Object.fromEntries(set.map((name) => [name, values[name]]));
    const missing = GITHUB_APP_SETTINGS.filter((name) => !set.includes(name));

    expect(configMessage(environment)).toBe(
      `The GitHub App configuration is incomplete: set GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_FILE together (missing: ${missing.join(", ")}).`,
    );
  });

  it("covers all six partial combinations", () => {
    expect(partial).toHaveLength(2 ** GITHUB_APP_SETTINGS.length - 2);
  });

  const badIds = ["abc", "0", "012", "-1", "+1", "1.5", "1e3", "12 3", "0x1f", "1234567890123456"];

  it.each(badIds)("refuses the non-numeric or invalid ID %j", (bad) => {
    expect(configMessage({ ...complete(), GITHUB_APP_ID: bad })).toBe(
      "GITHUB_APP_ID must be a positive whole number (digits only).",
    );
    expect(configMessage({ ...complete(), GITHUB_APP_INSTALLATION_ID: bad })).toBe(
      "GITHUB_APP_INSTALLATION_ID must be a positive whole number (digits only).",
    );
  });

  it("accepts IDs at the edges of the rule (positive controls)", () => {
    for (const good of ["1", " 42 ", "123456789012345"]) {
      expect(configMessage({ ...complete(), GITHUB_APP_ID: good })).toBe("configured");
      expect(configMessage({ ...complete(), GITHUB_APP_INSTALLATION_ID: good })).toBe("configured");
    }
  });

  it("refuses an unusable key file at startup, with the key reader's message", () => {
    writeFileSync(keyFile, ecPem);

    expect(configMessage(complete())).toBe(
      "GITHUB_APP_PRIVATE_KEY_FILE must contain an RSA private key.",
    );
  });
});

describe("resolveGitHubAppKeyFile (Compose wrapper preflight)", () => {
  function preflightMessage(environment: Record<string, string | undefined>): string {
    try {
      return resolveGitHubAppKeyFile(environment, workspaceRoot) ?? "not configured";
    } catch (error) {
      return (error as Error).message;
    }
  }

  const complete = () => ({
    DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
    GITHUB_APP_ID: "123456",
    GITHUB_APP_INSTALLATION_ID: "7890123",
  });

  it("names the opt-in Compose file and the three settings", () => {
    expect(GITHUB_APP_COMPOSE_FILE).toBe("compose.github.yaml");
    expect(GITHUB_APP_COMPOSE_VARIABLES).toEqual([
      "DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE",
      "GITHUB_APP_ID",
      "GITHUB_APP_INSTALLATION_ID",
    ]);
  });

  it("is not configured when none is exported (the default stack)", () => {
    expect(preflightMessage({})).toBe("not configured");
    expect(
      preflightMessage({
        DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE: " ",
        GITHUB_APP_ID: "",
        GITHUB_APP_INSTALLATION_ID: "",
      }),
    ).toBe("not configured");
  });

  it("returns the canonical key path when all three are exported (positive control)", () => {
    expect(preflightMessage(complete())).toBe(realpathSync(keyFile));
  });

  it("accepts a symlink outside the workspace and returns its target", () => {
    const link = join(secretDirectory, "link.pem");
    symlinkSync(keyFile, link);

    expect(preflightMessage({ ...complete(), DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE: link })).toBe(
      realpathSync(keyFile),
    );
  });

  it.each([
    ["DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE"],
    ["GITHUB_APP_ID"],
    ["GITHUB_APP_INSTALLATION_ID"],
    ["DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE", "GITHUB_APP_ID"],
    ["DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE", "GITHUB_APP_INSTALLATION_ID"],
    ["GITHUB_APP_ID", "GITHUB_APP_INSTALLATION_ID"],
  ])("refuses a partial configuration (exported: %s)", (...set: string[]) => {
    const values = complete() as Record<string, string>;
    const environment = Object.fromEntries(set.map((name) => [name, values[name]]));
    const missing = GITHUB_APP_COMPOSE_VARIABLES.filter((name) => !set.includes(name));

    expect(preflightMessage(environment)).toBe(
      `The GitHub App configuration is incomplete: export DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE, GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID together, or none of them to run without GitHub (missing: ${missing.join(", ")}).`,
    );
  });

  it("refuses non-numeric IDs with exact messages", () => {
    expect(preflightMessage({ ...complete(), GITHUB_APP_ID: "abc" })).toBe(
      "GITHUB_APP_ID must be a positive whole number (digits only).",
    );
    expect(preflightMessage({ ...complete(), GITHUB_APP_INSTALLATION_ID: "01" })).toBe(
      "GITHUB_APP_INSTALLATION_ID must be a positive whole number (digits only).",
    );
  });

  it("applies the password files' rules to the key file, by metadata only", () => {
    const inside = join(workspaceRoot, "github_app_private_key.pem");
    writeFileSync(inside, rsaPem);
    const hardLink = join(secretDirectory, "hard-link.pem");
    linkSync(keyFile, hardLink);
    const directory = join(secretDirectory, "a-directory");
    mkdirSync(directory);
    const at = (path: string) =>
      preflightMessage({ ...complete(), DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE: path });

    expect(at("relative.pem")).toBe(
      "DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE must be an absolute path to a regular file outside the project workspace.",
    );
    expect(at(inside)).toBe(
      "The GitHub App private key secret file must be outside the project workspace, including through symlinks. Store it in $HOME/.config/devmirror/github_app_private_key.pem and set DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE to that absolute path.",
    );
    expect(at(hardLink)).toBe(
      "The GitHub App private key secret file must not have hard links. Create a new file outside the project workspace instead of linking an existing one.",
    );
    expect(at(directory)).toBe(
      "The GitHub App private key secret file must be a regular file outside the project workspace.",
    );
    expect(at(join(secretDirectory, "missing.pem"))).toBe(
      "The GitHub App private key secret file must exist. Create it outside the project workspace, then set DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE to its absolute path.",
    );
  });

  it("refuses an empty or oversized key file and accepts one at the limit", () => {
    const sized = join(secretDirectory, "sized.pem");
    const at = () =>
      preflightMessage({ ...complete(), DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE: sized });
    const sizeMessage =
      "The GitHub App private key file must be non-empty and at most 16384 bytes.";

    writeFileSync(sized, "");
    expect(at()).toBe(sizeMessage);
    writeFileSync(sized, "x".repeat(16_385));
    expect(at()).toBe(sizeMessage);
    writeFileSync(sized, "x".repeat(16_384));
    expect(at()).toBe(realpathSync(sized));
  });

  it("explains a key path set only in .env instead of silently ignoring it", () => {
    writeFileSync(
      join(workspaceRoot, ".env"),
      'DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE="/home/someone/.config/devmirror/key.pem"\n',
    );

    expect(preflightMessage({})).toBe(
      "DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE is set in .env, but this wrapper checks only exported shell variables. Export it, GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID in your shell, or remove it from .env to run without GitHub.",
    );

    // Positive control: an empty placeholder in .env is not configured.
    writeFileSync(join(workspaceRoot, ".env"), "DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE=\n");
    expect(preflightMessage({})).toBe("not configured");
  });
});
