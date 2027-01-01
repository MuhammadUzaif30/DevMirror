// The owner's own reports about texts of the AI (README "This is wrong").
// Usage: reports
// Only those of the owner's account (DEVMIRROR_OWNER_EMAIL, DEVMIRROR_OWNER_GITHUB_ID): what
// another user reports is private. Exit codes: 0 done, 1 failed, 2 usage.
import type { WrittenText } from "@devmirror/shared";
import type { Pool } from "pg";
import { pathToFileURL } from "node:url";
import { type OwnerConfig, type OwnerIdentity, loadOwnerConfig } from "../auth/config.js";
import { effectiveAllowlistSql } from "../auth/session-store.js";
import { createDatabasePool } from "../db/pool.js";

export interface ListedReport {
  project: string;
  texts: WrittenText[];
  note: string | null;
  instructions: string;
  model: string;
  createdAt: Date;
}

export async function reportsOfOwner(pool: Pool, owner: OwnerIdentity): Promise<ListedReport[]> {
  const found = await pool.query<ListedReport>(
    `SELECT r.full_name AS project, t.texts, t.note, t.instructions_version AS instructions,
            t.model, t.created_at AS "createdAt"
     FROM text_reports t
     JOIN repositories r ON r.id = t.repository_id AND r.owner_user_id = t.user_id
       AND r.delete_requested_at IS NULL
     JOIN users u ON u.id = t.user_id AND u.deleted_at IS NULL
     WHERE ${effectiveAllowlistSql("u.id", "$1", "$2")}
     ORDER BY r.full_name, t.created_at, t.id`,
    [owner.email ?? null, owner.githubId ?? null],
  );
  return found.rows;
}

/**
 * Names, texts and notes come from strangers, from an AI and from a form. A terminal obeys
 * some characters, and others turn the order of the words around: none of them is printed.
 */
export const printable = (text: string): string =>
  text
    .replace(/\s+/gu, " ")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "\uFFFD")
    .trim();

const ROLES: Readonly<Record<string, string>> = { api_route: "Route", page: "Page" };

/** What it is about. The name by the AI stands with the texts. */
function itemOf(text: WrittenText): string {
  switch (text.kind) {
    case "about":
      return "The project";
    case "purpose": {
      const role = ROLES[text.role] ?? text.role.replaceAll("_", " ");
      return `${role} ${text.name === null ? "" : `${text.name}, `}${text.path}`;
    }
    case "page":
      return `Page ${text.pageId}`;
    case "route":
      return `Route ${text.path}`;
    case "action":
      return `Action ${text.label ?? text.flowId}`;
    case "step":
      return `Step ${text.name}, ${text.path}:${text.line}`;
  }
}

function wordsOf(text: WrittenText): string[] {
  switch (text.kind) {
    case "about":
    case "purpose":
      return [text.text];
    case "page":
    case "route":
      return [`Name: ${text.name}`];
    case "action":
      return [
        ...(text.label === null ? [] : [`Name: ${text.label}`]),
        `Someone ${text.text}`,
        ...(text.about === null ? [] : [text.about]),
      ];
    case "step":
      return [`Name: ${text.label}`, text.text];
  }
}

export function linesOf(reports: readonly ListedReport[]): string[] {
  if (reports.length === 0) return ["You have not reported any text."];
  const lines = [reports.length === 1 ? "1 report" : `${reports.length} reports`];
  let project: string | undefined;
  for (const report of reports) {
    if (report.project !== project) lines.push("", printable(report.project));
    project = report.project;
    // What the texts are about: the one with the file says more than the ID of a page.
    const main = report.texts.find(({ kind }) => kind === "purpose") ?? report.texts[0];
    lines.push(
      "",
      `  ${main ? printable(itemOf(main)) : "Unknown"}`,
      ...[...new Set(report.texts.flatMap(wordsOf))].map(
        (words) => `    Text: ${printable(words)}`,
      ),
      `    Note: ${report.note === null ? "-" : printable(report.note)}`,
      `    Instructions: ${printable(report.instructions)} (${printable(report.model)}), reported ${report.createdAt.toISOString().slice(0, 10)}`,
    );
  }
  return lines;
}

export interface ReportsCliDependencies {
  owner: OwnerConfig;
  read: (owner: OwnerIdentity) => Promise<ListedReport[]>;
  out: (line: string) => void;
  err: (line: string) => void;
}

export async function runReportsCommand(
  argv: readonly string[],
  { owner, read, out, err }: ReportsCliDependencies,
): Promise<number> {
  if (argv.length > 0) {
    err("Usage: npm run reports");
    return 2;
  }
  if (!owner.ok) {
    err(`Refused: nobody knows who the owner is. ${owner.problems.join(" ")}`);
    return 1;
  }
  for (const line of linesOf(await read(owner.owner))) out(line);
  return 0;
}

async function main(): Promise<number> {
  let pool: Pool | undefined;

  try {
    return await runReportsCommand(process.argv.slice(2), {
      owner: loadOwnerConfig(),
      read: (owner) => {
        pool ??= createDatabasePool();
        return reportsOfOwner(pool, owner);
      },
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } catch (error) {
    console.error(
      `The reports command failed (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    return 1;
  } finally {
    await pool?.end();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
