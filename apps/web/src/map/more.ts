import type {
  AnalysisGraphResponse,
  AnalysisNeighborsResponse,
  AnalysisRelationsResponse,
  AnalysisRun,
  AnalysisSymbolsResponse,
} from "@devmirror/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Inside } from "./GraphView";
import { type Loaded, type Loader, forget, quietly, useLoaded } from "./loader";
import type { Ticks } from "./marks";
import { graphUrl, onlyFolder } from "./model";
import { type Reach, countCode, reachOf } from "./reach";
import { isFunction } from "./ring-parts";
import { type Scene, insideUrls, isCode } from "./scene";

/**
 * What the map needs beyond the folder that is shown. None of it is asked for twice,
 * and nothing of it has to be there: without it, the map only shows less.
 */

/** The first folder, from the top, in which there is something to choose. */
export async function startFolder(loader: Loader, runId: string): Promise<Loaded<string>> {
  let within = "";

  for (;;) {
    const answer = await loader<AnalysisGraphResponse>(graphUrl(runId, within));

    if (answer.kind === "error") {
      return answer;
    }

    const next = onlyFolder(answer.value);

    if (next === undefined) {
      return { kind: "ok", value: within };
    }

    within = next;
  }
}

const EMPTY: readonly never[] = [];
/** A map that waits longer than this is drawn without its insides first. */
const PATIENCE_MS = 1_500;

interface Insides {
  /** What is in the folders of a map; undefined while it is on its way. */
  insides: readonly AnalysisGraphResponse[] | undefined;
  /** How many answers could not be loaded. */
  failed: number;
  retry: () => void;
}

/** What is in the folders of a map: once all answers have come, or those that came in time. */
export function useInsides(
  loader: Loader,
  run: AnalysisRun,
  graph: AnalysisGraphResponse | undefined,
): Insides {
  // The same addresses are the same answers, also after a look at the list.
  const key = useMemo(() => (graph ? insideUrls(run, graph) : []).join("\n"), [run, graph]);
  const urls = useMemo(() => (key === "" ? [] : key.split("\n")), [key]);
  const [state, setState] = useState<{
    key: string;
    answers: readonly AnalysisGraphResponse[];
    failed: readonly string[];
  }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (urls.length === 0) return;
    let current = true;
    const found = new Map<string, AnalysisGraphResponse>();
    const show = (isDone: boolean) => {
      if (!current) return;
      setState({
        key,
        answers: urls.flatMap((url) => found.get(url) ?? []),
        failed: isDone ? urls.filter((url) => !found.has(url)) : [],
      });
    };
    const timer = setTimeout(() => show(false), PATIENCE_MS);

    void Promise.all(
      urls.map((url) =>
        quietly<AnalysisGraphResponse>(loader, url).then((answer) => {
          if (answer !== undefined) found.set(url, answer);
        }),
      ),
    ).then(() => {
      clearTimeout(timer);
      show(true);
    });

    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [loader, key, urls, attempt]);

  const retry = useCallback(() => {
    for (const url of urls) forget(loader, url);
    setAttempt((value) => value + 1);
  }, [loader, urls]);
  const own = state?.key === key ? state : undefined;
  return {
    insides: urls.length === 0 ? EMPTY : own?.answers,
    failed: own?.failed.length ?? 0,
    retry,
  };
}

/** Every file with all of its relationships, if the repository is small enough for that. */
export const wholeOf = (insides: readonly AnalysisGraphResponse[] | undefined) =>
  insides?.find(({ level, within, truncated }) => level === "file" && within === "" && !truncated);

/** Whether the server said that there is more in the repository than it can give at once. */
export const isTooMuch = (insides: readonly AnalysisGraphResponse[] | undefined) =>
  insides?.some(
    ({ level, within, truncated }) => level === "file" && within === "" && truncated,
  ) === true;

/**
 * The folder with the first choice, and what is in it: its folders get the colors.
 * Null: it could not be loaded.
 */
export function useTop(
  loader: Loader,
  runId: string,
  isNeeded: boolean,
): AnalysisGraphResponse | null | undefined {
  const [top, setTop] = useState<AnalysisGraphResponse | null>();

  useEffect(() => {
    if (!isNeeded) return;
    let current = true;
    void startFolder(loader, runId)
      .then((start) =>
        start.kind === "ok"
          ? loader<AnalysisGraphResponse>(graphUrl(runId, start.value))
          : undefined,
      )
      .then((answer) => {
        if (current) setTop(answer?.kind === "ok" ? answer.value : null);
      });
    return () => {
      current = false;
    };
  }, [loader, runId, isNeeded]);

  return top;
}

const symbolsUrl = (runId: string, file: string) =>
  `/api/v1/analysis/${runId}/symbols?file=${file}&page=1`;

/** What the selected file defines, from the same answers as its details. */
export function useInside(
  loader: Loader,
  runId: string,
  file: string | undefined,
): Inside | undefined {
  const [symbols] = useLoaded<AnalysisSymbolsResponse>(
    loader,
    file === undefined ? undefined : symbolsUrl(runId, file),
  );
  const [relations] = useLoaded<AnalysisRelationsResponse>(
    loader,
    file === undefined
      ? undefined
      : `/api/v1/analysis/${runId}/relations?file=${file}&direction=out&type=CALLS,EXTENDS,IMPLEMENTS&page=1`,
  );

  return useMemo(
    () =>
      file !== undefined && symbols?.kind === "ok" && relations !== undefined
        ? {
            fileId: file,
            symbols: symbols.value.symbols,
            total: symbols.value.total,
            relations: relations.kind === "ok" ? relations.value.relations : [],
            hasAllRelations:
              relations.kind === "ok" && relations.value.relations.length >= relations.value.total,
          }
        : undefined,
    [file, symbols, relations],
  );
}

const MAX_TICKED = 10;
const NO_TICKS: ReadonlyMap<string, Ticks> = new Map();

/** How many functions are in the most connected files. */
export function useTicks(
  loader: Loader,
  runId: string,
  scene: Scene | undefined,
): ReadonlyMap<string, Ticks> {
  const files = useMemo(() => {
    if (!scene || scene.links.length === 0) return [];
    const sizes = new Map<string | undefined, number>();
    for (const { home } of scene.boxes.values()) sizes.set(home, (sizes.get(home) ?? 0) + 1);
    return [...scene.boxes.values()]
      .filter(
        ({ shape, node, home, weight }) =>
          shape === "disc" &&
          node.id !== undefined &&
          weight > 0 &&
          isCode(node.path) &&
          (sizes.get(home) ?? 0) <= 28,
      )
      .sort((a, b) => b.weight - a.weight)
      .slice(0, MAX_TICKED)
      .map(({ key, node }) => ({ key, url: symbolsUrl(runId, node.id ?? "") }));
  }, [scene, runId]);
  const urls = useMemo(() => files.map(({ url }) => url), [files]);
  const [known, setKnown] = useState<{ of: typeof files; ticks: ReadonlyMap<string, Ticks> }>();

  useEffect(() => {
    if (urls.length === 0) return;
    let current = true;
    void Promise.all(urls.map((url) => quietly<AnalysisSymbolsResponse>(loader, url))).then(
      (answers) => {
        if (!current) return;
        const ticks = new Map<string, Ticks>();
        answers.forEach((answer, index) => {
          const key = files[index]?.key;
          if (!answer || key === undefined || answer.symbols.length === 0) return;
          const functions = answer.symbols.filter(isFunction).length;
          ticks.set(key, { functions, others: answer.symbols.length - functions });
        });
        setKnown({ of: files, ticks });
      },
    );
    return () => {
      current = false;
    };
  }, [loader, urls, files]);

  return known?.of === files ? known.ticks : NO_TICKS;
}

/** What a change to a file can reach, from all files or from those around it. */
export function useReach(
  loader: Loader,
  runId: string,
  whole: AnalysisGraphResponse | undefined,
  file: string | undefined,
  isWaiting: boolean,
): { reach: Reach | undefined; failed: Loaded<unknown> | undefined; retry: () => void } {
  const MAX = 5;
  const [near, retry] = useLoaded<AnalysisNeighborsResponse>(
    loader,
    file === undefined || whole || isWaiting
      ? undefined
      : `/api/v1/analysis/${runId}/neighbors?file=${file}&depth=${MAX}`,
  );
  const reach = useMemo((): Reach | undefined => {
    if (file === undefined) return undefined;

    if (whole) {
      const paths = whole.nodes.map(({ path }) => path);
      const start = whole.nodes.find((node) => node.kind === "file" && node.id === file)?.path;
      if (start === undefined) return undefined;
      const steps = reachOf(paths, whole.edges, start);
      return { steps, isAtLeast: false, codeFiles: countCode(paths) };
    }

    if (near?.kind !== "ok") return undefined;
    const { nodes, edges, truncated } = near.value;
    const start = nodes.find(({ depth }) => depth === 0)?.path;
    if (start === undefined) return undefined;
    const steps = reachOf(
      nodes.map(({ path }) => path),
      edges,
      start,
    );
    return {
      steps,
      isAtLeast: truncated || [...steps.values()].some((step) => step >= MAX),
      codeFiles: undefined,
    };
  }, [whole, near, file]);

  return { reach, failed: near?.kind === "error" ? near : undefined, retry };
}
