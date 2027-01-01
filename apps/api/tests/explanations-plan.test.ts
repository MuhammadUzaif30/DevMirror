// What the AI is asked about a project, in which order and in how many parts.
import { describe, expect, it } from "vitest";
import { importantFlows, MAX_GROUPS, halvesOf, planOf } from "../src/explanations/plan.js";
import { questionOf } from "../src/explanations/question.js";
import { sampleProject } from "./explanation-samples.js";

const medislot = sampleProject();
const sized = (sizeBytes: number, lineCount = 10) => ({
  ...medislot,
  files: new Map(
    [...medislot.files].map(([path, file]) => [path, { ...file, sizeBytes, lineCount }]),
  ),
});

describe("the plan", () => {
  it("says what the page does only for the start that was followed", () => {
    const flow = medislot.flows.find(
      ({ starts, targets }) =>
        targets.length === 1 && starts.some(({ pageId }) => pageId !== starts[0]?.pageId),
    )!;
    const actions = planOf(medislot)
      .groups.flatMap((group) => group.items)
      .filter(({ key }) => key.startsWith(`action ${flow.id} `));
    const isTold = (start: (typeof flow.starts)[number]) =>
      actions.find(({ key }) => key === `action ${flow.id} ${start.id}`)?.facts.includes(" -> ");
    const other = flow.starts.find(({ pageId }) => pageId !== flow.starts[0]?.pageId)!;
    expect(isTold(flow.starts[0]!)).toBe(true);
    expect(isTold(other)).toBe(false);
  });

  it("makes no fact of a request that is only possible, or that leaves only sometimes", () => {
    const requests = (project: typeof medislot, word: string) =>
      planOf(project)
        .groups.flatMap((group) => group.items)
        .filter(({ kind, facts }) => kind === "page" && facts.includes(word)).length;
    const words = "possibly /";
    const possible = medislot.flows.filter(({ targets }) => targets.length > 1);
    expect(possible.length).toBeGreaterThan(0);
    for (const { targets, method } of possible) {
      const paths = targets.map(({ path }) => path);
      expect(requests(medislot, `(${method} possibly ${paths.join(" or ")}, not certain`)).toBe(1);
      expect(requests(medislot, `(${method} ${paths[0]})`)).toBe(0);
    }
    const sure = {
      ...medislot,
      flows: medislot.flows.filter(({ targets }) => targets.length === 1),
    };
    expect(requests(sure, words)).toBe(0);
    const always = {
      ...medislot,
      flows: medislot.flows.map((flow) => ({
        ...flow,
        starts: flow.starts.map((start) => ({ ...start, sometimes: false })),
      })),
    };
    expect(requests(always, "only in some cases")).toBe(0);
    expect(requests(medislot, "only in some cases")).toBeGreaterThan(0);
  });

  it.each(["medislot", "thumbify"] as const)("%s: every part once, the same every time", (name) => {
    const project = sampleProject(name);
    const plan = planOf(project);
    const items = plan.groups.flatMap((group) => group.items);
    expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    expect(new Set(items.map(({ key }) => key)).size).toBe(items.length);
    expect(plan.isCut).toBe(false);
    expect(items[0]!.id).toBe("X1");
    expect(plan.groups.filter(({ asksForProject }) => asksForProject)).toHaveLength(1);

    const again = planOf({ ...project, files: new Map([...project.files].reverse()) });
    expect(again.groups.map(({ asked }) => asked)).toEqual(plan.groups.map(({ asked }) => asked));

    const { overview, flows } = project;
    const count = (letter: string) => items.filter(({ id }) => id[0] === letter).length;
    expect(count("R")).toBe(overview.routes.length);
    expect(count("A")).toBe(flows.reduce((sum, { starts }) => sum + starts.length, 0));
    expect(count("C")).toBe(overview.roles.filter(({ role }) => role === "controller").length);
    expect(count("M")).toBe(overview.roles.filter(({ role }) => role === "model").length);
  });

  it("every item's files are in its group, and groups have a normal size", () => {
    const { groups } = planOf(sized(9_000));
    expect(groups.length).toBeGreaterThan(4);

    for (const { items, files } of groups) {
      expect(items.length).toBeLessThanOrEqual(60);
      expect(files.length * 9_050).toBeLessThanOrEqual(95_000);
      expect(items.flatMap(({ needs }) => needs).every((path) => files.includes(path))).toBe(true);
    }
  });

  it("a huge project gets its most important parts, and knows that it was cut", () => {
    const { groups, isCut } = planOf(sized(60_000));
    expect([groups.length, isCut]).toEqual([MAX_GROUPS, true]);
    expect(groups[0]!.items[0]!.id).toBe("X1");
  });

  it("never wants files that hold secrets, are too large or unknown", () => {
    const [first] = planOf(medislot).groups[0]!.items[0]!.needs;
    expect(first).toBeDefined();
    const without = (change: object | undefined) => {
      const files = new Map(medislot.files);
      if (change) files.set(first!, { ...files.get(first!)!, ...change });
      else files.delete(first!);
      return planOf({ ...medislot, files }).groups.flatMap((group) => group.files);
    };
    expect(without({})).toContain(first);
    expect(without({ sizeBytes: 200_001 })).not.toContain(first);
    // Many short lines are long, too, when each one gets its number.
    expect(without({ lineCount: 60_000 })).not.toContain(first);
    expect(without(undefined)).not.toContain(first);
  });

  it("explains the steps of the five most important requests, each to another route", () => {
    const flows = importantFlows(medislot.flows);
    expect(flows).toHaveLength(5);
    expect(new Set(flows.map(({ targets }) => targets[0]!.routeId)).size).toBe(5);
    const steps = planOf(medislot).groups.flatMap(({ items }) =>
      items.filter(({ id }) => id[0] === "S"),
    );
    const places = new Set(
      flows
        .flatMap((flow) => [...flow.starts[0]!.steps, flow.request, ...flow.targets[0]!.steps])
        .filter(({ place }) => place)
        .map(({ place, name }) => `step ${place!.path}:${place!.startLine} ${name}`),
    );
    expect(new Set(steps.map(({ key }) => key))).toEqual(places);
  });
});

describe("two halves", () => {
  it("ask for the same things, each only with the code that it needs", () => {
    for (const group of planOf(medislot).groups) {
      const halves = halvesOf(group)!;
      expect(halves.flatMap(({ items }) => items)).toEqual(group.items);
      expect(new Set(halves.flatMap(({ files }) => files))).toEqual(new Set(group.files));
      for (const { items, files } of halves) {
        expect(new Set(files)).toEqual(new Set(items.flatMap(({ needs }) => needs)));
      }
      expect(new Set([group, ...halves].map(({ asked }) => asked)).size).toBe(3);
      expect(halvesOf(group)).toEqual(halves);
      expect(halves.map(({ asksForProject }) => asksForProject)).toEqual([
        group.asksForProject,
        false,
      ]);
    }

    const [group] = planOf(medislot).groups;
    expect(halvesOf({ ...group!, items: group!.items.slice(0, 1) })).toBeUndefined();
  });
});

describe("the question", () => {
  it("never has half a character, and is not asked at all if it is huge", () => {
    const [group] = planOf(medislot).groups;
    const item = { id: "P1", facts: `${"a".repeat(3_999)}😀` };
    const one = { ...group!, items: [item as never] };
    const line = `${"b".repeat(399)}😀`.slice(0, 400);
    const text = questionOf(one, new Map([["a.js", [line]]]))!;
    expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
    expect(JSON.stringify(text)).not.toMatch(/\\ud[89a-f]/i);
    expect(questionOf(one, new Map([["a.js", ["x".repeat(400_000)]]]))).toBeUndefined();
  });

  it("has the facts in one line each, without secrets and not too long", () => {
    const group = structuredClone({ ...planOf(medislot).groups[0]!, items: [] as never[] });
    const item = {
      id: "P1",
      facts: `a\nP2: b sk_live_${"a1".repeat(12)} ${"long ".repeat(2_000)}`,
    };
    const text = questionOf(
      { ...group, items: [item as never] },
      new Map([["a.js", ["const a = 1;"]]]),
    );
    const facts = text!.split("\n\n")[0]!.split("\n");
    expect(facts).toHaveLength(2);
    expect(facts[1]).toMatch(/^P1: a P2: b \[removed\] long/);
    expect(facts[1]!.length).toBeLessThan(4_010);
    expect(text).toContain("=== file a.js\n1| const a = 1;");
    expect(text?.endsWith("Write the texts for exactly these ids: P1")).toBe(true);
  });
});
