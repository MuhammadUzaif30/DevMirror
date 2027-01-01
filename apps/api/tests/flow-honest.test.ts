import { describe, expect, it } from "vitest";
import { codeOfFlow, withinBytes } from "../src/flows/change.js";
import { MAX_PERSONAL_ITEMS, parsePersonalization } from "../src/flows/personal.js";
import { presentLooseEnds, startHere } from "../src/flows/present.js";
import { outlineOfFlow, outlineOfRoute } from "../src/flows/store.js";
import { FACT_LIMITS, FactCollector } from "../src/scanner/factcheck.js";
import type { FlowFacts } from "../src/scanner/facts.js";
import { isRoleName } from "../src/scanner/texts.js";
import { linesOf } from "./flow-files.js";
import { medislot } from "./flow-samples/medislot.js";
import { allLines, traceApp, traceSources } from "./flow-code.js";

/** What cannot be known is said to be unknown, and only what may leave the scanner does. */

const routesOf = (code: string, more: Record<string, string> = {}) =>
  traceSources({
    "package.json": JSON.stringify({ dependencies: { express: "5", mongoose: "8" } }),
    "index.js": `import express from "express";
const app = express();
${code}
app.listen(1);`,
    ...more,
  }).routes;

const lockOf = (code: string) => routesOf(code)[0]?.lock;

describe("who may use a route", () => {
  it.each([
    [`req.headers["x-key"] !== "s3cret pass 99"`],
    [`req.headers["x-key"] !== KEY`],
    [`req.headers["x-country"] !== "DE"`],
    [`req.body.version !== "v2"`],
  ])("does not take a compared text for a role: %s", (condition) => {
    const code = `const KEY = "hunter2-prod";
const guard = (req, res, next) => { if (${condition}) return res.status(403).end(); next(); };
app.get("/x", guard, (req, res) => { res.json({}); });`;
    expect(lockOf(code)?.role).toBeNull();
    expect(JSON.stringify(routesOf(code))).not.toMatch(/s3cret|hunter2|"DE"|"v2"/);
  });

  it("knows a role by the field it is compared with", () => {
    const guard = (text: string) => `import jwt from "jsonwebtoken";
const guard = (req, res, next) => {
  const user = jwt.verify(req.headers.authorization, process.env.KEY);
  if (user.role !== ${JSON.stringify(text)}) return res.status(403).end();
  next();
};
app.get("/x", guard, (req, res) => { res.json({}); });`;
    expect(lockOf(guard("admin"))).toMatchObject({ login: "required", role: "admin" });
    expect(lockOf(guard("sk_live_abcdefgh12345678"))?.role).toBeNull();
  });

  it.each([
    // The text is compared with a key, not with the role that finds it.
    [`keys[req.user.role] !== "swordfish"`, null],
    [`check(req.user.role, req.body.code) !== "approved"`, null],
    // What is sent does not say who sends it.
    [`req.body.type !== "invoice"`, null],
    [`req.query.role !== "secretword"`, null],
    [`req.body.user.type !== "swordfish"`, null],
    [`!["swordfish"].includes(req.body.a.type)`, null],
    [`req.body.items[0].type !== "invoice"`, null],
    [`req.params.type !== "invoice"`, null],
    [`req.headers.type !== "swordfish"`, null],
    [`req.headers["type"] !== "swordfish"`, null],
    [`req.cookies.role !== "swordfish"`, null],
    [`req.file.type !== "invoice"`, null],
    [`!req.user.isRefunded`, null],
    [`!req.user.isOwner`, null],
    [`!req.user.isAuthor`, null],
    [`req.user?.role?.toLowerCase() !== "admin"`, "admin"],
    [`(req.user.role || "guest") !== "admin"`, "admin"],
    [`req.user["role"] !== "admin"`, "admin"],
    [`req.user.type !== "seller"`, "seller"],
    [`!["admin", "owner"].includes(req.user.role)`, "admin or owner"],
    [`!req.user.isAdmin`, "admin"],
  ])("takes a role only from a field of the user: %s", (condition, role) => {
    const lock = lockOf(`import { keys, check, sessions } from "./unknown.js";
const guard = (req, res, next) => {
  req.user = sessions.get(req.headers.authorization);
  if (${condition}) return res.status(403).end();
  next();
};
app.get("/x", guard, (req, res) => { res.json({}); });`);
    expect(lock?.role).toBe(role);
  });

  it("accepts only names as roles", () => {
    for (const name of ["admin", "super-admin", "Clinic Manager", "level2"]) {
      expect(isRoleName(name), name).toBe(true);
    }
    for (const name of [
      "",
      "a b c d e",
      "x".repeat(41),
      "a: b",
      "9",
      "ghp_abcdefghijkl",
      5,
      null,
    ]) {
      expect(isRoleName(name), String(name)).toBe(false);
    }
  });

  it.each([
    ["a package", `import { auth } from "express-oauth2-jwt-bearer";`, "auth({})"],
    ["a package without a call", `import { guard } from "company-guards";`, "guard"],
    ["a file that is not there", `import { guard } from "./missing.js";`, "guard"],
  ])("is unknown behind %s, and the check is shown", (_, line, check) => {
    const [route] = routesOf(`${line}
app.get("/x", ${check}, (req, res) => {
  if (!req.user) return res.status(401).json({ message: "Log in." });
  res.json({ message: "Here." });
});`);
    expect(route?.lock.login).not.toBe("not_required");
    expect(route?.steps[0]).toMatchObject({ kind: "check", gap: "check_unknown" });
    expect(route?.steps[0]?.name).not.toBe("");
    // The check can have left a user in the request.
    expect(route?.endings.map(({ status }) => status).sort()).toEqual([200, 401]);
  });

  it("is unknown behind a check for the whole server", () => {
    const routes = (line: string) =>
      routesOf(`${line}
app.get("/x", (req, res) => { res.json({}); });`)[0]?.lock.login;
    expect(routes(`import { auth } from "some-login"; app.use(auth());`)).toBe("unknown");
    expect(routes(`import { auth } from "./missing.js"; app.use(auth);`)).toBe("unknown");
    expect(routes(`import cors from "cors"; app.use(cors());`)).toBe("not_required");
    expect(routes(`import passport from "passport"; app.use(passport.initialize());`)).toBe(
      "not_required",
    );
  });

  it("is seen when the controller looks itself", () => {
    const route = (body: string) => lockOf(`app.get("/x", (req, res) => { ${body} });`)?.login;
    expect(route(`if (!req.session.user) return res.status(401).end(); res.json({});`)).toBe(
      "required",
    );
    // Nobody looks at the token: any text will do.
    const token = `const { authorization } = req.headers; if (!authorization) return res.status(401).end();`;
    expect(route(`${token} res.json({});`)).toBe("unknown");
    const looked = lockOf(`import { sessions } from "./unknown.js";
app.get("/x", (req, res) => { ${token}
  if (!sessions.get(authorization)) return res.status(401).end();
  res.json({});
});`);
    expect(looked?.login).toBe("required");
    // Only for some of the entries.
    expect(
      route(
        `if (req.query.hidden) { if (!req.session.user) return res.status(401).end(); } res.json({});`,
      ),
    ).toBe("unknown");
    // A wrong password is not a missing login.
    expect(
      route(`if (req.body.password !== "x") return res.status(401).end(); res.json({});`),
    ).toBe("not_required");
  });
});

describe("which route answers", () => {
  const loose = (facts: FlowFacts) =>
    presentLooseEnds(
      { ...facts, routes: facts.routes.map(outlineOfRoute), flows: facts.flows.map(outlineOfFlow) },
      () => "1",
    ).map(({ kind }) => kind);

  const traced = (path: string, routes: string[]) =>
    traceApp(
      `import axios from "axios";
import { useParams } from "react-router-dom";
export default function App() {
  const { id } = useParams();
  return <button onClick={() => axios.get(${path})}>x</button>;
}`,
      `import express from "express";
const app = express();
${routes.map((one) => `app.get(${JSON.stringify(one)}, (req, res) => { res.json({}); });`).join("\n")}
app.listen(4000);`,
    );

  const targets = (path: string, routes: string[]) =>
    traced(path, routes).flows[0]?.targets.map(
      ({ route, certain }) => `${route === null ? "none" : "route"}${certain ? "" : " possibly"}`,
    );

  it("is open if a value can also be the name of another route", () => {
    const routes = ["/api/orders/mine", "/api/orders/all", "/api/orders/:id"];
    expect(targets("`/api/orders/${id}`", routes)).toEqual(Array(3).fill("route possibly"));
    // Whatever comes after the one that fits for sure is never asked.
    expect(targets("`/api/orders/${id}`", [...routes].reverse())).toEqual(["route"]);
    expect(targets(`"/api/orders/7"`, routes)).toEqual(["route"]);
  });

  it.each(["/api/users/:id(\\d+)", "/api/users/:name.pdf", "/api/users/:from-:to"])(
    "is not certain for %s, which takes some values only",
    (route) => {
      expect(targets(`"/api/users/me"`, [route, "/api/users/me"])).toEqual([
        "route possibly",
        "route possibly",
      ]);
    },
  );

  it.each([
    // `${id}` could be "user" as well, and then nothing here answers.
    ["a changing part, a fixed name", "`/${id}/login`", "/admin/login"],
    ["a changing part of a name", "`/api/${id}-report`", "/api/sales-report"],
    ["a route that takes some values only", `"/api/users/me"`, "/api/users/:id(\\d+)"],
    ["a server with another name", `"https://api.example.com/v1/login"`, "/v1/login"],
  ])("is only possible for the one route that is left: %s", (_what, path, route) => {
    expect(targets(path, [route])).toEqual(["route possibly"]);
  });

  it.each([
    ["the same address", `"/admin/login"`, "/admin/login"],
    ["a parameter takes every value", "`/api/orders/${id}`", "/api/orders/:id"],
    ["this machine", `"http://localhost:4000/admin/login"`, "/admin/login"],
    [
      "a setting before the whole path",
      "`${import.meta.env.VITE_API}/admin/login`",
      "/admin/login",
    ],
  ])("is certain if the address surely matches: %s", (_what, path, route) => {
    expect(targets(path, [route, "/user/login"])).toEqual(["route"]);
  });

  it("is only possible for each of several addresses", () => {
    const path = `id ? "/admin/login" : "/user/login"`;
    expect(targets(path, ["/admin/login", "/user/login"])).toEqual([
      "route possibly",
      "route possibly",
    ]);
  });

  it("names every route that can be meant if the beginning is not known", () => {
    const path = "`${id}/login`";
    const both = ["route possibly", "route possibly"];
    expect(targets(path, ["/login", "/admin/login"])).toEqual(both);
    expect(targets(path, ["/user/login", "/admin/login"])).toEqual(both);
    expect(targets(path, ["/admin/login"])).toEqual(["route possibly"]);
    expect(targets(path, ["/admin/logout"])).toEqual(["none possibly"]);
    // The end of this one is a value, not the word "login".
    const setting = "`${import.meta.env.VITE_API}/login`";
    expect(targets(setting, ["/login", "/login/:id"])).toEqual(["route"]);
    expect(targets(setting, ["/login/:id"])).toEqual(["none possibly"]);
    // Both the beginning and a part of the end are open.
    const open = "`${import.meta.env.VITE_API}/${id}/login`";
    expect(targets(open, ["/api/admin/login", "/api/user/login"])).toEqual(both);
  });

  it("compares both ends of a part that is put together", () => {
    expect(targets("`/api/${id}-report`", ["/api/sales-list"])).toEqual(["none"]);
    expect(targets("`/api/Sales-${id}`", ["/api/sales-report"])).toEqual(["route possibly"]);
  });

  it("does not take the first route if the method is not known", () => {
    const flows = (method: string, routes: string) =>
      traceApp(
        `import { useParams } from "react-router-dom";
export default function App() {
  const { id } = useParams();
  return <button onClick={() => fetch("/api/x", { method: ${method} })}>x</button>;
}`,
        `import express from "express";
const app = express();
${routes}
app.listen(4000);`,
      );
    const each = ["get", "post", "put"]
      .map((name) => `app.${name}("/api/x", (req, res) => { res.json({}); });`)
      .join("\n");
    for (const method of [`id ? "PUT" : "POST"`, "id"]) {
      const facts = flows(method, each);
      expect(facts.flows[0]?.targets.map(({ certain }) => certain)).toEqual([false, false, false]);
      expect(loose(facts)).toEqual([]);
    }
    const all = flows("id", `app.all("/api/x", (req, res) => { res.json({}); });`);
    expect(all.flows[0]?.targets).toMatchObject([{ certain: true }]);
  });

  it("lists no route that Express never reaches", () => {
    const setting = "`${import.meta.env.VITE_API}/users/me`";
    expect(targets(setting, ["/api/users/me", "/api/users/:id"])).toEqual(["route possibly"]);
    const one = "`${import.meta.env.VITE_API}/users/${id}`";
    expect(targets(one, ["/api/users/:id", "/api/users/me"])).toEqual(["route possibly"]);
    expect(targets(one, ["/api/users/me", "/api/users/:id"])).toHaveLength(2);
    // Two beginnings are two addresses.
    expect(targets(setting, ["/api/users/me", "/v1/users/me"])).toHaveLength(2);
    // The address as it is written fits: a value that happens to be "stats" is no reason to doubt.
    expect(targets(one, ["/users/:id", "/admin/users/stats"])).toEqual(["route"]);
  });

  it.each([
    ["with their own packages", "users/server.js", "orders/server.js"],
    ["in one package", "api/users.js", "api/orders.js"],
  ])("does not choose between two servers with the same route, %s", (_what, first, second) => {
    const server = (port: number) => `import express from "express";
const app = express();
app.get("/api/list", (req, res) => { res.json({}); });
app.listen(${port});`;
    const facts = traceSources({
      "web/package.json": JSON.stringify({
        dependencies: { react: "19", "react-dom": "19", axios: "1" },
      }),
      "web/src/main.jsx": `import { createRoot } from "react-dom/client";
import axios from "axios";
const App = () => <button onClick={() => axios.get("http://localhost:5001/api/list")}>x</button>;
createRoot(document.getElementById("root")).render(<App />);`,
      [first.replace(/[^/]+$/, "package.json")]: JSON.stringify({ dependencies: { express: "5" } }),
      [first]: server(5001),
      [second.replace(/[^/]+$/, "package.json")]: JSON.stringify({
        dependencies: { express: "5" },
      }),
      [second]: server(5002),
    });
    expect(facts.flows[0]?.targets.map(({ certain }) => certain)).toEqual([false, false]);
    expect(loose(facts)).toEqual([]);
  });

  it("says that there are more routes than it lists", () => {
    const names = Array.from({ length: 12 }, (_, at) => `r${at}`);
    for (const [path, routes] of [
      ["`${import.meta.env.VITE_API}/list`", names.map((name) => `/api/${name}/list`)],
      ["`/api/${id}`", names.map((name) => `/api/${name}`)],
    ] as const) {
      const facts = traced(path, [...routes]);
      const all = facts.flows[0]?.targets ?? [];
      expect(all).toHaveLength(FACT_LIMITS.targets);
      expect(all.at(-1)).toMatchObject({ route: null, gap: "limit_reached", certain: false });
      expect(loose(facts)).toEqual([]);
    }
  });

  it("does not let a route that only can answer decide what to read first", () => {
    const project = traceApp(
      `import axios from "axios";
export default function App() {
  const go = () => axios.get(\`\${import.meta.env.VITE_API}/login\`);
  return <button onClick={go}>x</button>;
}`,
      {
        "server.js": `import express from "express";
import { admin } from "./admin.js";
const app = express();
app.get("/admin/login", admin);
app.listen(1);`,
        "admin.js": `export const admin = (req, res) => { res.json({}); };`,
      },
    );
    const facts = { ...project, flows: project.flows.map(outlineOfFlow) };
    expect(project.flows[0]?.targets).toMatchObject([{ certain: false }]);
    expect(startHere(facts, () => "1").map(({ role }) => role)).not.toContain("controller");
  });
});

describe("texts that are put together", () => {
  it.each([
    [`"key ".concat(KEY)`],
    [`["key", KEY].join(" ")`],
    [`"key X".replace("X", KEY)`],
    [`"key X".replaceAll("X", KEY)`],
    ["`key ${KEY}`.split('y ')[1]"],
    ["`key ${KEY}`.slice(4)"],
    [`"key " + KEY`],
    ["`key ${KEY}`"],
    [`("key " + KEY).toLowerCase()`],
  ])("do not show what is inserted: %s", (text) => {
    const facts = traceApp(
      `import axios from "axios";
import toast from "react-hot-toast";
export default function App() {
  const KEY = "Topsecret";
  const go = async () => { try { await axios.post("/api/x"); } catch { toast.error(${text}); } };
  return <button onClick={go}>x</button>;
}`,
      `import express from "express";
const KEY = "Topsecret";
const app = express();
app.post("/api/x", (req, res) => { res.status(400).json({ message: ${text} }); });
app.listen(4000);`,
    );
    expect(JSON.stringify(facts)).not.toMatch(/topsecret/i);
    expect(allLines(facts).join("\n")).toContain("400");
  });
});

describe("texts that a page shows by itself", () => {
  const shown = (text: string) => {
    const facts = traceApp(
      `import axios from "axios";
import toast from "react-hot-toast";
export default function App() {
  const go = async () => {
    try { await axios.post("/api/x"); toast.success("All done"); }
    catch { toast.error(${JSON.stringify(text)}); }
  };
  return <button onClick={go}>x</button>;
}`,
      `import express from "express";
const app = express();
app.post("/api/x", (req, res) => { res.status(req.body.a ? 200 : 400).json({}); });
app.listen(4000);`,
    );
    const target = facts.flows[0]?.targets[0];
    const texts = (screen: { effects: { kind: string; text: string | null }[] } | undefined) =>
      screen?.effects.filter(({ kind }) => kind === "message").map((one) => one.text);
    const answers = facts.routes[0]?.endings.map(({ ok }) => ok) ?? [];
    return {
      facts: JSON.stringify(facts),
      refused: texts(target?.screens[answers.indexOf(false)]),
      offline: texts(target?.offline),
      worked: texts(target?.screens[answers.indexOf(true)]),
    };
  };

  it("are kept if a traced request fails, and only then", () => {
    const { facts, ...screens } = shown("Login failed");
    expect(screens).toEqual({
      refused: ["Login failed"],
      offline: ["Login failed"],
      worked: [null],
    });
    expect(facts).not.toContain("All done");
  });

  it.each([
    ["looks like a key", "Use sk_live_abcdefgh12345678"],
    ["is the address of a database", "Lost mongodb://db.example.com/app"],
    ["has a password in it", "Try password=hunter2-prod"],
    ["is longer than an answer may be", "x ".repeat(100) + "x"],
    ["cannot be printed", "Login \u202efailed"],
  ])("do not leave the scanner if the text %s", (_why, text) => {
    const { facts, refused, offline } = shown(text);
    expect({ refused, offline }).toEqual({ refused: [null], offline: [null] });
    expect(facts).not.toContain(text.slice(0, 12));
  });

  it("may have 200 characters", () => {
    const text = `${"x ".repeat(99)}xx`;
    expect(shown(text).refused).toEqual([text]);
  });
});

describe("sizes", () => {
  it("keep the code of a flow inside of its row", () => {
    const long = (at: number) => `src/${String(at).padStart(4, "0")}${"p".repeat(900)}.js`;
    const step = (at: number) => ({
      kind: "service" as const,
      name: "n".repeat(100),
      place: [long(at), 1, 1] as [string, number, number],
      at: null,
      depth: 1,
      sometimes: false,
      fields: [],
      gap: null,
    });
    const routes = new Map(
      Array.from({ length: FACT_LIMITS.targets }, (_, nth) => [
        `r${nth}`,
        {
          steps: Array.from({ length: FACT_LIMITS.steps }, (_, at) => step(nth * 1000 + at)),
          endings: [],
          place: [long(nth), 1, 1] as [string, number, number],
        },
      ]),
    );
    const { code } = codeOfFlow(
      {
        key: "f",
        name: "go",
        method: "GET",
        place: ["src/a.js", 1, 1],
        starts: [],
        targets: [...routes.keys()].map((route) => ({
          route,
          path: "/x",
          gap: null,
          certain: false,
          screens: [],
          offline: { effects: [], gap: null },
        })),
      },
      routes,
      new Map(),
    );
    expect(JSON.stringify(code).length).toBeGreaterThan(400_000);
    const kept = withinBytes(code, 60_000);
    expect(kept.length).toBeGreaterThan(10);
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(60_002);
    expect(kept[0]).toEqual(code[0]);
  });

  it("refuse one fact that is larger than a row may be", () => {
    const facts = medislot();
    const lines = linesOf(facts);
    const add = (length: number) => {
      const collector = new FactCollector(lines);
      expect(collector.add("project", [facts.project])).toBe(true);
      const route = structuredClone(facts.routes[0]!);
      const names = Array.from({ length }, (_, at) => `${String(at).padStart(3, "0")}-`.repeat(24));
      route.steps = Array.from({ length: FACT_LIMITS.steps }, () => ({
        ...route.steps[0]!,
        fields: names,
      }));
      return [collector.add("routes", [route]), JSON.stringify(route).length] as const;
    };
    // Every list and every name is inside of its own limit.
    const [isSmall, small] = add(2);
    const [isLarge, large] = add(FACT_LIMITS.fields);
    expect([isSmall, small < 200_000]).toEqual([true, true]);
    expect([isLarge, large > 200_000]).toEqual([false, true]);
  });

  it("round positions, so that no number is long when it is stored", () => {
    const item = (path: string) => ({
      path,
      role: "page",
      position: { x: 5e-324, y: -1.005e-7 },
      size: { width: 100.123456789, height: 200 },
      color: null,
      hidden: false,
      note: "",
    });
    const parsed = parsePersonalization({
      version: 0,
      items: Array.from({ length: MAX_PERSONAL_ITEMS }, (_, at) => item(`src/${at}.js`)),
    });
    expect(parsed?.items[0]).toMatchObject({
      position: { x: 0, y: 0 },
      size: { width: 100.12, height: 200 },
    });
    expect(Object.is(parsed?.items[0]?.position?.y, 0)).toBe(true);
  });
});
