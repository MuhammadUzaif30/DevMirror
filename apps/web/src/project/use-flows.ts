import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FlowDetail } from "@devmirror/shared";
import type { ProjectData, ProjectSource } from "./source";

/** So many are asked for at a time. */
export const LANES = 6;

export interface Requests {
  isLoading: boolean;
  /** Requests of the overview without their details: on their way, or not loaded. */
  missing: ReadonlySet<string>;
  retry: () => void;
}

/**
 * The requests in detail, after the overview. They come all at once, so that the map changes one
 * time only. The one in the address comes first, and is shown as soon as it is there.
 */
export function useFlows(
  source: ProjectSource,
  base: ProjectData,
  wanted: string | undefined,
): { data: ProjectData; requests: Requests } {
  const [found, setFound] = useState<ReadonlyMap<string, FlowDetail>>(new Map());
  const [isLoading, setIsLoading] = useState(source.flow !== undefined);
  const [attempt, setAttempt] = useState(0);
  const first = useRef(wanted);
  useEffect(() => {
    first.current = wanted;
  }, [wanted]);
  const known = useRef(new Map<string, FlowDetail>());

  useEffect(() => {
    if (!source.flow) return;
    const load = source.flow;
    const own = known.current;
    const over = new AbortController();
    const queue = new Set(base.overview.flows.flatMap(({ id }) => (own.has(id) ? [] : [id])));
    const next = () => {
      const [oldest] = queue;
      const id = first.current !== undefined && queue.has(first.current) ? first.current : oldest;
      if (id !== undefined) queue.delete(id);
      return id;
    };
    const work = async () => {
      for (let id = next(); id !== undefined && !over.signal.aborted; id = next()) {
        const flow = await load(id, over.signal).catch(() => null);
        if (over.signal.aborted) return;
        if (flow) own.set(id, flow);
        if (flow && id === first.current) setFound(new Map(own));
      }
    };
    void Promise.all(Array.from({ length: LANES }, work)).then(() => {
      if (over.signal.aborted) return;
      setFound(new Map(own));
      setIsLoading(false);
    });
    return () => over.abort();
  }, [source, base, attempt]);

  const data = useMemo(
    () =>
      found.size === 0
        ? base
        : { ...base, flows: base.overview.flows.flatMap(({ id }) => found.get(id) ?? []) },
    [base, found],
  );
  const retry = useCallback(() => {
    setIsLoading(true);
    setAttempt((before) => before + 1);
  }, []);
  const missing = useMemo(
    () =>
      new Set(
        source.flow ? base.overview.flows.map(({ id }) => id).filter((id) => !found.has(id)) : [],
      ),
    [source, base, found],
  );
  return {
    data,
    requests: useMemo(() => ({ isLoading, missing, retry }), [isLoading, missing, retry]),
  };
}
