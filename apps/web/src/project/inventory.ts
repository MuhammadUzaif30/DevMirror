import type { FileRole } from "./flows";
import { fileName } from "./model";

export interface FileGroup {
  key: "helpers" | "tooling" | "rest";
  name: string;
  files: readonly FileRole[];
}

const NAMES: Record<FileGroup["key"], string> = {
  helpers: "Components and helpers",
  tooling: "Configuration and tooling",
  rest: "Documentation and miscellaneous",
};

/** The second word that the analysis gives a file. Nothing is guessed from what is in it. */
const BY_DETAIL: Record<string, FileGroup["key"]> = {
  component: "helpers",
  hook: "helpers",
  helper: "helpers",
  "request helper": "helpers",
  schema: "helpers",
  settings: "tooling",
  configuration: "tooling",
  "start of the app": "tooling",
};

function groupOf({ detail, path, role }: FileRole): FileGroup["key"] {
  const own = detail === null ? undefined : BY_DETAIL[detail];
  if (own) return own;
  if (role === "shared") return "helpers";
  // No word for it: then only where it is says something.
  return /(^|\/)(scripts?|tools?|bin)\//.test(path) ? "tooling" : "rest";
}

/** The files without a dot, in three groups. Each of them is there, also if it is empty. */
export function groupFiles(files: readonly FileRole[]): FileGroup[] {
  return (["helpers", "tooling", "rest"] as const).map((key) => ({
    key,
    name: NAMES[key],
    files: files.filter((file) => groupOf(file) === key).sort((a, b) => (a.path < b.path ? -1 : 1)),
  }));
}

export const isDocument = ({ path }: FileRole) => /\.(mdx?|txt|rst|adoc)$/i.test(fileName(path));
