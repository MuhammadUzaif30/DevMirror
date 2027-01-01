import { describe, expect, it } from "vitest";
import { presentFlow } from "../src/flows/present.js";
import { traceApp } from "./flow-code.js";

/** Two pages send the same request, and each does something else with the answer. */

const page = (name: string, text: string) => `import { save } from "./api.js";
export default function ${name}() {
  const send = async () => { try { await save(); } catch { alert("${text}"); } };
  return <button onClick={send}>Send</button>;
}`;
const facts = traceApp(
  {
    "api.js": `import axios from "axios"; export const save = () => axios.post("/api/x", {});`,
    "First.jsx": page("First", "First failed"),
    "Second.jsx": page("Second", "Second failed"),
    "App.jsx": `import { BrowserRouter, Routes, Route } from "react-router-dom";
import First from "./First.jsx";
import Second from "./Second.jsx";
export default () => <BrowserRouter><Routes>
  <Route path="/" element={<First />} /><Route path="/second" element={<Second />} />
</Routes></BrowserRouter>;`,
  },
  `const express = require("express"); const app = express();
app.post("/api/x", (req, res) => res.status(400).json({})); app.listen(1);`,
);
const shown = (isOld: boolean) => {
  const { routes, project, pages, shared } = facts;
  const flow = structuredClone(facts.flows[0]!);
  // Results from before `scan-8` do not have them.
  if (isOld) for (const target of flow.targets) delete (target as { others?: unknown }).others;
  const parts = { project, flow, routes, pages, shared };
  return presentFlow({ analysisId: "a", commitSha: "c" }, parts, () => undefined);
};

describe("a request of two pages", () => {
  it("has what each page does", () => {
    const { targets, starts } = shown(false);
    const [target] = targets;
    expect(starts).toHaveLength(2);
    expect(target?.endings[0]?.screen.sentence).toBe("The user sees “First failed”.");
    expect(target?.otherScreens).toHaveLength(1);
    expect(target?.otherScreens[0]?.startIds).toEqual([starts[1]!.id]);
    expect(target?.otherScreens[0]?.screens.map(({ sentence }) => sentence)).toEqual([
      "The user sees “Second failed”.",
      "The user sees “Second failed”.",
    ]);
  });

  it("says nothing about the second page in an old result", () => {
    const [target] = shown(true).targets;
    expect(target?.endings[0]?.screen.sentence).toBe("The user sees “First failed”.");
    expect(target?.otherScreens[0]?.startIds).toEqual(["a2"]);
    const text = JSON.stringify(target?.otherScreens);
    expect(text).not.toContain("failed");
    expect(target?.otherScreens[0]?.screens.every(({ gap }) => gap !== null)).toBe(true);
  });
});
