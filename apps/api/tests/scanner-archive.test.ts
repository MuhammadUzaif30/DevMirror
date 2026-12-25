import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { withoutSymbols } from "../src/scanner/answer.js";
import {
  END,
  ROOT,
  SHA,
  archive,
  commit,
  directory,
  extended,
  file,
  header,
  padded,
  record,
  root,
  scan,
} from "./archive-fixtures.js";

const code = (value: string) => expect.objectContaining({ name: "ScanError", code: value });
const refuses = async (tar: Buffer, expected: string, options: Parameters<typeof scan>[1] = {}) => {
  await expect(scan(tar, options)).rejects.toEqual(code(expected));
};

describe("a normal archive", () => {
  it("lists kept files with their facts and verifies the commit", async () => {
    const { files, summary } = await scan(
      archive(directory("src/"), file("src/a.ts", "one\ntwo"), file("empty.md", "")),
    );

    expect(files).toEqual([
      {
        path: "src/a.ts",
        language: "typescript",
        sha256: createHash("sha256").update("one\ntwo").digest("hex"),
        size: 7,
        lines: 2,
        generated: false,
        parse: "parsed",
        symbols: [],
      },
      expect.objectContaining({ path: "empty.md", size: 0, lines: 0, parse: null }),
    ]);
    expect(summary).toMatchObject({ entries: 4, directories: 1, files: 2, commitVerified: true });
  });

  it.each([1, 7, 511, 512, 513])("gives the same result in chunks of %i bytes", async (size) => {
    const tar = archive(file("a.js", "x".repeat(700)), file("p/" + "q".repeat(120), "y"));
    expect(await scan(tar, { chunkSize: size })).toEqual(await scan(tar));
  });

  it("matches the files of a real `git archive`", async () => {
    const folder = mkdtempSync(join(tmpdir(), "devmirror-git-archive-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
        cwd: folder,
        maxBuffer: 1e8,
      });

    try {
      const long = Array.from({ length: 6 }, (_v, i) => `folder-${i}-${"n".repeat(30)}`).join("/");
      mkdirSync(join(folder, long), { recursive: true });
      const contents: Record<string, string> = {
        "README.md": "hello\n",
        "ünï.ts": "export {};\n",
        [`${long}/deep.ts`]: "deep\n",
        "big.txt": "line\n".repeat(50_000),
      };
      for (const [name, text] of Object.entries(contents)) writeFileSync(join(folder, name), text);
      symlinkSync("/etc/passwd", join(folder, "short-link"));
      symlinkSync("../".repeat(60) + "etc/passwd", join(folder, "long-link"));
      git("init", "-q");
      git("add", ".");
      git("commit", "-qm", "x");
      const sha = git("rev-parse", "HEAD").toString().trim();
      const tar = git("archive", "--format=tar", `--prefix=${ROOT}/`, sha);
      const { files, summary } = await scan(tar, { sha });

      expect(Object.fromEntries(files.map((entry) => [entry.path, entry.sha256]))).toEqual(
        Object.fromEntries(
          Object.entries(contents).map(([name, text]) => [
            name,
            createHash("sha256").update(text).digest("hex"),
          ]),
        ),
      );
      expect(summary.commitVerified).toBe(true);
      expect(summary.skipped.symlink).toBe(2);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("unsafe paths refuse the whole archive", () => {
  const raw = (name: string, type = "0") => header({ name, type });

  it.each([
    ["..", raw(`${ROOT}/../evil`)],
    [".. as the last component", raw(`${ROOT}/a/..`)],
    ["an absolute path", raw("/etc/passwd")],
    ["a . component", raw(`${ROOT}/./a`)],
    ["an empty component", raw(`${ROOT}//a`)],
    ["an empty path", raw("")],
    [".git", raw(`${ROOT}/.git/config`)],
    [".GiT in any case", raw(`${ROOT}/sub/.GiT/hooks/x`)],
    ["a second top folder", raw("other/a")],
    ["a file as the top entry", raw("other")],
    ["a trailing slash on a file", raw(`${ROOT}/a/`)],
    ["the top folder twice", root()],
  ])("%s", async (_name, entry) => {
    await refuses(archive(entry), "ARCHIVE_UNSAFE_PATH");
  });

  it("no top folder at all, or an absurdly long one", async () => {
    await refuses(Buffer.concat([commit(), END]), "ARCHIVE_UNSAFE_PATH");
    await refuses(END, "ARCHIVE_UNSAFE_PATH");

    for (const [length, accepted] of [
      [255, true],
      [256, false],
    ] as const) {
      const tar = Buffer.concat([
        commit(),
        extended("x", record("path", "r".repeat(length) + "/")),
        header({ name: "short/", type: "5" }),
        END,
      ]);
      await (accepted ? scan(tar) : refuses(tar, "ARCHIVE_UNSAFE_PATH"));
    }
  });

  it("applies the same rules to a path from an extended header", async () => {
    for (const path of [`${ROOT}/../evil`, "/etc/passwd", `${ROOT}/x/.GIT/y`, "other/a"]) {
      const entry = Buffer.concat([
        extended("x", record("path", path)),
        header({ name: `${ROOT}/harmless` }),
      ]);
      await refuses(archive(entry), "ARCHIVE_UNSAFE_PATH");
    }
  });

  it("applies the same rules to the ustar prefix field", async () => {
    await refuses(archive(header({ name: "evil", prefix: `${ROOT}/..` })), "ARCHIVE_UNSAFE_PATH");
  });

  it("applies them to skipped entries too", async () => {
    await refuses(archive(header({ name: `${ROOT}/node_modules/../../x` })), "ARCHIVE_UNSAFE_PATH");
    await refuses(
      archive(header({ name: `${ROOT}/../l`, type: "2", linkName: "x" })),
      "ARCHIVE_UNSAFE_PATH",
    );
  });

  it("refuses exact duplicates, short, long, or inside a file or link", async () => {
    const long = "d/".repeat(30) + "f";
    const link = header({ name: `${ROOT}/a`, type: "2", linkName: "/tmp" });
    await refuses(archive(file("a"), file("a")), "ARCHIVE_UNSAFE_PATH");
    await refuses(archive(file("a"), directory("a/")), "ARCHIVE_UNSAFE_PATH");
    await refuses(archive(file(long), file(long)), "ARCHIVE_UNSAFE_PATH");
    await refuses(archive(file("a"), file("a/b")), "ARCHIVE_UNSAFE_PATH");
    await refuses(archive(link, file("a/b")), "ARCHIVE_UNSAFE_PATH");
    await refuses(archive(file("a/b"), file("a")), "ARCHIVE_UNSAFE_PATH");
  });
});

describe("entry types and malformed tar data", () => {
  it.each(["1", "3", "4", "6", "7", "S", "L", "K", "V", "\0"])(
    "refuses entry type %j",
    async (type) => {
      await refuses(archive(header({ name: `${ROOT}/a`, type })), "ARCHIVE_UNSUPPORTED_ENTRY");
    },
  );

  const entry = header({ name: `${ROOT}/a` });
  const x = (...records: Buffer[]) => Buffer.concat([extended("x", ...records), entry]);
  const path = record("path", `${ROOT}/b`);

  it.each<[string, Buffer]>([
    ["a wrong checksum", header({ name: `${ROOT}/a`, checksum: "0000001\0" })],
    ["another magic", header({ name: `${ROOT}/a`, patch: (h) => h.write("ustar  \0", 257) })],
    [
      "a base-256 size",
      header({ name: `${ROOT}/a`, patch: (h) => h.writeUInt32BE(0x80000001, 124) }),
    ],
    ["bytes hidden after a name", header({ name: `${ROOT}/a\0hidden` })],
    ["a link target on a file", header({ name: `${ROOT}/a`, linkName: "/etc/passwd" })],
    ["a folder with contents", header({ name: `${ROOT}/a/`, type: "5", size: 1 })],
    [
      "non-zero padding",
      Buffer.concat([header({ name: `${ROOT}/a`, size: 1 }), Buffer.alloc(512, 65)]),
    ],
    ["a second global header", commit()],
    ["a sparse-file record", x(record("GNU.sparse.major", "1"))],
    ["an unknown record", x(record("mtime", "1"))],
    ["a comment in an entry header", x(record("comment", SHA))],
    ["a repeated record", x(path, path)],
    ["an empty value", x(record("path", ""))],
    ["a NUL in a path record", x(record("path", `${ROOT}/a\0b`))],
    ["linkpath on a file", x(record("linkpath", "/etc/passwd"))],
    ["conflicting sizes", Buffer.concat([extended("x", record("size", "2")), file("a", "x")])],
    ["a negative size record", x(record("size", "-1"))],
    ["a record length past the end", x(Buffer.from("99 path=a\n"))],
    ["a record without a newline", x(Buffer.from("8 path=ab"))],
    ["a zero record length", x(Buffer.from("0 path=a\n"))],
    ["two extended headers in a row", Buffer.concat([extended("x", path), x(path)])],
    ["an extended header at the end", extended("x", path)],
    ["an oversized extended header", x(record("path", "a/".repeat(40_000)))],
    ["a single zero block", Buffer.concat([Buffer.alloc(512), entry])],
  ])("refuses %s", async (_name, part) => {
    await refuses(archive(part), "ARCHIVE_INVALID");
  });

  it("refuses a missing end marker, a cut archive and data after the marker", async () => {
    const complete = archive(file("a", "x".repeat(600)));
    await refuses(complete.subarray(0, -1024), "ARCHIVE_INVALID");
    await refuses(complete.subarray(0, -512), "ARCHIVE_INVALID");
    await refuses(complete.subarray(0, 1024 + 512 + 700), "ARCHIVE_INVALID");
    await refuses(Buffer.concat([complete, file("late")]), "ARCHIVE_INVALID");
    await refuses(
      Buffer.concat([complete, Buffer.alloc(9_999), Buffer.from("x")]),
      "ARCHIVE_INVALID",
    );
    await expect(scan(Buffer.concat([complete, Buffer.alloc(9_999)]))).resolves.toBeDefined();
  });

  it("refuses broken, cut or extended gzip data", async () => {
    const gzip = gzipSync(archive(file("a")));
    await refuses(gzip.subarray(0, -5), "ARCHIVE_INVALID", { raw: true });
    await refuses(Buffer.from("not gzip"), "ARCHIVE_INVALID", { raw: true });
    await refuses(Buffer.concat([gzip, Buffer.alloc(8)]), "ARCHIVE_INVALID", { raw: true });
    await refuses(Buffer.concat([gzip, Buffer.from("junk")]), "ARCHIVE_INVALID", { raw: true });
    await refuses(Buffer.alloc(0), "ARCHIVE_INVALID", { raw: true });
  });

  it("refuses another commit and records a missing one", async () => {
    await refuses(archive(), "COMMIT_MISMATCH", { sha: "f".repeat(40) });
    const { summary } = await scan(Buffer.concat([root(), file("a"), END]));
    expect(summary.commitVerified).toBe(false);
  });

  it("never fails with anything but a ScanError on random corruption", async () => {
    const good = archive(directory("d/"), file("d/a.ts", "x".repeat(900)), file("n".repeat(120)));
    let state = 12_345;
    const random = (limit: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return state % limit;
    };
    let refused = 0;

    for (let round = 0; round < 400; round += 1) {
      const bad = Buffer.from(good);
      for (let flips = 0; flips <= random(4); flips += 1) bad[random(bad.length)] = random(256);
      try {
        const { files } = await scan(bad);
        for (const { path } of files) expect(path).not.toMatch(/(^|\/)\.{0,2}(\/|$)/);
      } catch (error) {
        refused += 1;
        expect((error as Error).name).toBe("ScanError");
      }
    }

    expect(refused).toBeGreaterThan(100);
  });
});

describe("limits", () => {
  it("counts compressed bytes", async () => {
    const gzip = gzipSync(archive(file("a")));
    await refuses(gzip, "ARCHIVE_TOO_LARGE", {
      raw: true,
      limits: { maxArchiveBytes: gzip.length - 1 },
    });
    await scan(gzip, { raw: true, limits: { maxArchiveBytes: gzip.length } });
  });

  it("counts every decompressed byte: headers, padding, skipped files, the end", async () => {
    const tar = archive(file("node_modules/a.js", "x".repeat(5_000)), file("b"));
    await refuses(tar, "EXTRACTED_TOO_LARGE", { limits: { maxExtractedBytes: tar.length - 1 } });
    const { summary } = await scan(tar, { limits: { maxExtractedBytes: tar.length } });
    expect(summary.extractedBytes).toBe(tar.length);
  });

  it("stops a decompression bomb early", async () => {
    // About 1 GB of zeros in about 1 MB, in 64 concatenated gzip members.
    const bomb = Buffer.concat(Array<Buffer>(64).fill(gzipSync(Buffer.alloc(16_000_000))));
    const started = performance.now();
    const before = process.memoryUsage().rss;
    await refuses(
      Buffer.concat([gzipSync(archive().subarray(0, -1024)), bomb]),
      "EXTRACTED_TOO_LARGE",
      { raw: true },
    );
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(process.memoryUsage().rss - before).toBeLessThan(150_000_000);
  });

  it("counts entries of every kind, and kept files", async () => {
    const tar = archive(directory("d/"), file("d/a"), file("node_modules/b"));
    await refuses(tar, "TOO_MANY_ENTRIES", { limits: { maxEntries: 3 } });
    await scan(tar, { limits: { maxEntries: 4 } });
    await refuses(archive(file("a"), file("b")), "TOO_MANY_FILES", { limits: { maxFiles: 1 } });
    await scan(archive(file("a"), file("vendor/b")), { limits: { maxFiles: 1 } });
  });

  it("bounds the folders that exist only as parents", async () => {
    await refuses(archive(file("a/b/c/d/e/f/g")), "TOO_MANY_ENTRIES", {
      limits: { maxEntries: 5 },
    });
  });

  it("skips and counts large files, long paths and deep paths", async () => {
    const deep = (folders: number) => "d/".repeat(folders) + "f";
    const { files, summary } = await scan(
      archive(
        file("large", "x".repeat(101)),
        file("exact", "x".repeat(100)),
        file("n".repeat(1_025)),
        file("m".repeat(1_024)),
        file(deep(21)),
        file(deep(20)),
      ),
      { limits: { maxFileBytes: 100 } },
    );
    expect(files.map((entry) => entry.path)).toEqual(["exact", "m".repeat(1_024), deep(20)]);
    expect(summary.skipped).toMatchObject({
      file_too_large: 1,
      path_too_long: 1,
      path_too_deep: 1,
    });
  });
});

describe("skipped and flagged entries", () => {
  it("skips links, excluded folders, binaries, LFS pointers and unprintable names", async () => {
    const { files, summary } = await scan(
      archive(
        header({ name: `${ROOT}/link`, type: "2", linkName: "../../etc/passwd" }),
        ...["node_modules", "dist", "build", "coverage", ".next", "vendor", "__pycache__"].map(
          (folder) => file(`pkg/${folder}/a.js`),
        ),
        file("logo.png", Buffer.from([1, 0, 2])),
        file("latin1.txt", Buffer.from([0xe9, 0x0a])),
        file("model.bin", "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n"),
        file("line\nbreak"),
        file(Buffer.from([0x61, 0xff])),
        file("vendor.js"),
      ),
    );
    expect(files.map((entry) => entry.path)).toEqual(["vendor.js"]);
    expect(summary.skipped).toEqual({
      symlink: 1,
      excluded_directory: 7,
      unprintable_path: 2,
      path_too_long: 0,
      path_too_deep: 0,
      file_too_large: 0,
      binary: 2,
      lfs_pointer: 1,
    });
  });

  it("keeps names that differ only by case and counts them", async () => {
    const { files, summary } = await scan(archive(file("Readme.md"), file("README.md")));
    expect(files).toHaveLength(2);
    expect(summary.caseCollisions).toBe(1);
  });

  it("flags generated files and leaves odd names without a language", async () => {
    const { files } = await scan(
      archive(
        file("package-lock.json"),
        file("a.min.js"),
        file("gen.go", "// Code generated by x. DO NOT EDIT.\n"),
        file("constructor"),
        file("plain.ts"),
      ),
    );
    expect(files.map((entry) => [entry.language, entry.generated])).toEqual([
      ["json", true],
      ["javascript", true],
      ["go", true],
      [null, false],
      ["typescript", false],
    ]);
  });

  it("returns no file contents", async () => {
    const secret = "AKIA" + "X".repeat(16);
    const result = await scan(archive(file(".env", `KEY=${secret}\n`), padded(Buffer.alloc(0))));
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.files).toHaveLength(1);
  });
});

describe("which files are parsed", () => {
  it("JavaScript and TypeScript, except generated ones, with their contents and line count", async () => {
    const seen: unknown[] = [];
    const { files, parse } = await scan(
      archive(
        file("a.ts", "one\ntwo"),
        file("b.md", "text"),
        file("c.js", "// @generated\n"),
        file("d.min.js", "x"),
        file("e.CJS", "y\n"),
        file("node_modules/f.js", "z"),
      ),
      {
        parser: {
          parse: async (path, contents, lines) => {
            seen.push([path, contents.toString(), lines]);
            return { ...withoutSymbols("partial"), skippedNames: 2 };
          },
        },
      },
    );
    expect(seen).toEqual([
      ["a.ts", "one\ntwo", 2],
      ["e.CJS", "y\n", 1],
    ]);
    expect(files.map((entry) => entry.parse)).toEqual([
      "partial",
      null,
      "skipped",
      "skipped",
      "partial",
    ]);
    expect(parse).toMatchObject({ files: { partial: 2, skipped: 2 }, skippedNames: 4 });
  });
});
