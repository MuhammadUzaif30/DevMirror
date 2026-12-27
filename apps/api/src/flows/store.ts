import type { AnalysisFlowSummary } from "@devmirror/shared";
import type { PoolClient } from "pg";
import type { FlowFact, FlowFacts, RouteFact } from "../scanner/facts.js";
import { codeOfFlow, withinBytes } from "./change.js";
import type { FlowOutline, RouteOutline } from "./present.js";

/** The worker's side of insights, insight_items and symbol_uses. */

const ITEMS_PER_INSERT = 500;
const USES_PER_INSERT = 5_000;
/**
 * jsonb is written with blanks, which makes a text longer by half at most: with
 * the largest flow (MAX_FACT_BYTES) still inside the 400,000 bytes of the column.
 */
const MAX_CODE_BYTES = 60_000;

export const ITEM_KINDS = ["page", "shared", "route", "model", "flow", "form", "role"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** What only the page of one flow needs of a route and of a flow. */
export type RouteDetail = Pick<RouteFact, "endings">;
export type FlowDetailFact = Pick<FlowFact, "starts" | "targets"> & {
  /** The functions it runs through, for the change check. */
  code: ReturnType<typeof codeOfFlow>["code"];
};

interface Item {
  kind: ItemKind;
  position: number;
  key: string | null;
  /** The file it is written in. */
  path: string | null;
  outline: object;
  detail: object | null;
}

export function outlineOfFlow({ starts, targets, ...flow }: FlowFact): FlowOutline {
  return {
    ...flow,
    starts: starts.map(({ page, shared }) => ({ page, shared })),
    targets: targets.map(({ route, path, gap, certain }) => ({ route, path, gap, certain })),
  };
}

export function outlineOfRoute(route: RouteFact): RouteOutline {
  const outline: RouteOutline & Partial<RouteDetail> = { ...route };
  delete outline.endings;
  return outline;
}

function* itemsOf(facts: FlowFacts): Generator<Item> {
  const plain = (
    kind: ItemKind,
    list: readonly { key: string; place: readonly [string, number, number] | null }[],
  ) =>
    list.map((fact, position): Item => ({
      kind,
      position,
      key: fact.key,
      path: fact.place?.[0] ?? null,
      outline: fact,
      detail: null,
    }));
  yield* plain("page", facts.pages);
  yield* plain("shared", facts.shared);
  yield* plain("model", facts.models);

  for (const [position, route] of facts.routes.entries()) {
    const detail: RouteDetail = { endings: route.endings };
    const outline = outlineOfRoute(route);
    yield { kind: "route", position, key: route.key, path: route.place[0], outline, detail };
  }

  const routes = new Map(facts.routes.map((route) => [route.key, route]));
  const models = new Map(facts.models.map(({ name, place }) => [name, place]));

  for (const [position, flow] of facts.flows.entries()) {
    const code = withinBytes(codeOfFlow(flow, routes, models).code, MAX_CODE_BYTES);
    const detail: FlowDetailFact = { starts: flow.starts, targets: flow.targets, code };
    const outline = outlineOfFlow(flow);
    yield { kind: "flow", position, key: flow.key, path: flow.place[0], outline, detail };
  }

  for (const [position, form] of facts.forms.entries()) {
    yield { kind: "form", position, key: null, path: form.place[0], outline: form, detail: null };
  }

  for (const [position, role] of facts.roles.entries()) {
    yield { kind: "role", position, key: role.path, path: role.path, outline: role, detail: null };
  }
}

/** What the summary of a run says about its flows. */
export const summarizeFlows = ({ project, totals }: FlowFacts): AnalysisFlowSummary => ({
  state: project.state,
  pages: totals.pages,
  routes: totals.routes,
  flows: totals.flows,
  limited: project.reasons.some(({ code }) => code === "limit_reached"),
});

/**
 * Stores checked facts (factcheck.ts) in the transaction that publishes the run.
 * They name files by path: every one of them is a file of this run, which the
 * foreign keys check once more.
 */
export async function insertInsights(
  client: Pick<PoolClient, "query">,
  runId: string,
  facts: FlowFacts,
  fileIds: ReadonlyMap<string, string>,
  checkpoint: () => void,
): Promise<void> {
  const idOf = (path: string | null) => (path === null ? null : (fileIds.get(path) ?? null));
  await client.query(
    "INSERT INTO insights (analysis_id, project, totals, untraced) VALUES ($1, $2, $3, $4)",
    [runId, JSON.stringify(facts.project), JSON.stringify(facts.totals), facts.untraced],
  );
  const items = [...itemsOf(facts)];

  for (let at = 0; at < items.length; at += ITEMS_PER_INSERT) {
    checkpoint();
    const batch = items.slice(at, at + ITEMS_PER_INSERT);
    await client.query(
      `INSERT INTO insight_items (analysis_id, kind, position, key, file_id, outline, detail)
       SELECT $1, * FROM unnest($2::text[], $3::int[], $4::text[], $5::uuid[], $6::jsonb[],
                                $7::jsonb[])`,
      [
        runId,
        batch.map(({ kind }) => kind),
        batch.map(({ position }) => position),
        batch.map(({ key }) => key),
        batch.map(({ path }) => idOf(path)),
        batch.map(({ outline }) => JSON.stringify(outline)),
        batch.map(({ detail }) => (detail === null ? null : JSON.stringify(detail))),
      ],
    );
  }

  for (let at = 0; at < facts.uses.length; at += USES_PER_INSERT) {
    checkpoint();
    const batch = facts.uses.slice(at, at + USES_PER_INSERT);
    await client.query(
      `INSERT INTO symbol_uses
         (analysis_id, position, from_file_id, from_symbol, to_file_id, to_symbol)
       SELECT $1, * FROM unnest($2::int[], $3::uuid[], $4::text[], $5::uuid[], $6::text[])`,
      [
        runId,
        batch.map((_use, index) => at + index),
        batch.map(({ from }) => idOf(from[0])),
        batch.map(({ from }) => from[1]),
        batch.map(({ to }) => idOf(to[0])),
        batch.map(({ to }) => to[1]),
      ],
    );
  }
}
