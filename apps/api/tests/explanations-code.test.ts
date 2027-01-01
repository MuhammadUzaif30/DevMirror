// What is sent to the AI: only analyzed text files of a public repository, without what
// looks like a secret. All keys here are invented.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type CodeError, createCodeReader } from "../src/explanations/code-reader.js";
import { codeLines, maySend, numbered, withoutSecrets } from "../src/explanations/code-text.js";
import type { AnalyzedProject } from "../src/explanations/facts.js";
import { GitHubError } from "../src/github/errors.js";
import { createSourceCache } from "../src/source/cache.js";

const letters = (length: number) => "aB3dE5gH".repeat(Math.ceil(length / 8)).slice(0, length);

describe("the redaction", () => {
  it.each([
    ["Stripe", `sk_test_${letters(24)}`],
    ["an AI key", `sk-proj-${letters(30)}`],
    ["Google", `AIza${letters(35)}`],
    ["Google, new form", `AQ.${letters(30)}`],
    ["a client secret", `GOCSPX-${letters(28)}`],
    ["GitHub", `ghp_${letters(36)}`],
    ["GitHub, fine-grained", `github_pat_${letters(40)}`],
    ["Slack", `xoxb-${letters(20)}`],
    ["SendGrid", `SG.${letters(22)}.${letters(43)}`],
    ["AWS", `AKIA${"ABCDEFGHIJKLMNOP"}`],
    ["a session", `eyJ${letters(20)}.eyJ${letters(20)}.${letters(20)}`],
    ["an address with a password", `mongodb+srv://admin:${letters(12)}@cluster0.example.net/db`],
    ["a fallback", `process.env.JWT_SECRET || "aB3dE5gH"`],
    ["another fallback", `process.env.MONGO_PASS ?? 'aB3dE5gH aB3dE5gH'`],
    ["the key of a session", `jwt.sign({ id: user._id }, "aB3dE5gH")`],
    ["words as a secret", `session({ secret: "keyboard aB3dE5gH" })`],
    ["a setting", `JWT_SECRET=${letters(16)}`],
    ["an address with signs", `"mongodb://admin:aB3dE5gH$$x@host/db"`],
    ["a bearer", `"Bearer ${letters(24)}"`],
    ["a named password", `const JWT_SECRET = "${letters(12)}"`],
    ["a named key", `apiKey: '${letters(12)}'`],
    ["a long value", `const x = "${letters(40)}"`],
    ["a key file", `-----BEGIN PRIVATE KEY-----\n${letters(64)}\n-----END PRIVATE KEY-----`],
    ["a shown password", `<p>Password: ${letters(10)}</p>`],
  ])("removes %s", (_name, text) => {
    const clean = withoutSecrets(`before ${text} after`);
    expect(clean).toContain("[removed]");
    expect(clean).not.toMatch(/aB3dE5gH|ABCDEFGHIJ/);
    expect(clean.startsWith("before ")).toBe(true);
    expect(clean.endsWith(" after")).toBe(true);
  });

  it("removes email addresses and keeps normal code", () => {
    expect(withoutSecrets("mail jane.doe@example.com now")).toBe("mail [email removed] now");
    const code =
      'const token = req.headers.token; if (!password) return res.json({ message: "Missing Details" });';
    expect(withoutSecrets(code)).toBe(code);
  });

  it("keeps messages, changing parts and names", () => {
    for (const code of [
      'errors: { password: "too short" }',
      "`mongodb://${user}:${pass}@${host}/db`",
      "headers: { Authorization: `Bearer ${token}` }",
      'const url = process.env.CLIENT_URL || "http://localhost:3000";',
      'jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "7d" })',
      "if (key=value) {}",
    ]) {
      expect(withoutSecrets(code)).toBe(code);
    }

    expect(withoutSecrets('password: "short77"')).toBe('password: "[removed]"');
  });

  it("keeps the number of every line", () => {
    const code = [
      '<div className="flex flex-col',
      '  items-center justify-between">',
      '<path d="' + "M0 0 ".repeat(10),
      "M1 1 ".repeat(10) + '"/>',
      "-----BEGIN PRIVATE KEY-----",
      letters(64),
      "-----END PRIVATE KEY-----",
      "last",
    ];
    const lines = codeLines(Buffer.from(code.join("\n")))!;
    expect(lines).toHaveLength(code.length);
    expect(lines.at(-1)).toBe("last");
    expect(lines.join()).not.toMatch(/items-center|M1|aB3/);
  });

  it("needs no long time for a file that was made to take long", () => {
    const start = performance.now();

    for (const part of [
      "-----BEGIN ",
      "-----BEGIN A-----",
      "process.env.key",
      "sign(a,",
      "KEY_",
      "Bearer ",
      "-eyJ",
      "a+b://c:",
      'secret="',
      "password: ",
      "x@",
      "x@a.",
      "a.a@a",
      "SG.a.",
      "auth".repeat(20),
      'className="',
      ' d="',
      "`",
      " ",
      "a",
    ]) {
      codeLines(Buffer.from(part.repeat(Math.ceil(200_000 / part.length)).slice(0, 200_000)));
    }

    expect(performance.now() - start).toBeLessThan(4_000);
  });
});

describe("the files", () => {
  it.each([
    [".env", false],
    ["server/.env.local", false],
    ["certs/server.pem", false],
    ["id_rsa", false],
    [".npmrc", false],
    ["src/env.js", true],
    ["src/keys.js", true],
  ])("%s: %s", (path, expected) => {
    expect(maySend(path, 100)).toBe(expected);
  });

  it("are not sent if they are large or no text", () => {
    expect(maySend("a.js", 200_001)).toBe(false);
    expect(codeLines(Buffer.alloc(200_001, "a"))).toBeUndefined();
    expect(codeLines(Buffer.from([0xff, 0xfe, 0x00]))).toBeUndefined();
  });

  it("get their line numbers, and long lines an end", () => {
    const lines = codeLines(Buffer.from(`a  \n${"b".repeat(900)}\n`))!;
    expect(numbered(lines)).toBe(`1| a\n2| ${"b".repeat(400)}\n3| `);
  });
});

const CODE = { "a.js": "const a = 1;", "b.js": "const b = 2;", ".env": "SECRET=1" };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const project = {
  userId: "user",
  runId: "run",
  repositoryId: "repository",
  gitHubId: "77",
  fullName: "Fake/Shop",
  commitSha: "a".repeat(40),
  files: new Map(
    Object.entries(CODE).map(([path, text]) => [
      path,
      { id: path, sizeBytes: text.length, lineCount: 1, contentHash: hash(text) },
    ]),
  ),
} as unknown as AnalyzedProject;

function setup() {
  const repository = {
    id: 77,
    fullName: "fake/shop",
    private: false,
    visibility: "public",
    defaultBranch: "main",
  };
  const rateLimit: { remaining?: number; resetEpochSeconds?: number } = { remaining: 4_000 };
  const gitHub = {
    getRepository: vi.fn(async () => ({ repository, rateLimit })),
    getFile: vi.fn(async (_owner: string, _name: string, _sha: string, path: string) =>
      Buffer.from(CODE[path as keyof typeof CODE] ?? "?"),
    ),
  };
  const record = vi.fn(async () => undefined);
  const read = createCodeReader({
    gitHub: gitHub as never,
    cache: createSourceCache(),
    record,
    now: () => 0,
  });
  const go = (paths = ["a.js", "b.js"], signal = new AbortController().signal) =>
    read(project, paths, signal);
  const refused = async () => {
    const error = (await go().then(
      () => undefined,
      (reason: unknown) => reason,
    )) as CodeError | undefined;
    return [error?.name, error?.code, error?.waitMs];
  };
  return { repository, rateLimit, gitHub, record, go, refused };
}

describe("reading the code", () => {
  it("reads at the analyzed commit, once, and asks every time if it is still public", async () => {
    const t = setup();
    expect([...(await t.go())]).toEqual([
      ["a.js", ["const a = 1;"]],
      ["b.js", ["const b = 2;"]],
    ]);
    expect(t.gitHub.getFile).toHaveBeenCalledWith(
      "Fake",
      "Shop",
      project.commitSha,
      "a.js",
      expect.anything(),
    );
    expect(t.record).toHaveBeenLastCalledWith(project, 3);
    await t.go();
    expect(t.gitHub.getFile).toHaveBeenCalledTimes(2);
    expect(t.gitHub.getRepository).toHaveBeenCalledTimes(2);
    expect(t.record).toHaveBeenLastCalledWith(project, 1);
  });

  it.each([
    ["private", { private: true }],
    ["internal", { visibility: "internal" }],
    ["another repository", { id: 78 }],
    ["moved", { fullName: "other/shop" }],
  ])("gives nothing if it is %s now, also not from memory", async (_name, change) => {
    const t = setup();
    await t.go();
    Object.assign(t.repository, change);
    expect(await t.refused()).toEqual(["CodeError", "GONE", 0]);
    expect(t.gitHub.getFile).toHaveBeenCalledTimes(2);
  });

  it("leaves out secret, unknown, changed and missing files", async () => {
    const t = setup();
    t.gitHub.getFile.mockResolvedValueOnce(Buffer.from("const a = 9;"));
    expect([...(await t.go([".env", "gone.js", "a.js", "b.js"])).keys()]).toEqual(["b.js"]);
    expect(t.gitHub.getFile).toHaveBeenCalledTimes(2);

    const missing = setup();
    missing.gitHub.getFile.mockRejectedValueOnce(
      new GitHubError("HTTP_ERROR", "gone", { status: 404 }),
    );
    expect([...(await missing.go()).keys()]).toEqual(["b.js"]);
  });

  it("leaves requests to the analyses", async () => {
    const t = setup();
    t.rateLimit.remaining = 501;
    t.rateLimit.resetEpochSeconds = 600;
    expect(await t.refused()).toEqual(["CodeError", "LATER", 600_000]);
    expect(t.gitHub.getFile).not.toHaveBeenCalled();
  });

  it("asks again later if GitHub does not answer, and passes on our own errors", async () => {
    const t = setup();
    t.gitHub.getRepository.mockRejectedValueOnce(new GitHubError("TIMEOUT", "slow"));
    expect(await t.refused()).toEqual(["CodeError", "LATER", 300_000]);
    for (const status of [403, 401, 400]) {
      t.gitHub.getRepository.mockRejectedValueOnce(new GitHubError("HTTP_ERROR", "", { status }));
      expect(await t.refused(), `${status}`).toEqual(["CodeError", "LATER", 300_000]);
    }
    for (const status of [404, 451]) {
      t.gitHub.getRepository.mockRejectedValueOnce(new GitHubError("HTTP_ERROR", "", { status }));
      expect(await t.refused(), `${status}`).toEqual(["CodeError", "GONE", 0]);
    }
    t.gitHub.getRepository.mockRejectedValueOnce(new TypeError("ours"));
    expect((await t.refused())[0]).toBe("TypeError");
  });

  it("stops with the reason of whoever stopped it", async () => {
    const t = setup();
    const controller = new AbortController();
    t.gitHub.getRepository.mockReturnValueOnce(new Promise(() => undefined));
    const reading = t.go(["a.js"], controller.signal);
    controller.abort(new Error("shutdown"));
    await expect(reading).rejects.toThrow("shutdown");
  });
});
