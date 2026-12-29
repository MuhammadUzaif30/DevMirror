// A real project (the contract's MediSlot sample) with invented code, and an AI that
// answers from our own words. For tests only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FlowDetail, ProjectOverview } from "@devmirror/shared";
import type { AnalyzedProject } from "../src/explanations/facts.js";
import type { AiRequest } from "../src/explanations/provider.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** Invented, and not the same for two files. */
export const codeOf = (path: string) => `// ${path}\nexport const file = 1;\n`;

export function sampleProject(name: "medislot" | "thumbify" = "medislot"): AnalyzedProject {
  const { overview, flows } = JSON.parse(
    readFileSync(new URL(`../../../docs/contract/${name}.sample.json`, import.meta.url), "utf8"),
  ) as { overview: ProjectOverview; flows: Record<string, FlowDetail> };
  const paths = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "object" && value !== null) {
      const { path, startLine } = value as { path?: unknown; startLine?: unknown };
      if (typeof path === "string" && typeof startLine === "number") paths.add(path);
      for (const one of Object.values(value)) visit(one);
    }
  };
  visit([overview, flows]);
  for (const { path } of overview.roles) paths.add(path);

  return {
    overview,
    flows: Object.values(flows),
    imports: new Map(),
    files: new Map(
      [...paths].map((path) => [
        path,
        // As large as real files, so that there are several groups.
        { id: path, sizeBytes: 4_000, lineCount: 100, contentHash: hash(codeOf(path)) },
      ]),
    ),
    userId: "user",
    runId: overview.analysisId,
    repositoryId: "repository",
    gitHubId: "1",
    fullName: "fake/shop",
    commitSha: overview.commitSha,
  };
}

/**
 * How many pages the Overview map draws, for all websites together: buildMap in
 * apps/web/src/project/model.ts has one shape for each component and file.
 */
export const drawnPages = ({ pages }: Pick<ProjectOverview, "pages">): number =>
  new Set(pages.map(({ appId, id, place, name }) => `${appId} ${place?.path ?? id}:${name}`)).size;

/** The IDs that a question asks for. */
export const idsOf = ({ input }: Pick<AiRequest, "input">): string[] =>
  (input.split("Write the texts for exactly these ids: ").at(-1) ?? "").split(", ");

/** A usable answer to every question. */
export const goodAnswer = (request: Pick<AiRequest, "input">) => ({
  items: idsOf(request).map((id) => ({
    id,
    name: "Look around",
    text:
      id === "X1" ? "People find a doctor here and choose a time." : "People see what is there.",
    sure: true,
  })),
});
