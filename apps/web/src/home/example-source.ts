import type {
  ExplanationTexts,
  FlowDetail,
  LooseEnd,
  ProjectAbout,
  ProjectOverview,
  StartHereResponse,
} from "@devmirror/shared";
import type { ProjectSource } from "../project/source";

/** What make-example.ts writes into example.json. */
export interface ExampleFile {
  name: string;
  /** The requests that can be watched. The others are only as complete as the map needs them. */
  watched: string[];
  overview: ProjectOverview;
  flows: FlowDetail[];
  looseEnds: LooseEnd[];
  startHere: StartHereResponse;
  about: ProjectAbout;
  texts: ExplanationTexts;
}

/** The project on the homepage. All of it is in one file: nothing is asked for, nothing is kept. */
export function exampleSource(file: ExampleFile): ProjectSource {
  const { about, flows, looseEnds, name, overview, startHere, texts, watched } = file;
  const data = {
    overview,
    flows,
    looseEnds,
    looseEndsNote: null,
    startHere,
    about,
    ...texts,
  };
  return {
    name,
    example: { watched: new Set(watched) },
    load: () => Promise.resolve(data),
    // What could break is worked out from the requests on the map.
    changeCheck: () => Promise.resolve(null),
    code: () => Promise.resolve(null),
    repository: null,
    loadPersonal: () => Promise.resolve({ version: 0, items: [] }),
    savePersonal: (version) => Promise.resolve(version),
  };
}
