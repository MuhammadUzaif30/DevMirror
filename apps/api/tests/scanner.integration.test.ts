// Gated: runs inside the worker container (CI smoke step 24) against the real
// scanner container, through the shared socket.
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { scanWithScanner } from "../src/scanner/client.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import { ROOT, SHA, archive, chunks, extended, file, header, record } from "./archive-fixtures.js";

const scan = (gzip: Uint8Array) =>
  scanWithScanner({
    source: chunks(gzip),
    commitSha: SHA,
    limits: { ...SCAN_LIMITS },
    timeoutMs: 60_000,
  });

describe.runIf(process.env.DEVMIRROR_RUN_SCANNER_INTEGRATION === "1")(
  "the real scanner container",
  { timeout: 90_000 },
  () => {
    it("scans a normal archive", async () => {
      const { files, summary } = await scan(gzipSync(archive(file("src/a.ts"), file("b.md"))));
      expect(files.map((entry) => entry.path)).toEqual(["src/a.ts", "b.md"]);
      expect(summary.commitVerified).toBe(true);
    });

    it.each<[string, () => Buffer, string]>([
      ["traversal", () => archive(header({ name: `${ROOT}/../x` })), "ARCHIVE_UNSAFE_PATH"],
      [
        "traversal in an extended header",
        () =>
          archive(
            Buffer.concat([extended("x", record("path", "/etc/x")), header({ name: `${ROOT}/a` })]),
          ),
        "ARCHIVE_UNSAFE_PATH",
      ],
      [
        "a hard link",
        () => archive(header({ name: `${ROOT}/a`, type: "1", linkName: "/etc/passwd" })),
        "ARCHIVE_UNSUPPORTED_ENTRY",
      ],
      ["a cut archive", () => archive(file("a")).subarray(0, -1024), "ARCHIVE_INVALID"],
    ])("refuses %s", async (_name, build, code) => {
      await expect(scan(gzipSync(build()))).rejects.toMatchObject({ code });
    });

    it("refuses a decompression bomb and stays usable", async () => {
      const bomb = Buffer.concat(Array<Buffer>(64).fill(gzipSync(Buffer.alloc(16_000_000))));
      await expect(
        scan(Buffer.concat([gzipSync(archive().subarray(0, -1024)), bomb])),
      ).rejects.toMatchObject({ code: "EXTRACTED_TOO_LARGE" });
      expect((await scan(gzipSync(archive(file("a"))))).files).toHaveLength(1);
    });

    it("scans the largest allowed file count within its memory limit", async () => {
      const files = Array.from({ length: SCAN_LIMITS.maxFiles }, (_value, index) =>
        file(`${"folder-".repeat(20)}/${index}.ts`, "x\n".repeat(2_000)),
      );
      expect((await scan(gzipSync(archive(...files)))).files).toHaveLength(SCAN_LIMITS.maxFiles);
    });
  },
);
