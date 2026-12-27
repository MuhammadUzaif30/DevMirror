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

describe("ways to tell the user", () => {
  it("knows the messages of antd and Chakra that come from a hook", () => {
    const page = (code: string) => (code2: string) =>
      allLines(
        traceApp(
          `import axios from "axios";
import { message, notification, App as Antd } from "antd";
import { useToast } from "@chakra-ui/react";
export default function App() {
  ${code}
  const go = async () => {
    try { await axios.post("/api/x"); } catch { ${code2} }
  };
  return <button onClick={go}>x</button>;
}`,
          `import express from "express";
const app = express();
app.post("/api/x", (req, res) => { res.json({ ok: true }); });
app.listen(4000);`,
        ),
      ).filter((line) => /^ {2}offline/.test(line));
    const lost = ['  offline: message "It is lost."'];
    expect(
      page("const [api, holder] = message.useMessage();")(
        `api.open({ type: "error", content: "It is lost." });`,
      ),
    ).toEqual(lost);
    expect(
      page("const [api, holder] = notification.useNotification();")(
        `api.error({ message: "Sorry", description: "It is lost." });`,
      ),
    ).toEqual(lost);
    expect(page("const { message } = Antd.useApp();")(`message.error("It is lost.");`)).toEqual(
      lost,
    );
    expect(
      page("const toast = useToast();")(`toast({ title: "It is lost.", status: "error" });`),
    ).toEqual(lost);
  });

  it("knows that a function which caught the error gives nothing back", () => {
    expect(
      after(`const send = async () => {
    try { return await axios.post("/api/x"); } catch (error) { console.log(error); }
  };
  const go = async () => {
    const { data } = await send();
    if (data.ok) setOpen(false); else toast.error("It did not work.");
  };`),
    ).toEqual(["200 : update open", "offline:"]);
  });

  it("takes navigate() while a page is shown for a redirect of that page", () => {
    const facts = traceApp(
      `import axios from "axios";
import { useState } from "react";
import { Routes, Route, useNavigate } from "react-router-dom";
function Home() {
  const navigate = useNavigate();
  const [user] = useState(localStorage.getItem("user"));
  const [open, setOpen] = useState(true);
  if (!user) return navigate("/login");
  const go = async () => { await axios.post("/api/x"); setOpen(false); };
  return <button onClick={go}>{open ? 1 : 2}</button>;
}
export default function App() {
  return <Routes><Route path="/" element={<Home />} /><Route path="/login" element={<p>In</p>} /></Routes>;
}`,
      `import express from "express";
const app = express();
app.post("/api/x", (req, res) => { res.json({ ok: true }); });
app.listen(4000);`,
    );
    expect(facts.pages.find(({ path }) => path === "/")?.lock.login).toBe("required");
    const lines = allLines(facts).filter((line) => /^ {2}(\d|offline)/.test(line));
    expect(lines.map((line) => line.trim())).toEqual(["200 : update open", "offline:"]);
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

describe("promises and callbacks of the server", () => {
  const endings = (code: string) =>
    traceSources({
      "package.json": JSON.stringify({ dependencies: { express: "4", mongoose: "6" } }),
      "index.js": `const express = require("express");
const mongoose = require("mongoose");
const Item = mongoose.model("Item", new mongoose.Schema({ name: { type: String, unique: true } }));
const app = express();
app.post("/:id", (req, res) => { ${code} });
app.listen(1);`,
    }).routes[0]?.endings.map(({ status, messages }) => `${status} ${messages.join()}`);

  it.each([
    [
      "then and catch",
      `Item.findById(req.params.id).then(() => res.json({ message: "Found." }))
        .catch(() => res.status(400).json({ message: "Failed." }));`,
    ],
    [
      "then with two functions",
      `Item.findById(req.params.id)
        .then(() => res.json({ message: "Found." }), () => res.status(400).json({ message: "Failed." }));`,
    ],
    [
      "a callback",
      `Item.findById(req.params.id, (error) => {
        if (error) return res.status(400).json({ message: "Failed." });
        res.json({ message: "Found." });
      });`,
    ],
    [
      "a callback of exec",
      `Item.findById(req.params.id).lean().exec((error) => {
        if (error) res.status(400).json({ message: "Failed." });
        else res.json({ message: "Found." });
      });`,
    ],
  ])("has both ends with %s", (_, code) => {
    expect(endings(code)?.sort()).toEqual(["200 Found.", "400 Failed."]);
  });

  it("keeps the errors of a saved document apart", () => {
    expect(
      endings(`const item = new Item({ name: req.body.name });
      item.save()
        .then(() => { res.status(201).json({ message: "Saved." }); })
        .catch((error) => {
          if (error.code === 11000) return res.status(409).json({ message: "That name is taken." });
          res.status(500).json({ message: "Failed." });
        });`)?.sort(),
    ).toEqual(["201 Saved.", "409 That name is taken.", "500 Failed."]);
  });
});

describe("callbacks and setup of the server", () => {
  const server = (code: string) =>
    traceSources({
      "package.json": JSON.stringify({
        dependencies: { express: "4", mongoose: "6", nodemailer: "6", cors: "2" },
      }),
      "index.js": `const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const mailer = require("nodemailer").createTransport({});
const Item = mongoose.model("Item", new mongoose.Schema({ name: String }));
const app = express();
${code}
app.listen(1);`,
    }).routes;

  it("runs a callback after the code that comes below the call", () => {
    const [route] = server(`app.post("/", (req, res) => {
  mailer.sendMail({}, (error) => { if (error) return res.send({ message: "No mail." }); res.send({ message: "Mail sent." }); });
  res.send({ message: "Registered." });
});`);
    expect(route?.endings.map(({ messages }) => messages)).toEqual([["Registered."]]);
  });

  it("does not run a callback on the way of an error that came before", () => {
    const [route] = server(`app.post("/", async (req, res) => {
  try {
    await Item.find();
    Item.findOne({}, (error, item) => { res.send({ message: "Found." }); });
  } catch { res.status(404).send({ message: "Failed." }); }
});`);
    expect(
      route?.endings.map(({ status, messages }) => `${status} ${messages.join()}`).sort(),
    ).toEqual(["200 Found.", "404 Failed."]);
  });

  it("does not list what only answers the questions of browsers before a request", () => {
    const routes = server(`app.options("*", cors());
app.get("/", (req, res) => { res.send("x"); });
app.options("/own", (req, res) => { res.send("y"); });`);
    expect(routes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /",
      "OPTIONS /own",
    ]);
  });
});

describe("a client with a base address that is a constant", () => {
  const strayOf = (config: string) =>
    traceApp(
      `import axios from "axios";
${config}
export const never = () => api.get("/items");
export default function App() { return <p>x</p>; }`,
      `import express from "express";
const app = express();
app.get("/api/items", (req, res) => { res.json([]); });
app.listen(4000);`,
    ).flows.flatMap(({ targets }) => targets.map(({ route, gap }) => (route ? "found" : gap)));

  it("is found for requests that nothing starts", () => {
    expect(strayOf(`const api = axios.create({ baseURL: "/api" });`)).toEqual(["found"]);
    expect(
      strayOf(
        `const BASE = "/api"; const config = { baseURL: BASE }; const api = axios.create(config);`,
      ),
    ).toEqual(["found"]);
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
