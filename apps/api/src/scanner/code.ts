/**
 * The code of one file in a small form that flows are traced in (ADR 0008):
 * nested arrays that start with the number of their kind. lower.ts makes it in
 * the parser process, trace.ts reads it in the tracer process, and it never
 * leaves the scanner. It is data: nothing here is ever run.
 */
export const K = {
  /** [name] */
  Id: 0,
  /** [text] */
  Str: 1,
  /** A text that is too long to keep. */
  AnyStr: 2,
  /** [value] */
  Num: 3,
  /** [0 undefined, 1 null, 2 true, 3 false] */
  Const: 4,
  /** [texts, expressions] */
  Tpl: 5,
  /** [items], 0 for a hole */
  Arr: 6,
  /** [line, end, [name | expression | 0 for a spread, value][]] */
  Obj: 7,
  /** [line, end, name, parameters, body, flags] */
  Fn: 8,
  /** [line, end, name, super | 0, [name | expression, value | 0, isStatic][]] */
  Class: 9,
  /** [line, end, callee, arguments, chain, (line, end)[] of the arguments if needed] */
  Call: 10,
  /** [line, end, callee, arguments] */
  New: 11,
  /** [object, name, chain: 1 for `?.`, 2 for what follows it] */
  Member: 12,
  /** [object, expression, chain] */
  Index: 13,
  /** [operator, expression] */
  Unary: 14,
  /** [operator, left, right] */
  Binary: 15,
  /** [operator, left, right] */
  Logic: 16,
  /** [test, then, else, line] */
  Cond: 17,
  /** [operator, target, value, line, end] */
  Assign: 18,
  /** [expression] */
  Await: 19,
  /** [expression] */
  Spread: 20,
  /** [expressions] */
  Seq: 21,
  /** [line, end, tag | name | 0 for a fragment, [name | 0, value, line, end][], children] */
  Jsx: 22,
  /** [line, text] */
  JsxText: 23,
  /** [line, end, expression] */
  JsxExpr: 24,
  This: 25,
  Super: 26,
  /** [expression] */
  Import: 27,
  /** import.meta */
  Meta: 28,
  /** Anything that has no other kind. */
  Unknown: 29,
  Regex: 30,
  /** [expression | 0] */
  Yield: 31,
  /** [target] */
  Update: 32,

  /** [[pattern, value | 0, line, end][], 1 for `let` and `const`] */
  Var: 40,
  /** [expression | 0, line, end] */
  Return: 41,
  /** [expression, line, end] */
  Throw: 42,
  /** [test, then, else, line] */
  If: 43,
  /** [start | 0, test | 0, update | 0, body] */
  For: 44,
  /** [pattern, expression, body, isIn] */
  ForOf: 45,
  /** [test, body, isDo] */
  While: 46,
  /** [expression, [test | 0, statements][]] */
  Switch: 47,
  /** [block, parameter | 0, handler | 0, finalizer | 0] */
  Try: 48,
  /** [statements] */
  Block: 49,
  /** [expression] */
  Expr: 50,
  Break: 51,
  Continue: 52,
  /** [function] */
  FnDecl: 54,
  /** [class] */
  ClassDecl: 55,
  /** [module, [imported, local][]]; "*" is everything */
  ImportFrom: 56,
  /** [[local, exported][], module | 0] */
  ExportNames: 57,
  /** [module, name | 0] */
  ExportAll: 58,
  /** [expression] */
  ExportDefault: 59,
  /** [module], for types that are imported from it. They are gone when the code runs. */
  TypesFrom: 60,

  /** [[name | expression, pattern][], rest | 0] */
  ObjPattern: 70,
  /** [[pattern | 0][], rest | 0] */
  ArrPattern: 71,
  /** [pattern, value] */
  Default: 72,
  /** [pattern] */
  Rest: 73,
} as const;

export const F = {
  Async: 1,
  Arrow: 2,
  Expression: 4,
  Generator: 8,
  Getter: 16,
  Setter: 32,
} as const;

/** One piece of code. What follows the kind depends on it, as described above. */
export type Code = readonly [kind: number, ...rest: any[]]; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A longer text is never a path, a name or a message that is shown. */
export const MAX_CODE_TEXT = 500;
/** The code of one file as JSON; a larger one is left out. */
export const MAX_CODE_BYTES = 3_000_000;

const isCode = (value: unknown): value is Code =>
  Array.isArray(value) && typeof value[0] === "number";

/** Everything directly inside of a piece of code: patterns, expressions and statements. */
export function childrenOf(code: Code): Code[] {
  /** One piece, a list of them, or 0. */
  const pick = (...values: unknown[]): Code[] =>
    values.flatMap((value) =>
      isCode(value) ? [value] : Array.isArray(value) ? value.filter(isCode) : [],
    );
  /** Lists whose entries are not code themselves: their first `size` fields can be. */
  const inside = (list: unknown, size: number): Code[] =>
    (list as unknown[][]).flatMap((entry) => pick(...entry.slice(0, size)));

  switch (code[0]) {
    case K.Tpl:
    case K.Binary:
    case K.Logic:
    case K.Unary:
      return pick(...code.slice(2));
    case K.Obj:
      return inside(code[3], 2);
    case K.Fn:
      return pick(code[4], code[5]);
    case K.Class:
      return [...pick(code[4]), ...inside(code[5], 2)];
    case K.Call:
    case K.New:
      return pick(code[3], code[4]);
    case K.Cond:
    case K.If:
      return pick(code[1], code[2], code[3]);
    case K.Assign:
      return pick(code[2], code[3]);
    case K.Jsx:
      return [...pick(code[3]), ...inside(code[4], 2), ...pick(code[5])];
    case K.JsxExpr:
      return pick(code[3]);
    case K.Var:
      return inside(code[1], 2);
    case K.Switch:
      return [...pick(code[1]), ...inside(code[2], 2)];
    case K.ObjPattern:
      return [...inside(code[1], 2), ...pick(code[2])];
    case K.Return:
    case K.Throw:
    case K.Arr:
    case K.Seq:
    case K.Block:
    case K.Index:
    case K.Member:
    case K.Await:
    case K.Spread:
    case K.Import:
    case K.Yield:
    case K.Update:
    case K.Expr:
    case K.FnDecl:
    case K.ClassDecl:
    case K.ExportDefault:
    case K.For:
    case K.ForOf:
    case K.While:
    case K.Try:
    case K.ArrPattern:
    case K.Default:
    case K.Rest:
      return pick(...code.slice(1));
    default:
      return [];
  }
}
