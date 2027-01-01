import { describe, expect, it } from "vitest";
import { lockSentence } from "../src/flows/words.js";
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
});
