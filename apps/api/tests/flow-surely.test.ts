import { describe, expect, it } from "vitest";
import { effectSentence } from "../src/flows/words.js";
import { allLines, traceApp, traceSources } from "./flow-code.js";

/** What is shown without a "could" happens. Each rule here has come from a stranger's project. */

const serverOf = (code: string, express = "5", more: Record<string, string> = {}) =>
  traceSources({
    "package.json": JSON.stringify({ dependencies: { express, mongoose: "8" } }),
    "index.js": `const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { check, validationResult } = require("express-validator");
const app = express();
app.use(express.json());
const Order = mongoose.model("Order", new mongoose.Schema({ name: String }));
${code}
app.listen(4000);`,
    ...more,
  });

const answers = (code: string, express?: string, more?: Record<string, string>) =>
  (serverOf(code, express, more).routes[0]?.endings ?? []).map(({ status, messages }) =>
    `${status} ${messages.join("|")}`.trim(),
  );

/** What the page does after each answer of `POST /api/x`, and last if there is none. */
const seen = (files: Record<string, string> | string, api: string, express = "5") => {
  const facts = traceApp(files, {
    "package.json": JSON.stringify({ dependencies: { express } }),
    "server.js": `const express = require("express");
const app = express();
app.use(express.json());
${api}
app.listen(4000);`,
  });
  return allLines(facts)
    .filter((line) => /^ {2}(\d{3}|\?|offline)/.test(line))
    .map((line) => line.trim());
};
const page = (run: string, more = "", jsx = "") => `
import { useEffect, useState } from "react";
import axios from "axios";
import { toast } from "react-toastify";
export default function App() {
  const [items, setItems] = useState([]);
  const [count, setCount] = useState(0);
  ${more}
  const send = async () => { ${run} };
  return <div><button onClick={send}>Send</button>${jsx}</div>;
}`;
const post = (body = "{}") =>
  `await fetch("/api/x", { method: "POST", body: JSON.stringify(${body}) })`;
const NO = `app.post("/api/x", (req, res) => res.status(400).json({ message: "No" }));`;

describe("a field that can be false or 0", () => {
  const then = (rule: string, test: string) =>
    answers(`app.post("/x", ${rule}, (req, res) => {
  const { isAdmin, price, name } = req.body;
  if (!validationResult(req).isEmpty()) return res.sendStatus(400);
  if (${test}) return res.status(401).json({ message: "Again" });
  res.json({ message: "Done" });
});`);

  it.each([
    ['check("isAdmin").notEmpty()', "!isAdmin"],
    ['check("isAdmin").exists()', "!isAdmin"],
    ['check("price").not().isEmpty()', "!price"],
  ])("%s lets it through: %s", (rule, test) => {
    expect(then(rule, test)).toEqual(["400", "401 Again", "200 Done"]);
  });

  it.each([
    ['check("name").notEmpty()', "!name"],
    ['check("isAdmin").isString().notEmpty()', "!isAdmin"],
    ['check("isAdmin").trim().notEmpty()', "!isAdmin"],
    ['check("price").isLength({ min: 6 })', "!price"],
  ])("%s does not: %s", (rule, test) => {
    expect(then(rule, test)).toEqual(["400", "200 Done"]);
  });
});

describe("the status of an answer", () => {
  it.each([
    ['const { StatusCodes } = require("http-status-codes");', "StatusCodes.NOT_FOUND"],
    ['const httpStatus = require("http-status");', "httpStatus.NOT_FOUND"],
    ['const { status } = require("http-status");', "status.NOT_FOUND"],
  ])("is a constant of a package: %s", (load, status) => {
    expect(
      answers(
        `${load} app.get("/x", (req, res) => res.status(${status}).json({ message: "No" }));`,
      ),
    ).toEqual(["404 No"]);
  });

  it("is no success if it is not known", () => {
    const lines = seen(
      page(`const res = ${post()}; if (res.ok) toast.success("Done"); else toast.error("No");`),
      `app.post("/api/x", (req, res) => res.status(require("./codes")[req.body.a]).json({}));`,
    );
    expect(lines[0]).toBe("? : screen_unknown");
  });
});

describe("what res.json() really sends", () => {
  it("has no message of an error in it", () => {
    const lines = seen(
      page(
        `const res = ${post()}; const data = await res.json(); toast.error(data.error.message);`,
      ),
      `app.post("/api/x", (req, res) => {
  try { throw new Error("Secret reason"); } catch (error) { res.status(500).json({ error }); }
});`,
    );
    expect(lines.join("\n")).not.toContain("Secret reason");
  });

  it("has what a class makes of itself", () => {
    const code = `class Problem extends Error {
  toJSON() { return { message: this.message }; }
}
app.get("/x", (req, res) => res.status(400).json(new Problem("Too late")));`;
    expect(answers(code)).toEqual(["400 Too late"]);
    expect(answers(code.replace("toJSON", "other"))).toEqual(["400"]);
  });

  it("is an error if the first of two values is no status, but only in Express 4", () => {
    const code = `app.get("/x", (req, res) => {
  try { res.status(201).json(true, { message: "Saved" }); }
  catch (error) { res.status(500).json({ message: "Broken" }); }
});`;
    expect(answers(code, "4")).toEqual(["500 Broken"]);
    expect(answers(code, "5")).toEqual(["201"]);
  });

  it("has the lists that express-validator makes, under any of their names", () => {
    expect(
      answers(`app.get("/x", (req, res) =>
  res.status(401).json({ success: false, errors: [{ msg: "Token is not valid" }] }));`),
    ).toEqual(["401 Token is not valid"]);
    expect(
      answers(`app.get("/x", (req, res) => res.status(400).json({ errors: "No such student" }));`),
    ).toEqual(["400 No such student"]);
  });
});

describe("names that are not there", () => {
  const code = (inner: string) => `app.post("/x", async (req, res) => {
  ${inner}
});`;

  it("ends with an error, in a catch that asks for a name of its try", () => {
    const work = (first: string, second: string) =>
      code(`${first}
  try { ${second} await Order.create(req.body); done = true; res.json({ done }); }
  catch (error) { res.status(500).json({ done, message: "Broken" }); }`);
    expect(answers(work("", "let done = false;"), "4")).toEqual(["200"]);
    expect(answers(work("let done = false;", ""), "4")).toEqual(["200", "500 Broken"]);
    // `var` is there for the whole function.
    expect(answers(work("", "var done = false;"), "4")).toEqual(["200", "500 Broken"]);
  });

  it("ends with an error if nothing makes it", () => {
    const work = code(`try { const at = date.now(); res.json({ at }); }
  catch { res.status(500).json({ message: "Broken" }); }`);
    expect(answers(work)).toEqual(["500 Broken"]);
    expect(answers(`const date = Date; ${work}`)).toEqual(["200"]);
  });

  it("is empty if nothing puts it into the request", () => {
    const work = code(`if (!req.student) return res.status(401).json({ message: "Who?" });
  res.json({ message: "Done" });`);
    expect(answers(work)).toEqual(["401 Who?"]);
    expect(
      answers(`app.use((req, res, next) => { req.student = { id: 1 }; next(); }); ${work}`),
    ).toEqual(["200 Done"]);
  });
});

describe("a token that was verified", () => {
  const work = (payload: string, test: string) =>
    answers(`app.post("/x", (req, res) => {
  try {
    const user = jwt.verify(req.headers.authorization, "k");
    if (${test}) return res.status(403).json({ message: "Strange" });
    res.json({ message: "Done" });
  } catch { res.status(401).json({ message: "Who?" }); }
});
const sign = (user) => jwt.sign(${payload}, "k");`);

  it("is never empty and has the ID that is always in it", () => {
    expect(work("{ id: user._id }", "!user")).toEqual(["200 Done", "401 Who?"]);
    expect(work("{ id: user._id }", "!user.id")).toEqual(["200 Done", "401 Who?"]);
  });

  it("can have no other field", () => {
    expect(work("{ id: user._id }", "!user.role")).toContain("403 Strange");
    expect(work("user", "!user.id")).toContain("403 Strange");
  });
});

describe("a login that the work asks for by itself", () => {
  const lock = (path: string, field: string) =>
    serverOf(`app.post("${path}", (req, res) => {
  const { ${field} } = req.body;
  const user = jwt.verify(${field}, "k");
  res.json({ id: user.id });
});`).routes[0]?.lock.login;

  it("is not known, and is not called open", () => {
    expect(lock("/students/me", "token")).toBe("unknown");
    expect(lock("/reset-password", "token")).toBe("not_required");
    expect(lock("/google", "credential")).toBe("not_required");
  });
});

describe("a message of a package", () => {
  it("does not appear without the part that shows it", () => {
    const main = (toaster: string) => `import { createRoot } from "react-dom/client";
import { ToastContainer } from "react-toastify";
import App from "./App.jsx";
createRoot(document.getElementById("root")).render(<><App />${toaster}</>);`;
    const app = page(`${post()}; toast.error("Too bad");`);
    const lines = (toaster: string) => seen({ "main.jsx": main(toaster), "App.jsx": app }, NO);
    expect(lines("<ToastContainer />")[0]).toBe('400 "No": message "Too bad"');
    expect(lines("")[0]).toBe('400 "No":');
  });

  it("waits for the next page if that one has the part", () => {
    const app = (
      second: string,
    ) => `import { BrowserRouter, Routes, Route, useNavigate } from "react-router-dom";
import { toast, ToastContainer } from "react-toastify";
function First() {
  const navigate = useNavigate();
  const send = async () => { ${post()}; toast.error("Too bad"); navigate("/second"); };
  return <button onClick={send}>Send</button>;
}
const Second = () => <p>Hello${second}</p>;
export default () => <BrowserRouter><Routes>
  <Route path="/" element={<First />} /><Route path="/second" element={<Second />} />
</Routes></BrowserRouter>;`;
    const main = `import { createRoot } from "react-dom/client";
import App from "./App.jsx";
createRoot(document.getElementById("root")).render(<App />);`;
    const first = (second: string) => seen({ "main.jsx": main, "App.jsx": app(second) }, NO)[0];
    expect(first("<ToastContainer />")).toBe('400 "No": go_to "/second"; message "Too bad"');
    expect(first("")).toBe('400 "No": go_to "/second"');
  });

  it("shows no list that express-validator has made, but its texts", () => {
    const first = (value: string) =>
      seen(
        page(`const res = ${post()}; const data = await res.json(); toast.error(${value});`),
        `const { body, validationResult } = require("express-validator");
app.post("/api/x", body("name").notEmpty(), (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  res.sendStatus(200);
});`,
      )[0];
    expect(first("data.errors")).toBe("400  +:");
    expect(first("`${data.errors[0].msg}`")).toBe("400  +: message");
  });

  it.each(["data", "data.list", "{ message: data.message }"])("shows no %s", (value) => {
    const lines = seen(
      page(`const res = ${post()}; const data = await res.json(); toast.error(${value});`),
      `app.post("/api/x", (req, res) => res.status(400).json({ message: "No", list: ["a"] }));`,
    );
    expect(lines[0]).toBe('400 "No":');
  });
});

describe("an answer that is only text", () => {
  const api = `app.post("/api/x", (req, res) => res.status(500).send("Server error"));`;

  it("cannot be read as JSON", () => {
    const run = `const res = ${post()}; const data = await res.json(); toast.error("Later");`;
    expect(seen(page(run), api)[0]).toBe('500 "Server error":');
    expect(seen(page(`try { ${run} } catch { toast.error("Caught"); }`), api)[0]).toBe(
      '500 "Server error": message "Caught"',
    );
  });

  it("can be read as text, and by axios", () => {
    const text = `const res = ${post()}; toast.error(await res.text());`;
    expect(seen(page(text), api)[0]).toBe('500 "Server error": message "Server error"');
    const axios = `try { await axios.post("/api/x", {}); } catch (e) { toast.error(e.response.data); }`;
    expect(seen(page(axios), api)[0]).toBe('500 "Server error": message "Server error"');
  });
});

describe("several requests of one page", () => {
  const api = `app.post("/api/x", (req, res) => res.status(400).json({ message: "No" }));
app.get("/api/users", (req, res) => res.status(401).json({ message: "Who?" }));`;
  const users = `const loadUsers = async () => {
    const res = await fetch("/api/users");
    if (!res.ok) { toast.error("No users"); return; }
    setCount((await res.json()).length);
  };
  const all = async () => { const res = await fetch("/api/users"); return res.json(); };
  const countUsers = async () => { const list = await all(); setCount(list.length); };
  const save = async () => { ${post()}; setItems([1]); };`;
  const after = (run: string) => seen(page(run, users), api)[0];

  it("do not get the messages and the changes of each other", () => {
    expect(after("save(); loadUsers();")).toBe('400 "No": update items');
    expect(after("save(); countUsers();")).toBe('400 "No": update items');
  });

  it("share what is done once all are there", () => {
    const run = `const [a, b] = await Promise.all([${post().slice(6)}, fetch("/api/users")]); setItems([a.status, b.status]);`;
    expect(after(run)).toBe('400 "No": update items');
  });

  it("say only that the next one is sent, not what its answer does", () => {
    expect(after("await save(); await loadUsers();")).toBe('400 "No": reload; update items');
  });
});

describe("a page that breaks", () => {
  const api = `app.post("/api/x", (req, res) => res.status(400).json({ message: "No" }));`;
  const load = `const res = ${post()}; const data = await res.json(); setItems(data.list);`;

  it("is not described", () => {
    const list = "{items.map((one) => <p key={one}>{one}</p>)}";
    expect(seen(page(load, "", list), api)[0]).toBe('400 "No": screen_unknown');
    const careful = "{items?.map((one) => <p key={one}>{one}</p>)}";
    expect(seen(page(load, "", careful), api)[0]).toBe('400 "No": update items');
  });
});

describe("a reaction that is not sure", () => {
  const api = `app.post("/api/x", (req, res) => res.status(400).json({ message: "No" }));
app.get("/api/users", (req, res) => res.status(500).json({ message: "Broken" }));`;
  const first = (code: string) => seen(code, api)[0];
  const SURE = '400 "No": ';

  it("is left out, and nothing else is claimed", () => {
    const run = (test: string) => `${post()}; setCount(1); if (${test}) toast.error("Too bad");`;
    expect(first(page(run("Math.random() > 0.5")))).toBe(`${SURE}screen_unknown`);
    expect(first(page(run("true")))).toBe(`${SURE}message "Too bad"; update count`);
  });

  it("does not hide the one that is sure", () => {
    const run = `${post()}; alert("Too bad");
    if (Math.random() > 0.5) toast.error("Much too bad");`;
    expect(first(page(run))).toBe(`${SURE}message "Too bad"`);
  });

  it("can be a value that is no text: then the package shows nothing", () => {
    const from = (value: string) =>
      seen(
        page(`const res = ${post()}; const data = await res.json(); toast.error(${value});`),
        `const { look } = require("some-package");
app.post("/api/x", (req, res) => res.status(400).json({ error: look(req.body) }));`,
      )[0];
    expect(from("data.error")).toBe("400  +: screen_unknown");
    expect(from("String(data.error)")).toBe("400  +: message");
  });

  it("does not say that nobody is told if the page may break", () => {
    const run = `${post()}; setItems(undefined);`;
    const shows = (jsx: string) => first(page(run, "", jsx));
    expect(shows("{Math.random() > 0.5 && <p>{items.length}</p>}")).toBe(`${SURE}screen_unknown`);
    expect(shows("{Math.random() > 0.5 && <p>{items?.length}</p>}")).toBe(`${SURE}update items`);
  });

  it("does not say so either if the page sends something whenever it is shown", () => {
    const run = `setCount(1); ${post()}; setCount(0);`;
    const check = `const check = async () => {
    const res = await fetch("/api/users");
    if (res.ok) window.location.href = "/home";
  };`;
    expect(first(page(run, check))).toBe(`${SURE}update count`);
    expect(first(page(run, `${check} if (localStorage.getItem("token")) check();`))).toBe(
      `${SURE}screen_unknown`,
    );
  });

  it("does not take a title for a message while something loads", () => {
    const lines = (title: string) =>
      seen(
        `import { useEffect, useState } from "react";
export default function App() {
  const [isLoading, setLoading] = useState(true);
  useEffect(() => { fetch("/api/x", { method: "POST" }).then(() => setLoading(false)); }, []);
  return isLoading ? <i /> : <h2>${title}</h2>;
}`,
        api,
      )[0];
    expect(lines("Write your review")).toBe(`${SURE}screen_unknown`);
    expect(lines("Something went wrong")).toBe(
      `${SURE}message "Something went wrong"; update isLoading`,
    );
  });
});

describe("who may open a page", () => {
  const lock = (element: string, orders = "return <p>Orders</p>;") =>
    traceApp(`import { BrowserRouter, Routes, Route } from "react-router-dom";
function Orders() { ${orders} }
const Out = () => <p>Please log in</p>;
export default function App() {
  const token = localStorage.getItem("token");
  return <BrowserRouter><Routes><Route path="/orders" element={${element}} /></Routes></BrowserRouter>;
}`).pages.find(({ path }) => path === "/orders")?.lock.login;

  it("needs a login if only the other part is shown without one", () => {
    expect(lock("token ? <Orders /> : <Out />")).toBe("required");
    expect(lock("<Orders />")).toBe("not_required");
  });

  it("is not known if the page breaks without what the browser has kept", () => {
    const read = (dot: string) =>
      `const user = JSON.parse(localStorage.getItem("user")); return <p>{user${dot}name}</p>;`;
    expect(lock("<Orders />", read("."))).toBe("unknown");
    expect(lock("<Orders />", read("?."))).toBe("not_required");
    // It has asked before it reads, and has something else for everybody new.
    const cart = `const kept = localStorage.getItem("cart")
      ? JSON.parse(localStorage.getItem("cart")) : { items: [] };
    return <p>{kept.items.length}</p>;`;
    expect(lock("<Orders />", cart)).toBe("not_required");
    const none = cart.replace("{ items: [] }", "null");
    expect(lock("<Orders />", none)).toBe("unknown");
    expect(lock("<Orders />", none.replace("kept.items", "kept?.items"))).toBe("not_required");
  });
});

it("says that a message is only possible", () => {
  const effect = { kind: "message" as const, text: "Saved", names: [], place: null };
  expect(effectSentence({ ...effect, certain: true })).toBe("The user sees “Saved”.");
  expect(effectSentence({ ...effect, certain: false })).toBe("The user could see “Saved”.");
});

describe("a name that is made for every file", () => {
  const api = (made: string, more?: Record<string, string>, pack = "") =>
    answers(
      `${pack}
${made}
app.post("/x", (req, res) => {
  try { io.emit("new"); res.json({ message: "All saved" }); }
  catch (error) { res.status(500).json({ message: "Broken" }); }
});`,
      "5",
      more,
    );

  it.each([
    "global.io = make();",
    "globalThis.io = make();",
    'global["io"] = make();',
    "const key = make(); global[key] = 1;",
    "Object.assign(global, { io: make() });",
    'Object.defineProperty(global, "io", { value: make() });',
    'require("some-package/global");',
  ])("is there: %s", (made) => {
    expect(api(`const make = require("some-package"); ${made}`)).toContain("200 All saved");
  });

  it("is there if another file makes it, and is missing if nobody does", () => {
    const other = { "io.js": `global.io = require("socket.io")();` };
    expect(api(`require("./io");`, other)).toContain("200 All saved");
    expect(api("")).toEqual(["500 Broken"]);
    // Reading something else from it makes no name.
    expect(api("if (global.gc) global.gc();")).toEqual(["500 Broken"]);
  });

  it("is missing whatever the website calls its own things", () => {
    const react = JSON.stringify({ name: "web", dependencies: { react: "19", "react-dom": "19" } });
    const website = (code: string) => ({
      "web/package.json": react,
      "web/src/main.jsx": `import { createRoot } from "react-dom/client";
import "some-polyfill";
${code}
if (typeof window !== "undefined") start(window);`,
    });
    for (const code of [
      `const root = createRoot(document.getElementById("root")); root.render(<p>Hi</p>);`,
      `const at = document.getElementById("root"); createRoot(at).render(<p>Hi</p>); use(globalThis);`,
    ]) {
      expect(api("", website(code))).toEqual(["500 Broken"]);
    }
    // On the server, a name of its own is no `global` either.
    expect(api("const root = make(); use(root);")).toEqual(["500 Broken"]);
    expect(api("use(root);")).toContain("200 All saved");
  });
});

describe("an answer that is sent in one chain", () => {
  const send = (chain: string) =>
    answers(`app.post("/x", (req, res) => {
  if (!req.body.name) return res.status(400).json({ message: "No name" });
  ${chain}
});`);

  it.each([
    `res.cookie("token", "a", { httpOnly: true }).json({ message: "Hello" });`,
    `res.status(200).cookie("token", "a").json({ message: "Hello" });`,
    `res.cookie("a", "b").cookie("c", "d").status(200).json({ message: "Hello" });`,
    `res.clearCookie("token").status(200).json({ message: "Hello" });`,
    `res.set("X-Total", "3").header("a", "b").type("json").send({ message: "Hello" });`,
    `res.cookie("token", "a"); res.json({ message: "Hello" });`,
  ])("is there: %s", (chain) => {
    expect(send(chain)).toEqual(["400 No name", "200 Hello"]);
  });
});

it("a request has what a package for uploads gives to it", () => {
  const upload = (setup: string) =>
    answers(`${setup}
app.post("/x", (req, res) => { req.busboy.on("file", () => {}); res.json({ message: "Uploaded" }); });`);
  expect(upload(`app.use(require("connect-busboy")());`)).toEqual(["200 Uploaded"]);
});

describe("a page that waits for something", () => {
  const ROUTES = `<Routes><Route path="/" element={token ? <Home /> : <Load />} /><Route path="/cart" element={<Cart />} /><Route path="/join" element={token ? <Navigate to="/" /> : <Load />} /><Route path="/other" element={!token ? <Load /> : <Cart />} /><Route path="/own" element={token ? <Cart /> : <Load />} /></Routes>`;
  const locks = (element: string, hooks = "") =>
    traceApp(
      `import { BrowserRouter, Navigate, Routes, Route } from "react-router-dom";
import { useEffect, useState } from "react";
const Home = () => <p>My home is here</p>;
const Cart = () => <p>My cart is here</p>;
const Load = () => <p>Loading it now</p>;
export default function App() {
  const [user, setUser] = useState(undefined);
  const [authReady, setReady] = useState(false);
  const token = localStorage.getItem("token");
  useEffect(() => { fetch("/api/me").then((res) => res.json()).then(setUser).finally(() => setReady(true)); }, []);
  ${hooks}
  return <BrowserRouter>{${element.replace(/\ball\b/, ROUTES)}}</BrowserRouter>;
}`,
      `const app = require("express")(); app.get("/api/me", (req, res) => res.json({ id: 1 })); app.listen(1);`,
    ).pages.map(({ path, lock }) => `${path} ${lock.login}`);

  it.each(["authReady ? all : <Load />", "!authReady ? <Load /> : all", "authReady && all"])(
    "needs no login for that: %s",
    (element) => {
      expect(locks(element)).toContain("/cart not_required");
    },
  );

  it.each(["user !== undefined && all", "user === undefined ? <Load /> : all", "user && all"])(
    "may need one, and nobody can say it: %s",
    (element) => {
      expect(locks(element)).toContain("/cart unknown");
    },
  );

  it("is not open to everyone if visitors get something else instead", () => {
    expect(locks("true && all")).toContain("/other unknown");
    expect(locks("true && all")).toContain("/join not_required");
  });

  it("needs one if the browser has to keep it, but `/` can have another page for visitors", () => {
    expect(locks("true && all")).toEqual(
      expect.arrayContaining(["/ unknown", "/cart not_required", "/own required"]),
    );
  });
});

describe("who is told may be unknown", () => {
  const SURE = '400 "No": ';
  const first = (run: string, more = "", jsx = "") =>
    seen(
      `import { useRef } from "react"; import { Snackbar } from "@mui/material"; import { show, useAlert } from "some-alerts"; import gone from "./gone";
let memory = { toasts: [] };
${page(`const res = ${post()}; if (!res.ok) { ${run} }`, more, jsx)}`,
      NO,
    )[0];

  it.each([
    'show("Too bad");',
    'gone("Too bad");',
    'warning.error("Too bad");',
    'box.current.textContent = "Too bad";',
    "box.current.showModal();",
    'document.getElementById("a").innerText = "Too bad";',
    'window.confirm("Too bad");',
    'window.M.toast({ html: "Too bad" });',
    "memory = { toasts: [1] };",
    'box.current.classList.remove("hidden");',
    'document.getElementById("a").classList.add("shown");',
    'warning.push("Too bad");',
  ])("%s", (run) => {
    const more = "const box = useRef(null); const warning = useAlert();";
    expect(first(run, more, "<p ref={box} />")).toBe(`${SURE}screen_unknown`);
  });

  it.each([
    '<p className={count ? "block" : "hidden"}>It failed</p>',
    '<p style={{ display: count ? "block" : "none" }}>It failed</p>',
    "<p hidden={!count}>It failed</p>",
    "<input placeholder={count} />",
    "<input readOnly value={count} />",
    '<Snackbar className={count ? "" : "hidden"} />',
  ])("words that are hidden until then: %s", (jsx) => {
    expect(first("setCount(1);", "", jsx)).toBe(`${SURE}screen_unknown`);
  });

  it("and an input that is filled, or a look that stays, tells nothing", () => {
    const jsx = '<p className={items.length ? "block" : "hidden"}>It failed</p>';
    expect(first("setCount(1);", "", jsx)).toBe(`${SURE}update count`);
    expect(first("setCount(1);", "", "<input value={count} />")).toBe(`${SURE}update count`);
  });

  it("after a success, too: only a change of the page is still said", () => {
    const after = (run: string) =>
      seen(
        `import { show } from "some-alerts";
${page(`await ${post().slice(6)}; ${run}`)}`,
        `app.post("/api/x", (req, res) => res.json({ message: "Yes" }));`,
      )[0];
    expect(after('show("Saved");')).toBe('200 "Yes": screen_unknown');
    expect(after('show("Saved"); setCount(1);')).toBe('200 "Yes": update count');
    expect(after('console.log("Saved");')).toBe('200 "Yes":');
  });

  it("also if a part of a package gets something new", () => {
    expect(first("setCount(1);", "", "<Snackbar open={count > 0} message={count} />")).toBe(
      `${SURE}screen_unknown`,
    );
    expect(first("setCount(1);", "", "<Snackbar open={items.length > 0} />")).toBe(
      `${SURE}update count`,
    );
  });

  it.each([
    'console.log("Too bad");',
    "const text = (await res.json()).message.trim().split(1);",
    'localStorage.setItem("a", "b");',
    "box.current.focus(); box.current.reset();",
    'warning.list.join(",");',
    "let own = { a: 1 }; own = { a: 2 };",
  ])("but this shows nothing: %s", (run) => {
    const more = "const box = useRef(null); const warning = useAlert();";
    expect(first(run, more, "<p ref={box} />")).toBe(SURE.trim());
  });
});
