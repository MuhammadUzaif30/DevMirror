import type {
  ChangeCheckResponse,
  FlowDetail,
  LooseEndsResponse,
  PersonalizationResponse,
  PersonalItem,
  ProjectOverview,
  StartHereResponse,
} from "./flows";
import type { ActionText, PageName, ProjectSource, Purpose, SavedItem, StepText } from "./source";

/**
 * Development only: main.tsx loads this file only there, so that a production build has
 * neither the samples nor a way to them. They are copies of docs/contract on the branch
 * flow-analysis, traced by hand from real projects.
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
  /** The only function with a real answer of the change check. */
  changed?: { path: string; symbol: string };
  read: () => Promise<Sample | undefined>;
}

const SAMPLES: Record<string, Known> = {
  thumbify: {
    name: "Thumbify",
    repository: "MuhammadUzaif30/thumbify",
    changed: { path: "server/services/usage.ts", symbol: "getDailyUsage" },
    read: async () => (await load("thumbify")) as Sample,
  },
  medislot: {
    name: "MediSlot",
    repository: "MuhammadUzaif30/medislot",
    changed: { path: "backend/src/services/appointments.js", symbol: "closeAppointment" },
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
    suggested: sample.changed ? [sample.changed] : [],
    load: async () => {
      const { overview, flows, looseEnds, startHere } = await read();
      const words = ((await load("purposes")) as Record<string, Words>)[key];
      return {
        overview,
        flows: Object.values(flows ?? {}),
        looseEnds: looseEnds?.looseEnds ?? [],
        looseEndsNote: looseEnds?.note ?? null,
        startHere: startHere ?? null,
        purposes: words?.purposes ?? [],
        pages: words?.pages ?? [],
        actions: words?.actions ?? [],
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
      return copies && Object.hasOwn(copies, path) ? (copies[path] ?? null) : null;
    },
    loadPersonal: async () => {
      const saved = localStorage.getItem(store);
      if (saved !== null) return JSON.parse(saved) as SavedItem[];
      return (await read()).personalization?.items ?? [];
    },
    savePersonal: async (items: readonly PersonalItem[]) => {
      const known = new Map((await read()).personalization?.items.map((one) => [one.path, one]));
      localStorage.setItem(
        store,
        JSON.stringify(
          items.map((item) => ({ ...item, missing: known.get(item.path)?.missing ?? false })),
        ),
      );
    },
  };
}
