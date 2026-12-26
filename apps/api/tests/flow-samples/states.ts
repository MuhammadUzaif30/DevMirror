import type { AppFact, FlowFacts, ProjectFact } from "../../src/scanner/facts.js";
import { appKey } from "../../src/scanner/keys.js";
import { browser, effect, screen, spot, Trace } from "./trace.js";

/** Projects that are not a complete MERN app, and the edges of the format. */

export const APEX_GYM_COMMIT = "0a71a6026d62bcf5e405b113232d3ac796317757";
export const AURELIA_COMMIT = "c66410f992eaf4df0c9d3dc38f1d9e74edf8ec9e";

const nothing = (project: ProjectFact): FlowFacts => ({
  ...new Trace(project.apps).facts({ project, forms: [] }),
});

/** Next.js: the reason is clear, everything else stays empty. */
export const aurelia = (): FlowFacts =>
  nothing({
    state: "unsupported",
    reasons: [{ code: "unsupported_framework", detail: "Next.js" }],
    evidence: [
      { technology: "Next.js", place: spot("package.json:53") },
      { technology: "React", place: spot("package.json:56") },
    ],
    apps: [],
  });

/** No JavaScript or TypeScript at all. */
export const empty = (): FlowFacts =>
  nothing({ state: "empty", reasons: [], evidence: [], apps: [] });

/** React with a Java backend: the login, up to the server. Only an excerpt of the project. */
export function apexGym(): FlowFacts {
  const web = appKey("frontend", "frontend");
  const app: AppFact = {
    key: web,
    kind: "frontend",
    name: "frontend",
    folder: "frontend",
    technologies: ["React"],
    supported: true,
    entry: spot("frontend/src/main.jsx:16-24"),
    list: spot("frontend/src/App.jsx:71-140"),
  };
  const server: AppFact = {
    key: appKey("backend", "backend"),
    kind: "backend",
    name: "backend",
    folder: "backend",
    technologies: ["Java", "Spring Boot"],
    supported: false,
    entry: null,
    list: null,
  };
  const trace = new Trace([server, app]);
  const login = "frontend/src/pages/LoginPage.jsx";
  const context = "frontend/src/context/AuthContext.jsx";
  const down = "Can't reach the server. Please check that the backend is running.";
  trace.page(web, "/login", "LoginPage", `${login}:21-307`);
  trace.flow(
    web,
    "POST",
    "login",
    `${context}:33`,
    ["identifier", "password"],
    [
      {
        page: "/login",
        trigger: "submit",
        place: `${login}:193`,
        steps: [
          browser("handleSubmit", `${login}:48-72`, `${login}:193`),
          browser("login", `${context}:32-49`, `${login}:54`),
        ],
      },
    ],
    ["/api/auth/login"],
    () => screen(),
    screen(
      effect("message", `${login}:63-68`, { text: down }),
      effect("update", `${login}:70`, { names: ["loading"] }),
    ),
    { gap: "unsupported_backend" },
  );
  trace.role("page", "shown_at", "/login", login);
  trace.role("shared", "on_every_page", "", context);

  return trace.facts({
    project: {
      state: "partial",
      reasons: [{ code: "unsupported_backend", detail: "Java" }],
      evidence: [
        { technology: "React", place: spot("frontend/package.json:16") },
        { technology: "React Router", place: spot("frontend/package.json:18") },
        { technology: "axios", place: spot("frontend/package.json:12") },
        { technology: "Spring Boot", place: spot("backend/pom.xml:8") },
      ],
      apps: trace.apps,
    },
    forms: [],
  });
}

/** `facts`, as if the limits had cut its lists. */
export function large(facts: FlowFacts): FlowFacts {
  return {
    ...facts,
    project: {
      ...facts.project,
      state: "partial",
      reasons: [
        { code: "limit_reached", detail: "code" },
        { code: "limit_reached", detail: "flows" },
      ],
    },
    pages: facts.pages.slice(0, 2),
    shared: [],
    routes: facts.routes.slice(3, 5),
    models: facts.models.slice(0, 1),
    flows: facts.flows.slice(1, 3),
    roles: facts.roles.slice(0, 3),
    forms: [],
    untraced: 412,
    totals: { pages: 240, routes: 1650, models: 96, flows: 2380, roles: 9120 },
  };
}
