import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyDocsOnly,
  decideScope,
  describeScope,
  isDocsOnlyPath,
} from "../../../scripts/ci/classify-ci-scope.mjs";

describe("classifyDocsOnly", () => {
  // Each refusal sits next to its positive control: the same list with the
  // offending path replaced by a docs-only one is accepted.
  it.each([
    ["docs plus one code file", ["docs/a.md", "apps/api/src/x.ts"], ["docs/a.md", "docs/b.md"]],
    [
      "a root .md plus an apps/**/*.md",
      ["README.md", "apps/api/NOTES.md"],
      ["README.md", "NOTES.md"],
    ],
    ["a .github/ file", ["README.md", ".github/workflows/ci.yml"], ["README.md", "docs/ci.md"]],
    [
      "an unknown extension at the root",
      ["docs/a.md", "CHANGELOG.txt"],
      ["docs/a.md", "CHANGELOG.md"],
    ],
    ["a README-like file under scripts/", ["scripts/ci/README.md"], ["README.md"]],
    ["an uppercase .MD at the root", ["README.MD"], ["README.md"]],
    ["a file named docs (not the folder)", ["docs"], ["docs/index.md"]],
    ["a bare .md", [".md"], ["a.md"]],
    ["a dot segment", ["docs/../apps/x.ts"], ["docs/x/y.md"]],
    ["root config files", ["compose.yaml", "package.json"], ["AGENTS.md", "PROJECT_CONTEXT.md"]],
  ])("refuses %s (and accepts its docs-only control)", (_case, refused, accepted) => {
    expect(classifyDocsOnly(refused)).toBe(false);
    expect(classifyDocsOnly(accepted)).toBe(true);
  });

  it("refuses an empty list (and accepts one docs file)", () => {
    expect(classifyDocsOnly([])).toBe(false);
    expect(classifyDocsOnly(["docs/adr/0001.md"])).toBe(true);
  });

  it("accepts paths with spaces under docs/ and at the root", () => {
    expect(isDocsOnlyPath("docs/my notes/a b.md")).toBe(true);
    expect(isDocsOnlyPath("Release Notes.md")).toBe(true);
    expect(isDocsOnlyPath("apps/my notes/a b.md")).toBe(false);
  });
});

describe("decideScope with a real git history", () => {
  let repository: string;

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=ci-scope-test",
        "-c",
        "user.email=ci-scope-test@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repository, encoding: "utf8" },
    ).trim();

  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), text);
  };

  /** Commits the base, applies `change`, commits it, and decides. */
  const decide = (change: () => void) => {
    const base = git("rev-parse", "HEAD");
    change();
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "change");
    const head = git("rev-parse", "HEAD");

    return decideScope({
      eventName: "pull_request",
      baseSha: base,
      headSha: head,
      cwd: repository,
    });
  };

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), "devmirror-ci-scope-"));
    git("init", "-q", "-b", "main");
    write("README.md");
    write("docs/adr/0001.md");
    write("apps/api/src/app.ts", "export {};\n".repeat(20));
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });

  afterEach(() => {
    rmSync(repository, { recursive: true, force: true });
  });

  it("decides docs-only for a docs change", () => {
    const decision = decide(() => {
      write("docs/adr/0001.md", "x\ny\n");
      write("README.md", "changed\n");
    });

    expect(decision).toEqual({
      docsOnly: true,
      files: ["README.md", "docs/adr/0001.md"],
      reason: "every changed file is under docs/ or a root-level *.md",
    });
  });

  it("lists both paths of a rename from a code path into docs/, and refuses it", () => {
    const decision = decide(() => {
      git("mv", "apps/api/src/app.ts", "docs/app.ts");
    });

    expect(decision.files).toEqual(["apps/api/src/app.ts", "docs/app.ts"]);
    expect(decision.docsOnly).toBe(false);
  });

  it("handles paths with spaces and quotes them in the log", () => {
    const decision = decide(() => {
      write("docs/my notes/a b.md");
    });

    expect(decision.docsOnly).toBe(true);
    expect(describeScope(decision)).toEqual([
      "changed files (1):",
      '  - "docs/my notes/a b.md"',
      "decision: docs_only=true (every changed file is under docs/ or a root-level *.md)",
    ]);
  });

  it("never lets a path start a workflow command line", () => {
    const decision = decide(() => {
      write("docs/::error::x.md");
    });

    expect(describeScope(decision)[1]).toBe('  - "docs/::error::x.md"');
  });

  it("refuses an empty change (and accepts a one-file docs change)", () => {
    expect(decide(() => undefined)).toEqual({
      docsOnly: false,
      files: [],
      reason: "the change lists no files",
    });
    expect(decide(() => write("docs/x.md")).docsOnly).toBe(true);
  });

  it("refuses when git fails (unknown commit), and when the SHAs are not full SHAs", () => {
    const head = git("rev-parse", "HEAD");

    expect(
      decideScope({
        eventName: "pull_request",
        baseSha: "0".repeat(40),
        headSha: head,
        cwd: repository,
      }),
    ).toMatchObject({ docsOnly: false, files: [] });
    expect(
      decideScope({ eventName: "pull_request", baseSha: "main", headSha: head, cwd: repository }),
    ).toEqual({
      docsOnly: false,
      files: [],
      reason: "could not list the changed files (the base and head must be full commit SHAs)",
    });
  });

  it("always runs the full CI for a non-PR event, even for a docs change", () => {
    const base = git("rev-parse", "HEAD");
    write("docs/x.md");
    git("add", "-A");
    git("commit", "-q", "-m", "docs");
    const head = git("rev-parse", "HEAD");

    expect(
      decideScope({ eventName: "push", baseSha: base, headSha: head, cwd: repository }),
    ).toEqual({
      docsOnly: false,
      files: [],
      reason: "event push always runs the full CI",
    });
    expect(
      decideScope({ eventName: "pull_request", baseSha: base, headSha: head, cwd: repository })
        .docsOnly,
    ).toBe(true);
  });
});

describe("the docs-only paths stay out of the Docker images", () => {
  // CI may skip the image jobs only because no image contains these paths;
  // if .dockerignore stops excluding them, the image secret scan would no
  // longer cover what a docs-only PR changes.
  const repositoryRoot = new URL("../../../", import.meta.url);

  it(".dockerignore excludes root *.md and docs/ (and keeps other patterns)", () => {
    const lines = readFileSync(new URL(".dockerignore", repositoryRoot), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());

    expect(lines).toContain("*.md");
    expect(lines).toContain("docs");
    expect(lines).toContain("*.pem");
  });
});
