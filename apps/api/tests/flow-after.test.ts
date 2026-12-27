import { describe, expect, it } from "vitest";
import { isMessage, isSecretName } from "../src/scanner/texts.js";
import { allLines, traceApp, traceSources } from "./flow-code.js";

/** One button, one request: what the page does with the answer, and if there is none. */
function after(code: string, answer = `res.json({ ok: true })`) {
  const facts = traceApp(
    `import axios from "axios";
import { useState } from "react";
import toast from "react-hot-toast";
export default function App() {
  const [open, setOpen] = useState(true); const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  ${code}
  return <><button onClick={go}>x</button><p>{open ? "a" : "b"}{busy ? 1 : 2}</p><p>{error}</p></>;
}`,
    `import express from "express";
const app = express();
app.post("/api/x", (req, res) => { ${answer}; });
app.listen(4000);`,
  );
  return allLines(facts)
    .filter((line) => /^ {2}(\d|offline)/.test(line))
    .map((line) => line.trim());
}

const SEND = `const send = async () => {
    try { await axios.post("/api/x"); toast.success("Done"); } catch { toast.error("It did not work."); }
  };`;

describe("what comes after the answer", () => {
  it("is not what the code does without waiting for it", () => {
    expect(
      after(`const go = () => {
    axios.post("/api/x").then(() => toast.success("Done")).catch(() => toast.error("It did not work."));
    setOpen(false);
  };`),
    ).toEqual(["200 : message", 'offline: message "It did not work."']);
    expect(
      after(`${SEND}
  const go = () => { send(); toast.success("Sent"); setOpen(false); };`),
    ).toEqual(["200 : message", 'offline: message "It did not work."']);
  });

  it("is everything below, if the code waits for it", () => {
    const both = ["200 : message; update open", 'offline: message "It did not work."; update open'];
    expect(
      after(`${SEND}
  const go = async () => { await send(); setOpen(false); };`),
    ).toEqual(both);
    expect(
      after(`${SEND}
  const go = () => { send().then(() => setOpen(false)); };`),
    ).toEqual(both);
  });

  it("starts again when a promise is waited for later", () => {
    expect(
      after(`const send = async () => { await axios.post("/api/x"); };
  const go = async () => { const sent = send(); setOpen(false); await Promise.all([sent]); setBusy(true); };`),
    ).toEqual(["200 : update busy", "offline:"]);
  });

  it.each([
    ["error.response?.data?.message", '"Told you."', '"This is lost."'],
    // A chain that ended early does not read the rest of it.
    ["error.response?.data.message", '"Told you."', '"This is lost."'],
    ["error.response?.data?.errors?.[0]?.msg", '"This is lost."', '"This is lost."'],
    [
      "error.response?.data.errors?.map((one) => one.msg).join()",
      '"This is lost."',
      '"This is lost."',
    ],
  ])("reads %s", (text, told, lost) => {
    expect(
      after(
        `const go = async () => {
    try { await axios.post("/api/x"); } catch (error) { setError(${text} || "This is lost."); }
  };`,
        `res.status(400).json({ message: "Told you." })`,
      ),
    ).toEqual([`400 "Told you.": message ${told}`, `offline: message ${lost}`]);
  });

  it("knows that brackets end a chain", () => {
    expect(
      after(
        `const go = async () => {
    try { await axios.post("/api/x"); } catch (error) { setError((error.response?.data).message || "This is lost."); }
  };`,
        `res.status(400).json({ message: "Told you." })`,
      ),
    ).toEqual(['400 "Told you.": message "Told you."', "offline:"]);
  });

  it("reads no message in the error page of Express, and shows an empty one", () => {
    const code = `const go = async () => {
    try { await axios.post("/api/x"); }
    catch (error) { if (error.response) toast.error(error.response.data.message); else toast.error("This is lost."); }
  };`;
    expect(after(code, `throw new Error("Not for the user.")`)).toEqual([
      "500 : message",
      'offline: message "This is lost."',
    ]);
    expect(
      after(
        code.replace(
          "error.response.data.message",
          'error.response.data.message || "No reason given."',
        ),
        `res.sendStatus(403)`,
      ),
    ).toEqual(['403 : message "No reason given."', 'offline: message "This is lost."']);
  });

  it("cannot read a page as JSON", () => {
    const facts = after(
      `const go = async () => {
    try {
      const answer = await fetch("/api/x", { method: "POST" });
      const body = await answer.json();
      if (!answer.ok) return setError(body.message);
      setOpen(false);
    } catch { setError("The answer makes no sense."); }
  };`,
      `throw new Error("x")`,
    );
    expect(facts).toEqual([
      '500 : message "The answer makes no sense."',
      'offline: message "The answer makes no sense."',
    ]);
  });
});

describe("general ways to write a server", () => {
  const files = {
    "package.json": JSON.stringify({ dependencies: { express: "4", nodemailer: "6" } }),
    "mail.js": `const nodemailer = require("nodemailer");
exports.connect = () => {
  try { const transporter = nodemailer.createTransport({ host: process.env.MAIL_HOST }); return transporter; }
  catch (error) { console.log(error); }
};`,
    "index.js": `const express = require("express");
const jwt = require("jsonwebtoken");
const util = require("util");
const { connect } = require("./mail");
const transporter = connect();
const signedIn = async (req, res, next) => {
  try { req.user = await util.promisify(jwt.verify)(req.headers.authorization, process.env.KEY); next(); }
  catch (error) { res.status(401).json({ message: "Log in first." }); }
};
const allow = (...roles) => (req, res, next) => {
  if (roles.includes(req.user.role)) next();
  else res.status(401).json({ message: "Not for you." });
};
const app = express();
app.post("/mail", signedIn, allow("student", "admin"), async (req, res) => {
  try { await transporter.sendMail({ to: req.body.to }); res.json({ message: "Sent." }); }
  catch (error) { res.status(500).json({ message: "No mail today." }); }
});
app.listen(1);`,
  };

  it("finds the call behind promisify, the mail of a transport from a function, and a list of roles", () => {
    const [route] = traceSources(files).routes;
    expect(route?.steps.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "check signedIn",
      "library jwt.verify",
      "check allow",
      "controller ",
      "outside transporter.sendMail",
    ]);
    expect(route?.lock).toMatchObject({ login: "required", role: "student or admin" });
    expect(route?.endings.map(({ status, messages }) => `${status} ${messages.join()}`)).toEqual([
      "401 Log in first.",
      "401 Not for you.",
      "200 Sent.",
      "500 No mail today.",
    ]);
  });
});

describe("names and paths", () => {
  it.each([
    "/api/v1/teachers/changeApprovalStatus/:id/:studentId",
    "/student/appointment/getTeachersWithAppointments2",
    "useNotificationPreferencesMutation2Async",
  ])("%s is made of words", (name) => {
    expect(isSecretName(name)).toBe(false);
  });

  it.each([
    "/hooks/Xk29fPq7LmZ01vRtBc83NwYs/run",
    "3f9a1c0de47b82569ad0f1e2c3b4a5968778695a",
    "ghp_abcdefghijklmnopqrstuv",
    "/db/mongodb://name:word@host/x",
  ])("%s is a secret", (name) => {
    expect(isSecretName(name)).toBe(true);
  });

  it("is stricter with messages, which have blanks between their words", () => {
    expect(isMessage("changeApprovalStatusOfStudent2AndTeacher")).toBe(false);
    expect(isMessage("The status of the student was changed.")).toBe(true);
  });
});
