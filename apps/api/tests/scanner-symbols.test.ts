// The extraction rules of ADR 0005 on hand-checked sources: every expected
// name, kind and line below was counted by hand, not copied from a result.
import { describe, expect, it } from "vitest";
import { decodeFileParse, encodeFileParse } from "../src/scanner/answer.js";
import { extractFile } from "../src/scanner/extract.js";
import { encodeReferences, noReferences } from "../src/scanner/references.js";
import {
  type SymbolFact,
  decodeSymbol,
  isSymbolName,
  parsableExtension,
} from "../src/scanner/symbols.js";

/** "kind qualified.name first-last", then "exported" and the parent's name. */
function describeSymbols(symbols: readonly SymbolFact[]): string[] {
  return symbols.map((symbol) =>
    [
      symbol.kind,
      symbol.qualifiedName,
      `${symbol.startLine}-${symbol.endLine}`,
      ...(symbol.exported ? ["exported"] : []),
      ...(symbol.parent === null ? [] : [`in ${symbols[symbol.parent]?.qualifiedName}`]),
    ].join(" "),
  );
}

function extract(extension: string, text: string, maxSymbols = 2_000) {
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const result = extractFile(extension, text, lines, maxSymbols);
  // Whatever is extracted must pass the checks its receivers apply.
  expect(
    decodeFileParse(encodeFileParse(result).trimEnd(), lines, Buffer.byteLength(text), maxSymbols),
  ).toEqual(result);
  const { status, skippedNames } = result;
  return { status, skippedNames, symbols: describeSymbols(result.symbols) };
}

describe("hand-checked files", () => {
  it("TypeScript", () => {
    const source = `import { readFile } from "node:fs";

/** A comment is not part of the symbol. */
export interface Options {
  depth: number;
}

export type Mode = "a" | "b";
enum Level {
  Low,
}

export abstract class Service<T> {
  static #count = 0;
  readonly name = "x";

  constructor(name: string);
  constructor(name: string, depth?: number) {
    this.run(name);
  }

  get size(): number {
    return 1;
  }
  set size(value: number) {}

  abstract stop(): void;
  #secret() {
    const local = () => 1;
    function inner() {}
  }
  handle = async () => {
    await 1;
  };
  [Symbol.iterator]() {}
  "quoted name"() {}
}

export function parse(input: string): string;
export function parse(input: number): string;
export function parse(input: unknown): string {
  return String(input);
}

namespace Outer.Inner {
  export const flag = true;
  export function help() {}
}

declare global {
  interface Window {}
}
declare module "ambient" {
  export function hidden(): void;
}

const enum Fast { A }
let first = 1, second = (x: number) => x;
export const { alpha, beta: [gamma, ...rest] } = load();
export default Service;
`;

    expect(extract("ts", source)).toEqual({
      status: "parsed",
      // [Symbol.iterator], "quoted name", "ambient" and the function in it.
      skippedNames: 4,
      symbols: [
        "interface Options 4-6 exported",
        "type_alias Mode 8-8 exported",
        "enum Level 9-11",
        "class Service 13-37 exported",
        "method Service.constructor 17-20 in Service",
        "method Service.size 22-24 in Service",
        "method Service.size 25-25 in Service",
        "method Service.stop 27-27 in Service",
        "method Service.#secret 28-31 in Service",
        "method Service.handle 32-34 in Service",
        "function parse 39-43 exported",
        "namespace Outer 45-48",
        "namespace Outer.Inner 45-48 in Outer",
        "variable Outer.Inner.flag 46-46 in Outer.Inner",
        "function Outer.Inner.help 47-47 in Outer.Inner",
        "namespace global 50-52",
        "interface global.Window 51-51 in global",
        "enum Fast 57-57",
        "variable first 58-58",
        "function second 58-58",
        "variable alpha 59-59 exported",
        "variable gamma 59-59 exported",
        "variable rest 59-59 exported",
      ],
    });
  });

  it("TSX", () => {
    const source = `import { memo } from "react";

type Props = { name: string };

export function Hello({ name }: Props) {
  return <p>Hello {name}</p>;
}

export const Box = <T,>({ item }: { item: T }) => (
  <div>{String(item)}</div>
);
const Memo = memo(() => <Hello name="x" />);
export default function () {
  return <Memo />;
}
`;

    expect(extract("tsx", source)).toEqual({
      status: "parsed",
      skippedNames: 0,
      symbols: [
        "type_alias Props 3-3",
        "function Hello 5-7 exported",
        "function Box 9-11 exported",
        "variable Memo 12-12",
        "function default 13-15 exported",
      ],
    });
  });

  it("modern JavaScript, with JSX in a .js file", () => {
    const source = `#!/usr/bin/env node
export const View = () => <b>hi</b>;

class Store {
  static create = () => new Store();
  static {
    globalThis.x = 1;
  }
  async *items() {
    yield 1;
  }
}

function helper() {}
const Alias = class Named {
  run() {}
};
async function main() {}

export { helper, Store as Shop, missing };
export { other } from "./other.js";
export * from "./all.js";
await main();
`;

    for (const extension of ["js", "jsx", "mjs"]) {
      expect(extract(extension, source)).toEqual({
        status: "parsed",
        skippedNames: 0,
        symbols: [
          "function View 2-2 exported",
          "class Store 4-12 exported",
          "method Store.create 5-5 in Store",
          "method Store.items 9-11 in Store",
          "function helper 14-14 exported",
          "class Alias 15-17",
          "method Alias.run 16-16 in Alias",
          "function main 18-18",
        ],
      });
    }
  });

  it("CommonJS, in the style of Express", () => {
    const source = `"use strict";
var app = exports = module.exports = {};
var slice = Array.prototype.slice;

app.use = function use(fn) {
  return this;
};
app.handle = (req) => {
  next();
};

function Router() {}
Router.prototype.route = function (path) {
};
Router.static = class {
  serve() {}
};
imported.extend = function () {};
exports.json = function json() {};
module.exports.slice = slice;
app["get"] = function () {};
app[name] = function () {};
app.settings = {};
function hidden() {
  app.nested = function () {};
}
`;

    expect(extract("cjs", source)).toEqual({
      status: "parsed",
      skippedNames: 2,
      symbols: [
        "variable app 2-2 exported",
        "variable slice 3-3 exported",
        "function app.use 5-7 in app",
        "function app.handle 8-10 in app",
        "function Router 12-12",
        "method Router.prototype.route 13-14 in Router",
        "class Router.static 15-17 in Router",
        "method Router.static.serve 16-16 in Router.static",
        "function imported.extend 18-18",
        "function json 19-19 exported",
        "function hidden 24-26",
      ],
    });
  });

  it("module.exports = { ... } marks what exists and adds only new functions", () => {
    const source = `const a = 1;
function b() {}
class C {}
module.exports = {
  a,
  renamed: b,
  C,
  added: function () {
  },
  short() {},
  arrow: () => 1,
  "text key": () => 1,
  value: 5,
  ...rest,
};
`;

    expect(extract("js", source)).toEqual({
      status: "parsed",
      skippedNames: 1,
      symbols: [
        "variable a 1-1 exported",
        "function b 2-2 exported",
        "class C 3-3 exported",
        "function added 8-9 exported",
        "function short 10-10 exported",
        "function arrow 11-11 exported",
      ],
    });
  });

  it("functions in object literals, also in objects inside them", () => {
    const source = `export const store = {
  save(id) {
    return { nested() {} };
  },
  load: async () => {},
  Model: class {
    run() {}
  },
  get size() { return 1; },
  limits: { reset: function () {} },
  "text key"() {},
  [computed]: () => 1,
  value: 5,
  list: [{ hidden() {} }],
  ...other,
  shorthand,
};
export default {
  start() {},
};
app.handlers = { open() {} };
const typed = { close() {} } satisfies object;
`;

    expect(extract("ts", source)).toEqual({
      status: "parsed",
      skippedNames: 2,
      symbols: [
        "variable store 1-17 exported",
        "method store.save 2-4 in store",
        "method store.load 5-5 in store",
        "class store.Model 6-8 in store",
        "method store.Model.run 7-7 in store.Model",
        "method store.size 9-9 in store",
        "method store.limits.reset 10-10 in store",
        "method default.start 19-19",
        "method app.handlers.open 21-21",
        "variable typed 22-22",
        "method typed.close 22-22 in typed",
      ],
    });
    // A skipped object skips what is in it, and an exported one has members of its own.
    expect(extract("js", "module.exports = { api: { get() {} }, [x]: { put() {} } };")).toEqual({
      status: "parsed",
      skippedNames: 1,
      symbols: ["method api.get 1-1"],
    });
  });

  it("broken syntax: partial, with what could still be read", () => {
    const source = `function before() {}

class Broken {
  ok() {}
  oops( {
}

function after() {
`;
    const result = extract("ts", source);

    expect(result.status).toBe("partial");
    expect(result.symbols.slice(0, 3)).toEqual([
      "function before 1-1",
      expect.stringMatching(/^class Broken 3-/),
      "method Broken.ok 4-4 in Broken",
    ]);
    expect(extract("ts", "function () {}\nclass {}\nconst = 1;\n").symbols).toEqual([]);
  });

  it("Windows line endings, and line breaks that are not newlines", () => {
    const source = "function a() {\r\n}\r\n\r\nclass B {\r\n  c() {}\r\n}\r\n";
    expect(extract("js", source).symbols).toEqual([
      "function a 1-2",
      "class B 4-6",
      "method B.c 5-5 in B",
    ]);
    // Only "\n" counts, as in the file's stored line count: never past the end.
    expect(extract("js", "var a;\rvar b;\u2028var c;\u2029function d() {}").symbols).toEqual([
      "variable a 1-1",
      "variable b 1-1",
      "variable c 1-1",
      "function d 1-1",
    ]);
  });

  it("Unicode names, escapes and a byte order mark", () => {
    const source =
      "\ufeffconst größe = 1;\nfunction 計算() {}\nclass Ñandú {}\nlet \\u0061bc;\nvar 𝒳;\n";
    expect(extract("ts", source).symbols).toEqual([
      "variable größe 1-1",
      "function 計算 2-2",
      "class Ñandú 3-3",
      "variable abc 4-4",
      "variable 𝒳 5-5",
    ]);
  });
});

describe("single rules", () => {
  const symbols = (source: string, extension = "ts") => extract(extension, source).symbols;

  it("overloads next to each other are one symbol; anything between ends them", () => {
    expect(
      symbols("function f(): 1;\nfunction f(a: 1): 1;\nfunction f() {}\nfunction f() {}\n"),
    ).toEqual(["function f 1-3", "function f 4-4"]);
    expect(symbols("declare function f(): 1;\nlet x;\ndeclare function f(a: 1): 1;\n")).toEqual([
      "function f 1-1",
      "variable x 2-2",
      "function f 3-3",
    ]);
    expect(symbols("class A {\n  static m(): 1;\n  m(): 1;\n  m() {}\n}\n")).toEqual([
      "class A 1-5",
      "method A.m 2-2 in A",
      "method A.m 3-4 in A",
    ]);
  });

  it("merged declarations stay separate, and an export marks all of them", () => {
    expect(
      symbols("interface A {}\ninterface A {}\nclass A {}\nnamespace A {}\nexport { A };\n"),
    ).toEqual([
      "interface A 1-1 exported",
      "interface A 2-2 exported",
      "class A 3-3 exported",
      "namespace A 4-4 exported",
    ]);
  });

  it.each([
    ["export default function named() {}", "function named 1-1 exported"],
    ["export default class {}", "class default 1-1 exported"],
    ["export default () => 1;", "function default 1-1 exported"],
    ["export default (class Named {}) as unknown;", "class Named 1-1 exported"],
    ["module.exports = function named() {};", "function named 1-1 exported"],
    ["module.exports = () => 1;", "function module.exports 1-1 exported"],
    ["exports = module.exports = class {};", "class module.exports 1-1 exported"],
    ["const a = 1; export = a;", "variable a 1-1 exported"],
    ["const a = 1; export default a;", "variable a 1-1 exported"],
    ["function a() {} module.exports = a;", "function a 1-1 exported"],
    ["function a() {} exports.b = a;", "function a 1-1 exported"],
    ["var a = exports.a = function () {};", "function a 1-1 exported"],
    ["let a; a = function () {};", "variable a 1-1"],
    ["a = function () {};", "function a 1-1"],
  ])("%s", (source, expected) => {
    expect(symbols(source)).toEqual([expected]);
  });

  it.each([
    "export default { a: 1 };",
    "run({ a() {} });",
    "return_({ a: { b() {} } });",
    "module.exports = { a: 1 };",
    "exports = function () {};",
    "exports.version = '1';",
    "this.a = function () {};",
    "call().a = function () {};",
    "run(function () {});",
    "(function () { function inner() {} })();",
    "if (x) { function inner() {} }",
    "export { a } from './a';",
  ])("no symbol: %s", (source) => {
    expect(symbols(source)).toEqual([]);
  });

  it("names that are not identifiers, or too long, are counted and never recorded", () => {
    const long = "a".repeat(257);
    expect(
      extract("ts", `class A { 'x y'() {} 5() {} [z]() {} get ['w']() { return 1; } }`),
    ).toEqual({
      status: "parsed",
      symbols: ["class A 1-1"],
      skippedNames: 4,
    });
    expect(extract("ts", `var ${long}, ${long.slice(1)}; class ${long} { m() {} }`)).toEqual({
      status: "parsed",
      symbols: [`variable ${long.slice(1)} 1-1`],
      skippedNames: 3,
    });
    // 200 characters, but 400 bytes.
    expect(extract("ts", `var ${"é".repeat(200)};`).skippedNames).toBe(1);
    // Five levels of 250 bytes pass the limit of a qualified name.
    const deep = "b".repeat(250);
    expect(extract("ts", `namespace ${Array(5).fill(deep).join(".")} {}`)).toMatchObject({
      skippedNames: 1,
      symbols: { length: 4 },
    });
  });

  it("counts a skipped name once, however many targets its class is assigned to", () => {
    const source = "a[0]=".repeat(500) + `class{${"5(){}".repeat(500)}}`;
    // The 500 members, and the class itself.
    expect(extract("js", source)).toEqual({ status: "parsed", symbols: [], skippedNames: 501 });
  });

  it("keeps the first symbols up to the limit, and only then says so", () => {
    const source = "class A { m() {} n() {} }\nvar b;\n";
    expect(extract("ts", source, 4).status).toBe("parsed");
    expect(extract("ts", source, 3)).toMatchObject({
      status: "limit_reached",
      symbols: ["class A 1-1", "method A.m 1-1 in A", "method A.n 1-1 in A"],
    });
  });

  it("names like object members are ordinary names", () => {
    expect(
      symbols("class constructor { constructor() {} __proto__() {} }\nvar toString;\n"),
    ).toEqual([
      "class constructor 1-1",
      "method constructor.constructor 1-1 in constructor",
      "method constructor.__proto__ 1-1 in constructor",
      "variable toString 2-2",
    ]);
  });

  it("picks files by extension only", () => {
    for (const path of [
      "a.ts",
      "a.tsx",
      "a.mts",
      "a.cts",
      "a.js",
      "a.JSX",
      "a.mjs",
      "a.cjs",
      "a.d.ts",
    ]) {
      expect(parsableExtension(path), path).toBeDefined();
    }
    for (const path of ["ts", "a.vue", "a.json", "a.ts.txt", "a.mtsx", "js", "a.svelte"]) {
      expect(parsableExtension(path), path).toBeUndefined();
    }
  });
});

describe("symbols from an untrusted sender", () => {
  const earlier: SymbolFact[] = [
    {
      kind: "class",
      name: "A",
      qualifiedName: "A",
      startLine: 1,
      endLine: 3,
      parent: null,
      exported: true,
    },
  ];
  const good = ["method", "m", "A.m", 2, 3, 0, false];
  const decode = (row: unknown) => decodeSymbol(row, earlier, 3);
  const changed = (index: number, value: unknown) => good.with(index, value as never);

  it("accepts an exact one", () => {
    expect(decode(good)).toMatchObject({ name: "m", parent: 0 });
    expect(decode(["variable", "$_a", "$_a", 3, 3, null, true])).toBeDefined();
  });

  it.each<[string, unknown]>([
    ["not a list", { kind: "method" }],
    ["an extra field", [...good, "source text"]],
    ["a missing field", good.slice(1)],
    ["an unknown kind", changed(0, "script")],
    ["a name that is not text", changed(1, 5)],
    ["an empty name", ["method", "", "A.", 2, 3, 0, false]],
    ["a name that is a path", ["method", "b.m", "A.b.m", 2, 3, 0, false]],
    ["a name with a blank", ["method", "a b", "A.a b", 2, 3, 0, false]],
    ["a control character", ["method", "a\n", "A.a\n", 2, 3, 0, false]],
    ["a bidirectional override", ["method", "a\u202e", "A.a\u202e", 2, 3, 0, false]],
    ["a lone surrogate", ["method", "a\ud800", "A.a\ud800", 2, 3, 0, false]],
    ["markup", ["method", "<b>", "A.<b>", 2, 3, 0, false]],
    ["a long name", ["variable", "a".repeat(257), "a".repeat(257), 1, 1, null, false]],
    ["a long name in bytes", ["variable", "é".repeat(129), "é".repeat(129), 1, 1, null, false]],
    [
      "a long qualified name",
      ["variable", "a", "b".repeat(250).concat(".").repeat(5) + "a", 1, 1, null, false],
    ],
    ["a qualified name that ends differently", changed(2, "A.n")],
    ["a qualified name with other text", ["method", "m", "A.x y.m", 2, 3, 0, false]],
    ["a qualified name outside the parent", ["method", "m", "B.m", 2, 3, 0, false]],
    ["line 0", changed(3, 0)],
    ["a fractional line", changed(3, 2.5)],
    ["an end before the start", changed(4, 1)],
    ["an end after the file", changed(4, 4)],
    ["a parent that does not exist", changed(5, 1)],
    ["a negative parent", changed(5, -1)],
    ["a parent by name", changed(5, "length")],
    ["an exported member", changed(6, true)],
    ["exported as text", changed(6, "no")],
  ])("refuses %s", (_name, row) => {
    expect(decode(row)).toBeUndefined();
  });

  /** No references at all, as the parser writes them. */
  const NONE = encodeReferences(noReferences());

  it("accepts a file's answer without anything in it", () => {
    expect(decodeFileParse(JSON.stringify(["parsed", [], 0, NONE]), 1, 10, 2)).toBeDefined();
  });

  it.each<[string, unknown]>([
    ["an unknown status", ["fine", [], 0, NONE]],
    [
      "symbols of a file that timed out",
      ["timed_out", [["variable", "a", "a", 1, 1, null, false]], 0, NONE],
    ],
    ["a negative count", ["parsed", [], -1, NONE]],
    ["more skipped names than bytes", ["parsed", [], 11, NONE]],
    ["no references", ["parsed", [], 0]],
    ["an extra field", ["parsed", [], 0, NONE, "text"]],
    [
      "too many symbols",
      ["parsed", Array(3).fill(["variable", "a", "a", 1, 1, null, false]), 0, NONE],
    ],
  ])("refuses a file's answer with %s", (_name, value) => {
    expect(decodeFileParse(JSON.stringify(value), 1, 10, 2)).toBeUndefined();
  });

  it("knows identifiers", () => {
    expect(["a", "#a", "$", "_1", "ñ", "a\u200d"].every(isSymbolName)).toBe(true);
    expect(["", "#", "1a", "a-b", "a.b", "##a", "a#", " a", "\u200da"].some(isSymbolName)).toBe(
      false,
    );
  });
});
