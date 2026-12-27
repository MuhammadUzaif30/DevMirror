// The only file that uses the TypeScript package, and only its parser: no
// program, no type checker, no module resolution, no file access. Everything
// else sees extractFile(), so another parser could replace this file. It runs
// only inside the parser process (parser.ts). First come the symbols a file
// declares, then the references: what the file says about other code.
import ts from "typescript";
import type { FileParse } from "./answer.js";
import {
  type ExportFact,
  type FileReferences,
  HTTP_METHODS,
  type HttpMethod,
  type ImportKind,
  MAX_FACTS_PER_FILE,
  MAX_FACT_BYTES_PER_FILE,
  MAX_PATH_NAMES,
  MODULE_NAMESPACE,
  MODULE_VALUE,
  type MountFact,
  type Outcome,
  type Ref,
  type RefKind,
  type UseType,
  decodeReferences,
  encodeFact,
  encodeReferences,
  isDeclaredName,
  isRoutePath,
  isSpecifier,
  noReferences,
} from "./references.js";
import { type SymbolFact, type SymbolKind, isQualifiedName, isSymbolName } from "./symbols.js";

const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  ts: ts.ScriptKind.TS,
  mts: ts.ScriptKind.TS,
  cts: ts.ScriptKind.TS,
  tsx: ts.ScriptKind.TSX,
};

/** Where a symbol is declared. `index` is null for the file itself. */
interface Container {
  /** SKIPPED: its own name was left out, so its members are left out as well. */
  index: number | null;
  prefix: string;
}

const FILE: Container = { index: null, prefix: "" };
const SKIPPED = -1;

/** A function declared without a body: more overloads may follow. */
type Overload = { name: string; isStatic: boolean; index: number } | undefined;

/** Splits `a = b = value` into its targets and its value. */
function splitAssignment(expression: ts.Expression): {
  targets: ts.Expression[];
  value: ts.Expression;
} {
  const targets: ts.Expression[] = [];
  let value = unwrap(expression);

  while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    targets.push(unwrap(value.left));
    value = unwrap(value.right);
  }

  return { targets, value };
}

const isFunctionValue = (value: ts.Expression) =>
  ts.isFunctionExpression(value) || ts.isArrowFunction(value);

/** The name in `function name() {}` used as a value. */
const ownName = (value: ts.Expression) =>
  ts.isFunctionExpression(value) || ts.isClassExpression(value) ? value.name?.text : undefined;

/** `a.b.c` as its names; undefined if any part is not a plain name. */
function namePath(expression: ts.Expression): string[] | undefined {
  const names: string[] = [];
  let current = expression;

  while (ts.isPropertyAccessExpression(current)) {
    names.push(current.name.text);
    current = current.expression;
  }

  return ts.isIdentifier(current) ? [...names, current.text].reverse() : undefined;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (node.modifiers ?? []).some((item) => item.kind === kind);
}

/**
 * The symbols one file declares at module level, in namespaces, in classes and
 * in object literals (ADR 0005 and 0006 have the exact rules), and what the
 * whole file refers to. Nothing declared inside a function body is a symbol.
 * Throws RangeError for a file that is nested too deeply.
 */
export function extractFile(
  extension: string,
  text: string,
  lineCount: number,
  maxSymbols: number,
  /** Gets the same tree, before the symbols are read from it. */
  alsoRead?: (file: ts.SourceFile, lineAt: (offset: number) => number) => void,
): FileParse {
  const file = ts.createSourceFile(
    "file." + extension,
    text,
    {
      languageVersion: ts.ScriptTarget.ESNext,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    false,
    // JavaScript files may contain JSX whatever their extension.
    SCRIPT_KINDS[extension] ?? ts.ScriptKind.JSX,
  );
  const symbols: SymbolFact[] = [];
  /** First symbol of each qualified name, to find what `app.use = ...` belongs to. */
  const byQualifiedName = new Map<string, number>();
  /** Names of this file that an export statement mentions. */
  const exportedNames = new Set<string>();
  const newlines: number[] = [];
  /** Each declaration once, however many names it is assigned to. */
  const skipped = new Set<ts.Node>();
  /** The symbol that each node declares, for the references inside it. */
  const owners = new Map<ts.Node, number>();
  /** What `this` means in a class, or in the functions of an object. */
  const selves = new Map<ts.Node, SelfName>();
  const statics: number[] = [];
  /** Names that nothing declares: `app = function () {}`. */
  const assigned = new Set<string>();
  let full = false;

  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    newlines.push(at);
  }

  /** Counted by "\n" only, like the file's stored line count. */
  function lineAt(offset: number): number {
    let low = 0;
    let high = newlines.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if ((newlines[middle] as number) < offset) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return Math.min(low + 1, Math.max(lineCount, 1));
  }

  alsoRead?.(file, lineAt);

  const endLineOf = (node: ts.Node) => lineAt(Math.max(node.getStart(file), node.end - 1));

  /** Records a symbol; `name` is undefined if it is not an identifier. */
  function add(
    kind: SymbolKind,
    name: string | undefined,
    node: ts.Node,
    { index: parent, prefix }: Container,
    exported = false,
  ): number {
    // The parser's placeholder where a name is missing: a syntax error.
    if (name === "") {
      return SKIPPED;
    }

    const qualifiedName = prefix + name;

    if (name === undefined || parent === SKIPPED || !isQualifiedName(qualifiedName, name)) {
      if (!full) {
        skipped.add(node);
      }

      return SKIPPED;
    }

    if (symbols.length >= maxSymbols) {
      full = true;
      return SKIPPED;
    }

    const index =
      symbols.push({
        kind,
        name,
        qualifiedName,
        startLine: lineAt(node.getStart(file)),
        endLine: endLineOf(node),
        parent,
        exported: exported && parent === null,
      }) - 1;

    if (!byQualifiedName.has(qualifiedName)) {
      byQualifiedName.set(qualifiedName, index);
    }

    if (!owners.has(node)) {
      owners.set(node, index);
    }

    if (hasModifier(node, ts.SyntaxKind.StaticKeyword)) {
      statics.push(index);
    }

    return index;
  }

  const inside = (index: number): Container => ({
    index,
    prefix: index === SKIPPED ? "" : `${(symbols[index] as SymbolFact).qualifiedName}.`,
  });

  /** An identifier or private name; undefined for computed, string and number names. */
  function nameOf(node: ts.PropertyName | ts.ModuleName | undefined): string | undefined {
    return node && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) ? node.text : undefined;
  }

  /**
   * A function or method. Overload signatures and the implementation that
   * follows them directly are one symbol; returns the open overload, if any.
   */
  function addFunction(
    kind: "function" | "method",
    name: string | undefined,
    node: ts.FunctionLikeDeclaration,
    container: Container,
    previous: Overload,
    exported = false,
  ): Overload {
    const isStatic = hasModifier(node, ts.SyntaxKind.StaticKeyword);
    let index: number;

    if (previous && previous.name === name && previous.isStatic === isStatic) {
      index = previous.index;
      const symbol = symbols[index];

      if (symbol) {
        owners.set(node, index);
        symbol.endLine = endLineOf(node);
        symbol.exported ||= exported && symbol.parent === null;
      }
    } else {
      index = add(kind, name, node, container, exported);
    }

    return node.body === undefined && name !== undefined ? { name, isStatic, index } : undefined;
  }

  function visitClass(
    node: ts.ClassLikeDeclaration,
    name: string | undefined,
    at: ts.Node,
    container: Container,
    exported = false,
  ): void {
    const index = add("class", name, at, container, exported);
    const self = inside(index);
    let overload: Overload;

    if (index !== SKIPPED) {
      selves.set(node, { prefix: self.prefix, object: false, index });
    }

    for (const member of node.members) {
      if (ts.isMethodDeclaration(member)) {
        overload = addFunction("method", nameOf(member.name), member, self, overload);
        continue;
      }

      if (ts.isConstructorDeclaration(member)) {
        overload = addFunction("method", "constructor", member, self, overload);
        continue;
      }

      overload = undefined;

      if (ts.isGetAccessor(member) || ts.isSetAccessor(member)) {
        add("method", nameOf(member.name), member, self);
      } else if (ts.isPropertyDeclaration(member) && member.initializer) {
        addValue("method", nameOf(member.name), member, unwrap(member.initializer), self);
      }
    }
  }

  /**
   * The functions and classes of an object literal, also of objects inside it.
   * The object itself is a symbol only as the variable it is given to.
   */
  function visitObject(node: ts.ObjectLiteralExpression, container: Container): void {
    if (container.index !== SKIPPED) {
      selves.set(node, { prefix: container.prefix, object: true });
    }

    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property)) {
        const name = nameOf(property.name);
        const value = unwrap(property.initializer);

        if (ts.isObjectLiteralExpression(value)) {
          visitObject(value, below(container, name));
        } else {
          addValue("method", name, property, value, container);
        }
      } else if (!ts.isShorthandPropertyAssignment(property) && !ts.isSpreadAssignment(property)) {
        add("method", nameOf(property.name), property, container);
      }
    }
  }

  /** Something that is no symbol itself, but whose members can be. */
  const below = ({ index, prefix }: Container, name: string | undefined): Container =>
    name === undefined || index === SKIPPED
      ? { index: SKIPPED, prefix: "" }
      : { index, prefix: `${prefix}${name}.` };

  /** A function or class that is given a name; false if the value is neither. */
  function addValue(
    kind: "function" | "method",
    name: string | undefined,
    at: ts.Node,
    value: ts.Expression,
    container: Container,
    exported = false,
  ): boolean {
    if (isFunctionValue(value)) {
      add(kind, name, at, container, exported);
      return true;
    }

    if (ts.isClassExpression(value)) {
      visitClass(value, name, at, container, exported);
      return true;
    }

    return false;
  }

  /** The names a declaration binds: one, or several when it destructures. */
  function visitBinding(
    node: ts.VariableDeclaration | ts.BindingElement,
    container: Container,
    exported: boolean,
  ): void {
    if (!ts.isIdentifier(node.name)) {
      for (const element of node.name.elements) {
        if (ts.isBindingElement(element)) {
          visitBinding(element, container, exported);
        }
      }

      return;
    }

    const name = node.name.text;

    if (ts.isVariableDeclaration(node) && node.initializer) {
      // `var app = exports = module.exports = value` exports app.
      const { targets, value } = splitAssignment(node.initializer);
      const exports = container.index === null && targets.some((target) => exportTarget(target));

      if (addValue("function", name, node, value, container, exported || exports)) {
        return;
      }

      const index = add("variable", name, node, container, exported || exports);

      if (ts.isObjectLiteralExpression(value)) {
        visitObject(value, inside(index));
      }

      return;
    }

    add("variable", name, node, container, exported);
  }

  /** "module" for module.exports, the name for exports.name; else undefined. */
  function exportTarget(target: ts.Expression): { name?: string } | undefined {
    const path = namePath(target);

    if (path?.[0] === "module" && path[1] === "exports") {
      path.shift();
    }

    if (path?.[0] !== "exports" || path.length > 2) {
      return undefined;
    }

    if (path.length === 2) {
      return { name: path[1] as string };
    }

    // `exports = ...` alone only changes a local variable.
    return ts.isIdentifier(target) ? undefined : {};
  }

  /** `module.exports = { a, b: c, d() {} }` */
  function visitExportObject(node: ts.ObjectLiteralExpression): void {
    selves.set(node, { prefix: "", object: true });

    for (const property of node.properties) {
      if (ts.isShorthandPropertyAssignment(property)) {
        exportedNames.add(property.name.text);
      } else if (ts.isPropertyAssignment(property)) {
        const value = unwrap(property.initializer);

        if (ts.isIdentifier(value)) {
          exportedNames.add(value.text);
        } else if (ts.isObjectLiteralExpression(value)) {
          visitObject(value, below(FILE, nameOf(property.name)));
        } else {
          addValue("function", nameOf(property.name), property, value, FILE, true);
        }
      } else if (!ts.isSpreadAssignment(property)) {
        add("function", nameOf(property.name), property, FILE, true);
      }
    }
  }

  /** The CommonJS forms: a function or class assigned to a name, and exports. */
  function visitAssignment(expression: ts.Expression): void {
    const { targets, value } = splitAssignment(expression);

    for (const target of targets) {
      const exports = exportTarget(target);

      if (exports) {
        if (ts.isIdentifier(value)) {
          exportedNames.add(value.text);
        } else if (exports.name !== undefined) {
          if (ts.isObjectLiteralExpression(value)) {
            visitObject(value, below(FILE, exports.name));
          } else {
            addValue("function", exports.name, expression, value, FILE, true);
          }
        } else if (ts.isObjectLiteralExpression(value)) {
          visitExportObject(value);
        } else {
          const own = ownName(value);
          const container = own === undefined ? { index: null, prefix: "module." } : FILE;
          addValue("function", own ?? "exports", expression, value, container, true);
        }

        continue;
      }

      if (ts.isElementAccessExpression(target)) {
        // app["use"] = function: the name is text, not an identifier.
        addValue("function", undefined, expression, value, FILE);
        continue;
      }

      const path = namePath(target);

      if (!path) {
        continue;
      }

      const name = path.pop() as string;

      if (path.length === 0) {
        if (name !== "exports" && !byQualifiedName.has(name)) {
          addValue("function", name, expression, value, FILE);

          if (byQualifiedName.has(name)) {
            assigned.add(name);
          }
        }

        continue;
      }

      // The longest part of the path that is a symbol of this file is the parent.
      let known = path.length;
      while (known > 0 && !byQualifiedName.has(path.slice(0, known).join("."))) known -= 1;

      const parent: Container = {
        index: known === 0 ? null : (byQualifiedName.get(path.slice(0, known).join(".")) as number),
        prefix: path.join(".") + ".",
      };

      if (ts.isObjectLiteralExpression(value)) {
        visitObject(value, below(parent, name));
      } else if (isFunctionValue(value)) {
        selves.set(value, { prefix: parent.prefix, object: true });
      }

      addValue(
        path.at(-1) === "prototype" ? "method" : "function",
        name,
        expression,
        value,
        parent,
      );
    }
  }

  function visitStatements(statements: readonly ts.Statement[], container: Container): void {
    let overload: Overload;

    for (const node of statements) {
      const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
      const fallback = hasModifier(node, ts.SyntaxKind.DefaultKeyword) ? "default" : "";

      if (ts.isFunctionDeclaration(node)) {
        overload = addFunction(
          "function",
          node.name?.text ?? fallback,
          node,
          container,
          overload,
          exported,
        );
        continue;
      }

      overload = undefined;

      if (ts.isClassDeclaration(node)) {
        visitClass(node, node.name?.text ?? fallback, node, container, exported);
      } else if (ts.isInterfaceDeclaration(node)) {
        add("interface", node.name.text, node, container, exported);
      } else if (ts.isTypeAliasDeclaration(node)) {
        add("type_alias", node.name.text, node, container, exported);
      } else if (ts.isEnumDeclaration(node)) {
        add("enum", node.name.text, node, container, exported);
      } else if (ts.isModuleDeclaration(node)) {
        visitNamespace(node, container, exported);
      } else if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          visitBinding(declaration, container, exported);
        }
      } else if (container.index !== null) {
        // Exports and assignments are followed at module level only.
      } else if (ts.isExportAssignment(node)) {
        const value = unwrap(node.expression);

        if (ts.isIdentifier(value)) {
          exportedNames.add(value.text);
        } else if (ts.isObjectLiteralExpression(value)) {
          visitObject(value, below(FILE, "default"));
        } else {
          addValue("function", ownName(value) ?? "default", node, value, FILE, true);
        }
      } else if (ts.isExportDeclaration(node)) {
        // With a module name it is a re-export (declareExports).
        if (!node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const { propertyName, name } of node.exportClause.elements) {
            exportedNames.add((propertyName ?? name).text);
          }
        }
      } else if (ts.isExpressionStatement(node)) {
        visitAssignment(node.expression);
      }
    }
  }

  function visitNamespace(
    node: ts.ModuleDeclaration,
    container: Container,
    exported: boolean,
  ): void {
    const self = inside(add("namespace", nameOf(node.name), node, container, exported));

    if (node.body && ts.isModuleBlock(node.body)) {
      visitStatements(node.body.statements, self);
    } else if (node.body && ts.isModuleDeclaration(node.body)) {
      // namespace A.B {}
      visitNamespace(node.body, self, false);
    }
  }

  visitStatements(file.statements, FILE);

  for (const symbol of symbols) {
    // Several declarations of one name (an interface and a class) all count.
    if (symbol.qualifiedName === symbol.name && exportedNames.has(symbol.name)) {
      symbol.exported = true;
    }
  }

  const { parseDiagnostics } = file as unknown as { parseDiagnostics: readonly unknown[] };

  return {
    status: full ? "limit_reached" : parseDiagnostics.length > 0 ? "partial" : "parsed",
    symbols,
    skippedNames: skipped.size,
    references: tryReferences(
      file,
      {
        symbols,
        names: byQualifiedName,
        assigned,
        owners,
        selves,
        statics,
        lineAt: (node) => lineAt(node.getStart(file)),
        endLineOf,
      },
      lineCount,
    ),
  };
}

// References (ADR 0006). Names are followed as far as this file reaches, scope
// by scope, so a parameter called `save` is never taken for the import called
// `save`. The tree is walked with a list instead of recursion: function bodies
// may be nested far deeper than declarations.

/** The members of a class, or of an object with functions, start with `prefix`. */
interface SelfName {
  prefix: string;
  object: boolean;
  /** The symbol of a class. */
  index?: number;
}

/** What extract.ts knows about the same tree. */
interface SymbolMap {
  symbols: readonly SymbolFact[];
  /** First position of each qualified name. */
  names: ReadonlyMap<string, number>;
  assigned: ReadonlySet<string>;
  owners: ReadonlyMap<ts.Node, number>;
  selves: ReadonlyMap<ts.Node, SelfName>;
  statics: number[];
  lineAt: (node: ts.Node) => number;
  endLineOf: (node: ts.Node) => number;
}

/** Removes what does not change a value: parentheses and type assertions. */
function unwrap(expression: ts.Expression): ts.Expression {
  let inner = expression;

  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isNonNullExpression(inner)
  ) {
    inner = inner.expression;
  }

  return inner;
}

/** Functions and objects that exist without being declared or imported. */
const GLOBALS: ReadonlySet<string> = new Set(
  `AbortController AbortSignal AggregateError Array ArrayBuffer Atomics BigInt BigInt64Array
   BigUint64Array Blob Boolean BroadcastChannel Buffer CSS CustomEvent DOMException DOMParser
   DataView Date DocumentFragment Element Error EvalError Event EventSource EventTarget File
   FileReader FinalizationRegistry Float32Array Float64Array FormData Function HTMLElement Headers
   Image Int16Array Int32Array Int8Array IntersectionObserver Intl Iterator JSON Map Math
   MessageChannel MutationObserver Node Notification Number Object Promise Proxy RangeError
   ReadableStream ReferenceError Reflect RegExp Request ResizeObserver Response Set
   SharedArrayBuffer String Symbol SyntaxError TextDecoder TextEncoder TransformStream TypeError
   URIError URL URLSearchParams Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap
   WeakRef WeakSet WebAssembly WebSocket Worker WritableStream XMLHttpRequest addEventListener
   alert atob btoa cancelAnimationFrame clearImmediate clearInterval clearTimeout confirm console
   crypto customElements decodeURI decodeURIComponent dispatchEvent document encodeURI
   encodeURIComponent escape eval fetch getComputedStyle history importScripts indexedDB isFinite
   isNaN localStorage location matchMedia navigator parseFloat parseInt performance postMessage
   process prompt queueMicrotask removeEventListener reportError requestAnimationFrame
   requestIdleCallback require screen sessionStorage setImmediate setInterval setTimeout
   structuredClone unescape`.split(/\s+/),
);
/** `window.fetch()` is `fetch()`. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

/** Something of a module: `path` starts with what is taken from it. */
interface Imported {
  module: number;
  path: string[];
}

type Binding =
  /** A symbol of the file, by its qualified name. */
  | { kind: "symbol"; name: string; router?: number; text?: string }
  | ({ kind: "imported" } & Imported)
  /** Anything else. `made`: the class in `const x = new Service()`. */
  | { kind: "local"; made?: Ref; router?: number; text?: string }
  /** Imported from something that is not the name of a module. */
  | { kind: "lost" };

/** Names of one block, function or file. Types have names of their own. */
class Scope {
  readonly values = new Map<string, Binding>();
  readonly types = new Map<string, Binding>();
  readonly parent: Scope | undefined;
  /** What other blocks of the same namespace declare. */
  readonly merged: ((name: string, space: Space) => Binding | undefined) | undefined;

  constructor(parent?: Scope, merged?: Scope["merged"]) {
    this.parent = parent;
    this.merged = merged;
  }

  find(name: string, space: Space): Binding | undefined {
    return this[space].get(name) ?? this.merged?.(name, space) ?? this.parent?.find(name, space);
  }

  get isEmpty(): boolean {
    return this.values.size + this.types.size === 0;
  }

  both(name: string, binding: Binding): void {
    this.values.set(name, binding);
    this.types.set(name, binding);
  }
}

/** What `this` is: a member of a class or object, or unknown. */
type Self = (SelfName & { isStatic: boolean }) | undefined;

interface Step {
  node: ts.Node;
  scope: Scope;
  /** The nearest enclosing symbol. */
  owner: number | null;
  self: Self;
}

const isVar = (list: ts.VariableDeclarationList) => (list.flags & ts.NodeFlags.BlockScoped) === 0;
const isConst = (list: ts.VariableDeclarationList) =>
  (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;

function hasStatic(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (node.modifiers ?? []).some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword)
  );
}

function children(node: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  ts.forEachChild(node, (child) => void nodes.push(child));
  return nodes;
}

/** `a.b.c` as its first expression and the names after it; undefined for `a[b]`. */
function splitAccess(
  expression: ts.Expression,
): { root: ts.Expression; names: string[] } | undefined {
  const names: string[] = [];
  let root = unwrap(expression);

  while (ts.isPropertyAccessExpression(root)) {
    names.push(root.name.text);
    root = unwrap(root.expression);
  }

  return ts.isElementAccessExpression(root) ? undefined : { root, names: names.reverse() };
}

const literalText = (node: ts.Node | undefined) =>
  node && ts.isStringLiteralLike(node) ? node.text : undefined;

const isLiteral = (node: ts.Node) =>
  ts.isStringLiteralLike(node) ||
  ts.isTemplateExpression(node) ||
  ts.isArrayLiteralExpression(node) ||
  ts.isRegularExpressionLiteral(node) ||
  ts.isNumericLiteral(node);

/** The names that a declaration creates: one, or several when it destructures. */
function* namesOf(pattern: ts.BindingName): Generator<ts.Identifier> {
  const waiting = [pattern];

  for (let name = waiting.pop(); name; name = waiting.pop()) {
    if (ts.isIdentifier(name)) {
      yield name;
    } else {
      waiting.push(
        ...name.elements.flatMap((element) => (ts.isBindingElement(element) ? [element.name] : [])),
      );
    }
  }
}

type Space = "values" | "types";

/** What the blocks of each namespace, by its name and ".", export to one another. */
function namespaceExports(file: ts.SourceFile): Map<string, Record<Space, Set<string>>> {
  const all = new Map<string, Record<Space, Set<string>>>();
  /** `isAmbient`: inside `declare`, where everything is exported. */
  const waiting: { statements: readonly ts.Statement[]; prefix: string; isAmbient: boolean }[] = [
    { statements: file.statements, prefix: "", isAmbient: false },
  ];

  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { prefix } = next;
    const names = all.get(prefix) ?? { values: new Set<string>(), types: new Set<string>() };
    all.set(prefix, names);

    for (const node of next.statements) {
      const isAmbient = next.isAmbient || hasModifier(node, ts.SyntaxKind.DeclareKeyword);
      const isExported = next.isAmbient || hasModifier(node, ts.SyntaxKind.ExportKeyword);

      if (ts.isVariableStatement(node)) {
        for (const { name } of isExported ? node.declarationList.declarations : []) {
          for (const { text } of namesOf(name)) names.values.add(text);
        }
      } else if (
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isModuleDeclaration(node)
      ) {
        const isType = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

        if (isExported && node.name) {
          if (!isType) names.values.add(node.name.text);
          if (!ts.isFunctionDeclaration(node)) names.types.add(node.name.text);
        }
      }

      let at = prefix;

      for (
        let inner: ts.Node | undefined = node;
        inner && ts.isModuleDeclaration(inner);
        inner = inner.body
      ) {
        at += `${inner.name.text}.`;
        const { body } = inner;
        if (body && ts.isModuleBlock(body)) {
          waiting.push({ statements: body.statements, prefix: at, isAmbient });
        } else if (body && ts.isModuleDeclaration(body)) {
          // `namespace A.B {}` is a block of A that exports B.
          const above = all.get(at) ?? { values: new Set<string>(), types: new Set<string>() };
          above.values.add(body.name.text);
          above.types.add(body.name.text);
          all.set(at, above);
        }
      }
    }
  }

  return all;
}

/**
 * Every name that is assigned to, or counted up, after its declaration, or that
 * one function declares with `var` and a value more than once.
 */
function changedNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  /** With the names that `var` gives a value in the function around the node. */
  const waiting: { node: ts.Node; vars: Set<string> }[] = [{ node: file, vars: new Set() }];
  const declare = (list: ts.VariableDeclarationList, vars: Set<string>, isLoop: boolean) => {
    for (const { name, initializer } of isVar(list) ? list.declarations : []) {
      for (const { text } of initializer || isLoop ? namesOf(name) : []) {
        if (vars.has(text)) names.add(text);
        vars.add(text);
      }
    }
  };
  /** Also the names in `[a, { b }] = value`; too many names do no harm. */
  const add = (target: ts.Node) => {
    const targets = [target];

    for (let next = targets.pop(); next; next = targets.pop()) {
      if (ts.isIdentifier(next)) {
        names.add(next.text);
      } else if (!ts.isPropertyAccessExpression(next) && !ts.isElementAccessExpression(next)) {
        for (const child of children(next)) targets.push(child);
      }
    }
  };

  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { node } = next;
    const vars =
      ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)
        ? new Set<string>()
        : next.vars;

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      add(node.left);
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      if (ts.isIdentifier(node.operand)) add(node.operand);
    } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      if (ts.isVariableDeclarationList(node.initializer)) declare(node.initializer, vars, true);
      else add(node.initializer);
    } else if (ts.isVariableDeclarationList(node)) {
      declare(node, vars, false);
    }

    for (const child of children(node)) waiting.push({ node: child, vars });
  }

  return names;
}

/** Paths of one call that are looked at; the rest is counted. */
const MAX_PATHS = 100;

/** Statements that can hold a `var` of the function around them. */
function* statementsWithin(statements: Iterable<ts.Node>): Generator<ts.Node> {
  const waiting = [...statements].reverse();

  for (let node = waiting.pop(); node; node = waiting.pop()) {
    yield node;

    if (
      ts.isBlock(node) ||
      ts.isIfStatement(node) ||
      ts.isIterationStatement(node, false) ||
      ts.isTryStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isSwitchStatement(node) ||
      ts.isCaseBlock(node) ||
      ts.isCaseOrDefaultClause(node) ||
      ts.isLabeledStatement(node) ||
      ts.isWithStatement(node)
    ) {
      for (const child of children(node).reverse()) {
        if (!ts.isExpression(child)) {
          waiting.push(child);
        }
      }
    }
  }
}

/**
 * Whatever goes wrong with the references, the symbols are kept: a file nested
 * too deeply for the walk, or something that the receivers would refuse.
 */
function tryReferences(file: ts.SourceFile, map: SymbolMap, lines: number): FileReferences {
  try {
    const references = extractReferences(file, map);
    const bytes = Buffer.byteLength(file.text);

    if (decodeReferences(encodeReferences(references), map.symbols, lines, bytes)) {
      return references;
    }
  } catch {
    // Falls through: the file is marked as incomplete.
  }

  return { ...noReferences(), complete: false };
}

function extractReferences(file: ts.SourceFile, map: SymbolMap): FileReferences {
  const { symbols, names, assigned, owners, selves, lineAt, endLineOf } = map;
  const result = noReferences();
  result.statics.push(...map.statics);

  const evidence = (node: ts.Node) => ({ startLine: lineAt(node), endLine: endLineOf(node) });
  let facts = 0;
  let bytes = 0;

  const count = (outcome: Outcome, times = 1) => {
    // Never more than the file has characters, whatever is counted twice.
    const total = (result.counts[outcome] ?? 0) + times;
    result.counts[outcome] = Math.min(total, Math.max(file.text.length, 1));
  };

  /** Room for one more fact. */
  function fits(encoded: unknown): boolean {
    const size =
      facts < MAX_FACTS_PER_FILE ? Buffer.byteLength(JSON.stringify(encoded)) + 1 : Infinity;

    if (bytes + size > MAX_FACT_BYTES_PER_FILE) {
      result.complete = false;
      return false;
    }

    facts += 1;
    bytes += size;
    return true;
  }

  // --- Modules ---------------------------------------------------------------
  const modules = new Map<string, number>();

  /** Position of a module name; undefined if it is none, or there is no room. */
  function moduleOf(specifier: string, outcome: "import_invalid" | null): number | undefined {
    const known = modules.get(specifier);

    if (known !== undefined) {
      return known;
    }

    if (!isSpecifier(specifier)) {
      if (outcome) count(outcome);
      return undefined;
    }

    if (!fits(specifier)) {
      if (outcome) count("import_limit");
      return undefined;
    }

    modules.set(specifier, modules.size);
    result.modules.push(specifier);
    return modules.size - 1;
  }

  const imports = new Map<string, FileReferences["imports"][number]>();

  function addImport(
    node: ts.Node,
    specifier: string,
    kind: ImportKind,
    typeOnly = false,
  ): number | undefined {
    const module = moduleOf(specifier, "import_invalid");

    if (module === undefined) {
      return undefined;
    }

    const key = `${module} ${kind} ${typeOnly}`;
    const known = imports.get(key);

    if (known) {
      known.count += 1;
      return module;
    }

    const fact = { module, kind, typeOnly, ...evidence(node), count: 1 };

    if (fits(encodeFact.imports(fact))) {
      imports.set(key, fact);
      result.imports.push(fact);
    } else {
      count("import_limit");
    }

    return module;
  }

  // --- Names -----------------------------------------------------------------
  const top = new Scope();
  const localName = (name: string) => validRef(null, "name", [name]);

  function validRef(module: number | null, kind: RefKind, path: string[]): Ref | undefined {
    return path.length <= MAX_PATH_NAMES &&
      path.every((name, index) => index === 0 || isSymbolName(name)) &&
      (module === null
        ? isDeclaredName(path[0] as string)
        : path[0] === MODULE_NAMESPACE ||
          path[0] === MODULE_VALUE ||
          isSymbolName(path[0] as string))
      ? { module, kind, path }
      : undefined;
  }

  /** A require call with a literal, and the real require: the position of the module. */
  function requiredModule(expression: ts.Expression, scope: Scope): number | undefined {
    if (!ts.isCallExpression(expression) || !isRequire(expression, scope)) {
      return undefined;
    }

    const specifier = literalText(expression.arguments[0]);
    // Counted once, when the walk reaches the call itself.
    return specifier === undefined ? undefined : moduleOf(specifier, null);
  }

  const isRequire = (call: ts.CallExpression, scope: Scope) =>
    ts.isIdentifier(call.expression) &&
    call.expression.text === "require" &&
    call.arguments.length > 0 &&
    !scope.find("require", "values");

  /** The same for a dynamic import that is awaited. */
  function awaitedModule(expression: ts.Expression): number | undefined {
    const call = ts.isAwaitExpression(expression) ? unwrap(expression.expression) : undefined;

    if (!call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword)
      return undefined;

    const specifier = literalText(call.arguments[0]);
    return specifier === undefined ? undefined : moduleOf(specifier, null);
  }

  /** The module, and what of it, that an expression stands for: `require(...).a`. */
  function importedValue(
    expression: ts.Expression | undefined,
    scope: Scope,
  ): Imported | undefined {
    const access = expression && splitAccess(expression);

    if (!access || access.names.length > MAX_PATH_NAMES) {
      return undefined;
    }

    const { root, names: members } = access;
    const of = (module: number, ...path: string[]): Imported | undefined =>
      // Names of names of names: without an end, they would grow with every line.
      path.length <= MAX_PATH_NAMES ? { module, path } : undefined;

    if (ts.isIdentifier(root)) {
      const binding = members.length > 0 ? scope.find(root.text, "values") : undefined;
      return binding?.kind === "imported"
        ? of(binding.module, ...binding.path, ...members)
        : undefined;
    }

    const required = requiredModule(root, scope);

    if (required !== undefined) {
      return of(required, MODULE_VALUE, ...members);
    }

    const awaited = awaitedModule(root);
    return awaited === undefined ? undefined : of(awaited, MODULE_NAMESPACE, ...members);
  }

  /** What a name written in the code leads to, inside this file. */
  function refTo(
    expression: ts.Expression,
    scope: Scope,
    space: Space = "values",
  ): Ref | undefined {
    const access = splitAccess(expression);

    if (!access) {
      return undefined;
    }

    const { root, names: members } = access;

    if (!ts.isIdentifier(root)) {
      const value = importedValue(expression, scope);
      return value && validRef(value.module, "name", value.path);
    }

    const binding =
      scope.find(root.text, space) ??
      (assigned.has(root.text) ? { kind: "symbol" as const, name: root.text } : undefined);

    return binding?.kind === "imported"
      ? validRef(binding.module, "name", [...binding.path, ...members])
      : binding?.kind === "symbol"
        ? validRef(null, "name", [binding.name, ...members])
        : undefined;
  }

  // --- Express -----------------------------------------------------------------
  const isExpress = (module: number) => result.modules[module] === "express";

  /** `express()`, `express.Router()` or `Router()`, if the file imports Express. */
  function createdRouter(
    expression: ts.Expression,
    scope: Scope,
  ): { module: number; application: boolean } | undefined {
    if (!ts.isCallExpression(expression) && !ts.isNewExpression(expression)) {
      return undefined;
    }

    const ref = refTo(expression.expression, scope);

    if (!ref || ref.module === null || !isExpress(ref.module)) {
      return undefined;
    }

    const [first, ...rest] = ref.path;
    const name = (
      first === "default" || first === MODULE_VALUE || first === MODULE_NAMESPACE ? rest : ref.path
    ).join(".");

    return name === "" || name === "default" || name === "Router"
      ? { module: ref.module, application: name !== "Router" }
      : undefined;
  }

  /** At which module each router's calls go to. */
  const routerModules: number[] = [];

  function addRouter(
    expression: ts.Expression | undefined,
    scope: Scope,
    name: string | null,
  ): number | undefined {
    const created = expression && createdRouter(expression, scope);

    if (!created) {
      return undefined;
    }

    const fact = { application: created.application, name };

    if ((name !== null && !isDeclaredName(name)) || !fits(encodeFact.routers(fact))) {
      return undefined;
    }

    routerModules.push(created.module);
    return result.routers.push(fact) - 1;
  }

  const routerNamed = (expression: ts.Expression, scope: Scope): number | undefined => {
    const inner = unwrap(expression);
    const binding = ts.isIdentifier(inner) ? scope.find(inner.text, "values") : undefined;
    return binding?.kind === "symbol" || binding?.kind === "local" ? binding.router : undefined;
  };

  // --- Declarations ----------------------------------------------------------

  let changed: Set<string> | undefined;

  /**
   * Whether any variable of that name is given another value somewhere in the
   * file. What it was declared with then says nothing about its later calls.
   */
  function isChanged(name: string): boolean {
    changed ??= changedNames(file);
    return changed.has(name);
  }

  /** `prefix` is null inside functions and blocks: nothing there is a symbol. */
  function declareVariable(
    node: ts.VariableDeclaration,
    list: ts.VariableDeclarationList | undefined,
    scope: Scope,
    prefix: string | null,
  ): void {
    const initializer = node.initializer && lastValue(node.initializer);
    const isFixed = list !== undefined && isConst(list);

    if (ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const known = initializer && !ts.isIdentifier(initializer) ? initializer : undefined;
      const value = importedValue(known, scope);
      const imported = value && (isFixed || !isChanged(name)) ? value : undefined;

      if (imported) {
        scope.values.set(name, { kind: "imported", ...imported });
        return;
      }

      const router =
        known && createdRouter(known, scope) && (isFixed || !isChanged(name))
          ? addRouter(known, scope, prefix === null ? null : prefix + name)
          : undefined;
      const made =
        isFixed && known && ts.isNewExpression(known) ? refTo(known.expression, scope) : undefined;
      const text = isFixed ? literalText(known) : undefined;

      if (prefix === null) {
        // A `var` without a value does not hide what the same name got before.
        if (initializer || !scope.values.has(name)) {
          scope.values.set(name, {
            kind: "local",
            ...(made && { made }),
            ...(router !== undefined && { router }),
            ...(text !== undefined && { text }),
          });
        }

        return;
      }

      if (made) {
        addInstance(prefix + name, made);
      }

      scope.values.set(name, {
        kind: "symbol",
        name: prefix + name,
        ...(router !== undefined && { router }),
        ...(text !== undefined && { text }),
      });
      return;
    }

    // `const { a, b: c } = require(...)`, also from something imported.
    const source =
      initializer &&
      (ts.isIdentifier(initializer)
        ? importedName(initializer, scope)
        : importedValue(initializer, scope));
    declarePattern(node.name, scope, prefix, source, isFixed);
  }

  function importedName(name: ts.Identifier, scope: Scope) {
    const binding = scope.find(name.text, "values");
    return binding?.kind === "imported"
      ? { module: binding.module, path: binding.path }
      : undefined;
  }

  function addInstance(name: string, ref: Ref): void {
    const fact = { name, ref };

    if (isDeclaredName(name) && fits(encodeFact.instances(fact))) {
      result.instances.push(fact);
    }
  }

  /** `a = b = value`: the value. */
  function lastValue(expression: ts.Expression): ts.Expression {
    let value = unwrap(expression);

    while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      value = unwrap(value.right);
    }

    return value;
  }

  function declarePattern(
    pattern: ts.BindingName,
    scope: Scope,
    prefix: string | null,
    source?: Imported,
    isFixed = false,
  ): void {
    const waiting: { name: ts.BindingName; from: typeof source }[] = [
      { name: pattern, from: source },
    ];

    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const { name, from } = next;

      if (ts.isIdentifier(name)) {
        scope.values.set(
          name.text,
          from && (isFixed || !isChanged(name.text))
            ? { kind: "imported", ...from }
            : prefix === null
              ? { kind: "local" }
              : { kind: "symbol", name: prefix + name.text },
        );
        continue;
      }

      for (const element of name.elements) {
        if (ts.isBindingElement(element)) {
          const key = element.propertyName ?? element.name;
          const taken =
            from &&
            ts.isObjectBindingPattern(name) &&
            !element.dotDotDotToken &&
            ts.isIdentifier(key)
              ? { module: from.module, path: [...from.path, key.text].slice(0, MAX_PATH_NAMES) }
              : undefined;
          waiting.push({ name: element.name, from: taken });
        }
      }
    }
  }

  function declareImport(node: ts.ImportDeclaration): void {
    const specifier = literalText(node.moduleSpecifier);
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : undefined;
    const typeOnly =
      clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
      (named !== undefined &&
        named.length > 0 &&
        clause?.name === undefined &&
        named.every((element) => element.isTypeOnly));
    const module = addImport(node, specifier ?? "", "static", typeOnly);
    const bind = (local: ts.Identifier, name: string) =>
      top.both(
        local.text,
        module === undefined ? { kind: "lost" } : { kind: "imported", module, path: [name] },
      );

    if (clause?.name) {
      bind(clause.name, "default");
    }

    if (bindings && ts.isNamespaceImport(bindings)) {
      bind(bindings.name, MODULE_NAMESPACE);
    }

    for (const element of named ?? []) {
      bind(element.name, (element.propertyName ?? element.name).text);
    }
  }

  /**
   * Declares the names of one list of statements. Functions and classes come
   * first, because they can be used before their line.
   */
  function declareStatements(
    statements: readonly ts.Statement[],
    scope: Scope,
    prefix: string | null,
  ): void {
    const binding = (name: string): Binding =>
      prefix === null ? { kind: "local" } : { kind: "symbol", name: prefix + name };

    for (const node of statements) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        scope.values.set(node.name.text, binding(node.name.text));
      } else if (
        (ts.isClassDeclaration(node) && node.name) ||
        ts.isEnumDeclaration(node) ||
        (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name))
      ) {
        const { text } = node.name as ts.Identifier;
        scope.both(text, binding(text));
      } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        scope.types.set(node.name.text, binding(node.name.text));
      } else if (ts.isImportEqualsDeclaration(node)) {
        const reference = node.moduleReference;
        const specifier = ts.isExternalModuleReference(reference)
          ? literalText(reference.expression)
          : undefined;
        const module =
          specifier === undefined
            ? undefined
            : addImport(node, specifier, "require", node.isTypeOnly);
        scope.both(
          node.name.text,
          module === undefined
            ? { kind: "lost" }
            : { kind: "imported", module, path: [MODULE_VALUE] },
        );
      }
    }

    for (const node of statements) {
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          declareVariable(declaration, node.declarationList, scope, prefix);
        }
      }
    }
  }

  /** `var` belongs to the whole function, whatever block it stands in. */
  function declareVars(statements: readonly ts.Statement[], scope: Scope): void {
    // The ones directly in the list are declared by declareStatements.
    const direct = new Set<ts.Node>(statements);

    for (const node of statementsWithin(statements)) {
      const list = ts.isVariableStatement(node)
        ? node.declarationList
        : ts.isVariableDeclarationList(node)
          ? node
          : undefined;

      if (list && isVar(list) && !direct.has(node)) {
        for (const declaration of list.declarations) {
          if (!ts.isIdentifier(declaration.name) || !scope.values.has(declaration.name.text)) {
            declareVariable(declaration, list, scope, null);
          }
        }
      }
    }
  }

  // --- Exports -----------------------------------------------------------------
  /** With the position of the last one of that name. */
  const exported = new Map<string, number>();

  /** `replaces`: of several assignments to one property, the last one counts. */
  function addExport(name: string, node: ts.Node, ref: Ref | undefined, replaces = false): void {
    if (!ref || !(name === MODULE_VALUE || isSymbolName(name))) {
      return;
    }

    const fact: ExportFact = { name, line: lineAt(node), ref };

    if (fits(encodeFact.exports(fact))) {
      const known = replaces ? exported.get(name) : undefined;

      if (known === undefined) {
        exported.set(name, result.exports.push(fact) - 1);
      } else {
        result.exports[known] = fact;
      }
    }
  }

  /**
   * The value of an export: a name, or the symbol that is created right there by
   * `holder`. Anything else exists, but has no symbol: it gets a name that no
   * symbol of the file has, so nothing else is taken for it.
   */
  function exportedValue(expression: ts.Expression, own: string, holder: ts.Node): Ref | undefined {
    const value = lastValue(expression);
    let nameless = own === MODULE_VALUE ? "module.value" : `module.value.${own}`;
    while (names.has(nameless)) nameless = `module.${nameless}`;
    const imported = importedValue(value, top);

    if (imported) {
      return validRef(imported.module, "name", imported.path);
    }

    if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
      return refTo(value, top) ?? refTo(value, top, "types") ?? localName(nameless);
    }

    const created = symbols[owners.get(holder) ?? -1]?.qualifiedName;

    if (created !== undefined) {
      return localName(created);
    }

    const object = ts.isObjectLiteralExpression(value) ? selves.get(value)?.prefix : undefined;

    if (object) {
      return localName(object.slice(0, -1));
    }

    const made = ts.isNewExpression(value) ? refTo(value.expression, top) : undefined;

    if (made) {
      addInstance(nameless, made);
    }

    return localName(nameless);
  }

  const stars = new Set<number>();

  function addStar(module: number): void {
    if (!stars.has(module) && fits(module)) {
      stars.add(module);
      result.stars.push(module);
    }
  }

  function star(expression: ts.Expression): void {
    const imported =
      importedValue(expression, top) ??
      (ts.isIdentifier(expression) ? importedName(expression, top) : undefined);

    if (imported?.path.length === 1) {
      addStar(imported.module);
    }
  }

  /** "=" for module.exports, the name for exports.name, else undefined. */
  function commonJsTarget(target: ts.Expression): string | undefined {
    const access = splitAccess(target);

    if (!access || !ts.isIdentifier(access.root)) {
      return undefined;
    }

    const path = [access.root.text, ...access.names];

    if (path[0] === "module" && path[1] === "exports" && !top.values.has("module")) {
      path.shift();
    } else if (path.length === 1 || top.values.has("exports")) {
      return undefined;
    }

    return path[0] !== "exports" || path.length > 2 ? undefined : (path[1] ?? MODULE_VALUE);
  }

  /** `holder` declares the symbol, if the value is one: a variable, or the assignment. */
  function exportAssignment(expression: ts.Expression, holder: ts.Node): void {
    let value = unwrap(expression);
    const targets: string[] = [];

    while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const name = commonJsTarget(unwrap(value.left));
      if (name !== undefined) targets.push(name);
      value = unwrap(value.right);
    }

    // Compilers write `exports.a = void 0;` before the value.
    if (ts.isVoidExpression(value)) {
      return;
    }

    for (const name of targets) {
      addExport(name, expression, exportedValue(value, name, holder), true);

      if (name === MODULE_VALUE && ts.isObjectLiteralExpression(value)) {
        exportObject(value);
      }
    }
  }

  /** `module.exports = { a, b: c, d() {}, ...require(...) }` */
  function exportObject(node: ts.ObjectLiteralExpression): void {
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        star(unwrap(property.expression));
      } else if (property.name && ts.isIdentifier(property.name)) {
        const name = property.name.text;
        addExport(
          name,
          property,
          ts.isShorthandPropertyAssignment(property)
            ? refTo(property.name, top)
            : ts.isPropertyAssignment(property)
              ? exportedValue(property.initializer, name, property)
              : localName(symbols[owners.get(property) ?? -1]?.qualifiedName ?? ""),
          true,
        );
      }
    }
  }

  function declareExports(node: ts.Statement): void {
    if (ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier && literalText(node.moduleSpecifier);
      const clause = node.exportClause;
      const module =
        specifier === undefined
          ? undefined
          : addImport(
              node,
              specifier,
              "reexport",
              node.isTypeOnly ||
                (clause !== undefined &&
                  ts.isNamedExports(clause) &&
                  clause.elements.length > 0 &&
                  clause.elements.every((element) => element.isTypeOnly)),
            );

      if (specifier !== undefined && module === undefined) {
        return;
      }

      if (!clause) {
        if (module !== undefined) addStar(module);
      } else if (ts.isNamespaceExport(clause)) {
        if (module !== undefined)
          addExport(clause.name.text, node, validRef(module, "name", [MODULE_NAMESPACE]));
      } else {
        for (const element of clause.elements) {
          const source = element.propertyName ?? element.name;
          addExport(
            element.name.text,
            element,
            module !== undefined
              ? validRef(module, "name", [source.text])
              : ts.isIdentifier(source)
                ? (refTo(source, top) ?? refTo(source, top, "types"))
                : undefined,
          );
        }
      }

      return;
    }

    if (ts.isExportAssignment(node)) {
      const name = node.isExportEquals ? MODULE_VALUE : "default";
      addExport(name, node, exportedValue(node.expression, name, node));
      return;
    }

    if (ts.isExpressionStatement(node)) {
      exportAssignment(node.expression, node.expression);
      return;
    }

    const modifiers = ts.canHaveModifiers(node) ? (node.modifiers ?? []) : [];

    if (ts.isImportEqualsDeclaration(node)) {
      if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
        addExport(node.name.text, node, refTo(node.name, top));
      }

      return;
    }

    if (ts.isVariableStatement(node)) {
      const isExported = modifiers.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);

      for (const declaration of node.declarationList.declarations) {
        if (declaration.initializer) {
          // `var app = exports = module.exports = {}`
          exportAssignment(declaration.initializer, declaration);
        }

        if (isExported) {
          for (const name of namesOf(declaration.name))
            addExport(name.text, name, refTo(name, top));
        }
      }

      return;
    }

    if (
      modifiers.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) &&
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node))
    ) {
      const isDefault = modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword);
      const name = node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
      const shown = isDefault ? "default" : name;

      // The overloads of one function, and merged declarations, are one export.
      if (shown !== undefined && !exported.has(shown)) {
        addExport(shown, node, localName(name ?? "default"));
      }
    }
  }

  // --- Calls and heritage ------------------------------------------------------
  const uses = new Map<string, FileReferences["uses"][number]>();

  function addUse(type: UseType, from: number | null, ref: Ref, node: ts.Node): void {
    const key = `${type} ${from} ${ref.module} ${ref.kind} ${ref.path.join(".")}`;
    const known = uses.get(key);

    if (known) {
      known.count += 1;
      return;
    }

    const fact = { type, from, ref, ...evidence(node), count: 1 };

    if (fits(encodeFact.uses(fact))) {
      uses.set(key, fact);
      result.uses.push(fact);
    } else {
      count(type === "CALLS" ? "call_limit" : "heritage_limit");
    }
  }

  function visitCallee(callee: ts.Expression, { scope, owner, self }: Step, call: ts.Node): void {
    const use = (ref: Ref | undefined) =>
      ref ? addUse("CALLS", owner, ref, call) : count("call_dynamic");
    const access = splitAccess(callee);

    if (!access) {
      count("call_dynamic");
      return;
    }

    const { root, names: members } = access;

    if (root.kind === ts.SyntaxKind.SuperKeyword) {
      if (self && !self.object && members.length <= 1) {
        use(validRef(null, "super", [self.prefix.slice(0, -1), ...members]));
      } else {
        count("call_member");
      }

      return;
    }

    if (root.kind === ts.SyntaxKind.ThisKeyword) {
      if (!self || members.length !== 1) {
        count(members.length === 0 ? "call_dynamic" : "call_member");
      } else if (self.object) {
        use(
          validRef(
            null,
            "this_object",
            self.prefix === "" ? members : [self.prefix.slice(0, -1), ...members],
          ),
        );
      } else {
        use(
          validRef(null, self.isStatic ? "this_static" : "this", [
            self.prefix.slice(0, -1),
            ...members,
          ]),
        );
      }

      return;
    }

    if (ts.isNewExpression(root) && members.length === 1) {
      const made = refTo(root.expression, scope);

      if (made) {
        use(validRef(made.module, "instance", [...made.path, ...members]));
      } else {
        count("call_member");
      }

      return;
    }

    if (!ts.isIdentifier(root)) {
      const imported = importedValue(callee, scope);

      if (imported) {
        use(validRef(imported.module, "name", imported.path));
      } else {
        // `express().get()` and `router.route("/x").get()` call Express as well.
        const chain = members.length === 1 ? chainStart(root, scope) : undefined;
        const express = chain
          ? routerModules[chain.router]
          : members.length > 0
            ? createdRouter(root, scope)?.module
            : undefined;

        if (express !== undefined) {
          use({ module: express, kind: "name", path: [MODULE_NAMESPACE] });
        } else {
          count(
            members.length === 0
              ? "call_dynamic"
              : members.length === 1 && isLiteral(root)
                ? "call_builtin"
                : "call_member",
          );
        }
      }

      return;
    }

    const binding = scope.find(root.text, "values");

    if (binding?.kind === "lost") {
      count("call_not_found");
    } else if (
      members.length > 0 &&
      (binding?.kind === "local" || binding?.kind === "symbol") &&
      binding.router !== undefined
    ) {
      // app.get(...) calls Express.
      use({
        module: routerModules[binding.router] as number,
        kind: "name",
        path: [MODULE_NAMESPACE],
      });
    } else if (binding?.kind === "local") {
      if (binding.made && members.length === 1) {
        use(validRef(binding.made.module, "instance", [...binding.made.path, ...members]));
      } else {
        count(members.length === 0 ? "call_local" : "call_member");
      }
    } else if (binding || assigned.has(root.text)) {
      use(refTo(callee, scope));
    } else if (root.text === "exports" && members.length > 0) {
      // Whatever was assigned to that property.
      const [name, ...rest] = members as [string, ...string[]];
      const own = result.exports[exported.get(name) ?? -1]?.ref;
      if (own) use(validRef(own.module, "name", [...own.path, ...rest]));
      else count("call_member");
    } else if (GLOBAL_OBJECTS.has(root.text) && members.length > 0) {
      count(GLOBALS.has(members[0] as string) ? "call_builtin" : "call_undeclared");
    } else {
      count(GLOBALS.has(root.text) ? "call_builtin" : "call_undeclared");
    }
  }

  function visitHeritage(
    node: ts.ClassLikeDeclaration | ts.InterfaceDeclaration,
    step: Step,
  ): void {
    // The symbol of a class expression belongs to the variable it is given to.
    const own = ts.isInterfaceDeclaration(node) ? owners.get(node) : selves.get(node)?.index;

    if (own === undefined) {
      return;
    }

    for (const clause of node.heritageClauses ?? []) {
      const isType =
        ts.isInterfaceDeclaration(node) || clause.token === ts.SyntaxKind.ImplementsKeyword;

      for (const { expression } of clause.types) {
        const ref = refTo(expression, step.scope, isType ? "types" : "values");
        const access = splitAccess(expression);
        const root = access && ts.isIdentifier(access.root) ? access.root.text : undefined;

        if (ref) {
          addUse(
            clause.token === ts.SyntaxKind.ImplementsKeyword ? "IMPLEMENTS" : "EXTENDS",
            own,
            ref,
            expression,
          );
        } else {
          const known =
            root !== undefined &&
            step.scope.find(root, isType ? "types" : "values") === undefined &&
            GLOBALS.has(root);
          count(known ? "heritage_builtin" : "heritage_unresolved");
        }
      }
    }
  }

  // --- Routes ------------------------------------------------------------------
  const isMethod = (name: string): name is Lowercase<HttpMethod> =>
    (HTTP_METHODS as readonly string[]).includes(name.toUpperCase()) && name === name.toLowerCase();

  /** The router a chain of calls starts from: `app.get(...).get(...)`. */
  function chainStart(
    expression: ts.Expression,
    scope: Scope,
  ): { router: number; route: ts.CallExpression | undefined } | undefined {
    let route: ts.CallExpression | undefined;
    let current = unwrap(expression);

    // Longer chains exist only in code written to be slow to read.
    for (let depth = 0; depth < 50; depth += 1) {
      const router = routerNamed(current, scope);

      if (router !== undefined) {
        return { router, route };
      }

      if (!ts.isCallExpression(current)) {
        return undefined;
      }

      const callee = unwrap(current.expression);

      if (!ts.isPropertyAccessExpression(callee)) {
        return undefined;
      }

      if (callee.name.text === "route") {
        route ??= current;
      } else if (!isMethod(callee.name.text) && callee.name.text !== "use") {
        return undefined;
      }

      current = unwrap(callee.expression);
    }

    return undefined;
  }

  /** A list as an argument, or one value as a list. */
  const listOf = (node: ts.Expression): readonly ts.Expression[] => {
    const inner = unwrap(node);
    return ts.isArrayLiteralExpression(inner) ? inner.elements : [inner];
  };

  /** The text of a literal, or of a constant that holds one. */
  function textOf(node: ts.Expression, scope: Scope): string | undefined {
    const binding = ts.isIdentifier(node) ? scope.find(node.text, "values") : undefined;
    return binding?.kind === "symbol" || binding?.kind === "local"
      ? binding.text
      : literalText(node);
  }

  /** The texts of a path argument; null for each that is not a plain one. */
  function routePaths(node: ts.Expression, scope: Scope): (string | null)[] {
    const items = listOf(node);

    if (items.length > MAX_PATHS) {
      count("route_limit", items.length - MAX_PATHS);
    }

    return items.slice(0, MAX_PATHS).map((item) => {
      const text = textOf(unwrap(item), scope);
      return text !== undefined && isRoutePath(text) ? text : null;
    });
  }

  function visitRoute(call: ts.CallExpression, { scope, owner }: Step): void {
    const callee = unwrap(call.expression);

    if (!ts.isPropertyAccessExpression(callee) || result.routers.length === 0) {
      return;
    }

    const name = callee.name.text;
    const start =
      isMethod(name) || name === "use" ? chainStart(callee.expression, scope) : undefined;

    if (!start || !isMethod(name)) {
      if (start && !start.route) visitMount(call, start.router, scope);
      return;
    }

    const [first, ...others] = call.arguments;
    const path = start.route ? start.route.arguments[0] : first;
    const rest = start.route ? call.arguments : others;

    // `app.get("setting")` reads a setting.
    if (!path || rest.length === 0) {
      return;
    }

    const holder = rest.findLast((argument) => listOf(argument).length > 0);
    const item = holder && listOf(holder).at(-1);
    const last = item && unwrap(item);
    const handler =
      last && (ts.isArrowFunction(last) || ts.isFunctionExpression(last))
        ? ("inline" as const)
        : ((last && refTo(last, scope)) ?? ("unknown" as const));

    for (const text of routePaths(path, scope)) {
      if (text === null) {
        count("route_path");
        continue;
      }

      const fact = {
        router: start.router,
        method: name.toUpperCase() as HttpMethod,
        path: text,
        from: owner,
        handler,
        // From `.get` on: in a chain every call starts at its first line.
        startLine: lineAt(callee.name),
        endLine: endLineOf(call),
      };

      if (fits(encodeFact.routes(fact))) {
        result.routes.push(fact);
      } else {
        count("route_limit");
      }
    }
  }

  /** `app.use("/api", router)`; anything else given to use() is no router and ignored. */
  function visitMount(call: ts.CallExpression, router: number, scope: Scope): void {
    const [first, ...others] = call.arguments;

    if (!first) {
      return;
    }

    const paths = others.length === 0 ? [""] : mountPaths(first, scope);

    for (const node of call.arguments.flatMap((argument) => listOf(argument).map(unwrap))) {
      const target = routerNamed(node, scope) ?? refTo(node, scope);

      for (const path of target === undefined ? [] : paths) {
        const fact: MountFact = { router, path, target: target as number | Ref };

        if (!fits(encodeFact.mounts(fact))) {
          // Marked as incomplete; the rest would not fit either.
          return;
        }

        result.mounts.push(fact);
      }
    }
  }

  /** What the first of several arguments of use() says about the path. */
  function mountPaths(node: ts.Expression, scope: Scope): MountFact["path"][] {
    // Express looks at the first one of a list as well.
    const [item] = listOf(node);
    const first = item && unwrap(item);

    if (
      !first ||
      textOf(first, scope) !== undefined ||
      ts.isTemplateExpression(first) ||
      ts.isBinaryExpression(first) ||
      ts.isRegularExpressionLiteral(first)
    ) {
      return first ? [...new Set(routePaths(node, scope))] : [null];
    }

    if (isMiddleware(first, scope)) {
      return [""];
    }

    // A name can hold a path or a function: that is known when all files are. With
    // a text after it in the list, it can only be a path.
    const others = listOf(node).length > 1 ? new Set(routePaths(node, scope)) : new Set<null>();
    others.delete(null);
    return [refTo(first, scope) ?? null, ...others];
  }

  /** A function, a router, or what a call returns: `app.use(auth(), users)`. */
  const isMiddleware = (node: ts.Expression, scope: Scope) =>
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isCallExpression(node) ||
    routerNamed(node, scope) !== undefined;

  // --- The walk ------------------------------------------------------------------
  let namespaces: ReturnType<typeof namespaceExports> | undefined;
  /** Function bodies, which also hold every `var` of the function. */
  const bodies = new Set<ts.Node>();

  for (const node of file.statements) {
    if (ts.isImportDeclaration(node)) {
      declareImport(node);
    }
  }

  declareStatements(file.statements, top, "");
  declareVars(file.statements, top);
  file.statements.forEach(declareExports);

  /** The scope and `this` for what is inside a node. */
  function enter(node: ts.Node, step: Step): Pick<Step, "scope" | "self"> {
    const { scope, self } = step;

    if (ts.isClassLike(node)) {
      const inner = new Scope(scope);

      if (ts.isClassExpression(node) && node.name) {
        const own = selves.get(node);
        inner.both(
          node.name.text,
          own ? { kind: "symbol", name: own.prefix.slice(0, -1) } : { kind: "local" },
        );
      }

      // Members set `isStatic` for themselves.
      const own = selves.get(node);
      return { scope: inner, self: own && { ...own, isStatic: false } };
    }

    if (ts.isObjectLiteralExpression(node)) {
      return { scope, self };
    }

    if (ts.isClassStaticBlockDeclaration(node) || ts.isPropertyDeclaration(node)) {
      const isStatic = ts.isClassStaticBlockDeclaration(node) || hasStatic(node);
      if (ts.isClassStaticBlockDeclaration(node)) bodies.add(node.body);
      return { scope, self: self && { ...self, isStatic } };
    }

    if (ts.isFunctionLike(node)) {
      const inner = new Scope(scope);

      if (ts.isFunctionExpression(node) && node.name) {
        inner.values.set(node.name.text, { kind: "local" });
      }

      for (const { name } of node.parameters as readonly { name?: ts.BindingName }[]) {
        // Missing in types in the style of JSDoc: `function(string): void`.
        if (name) declarePattern(name, inner, null);
      }

      const { body } = node as ts.FunctionLikeDeclaration;
      if (body) bodies.add(body);

      return { scope: inner, self: selfOfFunction(node, self) };
    }

    if (ts.isModuleBlock(node)) {
      const own = step.owner === null ? undefined : symbols[step.owner];
      const prefix = own?.kind === "namespace" ? `${own.qualifiedName}.` : null;
      const shared =
        prefix === null ? undefined : (namespaces ??= namespaceExports(file)).get(prefix);
      const inner = new Scope(scope, (name, space) =>
        shared?.[space].has(name) && names.has(prefix + name)
          ? { kind: "symbol", name: prefix + name }
          : undefined,
      );
      declareStatements(node.statements, inner, prefix);
      return { scope: inner, self: undefined };
    }

    if (ts.isBlock(node) || ts.isCaseBlock(node)) {
      const isBody = bodies.has(node);
      const inner = new Scope(scope);
      const statements = ts.isBlock(node)
        ? node.statements
        : node.clauses.flatMap((clause) => [...clause.statements]);
      declareStatements(
        // A `var` belongs to the function, which has declared it already.
        statements.filter(
          (item) => isBody || !ts.isVariableStatement(item) || !isVar(item.declarationList),
        ),
        inner,
        null,
      );

      if (isBody) {
        declareVars(statements, inner);
      }

      return { scope: inner.isEmpty ? scope : inner, self };
    }

    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      const inner = new Scope(scope);

      if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
        for (const declaration of node.initializer.declarations) {
          declarePattern(declaration.name, inner, null);
        }
      }

      return { scope: inner, self };
    }

    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const inner = new Scope(scope);
      declarePattern(node.variableDeclaration.name, inner, null);
      return { scope: inner, self };
    }

    return { scope, self };
  }

  /** An arrow function keeps `this`; any other function gets its own. */
  function selfOfFunction(node: ts.SignatureDeclaration, self: Self): Self {
    if (ts.isArrowFunction(node)) {
      return self;
    }

    const own = selves.get(node) ?? objectOf.get(node);

    if (own !== undefined) {
      return own ? { ...own, isStatic: false } : undefined;
    }

    return ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node)
      ? self && !self.object
        ? { ...self, isStatic: hasStatic(node) }
        : undefined
      : undefined;
  }

  /** The functions of an object, with the object they belong to; null: not known by name. */
  const objectOf = new Map<ts.Node, SelfName | null>();

  function noteMembers(node: ts.ObjectLiteralExpression): void {
    const own = selves.get(node) ?? null;

    for (const property of node.properties) {
      objectOf.set(
        ts.isPropertyAssignment(property) ? unwrap(property.initializer) : property,
        own,
      );
    }
  }

  const waiting: Step[] = [{ node: file, scope: top, owner: null, self: undefined }];

  for (let step = waiting.pop(); step; step = waiting.pop()) {
    const { node } = step;
    step.owner = owners.get(node) ?? step.owner;

    if (ts.isObjectLiteralExpression(node)) {
      noteMembers(node);
    } else if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
      visitHeritage(node, step);
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire(node, step.scope)) {
        const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const specifier = literalText(node.arguments[0]);

        if (specifier === undefined) {
          count("import_dynamic");
        } else {
          addImport(node, specifier, isImport ? "dynamic" : "require");
        }
      } else {
        visitCallee(node.expression, step, node);
        visitRoute(node, step);
      }
    } else if (ts.isNewExpression(node)) {
      visitCallee(node.expression, step, node);
    } else if (ts.isTaggedTemplateExpression(node)) {
      visitCallee(node.tag, step, node);
    } else if (ts.isImportTypeNode(node)) {
      const specifier = ts.isLiteralTypeNode(node.argument)
        ? literalText(node.argument.literal)
        : undefined;
      if (specifier !== undefined) addImport(node, specifier, "static", true);
    }

    const inner = enter(node, step);

    for (const child of children(node).reverse()) {
      // Decorators and computed names are read outside of what they belong to.
      const isOutside = ts.isDecorator(child) || ts.isComputedPropertyName(child);
      const { scope, self } = isOutside ? step : inner;
      waiting.push({ node: child, owner: step.owner, scope, self });
    }
  }

  return result;
}
