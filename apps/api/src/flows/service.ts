import { setImmediate } from "node:timers/promises";
import type {
  ChangeCheckResponse,
  FlowDetail,
  LooseEndsResponse,
  ProjectOverview,
  StartHereResponse,
} from "@devmirror/shared";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { RESULT } from "../analysis/service.js";
import type {
  FlowFacts,
  FormFact,
  ModelFact,
  PageFact,
  ProjectFact,
  RoleFact,
  SharedFact,
} from "../scanner/facts.js";
import { type FlowCode, presentChange } from "./change.js";
import {
  type FileIds,
  type FlowOutline,
  type Identity,
  type RouteOutline,
  START_RULE,
  flowTitle,
  presentFlow,
  presentLooseEnds,
  presentOverview,
  startHere,
} from "./present.js";
import type { FlowDetailFact, ItemKind, RouteDetail } from "./store.js";

const FLOWS_AT_ONCE = 50;

interface Outlines {
  page: PageFact;
  shared: SharedFact;
  route: RouteOutline;
  model: ModelFact;
  flow: FlowOutline;
  form: FormFact;
  role: RoleFact;
}

interface Head {
  identity: Identity;
  project: ProjectFact;
  totals: FlowFacts["totals"];
  untraced: number;
}

/** Every path in some facts: always the first part of a place, or of a use. */
function pathsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    const [path, start, end] = value as unknown[];

    if (
      value.length === 3 &&
      typeof path === "string" &&
      typeof start === "number" &&
      typeof end === "number"
    ) {
      found.add(path);
    } else {
      for (const item of value) pathsIn(item, found);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) pathsIn(item, found);
  }

  return found;
}

/**
 * The API's side of the flows. Every statement names the user and starts from the
 * run that this user may see (RESULT): the result of somebody else is exactly like
 * one that does not exist. The sentences are made here, from templates.
 */
export function createFlowService(pool: Pool) {
  /** All statements of one answer see the same moment: a result can be replaced at any time. */
  async function reading<T>(
    userId: string,
    runId: string,
    work: (reader: Reader, head: Head) => Promise<T>,
  ): Promise<T | undefined> {
    const client = await pool.connect();
    let broken: Error | undefined;

    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const reader = new Reader(client, userId, runId);
      const head = await reader.head();
      const result = head && (await work(reader, head));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch((rollbackError: Error) => (broken = rollbackError));
      throw error;
    } finally {
      client.release(broken);
    }
  }

  return {
    overview(userId: string, runId: string): Promise<ProjectOverview | undefined> {
      return reading(userId, runId, async (reader, { identity, project, totals }) => {
        const items = await reader.items(["page", "shared", "route", "model", "flow", "role"]);
        const facts = {
          project,
          totals,
          pages: items.page,
          shared: items.shared,
          routes: items.route,
          models: items.model,
          flows: items.flow,
          roles: items.role,
        };
        return presentOverview(identity, facts, await reader.fileIds(facts, items.role));
      });
    },

    /**
     * The overview and every flow, for the worker that explains them. Large projects take
     * seconds, so the sentences are made after the transaction, and between the flows the
     * worker can do something else.
     */
    async everything(
      userId: string,
      runId: string,
    ): Promise<{ overview: ProjectOverview; flows: FlowDetail[] } | undefined> {
      const found = await reading(userId, runId, async (reader, { identity, project, totals }) => {
        const items = await reader.items(["page", "shared", "route", "model", "flow", "role"]);
        const { page: pages, shared, route, model: models, flow, role: roles } = items;
        const facts = { project, totals, pages, shared, routes: route, models, flows: flow, roles };
        const wholeFlows = await reader.whole<FlowOutline, FlowDetailFact>(
          "flow",
          flow.map(({ key }) => key),
        );
        const routes = await reader.whole<RouteOutline, RouteDetail>(
          "route",
          route.map(({ key }) => key),
        );
        const fileIds = await reader.fileIds([facts, wholeFlows, routes], roles);
        return { identity, facts, wholeFlows, routes, fileIds };
      });

      if (!found) {
        return undefined;
      }

      const { identity, facts, wholeFlows, routes, fileIds } = found;
      const { project, pages, shared } = facts;
      const flows: FlowDetail[] = [];

      for (const [index, flow] of wholeFlows.entries()) {
        if (index % FLOWS_AT_ONCE === 0) {
          await setImmediate();
        }

        flows.push(presentFlow(identity, { project, flow, routes, pages, shared }, fileIds));
      }

      return { overview: presentOverview(identity, facts, fileIds), flows };
    },

    /** Undefined also if the result has no such flow. */
    flow(userId: string, runId: string, key: string): Promise<FlowDetail | undefined> {
      return reading(userId, runId, async (reader, { identity, project }) => {
        const [flow] = await reader.whole<FlowOutline, FlowDetailFact>("flow", [key]);

        if (!flow) {
          return undefined;
        }

        const named = (keys: (string | null)[]) => keys.filter((one) => one !== null);
        const routes = await reader.whole<RouteOutline, RouteDetail>(
          "route",
          named(flow.targets.map(({ route }) => route)),
        );
        const pages = await reader.named("page", named(flow.starts.map(({ page }) => page)));
        const shared = await reader.named("shared", named(flow.starts.map((one) => one.shared)));
        const parts = { project, flow, routes, pages, shared };
        return presentFlow(identity, parts, await reader.fileIds(parts));
      });
    },

    looseEnds(userId: string, runId: string): Promise<LooseEndsResponse | undefined> {
      return reading(userId, runId, async (reader, { identity, project }) => {
        const items = await reader.items(["route", "flow", "form"]);
        const facts = { project, routes: items.route, flows: items.flow, forms: items.form };
        return {
          ...identity,
          looseEnds: presentLooseEnds(facts, await reader.fileIds(facts)),
          note: project.reasons.some(({ code }) => code === "limit_reached")
            ? "Not everything in this project was read, so some of these may be explained by the rest."
            : null,
        };
      });
    },

    startHere(userId: string, runId: string): Promise<StartHereResponse | undefined> {
      return reading(userId, runId, async (reader, { identity, project }) => {
        const items = await reader.items(["page", "route", "model", "flow"]);
        const facts = {
          project,
          pages: items.page,
          routes: items.route,
          models: items.model,
          flows: items.flow,
        };
        return {
          ...identity,
          files: startHere(facts, await reader.fileIds(facts)),
          rule: START_RULE,
        };
      });
    },

    /**
     * What could be affected by changing the file, or the function in it. A method
     * is checked as its class, and the answer names the class. Null if the result
     * has the file, but nothing in it has that name.
     */
    change(
      userId: string,
      runId: string,
      fileId: string,
      symbol: string | null,
    ): Promise<ChangeCheckResponse | null | undefined> {
      return reading(userId, runId, async (reader, { identity, untraced }) => {
        const path = await reader.path(fileId);

        if (path === undefined) {
          return undefined;
        }

        if (symbol !== null && !(await reader.hasSymbol(fileId, symbol))) {
          return null;
        }

        const items = await reader.items(["route", "role", "flow"]);
        const code = await reader.flowCode();
        const routes = new Map(items.route.map((route) => [route.key, route]));
        const flows = items.flow.map((flow): FlowCode => ({
          key: flow.key,
          title: flowTitle(flow, routes),
          code: code.get(flow.key) ?? [],
        }));
        const uses = await reader.uses();
        const known = new Set(uses.flatMap(({ from, to }) => [from[0], to[0]]).concat(path));
        const isKnown = (name: string) =>
          uses.some(({ from, to }) =>
            [from, to].some(([file, used]) => file === path && used === name),
          ) || flows.some(({ code }) => code.some(([file, own]) => file === path && own === name));
        // Uses are known for whole classes and functions, not for their members.
        const name = symbol === null || isKnown(symbol) ? symbol : (symbol.split(".")[0] as string);
        return presentChange(
          identity,
          { path, symbol: name },
          { uses, roles: items.role, flows, untraced },
          await reader.idsOf([...known]),
        );
      });
    },

    /** The path and role of every file, to see which personal items still exist. */
    roles(userId: string, runId: string): Promise<Set<string> | undefined> {
      return reading(userId, runId, async (reader) => {
        const { role } = await reader.items(["role"]);
        return new Set(role.map((one) => `${one.role}\0${one.path}`));
      });
    },
  };
}

/** The statements about one result, in one transaction. $1 is the user, $2 the run. */
class Reader {
  constructor(
    readonly client: PoolClient,
    readonly userId: string,
    readonly runId: string,
  ) {}

  async #rows<Row extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<Row[]> {
    const result = await this.client.query<Row>(`WITH ${RESULT} ${sql}`, [
      this.userId,
      this.runId,
      ...values,
    ]);
    return result.rows;
  }

  async head(): Promise<Head | undefined> {
    const [row] = await this.#rows<{
      commit_sha: string;
      project: ProjectFact;
      totals: FlowFacts["totals"];
      untraced: number;
    }>(
      `SELECT source.commit_sha, insight.project, insight.totals, insight.untraced
       FROM source JOIN insights AS insight ON insight.analysis_id = source.id`,
    );
    return (
      row && {
        identity: { analysisId: this.runId, commitSha: row.commit_sha },
        project: row.project,
        totals: row.totals,
        untraced: row.untraced,
      }
    );
  }

  /** The outlines of all items of these kinds, in their order. */
  async items<K extends ItemKind>(kinds: readonly K[]): Promise<{ [Kind in K]: Outlines[Kind][] }> {
    const rows = await this.#rows<{ kind: K; outline: Outlines[K] }>(
      `SELECT item.kind, item.outline
       FROM source JOIN insight_items AS item ON item.analysis_id = source.id
       WHERE item.kind = ANY ($3::text[]) ORDER BY item.kind, item.position`,
      kinds,
    );
    const found = Object.fromEntries(kinds.map((kind) => [kind, [] as unknown[]]));
    for (const { kind, outline } of rows) found[kind]?.push(outline);
    return found as { [Kind in K]: Outlines[Kind][] };
  }

  async named<K extends ItemKind>(kind: K, keys: readonly string[]): Promise<Outlines[K][]> {
    if (keys.length === 0) return [];
    const rows = await this.#rows<{ outline: Outlines[K] }>(
      `SELECT item.outline FROM source JOIN insight_items AS item ON item.analysis_id = source.id
       WHERE item.kind = $3 AND item.key = ANY ($4::text[]) ORDER BY item.position`,
      kind,
      [...new Set(keys)],
    );
    return rows.map(({ outline }) => outline);
  }

  /** Outline and detail together. */
  async whole<Outline, Detail>(
    kind: "route" | "flow",
    keys: readonly string[],
  ): Promise<(Omit<Outline, keyof Detail> & Detail)[]> {
    if (keys.length === 0) return [];
    const rows = await this.#rows<{ fact: Omit<Outline, keyof Detail> & Detail }>(
      `SELECT item.outline || item.detail AS fact
       FROM source JOIN insight_items AS item ON item.analysis_id = source.id
       WHERE item.kind = $3 AND item.key = ANY ($4::text[]) ORDER BY item.position`,
      kind,
      [...new Set(keys)],
    );
    return rows.map(({ fact }) => fact);
  }

  async flowCode(): Promise<Map<string, FlowDetailFact["code"]>> {
    const rows = await this.#rows<{ key: string; code: FlowDetailFact["code"] }>(
      `SELECT item.key, item.detail -> 'code' AS code
       FROM source JOIN insight_items AS item ON item.analysis_id = source.id
       WHERE item.kind = 'flow'`,
    );
    return new Map(rows.map(({ key, code }) => [key, code]));
  }

  async uses(): Promise<{ from: [string, string]; to: [string, string] }[]> {
    const rows = await this.#rows<{ a: string; b: string; c: string; d: string }>(
      `SELECT used_by.path AS a, use.from_symbol AS b, used.path AS c, use.to_symbol AS d
       FROM source
       JOIN symbol_uses AS use ON use.analysis_id = source.id
       JOIN analysis_files AS used_by
         ON used_by.analysis_id = source.id AND used_by.id = use.from_file_id
       JOIN analysis_files AS used ON used.analysis_id = source.id AND used.id = use.to_file_id
       ORDER BY use.position`,
    );
    return rows.map(({ a, b, c, d }) => ({ from: [a, b], to: [c, d] }));
  }

  async idsOf(paths: readonly string[]): Promise<FileIds> {
    const rows = await this.#rows<{ id: string; path: string }>(
      `SELECT file.id, file.path FROM source
       JOIN analysis_files AS file ON file.analysis_id = source.id
       WHERE file.path = ANY ($3::text[])`,
      paths,
    );
    const ids = new Map(rows.map(({ id, path }) => [path, id]));
    return (path) => ids.get(path);
  }

  /** The files that the facts name; `roles` name one without a place. */
  fileIds(facts: unknown, roles: readonly RoleFact[] = []): Promise<FileIds> {
    const paths = pathsIn(facts);
    for (const { path } of roles) paths.add(path);
    return this.idsOf([...paths]);
  }

  async path(fileId: string): Promise<string | undefined> {
    const [row] = await this.#rows<{ path: string }>(
      `SELECT file.path FROM source JOIN analysis_files AS file ON file.analysis_id = source.id
       WHERE file.id = $3`,
      fileId,
    );
    return row?.path;
  }

  /** Something that is declared in the file, or that uses or is used by something. */
  async hasSymbol(fileId: string, name: string): Promise<boolean> {
    const rows = await this.#rows(
      `SELECT 1 FROM source WHERE EXISTS (
         SELECT 1 FROM symbols AS symbol JOIN analysis_files AS file ON file.id = symbol.file_id
         WHERE file.analysis_id = source.id AND file.id = $3 AND symbol.qualified_name = $4)
       OR EXISTS (SELECT 1 FROM symbol_uses AS use WHERE use.analysis_id = source.id
                  AND use.from_file_id = $3 AND use.from_symbol = $4)
       OR EXISTS (SELECT 1 FROM symbol_uses AS use WHERE use.analysis_id = source.id
                  AND use.to_file_id = $3 AND use.to_symbol = $4)`,
      fileId,
      name,
    );
    return rows.length > 0;
  }
}

export type FlowService = ReturnType<typeof createFlowService>;
