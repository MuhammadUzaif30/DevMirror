import type {
  ChangeCheckResponse,
  ExplanationState,
  ExplanationsResponse,
  ExplanationTexts,
  FlowDetail,
  LooseEndsResponse,
  PersonalizationResponse,
  PersonalItem,
  ProjectAbout,
  ProjectOverview,
  StartHereResponse,
  TextReport,
} from "@devmirror/shared";
import {
  type ActionText,
  NO_TEXTS,
  type PageName,
  type ProjectSource,
  type Purpose,
  type RouteName,
  type SavedItem,
  type StepText,
} from "./source";

/**
 * Development only: main.tsx loads this file only there, so that a production build has
 * neither the samples nor a way to them. They are copies of docs/contract, traced by hand from
 * real projects.
 */
interface Sample {
  overview: ProjectOverview;
  flows?: Record<string, FlowDetail>;
  looseEnds?: LooseEndsResponse;
  startHere?: StartHereResponse;
  changeCheck?: ChangeCheckResponse;
  personalization?: PersonalizationResponse;
}

/** Written for these samples from the code of both projects. The real ones come from the API. */
interface Words {
  purposes: Purpose[];
  pages: PageName[];
  actions: ActionText[];
  routes: RouteName[];
  steps: StepText[];
}

const files = import.meta.glob<{ default: unknown }>("../../samples/*.json");

const load = async (name: string) =>
  (await files[`../../samples/${name}.sample.json`]?.())?.default;

const inStates = (key: string) => async () =>
  ((await load("states")) as Record<string, Sample>)[key];

interface Known {
  name: string;
  /** On GitHub. Only these have copies of their files. */
  repository?: string;
  read: () => Promise<Sample | undefined>;
}

const SAMPLES: Record<string, Known> = {
  thumbify: {
    name: "Thumbify",
    repository: "MuhammadUzaif30/thumbify",
    read: async () => (await load("thumbify")) as Sample,
  },
  medislot: {
    name: "MediSlot",
    repository: "MuhammadUzaif30/medislot",
    read: async () => (await load("medislot")) as Sample,
  },
  java: { name: "A Java backend", read: inStates("unsupportedBackend") },
  next: { name: "A Next.js project", read: inStates("unsupported") },
  large: { name: "A very large project", read: inStates("large") },
  empty: { name: "A project without JavaScript", read: inStates("empty") },
};

export const sampleNames = Object.keys(SAMPLES);

export function sampleSource(key: string): ProjectSource | undefined {
  const sample = Object.hasOwn(SAMPLES, key) ? SAMPLES[key] : undefined;
  if (!sample) return undefined;
  const store = `devmirror:sample:${key}`;
  const read = async () => {
    const found = await sample.read();
    if (!found) throw new Error(`The sample ${key} is missing.`);
    return found;
  };

  return {
    name: sample.name,
    repository: sample.repository ?? null,
    load: async () => {
      const { overview, flows, looseEnds, startHere } = await read();
      const words = ((await load("purposes")) as Record<string, Words>)[key];
      return {
        overview,
        flows: Object.values(flows ?? {}),
        looseEnds: looseEnds?.looseEnds ?? [],
        looseEndsNote: looseEnds?.note ?? null,
        startHere: startHere ?? null,
        about: null,
        purposes: words?.purposes ?? [],
        pages: words?.pages ?? [],
        actions: words?.actions ?? [],
        routes: words?.routes ?? [],
        steps: words?.steps ?? [],
      };
    },
    changeCheck: async (fileId, symbol) => {
      const { changeCheck } = await read();
      const isAsked = changeCheck?.target.fileId === fileId && changeCheck.target.symbol === symbol;
      return isAsked ? changeCheck : null;
    },
    code: async ({ path }) => {
      const copies = (await load(`${key}-code`)) as Record<string, string> | undefined;
      const text = copies && Object.hasOwn(copies, path) ? copies[path] : undefined;
      return text === undefined ? null : { text, matches: true };
    },
    loadPersonal: async () => {
      const saved = localStorage.getItem(store);
      if (saved !== null) return { version: 0, items: JSON.parse(saved) as SavedItem[] };
      return { version: 0, items: (await read()).personalization?.items ?? [] };
    },
    // It stays in this browser: a sample is never sent anywhere.
    savePersonal: async (version: number, items: readonly PersonalItem[]) => {
      const known = new Map((await read()).personalization?.items.map((one) => [one.path, one]));
      localStorage.setItem(
        store,
        JSON.stringify(
          items.map((item) => ({ ...item, missing: known.get(item.path)?.missing ?? false })),
        ),
      );
      return version;
    },
  };
}

/* ------------------------------------------------ What the AI has written */

type Head = Pick<ExplanationsResponse, "sentence" | "continuesAt" | "progress">;
interface Written {
  about: ProjectAbout;
  states: Record<ExplanationState, Head>;
  texts: ExplanationTexts;
}

export const PREVIEW_STATES: readonly ExplanationState[] = [
  "ready",
  "running",
  "waiting",
  "waiting_until_tomorrow",
  "partial",
  "cancelled",
  "failed",
  "none",
  "off",
];

/** What each part brings, in the order in which the worker asks for them. */
const partsOf = ({ about, texts }: Written, parts: number) => ({
  about: parts > 0 ? about : null,
  pages: parts > 0 ? texts.pages : [],
  actions: parts > 0 ? texts.actions : [],
  purposes: texts.purposes.filter(({ role }) => parts > (role === "page" ? 0 : 1)),
  routes: parts > 1 ? texts.routes : [],
  steps: parts > 2 ? texts.steps : [],
});

/**
 * Thumbify with texts that an AI really wrote, in one of the states of the API. Those that are
 * being written go on until all are there. Null: a DevMirror without AI.
 */
export function previewSource(state: ExplanationState | null): ProjectSource {
  const own = sampleSource("thumbify") as ProjectSource;
  const source: ProjectSource = {
    ...own,
    load: async () => ({ ...(await own.load()), ...NO_TEXTS }),
  };
  if (state === null) return source;
  let now = state;
  let done: number | undefined;
  const reports = new Map<string, TextReport>();
  return {
    ...source,
    // Kept as long as the page is open.
    reports: {
      add: async (texts) => {
        const id = `report-${reports.size + 1}`;
        const report = { id, note: null, texts: [...texts] };
        reports.set(id, report);
        return report;
      },
      note: async (id, note) => {
        const report = reports.get(id);
        if (report) reports.set(id, { ...report, note });
      },
      remove: async (id) => void reports.delete(id),
    },
    explanations: async (known) => {
      const written = (await load("explanations")) as Written;
      const { overview } = await own.load();
      const head = written.states[now];
      const total = 3;
      if (now === "running") {
        done = done === undefined ? 0 : Math.min(total, done + 1);
        if (done === total) now = "ready";
      }
      const kept = now === "ready" ? total : (done ?? (head.progress === null ? 0 : 1));
      const parts = now === "failed" ? 0 : now === "partial" ? 2 : kept;
      const version = `${now} ${parts}`;
      if (version === known) return null;
      return {
        version,
        answer: {
          analysisId: overview.analysisId,
          commitSha: overview.commitSha,
          state: now,
          ...written.states[now],
          ...(head.progress === null ? {} : { progress: { done: parts, total } }),
          ...(now === "running"
            ? {
                sentence: `The texts for this project are being written: ${parts} of ${total} parts are done.`,
              }
            : {}),
          ...partsOf(written, parts),
          reports: [...reports.values()],
        },
      };
    },
    stopExplanations: async () => {
      if (now === "ready") return false;
      now = "cancelled";
      return true;
    },
  };
}
