import type {
  ChangeCheckResponse,
  FlowDetail,
  LooseEndsResponse,
  PersonalizationResponse,
  PersonalItem,
  ProjectOverview,
  StartHereResponse,
} from "./flows";
import type { ProjectSource, Purpose, SavedItem } from "./source";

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

const files = import.meta.glob<{ default: unknown }>("../../samples/*.json");

const load = async (name: string) =>
  (await files[`../../samples/${name}.sample.json`]?.())?.default;

const inStates = (key: string) => async () =>
  ((await load("states")) as Record<string, Sample>)[key];

const SAMPLES: Record<string, { name: string; read: () => Promise<Sample | undefined> }> = {
  thumbify: { name: "Thumbify", read: async () => (await load("thumbify")) as Sample },
  medislot: { name: "MediSlot", read: async () => (await load("medislot")) as Sample },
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
    load: async () => {
      const { overview, flows, looseEnds, startHere } = await read();
      // Written for these samples from the code of both projects. The real ones come from the API.
      const purposes = (await load("purposes")) as Record<string, Purpose[]>;
      return {
        overview,
        flows: Object.values(flows ?? {}),
        looseEnds: looseEnds?.looseEnds ?? [],
        looseEndsNote: looseEnds?.note ?? null,
        startHere: startHere ?? null,
        purposes: purposes[key] ?? [],
      };
    },
    changeCheck: async (fileId, symbol) => {
      const { changeCheck } = await read();
      const isAsked = changeCheck?.target.fileId === fileId && changeCheck.target.symbol === symbol;
      return isAsked ? changeCheck : null;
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
