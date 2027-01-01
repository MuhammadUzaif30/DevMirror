import ts from "typescript";
import { isConfigFile } from "../src/scanner/configs.js";
import type { FlowFacts, FlowFact, ScreenFact, StepFact } from "../src/scanner/facts.js";
import { lowerFile } from "../src/scanner/lower.js";
import { isManifest } from "../src/scanner/project.js";
import { type TraceInput, traceProject } from "../src/scanner/trace.js";

/** Traces a small project that is written down in a test. */

const KINDS: Record<string, ts.ScriptKind> = {
  ts: ts.ScriptKind.TS,
  tsx: ts.ScriptKind.TSX,
};

export function lowered(path: string, source: string): string | null {
  const ending = path.slice(path.lastIndexOf(".") + 1);
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    false,
    KINDS[ending] ?? ts.ScriptKind.JSX,
  );
  const starts = file.getLineStarts();
  return lowerFile(file, (offset) => {
    const at = starts.findLastIndex((start) => start <= offset);
    return Math.max(at, 0) + 1;
  });
}

export function inputOf(sources: Record<string, string>): TraceInput {
  const paths = Object.keys(sources).sort();
  const code = new Map(
    paths
      .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
      .map((path) => [path, lowered(path, sources[path] ?? "")]),
  );
  const contents = paths.map((path) => [path, Buffer.from(sources[path] ?? "")] as const);
  return {
    paths,
    configs: new Map(contents.filter(([path, bytes]) => isConfigFile(path, bytes))),
    manifests: new Map(
      paths.filter(isManifest).map((path): [string, string] => [path, sources[path] ?? ""]),
    ),
    sources: [...code.keys()],
    code: (path) => {
      const text = code.get(path);
      return text ? JSON.parse(text) : null;
    },
    isCut: false,
    isLate: () => false,
  };
}

export const traceSources = (sources: Record<string, string>): FlowFacts =>
  traceProject(inputOf(sources));

const WEB = JSON.stringify({
  name: "web",
  dependencies: { react: "19", "react-dom": "19", "react-router-dom": "7", axios: "1" },
});
const API = JSON.stringify({ name: "api", dependencies: { express: "5", mongoose: "8" } });

/** The part that shows the messages of a package: every real app has one. */
const TOASTERS: Record<string, string> = {
  "react-hot-toast": "Toaster",
  "react-toastify": "ToastContainer",
};

/** A website in `web/` with its start in `main.jsx`, and maybe a server in `api/`. */
export function traceApp(
  web: Record<string, string> | string,
  api?: Record<string, string> | string,
): FlowFacts {
  const used = Object.entries(TOASTERS).filter(([name]) => JSON.stringify(web).includes(name));
  const files: Record<string, string> = {
    "web/package.json": WEB,
    "web/src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App.jsx";
${used.map(([name, part]) => `import { ${part} } from "${name}";\n`).join("")}createRoot(document.getElementById("root")).render(${used.length === 0 ? "<App />" : `<><App />${used.map(([, part]) => `<${part} />`).join("")}</>`});`,
  };
  for (const [path, source] of Object.entries(typeof web === "string" ? { "App.jsx": web } : web)) {
    files[`web/src/${path}`] = source;
  }
  if (api !== undefined) {
    files["api/package.json"] = API;
    for (const [path, source] of Object.entries(
      typeof api === "string" ? { "server.js": api } : api,
    )) {
      files[`api/${path}`] = source;
    }
  }
  return traceSources(files);
}

const step = ({ kind, name, sometimes, gap }: StepFact) =>
  `${sometimes ? "?" : ""}${kind} ${name}${gap ? ` (${gap})` : ""}`;

const screen = ({ effects, gap }: ScreenFact) =>
  gap ??
  effects
    .map(({ kind, text, names, certain }) =>
      [
        certain ? kind : `maybe ${kind}`,
        text === null ? "" : JSON.stringify(text),
        [...names].sort().join(","),
      ]
        .filter((part) => part !== "")
        .join(" "),
    )
    .sort()
    .join("; ");

/** What the tests compare: short lines instead of facts with places and keys. */
export function flowLines(facts: FlowFacts, flow: FlowFact): string[] {
  const pages = new Map(facts.pages.map(({ key, path }) => [key, path || "(app)"]));
  const parts = new Map(facts.shared.map(({ key, name }) => [key, name]));
  const routes = new Map(facts.routes.map((route) => [route.key, route]));
  return [
    `${flow.method} ${flow.name} {${[...flow.fields].sort().join(",")}}`,
    ...flow.starts.map(
      (start) =>
        `from ${pages.get(start.page ?? "") ?? parts.get(start.shared ?? "") ?? "?"} ${start.trigger}: ${start.steps.map(({ name }) => name).join(" > ")}`,
    ),
    ...flow.targets.flatMap((target) => {
      const route = routes.get(target.route ?? "");
      return [
        `to ${target.path || "?"}${route ? ` = ${route.method} ${route.path}` : ""}${target.gap ? ` (${target.gap})` : ""}`,
        ...(route?.steps.map((one) => `  ${step(one)}`) ?? []),
        ...(route?.endings.map(
          (ending, at) =>
            `  ${ending.status ?? "?"} ${ending.messages.map((text) => JSON.stringify(text)).join(" | ")}${ending.more ? " +" : ""}: ${screen(target.screens[at] as ScreenFact)}`,
        ) ?? []),
        `  offline: ${screen(target.offline)}`,
      ];
    }),
  ];
}

export const allLines = (facts: FlowFacts): string[] =>
  facts.flows.flatMap((flow) => flowLines(facts, flow));
