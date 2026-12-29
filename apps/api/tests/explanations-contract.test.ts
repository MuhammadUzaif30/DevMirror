import { readFile } from "node:fs/promises";
import type {
  AnalysisRunsResponse,
  ExplanationsResponse,
  ExplanationState,
  FlowDetail,
  ProjectOverview,
} from "@devmirror/shared";
import { drawnPages } from "./explanation-samples.js";
import { describe, expect, it } from "vitest";
import { sentenceOf } from "../src/explanations/read.js";
import { problemsOf, problemsOfName, type TextFacts } from "../src/explanations/plain-check.js";

const read = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(`../../../docs/contract/${name}`, import.meta.url), "utf8"));

/** Only the topics: the numbers in the texts come from the code, which is not in the sample. */
const topics = (text: string): TextFacts => ({
  given: text,
  serverSteps: null,
  requests: null,
  role: null,
  projectRoles: [],
});

describe("the sample of the explanations", async () => {
  const { explanations, states } = (await read("explanations.sample.json")) as {
    explanations: ExplanationsResponse;
    states: Record<string, ExplanationsResponse>;
  };
  const { overview, flows } = (await read("thumbify.sample.json")) as {
    overview: ProjectOverview;
    flows: Record<string, FlowDetail>;
  };

  it("belongs to the Thumbify sample, and everything in it can be found there", () => {
    expect(explanations.analysisId).toBe(overview.analysisId);
    expect(explanations.commitSha).toBe(overview.commitSha);

    const routes = new Set(overview.routes.map(({ method, path }) => `${method} ${path}`));
    const files = new Set(overview.roles.map(({ role, path }) => `${role} ${path}`));
    const pages = new Set(overview.pages.map(({ id }) => id));
    const starts = new Set(
      Object.values(flows).flatMap(({ id, starts }) => starts.map((start) => `${id} ${start.id}`)),
    );
    const steps = new Set(
      Object.values(flows)
        .flatMap((flow) => [
          flow.request,
          ...flow.starts.flatMap((start) => start.steps),
          ...flow.targets.flatMap((target) => target.steps),
        ])
        .map(({ place, name }) => `${place?.path}:${place?.startLine} ${name}`),
    );

    for (const { role, path } of explanations.purposes) {
      expect(role === "api_route" ? routes.has(path) : files.has(`${role} ${path}`), path).toBe(
        true,
      );
    }

    expect(explanations.routes.every(({ path }) => routes.has(path))).toBe(true);
    expect(explanations.pages.every(({ pageId }) => pages.has(pageId))).toBe(true);
    expect(
      explanations.actions.every(({ flowId, startId }) => starts.has(`${flowId} ${startId}`)),
    ).toBe(true);
    expect(
      explanations.steps.every(({ path, line, name }) => steps.has(`${path}:${line} ${name}`)),
    ).toBe(true);
  });

  it("has texts of every kind, all marked, and none about a forbidden topic", () => {
    const { purposes, pages, routes, actions, steps } = explanations;

    for (const list of [purposes, pages, routes, actions, steps]) {
      expect(list.length).toBeGreaterThan(3);
      expect(list.every(({ writtenBy }) => writtenBy === "ai")).toBe(true);
    }

    for (const { name } of [...pages, ...routes]) {
      expect(problemsOfName(name, topics(name)), name).toEqual([]);
    }

    const texts = [
      ...purposes.map(({ text }) => text),
      ...steps.map(({ text }) => text),
      ...actions.flatMap(({ text, about }) => (about === null ? [text] : [text, about])),
    ];

    for (const text of texts) {
      expect(problemsOf(text, topics(text)), text).toEqual([]);
    }
  });

  it("has an answer for every state, with the words of the API", () => {
    // Fails to compile if a state is missing here.
    const hasTexts: Record<ExplanationState, boolean> = {
      off: false,
      none: false,
      waiting: false,
      waiting_until_tomorrow: true,
      running: true,
      ready: true,
      partial: true,
      failed: false,
      cancelled: true,
    };
    expect(Object.keys(states).sort()).toEqual(Object.keys(hasTexts).sort());

    for (const answer of [explanations, ...Object.values(states)]) {
      const { state, progress } = answer;
      expect(Object.keys(answer)).toEqual(Object.keys(explanations));
      expect(answer.sentence).toBe(
        sentenceOf(state, { saved: progress?.done ?? 0, groups: progress?.total ?? null }),
      );
      expect(answer.purposes.length > 0, state).toBe(hasTexts[state]);
      expect(answer.about !== null, state).toBe(hasTexts[state]);
      expect(answer.continuesAt === null).toBe(state !== "waiting_until_tomorrow");
    }

    for (const [name, { state }] of Object.entries(states)) {
      expect(state).toBe(name);
    }

    const { text } = explanations.about!;
    expect(problemsOf(text, topics(text))).toEqual([]);
  });

  it("belongs to the sample of the list of projects", async () => {
    const { runs } = (await read("projects.sample.json")) as AnalysisRunsResponse;
    expect(runs[0]).toMatchObject({
      resultId: explanations.analysisId,
      project: {
        about: explanations.about,
        sentence: overview.sentence,
        pages: drawnPages(overview),
        routes: overview.routes.length,
        models: overview.models.length,
      },
    });
    expect(runs.map(({ project }) => project?.about === undefined)).toEqual([false, false, true]);
  });
});
