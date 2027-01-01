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

const NONE = `const check = (req, res, next) => next();`;
const OPEN = { login: "not_required", role: null, place: null };
const UNSEEN = { login: "unknown", role: null, place: null };

describe("a check that sends people to another page", () => {
  const REQUIRED: Record<string, string> = {
    "no session": `const check = (req, res, next) => { if (!req.session.user) return res.redirect("/login"); next(); };`,
    "whoever has a login goes on first": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.redirect("/login");
};`,
    "whoever has a login goes on first, the others go home": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.redirect("/");
};`,
    "a wrong token": `const check = (req, res, next) => {
  try { req.user = jwt.verify(req.cookies.token, process.env.SECRET); next(); } catch { res.redirect("/"); }
};`,
    "no user in the request": `const check = (req, res, next) => { if (!req.user) return res.redirect("/login"); next(); };`,
    "an address from the settings": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.redirect(process.env.LOGIN_URL);
};`,
    "an address in a header": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.writeHead(302, { Location: "/login" });
  res.end();
};`,
    "a signature made by hand": `const check = (req, res, next) => {
  const [text, signature] = (req.cookies.token || "").split(".");
  const right = crypto.createHmac("sha256", process.env.SECRET).update(text).digest("hex");
  if (signature !== right) return res.redirect("/login");
  next();
};`,
  };
  const SOMETIMES: Record<string, string> = {
    "some go on without a login": `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  if (req.query.shared) return next();
  res.redirect("/login");
};`,
    "no token is fine, a wrong one is not": `const check = (req, res, next) => {
  if (!req.cookies.token) return next();
  try { req.user = jwt.verify(req.cookies.token, process.env.SECRET); next(); } catch { res.redirect("/"); }
};`,
    "something else in the session": `const check = (req, res, next) => {
  if (req.session.cart) return next();
  res.redirect("/cart");
};`,
    "nobody knows where to, and for whom": `const check = (req, res, next) => {
  if (req.query.a) return res.redirect(process.env.OTHER);
  next();
};`,
    "a token that the project opens by itself": `const check = (req, res, next) => {
  try {
    const key = crypto.createDecipheriv("aes-256-gcm", process.env.KEY, "iv");
    req.user = JSON.parse(key.update(req.cookies.token, "hex", "utf8") + key.final("utf8"));
    next();
  } catch { res.redirect("/login"); }
};`,
    "a package that does it": `import { ensureLoggedIn } from "connect-ensure-login"; const check = ensureLoggedIn("/login");`,
  };
  const STAYS: Record<string, string> = {
    "another name of the website": `const check = (req, res, next) => {
  if (req.query.old) return res.redirect("https://www.example.com/orders");
  next();
};`,
    "a pause": `const check = (req, res, next) => { if (process.env.DOWN) return res.redirect("/down"); next(); };`,
  };

  it.each(Object.entries(REQUIRED))("needs a login if nobody else gets through: %s", (_, check) => {
    const lock = lockOf(check);
    expect(lock.login).toBe("required");
    expect(lock.place).not.toBeNull();
  });

  it.each(Object.entries(SOMETIMES))(
    "is never called open if that is not certain: %s",
    (_, check) => {
      expect(lockOf(check)).toEqual(UNSEEN);
    },
  );

  it.each(Object.entries(STAYS))("is open if it has nothing to do with a login: %s", (_, check) => {
    expect(lockOf(check)).toEqual(OPEN);
  });

  it("is followed through an error handler", () => {
    const check = `const check = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  next(new Error("login"));
};`;
    const route = `app.get("/api/orders", check, show);
app.use((error, req, res, next) => res.redirect("/login"));`;
    expect(lockOf(check, { route }).login).toBe("required");
  });
});

describe("work that sends people away by itself", () => {
  const login = (work: string, route?: string, check = NONE) =>
    lockOf(check, route === undefined ? { work } : { work, route }).login;

  it.each([
    `if (!req.session.user) return res.redirect("/login"); res.json({ ok: 1 });`,
    `if (req.isAuthenticated()) return res.render("orders"); res.redirect("/");`,
    `if (req.isAuthenticated()) return res.json({ ok: 1 }); throw Object.assign(new Error("No."), { status: 401 });`,
    `try { res.json(jwt.verify(req.cookies.token, process.env.SECRET)); } catch { res.redirect("/login"); }`,
    `const session = await Session.findOne({ token: crypto.createHash("sha256").update(req.cookies.sid).digest("hex") });
  if (!session) return res.redirect("/login"); res.json({ ok: 1 });`,
  ])("needs a login: %s", (work) => {
    expect(login(work)).toBe("required");
  });

  it("needs a login if only the work looks at a signature that the check read", () => {
    const check = `const sign = (text) => crypto.createHmac("sha256", process.env.SECRET).update(text).digest("hex");
const check = (req, res, next) => {
  const [text, signature] = (req.cookies.token || "").split(".");
  if (signature === sign(text)) req.user = JSON.parse(Buffer.from(text, "base64").toString());
  next();
};`;
    const work = `if (!req.user) return res.status(401).json({ message: "No." }); res.json({ ok: 1 });`;
    expect(login(work, undefined, check)).toBe("required");
  });

  it("needs a login if a session of passport has nobody", () => {
    const check = `app.use(passport.session()); ${NONE}`;
    for (const answer of [`redirect("/login")`, `status(401).json({ message: "No." })`])
      expect(
        login(`if (!req.user) return res.${answer}; res.json({ ok: 1 });`, undefined, check),
      ).toBe("required");
  });

  it.each([
    `if (req.isAuthenticated()) return res.render("orders");
  if (req.query.shared) return res.json({ ok: 1 });
  res.redirect("/login");`,
    `if (!req.session.cart) return res.redirect("/cart"); res.render("checkout");`,
    `try {
    const key = crypto.createDecipheriv("aes-256-cbc", process.env.KEY, "iv");
    res.json(JSON.parse(key.update(req.cookies.token, "hex", "utf8") + key.final("utf8")));
  } catch { res.status(401).json({ message: "No." }); }`,
  ])("is never called open if that is not certain: %s", (work) => {
    expect(login(work)).toBe("unknown");
  });

  it.each([
    `const user = await User.findOne({ name: req.body.name }); if (!user) return res.redirect("/login");
  req.session.user = user; res.redirect("/home");`,
    `const hash = crypto.createHash("sha256").update(req.body.password).digest("hex");
  const user = await User.findOne({ hash }); if (!user) return res.redirect("/login"); res.redirect("/home");`,
    `try { req.session.user = jwt.verify(req.body.credential, "key"); res.json({ ok: 1 }); }
  catch { res.status(401).json({ message: "No." }); }`,
    `if (req.isAuthenticated()) return res.redirect("/home"); res.render("login");`,
    `await User.create(req.body); res.redirect("/login");`,
    `req.session.destroy(() => res.redirect("/login"));`,
    `const order = await Order.findById(req.params.id); if (!order) return res.status(404).end(); res.redirect(order.url);`,
  ])("stays open where people log in, leave or are sent on: %s", (work) => {
    expect(login(work)).toBe("not_required");
  });

  it("stays open if the route of the login only checks what was typed in", () => {
    const check = `const check = (req, res, next) => { if (!req.body.email) return res.redirect("/login"); next(); };`;
    expect(
      login(`res.json({ ok: 1 });`, `app.post("/api/orders/login", check, show);`, check),
    ).toBe("not_required");
  });
});

describe("what student projects really look like", () => {
  const PAGES: Record<string, [work: string, login: string]> = {
    "the user of the session, else home": [
      `const user = await User.findById(req.session.userId); if (!user) return res.redirect("/"); res.render("profile", { user });`,
      "required",
    ],
    "the same with a failure": [
      `try { const user = await User.findById(req.session.userId); if (!user) return res.redirect("/"); res.render("profile"); }
  catch { res.status(500).send("Sorry."); }`,
      "required",
    ],
    "a filter with the session": [
      `const user = await User.findOne({ _id: req.session.userId }); if (!user) return res.redirect("/login"); res.render("profile");`,
      "required",
    ],
    "rows of the session": [
      `const { rows } = await pool.query("SELECT 1 FROM users WHERE id = $1", [req.session.userId]);
  if (rows.length === 0) return res.redirect("/login"); res.render("profile");`,
      "required",
    ],
    "a name in a cookie": [
      `if (!req.cookies.username) return res.redirect("/login"); res.render("profile");`,
      "unknown",
    ],
    "somebody in memory": [
      `if (!somebody) return res.redirect("/login"); res.render("profile");`,
      "unknown",
    ],
    "an address in two steps": [
      `if (!req.cookies.username) return res.status(302).location("/login").end(); res.render("profile");`,
      "unknown",
    ],
  };

  it.each(Object.entries(PAGES))("is never called open: %s", (_, [work, login]) => {
    const check = `const pool = new Pool(); let somebody = null; ${NONE}`;
    expect(lockOf(check, { work }).login).toBe(login);
  });

  it("is never called open if a form sends visitors somewhere else", () => {
    const work = `const user = await User.findById(req.session.userId); if (!user) return res.redirect("/");
  await Order.create({ user: user._id }); res.redirect("/orders");`;
    const route = `app.post("/api/orders", check, show);`;
    expect(lockOf(NONE, { work, route }).login).toBe("unknown");
  });

  it.each([
    [
      `app.post("/api/orders/login", passport.authenticate("local", { failureRedirect: "/login" }), show);`,
    ],
    [
      `app.get("/api/orders/google/callback", passport.authenticate("google", { failureRedirect: "/login" }), show);`,
    ],
  ])("the login by Passport asks for no login: %s", (route) => {
    expect(lockOf(NONE, { route, work: `res.redirect("/");` })).toEqual(OPEN);
    expect(lockOf(NONE, { route: route.replace(/"(local|google)"/, `"jwt"`) }).login).toBe(
      "required",
    );
  });

  it("the page of the login is open, also if it sends people with a login home", () => {
    const check = `const check = (req, res, next) => { if (req.session.user) return res.redirect("/"); next(); };`;
    const route = `app.get("/api/orders/login", check, show);`;
    expect(lockOf(check, { route, work: `res.render("login");` })).toEqual(OPEN);
  });

  it.each([
    ["login", "returnTo"],
    ["login", "cart"],
    ["register", "returnTo"],
  ])("%s is open, also if it remembers %s", (address, kept) => {
    const work = `const user = await User.findOne({ name: req.body.name }); if (!user) return res.redirect("/login");
  const to = req.session.${kept} || "/"; req.session.userId = user._id; res.redirect(to);`;
    const route = `app.post("/api/orders/${address}", check, show);`;
    expect(lockOf(NONE, { work, route })).toEqual(OPEN);
  });

  it.each([
    [`if (req.isAuthenticated()) return next(); passport.authenticate("google")(req, res, next);`],
    [`if (!req.user) return passport.authenticate("google")(req, res, next); next();`],
    [
      `if (req.isAuthenticated()) return next();
  passport.authenticate("local", (error, user) => { if (!user) return res.redirect("/login"); next(); })(req, res, next);`,
    ],
  ])("an own check that starts a login is never called open: %s", (body) => {
    const check = `const check = (req, res, next) => { ${body} };`;
    expect(lockOf(check, { work: `res.render("x");` }).login).not.toBe("not_required");
  });

  it.each([
    [
      "/api/orders/:id/register",
      "post",
      `if (!req.session.user) return res.redirect("/"); res.redirect("/orders");`,
    ],
    [
      "/api/orders/:id/register",
      "get",
      `if (!req.session.user) return res.redirect("/"); res.render("x");`,
    ],
    [
      "/api/orders/auth/profile",
      "get",
      `if (!req.cookies.user) return res.redirect("/login"); res.render("x");`,
    ],
  ])("a route that only sounds like a login is no login: %s (%s)", (path, method, work) => {
    const route = `app.${method}("${path}", check, show);`;
    expect(lockOf(NONE, { work, route }).login).not.toBe("not_required");
  });

  it.each([
    ["req.session.user || req.query.guest"],
    ["req.query.guest || req.session.user"],
    ["req.session.user || process.env.DEMO"],
    ["req.isAuthenticated() || req.query.preview"],
  ])("a check is never called open if something else opens it, too: %s", (test) => {
    const check = `const check = (req, res, next) => { if (${test}) return next(); res.redirect("/"); };`;
    expect(lockOf(check, { work: `res.render("x");` }).login).toBe("unknown");
  });

  it("a sign-up that refuses without a page for it is not for guests", () => {
    const check = `const check = (req, res, next) => { if (!req.cookies.user) return res.status(400).json({ m: "No." }); next(); };`;
    const route = `app.post("/api/orders/workshop/register", check, show);`;
    expect(lockOf(check, { route }).login).not.toBe("not_required");
  });

  it("a wrong token is about a login, whatever else the check asks", () => {
    const check = `const check = (req, res, next) => {
  if (req.session.cart) res.locals.cart = req.session.cart;
  try { req.user = jwt.verify(req.cookies.token, "key"); } catch { return res.redirect("/"); }
  next();
};`;
    expect(lockOf(check, { work: `res.render("x");` }).login).toBe("required");
  });

  it("a page behind the login by password is never called open", () => {
    const route = `app.get("/api/orders", passport.authenticate("local"), show);`;
    expect(lockOf(NONE, { route, work: `res.render("x");` }).login).toBe("unknown");
  });

  it.each([
    [`req.secure || req.headers["x-forwarded-proto"] === "https"`],
    [`req.headers.host.includes("localhost")`],
    [`req.get("x-forwarded-proto") === "https"`],
  ])("the way to HTTPS is not about a login: %s", (test) => {
    const check = `const check = (req, res, next) => { if (${test}) return next(); res.redirect("https://" + req.headers.host + req.url); };
app.use(check);`;
    expect(lockOf(check, { route: `app.get("/api/orders", show);` })).toEqual(OPEN);
  });

  it("another question before the way out is not about a login", () => {
    const check = `const check = (req, res, next) => { if (req.query.fresh) return next(); res.redirect("/new"); };`;
    expect(lockOf(check, { work: `res.render("x");` })).toEqual(OPEN);
  });

  it("signing up for something else is not signing up", () => {
    const check = `const check = (req, res, next) => { if (!req.cookies.user) return res.status(400).json({ m: "No." }); next(); };`;
    const route = `app.post("/api/orders/:id/register", check, show);`;
    expect(lockOf(check, { route }).login).not.toBe("not_required");
    const work = `if (!req.session.user) return res.redirect("/login"); res.redirect("/orders");`;
    expect(
      lockOf(NONE, { work, route: `app.post("/api/orders/:id/sign-off", check, show);` }).login,
    ).not.toBe("not_required");
  });

  it("leaving is open, also for somebody who was not there", () => {
    const work = `if (req.session.user && req.cookies.sid) { res.clearCookie("sid"); res.redirect("/"); } else { res.redirect("/login"); }`;
    expect(lockOf(NONE, { work, route: `app.get("/api/orders/logout", check, show);` })).toEqual(
      OPEN,
    );
  });

  it("an address on the list of open ones is open, and the others are not", () => {
    const check = `const check = (req, res, next) => {
  if (["/api/orders/about"].includes(req.path) || req.session.user) return next();
  res.redirect("/login");
};
app.use(check);`;
    const of = (path: string) =>
      lockOf(check, { route: `app.get("${path}", show);`, work: `res.render("x");` });
    expect(of("/api/orders/about")).toEqual(OPEN);
    expect(of("/api/orders/mine").login).toBe("required");
  });
});

describe("a page that sends people away", () => {
  const page = (guard: string) =>
    traceApp(
      `import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
function Guard({ children }) { const go = useNavigate(); const token = localStorage.getItem("token"); ${guard} }
export default function App() {
  return <BrowserRouter><Routes><Route path="/orders" element={<Guard><p>Orders</p></Guard>} /></Routes></BrowserRouter>;
}`,
    ).pages.find(({ path }) => path === "/orders")?.lock;

  it.each([
    `if (!token) { window.location.href = "/login"; return null; } return children;`,
    `useEffect(() => { if (!token) window.location.replace("/login"); }, []); return children;`,
  ])("needs a login: %s", (guard) => {
    expect(page(guard)?.login).toBe("required");
  });

  it.each([
    `return token ? children : <Navigate to="/" />;`,
    `if (!token) return <Navigate to={import.meta.env.VITE_LOGIN} />; return children;`,
    `useEffect(() => { if (!token) go("/"); }, []); return children;`,
  ])("is never called open if nobody knows whether that is a login: %s", (guard) => {
    expect(page(guard)).toEqual(UNSEEN);
  });

  it.each([
    `if (token) return <Navigate to="/home" />; return children;`,
    `useEffect(() => { if (token) go("/home"); }, []); return children;`,
    `return <button onClick={() => { if (!token) go("/login"); }}>{children}</button>;`,
  ])("is open if only people with a login, or nobody by itself, go away: %s", (guard) => {
    expect(page(guard)).toEqual(OPEN);
  });
});
