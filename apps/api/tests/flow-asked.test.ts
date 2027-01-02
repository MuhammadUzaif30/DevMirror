import { describe, expect, it } from "vitest";
import { presentFlow } from "../src/flows/present.js";
import { traceApp } from "./flow-code.js";

/** What a page has made sure of before it sends: then some answers never come back to it. */

const NEVER =
  "This page always sends what the server asks for here, so it does not get this answer.";
const SERVER = `app.post("/api/x", (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: "All fields are required" });
  if (password.length < 6) return res.status(400).json({ message: "Too short" });
  if (email === taken) return res.status(409).json({ message: "Email is taken" });
  res.json({ message: "Welcome" });
});`;
const HEAD = `{ method: "POST", headers: { "Content-Type": "application/json" }, body:`;
const SEND = `const res = await fetch("/api/x", ${HEAD} JSON.stringify({ email, password }) });
  const data = await res.json(); if (!res.ok) return toast.error(data.message); toast.success("Hi");`;
const INPUTS = `<input value={email} onChange={(e) => setEmail(e.target.value)} />
  <input value={password} onChange={(e) => setPassword(e.target.value)} />`;

/** The messages of the server that this page never gets. */
function never(
  run: string,
  { more = "", jsx = INPUTS, server = SERVER, form = "", outside = "" } = {},
): string[] {
  const facts = traceApp(
    `import { useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Toaster } from "sonner";
${outside}
export default function App() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [data, setData] = useState({ email: "", password: "" });
  const change = (e) => setData({ ...data, [e.target.name]: e.target.value });
  ${more}
  const send = async (event) => { event.preventDefault(); ${run} };
  return <form onSubmit={send} ${form}>${jsx}<button>Send</button><Toaster /></form>;
}`,
    {
      "package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "server.js": `const express = require("express"); const app = express();
app.use(express.json()); const taken = process.env.TAKEN;
${server}
app.listen(4000);`,
    },
  );
  const [flow] = facts.flows;
  if (!flow) throw new Error("no request");
  const shown = presentFlow(
    { analysisId: "1", commitSha: "2" },
    { ...facts, flow },
    (path) => path,
  );
  const endings = shown.targets.flatMap((target) => target.endings);
  expect(endings.find(({ messages }) => messages.includes("Email is taken"))?.screen.sentence).toBe(
    "The user sees “Email is taken”.",
  );
  return endings
    .filter(({ screen }) => screen.sentence === NEVER)
    .flatMap(({ messages }) => messages);
}

const ALL = "All fields are required";

describe("a page that checks its own form", () => {
  it.each([
    `if (!email || !password) return toast.error("Please fill in everything");`,
    `if (!email) { toast.error("No email"); return; } if (!password) return;`,
    `if (email === "" || password === "") return;`,
    `if (!email.trim() || password.trim() === "") return;`,
    `if (!(email && password)) return;`,
    `if (email.length === 0 || password.length < 1) return;`,
  ])("does not get the answer about it: %s", (check) => {
    expect(never(`${check} ${SEND}`)).toEqual([ALL]);
  });

  it("knows how long something is", () => {
    const check = `if (!email) return;`;
    expect(never(`${check} if (password.length < 6) return; ${SEND}`)).toEqual([ALL, "Too short"]);
    expect(never(`${check} if (password.length <= 7) return; ${SEND}`)).toEqual([ALL, "Too short"]);
    expect(never(`${check} if (password.length < 5) return; ${SEND}`)).toEqual([ALL]);
  });

  it("can ask in a function of its own", () => {
    const more = `const isValid = () => {
    if (!email) { toast.error("No email"); return false; }
    if (!password) return false;
    return true;
  };`;
    expect(never(`if (!isValid()) return; ${SEND}`, { more })).toEqual([ALL]);
    expect(never(`const ok = isValid(); if (ok) { ${SEND} }`, { more })).toEqual([ALL]);
    expect(never(`if (isValid() === true) { ${SEND} }`, { more })).toEqual([ALL]);
    // Nobody looks at what came out.
    expect(never(`isValid(); ${SEND}`, { more })).toEqual([]);
    expect(never(`if (isValid()) return; ${SEND}`, { more })).toEqual([]);
  });

  it("can keep everything in one object", () => {
    const jsx = `<input name="email" value={data.email} onChange={change} />
  <input name="password" value={data.password} onChange={change} />`;
    const send = `const res = await axios.post("/api/x", data).catch((e) => toast.error(e.response.data.message));`;
    expect(never(`if (!data.email || !data.password) return; ${send}`, { jsx })).toEqual([ALL]);
    const empty = `const [form, setForm] = useState({});
  const type = (e) => setForm({ ...form, [e.target.id]: e.target.value });`;
    const ids = `<input id="email" onChange={type} /><input id="password" onChange={type} />`;
    const sendForm = send.replace("data)", "form)");
    expect(
      never(`if (!form.email || !form.password) return; ${sendForm}`, { jsx: ids, more: empty }),
    ).toEqual([ALL]);
    expect(never(sendForm, { jsx: ids, more: empty })).toEqual([]);
  });

  it("gets every answer if it has asked for less, or for nothing", () => {
    expect(never(SEND)).toEqual([]);
    expect(never(`if (!email) return; ${SEND}`)).toEqual([]);
    expect(never(`if (!email && !password) return; ${SEND}`)).toEqual([]);
    expect(never(`if (!email || !password) toast.error("Hm"); ${SEND}`)).toEqual([]);
    // Another button of the same page sends without asking.
    const more = `const go = async () => { ${SEND} };`;
    expect(never(`if (email && password) go(); else return;`, { more })).toEqual([ALL]);
    expect(never(`if (email && password) go(); else go();`, { more })).toEqual([]);
  });

  it("gets every answer if the server may not read the body as it is", () => {
    const check = "if (!email || !password) return;";
    const plain = SEND.replace(`headers: { "Content-Type": "application/json" },`, "");
    expect(never(`${check} ${plain}`)).toEqual([]);
    const other = SEND.replace("{ email, password }", "{ mail: email, password }");
    expect(never(`${check} ${other}`)).toEqual([]);
  });

  it("gets the answer if the server asks for more than that", () => {
    const check = "if (!email || !password) return;";
    const trimmed = SERVER.replace("!email ||", "!email.trim() ||");
    expect(never(`${check} ${SEND}`, { server: trimmed })).toEqual([]);
    const own = "if (!email.trim() || !password) return;";
    expect(never(`${own} ${SEND}`, { server: trimmed })).toEqual([ALL]);
    const sent = SEND.replace("{ email, password }", "{ email: email.trim(), password }");
    expect(never(`${check} ${sent}`)).toEqual([]);
    expect(never(`${own} ${sent}`)).toEqual([ALL]);
    const both = SERVER.replace("!password)", "!password || req.body.code !== taken)");
    expect(never(`${check} ${SEND}`, { server: both })).toEqual([]);
  });
});

describe("a form that the browser does not send without its fields", () => {
  const required = INPUTS.replaceAll(" />", " required />");

  it("does not get the answer about them", () => {
    expect(never(SEND, { jsx: required })).toEqual([ALL]);
    const input = `const Input = (props) => <label><input {...props} /></label>;`;
    const own = required.replaceAll("<input", "<Input");
    expect(never(SEND, { jsx: own, outside: input })).toEqual([ALL]);
  });

  it("gets it if one of them can be missing", () => {
    expect(never(SEND, { jsx: required.replace(" required", "") })).toEqual([]);
    expect(never(SEND, { jsx: required, form: "noValidate" })).toEqual([]);
    expect(never(SEND, { jsx: required.replaceAll(" required", " required={false}") })).toEqual([]);
    const some = required.replace(/<input value={password}.*/s, (one) => `{email && ${one}}`);
    expect(never(SEND, { jsx: some })).toEqual([]);
    // This button does not send the form, and nobody is asked. It comes first in the list.
    const button = `${required}<button type="button" onClick={send}>Later</button>`;
    expect(never(SEND, { jsx: button })).toEqual([]);
  });

  it("knows which field is which if one function writes all of them", () => {
    const send = SEND.replace("{ email, password }", "data")
      .replaceAll("const data", "const got")
      .replaceAll("data.message", "got.message");
    const input = (name: string, rest = "") =>
      `<input name="${name}" value={data.${name}} onChange={change} ${rest} />`;
    const both = input("email", "required") + input("password", "required");
    expect(never(send, { jsx: both })).toEqual([ALL]);
    expect(never(send, { jsx: input("email", "required") + input("password") })).toEqual([]);
  });
});

it("says so if a request goes to a route that does not exist", () => {
  const facts = traceApp(
    `export default function App() { return <button onClick={() => fetch("/api/nothing")}>Go</button>; }`,
    `const app = require("express")(); app.get("/api/something", (req, res) => res.json({})); app.listen(4000);`,
  );
  const [flow] = facts.flows;
  if (!flow) throw new Error("no request");
  const shown = presentFlow(
    { analysisId: "1", commitSha: "2" },
    { ...facts, flow },
    (path) => path,
  );
  expect(JSON.stringify(shown)).toContain("No route answers this, as far as the code shows.");
});
