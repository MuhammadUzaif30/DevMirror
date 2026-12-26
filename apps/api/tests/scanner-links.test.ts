// Linking whole repositories (ADR 0006). The edge lists are complete and were
// written by hand from the sources: an edge too many fails like one too few.
import { describe, expect, it } from "vitest";
import { fillPattern } from "../src/scanner/configs.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import { nextRoute } from "../src/scanner/link.js";
import { type Sources, describeRelation, graph, linkSources } from "./link-fixtures.js";

const edges = async (sources: Sources) => (await graph(sources)).edges;

describe("hand-checked repositories", () => {
  it("relative paths: exact files, extensions, output names and folders", async () => {
    expect(
      await graph({
        "src/main.ts": `import { a } from "./a";
import { b } from "./b.js";
import type { C } from "./c.jsx";
import { d } from "./folder";
import data from "../data.json";
import { e } from "./both";
import "./style.css";
import { up } from "..";
import { f } from "./lib";
import { g } from "./declared";
import gone from "./gone";
a(); b(); d(); e(); up(); f(); g(); gone();
`,
        "src/a.ts": "export const a = () => {};\n",
        "src/b.ts": "export function b() {}\n",
        "src/c.tsx": "export interface C {}\n",
        "src/folder/index.js": "export function d() {}\n",
        "src/both.ts": "export function e() {}\n",
        "src/both.js": "export function e() {}\n",
        "src/style.css": "a {}\n",
        "src/lib/package.json": '{ "main": "./start" }\n',
        "src/lib/start.mjs": "export function f() {}\n",
        "src/lib/index.ts": "export function f() {}\n",
        "src/declared.d.ts": "export declare function g(): void;\n",
        "index.ts": "export function up() {}\n",
        "data.json": "{}\n",
      }),
    ).toEqual({
      edges: [
        "CALLS src/main.ts -> index.ts#up [imported detected] 12-12",
        "CALLS src/main.ts -> src/a.ts#a [imported detected] 12-12",
        "CALLS src/main.ts -> src/b.ts#b [imported detected] 12-12",
        "CALLS src/main.ts -> src/both.ts#e [imported detected] 12-12",
        "CALLS src/main.ts -> src/declared.d.ts#g [imported detected] 12-12",
        "CALLS src/main.ts -> src/folder/index.js#d [imported detected] 12-12",
        "CALLS src/main.ts -> src/lib/start.mjs#f [imported detected] 12-12",
        "IMPORTS src/main.ts -> data.json [relative detected] 5-5",
        "IMPORTS src/main.ts -> index.ts [relative detected] 8-8",
        "IMPORTS src/main.ts -> src/a.ts [relative detected] 1-1",
        "IMPORTS src/main.ts -> src/b.ts [relative detected] 2-2",
        "IMPORTS src/main.ts -> src/both.ts [relative detected] 6-6",
        "IMPORTS src/main.ts -> src/c.tsx [relative detected] type 3-3",
        "IMPORTS src/main.ts -> src/declared.d.ts [relative detected] 10-10",
        "IMPORTS src/main.ts -> src/folder/index.js [relative detected] 4-4",
        "IMPORTS src/main.ts -> src/lib/start.mjs [relative detected] 9-9",
        "IMPORTS src/main.ts -> src/style.css [relative detected] 7-7",
      ],
      routes: [],
      counts: { "src/main.ts": { import_not_found: 1, call_not_found: 1 } },
    });
  });

  it("paths and baseUrl: the nearest configuration, comments, extends, the longest pattern", async () => {
    expect(
      await graph({
        "tsconfig.json": `{
  // The "paths" of the app, with /* everything */ JSON does not allow.
  "extends": ["./config/base", "outside/tsconfig"],
  "compilerOptions": { "paths": { "@/*": ["./gone/*", "./src/*",], "@/ui/*": ["./ui/*"], "exact": ["src/x.ts"] }, },
}
`,
        "config/base.json":
          '{ "compilerOptions": { "baseUrl": "..", "paths": { "no/*": ["x"] } } }\n',
        "src/main.ts": `import { x } from "@/x";
import { button } from "@/ui/button";
import exact from "exact";
import { y } from "src/y";
import "@/nothing";
import "no/thing";
`,
        "src/x.ts": "export const x = 1;\n",
        "src/y.ts": "export const y = 1;\n",
        "ui/button.ts": "export const button = 1;\n",
        // Nearer, so nothing of the root applies.
        "tools/jsconfig.json": '{ "compilerOptions": { "baseUrl": "lib" } }\n',
        "tools/run.js": 'import "helper";\nimport "@/x";\n',
        "tools/lib/helper.js": "\n",
      }),
    ).toEqual({
      edges: [
        "IMPORTS src/main.ts -> src/x.ts [tsconfig_paths detected] 1-1 x2",
        "IMPORTS src/main.ts -> src/y.ts [base_url detected] 4-4",
        "IMPORTS src/main.ts -> ui/button.ts [tsconfig_paths detected] 2-2",
        "IMPORTS src/main.ts -> <no> [package inferred] 6-6",
        "IMPORTS tools/run.js -> tools/lib/helper.js [base_url detected] 1-1",
      ].sort(),
      routes: [],
      counts: { "src/main.ts": { import_not_found: 1 }, "tools/run.js": { import_invalid: 1 } },
    });
  });

  it("workspaces: exports, main, unbuilt output, same names", async () => {
    const lib = (name: string, rest = "") => `{ "name": "${name}"${rest} }\n`;
    expect(
      await graph({
        "package.json": '{ "workspaces": ["packages/*", "!packages/old"] }\n',
        "apps/web/main.ts": `import { a } from "@acme/a";
import { sub } from "@acme/a/sub";
import { deep } from "@acme/a/features/deep";
import { b } from "@acme/b";
import { util } from "@acme/b/util";
import { twin } from "twin";
import "old";
import "example";
import "@acme/a/secret";
a(); sub(); deep(); b(); util(); twin();
`,
        "packages/a/package.json": lib(
          "@acme/a",
          `, "exports": { ".": { "types": "./dist/index.d.ts", "import": { "default": "./index.mjs" } },
             "./sub": "./lib/sub.js", "./features/*": ["./features/*.js"], "./out": "../b/src/util.ts" }`,
        ),
        "packages/a/index.mjs": "export function a() {}\n",
        "packages/a/lib/sub.js": "export function sub() {}\n",
        "packages/a/features/deep.js": "export function deep() {}\n",
        "packages/a/secret.txt": "x\n",
        "packages/b/package.json": lib("@acme/b", ', "main": "dist/index.js"'),
        "packages/b/src/index.ts": "export function b() {}\n",
        "packages/b/src/util.ts": "export function util() {}\n",
        "packages/one/package.json": lib("twin"),
        "packages/one/index.js": "export function twin() {}\n",
        "packages/two/package.json": lib("twin"),
        "packages/two/index.js": "export function twin() {}\n",
        "packages/old/package.json": lib("old"),
        "packages/old/index.js": "\n",
        // Not a workspace: its name means nothing to others.
        "examples/x/package.json": lib("example"),
        "examples/x/index.js": "\n",
      }),
    ).toEqual({
      edges: [
        "CALLS apps/web/main.ts -> packages/a/features/deep.js#deep [imported detected] 10-10",
        "CALLS apps/web/main.ts -> packages/a/index.mjs#a [imported detected] 10-10",
        "CALLS apps/web/main.ts -> packages/a/lib/sub.js#sub [imported detected] 10-10",
        "CALLS apps/web/main.ts -> packages/b/src/index.ts#b [imported inferred] 10-10",
        "CALLS apps/web/main.ts -> packages/b/src/util.ts#util [imported inferred] 10-10",
        "CALLS apps/web/main.ts -> packages/one/index.js#twin [imported uncertain 1] 10-10",
        "CALLS apps/web/main.ts -> packages/two/index.js#twin [imported uncertain 1] 10-10",
        "IMPORTS apps/web/main.ts -> <example> [package inferred] 8-8",
        "IMPORTS apps/web/main.ts -> <old> [package inferred] 7-7",
        "IMPORTS apps/web/main.ts -> packages/a/features/deep.js [workspace detected] 3-3",
        "IMPORTS apps/web/main.ts -> packages/a/index.mjs [workspace detected] 1-1",
        "IMPORTS apps/web/main.ts -> packages/a/lib/sub.js [workspace detected] 2-2",
        "IMPORTS apps/web/main.ts -> packages/b/src/index.ts [workspace_source inferred] 4-4",
        "IMPORTS apps/web/main.ts -> packages/b/src/util.ts [workspace_source inferred] 5-5",
        "IMPORTS apps/web/main.ts -> packages/one/index.js [workspace uncertain 0] 6-6",
        "IMPORTS apps/web/main.ts -> packages/two/index.js [workspace uncertain 0] 6-6",
      ],
      routes: [],
      counts: { "apps/web/main.ts": { import_not_found: 1 } },
    });
  });

  it("packages and built-ins: declared, undeclared, folders that only look like one", async () => {
    expect(
      await edges({
        "package.json":
          '{ "dependencies": { "left": "1" }, "devDependencies": { "@types/right": "1" } }\n',
        "server/main.ts": `import left from "left/deep/file.js";
import right from "right";
import other from "other";
import { readFile } from "fs/promises";
import test from "node:test";
import "server/thing";
import "node:nothing";
import "https://example.com/x.js";
import "#internal";
left(); right.x(); new other.Thing(); readFile();
`,
      }),
    ).toEqual([
      "CALLS server/main.ts -> <left> [package detected] 10-10",
      "CALLS server/main.ts -> <node:fs> [builtin detected] 10-10",
      "CALLS server/main.ts -> <other> [package inferred] 10-10",
      "CALLS server/main.ts -> <right> [package detected] 10-10",
      "IMPORTS server/main.ts -> <left> [package detected] 1-1",
      "IMPORTS server/main.ts -> <node:fs> [builtin detected] 4-4",
      "IMPORTS server/main.ts -> <node:test> [builtin detected] 5-5",
      "IMPORTS server/main.ts -> <other> [package inferred] 3-3",
      "IMPORTS server/main.ts -> <right> [package detected] 2-2",
    ]);
  });

  it("a package reached in several ways is one relation: the worker accepts none twice", async () => {
    expect(
      await edges({
        "package.json": '{ "dependencies": { "lib": "1" } }\n',
        "again.ts": 'export { foo } from "lib";\n',
        "main.ts": `import { bar, Pool } from "lib";
import { foo } from "./again";
bar();
foo();
function run() { const made = new Pool(); made.query(); made.end(); }
class Mine extends Pool { m() { super.m(); Pool(); } }
`,
      }),
    ).toEqual([
      "CALLS main.ts -> <lib> [package detected] 3-3 x2",
      "CALLS main.ts#Mine.m -> <lib> [package detected] 6-6 x2",
      "CALLS main.ts#run -> <lib> [package detected] 5-5",
      // What `made` is follows from a rule.
      "CALLS main.ts#run -> <lib> [package inferred] 5-5 x2",
      "EXTENDS main.ts#Mine -> <lib> [package detected] 6-6",
      "IMPORTS main.ts -> <lib> [package detected] 1-1",
      "IMPORTS main.ts -> again.ts [relative detected] 2-2",
      "RE_EXPORTS again.ts -> <lib> [package detected] 1-1",
    ]);
    // Undeclared: everything about it is inferred, so the two ways meet.
    expect(
      await edges({
        "main.ts": `import { Pool } from "lib";
class Mine extends Pool { m() { super.m(); Pool(); } }
`,
      }),
    ).toContain("CALLS main.ts#Mine.m -> <lib> [package inferred] 2-2 x2");
  });

  it("a path that names a folder never means the file next to it", async () => {
    expect(
      await edges({
        "lib.ts": "\n",
        "lib/index.ts": "\n",
        "lib/a.ts": 'import ".";\nimport "./";\nimport "../lib";\n',
        "lib/x/b.ts": 'import "..";\nimport "../";\n',
        "main.ts": 'import "./lib/";\nimport "./lib";\nimport "./lib/.";\n',
        "none/c.ts": 'import ".";\n',
        "none.ts": "\n",
      }),
    ).toEqual([
      "IMPORTS lib/a.ts -> lib.ts [relative detected] 3-3",
      "IMPORTS lib/a.ts -> lib/index.ts [relative detected] 1-1 x2",
      "IMPORTS lib/x/b.ts -> lib/index.ts [relative detected] 1-1 x2",
      "IMPORTS main.ts -> lib.ts [relative detected] 2-2",
      "IMPORTS main.ts -> lib/index.ts [relative detected] 1-1 x2",
    ]);
  });

  it("an entry that a package keeps for itself is not found", async () => {
    const { edges: found, counts } = await graph({
      "package.json": '{ "workspaces": ["p"] }\n',
      "p/package.json":
        '{ "name": "p", "exports": { "./*": "./dist/*.js", "./internal/*": null } }\n',
      "p/src/open.ts": "\n",
      "p/src/internal/x.ts": "\n",
      "main.ts": 'import "p/open";\nimport "p/internal/x";\n',
    });
    expect(found).toEqual(["IMPORTS main.ts -> p/src/open.ts [workspace_source inferred] 1-1"]);
    expect(counts["main.ts"]).toEqual({ import_not_found: 1 });
  });

  it("one function reached by two names stays two relations: each says how it was found", async () => {
    expect(
      await edges({
        "a.ts": "export function go() {}\n",
        "again.ts": 'export { go } from "./a";\n',
        "main.ts":
          'import { go } from "./a";\nimport { go as other } from "./again";\ngo(); other();\n',
      }),
    ).toEqual([
      "CALLS main.ts -> a.ts#go [imported detected] 3-3",
      "CALLS main.ts -> a.ts#go [reexport detected] 3-3",
      "IMPORTS main.ts -> a.ts [relative detected] 1-1",
      "IMPORTS main.ts -> again.ts [relative detected] 2-2",
      "RE_EXPORTS again.ts -> a.ts [relative detected] 1-1",
    ]);
  });

  it("the last of several configurations wins, and `exports: null` says nothing", async () => {
    const paths = (folder: string) =>
      `{ "compilerOptions": { "paths": { "@/*": ["./${folder}/*"] } } }\n`;
    expect(
      await edges({
        "tsconfig.json": '{ "extends": ["./one.json", "./two.json"] }\n',
        "one.json": paths("one"),
        "two.json": paths("two"),
        "one/x.ts": "\n",
        "two/x.ts": "\n",
        "package.json": '{ "workspaces": ["p"] }\n',
        "p/package.json": '{ "name": "p", "exports": null, "main": "./lib/" }\n',
        "p/lib.js": "\n",
        "p/lib/index.js": "\n",
        "main.ts": 'import "@/x";\nimport "p";\nimport "./p";\n',
      }),
    ).toEqual([
      "IMPORTS main.ts -> p/lib/index.js [relative detected] 3-3",
      "IMPORTS main.ts -> p/lib/index.js [workspace detected] 2-2",
      "IMPORTS main.ts -> two/x.ts [tsconfig_paths detected] 1-1",
    ]);
  });

  it("pnpm: the version asked for decides whether the package of that name here is meant", async () => {
    const target = async (version: string, own = "") =>
      (
        await edges({
          "pnpm-workspace.yaml": "packages: [x]\n",
          "package.json": `{ "dependencies": { ${version} } }\n`,
          "fixtures/react/package.json": `{ "name": "react"${own} }\n`,
          "fixtures/react/index.js": "\n",
          "main.ts": 'import "react";\n',
        })
      )[0];
    const here = "fixtures/react/index.js [workspace inferred]";
    const outside = "<react> [package inferred]";
    expect(await target('"react": "18"')).toContain(outside);
    expect(await target('"react": "^1.2.0"', ', "version": "1.4.0"')).toContain(here);
    expect(await target('"react": "^2.2.0"', ', "version": "1.4.0"')).toContain(outside);
    expect(await target('"react": "^11"', ', "version": "1.1.0"')).toContain(outside);
    expect(await target('"react": "*"')).toContain(here);
    expect(await target('"react": "catalog:"', ', "version": "x"')).toContain(outside);
    expect(await target('"react": "workspace:*"')).toContain(here);
    expect(await target("")).toContain(here);
  });

  it("CommonJS", async () => {
    expect(
      await graph({
        "main.js": `const app = require("./app");
const { one, two: renamed } = require("./named");
const Service = require("./service");
app(); app.use(); one(); renamed(); one.not();
new Service().run();
`,
        "app.js": `exports = module.exports = createApplication;
function createApplication() {}
createApplication.use = function () {};
`,
        "named.js": `module.exports = { one, two() {}, ...require("./more") };
function one() {}
`,
        "more.js": "exports.more = () => {};\n",
        "service.js": `module.exports = Service;
function Service() {}
Service.prototype.run = function () { this.stop(); };
Service.prototype.stop = function () {};
`,
        "modern.mjs": `import app, { use } from "./app.js";
import { more } from "./named.js";
app(); use(); more();
`,
      }),
    ).toEqual({
      edges: [
        "CALLS main.js -> app.js#createApplication [imported detected] 4-4",
        "CALLS main.js -> app.js#createApplication.use [member detected] 4-4",
        "CALLS main.js -> named.js#one [imported detected] 4-4",
        "CALLS main.js -> named.js#two [imported detected] 4-4",
        "CALLS main.js -> service.js#Service [imported detected] 5-5",
        "CALLS main.js -> service.js#Service.prototype.run [instance inferred] 5-5",
        "CALLS modern.mjs -> app.js#createApplication [imported inferred] 3-3",
        "CALLS modern.mjs -> app.js#createApplication.use [member detected] 3-3",
        "CALLS modern.mjs -> more.js#more [reexport detected] 3-3",
        "CALLS service.js#Service.prototype.run -> service.js#Service.prototype.stop [this inferred] 3-3",
        "IMPORTS main.js -> app.js [relative detected] 1-1",
        "IMPORTS main.js -> named.js [relative detected] 2-2",
        "IMPORTS main.js -> service.js [relative detected] 3-3",
        "IMPORTS modern.mjs -> app.js [relative detected] 1-1",
        "IMPORTS modern.mjs -> named.js [relative detected] 2-2",
        "IMPORTS named.js -> more.js [relative detected] 1-1",
      ],
      routes: [],
      counts: { "main.js": { call_member: 1 } },
    });
  });

  it("re-export chains and cycles", async () => {
    expect(
      await edges({
        "main.ts": `import { deep, renamed, both, circular } from "./one";
import * as all from "./one";
deep(); renamed(); both(); circular(); all.space.deep();
`,
        "one.ts":
          'export * from "./two";\nexport { deep as renamed } from "./two";\nexport * from "./other";\n',
        "two.ts":
          'export * from "./three";\nexport * from "./one";\nexport * as space from "./three";\n',
        "three.ts": "export function deep() {}\nexport function both() {}\n",
        "other.ts": "export function both() {}\n",
        "a.ts": 'import { b } from "./b";\nexport function a() { b(); }\n',
        "b.ts": 'import { a } from "./a";\nexport function b() { a(); b(); }\n',
      }),
    ).toEqual([
      "CALLS a.ts#a -> b.ts#b [imported detected] 2-2",
      "CALLS b.ts#b -> a.ts#a [imported detected] 2-2",
      "CALLS b.ts#b -> b.ts#b [local detected] 2-2",
      "CALLS main.ts -> other.ts#both [reexport uncertain 0] 3-3",
      "CALLS main.ts -> three.ts#both [reexport uncertain 0] 3-3",
      "CALLS main.ts -> three.ts#deep [reexport detected] 3-3 x3",
      "IMPORTS a.ts -> b.ts [relative detected] 1-1",
      "IMPORTS b.ts -> a.ts [relative detected] 1-1",
      "IMPORTS main.ts -> one.ts [relative detected] 1-1 x2",
      "RE_EXPORTS one.ts -> other.ts [relative detected] 3-3",
      "RE_EXPORTS one.ts -> two.ts [relative detected] 1-1 x2",
      "RE_EXPORTS two.ts -> one.ts [relative detected] 2-2",
      "RE_EXPORTS two.ts -> three.ts [relative detected] 1-1 x2",
    ]);
  });

  it("classes across files", async () => {
    expect(
      await edges({
        "base.ts": `import { EventEmitter } from "node:events";
export interface Shape { area(): number; }
export class Base extends EventEmitter {
  constructor() { super(); }
  static make() {}
  log() {}
}
`,
        "child.ts": `import { Base, type Shape } from "./base";
export class Child extends Base implements Shape {
  constructor() { super(); this.log(); this.emit("x"); Child.make(); Child.log(); }
  area() { return 1; }
}
interface Wide extends Shape {}
`,
        "main.ts": `import { Child } from "./child";
const child = new Child();
child.area(); child.log(); child.make();
`,
      }),
    ).toEqual([
      "CALLS base.ts#Base.constructor -> <node:events> [builtin detected] 4-4",
      "CALLS child.ts#Child.constructor -> base.ts#Base.constructor [super detected] 3-3",
      "CALLS child.ts#Child.constructor -> base.ts#Base.log [inherited inferred] 3-3",
      "CALLS child.ts#Child.constructor -> base.ts#Base.make [inherited inferred] 3-3",
      "CALLS main.ts -> base.ts#Base.log [instance inferred] 3-3",
      "CALLS main.ts -> child.ts#Child.area [instance inferred] 3-3",
      "CALLS main.ts#child -> child.ts#Child [imported detected] 2-2",
      "EXTENDS base.ts#Base -> <node:events> [builtin detected] 3-3",
      "EXTENDS child.ts#Child -> base.ts#Base [imported detected] 2-2",
      "EXTENDS child.ts#Wide -> base.ts#Shape [imported detected] 6-6",
      "IMPLEMENTS child.ts#Child -> base.ts#Shape [imported detected] 2-2",
      "IMPORTS base.ts -> <node:events> [builtin detected] 1-1",
      "IMPORTS child.ts -> base.ts [relative detected] 1-1",
      "IMPORTS main.ts -> child.ts [relative detected] 1-1",
    ]);
  });

  it("Express: prefixes across files, mounted twice, unknown and circular mounts", async () => {
    const {
      edges: found,
      routes,
      counts,
    } = await graph({
      "app.ts": `import express from "express";
import users from "./users";
import { items, orphan, loop } from "./items";
const app = express();
app.use("/api", users);
app.use("/v2/", users);
app.use(config.prefix, items);
app.get("/", (req, res) => res.send("home"));
`,
      "users.ts": `import { Router } from "express";
import { list, auth } from "./handlers";
const router = Router();
router.get("/users", auth, list);
router.post("/users", wrap(list));
export default router;
`,
      "items.ts": `import { Router } from "express";
import * as handlers from "./handlers";
export const items = Router();
export const orphan = Router();
export const loop = Router();
items.get("/items", handlers.list);
orphan.get("/orphan", handlers.gone);
loop.use("/loop", loop);
loop.get("/end", handlers.list);
`,
      "handlers.ts": "export const list = () => {};\nexport const auth = () => {};\n",
    });
    expect(routes).toEqual([
      "express GET / app.ts:8",
      "express GET /api/users users.ts:4",
      "express GET /v2/users users.ts:4",
      "express POST /api/users users.ts:5",
      "express POST /v2/users users.ts:5",
      // "…": what stands before the path is not known.
      "express GET …/items items.ts:6",
      "express GET …/orphan items.ts:7",
      "express GET …/loop/end items.ts:9",
    ]);
    expect(found.filter((edge) => edge.startsWith("HANDLES"))).toEqual([
      "HANDLES app.ts -> GET / [express_route detected] 8-8",
      "HANDLES handlers.ts#list -> GET /api/users [express_route detected] 4-4",
      "HANDLES handlers.ts#list -> GET /v2/users [express_route detected] 4-4",
      "HANDLES handlers.ts#list -> GET …/items [express_route detected] 6-6",
      "HANDLES handlers.ts#list -> GET …/loop/end [express_route detected] 9-9",
    ]);
    expect(counts["users.ts"]).toEqual({ route_handler: 2, call_undeclared: 1 });
    expect(counts["items.ts"]).toEqual({ route_handler: 1 });
  });

  it("Express: a name before the router is a function or a path", async () => {
    const { routes } = await graph({
      "app.js": `const express = require("express");
const cors = require("cors");
const { auth, PREFIX } = require("./auth");
const a = express.Router(), b = express.Router(), c = express.Router(), d = express.Router();
const app = module.exports = express();
app.use(auth, a);
app.use(PREFIX, b);
app.use(cors, c);
app.use(gone, d);
a.get("/a", auth); b.get("/b", auth); c.get("/c", auth); d.get("/d", auth);
`,
      "auth.js": 'exports.auth = function () {};\nexports.PREFIX = "/v1";\n',
      "sub.js": `const app = require("./app");
const router = require("express").Router();
app.use("/sub", router);
router.get("/x", (req, res) => {});
`,
    });
    expect(routes).toEqual([
      "express GET /a app.js:10",
      "express GET …/b app.js:10",
      "express GET /c app.js:10",
      "express GET …/d app.js:10",
      // Mounted by a file that only imports the application: not followed.
      "express GET …/x sub.js:4",
    ]);
  });

  it("this in an exported object is another property of it", async () => {
    expect(
      await edges({
        "store.js": `function load() {}
module.exports = { load, save() { this.load(); this.gone(); }, deep: { a() { this.b(); }, b() {} } };
`,
      }),
    ).toEqual([
      "CALLS store.js#deep.a -> store.js#deep.b [this inferred] 2-2",
      "CALLS store.js#save -> store.js#load [this inferred] 2-2",
    ]);
  });

  it("Next.js: files are routes only where Next.js is a dependency", async () => {
    const app = {
      "app/users/[id]/route.ts": `export async function GET() {}
const remove = () => {};
export { remove as DELETE };
export const helper = 1;
`,
      "src/app/(shop)/cart/page.tsx": "export default function Cart() { return null; }\n",
      "pages/api/index.js": "export default (req, res) => {};\n",
      "pages/about.jsx": "const About = () => null;\nexport default About;\n",
      "pages/_app.js": "export default function App() {}\n",
    };
    const withNext = await graph({
      "package.json": '{ "dependencies": { "next": "15" } }\n',
      ...app,
    });
    expect(withNext.routes).toEqual([
      "next GET /users/[id] app/users/[id]/route.ts:1",
      "next DELETE /users/[id] app/users/[id]/route.ts:3",
      "next GET /cart src/app/(shop)/cart/page.tsx:1",
      "next ALL /api pages/api/index.js:1",
      "next GET /about pages/about.jsx:2",
    ]);
    expect(withNext.edges).toEqual([
      "HANDLES app/users/[id]/route.ts#GET -> GET /users/[id] [next_file inferred] 1-1",
      "HANDLES app/users/[id]/route.ts#remove -> DELETE /users/[id] [next_file inferred] 3-3",
      "HANDLES pages/about.jsx#About -> GET /about [next_file inferred] 2-2",
      "HANDLES pages/api/index.js#default -> ALL /api [next_file inferred] 1-1",
      "HANDLES src/app/(shop)/cart/page.tsx#Cart -> GET /cart [next_file inferred] 1-1",
    ]);
    expect((await graph({ "package.json": "{}\n", ...app })).routes).toEqual([]);
    expect(
      (
        await graph({
          "package.json": '{ "dependencies": { "next": "15" } }\n',
          "tools/package.json": "{}\n",
          "tools/pages/x.js": "export default () => {};\n",
        })
      ).routes,
    ).toEqual([]);
  });

  it("Next.js: what a star export passes on is only counted", async () => {
    const { routes, counts } = await graph({
      "package.json": '{ "dependencies": { "next": "15" } }\n',
      "app/a/route.ts": "export function GET() {}\n",
      "app/b/route.ts": 'export * from "../a/route";\n',
      "app/c/page.tsx": 'export * from "../a/route";\n',
    });
    expect(routes).toEqual(["next GET /a app/a/route.ts:1"]);
    expect(counts).toEqual({ "app/b/route.ts": { route_handler: 1 } });
  });

  it.each([
    ["app/page.tsx", "/"],
    ["app/@side/a/page.js", "/a"],
    ["app/[...all]/route.ts", "/[...all]"],
    ["app/(.)photo/page.tsx", undefined],
    ["pages/index.tsx", "/"],
    ["pages/a/index.ts", "/a"],
  ])("Next.js: %s is %s", (path, route) => {
    expect(nextRoute(path)).toMatchObject({ path: route });
  });

  it.each([
    "app/_lib/page.tsx",
    "app/layout.tsx",
    "page.tsx",
    "app/route.d.ts",
    "pages/a.md",
    "lib/pages/a.ts",
  ])("Next.js: %s is no route", (path) => {
    expect(nextRoute(path)).toBeUndefined();
  });
});

describe("what must not be resolved", () => {
  it("methods of the same name, shadowed names, and imports known only at run time", async () => {
    expect(
      await graph({
        "store.ts": "export class Store { save() {} }\nexport function save() {}\n",
        "main.ts": `import { Store, save } from "./store";
function f(store: Store, save: () => void, any: any) { store.save(); save(); any.save(); }
let changing = new Store();
changing.save();
Store.save();
import(process.argv[2]);
require("./" + f);
`,
      }),
    ).toEqual({
      edges: [
        "CALLS main.ts#changing -> store.ts#Store [imported detected] 3-3",
        "IMPORTS main.ts -> store.ts [relative detected] 1-1",
      ],
      routes: [],
      counts: { "main.ts": { call_member: 4, call_local: 1, import_dynamic: 2 } },
    });
  });

  it("a type is nothing to call, and a value nothing to implement", async () => {
    expect(
      await graph({
        "types.ts": "export interface Only {}\nexport const value = 1;\nexport default { a: 1 };\n",
        "main.ts": `import made, { Only, value } from "./types";
Only(); made(); made.b();
class A implements value {}
`,
      }),
    ).toEqual({
      edges: [
        // A default export that is no symbol: the file is as far as it goes.
        "CALLS main.ts -> types.ts [imported inferred] 2-2",
        "IMPORTS main.ts -> types.ts [relative detected] 1-1",
      ],
      routes: [],
      counts: { "main.ts": { call_not_found: 1, call_member: 1, heritage_unresolved: 1 } },
    });
  });
});

describe("hostile repositories", { timeout: 20_000 }, () => {
  it("no path leaves the repository", async () => {
    expect(
      await graph({
        "tsconfig.json": `{ "extends": "../../outside.json", "compilerOptions": {
          "baseUrl": "../..", "paths": { "@/*": ["../../etc/*", "/etc/*"], "ok/*": ["../src/../a*"] } } }`,
        "package.json": '{ "workspaces": ["../*", "/", "packages/*"] }',
        "packages/p/package.json":
          '{ "name": "p", "exports": "../../secret.js", "main": "/etc/passwd" }',
        "secret.js": "\n",
        "etc/passwd.js": "\n",
        "main.ts": `import "../main";
import "../../../../etc/passwd";
import "./../main.ts";
import "@/passwd";
import "p";
import "/etc/passwd";
import "./packages/../main";
`,
      }),
    ).toEqual({
      edges: ["IMPORTS main.ts -> main.ts [relative detected] 7-7"],
      routes: [],
      counts: { "main.ts": { import_not_found: 5, import_invalid: 1 } },
    });
  });

  it("configurations that extend each other, too deeply, or are no JSON", async () => {
    const main = { "main.ts": 'import "@/x";\n', "src/x.ts": "\n" };
    const paths = '"compilerOptions": { "paths": { "@/*": ["./src/*"] } }';
    const chain = (length: number) =>
      Object.fromEntries(
        Array.from({ length }, (_, index) => [
          index === 0 ? "tsconfig.json" : `tsconfig.${index}.json`,
          index === length - 1 ? `{ ${paths} }` : `{ "extends": "./tsconfig.${index + 1}.json" }`,
        ]),
      );
    const found = ["IMPORTS main.ts -> src/x.ts [tsconfig_paths detected] 1-1"];
    expect(
      await edges({
        ...main,
        "tsconfig.json": '{ "extends": ["./tsconfig.b.json", "./tsconfig.json"] }',
        "tsconfig.b.json": '{ "extends": "./tsconfig.json" }',
      }),
    ).toEqual([]);
    expect(await edges({ ...main, ...chain(6) })).toEqual(found);
    expect(await edges({ ...main, ...chain(7) })).toEqual([]);

    for (const text of [
      "{",
      "[]",
      "null",
      '"x"',
      "",
      "[".repeat(100_000),
      `{ ${paths}`,
      '{ "compilerOptions": { "paths": { "@/*": "./src/*" } } }',
      '{ "compilerOptions": { "paths": { "@/*": [["./src/*"], 5, null] } } }',
      '{ "compilerOptions": { "paths": { "@/**": ["./src/*"] } } }',
      '{ "__proto__": { "compilerOptions": { "paths": { "@/*": ["./src/*"] } } } }',
    ]) {
      expect(await edges({ ...main, "tsconfig.json": text })).toEqual([]);
    }

    // A comment, a trailing comma and a byte order mark change nothing.
    expect(
      await edges({ ...main, "tsconfig.json": `\ufeff{ /* , } */ ${paths}, // }\n }` }),
    ).toEqual(found);
  });

  it("only relative paths inside the repository are followed in configurations", async () => {
    const found = async (config: string, more: Record<string, string> = {}) =>
      edges({ "main.ts": 'import "@/x";\n', "src/x.ts": "\n", "tsconfig.json": config, ...more });
    const paths = (target: string, base = "") =>
      `{ "compilerOptions": { ${base} "paths": { "@/*": ["${target}"] } } }`;
    expect(await found(paths("./src/*"))).toHaveLength(1);
    expect(await found(paths("/src/*"))).toEqual([]);
    expect(await found(paths("../src/*"))).toEqual([]);
    // A base outside: its targets are not looked up from somewhere else instead.
    expect(await found(paths("./src/*", '"baseUrl": "..",'))).toEqual([]);
    // The configuration of a package, which is not installed.
    const extended = { "base/tsconfig.json": paths("../src/*") };
    expect(await found('{ "extends": "./base/tsconfig.json" }', extended)).toHaveLength(1);
    expect(await found('{ "extends": "base/tsconfig.json" }', extended)).toEqual([]);
  });

  it("very long patterns are not used", async () => {
    const found = (pattern: string) =>
      edges({
        "main.ts": 'import "n";\n',
        "package.json": `{ "workspaces": ["${pattern}"] }`,
        "p/n/package.json": '{ "name": "n" }',
        "p/n/index.ts": "\n",
      });
    expect(await found(`${"./".repeat(500)}p/*`)).toEqual([
      "IMPORTS main.ts -> p/n/index.ts [workspace detected] 1-1",
    ]);
    expect(await found(`${"./".repeat(600)}p/*`)).toEqual([
      "IMPORTS main.ts -> <n> [package inferred] 1-1",
    ]);
    expect(fillPattern("a/*/*", "b")).toBe("a/b/b");
    expect(fillPattern("*".repeat(1_000), "a".repeat(900))).toBeUndefined();
  });

  it("a route that is too long with its prefix is counted", async () => {
    const { routes, counts } = await graph({
      "app.js": `const express = require("express");
const app = express(), api = express.Router();
app.use("/${"a".repeat(200)}", api);
api.get("/${"b".repeat(100)}", (req, res) => {});
`,
    });
    expect(routes).toEqual([]);
    expect(counts["app.js"]).toMatchObject({ route_path: 1 });
  });

  it("configurations above the limits are not read", async () => {
    const config = '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }';
    const sources = { "main.ts": 'import "@/x";\n', "src/x.ts": "\n", "tsconfig.json": config };
    const count = async (limits: object) => (await graph(sources, limits)).edges.length;
    expect(await count({ maxConfigFileBytes: config.length })).toBe(1);
    expect(await count({ maxConfigFileBytes: config.length - 1 })).toBe(0);
    expect(await count({ maxConfigBytes: config.length })).toBe(1);
    expect(await count({ maxConfigBytes: config.length - 1 })).toBe(0);
  });

  it("large configurations cost little time", async () => {
    const started = performance.now();
    const paths = Array.from({ length: 9_000 }, (_, i) => `"a${i}*b": ["x*"]`).join(",");
    await linkSources({
      "tsconfig.json": `{ "compilerOptions": { "paths": { ${paths} } } }`,
      "package.json": `{ "workspaces": [${'"*a*a*a*a*a*a*a*b/**/**/**/**/**/x",'.repeat(5_000)}] }`,
      "tsconfig.a.json": "[" + "[,],".repeat(60_000) + "]",
      ...Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [
          `p/${"a".repeat(200)}${i}/package.json`,
          `{ "name": "n${i}" }`,
        ]),
      ),
      "main.ts": Array.from({ length: 1_500 }, (_, i) => `import "a${i}/x";`).join("\n"),
    });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("stars and patterns without end are no paths, and cost neither time nor memory", async () => {
    const started = performance.now();
    const long = "a".repeat(900);
    const stars = "*".repeat(200_000);
    const { edges: found } = await graph({
      "tsconfig.json": `{ "compilerOptions": { "paths": { "x/*": ["${stars}", "${"*".repeat(1_000)}"] } } }`,
      "package.json": `{ "workspaces": ["${"**/".repeat(20_000)}", ${`"${"**/".repeat(300)}",`.repeat(150)} "p/*"] }`,
      ...Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [`p/n${i}/package.json`, `{ "name": "n${i}" }`]),
      ),
      "p/n0/package.json": `{ "name": "n0", "exports": { "./*": ["${stars}", "./*.ts"] } }`,
      "p/n0/a.ts": "\n",
      "main.ts": `import "x/${long}";\nimport "n0/${long}";\nimport "n0/a";\n`,
    });
    expect(found).toEqual(["IMPORTS main.ts -> p/n0/a.ts [workspace detected] 3-3"]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("a chain of 10,000 re-exports ends, and is counted as not found", async () => {
    // One file for every 50 links: each is an import of the file itself.
    const names = 10_000;
    const links = Array.from(
      { length: names },
      (_, i) => `export { n${i + 1} as n${i} } from "./chain${Math.floor((i + 1) / 1_000)}";`,
    );
    const sources: Record<string, string> = {
      "main.ts":
        'import { n0, n9950 } from "./chain0";\nimport { n9950 as near } from "./chain9";\nn0(); near();\n',
      "chain10.ts": "export function n10000() {}\n",
    };

    for (let file = 0; file < 10; file += 1) {
      sources[`chain${file}.ts`] = links.slice(file * 1_000, (file + 1) * 1_000).join("\n");
    }

    const { edges: found, counts } = await graph(sources);
    expect(found.filter((edge) => edge.startsWith("CALLS"))).toEqual([
      "CALLS main.ts -> chain10.ts#n10000 [reexport detected] 3-3",
    ]);
    expect(counts["main.ts"]).toEqual({ call_not_found: 1 });
  });

  it("classes that extend each other end", async () => {
    const { counts } = await graph({
      "a.ts": `import { B } from "./b";
export class A extends B { run() { this.gone(); super.gone(); } }
const a = new A();
a.gone(); A.gone();
class Self extends Self { run() { super.run(); } }
`,
      "b.ts": 'import { A } from "./a";\nexport class B extends A {}\n',
    });
    expect(counts["a.ts"]).toEqual({ call_member: 4 });
  });

  it("many routers mounted on each other end", async () => {
    const started = performance.now();
    const count = 40;
    const lines = ['import { Router } from "express";'];
    for (let i = 0; i < count; i += 1) lines.push(`const r${i} = Router();`);
    for (let i = 0; i < count; i += 1)
      for (let j = 0; j < count; j += 1) lines.push(`r${i}.use("/${i}", r${j});`);
    lines.push('r0.get("/x", () => {});');
    const { routes } = await graph({ "main.ts": lines.join("\n") });
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.length).toBeLessThanOrEqual(5);
    expect(routes.every((route) => route.includes("…"))).toBe(true);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("limits", () => {
  const callers = (count: number) =>
    Array.from({ length: count }, (_, i) => `export function f${i}() { target(); }`).join("\n");
  const sources = {
    "a.ts": `import { target } from "./t";\n${callers(20)}\n`,
    "b.ts": `import { target } from "./t";\n${callers(20)}\n`,
    "t.ts": "export function target() {}\n",
  };

  it("relations of one file: the rest is counted, and only that file is marked", async () => {
    const { links } = await linkSources({ ...sources, "b.ts": "\n" }, { maxRelationsPerFile: 10 });
    expect(links.relations).toHaveLength(10);
    expect(links.outcomes).toEqual([
      { status: "limit_reached", counts: { call_limit: 11 } },
      { status: "resolved", counts: {} },
      { status: "resolved", counts: {} },
    ]);
  });

  it("relations of the run: imports first, then the files in order", async () => {
    const { links } = await linkSources(sources, { maxRelations: 30 });
    expect(links.relations).toHaveLength(30);
    expect(links.outcomes.map((outcome) => outcome?.counts)).toEqual([{}, { call_limit: 12 }, {}]);
  });

  it("a group is stored as a whole or not at all", async () => {
    const twins = {
      "main.ts": 'import { x } from "./all";\nx();\n',
      "all.ts": 'export * from "./a";\nexport * from "./b";\n',
      "a.ts": "export function x() {}\n",
      "b.ts": "export function x() {}\n",
    };
    const counted = async (maxRelationsPerFile: number) =>
      (await linkSources(twins, { maxRelationsPerFile })).links.relations.filter(
        ({ type }) => type === "CALLS",
      ).length;
    expect([await counted(2), await counted(3)]).toEqual([0, 2]);
  });

  it("stores at most five candidates", async () => {
    const files = Array.from({ length: 7 }, (_, i) => `f${i}`);
    const { links } = await linkSources({
      "main.ts": 'import { x } from "./all";\nx();\n',
      "all.ts": files.map((name) => `export * from "./${name}";\n`).join(""),
      ...Object.fromEntries(files.map((name) => [`${name}.ts`, "export function x() {}\n"])),
    });
    expect(links.relations.filter(({ type }) => type === "CALLS")).toHaveLength(5);
  });

  it("out of time: everything left is counted, and the run still ends normally", async () => {
    let asked = 0;
    // Enough for the two imports and five calls.
    const result = await linkSources(sources, {}, () => (asked += 1) > 7);
    expect(result.links.relations).toHaveLength(7);
    expect(result.links.outcomes).toEqual([
      { status: "timed_out", counts: { call_timeout: 15 } },
      { status: "timed_out", counts: { call_timeout: 20 } },
      { status: "resolved", counts: {} },
    ]);
    const none = await linkSources(sources, {}, () => true);
    expect(none.links.relations).toEqual([]);
    expect(none.links.outcomes[0]?.counts).toEqual({ import_timeout: 1, call_timeout: 20 });
  });

  it("the defaults are the ones of the plan", () => {
    expect(SCAN_LIMITS).toMatchObject({
      maxResolveMs: 30_000,
      maxRelationsPerFile: 2_000,
      maxRelations: 200_000,
    });
  });

  it("a description names what an edge connects", async () => {
    const result = await linkSources({ "a.ts": "function a() { a(); }\n" });
    expect(describeRelation(result, result.links.relations[0] as never)).toBe(
      "CALLS a.ts#a -> a.ts#a [local detected] 1-1",
    );
  });
});
