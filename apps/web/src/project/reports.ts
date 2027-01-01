import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { TextReport, WrittenText } from "@devmirror/shared";
import type { Entry } from "./flow-start";
import type { Item } from "./model";
import { namesOf } from "./naming";
import { type ProjectData, type ProjectSource, SourceError, type Texts } from "./source";
import type { Stop } from "./tour";

/** "This is wrong": one user does not want to see a text by the AI any more. */

/** The same text about the same thing, as the API sees it: the line may be another one. */
export const keyOf = (text: WrittenText): string =>
  JSON.stringify(
    Object.entries(text)
      .filter(([name]) => name !== "line" && name !== "writtenBy")
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const byAi = <T extends { writtenBy: string }>({ writtenBy }: T) => writtenBy === "ai";

/** Without what is hidden. The same object, if nothing of it is. */
export function withoutHidden(texts: Texts, hidden: ReadonlySet<string>): Texts {
  if (hidden.size === 0) return texts;
  const left = <K extends WrittenText["kind"], T extends { writtenBy: string }>(
    kind: K,
    all: readonly T[],
  ): readonly T[] => {
    const shown = all.filter(
      (one) => !byAi(one) || !hidden.has(keyOf({ kind, ...one } as unknown as WrittenText)),
    );
    return shown.length === all.length ? all : shown;
  };
  const actions = left("action", texts.actions);
  const unnamed = new Map<string, Map<string | null, string>>();
  for (const one of texts.actions) {
    if (one.label === null || actions.includes(one)) continue;
    const own = unnamed.get(one.flowId) ?? new Map<string | null, string>();
    unnamed.set(one.flowId, own.set(one.startId, one.label));
  }
  return {
    unnamed,
    about: left("about", texts.about === null ? [] : [texts.about])[0] ?? null,
    purposes: left("purpose", texts.purposes),
    pages: left("page", texts.pages),
    routes: left("route", texts.routes),
    actions,
    steps: left("step", texts.steps),
  };
}

/* --------------------------------------------- What the AI wrote in one place */

export const aboutTexts = ({ about }: Texts): WrittenText[] =>
  about && byAi(about) ? [{ kind: "about", ...about }] : [];

/** What an opened part says about itself: its text, and its name. */
export function itemTexts(data: ProjectData, item: Item): WrittenText[] {
  const { ids, land, personal } = item;
  const { actions, overview, pages, purposes, routes } = data;
  const texts: WrittenText[] = purposes
    .filter(
      (one) =>
        byAi(one) &&
        one.role === personal.role &&
        one.path === personal.path &&
        (one.name === null || one.name === item.code),
    )
    .map((one) => ({ kind: "purpose", ...one }));
  if (land !== "api") {
    const named = pages.filter((one) => byAi(one) && ids.includes(one.pageId));
    return [...texts, ...named.map((one) => ({ kind: "page", ...one }) as const)];
  }
  for (const route of overview.routes.filter(({ id }) => ids.includes(id))) {
    const path = `${route.method} ${route.path}`;
    const named = routes.filter((one) => one.path === path);
    texts.push(...named.filter(byAi).map((one) => ({ kind: "route", ...one }) as const));
    // A route that one action uses is called like it: this name would come back.
    const [flow, ...others] = route.flowIds;
    const isAlone =
      others.length === 0 && overview.flows.find(({ id }) => id === flow)?.routeIds.length === 1;
    const [own] = named;
    if (!isAlone || (own && !byAi(own))) continue;
    texts.push(
      ...actions
        .filter(
          (one) =>
            byAi(one) &&
            one.flowId === flow &&
            one.label !== null &&
            (own === undefined || one.label === own.name),
        )
        .map((one) => ({ kind: "action", ...one }) as const),
    );
  }
  return texts;
}

export const stopTexts = (data: ProjectData, { item, path }: Stop): WrittenText[] =>
  item
    ? itemTexts(data, item)
    : data.purposes
        .filter((one) => byAi(one) && one.role === "other" && one.path === path)
        .map((one) => ({ kind: "purpose", ...one }));

/** What the preview of an action says: what somebody does and why, and its name. */
export function entryTexts(data: ProjectData, { flow, start }: Entry): WrittenText[] {
  const own = data.actions.filter(
    (one) => one.flowId === flow.id && (one.startId === null || one.startId === start.id),
  );
  const texts: WrittenText[] = own.filter(byAi).map((one) => ({ kind: "action", ...one }) as const);
  const names = namesOf(data);
  const name = names.action(flow.id, start.id);
  const isByAi = names.isByAi.action(flow.id, start.id);
  const isOwn = own.some(({ label }) => label === name);
  // The name can be the one of its route, or come back from there.
  const summary = data.overview.flows.find(({ id }) => id === flow.id);
  const routeIds = [...(summary?.routeIds ?? []), ...(summary?.possibleRouteIds ?? [])];
  const paths = new Set(
    data.overview.routes
      .filter(({ id }) => routeIds.includes(id))
      .map(({ method, path }) => `${method} ${path}`),
  );
  const routes = data.routes.filter(
    (one) => isByAi && byAi(one) && paths.has(one.path) && (!isOwn || one.name === name),
  );
  return [...texts, ...routes.map((one) => ({ kind: "route", ...one }) as const)];
}

/* ---------------------------------------------------------------- The reports */

// eslint-disable-next-line no-control-regex
const NOTE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|\p{Cs}/gu;
export const MAX_REPORT_NOTE = 500;
/** The API takes no more at once. */
const MAX_TEXTS = 50;

export interface OwnReport {
  /** Of this page. It is there before the API has given one. */
  key: string;
  texts: readonly WrittenText[];
  note: string | null;
  /** What was written and could not be saved: nobody has to write it again. */
  draft?: string;
}

export interface Reports {
  /** The project with every text, also with those that are hidden. */
  full: ProjectData;
  hidden: ReadonlySet<string>;
  all: readonly OwnReport[];
  /** Gives the key of the report. */
  hide: (texts: readonly WrittenText[]) => string | undefined;
  undo: (key: string) => void;
  note: (key: string, note: string) => void;
  /** What could not be saved, and the texts that it was about. */
  trouble: { about: ReadonlySet<string>; sentence: string } | null;
}

const draftKey = ({ texts }: Pick<OwnReport, "texts">) => texts.map(keyOf).sort().join();

/** Null: nobody can report anything here, as in the example. */
export const ReportsContext = createContext<Reports | null>(null);
export const useReports = () => useContext(ReportsContext);

const isCode = (reason: unknown, code: string) =>
  reason instanceof SourceError && reason.code === code;

/**
 * What this user has hidden: from the API, and what they do on this page. A click counts at once.
 * The requests follow one after the other, and what could not be saved is taken back.
 */
export function useOwnReports(
  source: ProjectSource,
  saved: readonly TextReport[],
): Omit<Reports, "full"> & { canReport: boolean } {
  const api = source.reports;
  const [own, setOwn] = useState<readonly OwnReport[]>([]);
  /** A later answer can be older than an Undo. */
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<ReadonlyMap<string, string | null>>(new Map());
  /** By the texts that they are about: a report can go away and come again. */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [trouble, setTrouble] = useState<Reports["trouble"]>(null);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  /** The IDs of the API for what was reported on this page. */
  const ids = useRef(new Map<string, string>());
  const count = useRef(0);
  // A new answer knows only the texts that it brings. The older ones can still be on the page.
  const [known, setKnown] = useState<{ last: readonly TextReport[]; all: readonly TextReport[] }>({
    last: [],
    all: [],
  });
  if (known.last !== saved) {
    const before = new Map(known.all.map((one) => [one.id, one]));
    for (const one of saved) {
      const texts = [...(before.get(one.id)?.texts ?? []), ...one.texts];
      before.set(one.id, { ...one, texts: [...new Map(texts.map((t) => [keyOf(t), t])).values()] });
    }
    setKnown({ last: saved, all: [...before.values()] });
  }

  const all = useMemo(() => {
    const mine = new Set(own.flatMap(({ texts }) => texts.map(keyOf)));
    return [
      // The API answers with what was reported here, too: once is enough.
      ...known.all
        .filter(({ texts }) => !texts.every((text) => mine.has(keyOf(text))))
        .map(({ id, note, texts }) => ({ key: id, note, texts })),
      ...own,
    ]
      .filter(({ key }) => !undone.has(key))
      .map((one) => (notes.has(one.key) ? { ...one, note: notes.get(one.key) ?? null } : one))
      .map((one) => {
        const draft = drafts.get(draftKey(one));
        return draft === undefined ? one : { ...one, draft };
      });
  }, [drafts, known, notes, own, undone]);
  const hidden = useMemo(() => new Set(all.flatMap(({ texts }) => texts.map(keyOf))), [all]);

  const send = useCallback(
    (
      texts: readonly WrittenText[],
      request: () => Promise<unknown>,
      back: (why: string) => void,
    ) => {
      setTrouble(null);
      last.current = last.current.then(request).catch((reason: unknown) => {
        const about = new Set(texts.map(keyOf));
        const why = isCode(reason, "REPORTS_FULL")
          ? "You have hidden as many texts as this project can keep."
          : isCode(reason, "TEXT_UNKNOWN")
            ? "This text has changed in the meantime. Load the page again."
            : "This could not be saved. Try again.";
        setTrouble({ about, sentence: why });
        back(why);
      });
    },
    [],
  );

  const hide = useCallback(
    (texts: readonly WrittenText[]) => {
      if (!api || texts.length === 0) return undefined;
      const wanted = texts.slice(0, MAX_TEXTS);
      count.current += 1;
      const key = `own ${count.current}`;
      setOwn((before) => [...before, { key, note: null, texts: wanted }]);
      send(
        wanted,
        async () => {
          const { id, note } = await api.add(wanted);
          ids.current.set(key, id);
          // It was reported before, in another tab.
          if (note !== null) {
            setNotes((before) => (before.has(key) ? before : new Map(before).set(key, note)));
          }
        },
        () => setOwn((before) => before.filter((one) => one.key !== key)),
      );
      return key;
    },
    [api, send],
  );

  const undo = useCallback(
    (key: string) => {
      const report = all.find((one) => one.key === key);
      if (!api || !report) return;
      // The API can know the same texts under its own ID, from an answer that came later.
      const keys = new Set(report.texts.map(keyOf));
      const same = known.all
        .filter(({ texts }) => texts.every((text) => keys.has(keyOf(text))))
        .map(({ id }) => id);
      const gone = [key, ...same];
      setUndone((before) => new Set([...before, ...gone]));
      send(
        report.texts,
        async () => {
          const id = ids.current.get(key) ?? (key.startsWith("own ") ? undefined : key);
          // Undefined: it was never saved.
          if (id === undefined) return;
          await api.remove(id).catch((reason: unknown) => {
            // Another tab was faster.
            if (!isCode(reason, "NOT_FOUND")) throw reason;
          });
        },
        () => setUndone((before) => new Set([...before].filter((one) => !gone.includes(one)))),
      );
    },
    [all, api, known, send],
  );

  const note = useCallback(
    (key: string, text: string) => {
      const report = all.find((one) => one.key === key);
      if (!api || !report) return;
      const words = text.replace(NOTE_CONTROL, "").trim().slice(0, MAX_REPORT_NOTE) || null;
      setNotes((before) => new Map(before).set(key, words));
      const about = draftKey(report);
      const isSaved = (isIt: boolean) =>
        setDrafts((before) => {
          const next = new Map(before);
          if (isIt || words === null) next.delete(about);
          else next.set(about, words);
          return next;
        });
      send(
        report.texts,
        async () => {
          const id = ids.current.get(key) ?? (key.startsWith("own ") ? undefined : key);
          // The report itself was not saved. That is said already.
          if (id === undefined) return isSaved(false);
          await api.note(id, words);
          isSaved(true);
        },
        () => {
          setNotes((before) => new Map(before).set(key, report.note));
          isSaved(false);
        },
      );
    },
    [all, api, send],
  );

  return { all, canReport: api !== undefined, hidden, hide, note, trouble, undo };
}
