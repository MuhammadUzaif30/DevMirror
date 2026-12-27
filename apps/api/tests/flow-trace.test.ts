import { describe, expect, it } from "vitest";
import { traceProject } from "../src/scanner/trace.js";
import { allLines, inputOf, traceApp, traceSources } from "./flow-code.js";

const page = (body: string, more = "") => `import { useEffect, useState } from "react";
import axios from "axios";
${more}
export default function App() {
${body}
}`;

const locks = (facts: ReturnType<typeof traceApp>) =>
  facts.pages.map(({ path, name, lock }) => `${path} ${name} ${lock.login} ${lock.role ?? "-"}`);

describe("a request from the page to the database and back", () => {
  const facts = traceApp(
    page(`  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [user, setUser] = useState(null);
  const send = async (event) => {
    event.preventDefault();
    try {
      const { data } = await axios.post("/api/login", { email });
      setUser(data.user);
    } catch (problem) {
      setError(problem.response?.data?.message ?? "No connection.");
    }
  };
  return (
    <form onSubmit={send}>
      <input value={email} onChange={(event) => setEmail(event.target.value)} />
      <p>{error}</p>
      <p>{user?.name}</p>
    </form>
  );`),
    `import express from "express";
import mongoose from "mongoose";
const User = mongoose.model("User", new mongoose.Schema({ email: String, name: String }));
const app = express();
app.use(express.json());
app.post("/api/login", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email is missing." });
  const user = await User.findOne({ email });
  if (!user) return res.status(401).json({ message: "Unknown email." });
  res.json({ user });
});
app.use((error, req, res, next) => {
  res.status(500).json({ message: "Something went wrong." });
});
app.listen(4000);`,
  );

  it("has every step, every ending and what the user then sees", () => {
    expect(facts.project.state).toBe("ready");
    expect(allLines(facts)).toEqual([
      "POST send {email}",
      "from / submit: App > send",
      "to /api/login = POST /api/login",
      "  controller ",
      "  database User.findOne",
      '  400 "Email is missing.": message "Email is missing."',
      '  401 "Unknown email.": message "Unknown email."',
      "  200 : update user",
      '  500 "Something went wrong.": message "Something went wrong."',
      '  offline: message "No connection."',
    ]);
  });

  it("names the parts of the project, with the lines that show it", () => {
    expect(
      facts.project.evidence.map(({ technology, place }) => `${technology} ${place?.[0]}`),
    ).toEqual([
      "React web/package.json",
      "React Router web/package.json",
      "axios web/package.json",
      "Express api/package.json",
      "Mongoose api/package.json",
    ]);
    expect(facts.project.apps.map(({ kind, folder, entry }) => [kind, folder, entry])).toEqual([
      ["backend", "api", ["api/server.js", 4, 4]],
      ["frontend", "web", ["web/src/main.jsx", 3, 3]],
    ]);
  });
});

describe("pages", () => {
  const ROUTER = `import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom";`;

  it("reads nested, index, lazy and guarded routes", () => {
    const facts = traceApp({
      "Home.jsx": "export default function Home() { return <h1>Home</h1>; }",
      "App.jsx": `import { lazy, useEffect, useState } from "react";
import axios from "axios";
${ROUTER}
const Home = lazy(() => import("./Home.jsx"));
const Login = () => <h1>Login</h1>;
const Users = () => <h1>Users</h1>;
const Profile = () => <h1>Profile</h1>;
const Layout = () => <main><Outlet /></main>;
function Guard({ role }) {
  const [user, setUser] = useState(null);
  const [isLoading, setLoading] = useState(true);
  useEffect(() => { axios.get("/api/me").then(({ data }) => { setUser(data); setLoading(false); }); }, []);
  if (isLoading) return <p>…</p>;
  if (!user) return <Navigate to="/login" />;
  if (role && user.role !== role) return <Navigate to="/" />;
  return <Outlet />;
}
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="login" element={<Login />} />
          <Route element={<Guard />}><Route path="profile" element={<Profile />} /></Route>
          <Route element={<Guard role="admin" />}><Route path="users/:id" element={<Users />} /></Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}`,
    });
    expect(locks(facts)).toEqual([
      "/ Home not_required -",
      "/login Login not_required -",
      "/profile Profile required -",
      "/users/:id Users required admin",
    ]);
  });

  it("does not take the role that is sent away for the one that may enter", () => {
    const facts = traceApp(`import { useContext, createContext, useEffect, useState } from "react";
import axios from "axios";
${ROUTER}
const Member = () => <h1>Member</h1>;
const Login = () => <h1>Login</h1>;
function Guard() {
  const [user, setUser] = useState(null);
  useEffect(() => { axios.get("/api/me").then(({ data }) => setUser(data)); }, []);
  if (!user) return <Navigate to="/login" />;
  if (user.role === "admin") return <Navigate to="/admin" />;
  return <Outlet />;
}
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<Guard />}><Route path="/member" element={<Member />} /></Route>
      </Routes>
    </BrowserRouter>
  );
}`);
    expect(locks(facts)).toEqual(["/login Login not_required -", "/member Member required -"]);
  });

  it("shows a part of every page as shared", () => {
    const facts = traceApp(`${ROUTER}
const Navbar = () => <nav>Menu</nav>;
const One = () => <h1>One</h1>;
const Two = () => <h1>Two</h1>;
export default function App() {
  return (
    <BrowserRouter>
      <Navbar />
      <Routes>
        <Route path="/" element={<One />} />
        <Route path="/two" element={<Two />} />
      </Routes>
    </BrowserRouter>
  );
}`);
    expect(facts.shared.map(({ name }) => name)).toEqual(["Navbar"]);
  });
});

describe("requests", () => {
  it("follows a client with a base address, helpers and a function that is given as children", () => {
    const facts = traceApp(
      {
        "client.js": `import axios from "axios";
const client = axios.create({ baseURL: "/api" });
export const remove = (kind, id) => client.delete(\`/\${kind}/\${id}\`);`,
        "App.jsx": page(
          `  const [items, setItems] = useState(null);
  useEffect(() => { fetch("/api/items").then((answer) => answer.json()).then(setItems); }, []);
  return (
    <Loaded value={items}>
      {(all) => all.map((item) => <button onClick={() => remove("items", item.id)}>x</button>)}
    </Loaded>
  );`,
          `import { remove } from "./client.js";
const Loaded = ({ value, children }) => (value ? children(value) : <p>Wait</p>);`,
        ),
      },
      `const express = require("express");
const items = express.Router();
items.get("/", (req, res) => res.json([]));
items.delete("/:id", (req, res) => res.status(204).end());
const app = express();
app.use("/api/items", items);
app.listen(1);`,
    );
    expect(allLines(facts).filter((line) => /^(GET|DELETE|from|to)/.test(line))).toEqual([
      "GET App {}",
      "from / load: App",
      "to /api/items = GET /api/items",
      "DELETE remove {}",
      "from / click: App > remove",
      "to /api/items/… = DELETE /api/items/:id",
    ]);
  });

  it("shows every route that a changing address can mean, and none as the answer", () => {
    const facts = traceApp(
      page(`  const [role, setRole] = useState("doctor");
  const send = () => axios.post(\`/api/\${role}/login\`, {});
  return <><button onClick={() => setRole("admin")}>Admin</button><button onClick={send}>Go</button></>;`),
      `import express from "express";
const app = express();
app.post("/api/doctor/login", (req, res) => res.json({}));
app.post("/api/admin/login", (req, res) => res.json({}));
app.listen(1);`,
    );
    const [flow] = facts.flows;
    expect(flow?.targets.map(({ path, gap }) => [path, gap]).sort()).toEqual([
      ["/api/admin/login", null],
      ["/api/doctor/login", null],
    ]);
  });

  it.each([
    ["no route", `axios.get("/api/nothing")`, "no_matching_route"],
    ["another server", `fetch("https://api.example.com/v1/rates")`, "outside_request"],
    ["an address from outside", `axios.get(window.somewhere)`, "path_unknown"],
  ])("says why it stops: %s", (_name, call, gap) => {
    const facts = traceApp(
      page(`  return <button onClick={() => ${call}}>Go</button>;`),
      `import express from "express";
const app = express();
app.get("/api/something", (req, res) => res.json({}));
app.listen(1);`,
    );
    expect(facts.flows.flatMap(({ targets }) => targets.map((target) => target.gap))).toEqual([
      gap,
    ]);
  });

  it("keeps a request that nothing starts, as a gap", () => {
    const facts = traceApp({
      "App.jsx": page("  return <p>Hello</p>;", `import "./unused.js";`),
      "unused.js": `import axios from "axios";
export const report = (id) => axios.post(\`/api/reports/\${id}\`);`,
    });
    expect(allLines(facts)).toEqual([
      "POST report {}",
      "to /api/reports/… (no_backend)",
      "  offline: screen_unknown",
    ]);
  });

  it("finds a form that only looks as if it sent something", () => {
    const facts = traceApp(
      page(`  const [isSent, setSent] = useState(false);
  const send = (event) => { event.preventDefault(); setSent(true); };
  if (isSent) return <p>Thank you, your message was sent.</p>;
  return <form onSubmit={send}><button>Send</button></form>;`),
    );
    expect(facts.forms.map(({ name, place }) => [name, place[0]])).toEqual([
      ["App", "web/src/App.jsx"],
    ]);
  });
});

describe("the server", () => {
  const server = (code: string) =>
    traceSources({
      "package.json": JSON.stringify({ dependencies: { express: "5", mongoose: "8" } }),
      "backend/index.js": code,
    });

  it("follows chained routers, checks in their order, and errors that are thrown", () => {
    const { routes, models } = server(`import express, { Router } from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const Order = mongoose.model("Order", new mongoose.Schema({ owner: String, state: String }));
const requireRole = (role) => (req, res, next) => {
  try {
    const session = jwt.verify(req.headers.authorization, process.env.SECRET);
    if (session.role !== role) throw new HttpError(403, "Not for you.");
    req.user = session;
    next();
  } catch (error) { next(error); }
};
async function closeOrder(id) {
  const order = await Order.findById(id);
  if (!order) throw new HttpError(404, "There is no such order.");
  order.state = "closed";
  await order.save();
}
const close = async (req, res) => { await closeOrder(req.params.id); res.json({ message: "Closed." }); };
const orders = Router().use(requireRole("seller")).post("/:id/close", close);
const app = express();
app.use("/orders", orders);
app.get("/health", (req, res) => res.send("ok"));
app.use((error, req, res, next) => res.status(error.status ?? 500).json({ message: error.status ? error.message : "Oops." }));
app.listen(1);`);
    expect(routes.map(({ method, path, purpose }) => [method, path, purpose])).toEqual([
      ["POST", "/orders/:id/close", "api"],
      ["GET", "/health", "health"],
    ]);
    const [route] = routes;
    expect(route?.lock).toMatchObject({ login: "required", role: "seller" });
    expect(route?.steps.map(({ kind, name, depth }) => `${depth} ${kind} ${name}`)).toEqual([
      "0 check requireRole",
      "1 library jwt.verify",
      "0 controller close",
      "1 service closeOrder",
      "2 database Order.findById",
      "2 database Order.save",
    ]);
    expect(
      route?.endings.map(({ status, messages }) => `${status} ${messages.join("|")}`).sort(),
    ).toEqual(["200 Closed.", "403 Not for you.", "404 There is no such order.", "500 Oops."]);
    expect(models.map(({ name, fields }) => [name, fields])).toEqual([
      ["Order", ["owner", "state"]],
    ]);
  });

  it("does not call the role that is refused the one that is needed", () => {
    const { routes } = server(`import express from "express";
import jwt from "jsonwebtoken";
const notBlocked = (req, res, next) => {
  const user = jwt.verify(req.headers.authorization, "x");
  if (user.role === "guest") return res.status(403).json({ message: "Please register." });
  next();
};
const app = express();
app.get("/a", notBlocked, (req, res) => res.json({}));
app.listen(1);`);
    expect(routes[0]?.lock.role).toBeNull();
  });
});

describe("projects that are not MERN", () => {
  it("says which framework is not supported", () => {
    const facts = traceSources({
      "package.json": `{\n  "dependencies": {\n    "next": "16",\n    "react": "19"\n  }\n}`,
      "app/page.tsx": "export default function Page() { return <h1>Hi</h1>; }",
    });
    expect(facts.project).toEqual({
      state: "unsupported",
      reasons: [{ code: "unsupported_framework", detail: "Next.js" }],
      evidence: [
        { technology: "Next.js", place: ["package.json", 3, 3] },
        { technology: "React", place: ["package.json", 4, 4] },
      ],
      apps: [],
    });
    expect(facts.flows).toEqual([]);
  });

  it("stops at a server in another language", () => {
    const facts = traceSources({
      "web/package.json": JSON.stringify({ dependencies: { react: "19", "react-dom": "19" } }),
      "web/src/main.jsx": `import { createRoot } from "react-dom/client";
const App = () => <button onClick={() => fetch("/api/x")}>Go</button>;
createRoot(document.body).render(<App />);`,
      "server/pom.xml": "<project>\n<artifactId>spring-boot-starter</artifactId>\n</project>",
    });
    expect(facts.project.state).toBe("partial");
    expect(facts.project.reasons).toEqual([{ code: "unsupported_backend", detail: "Java" }]);
    expect(facts.project.apps.map(({ technologies }) => technologies)).toEqual([
      ["Java", "Spring Boot"],
      ["React"],
    ]);
    expect(facts.flows[0]?.targets).toMatchObject([{ path: "/api/x", gap: "unsupported_backend" }]);
  });

  it("has nothing to say about a repository without code", () => {
    expect(traceSources({ "README.md": "Hello" }).project.state).toBe("empty");
    expect(traceSources({ "index.js": "console.log(1)" }).project).toEqual({
      state: "unsupported",
      reasons: [],
      evidence: [],
      apps: [],
    });
  });
});

describe("roles and uses", () => {
  const facts = traceSources({
    "web/package.json": JSON.stringify({ dependencies: { react: "19", "react-dom": "19" } }),
    "web/vite.config.js": `import path from "node:path";
import { defineConfig } from "vite";
export default defineConfig(({ mode }) => ({ resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } } }));`,
    "web/src/main.jsx": `import { createRoot } from "react-dom/client";
import Home from "@/Home";
createRoot(document.body).render(<Home />);`,
    "web/src/Home.jsx": `import { useItems } from "@/useItems";
import { label } from "./label";
import Card from "./Card";
export default function Home() { return <Card>{label(useItems().length)}</Card>; }`,
    "web/src/Card.jsx":
      "export default function Card({ children }) { return <div>{children}</div>; }",
    "web/src/useItems.js": `export function useItems() { return []; }`,
    "web/src/label.js": "export const label = (count) => `${count} items`;",
    "web/src/label.test.js": `import { label } from "./label";`,
    "web/src/old.js": "export const old = 1;",
  });

  it("gives each file a role and the reason for it", () => {
    expect(
      facts.roles.map(({ path, role, reason }) => `${path.slice(4)} ${role} ${reason}`),
    ).toEqual([
      "src/Card.jsx other component",
      "src/Home.jsx page shown_at",
      "src/label.js other helper",
      "src/label.test.js test test_name",
      "src/main.jsx other starts_app",
      "src/old.js other not_reached",
      "src/useItems.js other hook",
      "vite.config.js other settings",
    ]);
  });

  it("knows which function uses which", () => {
    const uses = facts.uses.map(({ from, to }) => `${from.join("#")} > ${to.join("#")}`);
    expect(uses).toContain("web/src/Home.jsx#Home > web/src/useItems.js#useItems");
    expect(uses).toContain("web/src/Home.jsx#Home > web/src/label.js#label");
    expect(uses).toContain("web/src/main.jsx# > web/src/Home.jsx#Home");
  });

  it("never says that there is nothing when not everything was read", () => {
    const input = inputOf({ "a.js": "export const a = 1;" });
    const reasons = [{ code: "limit_reached", detail: "code" }];
    expect(traceProject(input).project).toMatchObject({ state: "unsupported", reasons: [] });
    for (const short of [{ isCut: true }, { isLate: () => true }]) {
      expect(traceProject({ ...input, ...short }).project).toMatchObject({
        state: "partial",
        reasons,
      });
    }
  });
});
