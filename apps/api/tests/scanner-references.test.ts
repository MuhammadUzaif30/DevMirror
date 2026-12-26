// What the parser reports about other code (ADR 0006), on hand-checked sources:
// every expected line was derived from the source by hand, not copied from a
// result.
import { describe, expect, it } from "vitest";
import { decodeFileParse, encodeFileParse } from "../src/scanner/answer.js";
import { extractFile } from "../src/scanner/extract.js";
import {
  type FileReferences,
  MAX_FACTS_PER_FILE,
  MAX_FACT_BYTES_PER_FILE,
  type Ref,
  decodeReferences,
  encodeReferences,
  isPlainText,
  isRoutePath,
  isSpecifier,
  noReferences,
} from "../src/scanner/references.js";
import type { SymbolFact } from "../src/scanner/symbols.js";

function facts(source: string, extension = "ts") {
  const lines = source.split("\n").length;
  const result = extractFile(extension, source, lines, 2_000);
  // Whatever is extracted must pass the checks its receivers apply. A parser that
  // drops everything would pass them as well: the tests look at the facts.
  expect(
    decodeFileParse(encodeFileParse(result).trimEnd(), lines, Buffer.byteLength(source), 2_000),
  ).toEqual(result);
  return result;
}

/** Everything as text: names instead of positions. */
function describeFacts({ symbols, references: found }: ReturnType<typeof facts>) {
  const module = (index: number) => `"${found.modules[index]}"`;
  const ref = ({ module: from, kind, path }: Ref) =>
    (kind === "name" ? "" : `${kind} `) +
    (from === null ? "" : `${module(from)} `) +
    path.join("/");
  const from = (index: number | null) =>
    index === null ? "(file)" : (symbols[index]?.qualifiedName as string);
  const at = (fact: { startLine: number; endLine: number; count?: number }) =>
    `${fact.startLine}-${fact.endLine}${(fact.count ?? 1) > 1 ? ` x${fact.count}` : ""}`;
  return {
    imports: found.imports.map((fact) =>
      [fact.kind, module(fact.module), ...(fact.typeOnly ? ["type"] : []), at(fact)].join(" "),
    ),
    exports: [
      ...found.exports.map((fact) => `${fact.name} = ${ref(fact.ref)}`),
      ...found.stars.map((star) => `* = ${module(star)}`),
    ],
    uses: found.uses.map((use) =>
      [use.type, from(use.from), "->", ref(use.ref), at(use)].join(" "),
    ),
    routes: found.routes.map((route) =>
      [
        found.routers[route.router]?.name,
        route.method,
        route.path,
        typeof route.handler === "string" ? route.handler : ref(route.handler),
        at(route),
      ].join(" "),
    ),
    mounts: found.mounts.map((mount) =>
      [
        found.routers[mount.router]?.name,
        typeof mount.path === "object" && mount.path ? `(${ref(mount.path)})` : `"${mount.path}"`,
        typeof mount.target === "number" ? found.routers[mount.target]?.name : ref(mount.target),
      ].join(" "),
    ),
    counts: found.counts,
  };
}

const describeSource = (source: string, extension?: string) =>
  describeFacts(facts(source, extension));
/** Longer than any symbol of the file can be. */
const LONG = "a".repeat(300);
const uses = (source: string, extension?: string) => describeSource(source, extension).uses;

describe("hand-checked files", () => {
  it("imports and exports of ES modules", () => {
    const { imports, exports } = describeSource(`import def, { a, b as renamed } from "./one.js";
import * as space from "./two";
import type { Shape } from "./types";
import { type Only, type Other } from "./types";
import { type Mixed, value } from "./mixed";
import "./effect";
import Legacy = require("./legacy");
import {
  far,
} from "../far";
import { a as again } from "./one.js";
export { a, renamed as c, space, local as "text name" };
export { x, y as why } from "./re";
export type { T } from "./re";
export * from "./star";
export * as all from "./all";
export function f(): void;
export function f(x?: number): void {}
export class C {}
export interface I {}
export const p = 1, { q, r: [s] } = load();
let lazy: import("./types").Lazy;
export default class Named {}
`);
    expect(imports).toEqual([
      'static "./one.js" 1-1 x2',
      'static "./two" 2-2',
      'static "./types" type 3-3 x3',
      'static "./mixed" 5-5',
      'static "./effect" 6-6',
      'static "../far" 8-10',
      // The declarations of the other kind are read after all of the first.
      'require "./legacy" 7-7',
      'reexport "./re" 13-13',
      'reexport "./re" type 14-14',
      'reexport "./star" 15-15',
      'reexport "./all" 16-16',
    ]);
    expect(exports).toEqual([
      'a = "./one.js" a',
      'c = "./one.js" b',
      'space = "./two" *',
      'x = "./re" x',
      'why = "./re" y',
      'T = "./re" T',
      'all = "./all" *',
      "f = f",
      "C = C",
      "I = I",
      "p = p",
      "s = s",
      "q = q",
      "default = Named",
      '* = "./star"',
    ]);
  });

  it("CommonJS, and dynamic imports", () => {
    const found = describeSource(
      `const one = require("./one");
const { two, three: renamed, ...rest } = require("./two");
const four = require("./two").four;
var exp = module.exports = createThing;
exp.extra = function extra() {};
exports.five = require("./five");
module.exports.six = one.six;
module.exports.seven = function () {};
function createThing() {
  one();
  one.go();
  two();
  renamed.deep.call();
  rest.x();
  four();
  require("./late").run();
}
async function lazy() {
  const page = await import("./page");
  page.default();
  (await import("./page")).open();
  import(page);
  require(page + ".js");
  import(\`./\${page}\`);
  import(\`./plain\`).then(run);
}
`,
      "js",
    );
    expect(found.imports).toEqual([
      'require "./one" 1-1',
      'require "./two" 2-2 x2',
      'require "./five" 6-6',
      'require "./late" 16-16',
      'dynamic "./page" 19-19 x2',
      'dynamic "./plain" 25-25',
    ]);
    expect(found.exports).toEqual([
      "= = createThing",
      'five = "./five" =',
      'six = "./one" =/six',
      "seven = seven",
    ]);
    expect(found.uses).toEqual([
      'CALLS createThing -> "./one" = 10-10',
      'CALLS createThing -> "./one" =/go 11-11',
      'CALLS createThing -> "./two" =/two 12-12',
      'CALLS createThing -> "./two" =/three/deep/call 13-13',
      // What `rest` holds is unknown; that it is a name of this file is not.
      "CALLS createThing -> rest/x 14-14",
      'CALLS createThing -> "./two" =/four 15-15',
      'CALLS createThing -> "./late" =/run 16-16',
      'CALLS lazy -> "./page" */default 20-20',
      'CALLS lazy -> "./page" */open 21-21',
    ]);
    // import().then()
    expect(found.counts).toEqual({ call_member: 1, import_dynamic: 3 });
  });

  it("calls belong to the nearest symbol around them, or to the file", () => {
    const source = `import { save, wrap } from "./lib";
save();
function outer() {
  save();
  const local = () => save();
  [1].forEach(function () {
    save();
  });
  function inner() { local(); }
}
export const wrapped = wrap(() => {
  save();
});
export const table = {
  add() { save(); },
  drop: () => {
    save();
  },
};
class Service {
  field = save();
  static { save(); }
  constructor() { save(); }
  run = () => { save(); };
}
describe("x", () => { save(); });
new Service();
save\`text\`;
`;
    expect(uses(source)).toEqual([
      'CALLS (file) -> "./lib" save 2-2 x3',
      'CALLS outer -> "./lib" save 4-4 x3',
      'CALLS wrapped -> "./lib" wrap 11-13',
      'CALLS wrapped -> "./lib" save 12-12',
      'CALLS table.add -> "./lib" save 15-15',
      'CALLS table.drop -> "./lib" save 17-17',
      'CALLS Service -> "./lib" save 21-21 x2',
      'CALLS Service.constructor -> "./lib" save 23-23',
      'CALLS Service.run -> "./lib" save 24-24',
      "CALLS (file) -> Service 27-27",
    ]);
  });

  it("this, super, static members, instances and heritage", () => {
    const { uses: found, counts } = describeSource(`import { Base, type Shape } from "./base";
class Child extends Base implements Shape, Local {
  constructor() { super(); }
  static make() { this.check(); return new Child(); }
  static check() {}
  run() {
    super.run();
    this.stop();
    [1].map(() => this.stop());
    [1].map(function () { this.stop(); });
    this.a.b();
    this["stop"]();
  }
  stop = () => { this.run(); };
}
interface Local extends Shape {}
class Failure extends Error {}
class Mixed extends mixin(Base) {}
class Inline { x = class extends Base {}; }
const child = new Child();
child.run();
let changed = new Child();
changed.run();
new Child().run();
function make() {
  const own = new Child();
  own.run();
}
`);
    expect(found).toEqual([
      'EXTENDS Child -> "./base" Base 2-2',
      'IMPLEMENTS Child -> "./base" Shape 2-2',
      "IMPLEMENTS Child -> Local 2-2",
      "CALLS Child.constructor -> super Child 3-3",
      "CALLS Child.make -> this_static Child/check 4-4",
      "CALLS Child.make -> Child 4-4",
      "CALLS Child.run -> super Child/run 7-7",
      "CALLS Child.run -> this Child/stop 8-8 x2",
      "CALLS Child.stop -> this Child/run 14-14",
      'EXTENDS Local -> "./base" Shape 16-16',
      'EXTENDS Inline.x -> "./base" Base 19-19',
      "CALLS child -> Child 20-20",
      "CALLS (file) -> child/run 21-21",
      "CALLS changed -> Child 22-22",
      "CALLS (file) -> changed/run 23-23",
      "CALLS (file) -> instance Child/run 24-24",
      "CALLS (file) -> Child 24-24",
      "CALLS make -> Child 26-26",
      "CALLS make -> instance Child/run 27-27",
    ]);
    expect(counts).toEqual({
      // [1].map() twice.
      call_builtin: 2,
      // this.stop() in a plain function, and this.a.b().
      call_member: 2,
      call_dynamic: 1,
      heritage_builtin: 1,
      heritage_unresolved: 1,
      call_undeclared: 1,
    });
    // Only the constant is known to stay an instance.
    expect(facts("class A {} const a = new A(); let b = new A();").references.instances).toEqual([
      { name: "a", ref: { module: null, kind: "name", path: ["A"] } },
    ]);
  });

  it("Express: applications, routers and routes", () => {
    const { routes, counts } = describeSource(`import express, { Router } from "express";
import { auth, list } from "./handlers";
const LIST = "/list";
export const app = express();
const api = Router();
const admin = express.Router({ mergeParams: true });
api.get(LIST, auth, list);
api.post("/list", (req, res) => { list(); });
api.route("/chain")
  .get(list)
  .put([auth, list]);
admin.all("/any thing", list, wrap(list));
admin.get("/one", list).delete("/two", list);
api.get(["/x", /y/, "/z"], list);
api.get(\`/\${prefix}\`, list);
api.get("/line\\nbreak", list);
app.get("view engine");
app.listen(80);
other.get("/no", list);
`);
    expect(routes).toEqual([
      'api GET /list "./handlers" list 7-7',
      "api POST /list inline 8-8",
      'api PUT /chain "./handlers" list 11-11',
      'api GET /chain "./handlers" list 10-10',
      "admin ALL /any thing unknown 12-12",
      'admin DELETE /two "./handlers" list 13-13',
      'admin GET /one "./handlers" list 13-13',
      'api GET /x "./handlers" list 14-14',
      'api GET /z "./handlers" list 14-14',
    ]);
    // wrap() and other.get().
    expect(counts).toEqual({ route_path: 3, call_undeclared: 2 });
  });

  it("Express: what use() mounts, and at which path", () => {
    const { mounts } = describeSource(`import express, { Router } from "express";
import { auth, PREFIX } from "./auth";
import users from "./users";
import * as items from "./items";
const app = express(), api = Router(), admin = Router();
const HERE = "/here";
app.use(express.json());
app.use("/api", auth, api);
app.use(["/u", "/people"], users);
api.use(admin);
app.use(HERE, users);
app.use(PREFIX, users);
app.use(prefix, users);
app.use(config.prefix, users);
app.use(\`/\${prefix}\`, users);
app.use("/" + prefix, users);
app.use(auth(), users);
app.use((req, res, next) => next(), users);
app.use(admin, users);
app.use("/items", items.router);
`);
    const users = '"./users" default';
    expect(mounts).toEqual([
      // Whether these lead to a router is decided when all files are known.
      'app "/api" "./auth" auth',
      'app "/api" api',
      `app "/u" ${users}`,
      `app "/people" ${users}`,
      'api "" admin',
      'app "/here" HERE',
      `app "/here" ${users}`,
      // A path or a function: that is decided later as well.
      'app ("./auth" PREFIX) "./auth" PREFIX',
      `app ("./auth" PREFIX) ${users}`,
      `app "null" ${users}`,
      `app "null" ${users}`,
      `app "null" ${users}`,
      `app "null" ${users}`,
      `app "" ${users}`,
      `app "" ${users}`,
      'app "" admin',
      `app "" ${users}`,
      'app "/items" "./items" */router',
    ]);
  });

  it("Express inside a function, and only if the file imports Express", () => {
    const body = `function create(list) {
  const app = express();
  if (list) { app.get("/a", list); }
  { const app = other(); app.get("/b", list); }
  return app;
}`;
    const inside = facts(`const express = require("express");\n${body}`, "js").references;
    expect(inside.routers).toEqual([{ application: true, name: null }]);
    expect(inside.routes.map((route) => route.path)).toEqual(["/a"]);
    // `list` is a parameter: nothing is known about it.
    expect(inside.routes[0]?.handler).toBe("unknown");

    for (const first of ["", 'const express = require("not-express");', "const express = make;"]) {
      const { routers, routes, mounts } = facts(`${first}\n${body}`, "js").references;
      expect({ routers, routes, mounts }).toEqual({ routers: [], routes: [], mounts: [] });
    }
  });
});

describe("what must not be taken for something else", () => {
  it.each([
    ["a parameter", "function f(save) { save(); }"],
    ["a destructured parameter", "function f({ a: [save] }) { save(); }"],
    ["a local constant", "function f() { const save = 1; save(); }"],
    ["a function declared later in the block", "{ save(); function save() {} }"],
    ["a var of the function, set in a block", "function f() { save(); if (1) { var save = 1; } }"],
    ["a loop variable", "for (const save of []) { save(); }"],
    ["a caught value", "try {} catch (save) { save(); }"],
    ["the name of the function itself", "(function save() { save(); })();"],
    ["a case block", "switch (1) { case 1: let save; default: save(); }"],
    ["a class in a function", "function f() { class save {} new save(); }"],
  ])("%s hides the import", (_name, code) => {
    const { uses: found, counts } = describeSource(`import { save } from "./lib";\n${code}`, "js");
    expect(found).toEqual([]);
    expect(counts.call_local).toBe(1);
  });

  it("the end of a scope brings the import back", () => {
    const source = `import { save } from "./lib";
function f(save) {}
{ const save = 1; }
for (let save = 0; ;) break;
save();`;
    expect(uses(source, "js")).toEqual(['CALLS (file) -> "./lib" save 5-5']);
  });

  it("an unknown value's method is never matched by its name", () => {
    const source = `class Store { save() {} }
function f(x, { y }) { x.save(); y.save(); z.save(); x.y.save(); f().save(); (x || y).save(); }`;
    const found = describeSource(source, "js");
    expect(found.uses).toEqual(["CALLS f -> f 2-2"]);
    expect(found.counts).toEqual({ call_member: 5, call_undeclared: 1 });
  });

  it("types and values are different names", () => {
    const source = `import { Thing } from "./thing";
interface Local {}
function f() { type Thing = 1; new Thing(); Local(); }`;
    expect(uses(source)).toEqual(['CALLS f -> "./thing" Thing 3-3']);
  });

  it("a require or exports of the file's own is not the real one", () => {
    const own = facts('function require() {}\nrequire("./a");', "js").references;
    expect([own.imports, own.uses.length]).toEqual([[], 1]);
    expect(facts('function f(require) { require("./a"); }', "js").references.imports).toEqual([]);
    const { exports } = facts("const exports = {}; exports.a = 1; const module = 1;").references;
    expect(exports).toEqual([]);
  });

  it("built-in functions are counted as such, unless the file has its own", () => {
    expect(
      describeSource("fetch(); JSON.parse(''); globalThis.fetch(); ''.trim();").counts,
    ).toEqual({ call_builtin: 4 });
    expect(describeSource("window.mine(); mine();").counts).toEqual({ call_undeclared: 2 });
    expect(uses("function fetch() {} fetch();")).toEqual(["CALLS (file) -> fetch 1-1"]);
  });
});

describe("what code really looks like", () => {
  const exportsOf = (source: string, extension = "js") => describeSource(source, extension).exports;

  it("this in a method of a plain object is not the class around it", () => {
    const source = `class A {
  m() { return { n() { this.save(); }, get z() { return this.save(); }, a: () => this.save() }; }
  static cfg = { n() { this.save(); super.save(); } };
  save() {}
}`;
    const { uses: found, counts } = describeSource(source);
    // Only the arrow function keeps the class.
    expect(found).toEqual(["CALLS A.m -> this A/save 2-2"]);
    expect(counts).toEqual({ call_member: 4 });
  });

  it("a property of the exports is no name of the file", () => {
    const { uses: found, counts } = describeSource(
      `module.exports = { fetch(url) { return fetch(url); }, log() {}, run() { log(); this.log(); } };
exports.setTimeout = function (f) { setTimeout(f); };
go = function () { go(); };`,
      "js",
    );
    expect(found).toEqual(["CALLS run -> this_object log 1-1", "CALLS go -> go 3-3"]);
    expect(counts).toEqual({ call_builtin: 2, call_undeclared: 1 });
    const { routes } = describeSource(
      `const app = require("express")(); module.exports = { list() {} }; app.get("/", list);`,
      "js",
    );
    expect(routes).toEqual(["app GET / unknown 1-1"]);
  });

  it.each([
    ["var app = module.exports = express();", ["= = app"]],
    ["var app = exports = module.exports = {};", ["= = app"]],
    ["var foo = exports.bar = function () {};", ["bar = foo"]],
    ["exports.save = function other() {};", ["save = save"]],
    ["exports = module.exports = class {};", ["= = module.exports"]],
    ["module.exports = function named() {};", ["= = named"]],
    ["exports.api = { get() {} };", ["api = api"]],
    // Computed: the export exists, but is not the function of the same name.
    ["function save() {} exports.save = wrap(save);", ["save = module.value.save"]],
    [
      "function save() {} function load() {} module.exports = { save: wrap(save), load: 5 };",
      ["= = module.value", "save = module.value.save", "load = module.value.load"],
    ],
    ["function inst() {} exports.inst = new A();", ["inst = module.value.inst"]],
  ])("exports of %s", (source, expected) => {
    expect(exportsOf(source)).toEqual(expected);
  });

  it("exports of default values and of import =", () => {
    expect(exportsOf("export default { start() {} };", "ts")).toEqual(["default = default"]);
    expect(exportsOf("export default create();", "ts")).toEqual(["default = module.value.default"]);
    expect(exportsOf('export import q = require("./q");', "ts")).toEqual(['q = "./q" =']);
  });

  it("a variable that is changed later is not what it was declared with", () => {
    const changed = `const express = require("express");
let fs = require("./a"); fs = other; fs.go();
let { x } = require("./b"); [x] = [1]; x();
let app = express(); app = other(); app.get("/x", h);
var kept = require("./c"); kept.go();`;
    const found = facts(changed, "js").references;
    expect([found.routers, found.routes]).toEqual([[], []]);
    expect(uses(changed, "js")).toEqual([
      "CALLS (file) -> fs/go 2-2",
      "CALLS (file) -> x 3-3",
      'CALLS app -> "express" = 4-4',
      "CALLS (file) -> app/get 4-4",
      'CALLS (file) -> "./c" =/go 5-5',
    ]);
  });

  it("parameter defaults, decorators and computed names are outside of the function", () => {
    const { uses: found, counts } = describeSource(`import { save } from "./lib";
function f(x = save()) { var save = 1; }
class A { @save() m(save) {} [save()](save) {} }`);
    expect(found).toEqual([
      'CALLS f -> "./lib" save 2-2',
      'CALLS A.m -> "./lib" save 3-3',
      'CALLS A -> "./lib" save 3-3',
    ]);
    expect(counts).toEqual({});
  });

  it("a class expression is the class, whatever else has its name", () => {
    const from = (source: string, extension = "ts") => {
      const { symbols, references } = facts(source, extension);
      expect(references.complete).toBe(true);
      return references.uses.flatMap(({ type, from: at }) =>
        type === "EXTENDS" && at !== null ? [`${symbols[at]?.kind} ${at}`] : [],
      );
    };
    const head = 'import { B } from "./b";\n';
    expect(from(`${head}type X = 1; export const X = class extends B {}; B();`)).toEqual([
      "class 1",
    ]);
    expect(from(`${head}export interface X {} export const X = class extends B {};`)).toEqual([
      "class 1",
    ]);
    expect(from(`${head}function X() {} exports.X = class extends B {};`, "js")).toEqual([
      "class 1",
    ]);
  });

  it("only exported names of other blocks belong to a namespace", () => {
    expect(
      uses(`import { f, Foo } from "./a";
function make() {}
class N { make() {} }
namespace N { export const x = make(); }
namespace M { function f() {} export interface Foo {} export enum E {} }
namespace M { f(); new Foo(); new E(); }
namespace P.Q { export function g() {} }
namespace P.Q { g(); }
namespace P { Q.g(); }
`),
    ).toEqual([
      "CALLS N.x -> make 4-4",
      'CALLS M -> "./a" f 6-6',
      'CALLS M -> "./a" Foo 6-6',
      "CALLS M -> M.E 6-6",
      "CALLS P.Q -> P.Q.g 8-8",
      "CALLS P -> P.Q/g 9-9",
    ]);
  });

  it("blocks inside declare export everything, and destructured names count too", () => {
    expect(
      uses(`import { Base } from "./other";
declare namespace N { interface Base {} }
declare namespace N { interface C extends Base {} }
declare global { namespace Express { interface A {} } }
declare global { namespace Express { interface B extends A {} } }
namespace M { export const { a, b: [c] } = load(); }
namespace M { a(); c(); }
`),
    ).toEqual([
      "EXTENDS N.C -> N.Base 3-3",
      "EXTENDS global.Express.B -> global.Express.A 5-5",
      "CALLS M -> M.a 7-7",
      "CALLS M -> M.c 7-7",
    ]);
    expect(uses('var { a } = require("./a"); if (t) { var a = other(); } a.go();', "js")).toEqual([
      "CALLS (file) -> a/go 1-1",
    ]);
  });

  it("a second var with a value is a change, in the same function only", () => {
    const { routers, routes } = facts(
      `const e = require("express");
var app = e(); if (t) { var app = other(); } app.get("/x", h);`,
      "js",
    ).references;
    expect([routers, routes]).toEqual([[], []]);
    const found = uses(
      `function f() { var a = require("./a"); if (1) { var a = other(); } a.go(); }
function g() { var b = require("./b"); for (var b of list) {} b.go(); }
function h() { var c = require("./c"); var c; c.go(); }
function i() { var c = require("./d"); c.go(); }
class S { static { var h = 1; h(); } }`,
      "js",
    );
    expect(found).toEqual(['CALLS h -> "./c" =/go 3-3', 'CALLS i -> "./d" =/go 4-4']);
  });

  it("of several assignments to one export, the last one counts", () => {
    expect(
      exportsOf(`exports.b = exports.Service = void 0;
class Service {}
exports.Service = Service;
function b() {}
exports.b = wrap(b);
exports.b = b;
(exports.c = function () {});`),
    ).toEqual(["Service = Service", "b = b", "c = c"]);
  });

  it("an export of a type, and one that has the name of a member", () => {
    expect(exportsOf("interface Foo { a: 1 }\nexport default Foo;", "ts")).toEqual([
      "default = Foo",
    ]);
    expect(exportsOf("type Foo = 1;\nexport = Foo;", "ts")).toEqual(["= = Foo"]);
    expect(exportsOf("module.exports = class { get() {} }; module.exports.get = wrap(1);")).toEqual(
      ["= = module.exports", "get = module.value.get"],
    );
    expect(exportsOf("const module = { value: { a() {} } }; exports.a = wrap(1);")).toEqual([
      "a = module.module.value.a",
    ]);
  });

  it("exports.save() is what was assigned to it", () => {
    expect(uses("function save() {} exports.save = wrap(save); exports.save();", "js")).toEqual([
      "CALLS (file) -> module.value.save 1-1",
    ]);
    const { uses: found, counts } = describeSource(
      `const api = { get() {} };
exports.api = wrap(api); exports.api.get();
exports.own = { get() {} }; exports.own.get();
exports.lib = require("./lib"); exports.lib.get();
exports.gone();`,
      "js",
    );
    expect(found).toEqual([
      "CALLS (file) -> module.value.api/get 2-2",
      "CALLS (file) -> own/get 3-3",
      'CALLS (file) -> "./lib" =/get 4-4',
    ]);
    // wrap() is not declared here; gone() is assigned nowhere.
    expect(counts).toEqual({ call_undeclared: 1, call_member: 1 });
  });

  it("long lists: the first hundred paths, the last handler, every router", () => {
    const many = (count: number, text: string) => Array(count).fill(text).join(", ");
    const { routes, mounts, counts } = describeSource(`import express from "express";
import { m, h } from "./h";
const app = express(), r = express.Router();
app.get([${Array.from({ length: 120 }, (_, i) => `"/${i}"`).join(", ")}], h);
app.post("/a", ${many(110, "m")}, h);
app.put("/b", ${many(110, "m")}, [m, h], []);
app.use("/v", ${many(110, "m()")}, r);
app.use([m, h], r);
function s(mw) { app.use(mw, r); }
app.use([], r);
app.use([h, "/b", "/c"], r);
app.use([t ? "/a" : "/x", "/d"], r);
`);
    expect(routes.filter((route) => route.includes(" GET "))).toHaveLength(100);
    expect(routes.slice(-2)).toEqual(['app POST /a "./h" h 5-5', 'app PUT /b "./h" h 6-6']);
    expect(counts.route_limit).toBe(20);
    expect(mounts.filter((mount) => mount.endsWith(" r"))).toEqual([
      'app "/v" r',
      'app ("./h" m) r',
      'app "null" r',
      'app "null" r',
      'app ("./h" h) r',
      'app "/b" r',
      'app "/c" r',
      'app "null" r',
      'app "/d" r',
    ]);
  });

  it("mounts end where the room of a file ends, not at the next short one", () => {
    // One short path among long ones: 1 MB is reached before the number of facts.
    const paths = Array.from({ length: 100 }, (_, i) => (i === 0 ? "/" : `/${i}`.padEnd(256, "x")));
    const targets = Array.from({ length: 90 }, (_, i) => `r${i}`);
    const { references } = facts(
      `import express from "express"; const app = express();
${targets.map((name) => `const ${name} = express.Router();`).join("\n")}
app.use(${JSON.stringify(paths)}, ${targets.join(", ")});`,
    );
    expect(references.complete).toBe(false);
    expect(references.mounts.length).toBeGreaterThan(1_000);
    expect(references.mounts.map(({ path }) => path)).toEqual(
      references.mounts.map((_mount, index) => paths[index % 100]),
    );
  });

  it("blocks of one namespace see each other", () => {
    expect(uses("namespace N { export function f() {} } namespace N { f(); g(); }")).toEqual([
      "CALLS N -> N.f 1-1",
    ]);
  });

  it.each([
    ["a name that is too long", `function ok() {} function ${LONG}() {} ${LONG}();`, "parsed"],
    [
      "a long instance",
      `function ok() {} class A {} const ${LONG} = new A(); ${LONG}.m();`,
      "parsed",
    ],
    [
      "a long router",
      `import e from "express"; function ok() {} const ${LONG} = e(); ${LONG}.get("/", ok);`,
      "parsed",
    ],
    ["a missing name", "function ok() {}\nfunction () {}\nx = .foo();", "partial"],
    ["function types without names", "function ok() {}\nlet x: function(string): void;", "parsed"],
    [
      "more gaps than bytes",
      `import e from "express"; function ok() {} const a = e(); a.route([${",".repeat(90)}])${".get(ok)".repeat(45)};`,
      "parsed",
    ],
  ])("%s costs neither the symbols nor the references", (_name, source, status) => {
    const result = facts(source);
    expect(result.status).toBe(status);
    expect(result.symbols[0]?.name).toBe("ok");
    expect(result.references.complete).toBe(true);
  });

  it("many of everything still ends early", () => {
    const list = (count: number, text: (index: number) => string) =>
      Array.from({ length: count }, (_, index) => text(index)).join("");
    const express = 'const e = require("express"); const app = e();';
    const started = performance.now();

    for (const source of [
      `${express} app.use([${",".repeat(10_000)}], [${list(10_000, (i) => `n${i},`)}]);`,
      `${express} app.get([${list(15_000, () => "'/a',")}], [${list(15_000, () => "e,")}]);`,
      `const a0 = require("./a");${list(20_000, (i) => `const a${i + 1} = a${i}.a;`)}`,
      list(20_000, (i) => `export function f${i}() {}\n`),
      `${"{".repeat(1_500)}${"f();".repeat(30_000)}${"}".repeat(1_500)}`,
    ]) {
      expect(extractFile("js", source, source.split("\n").length, 2_000).symbols).toBeDefined();
    }

    // The parser process gets 2 s for one file; this machine may be slower.
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});

describe("limits and hostile files", () => {
  it("texts that are no module names are counted, and never recorded", () => {
    const found = facts(
      ['""', '" ./a"', '"./a\\nb"', '"./a\\u202eb"', `"./${"a".repeat(1_023)}"`, '"./\\ud800"']
        .map((text) => `import ${text};`)
        .join("\n"),
    ).references;
    expect([found.modules, found.imports, found.counts]).toEqual([[], [], { import_invalid: 6 }]);
    expect(isSpecifier("./" + "a".repeat(1_022))).toBe(true);
    // Calls of what they would have imported are known to lead nowhere.
    expect(describeSource('import { a } from "";\na();').counts).toEqual({
      import_invalid: 1,
      call_not_found: 1,
    });
  });

  it("route paths are plain printable text of at most 256 bytes", () => {
    expect(["", "/", "/a b", "/é", "/" + "a".repeat(255)].every(isRoutePath)).toBe(true);
    expect(
      [" /a", "/a\n", "/a\u202eb", "/a\u00a0b", "/\ud800", "/a".repeat(129), "é".repeat(129)].some(
        isRoutePath,
      ),
    ).toBe(false);
    expect(isPlainText("a\u200db", 10)).toBe(false);
  });

  it("stops at the number of facts, and counts the rest", () => {
    const many = Array.from({ length: MAX_FACTS_PER_FILE + 50 }, (_, i) => `function f${i}() {}`);
    const calls = many.map((_, i) => `f${i}();`);
    const { references } = facts([...many, ...calls].join("\n"));
    expect(references.complete).toBe(false);
    // Only the first 2,000 functions are symbols, but every one of them is a name.
    expect(references.uses).toHaveLength(MAX_FACTS_PER_FILE);
    expect(references.counts).toEqual({ call_limit: 50 });

    const source = Array.from({ length: 4_100 }, (_, i) => `import "./m${i}";`).join("\n");
    const limited = facts(source).references;
    expect(limited.complete).toBe(false);
    // Each needs two facts: the module and the import.
    expect(limited.imports).toHaveLength(MAX_FACTS_PER_FILE / 2);
    expect(limited.counts).toEqual({ import_limit: 4_100 - MAX_FACTS_PER_FILE / 2 });
  });

  it("stops at the bytes of facts", () => {
    const source = Array.from(
      { length: 1_200 },
      (_, i) => `import "./${String(i).padEnd(1_000, "x")}";`,
    ).join("\n");
    const result = facts(source);
    expect(result.references.complete).toBe(false);
    expect(result.references.imports.length).toBeGreaterThan(900);
    expect(Buffer.byteLength(encodeFileParse(result))).toBeLessThan(
      MAX_FACT_BYTES_PER_FILE + 20_000,
    );
  });

  it("deep nesting in a function body costs neither the symbols nor the calls", () => {
    const sum = Array(1_500).fill("a()").join("+");
    const found = describeSource(`function a() {}\nfunction b() { return ${sum}; }`, "js");
    expect(found.uses).toEqual(["CALLS b -> a 2-2 x1500"]);
  });

  it("names like object members are ordinary names", () => {
    const source = `import { constructor, toString as __proto__ } from "./x";
constructor(); __proto__(); hasOwnProperty();
export { __proto__, constructor as toString };`;
    expect(describeSource(source, "js")).toMatchObject({
      uses: ['CALLS (file) -> "./x" constructor 2-2', 'CALLS (file) -> "./x" toString 2-2'],
      exports: ['__proto__ = "./x" toString', 'toString = "./x" constructor'],
      counts: { call_undeclared: 1 },
    });
  });
});

describe("references from an untrusted sender", () => {
  const symbols: SymbolFact[] = ["A", "b"].map((name) => ({
    kind: name === "A" ? "class" : "function",
    name,
    qualifiedName: name,
    startLine: 1,
    endLine: 1,
    parent: null,
    exported: false,
  }));
  const ref: Ref = { module: 0, kind: "name", path: ["a"] };
  const good: FileReferences = {
    ...noReferences(),
    modules: ["./a"],
    imports: [{ module: 0, kind: "static", typeOnly: false, startLine: 1, endLine: 2, count: 3 }],
    exports: [{ name: "x", line: 1, ref }],
    stars: [0],
    statics: [1],
    instances: [{ name: "A.b", ref }],
    uses: [{ type: "CALLS", from: null, ref, startLine: 1, endLine: 1, count: 1 }],
    routers: [{ application: true, name: null }],
    routes: [
      {
        router: 0,
        method: "GET",
        path: "/",
        from: 0,
        handler: ref,
        startLine: 1,
        endLine: 1,
      },
    ],
    mounts: [
      { router: 0, path: null, target: 0 },
      { router: 0, path: ref, target: 0 },
      { router: 0, path: "/a", target: ref },
    ],
    counts: { call_dynamic: 1 },
  };
  const decode = (value: unknown) => decodeReferences(value, symbols, 5, 100);

  it("accepts exact ones", () => {
    expect(decode(encodeReferences(good))).toEqual(good);
    expect(decode(encodeReferences(noReferences()))).toEqual(noReferences());
  });

  const use = good.uses[0] as FileReferences["uses"][number];
  const route = good.routes[0] as FileReferences["routes"][number];
  const load = good.imports[0] as FileReferences["imports"][number];

  it.each<[string, Partial<FileReferences>]>([
    ["a module name with a line break", { modules: ["./a\n"] }],
    ["a module name twice", { modules: ["./a", "./a"] }],
    ["an import of an unknown module", { imports: [{ ...load, module: 1 }] }],
    ["an unknown kind of import", { imports: [{ ...load, kind: "eval" as never }] }],
    ["an import on line 0", { imports: [{ ...load, startLine: 0 }] }],
    ["an import after the file", { imports: [{ ...load, endLine: 6 }] }],
    ["an import that ends before it starts", { imports: [{ ...load, startLine: 3 }] }],
    ["an import that never occurs", { imports: [{ ...load, count: 0 }] }],
    ["more occurrences than bytes", { imports: [{ ...load, count: 101 }] }],
    ["an export with a blank in its name", { exports: [{ name: "a b", line: 1, ref }] }],
    ["an export after the file", { exports: [{ name: "a", line: 6, ref }] }],
    ["a star of an unknown module", { stars: [1] }],
    ["a static member that does not exist", { statics: [2] }],
    ["an instance with markup in its name", { instances: [{ name: "<b>", ref }] }],
    ["an unknown type of use", { uses: [{ ...use, type: "READS" as never }] }],
    ["a use by a symbol that does not exist", { uses: [{ ...use, from: 2 }] }],
    ["a class relation of the file", { uses: [{ ...use, type: "EXTENDS" }] }],
    ["a class relation of a function", { uses: [{ ...use, type: "EXTENDS", from: 1 }] }],
    ["this in another file", { uses: [{ ...use, ref: { ...ref, kind: "this" } }] }],
    ["the same star twice", { stars: [0, 0] }],
    ["the same static member twice", { statics: [1, 1] }],
    ["a reference to an unknown module", { uses: [{ ...use, ref: { ...ref, module: 1 } }] }],
    ["an unknown kind of reference", { uses: [{ ...use, ref: { ...ref, kind: "x" as never } }] }],
    ["a reference without a name", { uses: [{ ...use, ref: { ...ref, path: [] } }] }],
    [
      "a reference with too many names",
      { uses: [{ ...use, ref: { ...ref, path: Array(9).fill("a") } }] },
    ],
    ["a reference with source text", { uses: [{ ...use, ref: { ...ref, path: ["a", "f(x)"] } }] }],
    ["a namespace as a member", { uses: [{ ...use, ref: { ...ref, path: ["a", "*"] } }] }],
    [
      "a namespace of the file itself",
      { uses: [{ ...use, ref: { ...ref, module: null, path: ["*"] } }] },
    ],
    ["a route of an unknown router", { routes: [{ ...route, router: 1 }] }],
    ["an unknown method", { routes: [{ ...route, method: "TRACE" as never }] }],
    ["a route path with a line break", { routes: [{ ...route, path: "/a\n" }] }],
    ["a route path that is too long", { routes: [{ ...route, path: "/".repeat(257) }] }],
    ["an unknown handler", { routes: [{ ...route, handler: "x" as never }] }],
    ["a mount path that is a sentence", { mounts: [{ router: 0, path: "a\nb", target: 0 }] }],
    ["a mount at an unknown router", { mounts: [{ router: 1, path: "/", target: 0 }] }],
    ["a mount of an unknown router", { mounts: [{ router: 0, path: "/", target: 1 }] }],
    ["an unknown reason", { counts: { secret: 1 } as never }],
    ["a reason that never occurs", { counts: { call_dynamic: 0 } }],
    ["a reason more often than bytes", { counts: { call_dynamic: 101 } }],
  ])("refuses %s", (_name, change) => {
    expect(decode(encodeReferences({ ...good, ...change }))).toBeUndefined();
  });

  it.each<[string, (row: unknown[]) => unknown]>([
    ["not a list", () => ({})],
    ["a missing part", (row) => row.slice(1)],
    ["an extra part", (row) => [...row, "text"]],
    ["complete as text", (row) => row.with(0, "yes")],
    ["counts as a list", (row) => row.with(11, [])],
    ["no counts", (row) => row.with(11, null)],
    ["an import with an extra field", (row) => row.with(2, [[0, 0, false, 1, 1, 1, "text"]])],
    [
      "too many facts",
      (row) => row.with(2, Array(MAX_FACTS_PER_FILE).fill((row[2] as unknown[])[0])),
    ],
    ["more static members than symbols", (row) => row.with(5, [0, 1, 1])],
  ])("refuses %s", (_name, change) => {
    expect(decode(change(encodeReferences(good)))).toBeUndefined();
  });

  it("accepts as many facts as the parser may send", () => {
    const [first] = good.imports;
    const imports = Array(MAX_FACTS_PER_FILE - good.modules.length).fill(
      first,
    ) as typeof good.imports;
    const only = { ...noReferences(), modules: good.modules };
    expect(decode(encodeReferences({ ...only, imports }))?.imports).toHaveLength(
      MAX_FACTS_PER_FILE - good.modules.length,
    );
  });

  it("refuses more bytes than the parser may send", () => {
    const answer = (modules: number) =>
      decodeFileParse(
        JSON.stringify([
          "parsed",
          [],
          0,
          encodeReferences({
            ...noReferences(),
            modules: Array.from({ length: modules }, (_, i) => `./${i}`.padEnd(1_000, "x")),
          }),
        ]),
        5,
        100,
        10,
      );
    expect(answer(1_000)).toBeDefined();
    expect(answer(1_060)).toBeUndefined();
  });

  it("refuses references of a file that was not parsed", () => {
    const answer = (status: string, references: FileReferences) =>
      decodeFileParse(JSON.stringify([status, [], 0, encodeReferences(references)]), 5, 100, 10);
    const some = { ...noReferences(), counts: { call_dynamic: 1 } };
    expect(answer("parsed", some)).toBeDefined();
    expect(answer("timed_out", noReferences())).toBeDefined();
    expect(answer("timed_out", some)).toBeUndefined();
  });
});
