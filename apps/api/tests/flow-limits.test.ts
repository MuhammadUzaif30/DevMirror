import { afterEach, describe, expect, it, vi } from "vitest";
import { presentOverview } from "../src/flows/present.js";
import { Machine } from "../src/scanner/machine.js";
import { memoryWatch } from "../src/scanner/memory.js";
import { React } from "../src/scanner/react.js";
import { traceProject } from "../src/scanner/trace.js";
import { type Val, arr, changed, itemsOf, join, obj, prim } from "../src/scanner/values.js";
import { inputOf } from "./flow-code.js";

/** Large projects: what takes long, and what is left when the time or the memory is over. */

afterEach(() => vi.restoreAllMocks());

const WEB = JSON.stringify({
  name: "web",
  dependencies: { react: "19", "react-dom": "19", "react-router-dom": "7", axios: "1" },
});
const MAIN = `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);`;
/** Three pages. What one of them keeps is only known after a second look. */
const PAGES = `import { useEffect, useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { api } from "./api";
const Page = ({ name }) => {
  const [all, setAll] = useState([]);
  useEffect(() => { api.get("/api/" + name).then((res) => setAll(res.data)); }, []);
  return <ul>{all.map((one) => <li key={one.id}>{one.title}</li>)}</ul>;
};
export default function App() {
  return <BrowserRouter><Routes>
    <Route path="/a" element={<Page name="a" />} />
    <Route path="/b" element={<Page name="b" />} />
    <Route path="/c" element={<Page name="c" />} />
  </Routes></BrowserRouter>;
}`;
const files = (api: string) => ({
  "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
  "api/server.js": `const app = require("express")();
for (const name of ["a"]) app.get("/api/a", (req, res) => res.json([]));
app.listen(4000);`,
  "web/package.json": WEB,
  "web/src/main.jsx": MAIN,
  "web/src/App.jsx": PAGES,
  "web/src/api.js": `import axios from "axios";\nexport const api = axios.create();\n${api}`,
});

/** The facts, and how often the time was asked for: once in 1,024 steps, and once for each start. */
function trace(from: Record<string, string>, isLate: (part: number, asked: number) => boolean) {
  const input = inputOf(from);
  let asked = 0;
  input.isLate = (part = 1) => isLate(part, (asked += 1));
  return { facts: traceProject(input), asked: () => asked };
}
const allOf = ({ facts }: ReturnType<typeof trace>) => ({
  pages: facts.pages.map(({ path }) => path),
  requests: facts.flows.flatMap(({ targets }) => targets.map(({ path }) => path)).sort(),
});
const ALL = { pages: ["/a", "/b", "/c"], requests: ["/api/a", "/api/b", "/api/c"] };
const TOO_LARGE = "The project is too large to read all of its code for flows.";

describe("a project that is too large", () => {
  it("shows all of its pages and requests if only the second look has no time", () => {
    let asked = 0;
    const cut = trace(files(""), (part) => part < 1 && (asked += 1) > 4);
    expect(allOf(cut)).toEqual(ALL);
    expect(cut.facts.project.reasons).toEqual([{ code: "limit_reached", detail: "code" }]);
  });

  it("shows its pages if there is no time to look for requests", () => {
    const cut = trace(files(""), (part) => part < 1);
    expect(allOf(cut).pages).toEqual(ALL.pages);
  });

  it("says so in a clear sentence", () => {
    const { facts } = trace(files(""), (part) => part < 1);
    const shown = presentOverview(
      { analysisId: "1", commitSha: "2" },
      facts as never,
      (path) => path,
    );
    expect(JSON.stringify(shown)).toContain(TOO_LARGE);
  });

  it("starts nothing more when the time is over", () => {
    const render = vi.spyOn(React.prototype, "render");
    let isOver = false;
    let atTheEnd = 0;
    const late = trace(files(""), (part, asked) => {
      if (part < 1 || isOver || asked < 40) return part === 1 && isOver;
      atTheEnd = render.mock.calls.length;
      return (isOver = true);
    });
    expect(isOver).toBe(true);
    expect(render.mock.calls.length).toBeLessThanOrEqual(atTheEnd + 1);
    expect(late.facts.project.reasons).toEqual([{ code: "limit_reached", detail: "code" }]);
  });

  it("does not keep every step of every page", () => {
    const step = vi.spyOn(Machine.prototype, "step");
    const load = `const load = (name) => api.get("/api/" + name);\nconst Page`;
    const App = PAGES.replace('api.get("/api/" + name)', "load(name)").replace("const Page", load);
    expect(allOf(trace({ ...files(""), "web/src/App.jsx": App }, () => false))).toEqual(ALL);
    const pages = step.mock.contexts.filter((one) => !(one as Machine).keepsSteps) as Machine[];
    expect(pages.length).toBeGreaterThan(5);
    expect(pages[0]?.seen.nodes).toEqual([]);
  });
});

it("does not repeat a request again and again that an interceptor repeats", () => {
  const again = (at: number) => `api.interceptors.response.use((res) => res, async (error) => {
  if (error.response?.status === ${at} && !error.config._again) {
    error.config._again = true;
    await api.post("/api/refresh/${at}");
    return api(error.config);
  }
  return Promise.reject(error);
});`;
  const steps = (count: number) => {
    const code = Array.from({ length: count }, (_, at) => again(401 + at)).join("\n");
    const one = trace(files(code), () => false);
    expect(allOf(one).pages).toEqual(ALL.pages);
    return one.asked();
  };
  // Each of them costs a little more, and not several times as much.
  const [two, four] = [steps(2), steps(4)];
  expect(four).toBeLessThan(two * 6);
});

describe("the memory of the tracer", () => {
  const MB = 1024 * 1024;
  const watch = (used: readonly number[]) => {
    let at = -1;
    const isFull = memoryWatch(
      100,
      () => (used[at] as number) * MB,
      () => at * 300,
    );
    return used.map(() => {
      at += 1;
      return isFull();
    });
  };

  it("is full if nothing can be taken away any more", () => {
    expect(watch([90, 91, 92, 93, 94, 94]).at(-1)).toBe(true);
  });

  it("is not full while there is something to take away", () => {
    expect(watch([90, 95, 40, 95, 41, 60, 80, 95, 42, 60, 80, 95]).includes(true)).toBe(false);
  });

  it("stays full, so that the rest can be written down", () => {
    expect(watch([90, 91, 92, 93, 94, 20, 20, 20, 20, 20]).slice(-4)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});

describe("values that are joined again and again", () => {
  const site = [0] as const;
  const make = (props: Record<string, Val>) => obj(props, { site } as never);

  it("stay the same if nothing is new", () => {
    const [a, b] = [make({ name: prim("x") }), make({ name: prim("x") })];
    expect(join(a, b)).toBe(b);
    const [x, y] = [make({ name: prim("x") }), make({ name: prim("y") })];
    expect(join(x, y)).toBe(join(x, y));
  });

  it("are joined anew when one of them has changed", () => {
    const [a, b] = [make({ name: prim("x") }), make({ name: prim("y") })];
    join(a, b);
    a.props.set("name", prim("z"));
    changed(a.props);
    const both = join(a, b);
    const name = both.k === "obj" ? both.props.get("name") : undefined;
    expect(name?.k === "any" && name.options.map((one) => one.k === "prim" && one.v)).toEqual([
      "z",
      "y",
    ]);
  });

  it("do not become a list without an end", () => {
    let messages = arr([], false, site as never);
    for (let at = 0; at < 100; at += 1) {
      const more = arr([...itemsOf(messages).items, prim(`message ${at}`)], false, site as never);
      const other = arr([prim(`other ${at}`), ...itemsOf(messages).items], false, site as never);
      const both = join(more, other);
      if (both.k !== "arr") throw new Error("no list");
      messages = both;
    }
    const { items, open } = itemsOf(messages);
    // Each turn adds one entry for sure. The rest is only known as "there can be more".
    expect(items.length).toBeLessThan(130);
    expect(open).toBe(true);
  });
});
