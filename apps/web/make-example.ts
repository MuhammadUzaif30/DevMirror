import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  CodePlace,
  ExplanationTexts,
  FlowDetail,
  LooseEndsResponse,
  ProjectAbout,
  ProjectOverview,
  StartHereResponse,
} from "@devmirror/shared";
import type { ExampleFile } from "./src/home/example-source.ts";

/**
 * Makes src/home/example.json, the example that everybody sees on the homepage, from the traced
 * sample and from the texts of the AI that somebody has read. From apps/web:
 *
 *   node make-example.ts && npx prettier --write src/home/example.json
 *
 * The result is public: read all of it before it is committed.
 */

/** The one request that can be watched. */
const WATCHED = { method: "POST", path: "/api/thumbnail/generate" };

interface Sample {
  overview: ProjectOverview;
  flows: Record<string, FlowDetail>;
  looseEnds: LooseEndsResponse;
  startHere: StartHereResponse;
}
interface Written {
  about: ProjectAbout;
  texts: ExplanationTexts;
}

const wordOf = ({ paths: [path = ""], method }: FlowDetail) => `${method} ${path}`;

/** For the map and its texts: what a request does, but not where each part of it is written. */
const forTheMap = (flow: FlowDetail): FlowDetail => ({
  ...flow,
  starts: flow.starts.map((start) => ({ ...start, place: null, steps: [] })),
  request: { ...flow.request, place: null, calledAt: null },
  targets: flow.targets.map((target) => ({
    ...target,
    groups: [],
    steps: target.steps.map((step) => ({ ...step, calledAt: null })),
    endings: target.endings.map((ending) => ({
      ...ending,
      place: null,
      errorHandler: null,
      screen: {
        ...ending.screen,
        effects: ending.screen.effects.map((effect) => ({ ...effect, place: null })),
      },
    })),
  })),
});

/** Every step of a request, with the place that its text belongs to. */
const placesOf = ({ request, starts, targets }: FlowDetail) =>
  new Set(
    [request, ...starts.flatMap(({ steps }) => steps), ...targets.flatMap(({ steps }) => steps)]
      .filter((step): step is typeof step & { place: CodePlace } => step.place !== null)
      .map(({ name, place }) => `${place.path} ${place.startLine} ${name}`),
  );

/** "p1" and so on: the real IDs would be the same in an analysis of somebody else. */
function shortIds({ overview, looseEnds }: Sample): ReadonlyMap<string, string> {
  const lists = {
    app: overview.apps,
    page: overview.pages,
    part: overview.shared,
    route: overview.routes,
    flow: overview.flows,
    model: overview.models,
    loose: looseEnds.looseEnds,
  };
  return new Map(
    Object.entries(lists).flatMap(([kind, all]) =>
      all.map(({ id }, index) => [id, `${kind}${index + 1}`] as const),
    ),
  );
}

export function makeExample(sample: Sample, { about, texts }: Written): ExampleFile {
  const { overview, looseEnds, startHere } = sample;
  const flows = Object.values(sample.flows);
  const watched = flows.filter((flow) => wordOf(flow) === `${WATCHED.method} ${WATCHED.path}`);
  const [one] = watched;
  if (!one || watched.length > 1) throw new Error("The request to watch was not found.");
  const steps = placesOf(one);
  const first = new Set(startHere.files.map(({ path }) => path));
  const onTheMap = new Set(["check", "controller", "service"]);

  const whole: ExampleFile = {
    name: "Thumbify",
    watched: [one.id],
    // What it was found by, and files that take part in no request, are not shown here.
    overview: {
      ...overview,
      evidence: [],
      roles: overview.roles.filter(({ role }) => onTheMap.has(role)),
    },
    flows: flows.map((flow) => (flow === one ? flow : forTheMap(flow))),
    looseEnds: looseEnds.looseEnds,
    startHere,
    about,
    texts: {
      ...texts,
      purposes: texts.purposes.filter(({ path, role }) => role !== "other" || first.has(path)),
      steps: texts.steps.filter(({ line, name, path }) => steps.has(`${path} ${line} ${name}`)),
    },
  };
  // There is no code, no analysis and no repository behind the example.
  const ids = shortIds(sample);
  const GONE = new Set(["fileId", "analysisId", "commitSha"]);
  return JSON.parse(
    JSON.stringify(whole, (key, value: unknown) =>
      GONE.has(key) ? "" : typeof value === "string" ? (ids.get(value) ?? value) : value,
    ),
  ) as ExampleFile;
}

export const readJson = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as unknown;

export const makeFromSamples = () =>
  makeExample(
    readJson("../../docs/contract/thumbify.sample.json") as Sample,
    readJson("./samples/explanations.sample.json") as Written,
  );

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(
    new URL("./src/home/example.json", import.meta.url),
    `${JSON.stringify(makeFromSamples(), null, 2)}\n`,
  );
}
