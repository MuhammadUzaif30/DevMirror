import { describe, expect, it } from "vitest";
import { traceApp } from "./flow-code.js";

/**
 * What a check has refused does not get to the next question. An answer for the same reason
 * can then not happen, and is not shown.
 */

const PAGE = `
import axios from "axios";
export default function App() {
  return <button onClick={() => axios.post("/api/x/1", {})}>Send</button>;
}`;

const answersOf = (code: string, checks = "") => {
  const { routes } = traceApp(
    PAGE,
    `
const express = require("express");
const mongoose = require("mongoose");
const Joi = require("joi");
const yup = require("yup");
const validator = require("validator");
const { z } = require("zod");
const { body, check, checkSchema, param, query, validationResult } = require("express-validator");
const app = express();
app.use(express.json());
${code.includes("app.post") ? code : `app.post("/api/x/:id", ${checks}${checks && ","} async (req, res) => {${code}});`}
app.listen(4000);`,
  );
  const [route] = routes;
  if (!route) throw new Error("no route");
  return route.endings.map(({ status, messages }) => `${status} ${messages.join("|")}`.trim());
};

const REFUSED = `
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });`;
/** The package is asked first, then the project asks by itself. */
const then = (checks: string, test: string, refused = REFUSED) =>
  answersOf(
    `const { email, role, age, password } = req.body;
     ${refused}
     if (${test}) return res.status(422).json({ message: "Again" });
     res.json({ message: "Done" });`,
    checks,
  );
const ONCE = ["400", "200 Done"];
const TWICE = ["400", "422 Again", "200 Done"];

describe("after express-validator", () => {
  it.each([
    ['body("email").isEmail()', "!email"],
    ['body("email").notEmpty().withMessage("No email")', "!req.body.email"],
    ['check("email", "No email").not().isEmpty()', "!email"],
    ['body("email").trim().isLength({ min: 3 })', "!email || email.length < 3"],
    ['body("password").isLength({ min: 6 })', "password.length < 6"],
    ['body("role").isIn(["admin", "user"])', '!["admin", "user"].includes(role)'],
    ['body("role").isIn(["admin", "user"])', 'role !== "admin" && role !== "user"'],
    ['body("age").isInt({ min: 1, max: 5 })', "age < 1 || age > 5"],
    ['param("id").isMongoId()', "!mongoose.Types.ObjectId.isValid(req.params.id)"],
    ['body("email").isEmail()', "!validator.isEmail(email)"],
    ['[body("email").isEmail(), body("role").notEmpty()]', "!email || !role"],
    ['body(["email", "role"]).notEmpty()', "!email || !role"],
    ['checkSchema({ email: { in: ["body"], isEmail: true } })', "!email"],
  ])("%s: nobody gets to %s", (checks, test) => {
    expect(then(checks, test)).toEqual(ONCE);
  });

  it.each([
    ['body("email").isEmail()', "!role"],
    ['body("email").isString()', "!email"],
    ['body("email").optional().isEmail()', "!email"],
    ['body("email").if(body("role").exists()).isEmail()', "!email"],
    ['body("email").notEmpty().trim()', "!email"],
    ['body("email").not().isEmail()', "!email"],
    ['body("email").exists()', "!email"],
    ['body("password").isLength({ min: 6 })', "password.length < 8"],
    ['body("password").isLength({ max: 6 })', "!password"],
    ['body("age").isInt()', "!age"],
    ['body("age").isInt({ min: 1 })', "age < 2"],
    ['body("role").isIn(["admin", "user"])', 'role === "admin"'],
    ['body("role").isIn(ROLES)', '!["admin"].includes(role)'],
    ['query("email").isEmail()', "!email"],
    ['body("email").isEmail().customSanitizer(change)', "!email"],
  ])("%s: %s is still possible", (checks, test) => {
    expect(then(checks, test)).toEqual(TWICE);
  });

  it("only if the project looks at what came out", () => {
    expect(then('body("email").isEmail()', "!email", "")).toEqual(["422 Again", "200 Done"]);
    expect(then("", "!email")).toEqual(TWICE);
  });

  it.each([
    "const errors = validationResult(req); if (errors.array().length > 0) return res.sendStatus(400);",
    "const errors = validationResult(req); if (errors.array().length) return res.sendStatus(400);",
    "const bad = !validationResult(req).isEmpty(); if (bad) return res.sendStatus(400);",
    "try { validationResult(req).throw(); } catch (e) { return res.sendStatus(400); }",
  ])("however it asks: %s", (refused) => {
    expect(then('body("email").isEmail()', "!email", refused).slice(1)).toEqual(["200 Done"]);
  });

  it.each([
    "const validate = (req, res, next) => { const errors = validationResult(req); if (errors.isEmpty()) return next(); res.status(400).json({}); }; const all = [body('email').isEmail(), validate];",
    "const validate = (list) => async (req, res, next) => { await Promise.all(list.map((one) => one.run(req))); const errors = validationResult(req); if (errors.isEmpty()) return next(); res.status(400).json({}); }; const all = validate([body('email').isEmail()]);",
  ])("also in a check of its own, and in a service: %s", (check) => {
    expect(
      answersOf(`${check}
        const create = async ({ email }) => { if (!email) throw new Error("No email"); };
        app.post("/api/x", all, async (req, res) => {
          try { await create({ email: req.body.email }); res.json({ message: "Done" }); }
          catch (error) { res.status(500).json({ message: error.message }); }
        });`),
    ).toEqual(ONCE);
  });
});

describe("after zod, joi and yup", () => {
  const SCHEMA = (by: string) => `const schema = ${by};`;
  const after = (schema: string, ask: string, test: string) =>
    answersOf(`${SCHEMA(schema)} ${ask}
      if (${test}) return res.status(422).json({ message: "Again" });
      res.json({ message: "Done" });`);
  const ZOD = `const { success, data } = schema.safeParse(req.body); if (!success) return res.sendStatus(400);`;
  const JOI = `const { error, value } = schema.validate(req.body); if (error) return res.sendStatus(400);`;
  const YUP = `try { await schema.validate(req.body); } catch (e) { return res.sendStatus(400); }`;

  it.each([
    ["z.object({ email: z.string().email() })", ZOD, "!req.body.email"],
    ["z.object({ email: z.string().min(1) })", ZOD, "!data.email"],
    ['z.object({ role: z.enum(["a", "b"]) })', ZOD, '!["a", "b"].includes(data.role)'],
    ["Joi.object({ email: Joi.string().required() })", JOI, "!req.body.email"],
    ["yup.object({ email: yup.string().required() })", YUP, "!req.body.email"],
  ])("%s", (schema, ask, test) => {
    expect(after(schema, ask, test).map((one) => one.slice(0, 3))).toEqual(["400", "200"]);
  });

  it.each([
    ["z.object({ email: z.string() })", ZOD, "!req.body.email"],
    ["z.object({ email: z.string().email().optional() })", ZOD, "!req.body.email"],
    ["Joi.object({ email: Joi.string() })", JOI, "!req.body.email"],
    ['Joi.object({ email: Joi.string().allow("").required() })', JOI, "!req.body.email"],
  ])("but not if it can be empty: %s", (schema, ask, test) => {
    expect(after(schema, ask, test)).toContain("422 Again");
  });
});

describe("after a question of the project itself", () => {
  it("is not asked again in a service", () => {
    expect(
      answersOf(`
        const create = async (email, password) => {
          if (!email || !password) throw new Error("Missing");
          if (password.length < 6) throw new Error("Short");
        };
        app.post("/api/x", async (req, res) => {
          if (!req.body.email || !req.body.password) return res.status(400).json({ message: "All" });
          const { email, password } = req.body;
          try { await create(email, password); res.json({ message: "Done" }); }
          catch (error) { res.status(500).json({ message: error.message }); }
        });`),
    ).toEqual(["400 All", "200 Done", "500 Short"]);
  });

  it("is asked again if the value has changed, or if only one way asked", () => {
    const ask = `if (!req.body.email) return res.status(422).json({ message: "Again" }); res.json({});`;
    expect(
      answersOf(
        `if (!req.body.email) return res.sendStatus(400); req.body.email = req.body.email.trim(); ${ask}`,
      ),
    ).toContain("422 Again");
    expect(
      answersOf(`if (req.query.a) { if (!req.body.email) return res.sendStatus(400); } ${ask}`),
    ).toContain("422 Again");
  });
});
