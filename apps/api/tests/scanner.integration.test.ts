// Gated: runs inside the worker container (CI smoke step 24) against the real
// scanner container, through the shared socket.
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DOWNLOAD_TIMEOUT_MS } from "../src/analysis/config.js";
import { scanWithScanner } from "../src/scanner/client.js";
import { SCAN_LIMITS, type ScanLimits } from "../src/scanner/limits.js";
import { ROOT, SHA, archive, chunks, extended, file, header, record } from "./archive-fixtures.js";

const scan = (gzip: Uint8Array, limits: Partial<ScanLimits> = {}) =>
  scanWithScanner({
    source: chunks(gzip),
    commitSha: SHA,
    limits: { ...SCAN_LIMITS, ...limits },
    // As long as the worker waits: hostile code may use all of its limits.
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
  });

describe.runIf(process.env.DEVMIRROR_RUN_SCANNER_INTEGRATION === "1")(
  "the real scanner container",
  { timeout: DOWNLOAD_TIMEOUT_MS + 10_000 },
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

    it("parses hostile files next to good ones, with the real limits", async () => {
      const hostile: Record<string, string> = {
        "hang.ts": "async(".repeat(24),
        "deep.ts": "(".repeat(5_000) + "1" + ")".repeat(5_000),
        "memory.ts": "[],".repeat(330_000),
        "line.js": "var a;".repeat(1_000) + `x("${"y".repeat(990)}");`.repeat(990),
        "many.ts": "var a;\n".repeat(5_000),
        "names.ts": "class A { '\u202e text'() {} [`x`]() {} }\nvar \u3164, b\u200d;\n",
      };
      const { files, parse } = await scan(
        gzipSync(
          archive(
            ...Object.entries(hostile).flatMap(([name, source], index) => [
              file(name, source),
              file(`good${index}.ts`, "export function good() {}\n"),
            ]),
          ),
        ),
      );
      const status = Object.fromEntries(files.map((entry) => [entry.path, entry.parse]));
      expect(status).toMatchObject({
        "hang.ts": "timed_out",
        "deep.ts": "too_complex",
        // On a slow machine the time limit comes before the memory limit.
        "memory.ts": expect.stringMatching(/^(too_complex|timed_out)$/),
        "line.js": "parsed",
        "many.ts": "limit_reached",
        "names.ts": "parsed",
      });
      for (const entry of files.filter(({ path }) => path.startsWith("good"))) {
        expect(entry).toMatchObject({
          parse: "parsed",
          symbols: [{ name: "good", exported: true }],
        });
      }
      expect(
        files.find(({ path }) => path === "names.ts")?.symbols.map(({ name }) => name),
      ).toEqual(["A", "\u3164", "b\u200d"]);
      expect(parse).toMatchObject({ skippedNames: 2, symbols: 6 + 1_000 + 2_000 + 3 });
    });

    it("finishes a scan whose parsing time runs out", async () => {
      const files = Array.from({ length: 300 }, (_, index) =>
        file(`${index}.ts`, "async(".repeat(24)),
      );
      const result = await scan(gzipSync(archive(file("good.ts"), ...files, file("last.md"))), {
        maxFileParseMs: 500,
        maxParseMs: 4_000,
      });
      expect(result.files).toHaveLength(302);
      expect(result.files[0]?.parse).toBe("parsed");
      expect(result.parse.files.timed_out).toBeGreaterThan(0);
      expect(result.parse.files.not_parsed).toBeGreaterThan(280);
      expect((await scan(gzipSync(archive(file("a.ts"))))).parse.files.parsed).toBe(1);
    });

    const APP = {
      "package.json": JSON.stringify({
        dependencies: { express: "5", react: "19", "react-dom": "19" },
      }),
      "server.js": `import express from "express";
const app = express();
app.post("/api/items", (req, res) => { res.status(201).json({ message: "Saved." }); });
app.listen(1);
`,
      "src/App.jsx": `export default function App() {
  const save = () => fetch("/api/items", { method: "POST" });
  return <button onClick={save}>Save</button>;
}
`,
      "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App.jsx";
createRoot(document.body).render(<App />);
`,
    };
    const app = (...more: Buffer[]) =>
      gzipSync(
        archive(...Object.entries(APP).map(([name, source]) => file(name, source)), ...more),
      );

    it("follows a request from the page to the answer", async () => {
      const { facts } = await scan(app());
      expect(facts.project.state).toBe("ready");
      expect(facts.flows.map(({ name, method }) => [name, method])).toEqual([["save", "POST"]]);
      expect(facts.flows[0]?.targets[0]?.route).toBe(facts.routes[0]?.key);
      expect(facts.routes[0]?.endings[0]).toMatchObject({ status: 201, messages: ["Saved."] });
    });

    it("keeps the files when the time to follow the code runs out", async () => {
      const { files, facts } = await scan(app(), { maxTraceMs: 1 });
      expect(files).toHaveLength(4);
      expect(facts.project.reasons.map(({ code }) => code)).toContain("limit_reached");
    });

    it("follows hostile code within its memory limit", async () => {
      const { files, facts } = await scan(
        app(
          file("src/deep.js", `export const a = ${"[".repeat(900)}${"]".repeat(900)};\n`),
          file("src/wide.js", `export const a = [${"{a:1},".repeat(60_000)}];\n`),
          ...Array.from({ length: 30 }, (_, index) =>
            file(`src/many${index}.js`, `export const a = [${"[1],".repeat(60_000)}];\n`),
          ),
        ),
      );
      expect(files).toHaveLength(36);
      expect(["ready", "partial"]).toContain(facts.project.state);
      expect((await scan(app())).facts.routes).toHaveLength(1);
    });

    it("scans the largest allowed file count within its memory limit", async () => {
      const files = Array.from({ length: SCAN_LIMITS.maxFiles }, (_value, index) =>
        file(`${"folder-".repeat(20)}/${index}.ts`, "x\n".repeat(500)),
      );
      expect((await scan(gzipSync(archive(...files)))).files).toHaveLength(SCAN_LIMITS.maxFiles);
    });
  },
);
