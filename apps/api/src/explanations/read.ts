import { createHash } from "node:crypto";
import type {
  ExplanationState,
  ExplanationsResponse,
  ExplanationTexts,
  TextReport,
} from "@devmirror/shared";
import type { Pool } from "pg";
import { ENGINE_VERSION } from "../analysis/config.js";
import { createReportStore, reportsAbout, writtenTexts } from "./reports.js";
import { SHOWN_FIRST, WITH_TEXTS } from "./store.js";

const TRACED = "Everything here was traced from the code.";
const SENTENCES: Record<Exclude<ExplanationState, "running">, string> = {
  off: `Texts by AI are turned off. ${TRACED}`,
  none: `There are no texts by AI for this project. ${TRACED}`,
  waiting: "The texts for this project are written soon.",
  waiting_until_tomorrow:
    "The AI has done its work for today. The texts for this project follow tomorrow.",
  ready: "An AI wrote these texts. Everything else was traced from the code.",
  partial: "Some texts could not be written. There you see only what the program traced.",
  failed: `The texts could not be written. ${TRACED}`,
  cancelled:
    "Writing the texts was stopped. Where one is missing, you see what the program traced.",
};

interface Row {
  analysisId: string;
  commitSha: string;
  isOn: boolean;
  id: string | null;
  status: "WAITING" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED" | null;
  isCancelled: boolean;
  about: string | null;
  /** Null until a worker has counted them. */
  groups: number | null;
  saved: number;
  /** The AI could not answer some questions, or refuses all of them. Again in a few hours. */
  isPaused: boolean;
  isReplaced: boolean;
  /** Its latest analysis, with something to explain: texts come if somebody wants them. */
  canCome: boolean;
  /** From a time before AI was turned on, and opened for the first time since then. */
  isOpened: boolean;
  /** When it can go on tomorrow, if a limit of the day holds it back. */
  tomorrow: Date | null;
  /** Another one as soon as the user reports a text, or changes a report. Null: no reports. */
  reported: string | null;
}

function stateOf({
  status,
  tomorrow,
  isOn,
  isCancelled,
  isReplaced,
  canCome,
  saved,
}: Row): ExplanationState {
  // Reading it was the wish (below), so the worker puts it into the line in a moment.
  const none = isOn && canCome ? "waiting" : "none";

  switch (status) {
    case "COMPLETED":
      return "ready";
    case "PARTIAL":
      return isCancelled ? "cancelled" : "partial";
    case "FAILED":
      if (isReplaced) return isOn ? none : "off";
      return isCancelled ? "cancelled" : "failed";
    default:
      if (status !== null && isCancelled) return "cancelled";
      // Nobody goes on with it. What is there stays.
      if (!isOn) return saved > 0 ? "partial" : "off";
      if (status === null) return none;
      if (status === "RUNNING") return "running";
      return tomorrow === null ? "waiting" : "waiting_until_tomorrow";
  }
}

export function sentenceOf(
  state: ExplanationState,
  { saved, groups, isPaused = false }: Pick<Row, "saved" | "groups"> & { isPaused?: boolean },
): string {
  if (state === "waiting" && isPaused) {
    return "The texts are not finished yet. The AI is asked again in a few hours.";
  }

  if (state === "waiting" && saved > 0) {
    return "Some texts are there already. The others are written soon.";
  }

  if (state !== "running") {
    return SENTENCES[state];
  }

  const start = "The texts for this project are being written";
  return groups === null ? `${start}.` : `${start}: ${saved} of ${groups} parts are done.`;
}

export interface ReadExplanations {
  /** Another one as soon as anything in the answer is another one. */
  version: string;
  /** Undefined: the version is the one that the page knows already. */
  answer?: ExplanationsResponse;
}

/**
 * The API's side: the texts of one analysis of this user, or undefined if the
 * user has no such result. Any newer analysis of the same commit gets them, too.
 * One small statement is enough if the page `knows` the answer already.
 *
 * Opening a project is the wish for its texts, also if it was analyzed long before AI was
 * turned on: it is noted once, for the worker.
 *
 * Nobody can go on while the limit of the whole app is used up. The worker
 * notes it on the one it was working on, so everybody in the line waits for it.
 */
export async function readExplanations(
  pool: Pool,
  userId: string,
  analysisId: string,
  knows?: (version: string) => boolean,
  engineVersion = ENGINE_VERSION,
): Promise<ReadExplanations | undefined> {
  const found = await pool.query<Row>(
    `SELECT run.id AS "analysisId", run.commit_sha AS "commitSha", e.id, e.status, e.about,
            COALESCE(s.is_on, false) AS "isOn",
            e.cancel_requested_at IS NOT NULL AS "isCancelled",
            e.replaced_at IS NOT NULL AS "isReplaced", e.groups,
            wish."canCome", wish."canCome" AND s.is_on AND run.completed_at < s.on_since
              AND (r.texts_wanted_at IS NULL OR r.texts_wanted_at < s.on_since) AS "isOpened",
            COALESCE(e.status = 'WAITING' AND
              ((e.waits_for = 'retry' AND e.continues_at > now())
               OR EXISTS (SELECT 1 FROM explanations other
                          WHERE other.status = 'WAITING' AND other.waits_for = 'refused'
                            AND other.continues_at > now())), false) AS "isPaused",
            (SELECT count(*)::int FROM explanation_groups g WHERE g.explanation_id = e.id) AS saved,
            CASE WHEN e.waits_for = 'user_limit' AND e.continues_at > now() THEN e.continues_at
                 WHEN e.status = 'WAITING' THEN
                   (SELECT max(other.continues_at) FROM explanations other
                    WHERE other.status = 'WAITING' AND other.waits_for = 'day_limit'
                      AND other.continues_at > now()) END AS tomorrow,
            (SELECT md5(json_agg(json_build_array(t.id, t.note) ORDER BY t.id)::text)
             FROM text_reports t
             WHERE t.user_id = run.user_id AND t.repository_id = run.repository_id) AS reported
     FROM analysis_runs run
     JOIN repositories r ON r.id = run.repository_id AND r.owner_user_id = run.user_id
       AND r.delete_requested_at IS NULL
     LEFT JOIN ai_status s ON true
     CROSS JOIN LATERAL (
       SELECT run.engine_version = $3
              AND COALESCE(run.summary -> 'flows' ->> 'state' IN ${WITH_TEXTS}, false)
              AND NOT EXISTS (
                SELECT 1 FROM analysis_runs newer
                WHERE newer.repository_id = run.repository_id AND newer.user_id = run.user_id
                  AND newer.status = 'COMPLETED' AND newer.superseded_at IS NULL
                  AND newer.commit_sha <> run.commit_sha
                  AND newer.completed_at > run.completed_at) AS "canCome"
     ) wish
     LEFT JOIN LATERAL (
       SELECT * FROM explanations e
       WHERE e.repository_id = run.repository_id AND e.user_id = run.user_id
         AND e.commit_sha = run.commit_sha AND e.engine_version = run.engine_version
       ORDER BY ${SHOWN_FIRST} LIMIT 1
     ) e ON true
     WHERE run.id = $2 AND run.user_id = $1 AND run.status = 'COMPLETED'
       AND run.superseded_at IS NULL`,
    [userId, analysisId, engineVersion],
  );
  const row = found.rows[0];

  if (!row) {
    return undefined;
  }

  if (row.isOpened) {
    await pool.query(
      `UPDATE repositories r SET texts_wanted_at = now()
       FROM analysis_runs run
       WHERE run.id = $2 AND run.user_id = $1
         AND r.id = run.repository_id AND r.owner_user_id = run.user_id
         AND r.delete_requested_at IS NULL`,
      [userId, analysisId],
    );
  }

  const state = stateOf(row);
  const head = {
    analysisId: row.analysisId,
    commitSha: row.commitSha,
    state,
    sentence: sentenceOf(state, row),
    continuesAt: state === "waiting_until_tomorrow" ? (row.tomorrow?.toISOString() ?? null) : null,
    progress:
      row.groups === null || state === "off" ? null : { done: row.saved, total: row.groups },
    about: row.about === null ? null : { text: row.about, writtenBy: "ai" as const },
  };
  // Saved texts never change, so their number says which ones there are.
  const version = createHash("sha256")
    .update(JSON.stringify([head, row.id, row.saved, row.reported]))
    .digest("base64url")
    .slice(0, 22);

  if (knows?.(version)) {
    return { version };
  }

  const texts: ExplanationTexts = { purposes: [], pages: [], routes: [], actions: [], steps: [] };

  if (row.saved > 0) {
    const groups = await pool.query<{ texts: ExplanationTexts }>(
      // Not more than were counted: a group that came in between belongs to the next version.
      `SELECT g.texts FROM explanation_groups g
       JOIN explanations e ON e.id = g.explanation_id AND e.user_id = $2
       WHERE g.explanation_id = $1 AND g.position < $3 ORDER BY g.position`,
      [row.id, userId, row.saved],
    );

    for (const group of groups.rows) {
      texts.purposes.push(...group.texts.purposes);
      texts.pages.push(...group.texts.pages);
      texts.routes.push(...group.texts.routes);
      texts.actions.push(...group.texts.actions);
      texts.steps.push(...group.texts.steps);
    }
  }

  const saved =
    row.reported === null
      ? []
      : (
          await pool.query<TextReport>(
            `SELECT t.id, t.texts, t.note FROM text_reports t
             JOIN analysis_runs run ON run.repository_id = t.repository_id
               AND run.user_id = t.user_id
             WHERE t.user_id = $1 AND run.id = $2
             ORDER BY t.created_at, t.id`,
            [userId, analysisId],
          )
        ).rows;
  const reports = reportsAbout(saved, writtenTexts(texts, row.about));
  return { version, answer: { ...head, ...texts, reports } };
}

/**
 * The user does not want the rest of the texts. The worker stops within seconds;
 * what is saved stays.
 */
export async function cancelExplanations(
  pool: Pool,
  userId: string,
  analysisId: string,
): Promise<boolean> {
  const cancelled = await pool.query(
    `UPDATE explanations AS e
     SET cancel_requested_at = COALESCE(e.cancel_requested_at, now())
     FROM analysis_runs AS run
     JOIN repositories AS r ON r.id = run.repository_id AND r.owner_user_id = run.user_id
       AND r.delete_requested_at IS NULL
     WHERE run.id = $2 AND run.user_id = $1 AND run.status = 'COMPLETED'
       AND e.repository_id = run.repository_id AND e.user_id = run.user_id
       AND e.commit_sha = run.commit_sha AND e.engine_version = run.engine_version
       AND e.status IN ('WAITING', 'RUNNING')`,
    [userId, analysisId],
  );
  return (cancelled.rowCount ?? 0) > 0;
}

/** For the routes: the API's whole side of the explanations. */
export const createExplanationService = (pool: Pool) => ({
  read: (userId: string, analysisId: string, knows?: (version: string) => boolean) =>
    readExplanations(pool, userId, analysisId, knows),
  cancel: (userId: string, analysisId: string) => cancelExplanations(pool, userId, analysisId),
  reports: createReportStore(pool),
});

export type ExplanationService = ReturnType<typeof createExplanationService>;
