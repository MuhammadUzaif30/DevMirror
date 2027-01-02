// Measures the analysis with real public projects, without an AI and without a
// reviewer: `npm run measure -- <label>`. Local only, never in CI.
//
// Each archive is fetched with the GitHub login of the `gh` program at the commit
// of projects.json, and goes through the real scanner in a container of its own
// with the limits of compose.yaml: no network, nothing of the repository is run
// or installed. Only names, commits and numbers are written down; the archives
// are deleted at the end.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DOWNLOAD_TIMEOUT_MS, ENGINE_VERSION } from "../../src/analysis/config.js";
import { scanWithScanner } from "../../src/scanner/client.js";
import { ScanError } from "../../src/scanner/errors.js";
import { SCAN_LIMITS } from "../../src/scanner/limits.js";
import { type Measured, countsOf, summaryOf } from "./count.js";

const IMAGE = "node:24.23.0-bookworm-slim";
const MAX_JOBS = 3;
const START_MS = 30_000;
const HELP = `npm run measure -- <label> [options]

  <label>            name of the file with the numbers: results/<label>.json
  --against <label>  compares with the numbers of an earlier run
  --group <name>     only the projects of this group of projects.json (may be repeated)
  --only <text>      only projects with this text in their name
  --jobs <1-${MAX_JOBS}>       containers at the same time, 768 MB each (2)
  --archives <dir>   keeps the archives there for the next run; outside of the repository
  --details <dir>    also writes what was found for each project; outside of the repository
`;

interface Project {
  name: string;
  commit: string;
  group: string;
}

const here = import.meta.dirname;
const root = join(here, "../../../..");

/** Runs a program without a shell, and gives back what it says. */
function run(command: string, args: readonly string[], toFile?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    let wrong = "";
    if (toFile === undefined) child.stdout.on("data", (chunk) => (said += chunk));
    else child.stdout.pipe(createWriteStream(toFile));
    child.stderr.on("data", (chunk) => (wrong = (wrong + chunk).slice(-500)));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(said) : reject(new Error(`${command} failed: ${wrong.trim()}`)),
    );
  });
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function archiveOf({ name, commit }: Project, folder: string): Promise<string> {
  const path = join(folder, `${name.replace("/", "__")}@${commit}.tgz`);
  if (!(await exists(path))) {
    await run("gh", ["api", `repos/${name}/tarball/${commit}`], `${path}.part`);
    await rename(`${path}.part`, path);
  }
  return path;
}

/** The same scanner as in compose.yaml, for one scan: then its peak of memory is the scan's. */
async function startScanner(modules: string): Promise<{
  socketPath: string;
  peakMb: () => Promise<number | null>;
  stop: () => Promise<void>;
}> {
  const name = `devmirror-measure-${randomBytes(6).toString("hex")}`;
  const folder = await mkdtemp(join(tmpdir(), "devmirror-measure-"));
  const mount = (from: string, to: string) => `${from}:/workspace/${to}:ro`;
  const stop = async () => {
    await run("docker", ["rm", "--force", name]).catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
  };
  const socketPath = join(folder, "scanner.sock");

  try {
    // prettier-ignore
    await run("docker", [
      "run", "--detach", "--name", name, "--init",
      "--network", "none",
      "--read-only", "--tmpfs", "/tmp:size=64m,mode=1777,nosuid,nodev",
      "--user", `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
      "--memory", "768m", "--cpus", "1", "--pids-limit", "128",
      "--env", "NODE_ENV=development",
      "--volume", mount(modules, "node_modules"),
      "--volume", mount(join(root, "package.json"), "package.json"),
      "--volume", mount(join(root, "tsconfig.base.json"), "tsconfig.base.json"),
      "--volume", mount(join(root, "apps/api"), "apps/api"),
      "--volume", mount(join(root, "packages"), "packages"),
      "--volume", `${folder}:/run/devmirror-scanner`,
      "--workdir", "/workspace",
      IMAGE, "node", "--import", "tsx", "apps/api/src/scanner/server.ts",
    ]);
    const until = performance.now() + START_MS;
    while (!(await exists(socketPath))) {
      if (performance.now() > until) throw new Error("the scanner container did not start");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    socketPath,
    stop,
    peakMb: async () => {
      const peak = await run("docker", ["exec", name, "cat", "/sys/fs/cgroup/memory.peak"]).catch(
        () => "",
      );
      return peak.trim() === "" ? null : Math.round(Number(peak) / 1_000_000);
    },
  };
}

async function measure(
  project: Project,
  archives: string,
  modules: string,
  details?: string,
): Promise<Measured> {
  const path = await archiveOf(project, archives);
  const scanner = await startScanner(modules);
  const started = performance.now();
  const base = {
    ...project,
    seconds: 0,
    peakMb: null,
    failed: null,
    print: null,
    counts: null,
  } satisfies Measured;
  const seconds = () => Math.round((performance.now() - started) / 100) / 10;

  try {
    const { facts } = await scanWithScanner({
      source: createReadStream(path),
      commitSha: project.commit,
      limits: SCAN_LIMITS,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      socketPath: scanner.socketPath,
    });
    const time = seconds();
    if (details !== undefined) {
      const file = join(details, `${project.name.replace("/", "__")}.json`);
      await writeFile(file, JSON.stringify(facts));
    }
    return {
      ...base,
      seconds: time,
      peakMb: await scanner.peakMb(),
      print: createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 12),
      counts: countsOf(facts),
    };
  } catch (error) {
    if (!(error instanceof ScanError)) throw error;
    return { ...base, seconds: seconds(), peakMb: await scanner.peakMb(), failed: error.code };
  } finally {
    await scanner.stop();
  }
}

const resultPath = (label: string) => join(here, "results", `${label}.json`);

async function outside(folder: string | undefined): Promise<string | undefined> {
  if (folder === undefined) return undefined;
  await mkdir(folder, { recursive: true });
  const path = await realpath(folder);
  if (`${path}/`.startsWith(`${await realpath(root)}/`)) {
    throw new Error("Code of other people never goes into the repository: choose another folder.");
  }
  return path;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      against: { type: "string" },
      group: { type: "string", multiple: true },
      only: { type: "string" },
      jobs: { type: "string", default: "2" },
      archives: { type: "string" },
      details: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  const [label] = positionals;
  const isLabel = (text: string) => /^[\w.-]+$/.test(text);
  const jobs = Number(values.jobs);

  if (
    values.help ||
    label === undefined ||
    ![label, values.against ?? label].every(isLabel) ||
    !(Number.isInteger(jobs) && jobs >= 1 && jobs <= MAX_JOBS)
  ) {
    process.stdout.write(HELP);
    process.exitCode = values.help ? 0 : 2;
    return;
  }

  const all = JSON.parse(await readFile(join(here, "projects.json"), "utf8")) as Project[];
  const projects = all.filter(
    ({ name, group }) =>
      (values.group?.includes(group) ?? true) && name.includes(values.only ?? ""),
  );
  if (projects.length === 0) throw new Error("No project fits.");
  const before =
    values.against === undefined
      ? undefined
      : (JSON.parse(await readFile(resultPath(values.against), "utf8")) as {
          projects: Measured[];
        });
  const kept = await outside(values.archives);
  const details = await outside(values.details);
  const archives = kept ?? (await mkdtemp(join(tmpdir(), "devmirror-archives-")));
  // A checkout for a comparison can have a link there, and Docker needs the folder itself.
  const modules = await realpath(join(root, "node_modules"));
  const measured: Measured[] = [];
  const waiting = [...projects];

  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const one = await measure(next, archives, modules, details);
      measured.push(one);
      process.stdout.write(
        `${String(measured.length).padStart(3)}/${projects.length} ` +
          `${(one.failed ?? one.counts?.state ?? "").padEnd(12)} ` +
          `${String(one.seconds).padStart(6)} s ${String(one.peakMb ?? "?").padStart(4)} MB  ${one.name}\n`,
      );
    }
  };

  try {
    await Promise.all(Array.from({ length: jobs }, work));
  } finally {
    if (kept === undefined) await rm(archives, { recursive: true, force: true });
  }

  const order = new Map(projects.map(({ name }, at) => [name, at]));
  measured.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  const rows = measured.map((one) => `    ${JSON.stringify(one)}`).join(",\n");
  await mkdir(join(here, "results"), { recursive: true });
  await writeFile(
    resultPath(label),
    `{\n  "engine": ${JSON.stringify(ENGINE_VERSION)},\n  "projects": [\n${rows}\n  ]\n}\n`,
  );

  const old = new Map(before?.projects.map((one) => [one.name, one]));
  for (const group of [...new Set(measured.map((one) => one.group))].sort()) {
    const own = measured.filter((one) => one.group === group);
    const known = own.flatMap(({ name }) => old.get(name) ?? []);
    process.stdout.write(`\n== ${group}\n`);
    if (known.length > 0) {
      process.stdout.write(`before (${values.against}):\n  ${summaryOf(known).join("\n  ")}\n`);
      process.stdout.write("now:\n");
    }
    process.stdout.write(`  ${summaryOf(own).join("\n  ")}\n`);
  }
  if (before) {
    const changed = measured.filter(({ name, print }) => old.get(name)?.print !== print);
    process.stdout.write(`\nAnything different in ${changed.length} projects.\n`);
  }
}

await main();
