import { createHash } from "node:crypto";
import type { ExplanationTexts, TextReport, WrittenText } from "@devmirror/shared";
import type { Pool } from "pg";
import { isPlainText } from "../flows/personal.js";
import { SHOWN_FIRST } from "./store.js";

/** "This is wrong": texts by the AI that one user does not want to see any more. */

export const MAX_REPORT_NOTE = 500;
/** One place shows a few texts. A page with many addresses has a name for each. */
export const MAX_REPORTED_TEXTS = 50;
export const MAX_REPORTS = 500;
export const REPORT_BODY_LIMIT = "32kb";
const MAX_FIELD = 2_000;
const MAX_LINE = 10_000_000;

/** The fields of each kind, in a fixed order. `?` may be null. */
const FIELDS = {
  about: ["text"],
  purpose: ["role", "path", "name?", "text"],
  page: ["pageId", "name"],
  route: ["path", "name"],
  action: ["flowId", "startId?", "text", "label?", "about?"],
  step: ["path", "line", "name", "label", "text"],
} as const satisfies Record<WrittenText["kind"], readonly string[]>;

const fieldsOf = (kind: WrittenText["kind"]) =>
  FIELDS[kind].map((field) => ({ name: field.replace("?", ""), isOptional: field.endsWith("?") }));

const isField = (name: string, isOptional: boolean, value: unknown): boolean =>
  name === "line"
    ? Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_LINE
    : (isOptional && value === null) || isPlainText(value, MAX_FIELD);

function parseText(value: unknown): WrittenText | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Record<string, unknown>;
  const { kind, writtenBy } = given;
  if (typeof kind !== "string" || !Object.hasOwn(FIELDS, kind) || writtenBy !== "ai") {
    return undefined;
  }
  const fields = fieldsOf(kind as WrittenText["kind"]);
  const isValid =
    Object.keys(given).length === fields.length + 2 &&
    fields.every(
      ({ name, isOptional }) =>
        Object.hasOwn(given, name) && isField(name, isOptional, given[name]),
    );
  return isValid ? (given as unknown as WrittenText) : undefined;
}

/** Exactly { texts }; otherwise undefined. */
export function parseReport(body: unknown): WrittenText[] | undefined {
  if (typeof body !== "object" || body === null || Object.keys(body).join() !== "texts") {
    return undefined;
  }
  const { texts } = body as { texts: unknown };
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > MAX_REPORTED_TEXTS) {
    return undefined;
  }
  const parsed = (texts as unknown[]).flatMap((text) => parseText(text) ?? []);
  return parsed.length === texts.length ? parsed : undefined;
}

/** Exactly { note }; null is no note. Undefined if it is not valid. */
export function parseReportNote(body: unknown): { note: string | null } | undefined {
  if (typeof body !== "object" || body === null || Object.keys(body).join() !== "note") {
    return undefined;
  }
  const { note } = body as { note: unknown };
  if (note === null) return { note };
  if (!isPlainText(note, MAX_REPORT_NOTE)) return undefined;
  return { note: note.trim() || null };
}

/**
 * The same text about the same thing. Lines move with every change of a file: the text of a
 * step is still the same one.
 */
export const sameText = (text: WrittenText): string =>
  JSON.stringify([
    text.kind,
    ...fieldsOf(text.kind).flatMap(({ name }) =>
      name === "line" ? [] : [(text as unknown as Record<string, unknown>)[name]],
    ),
  ]);

/** Everything that an AI wrote, as single texts. */
export const writtenTexts = (
  { actions, pages, purposes, routes, steps }: ExplanationTexts,
  about: string | null,
): WrittenText[] =>
  [
    ...(about === null ? [] : [{ kind: "about", text: about, writtenBy: "ai" } as const]),
    ...purposes.map((one) => ({ kind: "purpose", ...one }) as const),
    ...pages.map((one) => ({ kind: "page", ...one }) as const),
    ...routes.map((one) => ({ kind: "route", ...one }) as const),
    ...actions.map((one) => ({ kind: "action", ...one }) as const),
    ...steps.map((one) => ({ kind: "step", ...one }) as const),
  ].filter(({ writtenBy }) => writtenBy === "ai");

/** The reports that are about something in `current`, with the texts as they are there. */
export function reportsAbout(
  reports: readonly TextReport[],
  current: readonly WrittenText[],
): TextReport[] {
  const known = new Map<string, WrittenText[]>();
  for (const text of current) {
    const key = sameText(text);
    known.set(key, [...(known.get(key) ?? []), text]);
  }
  return reports.flatMap(({ id, note, texts }) => {
    const found = [...new Set(texts.map(sameText))].flatMap((key) => known.get(key) ?? []);
    return found.length === 0 ? [] : [{ id, note, texts: found }];
  });
}

const fingerprintOf = (texts: readonly WrittenText[]) =>
  createHash("sha256")
    .update(JSON.stringify([...new Set(texts.map(sameText))].sort()))
    .digest("hex");

/**
 * The finished analysis $2 of the user $1, and its repository if it still exists for them. A page
 * can still show an older analysis: a report is about the repository, so Undo works there, too.
 */
const MINE_EVER = `analysis_runs AS run
  JOIN repositories AS r ON r.id = run.repository_id AND r.owner_user_id = run.user_id
    AND r.delete_requested_at IS NULL
  WHERE run.id = $2 AND run.user_id = $1 AND run.status = 'COMPLETED'`;
/** The one that counts now. Only its texts can be reported. */
const MINE = `${MINE_EVER} AND run.superseded_at IS NULL`;

interface SourceRow {
  repositoryId: string;
  commitSha: string;
  instructionsVersion: string;
  model: string;
  about: string | null;
  groups: ExplanationTexts[] | null;
}

/** `unknown_text`: the AI never wrote this here. `full`: more than MAX_REPORTS. */
export type ReportResult = TextReport | "unknown_text" | "full";

/** Every statement names the user, and a repository that still exists for them. */
export const createReportStore = (pool: Pool) => ({
  /**
   * The texts are only compared with what is saved, and the saved ones are kept: nobody can store
   * words of their own as a text of the AI. Undefined: there is no such analysis.
   */
  async add(
    userId: string,
    analysisId: string,
    texts: readonly WrittenText[],
  ): Promise<ReportResult | undefined> {
    const found = await pool.query<SourceRow>(
      `SELECT run.repository_id AS "repositoryId", run.commit_sha AS "commitSha",
              e.instructions_version AS "instructionsVersion", e.model, e.about,
              (SELECT jsonb_agg(g.texts ORDER BY g.position) FROM explanation_groups g
               WHERE g.explanation_id = e.id) AS groups
       FROM (SELECT run.* FROM ${MINE}) AS run
       LEFT JOIN explanations e ON e.repository_id = run.repository_id AND e.user_id = run.user_id
         AND e.commit_sha = run.commit_sha AND e.engine_version = run.engine_version
       -- The page may still show the older one of two.
       ORDER BY ${SHOWN_FIRST} LIMIT 5`,
      [userId, analysisId],
    );
    if (found.rows.length === 0) return undefined;

    const wanted = new Set(texts.map(sameText));
    for (const row of found.rows) {
      const saved = new Map(
        [
          ...writtenTexts(
            { actions: [], pages: [], purposes: [], routes: [], steps: [] },
            row.about,
          ),
          ...(row.groups ?? []).flatMap((group) => writtenTexts(group, null)),
        ].map((text) => [sameText(text), text]),
      );
      const own = [...wanted].flatMap((key) => saved.get(key) ?? []);
      if (own.length < wanted.size) continue;
      const added = await pool.query<TextReport>(
        `INSERT INTO text_reports AS t
           (user_id, repository_id, commit_sha, instructions_version, model, texts, fingerprint)
         SELECT r.owner_user_id, r.id, $3, $4, $5, $6::jsonb, $7 FROM repositories r
         WHERE r.owner_user_id = $1 AND r.id = $2 AND r.delete_requested_at IS NULL
           AND (SELECT count(*) FROM text_reports o
                WHERE o.user_id = $1 AND o.repository_id = $2) < $8
         ON CONFLICT (user_id, repository_id, fingerprint) DO UPDATE SET note = t.note
         RETURNING t.id, t.texts, t.note`,
        [
          userId,
          row.repositoryId,
          row.commitSha,
          row.instructionsVersion,
          row.model,
          JSON.stringify(own),
          fingerprintOf(own),
          MAX_REPORTS,
        ],
      );
      return added.rows[0] ?? "full";
    }
    return "unknown_text";
  },

  /** False: there is no such report of this user in the repository of this analysis. */
  async note(userId: string, analysisId: string, id: string, note: string | null) {
    const changed = await pool.query(
      `UPDATE text_reports AS t SET note = $4
       WHERE t.id = $3 AND t.user_id = $1
         AND t.repository_id = (SELECT run.repository_id FROM ${MINE_EVER})`,
      [userId, analysisId, id, note],
    );
    return changed.rowCount === 1;
  },

  /** Undo: the text is shown again. */
  async remove(userId: string, analysisId: string, id: string) {
    const removed = await pool.query(
      `DELETE FROM text_reports AS t
       WHERE t.id = $3 AND t.user_id = $1
         AND t.repository_id = (SELECT run.repository_id FROM ${MINE_EVER})`,
      [userId, analysisId, id],
    );
    return removed.rowCount === 1;
  },
});

export type ReportStore = ReturnType<typeof createReportStore>;
