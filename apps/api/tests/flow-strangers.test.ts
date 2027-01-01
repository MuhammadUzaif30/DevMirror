import { describe, expect, it } from "vitest";
import { traceApp } from "./flow-code.js";

/** What was wrong or missing in the projects of other people, as the smallest code that shows it. */

const PAGE = "export default function App() { return <p>Hi</p>; }";

/** Addresses of a page, and the routes that they are said to reach. */
const reach = (calls: string[], routes: string[]) => {
  const facts = traceApp(
    `import axios from "axios";
import { useParams } from "react-router-dom";
const API = import.meta.env.VITE_API;
const PRODUCTS = "/api/products";
export default function App() {
  const { id } = useParams();
  return <div>${calls.map((call, at) => `<button onClick={() => axios.${call}}>b${at}</button>`).join("")}</div>;
}`,
    `import express from "express";
const app = express();
${routes
  .map((route) => {
    const [method, path] = route.split(" ");
    return `app.${method}("${path}", (req, res) => { res.json({}); });`;
  })
  .join("\n")}
app.listen(4000);`,
  );
  const paths = new Map(facts.routes.map(({ key, path }) => [key, path]));
  return facts.flows.map(({ targets }) =>
    targets.map(({ route, certain }) => `${paths.get(route ?? "") ?? "none"}${certain ? "" : "?"}`),
  );
};

describe("a value that is a whole part of an address", () => {
  const BESIDE = [
    "get /api/products/allproducts",
    "get /api/products/top",
    "get /api/products/new",
  ];
  const value = "get(`${PRODUCTS}/${id}`)";

  it("belongs to the route with a parameter there, wherever it stands", () => {
    const one = "get /api/products/:id";
    expect(reach([value], [...BESIDE, one])).toEqual([["/api/products/:id"]]);
    expect(reach([value], [one, ...BESIDE])).toEqual([["/api/products/:id"]]);
  });

  it("is only possible if nothing but fixed names fits", () => {
    expect(reach([value], BESIDE)).toEqual([
      ["/api/products/allproducts?", "/api/products/top?", "/api/products/new?"],
    ]);
  });

  it("is the fixed name if the code says which one it is", () => {
    const routes = [...BESIDE, "get /api/products/:id"];
    expect(reach(["get(`${PRODUCTS}/top`)"], routes)).toEqual([["/api/products/top"]]);
    expect(reach(['get(`${PRODUCTS}/${id ? "top" : "new"}`)'], routes)).toEqual([
      ["/api/products/top?", "/api/products/new?"],
    ]);
  });

  it("keeps the order of Express: an earlier parameter answers for the name behind it", () => {
    const routes = ["get /api/products/:id", "get /api/products/top"];
    expect(reach(["get(`${PRODUCTS}/top`)"], routes)).toEqual([["/api/products/:id"]]);
  });

  it("takes a parameter at one place as a reason for that place only", () => {
    expect(
      reach(["get(`/a/${id}/${id}`)"], ["get /a/top/x", "get /a/:id/reviews", "get /a/:id/:y"]),
    ).toEqual([["/a/:id/:y"]]);
    const open = reach(["get(`/a/${id}/${id}`)"], ["get /a/:id/reviews", "get /a/top/:y"]);
    expect(open[0]).toHaveLength(2);
    expect(open[0]?.every((one) => one.endsWith("?"))).toBe(true);
  });
});

describe("a setting at the beginning of an address", () => {
  const ROUTES = ["get /api/users", "get /api/users/me", "get /api/orders/:id"];

  it("is learned from the requests that it explains", () => {
    expect(
      reach(
        ["get(`${API}/users`)", "get(`${API}/users/me`)", "get(`${API}/orders/${id}`)"],
        ROUTES,
      ),
    ).toEqual([["/api/users"], ["/api/users/me"], ["/api/orders/:id"]]);
  });

  it("is not learned if two beginnings explain the same", () => {
    const both = ["get /v1/users", "get /v1/orders", "get /v2/users", "get /v2/orders"];
    for (const all of reach(["get(`${API}/users`)", "get(`${API}/orders`)"], both)) {
      expect(all.every((one) => one.endsWith("?"))).toBe(true);
    }
  });

  it("is one route, not two, if the code has an address for when it is missing", () => {
    const other = 'get(`${API || "http://localhost:4000/api"}/users`)';
    expect(reach([other], ROUTES)).toEqual([["/api/users"]]);
  });
});

const SERVER = (code: string) => `import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import handler from "express-async-handler";
import formidable from "express-formidable";
import unknown from "some-package-that-nobody-knows";
const { Schema } = mongoose;
const User = mongoose.model("User", new Schema({ name: String, isAdmin: Boolean }));
const Job = mongoose.model("Job", new Schema({ title: String, owner: { type: Schema.Types.ObjectId, ref: "User" } }));
const Order = mongoose.model("Order", new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User" },
  jobs: [{ type: Schema.Types.ObjectId, ref: "Job" }],
  lines: [{ job: { type: Schema.Types.ObjectId, ref: "Job" } }],
  note: String,
}));
const app = express();
app.use(express.json());
const wrap = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch((error) => {
    res.status(500).json({ message: error.message });
  });
};
const wrapTry = (fn) => async (req, res, next) => {
  try { await fn(req, res, next); } catch (error) { res.status(500).json({ message: error.message }); }
};
const plain = (fn) => fn;
${code}
app.listen(4000);`;

const routeOf = (code: string) => {
  const [route] = traceApp(PAGE, SERVER(code)).routes;
  if (!route) throw new Error("no route");
  return route;
};
const answersOf = (code: string) =>
  routeOf(code).endings.map(({ status, messages }) => `${status} ${messages.join("|")}`.trim());

const CHECK = (by: string) => `const check = ${by}(async (req, res, next) => {
  const token = req.cookies.jwt;
  if (token) {
    try {
      const { id } = jwt.verify(token, process.env.KEY);
      req.user = await User.findById(id);
      next();
    } catch (error) {
      res.status(401);
      throw new Error("Not authorized, token failed.");
    }
  } else {
    res.status(401);
    throw new Error("Not authorized, no token.");
  }
});
const show = (req, res) => { res.json({}); };`;

describe("a wrapper for errors that the project has written itself", () => {
  it.each(["wrap", "wrapTry"])("shows the login behind %s, with both messages", (by) => {
    const code = `${CHECK(by)} app.get("/orders", check, show);`;
    expect(routeOf(code).lock).toMatchObject({ login: "required", role: null });
    expect(answersOf(code)).toEqual(
      expect.arrayContaining([
        "500 Not authorized, no token.",
        "500 Not authorized, token failed.",
      ]),
    );
  });

  it("does not take every error of a check for a login", () => {
    const code = `const check = wrap(async (req, res, next) => {
  if (process.env.CLOSED) throw new Error("Closed today.");
  next();
});
app.get("/orders", check, (req, res) => { res.json({}); });`;
    expect(routeOf(code).lock.login).toBe("not_required");
  });

  it.each([
    [`if (req.user && req.user.isAdmin) { next(); } else { res.status(401).send("No."); }`],
    [`if (!req.user.isAdmin) return res.status(403).send("No."); next();`],
  ])("knows who is an admin, whatever the status is: %s", (body) => {
    const code = `${CHECK("wrap")} const admin = (req, res, next) => { ${body} };
app.get("/orders", check, admin, show);`;
    expect(routeOf(code).lock).toMatchObject({ login: "required", role: "admin" });
  });

  it.each(["wrap", "wrapTry"])("loses no error of a controller in %s", (by) => {
    const code = `app.put("/orders/:id", ${by}(async (req, res) => {
  if (!req.body.note) { res.status(400); throw new Error("Fill in."); }
  const order = await Order.findById(req.params.id);
  if (!order) { res.status(404); throw new Error("Not found."); }
  await order.deleteOne();
  res.json(order);
}));`;
    expect(answersOf(code)).toEqual(
      expect.arrayContaining(["200", "500 Fill in.", "500 Not found.", "500"]),
    );
  });

  it("keeps the status that was set, if Express or a handler answers", () => {
    const fails = `handler(async (req, res) => {
  if (!req.body.note) { res.status(400); throw new Error("Fill in."); }
  res.json({});
})`;
    expect(answersOf(`app.post("/orders", ${fails});`)).toContain("400");
    expect(
      answersOf(`app.post("/orders", ${fails});
app.use((error, req, res, next) => {
  const status = res.statusCode === 200 ? 500 : res.statusCode;
  res.status(status).json({ message: error.message });
});`),
    ).toContain("400 Fill in.");
  });
});

it("knows that a package can fill in the fields of a form", () => {
  const code = `app.post("/orders", formidable(), async (req, res) => {
  const { note } = req.fields;
  if (!note) return res.json({ error: "Note is required" });
  const order = new Order({ ...req.fields });
  await order.save();
  res.json(order);
});`;
  expect(routeOf(code).steps.map(({ name }) => name)).toContain("Order.save");
  expect(answersOf(code)).toContain("200 Note is required");
});

it("does not take what an unknown package leaves in the request for missing", () => {
  const code = `app.post("/orders", unknown(), async (req, res) => {
  if (!req.parcel) return res.status(400).json({ error: "No parcel" });
  const order = await Order.create({ note: req.parcel.note });
  res.json(order);
});`;
  const { steps, endings } = routeOf(code);
  expect(steps.map(({ name }) => name)).toContain("Order.create");
  expect(endings.some(({ messages }) => messages.includes("No parcel"))).toBe(true);
});

describe("populate()", () => {
  const reads = (query: string) =>
    routeOf(`app.get("/orders", async (req, res) => { res.json(await ${query}); });`)
      .steps.filter(({ kind, name }) => kind === "database" && !name.startsWith("Order."))
      .map(({ name, sometimes }) => `${name}${sometimes ? "?" : ""}`);

  it.each([
    ["a field", `Order.find().populate("user")`, ["User.find?"]],
    ["several", `Order.find().populate("user jobs", "name")`, ["User.find?", "Job.find?"]],
    ["a list of them", `Order.find().sort("note").populate(["user"])`, ["User.find?"]],
    ["a part of a list", `Order.findById(1).populate("lines.job")`, ["Job.find?"]],
    [
      "one in another",
      `Order.find().populate({ path: "jobs", populate: { path: "owner" } })`,
      ["Job.find?", "User.find?"],
    ],
    [
      "a model that is named",
      `Order.find().populate({ path: "note", model: "Job" })`,
      ["Job.find?"],
    ],
  ])("reads the other model: %s", (_what, query, found) => {
    expect(reads(query)).toEqual(found);
  });

  it.each([`Order.find().populate("note")`, `Order.find().populate("nothing")`, "Order.find()"])(
    "reads nothing that the schema does not say: %s",
    (query) => {
      expect(reads(query)).toEqual([]);
      const { steps } = routeOf(
        `app.get("/orders", async (req, res) => { res.json(await ${query}); });`,
      );
      expect(steps.filter(({ kind }) => kind === "database")).toHaveLength(1);
    },
  );
});

describe("when a page opens", () => {
  const opens = (body: string, imports = "") =>
    traceApp(
      `import { useEffect, useState } from "react";
import axios from "axios";
${imports}
export default function App() {
  const [value, setValue] = useState(null);
  ${body}
  return <button onClick={go}>{value}</button>;
}`,
      SERVER(`app.get("/api/x", (req, res) => { res.json({}); });`),
    ).flows.flatMap(({ starts }) =>
      starts.map(({ trigger, sometimes }) => `${trigger}${sometimes ? "?" : ""}`),
    );
  const GO = "const go = () => {};";

  it.each([
    ["always", `useEffect(() => { axios.get("/api/x"); }, []);`, ["load"]],
    [
      "if something else is so",
      `useEffect(() => { if (Date.now() % 2) axios.get("/api/x"); }, []);`,
      ["load?"],
    ],
    [
      "unless it went back before",
      `useEffect(() => { if (Date.now() % 2) return; axios.get("/api/x"); }, []);`,
      ["load?"],
    ],
    [
      // Who may open the page is told at another place.
      "after the question who somebody is",
      `useEffect(() => { const token = localStorage.getItem("token"); if (!token) return; axios.get("/api/x"); }, []);`,
      ["load"],
    ],
  ])("says if a request is sent only sometimes: %s", (_what, body, found) => {
    expect(opens(`${GO} ${body}`)).toEqual(found);
  });

  it("keeps a click a click, if the browser answers in between", () => {
    const body = `const go = () => {
    navigator.geolocation.getCurrentPosition(() => { axios.get("/api/x"); });
  };`;
    expect(opens(body)).toEqual(["click"]);
  });

  it("counts a question that two parts of a page ask only once", () => {
    const parts = (first: string, second: string) =>
      traceApp(
        `import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
const api = createApi({
  baseQuery: fetchBaseQuery({ baseUrl: "" }),
  endpoints: (build) => ({ getX: build.query({ query: (page) => \`/api/x/\${page}\` }) }),
});
const { useGetXQuery } = api;
const one = new URLSearchParams(location.search).get("one");
const two = new URLSearchParams(location.search).get("two");
const Top = () => { const { data } = useGetXQuery(${first}); return <p>{data}</p>; };
const Side = () => { const { data } = useGetXQuery(${second}); return <p>{data}</p>; };
export default function App() { return <div><Top /><Side /></div>; }`,
        SERVER(`app.get("/api/x/:page", (req, res) => { res.json({}); });`),
      ).flows.reduce((sum, { starts }) => sum + starts.length, 0);
    expect(parts("1", "1")).toBe(1);
    expect(parts("1", "2")).toBe(2);
    // Nobody knows whether these are the same.
    expect(parts("one", "two")).toBe(2);
  });
});
