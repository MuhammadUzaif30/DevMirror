import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { samples } from "./flow-samples/samples.js";

/**
 * docs/contract holds what the UI builds against. The samples come from traces
 * that were made by hand, so they may only change together with those.
 */
describe("the samples of the flow format", () => {
  const made = samples();

  it.each(Object.keys(made))("%s is up to date", async (name) => {
    const file = new URL(`../../../docs/contract/${name}`, import.meta.url);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(made[name]);
  });

  it("has every ending of a flow point to steps that exist", () => {
    for (const name of ["thumbify.sample.json", "medislot.sample.json"]) {
      const { flows } = made[name] as {
        flows: Record<
          string,
          {
            request: { id: string };
            starts: { steps: { id: string }[] }[];
            targets: {
              steps: { id: string }[];
              endings: { id: string; stepIds: string[] }[];
              groups: { stepIds: string[]; endingIds: string[] }[];
            }[];
          }
        >;
      };
      expect(Object.keys(flows).length).toBeGreaterThan(10);

      for (const flow of Object.values(flows)) {
        for (const target of flow.targets) {
          const steps = new Set([
            flow.request.id,
            ...(flow.starts[0]?.steps ?? []).map(({ id }) => id),
            ...target.steps.map(({ id }) => id),
          ]);
          const endings = new Set(target.endings.map(({ id }) => id));
          const shown = new Set(target.groups.flatMap(({ stepIds }) => stepIds));
          expect(target.endings.length).toBeGreaterThan(0);
          expect(target.groups.length).toBeLessThanOrEqual(7);

          for (const ending of target.endings) {
            expect(ending.stepIds.length).toBeGreaterThan(0);
            expect(ending.stepIds.every((id) => steps.has(id))).toBe(true);
          }

          // The Simple view shows the same steps as the Detailed view.
          expect(shown).toEqual(steps);
          expect(
            target.groups.flatMap(({ endingIds }) => endingIds).every((id) => endings.has(id)),
          ).toBe(true);
        }
      }
    }
  });
});
