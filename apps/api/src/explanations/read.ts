import type { ExplanationState, ExplanationsResponse, ExplanationTexts } from "@devmirror/shared";
import type { Pool } from "pg";

const SENTENCES: Record<ExplanationState, string> = {
  off: "Texts by AI are turned off. Everything here was traced from the code.",
  none: "There are no texts by AI for this project. Everything here was traced from the code.",
  waiting: "The texts for this project are written soon.",
  waiting_until_tomorrow:
    "The AI has done its work for today. The texts for this project follow tomorrow.",
  running: "The texts for this project are being written.",
  ready: "An AI wrote these texts. Everything else was traced from the code.",
  partial: "Some texts could not be written. There you see only what the program traced.",
  failed: "The texts could not be written. Everything here was traced from the code.",
};

interface Row {
  id: string;
  commitSha: string;
  status: "WAITING" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED" | null;
  /** When it can go on tomorrow, if a limit of the day holds it back. */
  tomorrow: Date | null;
}

function stateOf({ status, tomorrow }: Row): ExplanationState {
  switch (status) {
    case null:
      return "none";
    case "WAITING":
      return tomorrow === null ? "waiting" : "waiting_until_tomorrow";
    case "RUNNING":
      return "running";
    case "COMPLETED":
      return "ready";
    case "PARTIAL":
      return "partial";
    case "FAILED":
      return "failed";
  }
}

/**
 * The API's side: the texts of one analysis of this user, or undefined if the
 * user has no such result. Any newer analysis of the same commit gets them, too.
 *
 * A finished one is shown until a newer one, with other instructions or another
 * model, is finished as well.
 *
 * Nobody can go on while the limit of the whole app is used up. The worker
 * notes it on the one it was working on, so everybody in the line waits for it.
 */
export async function readExplanations(
  pool: Pool,
  userId: string,
  analysisId: string,
): Promise<ExplanationsResponse | undefined> {
  const found = await pool.query<Row & { analysisId: string }>(
    `SELECT run.id AS "analysisId", run.commit_sha AS "commitSha", e.id, e.status,
            CASE WHEN e.waits_for = 'user_limit' AND e.continues_at > now() THEN e.continues_at
                 WHEN e.status = 'WAITING' THEN
                   (SELECT max(other.continues_at) FROM explanations other
                    WHERE other.status = 'WAITING' AND other.waits_for = 'day_limit'
                      AND other.continues_at > now()) END AS tomorrow
     FROM analysis_runs run
     JOIN repositories r ON r.id = run.repository_id AND r.owner_user_id = run.user_id
       AND r.delete_requested_at IS NULL
     LEFT JOIN LATERAL (
       SELECT * FROM explanations e
       WHERE e.repository_id = run.repository_id AND e.user_id = run.user_id
         AND e.commit_sha = run.commit_sha AND e.engine_version = run.engine_version
       ORDER BY e.status = 'COMPLETED' DESC,
                EXISTS (SELECT 1 FROM explanation_groups g WHERE g.explanation_id = e.id) DESC,
                e.created_at DESC, e.id LIMIT 1
     ) e ON true
     WHERE run.id = $2 AND run.user_id = $1 AND run.status = 'COMPLETED'`,
    [userId, analysisId],
  );
  const row = found.rows[0];

  if (!row) {
    return undefined;
  }

  const state = stateOf(row);
  const texts: ExplanationTexts = { purposes: [], pages: [], routes: [], actions: [], steps: [] };

  if (row.id !== null) {
    const groups = await pool.query<{ texts: ExplanationTexts }>(
      `SELECT g.texts FROM explanation_groups g
       JOIN explanations e ON e.id = g.explanation_id AND e.user_id = $2
       WHERE g.explanation_id = $1 ORDER BY g.position`,
      [row.id, userId],
    );

    for (const group of groups.rows) {
      texts.purposes.push(...group.texts.purposes);
      texts.pages.push(...group.texts.pages);
      texts.routes.push(...group.texts.routes);
      texts.actions.push(...group.texts.actions);
      texts.steps.push(...group.texts.steps);
    }
  }

  return {
    analysisId: row.analysisId,
    commitSha: row.commitSha,
    state,
    sentence: SENTENCES[state],
    continuesAt: state === "waiting_until_tomorrow" ? (row.tomorrow?.toISOString() ?? null) : null,
    ...texts,
  };
}
