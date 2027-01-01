import { describe, expect, it } from "vitest";
import { presentOverview } from "../src/flows/present.js";
import { lockSentence } from "../src/flows/words.js";
import { fitsPattern } from "../src/scanner/values.js";
import { traceApp } from "./flow-code.js";

const PAGE = "export default function App() { return <p>Hi</p>; }";

/** A server with one route behind `check`. `work` is what the route does. */
const lockOf = (
  check: string,
  {
    route = `app.get("/api/orders", check, show);`,
    work = `res.json(await Order.find({ user: req.user?.id }));`,
  } = {},
) => {
  const { routes } = traceApp(
    PAGE,
    `import crypto from "crypto";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import passport from "passport";
import { Pool } from "pg";
import { createClient } from "redis";
import admin from "firebase-admin";
import { getAuth } from "@clerk/express";
const User = mongoose.model("User", new mongoose.Schema({ name: String, role: String }));
const Order = mongoose.model("Order", new mongoose.Schema({ user: String }));
const Session = mongoose.model("Session", new mongoose.Schema({ token: String, user: String }));
const app = express();
app.use(express.json());
${check}
const show = async (req, res) => { ${work} };
${route}
app.use((error, req, res, next) => { res.status(error.status || 500).json({ message: "Sorry." }); });
app.listen(4000);`,
  );
  const lock = routes.find(({ path }) => path.startsWith("/api/orders"))?.lock;
  if (!lock) throw new Error("No route");
  return lock;
};

const STRICT: Record<string, string> = {
  "a token in a header": `const check = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "Please log in." });
  try { req.user = jwt.verify(token, process.env.SECRET); next(); }
  catch { return res.status(401).json({ message: "Please log in again." }); }
};`,
  "a token that nothing looks at first": `const check = async (req, res, next) => {
  try { req.user = await User.findById(jwt.verify(req.cookies.token, process.env.SECRET).id); next(); }
  catch (error) { res.status(401).json({ message: "Please log in." }); }
};`,
  "a header that is cut with a pattern": `const check = async (req, res, next) => {
  try {
    const match = (req.get("authorization") || "").match(/^Bearer (.+)$/i);
    if (!match) return res.status(401).json({ message: "Please log in." });
    const user = await User.findById(jwt.verify(match[1], process.env.SECRET).sub);
    if (!user) return res.status(401).json({ message: "No such account." });
    req.user = user;
    next();
  } catch (error) {
    if (error.name === "JsonWebTokenError") return res.status(401).json({ message: "Wrong token." });
    next(error);
  }
};`,
  "a callback": `const check = (req, res, next) => {
  const token = req.cookies.token;
  if (token == null) return res.sendStatus(401);
  jwt.verify(token, process.env.SECRET, (error, user) => {
    if (error) return res.sendStatus(403);
    req.user = user;
    next();
  });
};`,
  "a session in the request": `const check = (req, res, next) =>
  req.session.user ? next() : res.status(401).json({ message: "Please log in." });`,
  "a session in the database": `const check = async (req, res, next) => {
  const hash = crypto.createHash("sha256").update(req.cookies.sid ?? "").digest("hex");
  const session = await Session.findOne({ token: hash });
  if (!session) return res.status(401).json({ message: "Please log in." });
  req.user = { id: session.user };
  next();
};`,
  passport: `const check = passport.authenticate("jwt", { session: false });`,
  "passport's own question": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.status(401).json({ message: "Please log in." });
};`,
  "a key in a header": `const check = (req, res, next) => {
  if (req.headers["x-api-key"] !== process.env.API_KEY) return res.status(401).json({ message: "No." });
  next();
};`,
  "a package that looks at the token": `const check = async (req, res, next) => {
  try { req.user = await admin.auth().verifyIdToken(req.headers.authorization); next(); }
  catch { res.status(401).json({ message: "Please log in." }); }
};`,
  "a check that lets OPTIONS pass, for another method": `const check = (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a list of sessions in memory": `const sessions = new Map();
const check = (req, res, next) => {
  const user = sessions.get(req.cookies.sid);
  if (!user || !sessions.has(req.cookies.sid)) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "an object with keys": `const KEYS = { [process.env.KEY]: "shop" };
const check = (req, res, next) => {
  const owner = KEYS[req.headers["x-api-key"]];
  if (!owner) return res.status(401).json({ message: "No." });
  next();
};`,
  "keys in the settings": `const check = (req, res, next) => {
  if (!process.env.KEYS.split(",").includes(req.headers["x-api-key"])) return res.status(401).json({ message: "No." });
  next();
};`,
  "a session in Redis": `const redis = createClient();
const check = async (req, res, next) => {
  const user = await redis.get(\`sess:\${req.cookies.sid}\`);
  const more = await redis.hgetall("user:" + req.cookies.sid);
  if (!user || !more.id) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "rows in PostgreSQL": `const pool = new Pool();
const check = async (req, res, next) => {
  const found = await pool.query("SELECT * FROM sessions WHERE token = $1", [req.cookies.sid]);
  if (found.rows.length === 0) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "another server": `const check = async (req, res, next) => {
  const answer = await fetch("https://login.example.com/me", { headers: { Authorization: req.headers.authorization } });
  if (!answer.ok) return res.status(401).json({ message: "Please log in." });
  req.user = await answer.json();
  next();
};`,
  "a helper that nobody can see": `import { findSession } from "./unknown.js";
const check = async (req, res, next) => {
  req.user = await findSession(req);
  if (!req.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a package with a list of sessions": `import { betterAuth } from "better-auth";
import { fromNodeHeaders } from "better-auth/node";
const auth = betterAuth({});
const check = async (req, res, next) => {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a name in the session": `const check = (req, res, next) =>
  "user" in req.session ? next() : res.status(401).json({ message: "Please log in." });`,
  "a key in the address": `const check = (req, res, next) =>
  req.query.apiKey !== process.env.API_KEY ? res.status(401).json({ message: "No." }) : next();`,
  "a role after a login": `const check = [
  (req, res, next) => {
    try { req.user = jwt.verify(req.cookies.token, process.env.SECRET); next(); }
    catch { res.status(401).json({ message: "Please log in." }); }
  },
  (req, res, next) =>
    req.user.role === "admin" ? next() : res.status(403).json({ message: "Only for admins." }),
];`,
};

const OPTIONAL: Record<string, string> = {
  "it answers and goes on all the same": `const check = (req, res, next) => {
  if (!req.session.user) { res.status(401).json({ message: "Please log in." }); }
  next();
};`,
  "a guest gets a token": `const check = (req, res, next) => {
  let { token } = req.cookies;
  if (!token) { token = jwt.sign({ isGuest: true }, process.env.SECRET); res.cookie("token", token); }
  try { req.user = jwt.verify(token, process.env.SECRET); next(); }
  catch { res.status(401).json({ message: "Please log in." }); }
};`,
  "a guest gets a session": `const check = async (req, res, next) => {
  const session = await Session.findOneAndUpdate({ token: req.cookies.sid }, { seen: 1 }, { upsert: true, new: true });
  if (!session) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a question that is not about a login": `import { isPublic } from "./unknown.js";
const check = (req, res, next) => {
  if (isPublic(req)) return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a token that is read, but not checked": `const check = (req, res, next) => {
  if (!req.cookies.token) return res.status(401).json({ message: "Please log in." });
  req.user = jwt.decode(req.cookies.token);
  next();
};`,
  "a word that everybody can send": `const check = (req, res, next) => {
  if (req.headers.authorization === "guest" || req.cookies.role === "admin") return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "no token is fine, a wrong one is not": `const check = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return next();
  try { req.user = jwt.verify(token, process.env.SECRET); next(); }
  catch { res.status(401).json({ message: "Please log in again." }); }
};`,
  "no token is not fine, a wrong one is": `const check = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "Please log in." });
  try { req.user = jwt.verify(token, process.env.SECRET); } catch { req.user = null; }
  next();
};`,
  "only a token of another kind is refused": `const check = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header) return next();
  if (!header.startsWith("Bearer ")) return res.status(401).json({ message: "Wrong kind." });
  jwt.verify(header.slice(7), process.env.SECRET, (error, user) => {
    if (!error) req.user = user;
    next();
  });
};`,
  "a setting turns it off": `const check = (req, res, next) => {
  if (process.env.AUTH_OFF === "true") return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "a strict one only for some requests": `const check = (req, res, next) => {
  if (req.query.shared) return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`,
  "passport, and everybody else as well": `const check = passport.authenticate(["jwt", "anonymous"], { session: false });`,
  "passport, and the project decides itself": `const check = (req, res, next) =>
  passport.authenticate("jwt", (error, user) => {
    if (error) return res.status(401).json({ message: "No." });
    if (user) req.user = user;
    next();
  })(req, res, next);`,
};

describe("a check that stops everybody without a login", () => {
  it.each(Object.entries(STRICT))("is required: %s", (_, check) => {
    const lock = lockOf(check, { route: `app.get("/api/orders", ...[check].flat(), show);` });
    expect(lock.login).toBe("required");
    expect(lock.place).not.toBeNull();
    expect(lockSentence(lock)).toMatch(/^Needs a login/);
  });

  it("is required if its work refuses whoever the check let through", () => {
    const check = `const check = (req, res, next) => {
  const { token } = req.cookies;
  if (token) try { req.user = jwt.verify(token, process.env.SECRET); } catch { return res.sendStatus(401); }
  next();
};`;
    const work = `if (!req.user) return res.status(401).json({ message: "Please log in." }); res.json({ ok: 1 });`;
    expect(lockOf(check, { work }).login).toBe("required");
    expect(lockOf(check).login).toBe("unknown");
  });
});

describe("a check that lets some people through without a login", () => {
  it.each(Object.entries(OPTIONAL))("is not called required: %s", (_, check) => {
    const lock = lockOf(check);
    expect(lock).toMatchObject({ login: "unknown", role: null });
    expect(lock.place).not.toBeNull();
    expect(lockSentence(lock)).toBe("Some requests get through without a login.");
  });

  it("names no role, although one is asked for later", () => {
    const check = `const check = (req, res, next) => {
  if (!req.headers.authorization) return next();
  try { req.user = jwt.verify(req.headers.authorization, process.env.SECRET); }
  catch { return res.sendStatus(401); }
  if (req.user.role !== "admin") return res.status(403).json({ message: "Only for admins." });
  next();
};`;
    expect(lockOf(check)).toMatchObject({ login: "unknown", role: null });
  });

  it("is open for the method and the address that it names, and strict for others", () => {
    const check = `const check = (req, res, next) => {
  if (req.method === "GET" || req.path === "/api/orders/new") return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};
app.use(check);`;
    const of = (route: string) => lockOf(check, { route }).login;
    expect(of(`app.get("/api/orders", show);`)).toBe("unknown");
    expect(of(`app.post("/api/orders/new", show);`)).toBe("unknown");
    expect(of(`app.post("/api/orders", show);`)).toBe("required");
  });
});

describe("addresses that need no login", () => {
  const check = (open: string) => `const check = (req, res, next) => {
  if (${open}) return next();
  if (!req.session.user) return res.status(401).json({ message: "Please log in." });
  next();
};`;
  const login = (open: string, route: string) => lockOf(check(open), { route }).login;
  const TESTS = [
    `req.path.startsWith("/login")`,
    `["/login", "/signup"].includes(req.path)`,
    `req.url === "/login"`,
    String.raw`/^\/(login|signup)(\/|$)/.test(req.path)`,
    String.raw`req.path.match(/^\/login/)`,
  ];

  it.each(TESTS)("say nothing about another one, with or without a parameter: %s", (open) => {
    for (const path of ["/api/orders", "/api/orders/:id", "/api/orders/:id/items/:item?"]) {
      expect(login(open, `app.use(check); app.get("${path}", show);`)).toBe("required");
    }
  });

  it("are the rest of the address below a mounted router", () => {
    const route = `const orders = express.Router();
orders.use(check);
orders.get("/open/:id", show);
orders.get("/:id", show);
app.use("/api/orders", orders);`;
    const locksOf = (open: string) =>
      lockOf(check(open), { route: route.replace(/orders.get\("\/:id".*/, "") }).login;
    expect(locksOf(`req.path.startsWith("/open/")`)).toBe("unknown");
    expect(locksOf(`req.path.startsWith("/api/orders/open/")`)).toBe("required");
    expect(locksOf(`req.originalUrl.startsWith("/api/orders/open/")`)).toBe("unknown");
  });

  it("are not run as patterns if they are more than simple ones", () => {
    expect(fitsPattern("/^\\/(a|b(c|d))$/", "/bd")).toBe(true);
    expect(fitsPattern("/^\\/(a|b(c|d))$/", "/b")).toBe(false);
    expect(fitsPattern("/LOGIN/i", "/my/login")).toBe(true);
    expect(fitsPattern("/a|b/", "xbx")).toBe(true);
    for (const pattern of [
      "/(a+)+$/",
      "/a.b/",
      "/[ab]/",
      "/(a)?/",
      "/a{2}/",
      "/\\d/",
      "/(a/",
      "/a)/",
    ])
      expect(fitsPattern(pattern, "aaaa")).toBeUndefined();
  });
});

describe("a check that only reads who is asking", () => {
  const check = `const check = (req, res, next) => {
  try { req.user = jwt.verify(req.cookies.token, process.env.SECRET); } catch { req.user = null; }
  next();
};`;

  it("asks for nothing", () => {
    expect(lockOf(check)).toEqual({ login: "not_required", role: null, place: null });
  });

  it("does not hide that the work asks for a login", () => {
    const work = `if (!req.user) return res.status(401).json({ message: "Please log in." });
  res.json(await Order.find({ user: req.user.id }));`;
    expect(lockOf(check, { work }).login).toBe("required");
  });
});

describe("a check that could not be followed", () => {
  it("is not known, and does not say that somebody gets through", () => {
    const lock = lockOf(`import { check } from "some-package";`);
    expect(lock).toEqual({ login: "unknown", role: null, place: null });
    expect(lockSentence(lock)).toBe("DevMirror could not see whether this needs a login.");
  });

  it("does not say that somebody gets through if an unknown check comes first", () => {
    const check = `import { protect } from "some-package";
const check = (req, res, next) => {
  if (req.auth?.isBanned) return res.status(403).json({ message: "No." });
  next();
};`;
    const lock = lockOf(check, { route: `app.get("/api/orders", protect(), check, show);` });
    expect(lock).toMatchObject({ login: "unknown", place: null });
  });

  it('does not take "not found" for the answer to a missing login', () => {
    const check = `const check = (req, res, next) => {
  if (!req.cookies.token) return next();
  try { req.user = jwt.verify(req.cookies.token, process.env.SECRET); next(); }
  catch { res.status(401).json({ message: "Please log in." }); }
};`;
    const work = `const cart = await Order.findOne({ token: req.cookies.cart });
  if (!cart) return res.status(404).json({ message: "No cart." });
  res.json(cart);`;
    expect(lockOf(check, { work })).toMatchObject({ login: "unknown", place: null });
    const other = work.replace("token: req.cookies.cart", "user: req.query.userId");
    expect(lockOf(check, { work: other })).toMatchObject({ login: "unknown" });
  });
});

describe("the second look at a request", () => {
  const server = (first: string) => `import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
const User = mongoose.model("User", new mongoose.Schema({ name: String }));
const app = express();
const state = { count: 0 };
const check = async (req, res, next) => {
  const { token } = req.cookies;
  if (!token) return ${first};
  try { req.user = await User.findById(jwt.verify(token, process.env.SECRET).id); state.count += 1; next(); }
  catch { res.status(401).json({ message: "Please log in again." }); }
};
app.get("/first", check, async (req, res) => { state.count = 5; res.json(await User.find({ name: req.user?.name })); });
app.get("/second", async (req, res) => {
  const user = await User.findOne({ name: req.cookies.name });
  if (!req.headers.authorization) return res.status(400).json({ message: "No header." });
  if (req.session.cart) return res.status(202).json({ cart: req.session.cart });
  if (state.count > 3) return res.json({ many: true });
  res.json({ user, role: req.session.role });
});
app.listen(4000);`;

  it("changes nothing but the lock, here and in the next routes", () => {
    const facts = (first: string) => traceApp(PAGE, server(first)).routes;
    const [optional, second] = facts("next()");
    const [strict, same] = facts(`res.status(401).json({ message: "Please log in." })`);
    expect([optional?.lock.login, strict?.lock.login]).toEqual(["unknown", "required"]);
    expect(second).toEqual(same);
    expect(second?.endings.map(({ status }) => status)).toEqual(
      expect.arrayContaining([200, 202, 400]),
    );
    // Alone, without any route that is looked at twice.
    const alone = traceApp(PAGE, server("next()").replace(/^app.get\("\/first".*$/m, "")).routes[0];
    const shape = (route = second) =>
      route?.endings.map(({ status, ok, messages }) => ({ status, ok, messages }));
    expect(shape(alone)).toEqual(shape(second));
  });
});

describe("a page that sends such a request", () => {
  const pageLock = (check: string) => {
    const facts = traceApp(
      `import { useEffect, useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import axios from "axios";
function Orders() {
  const [orders, setOrders] = useState([]);
  useEffect(() => { axios.get("/api/orders").then(({ data }) => setOrders(data)); }, []);
  return <p>{orders.length}</p>;
}
export default function App() {
  return <BrowserRouter><Routes><Route path="/orders" element={<Orders />} /></Routes></BrowserRouter>;
}`,
      `import express from "express";
const app = express();
app.get("/api/orders", (req, res, next) => { ${check} next(); }, (req, res) => res.json([]));
app.listen(4000);`,
    );
    const overview = presentOverview({ analysisId: "1", commitSha: "2" }, facts, () => "3");
    return overview.pages.find(({ path }) => path === "/orders")?.lock;
  };
  const refuses = `return res.status(401).json({ message: "Please log in." });`;

  it("says so, and never that no login was found", () => {
    expect(pageLock(`if (!req.session.user) ${refuses}`)?.login).toBe("partly");
    expect(pageLock(`if (!req.query.shared && !req.session.user) ${refuses}`)).toMatchObject({
      login: "unknown",
      sentence: "Opens without a login, but some of its requests may need one.",
    });
    expect(pageLock("")?.login).toBe("not_required");
  });
});
