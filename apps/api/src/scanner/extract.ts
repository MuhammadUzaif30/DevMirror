// The only file that uses the TypeScript package, and only its parser: no
// program, no type checker, no module resolution, no file access. Everything
// else sees extractSymbols(), so another parser could replace this file.
// It runs only inside the parser process (parser.ts).
import ts from "typescript";
import { type FileParse, type SymbolFact, type SymbolKind, isQualifiedName } from "./symbols.js";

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
 * The symbols one file declares at module level, in namespaces and in classes
 * (ADR 0005 has the exact rules). Nothing inside a function body is recorded.
 * Throws RangeError for a file that is nested too deeply.
 */
export function extractSymbols(
  extension: string,
  text: string,
  lineCount: number,
  maxSymbols: number,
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
    const self = inside(add("class", name, at, container, exported));
    let overload: Overload;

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

      add("variable", name, node, container, exported || exports);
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
    for (const property of node.properties) {
      if (ts.isShorthandPropertyAssignment(property)) {
        exportedNames.add(property.name.text);
      } else if (ts.isPropertyAssignment(property)) {
        const value = unwrap(property.initializer);

        if (ts.isIdentifier(value)) {
          exportedNames.add(value.text);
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
          addValue("function", exports.name, expression, value, FILE, true);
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
        }

        continue;
      }

      // The longest part of the path that is a symbol of this file is the parent.
      let known = path.length;
      while (known > 0 && !byQualifiedName.has(path.slice(0, known).join("."))) known -= 1;

      addValue(path.at(-1) === "prototype" ? "method" : "function", name, expression, value, {
        index: known === 0 ? null : (byQualifiedName.get(path.slice(0, known).join(".")) as number),
        prefix: path.join(".") + ".",
      });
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
        } else {
          addValue("function", ownName(value) ?? "default", node, value, FILE, true);
        }
      } else if (ts.isExportDeclaration(node)) {
        // With a module name it is a re-export, which Phase 4 follows.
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
  };
}
