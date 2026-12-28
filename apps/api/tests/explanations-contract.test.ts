import { readFile } from "node:fs/promises";
import type { ExplanationsResponse, FlowDetail, ProjectOverview } from "@devmirror/shared";
import { describe, expect, it } from "vitest";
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

  it("shows the states without texts, and only tomorrow has a time", () => {
    expect(Object.keys(states).sort()).toEqual(["off", "waiting", "waiting_until_tomorrow"]);

    for (const [name, answer] of Object.entries(states)) {
      expect(answer.state).toBe(name);
      expect(answer.purposes).toEqual([]);
      expect(answer.continuesAt === null).toBe(name !== "waiting_until_tomorrow");
    }
  });
});
