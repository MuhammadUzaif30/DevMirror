import type {
  AnalysisGraphResponse,
  AnalysisNeighborsResponse,
  AnalysisRelation,
  AnalysisRoute,
  RelationType,
} from "@devmirror/shared";
import type { Pool, QueryResultRow } from "pg";
import { RESULT } from "./service.js";

export const RELATIONS_PER_PAGE = 100;
export const ROUTES_PER_PAGE = 100;
/** More would neither be drawn nor read. */
export const MAX_NODES = 500;
export const MAX_EDGES = 2_000;
export const MAX_DEPTH = 5;
export const MAX_OUTSIDE_LINKS = 100;

type Graph = Pick<AnalysisGraphResponse, "commitSha" | "nodes" | "edges" | "outside" | "truncated">;
type Neighbors = Pick<AnalysisNeighborsResponse, "commitSha" | "nodes" | "edges" | "truncated">;

/** Where to look for relations: all of one file, or those of one symbol itself. */
export interface RelationsQuery {
  of: "file" | "symbol";
  id: string;
  direction: "in" | "out";
  /** Empty: all types. */
  types: readonly RelationType[];
  page: number;
}

/** The run that a query is about; no rows at all if the user has no such result. */
const RUN = "(SELECT id FROM source)";

/**
 * The relations of the run between two files, or only those that start in one of
 * `from`. A handler leads to the file in which its route is registered; packages
 * are no files.
 */
const fileRelations = (from?: string) => `
  file_relations AS (
    SELECT relation.type, relation.confidence, relation.source_file_id AS from_id,
           COALESCE(relation.target_file_id, route.file_id) AS to_id
    FROM relations AS relation
    LEFT JOIN routes AS route
      ON route.analysis_id = ${RUN} AND route.id = relation.target_route_id
    WHERE relation.analysis_id = ${RUN} AND relation.target_package_id IS NULL
      ${from === undefined ? "" : `AND relation.source_file_id = ANY (${from})`}
  )`;

const RANK = `CASE relation.confidence WHEN 'uncertain' THEN 3 WHEN 'inferred' THEN 2 ELSE 1 END`;
const lowest = (rank: string) =>
  `CASE max(${rank}) WHEN 3 THEN 'uncertain' WHEN 2 THEN 'inferred' ELSE 'detected' END`;

/** What leads to no relation in a file. Functions of the platform are known, not missing. */
const UNRESOLVED = `
  COALESCE((SELECT sum(value::int)::int FROM jsonb_each_text(file.reference_counts)
            WHERE key NOT IN ('call_builtin', 'heritage_builtin')), 0)`;

/** How many of the combined relations have which confidence, for a filter that hides some. */
const COUNTS = `json_build_object('detected', count(*) FILTER (WHERE rank = 1),
  'inferred', count(*) FILTER (WHERE rank = 2), 'uncertain', count(*) FILTER (WHERE rank = 3))`;

/**
 * Edges between nodes, combined by direction and type, as `edges`: the most
 * frequent first, one more than may be shown. `members` has the position of each
 * file's node, or NULL if that node is not kept. `ends` keeps the relations with
 * one end elsewhere, which `edges` leaves out.
 */
const EDGES = `
  ends AS MATERIALIZED (
    SELECT a.position AS source, b.position AS target, relation.type, ${RANK} AS rank,
           a.id IS NULL AS from_outside, b.id IS NULL AS to_outside,
           relation.from_id, relation.to_id
    FROM file_relations AS relation
    LEFT JOIN members AS a ON a.id = relation.from_id
    LEFT JOIN members AS b ON b.id = relation.to_id
    WHERE a.position IS DISTINCT FROM b.position
  ),
  edges AS (
    SELECT source, target, type, count(*)::int AS count, ${lowest("rank")} AS confidence,
                  ${COUNTS} AS counts
    FROM ends WHERE source IS NOT NULL AND target IS NOT NULL
    GROUP BY source, target, type
    ORDER BY count DESC, source, target, type
    LIMIT ${MAX_EDGES + 1}
  )`;

const EDGE_LIST = `
  COALESCE((SELECT json_agg(json_build_object('source', source, 'target', target, 'type', type,
                                              'count', count, 'confidence', confidence,
                                              'counts', counts)
                            ORDER BY count DESC, source, target, type) FROM edges), '[]')`;

/**
 * `walk`: the files that $3 reaches in at most `depth` steps, along relations in
 * either direction. Each step starts from the files that the step before found
 * for the first time, so circles end and no relation is read twice. Nothing is
 * followed any more once there are more files than can be shown.
 */
function walk(depth: number): string {
  const steps = [
    `step0 AS MATERIALIZED (
       SELECT id, path, 0 AS depth FROM analysis_files WHERE analysis_id = ${RUN} AND id = $3
     )`,
  ];
  let found = "SELECT * FROM step0";

  for (let step = 1; step <= Math.min(depth, MAX_DEPTH); step += 1) {
    const last = `ARRAY(SELECT id FROM step${step - 1})`;
    steps.push(`step${step} AS MATERIALIZED (
       SELECT file.id, file.path, ${step} AS depth
       FROM (
         SELECT target_file_id AS id FROM relations
         WHERE analysis_id = ${RUN} AND source_file_id = ANY (${last})
         UNION
         SELECT source_file_id FROM relations
         WHERE analysis_id = ${RUN} AND target_file_id = ANY (${last})
         UNION
         SELECT file_id FROM routes
         WHERE analysis_id = ${RUN} AND id = ANY (ARRAY(
           SELECT target_route_id FROM relations
           WHERE analysis_id = ${RUN} AND source_file_id = ANY (${last}) AND type = 'HANDLES'))
         UNION
         SELECT source_file_id FROM relations
         WHERE analysis_id = ${RUN} AND target_route_id = ANY (ARRAY(
           SELECT id FROM routes WHERE analysis_id = ${RUN} AND file_id = ANY (${last})))
       ) AS next
       JOIN analysis_files AS file ON file.id = next.id
       WHERE file.analysis_id = ${RUN}
         AND (SELECT count(*) FROM (${found}) AS known) <= ${MAX_NODES}
         AND NOT EXISTS (SELECT 1 FROM (${found}) AS known WHERE known.id = file.id)
       ORDER BY file.path LIMIT ${MAX_NODES + 1}
     )`);
    found += ` UNION ALL SELECT * FROM step${step}`;
  }

  return `${steps.join(", ")}, walk AS (${found})`;
}

/** Cuts both lists to what may be shown, and says so. */
function limited<N>({
  commitSha,
  nodes,
  edges,
}: {
  commitSha: string;
  nodes: N[];
  edges: Graph["edges"];
}) {
  return {
    commitSha,
    nodes: nodes.slice(0, MAX_NODES),
    edges: edges
      .filter(({ source, target }) => source < MAX_NODES && target < MAX_NODES)
      .slice(0, MAX_EDGES),
    truncated: nodes.length > MAX_NODES || edges.length > MAX_EDGES,
  };
}

const SYMBOL = (alias: string) => `
  CASE WHEN ${alias}.id IS NOT NULL THEN
    json_build_object('id', ${alias}.id, 'kind', ${alias}.kind, 'qualifiedName', ${alias}.qualified_name)
  END`;

/**
 * Reads the stored graph for the API. Every query starts from the visible,
 * finished run of the user (RESULT), and every table is joined by that run.
 * Undefined: there is no such result, folder, file or symbol for this user.
 */
export function createGraphService(pool: Pool) {
  /**
   * For the queries that go over the relations of a whole run. PostgreSQL has no
   * statistics on a new database, or old ones after a large delete. It then takes
   * the run for a few rows and joins it in nested loops, which can take 100 times
   * as long. These queries read each table once, by an index, and join by hashing.
   */
  async function overTheRun<Row extends QueryResultRow>(
    sql: string,
    values: unknown[],
  ): Promise<Row | undefined> {
    const client = await pool.connect();
    let broken: Error | undefined;

    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL enable_nestloop = off");
      await client.query("SET LOCAL enable_seqscan = off");
      const result = await client.query<Row>(sql, values);
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      await client.query("ROLLBACK").catch((rollbackError: Error) => (broken = rollbackError));
      throw error;
    } finally {
      client.release(broken);
    }
  }

  return {
    /**
     * The files below a folder, or the folder's direct children with everything
     * in them, and what connects them. Relations to files outside are left out.
     */
    async graph(
      userId: string,
      runId: string,
      level: "folder" | "file",
      within: string,
    ): Promise<Graph | undefined> {
      const row = await overTheRun<Omit<Graph, "truncated">>(
        `WITH ${RESULT},
         inside AS (
           SELECT file.id, file.path, ${UNRESOLVED} AS unresolved,
                  strpos(substr(file.path, length($3::text) + 1), '/') AS slash
           FROM analysis_files AS file
           WHERE file.analysis_id = ${RUN} AND starts_with(file.path, $3::text)
         ),
         placed AS MATERIALIZED (
           SELECT id, unresolved, $4::text = 'folder' AND slash > 0 AS is_folder,
                  CASE WHEN $4::text = 'folder' AND slash > 0
                       THEN left(path, length($3::text) + slash - 1) ELSE path END AS node
           FROM inside
         ),
         kept AS MATERIALIZED (
           SELECT node, is_folder, count(*)::int AS files, min(id::text) AS id,
                  sum(unresolved)::int AS unresolved,
                  (row_number() OVER (ORDER BY node))::int - 1 AS position
           FROM placed GROUP BY node, is_folder ORDER BY node LIMIT ${MAX_NODES + 1}
         ),
         members AS MATERIALIZED (
           SELECT placed.id, kept.position FROM placed LEFT JOIN kept ON kept.node = placed.node
         ),
         ${fileRelations()}, ${EDGES},
         outside AS (
           SELECT COALESCE(source, target) AS node, CASE WHEN to_outside THEN to_id ELSE from_id END AS id,
                  CASE WHEN to_outside THEN 'out' ELSE 'in' END AS direction, type,
                  count(*)::int AS count, ${lowest("rank")} AS confidence,
                  ${COUNTS} AS counts
           FROM ends
           WHERE from_outside <> to_outside AND COALESCE(source, target) < ${MAX_NODES}
           GROUP BY 1, 2, 3, 4
         ),
         links AS (
           SELECT outside.*, file.path
           FROM outside JOIN analysis_files AS file ON file.id = outside.id
           WHERE file.analysis_id = ${RUN}
           ORDER BY count DESC, path, direction, type, node LIMIT ${MAX_OUTSIDE_LINKS}
         )
         SELECT source.commit_sha AS "commitSha",
                COALESCE((SELECT json_agg(
                            CASE WHEN is_folder
                              THEN json_build_object('kind', 'folder', 'path', node, 'files', files,
                                                     'unresolved', unresolved)
                              ELSE json_build_object('kind', 'file', 'path', node, 'id', id,
                                                     'unresolved', unresolved) END
                            ORDER BY position) FROM kept), '[]') AS nodes,
                ${EDGE_LIST} AS edges,
                json_build_object(
                  'total', (SELECT COALESCE(sum(count), 0)::int FROM outside),
                  'links', COALESCE((SELECT json_agg(json_build_object(
                      'node', node, 'fileId', id, 'path', path, 'direction', direction,
                      'type', type, 'count', count, 'confidence', confidence,
                      'counts', counts)
                    ORDER BY count DESC, path, direction, type, node) FROM links), '[]')) AS outside
         FROM source`,
        [userId, runId, within === "" ? "" : `${within}/`, level],
      );
      return row && (row.nodes.length > 0 || within === "")
        ? { ...limited(row), outside: row.outside }
        : undefined;
    },

    /** One page of the relations of a file or symbol, in the order of the analysis. */
    async relations(
      userId: string,
      runId: string,
      { of, id, direction, types, page }: RelationsQuery,
    ): Promise<{ commitSha: string; total: number; relations: AnalysisRelation[] } | undefined> {
      const end = direction === "out" ? "source" : "target";
      const anchor =
        of === "file"
          ? "SELECT file.id AS file_id, NULL::int AS position FROM files AS file WHERE file.id = $3"
          : `SELECT symbol.file_id, symbol.position FROM files AS file
             JOIN symbols AS symbol ON symbol.file_id = file.id WHERE symbol.id = $3`;
      const matches = `
        FROM anchor, source
        JOIN relations AS relation ON relation.analysis_id = source.id
        WHERE relation.${end}_file_id = anchor.file_id
          ${of === "symbol" ? `AND relation.${end}_position = anchor.position` : ""}
          AND (cardinality($4::text[]) = 0 OR relation.type = ANY ($4::text[]))`;
      const result = await pool.query<{
        commitSha: string;
        total: number;
        relations: AnalysisRelation[];
      }>(
        `WITH ${RESULT},
         files AS (SELECT file.* FROM source JOIN analysis_files AS file ON file.analysis_id = source.id),
         anchor AS (${anchor}),
         found AS (SELECT relation.* ${matches}
                   ORDER BY relation.position LIMIT ${RELATIONS_PER_PAGE} OFFSET $5::int)
         SELECT source.commit_sha AS "commitSha", (SELECT count(*)::int ${matches}) AS total,
                COALESCE((
           SELECT json_agg(json_build_object(
             'type', found.type, 'method', found.method, 'confidence', found.confidence,
             'group', found.candidate_group, 'typeOnly', found.is_type_only,
             'count', found.occurrences,
             'source', json_build_object('fileId', from_file.id, 'path', from_file.path,
                                         'symbol', ${SYMBOL("from_symbol")}),
             'target', CASE
               WHEN found.target_package_id IS NOT NULL
                 THEN json_build_object('kind', 'package', 'name', package.name)
               WHEN found.target_route_id IS NOT NULL
                 THEN json_build_object('kind', 'route', 'id', route.id, 'method', route.method,
                                        'path', route.path, 'complete', route.is_complete)
               ELSE json_build_object('kind', 'file', 'fileId', to_file.id, 'path', to_file.path,
                                      'symbol', ${SYMBOL("to_symbol")}) END,
             'evidence', json_build_object('fileId', COALESCE(route_file.id, from_file.id),
                                           'path', COALESCE(route_file.path, from_file.path),
                                           'startLine', found.start_line, 'endLine', found.end_line)
           ) ORDER BY found.position)
           FROM found
           JOIN files AS from_file ON from_file.id = found.source_file_id
           LEFT JOIN symbols AS from_symbol
             ON from_symbol.file_id = found.source_file_id AND from_symbol.position = found.source_position
           LEFT JOIN files AS to_file ON to_file.id = found.target_file_id
           LEFT JOIN symbols AS to_symbol
             ON to_symbol.file_id = found.target_file_id AND to_symbol.position = found.target_position
           LEFT JOIN external_packages AS package
             ON package.analysis_id = found.analysis_id AND package.id = found.target_package_id
           LEFT JOIN routes AS route
             ON route.analysis_id = found.analysis_id AND route.id = found.target_route_id
           LEFT JOIN files AS route_file ON route_file.id = route.file_id
         ), '[]') AS relations
         FROM source JOIN anchor ON true`,
        [userId, runId, id, types, (page - 1) * RELATIONS_PER_PAGE],
      );
      return result.rows[0];
    },

    /**
     * The files that a file reaches in at most `depth` steps in either direction,
     * the nearest first, and what connects them.
     */
    async neighbors(
      userId: string,
      runId: string,
      fileId: string,
      depth: number,
    ): Promise<Neighbors | undefined> {
      const row = await overTheRun<Omit<Neighbors, "truncated">>(
        `WITH ${RESULT},
         ${walk(depth)},
         kept AS MATERIALIZED (
           SELECT walk.id AS node, walk.depth, walk.path, ${UNRESOLVED} AS unresolved,
                  (row_number() OVER (ORDER BY walk.depth, walk.path))::int - 1 AS position
           FROM walk
           JOIN analysis_files AS file ON file.id = walk.id
           WHERE file.analysis_id = ${RUN}
           ORDER BY walk.depth, walk.path LIMIT ${MAX_NODES + 1}
         ),
         members AS (SELECT node AS id, position FROM kept),
         ${fileRelations("ARRAY(SELECT node FROM kept)")},
         ${EDGES}
         SELECT source.commit_sha AS "commitSha",
                COALESCE((SELECT json_agg(json_build_object('id', node, 'path', path, 'depth', depth,
                                                            'unresolved', unresolved)
                                          ORDER BY position) FROM kept), '[]') AS nodes,
                ${EDGE_LIST} AS edges
         FROM source`,
        [userId, runId, fileId],
      );
      return row && row.nodes.length > 0 ? limited(row) : undefined;
    },

    /**
     * One page of the routes, by path, and who answers to each. In byte order: a
     * language's order takes seconds for many long paths that start the same.
     */
    async routes(
      userId: string,
      runId: string,
      page: number,
      /** Only the routes that this file registers. */
      fileId?: string,
    ): Promise<{ commitSha: string; total: number; routes: AnalysisRoute[] } | undefined> {
      const result = await pool.query<{
        commitSha: string;
        total: number;
        routes: AnalysisRoute[];
      }>(
        `WITH ${RESULT},
         found AS (
           SELECT route.*, file.path AS file_path
           FROM source
           JOIN routes AS route ON route.analysis_id = source.id
           JOIN analysis_files AS file ON file.analysis_id = source.id AND file.id = route.file_id
           WHERE $4::uuid IS NULL OR route.file_id = $4::uuid
           ORDER BY route.path COLLATE "C", route.method, file.path, route.start_line, route.id
           LIMIT ${ROUTES_PER_PAGE} OFFSET $3::int
         )
         SELECT source.commit_sha AS "commitSha",
                (SELECT count(*)::int FROM routes
                 WHERE routes.analysis_id = source.id
                   AND ($4::uuid IS NULL OR routes.file_id = $4::uuid)) AS total,
                COALESCE((
           SELECT json_agg(json_build_object(
             'id', found.id, 'framework', found.framework, 'method', found.method,
             'path', found.path, 'complete', found.is_complete, 'fileId', found.file_id,
             'evidence', json_build_object('path', found.file_path, 'startLine', found.start_line,
                                           'endLine', found.end_line),
             'handlers', COALESCE((
               SELECT json_agg(json_build_object(
                 'fileId', file.id, 'path', file.path, 'confidence', relation.confidence,
                 'symbol', ${SYMBOL("symbol")}) ORDER BY relation.position)
               FROM relations AS relation
               JOIN analysis_files AS file
                 ON file.analysis_id = relation.analysis_id AND file.id = relation.source_file_id
               LEFT JOIN symbols AS symbol
                 ON symbol.file_id = relation.source_file_id
                AND symbol.position = relation.source_position
               WHERE relation.analysis_id = found.analysis_id AND relation.target_route_id = found.id
             ), '[]')
           ) ORDER BY found.path COLLATE "C", found.method, found.file_path, found.start_line, found.id)
           FROM found
         ), '[]') AS routes
         FROM source`,
        [userId, runId, (page - 1) * ROUTES_PER_PAGE, fileId ?? null],
      );
      return result.rows[0];
    },
  };
}

export type GraphService = ReturnType<typeof createGraphService>;
