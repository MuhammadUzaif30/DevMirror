import { describe, expect, it } from "vitest";
import { presentLooseEnds } from "../src/flows/present.js";
import type { FlowFacts } from "../src/scanner/facts.js";
import { traceApp } from "./flow-code.js";

/** What is said about a small project: better too little than something that is not true. */

const looseIn = (facts: FlowFacts) =>
  presentLooseEnds(facts, (path) => path).map(({ sentence }) =>
    sentence.replace(/ (is possibly|possibly has).*/, ""),
  );

const web = (code: string) => `import axios from "axios";
${code}`;

const ROUTES = `app.get("/api/files/:id", (req, res) => { res.json({}); });
app.post("/api/files/share", (req, res) => { res.json({}); });
app.delete("/api/files/:id", (req, res) => { res.json({}); });`;

const server = (setup: string, routes = ROUTES) => `import express from "express";
import bodyParser from "body-parser";
import morgan from "morgan";
const app = express();
${setup}
${routes}
app.listen(4000);`;

const PAGE = `export default function App() {
  return <button onClick={() => axios.get("/api/files/1").then(() => alert("Here."))}>x</button>;
}`;

describe("loose ends", () => {
  it("are routes that no request goes to", () => {
    expect(looseIn(traceApp(web(PAGE), server("")))).toEqual([
      "POST /api/files/share",
      "DELETE /api/files/:id",
    ]);
  });

  it("are not routes that a request with another address may be meant for", () => {
    const facts = traceApp(
      web(`const api = axios.create({ baseURL: "/api" });
export const share = () => api.post("/share");
${PAGE}`),
      server(""),
    );
    expect(looseIn(facts)).toEqual(["POST /api/share", "DELETE /api/files/:id"]);
  });

  it("are not hidden by the usual middleware, which has no routes", () => {
    const page = web(`${PAGE}
export const never = () => axios.put("/api/nothing");`);
    const wanted = ["PUT /api/nothing", "POST /api/files/share", "DELETE /api/files/:id"];
    expect(looseIn(traceApp(page, server(`app.use(bodyParser.json());`)))).toEqual(wanted);
    expect(
      looseIn(traceApp(page, server(`app.use(morgan("combined", { stream: process.stdout }));`))),
    ).toEqual(wanted);
    // A package that is asked for everything below a path can have a route for it.
    expect(
      looseIn(
        traceApp(
          page,
          server(`import { handlerOf } from "some-login"; app.use("/api/nothing", handlerOf({}));`),
        ),
      ),
    ).not.toContain("PUT /api/nothing");
  });

  it("know the address that a client gets later", () => {
    const facts = traceApp(
      web(`const api = axios.create();
api.defaults.baseURL = "http://localhost:4000/api/files/";
export const share = () => api.post("/share");
${PAGE}`),
      server(""),
    );
    expect(looseIn(facts)).toEqual(["DELETE /api/files/:id"]);
  });

  it("know that a letter of a route can be left out", () => {
    const facts = traceApp(
      web(PAGE),
      server(
        "",
        `app.get("/api/files?/:id", (req, res) => { res.json({}); });
app.get("/api/file/:id", (req, res) => { res.json({}); });`,
      ),
    );
    expect(looseIn(facts)).toEqual(["GET /api/file/:id"]);
  });

  it.each([
    [
      "adds a line to a list that another button sends",
      `const [items, setItems] = useState([]);
  const add = (event) => { event.preventDefault(); setItems([...items, "x"]); toast.success("Added."); };`,
    ],
    [
      "only says what is missing",
      `const [text, setText] = useState("");
  const add = (event) => { event.preventDefault(); if (text === "") return toast.error("Write something."); setText(""); };`,
    ],
    [
      "only says what is missing, with a type",
      `const [api] = message.useMessage();
  const add = (event) => { event.preventDefault(); api.open({ type: "warning", content: "Write something." }); };`,
    ],
  ])("are not a form that %s", (_, code) => {
    const facts = traceApp(`import { useState } from "react";
import toast from "react-hot-toast";
import { message } from "antd";
export default function App() {
  ${code}
  return <form onSubmit={add}><button>x</button></form>;
}`);
    expect(facts.forms).toEqual([]);
  });
});
