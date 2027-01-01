// Turns the syntax tree of one file into the small form of code.ts. Only
// extract.ts uses this file, inside the parser process. Types are dropped, and
// whatever has no kind of its own becomes "unknown".
import ts from "typescript";
import { type Code, F, K, MAX_CODE_BYTES, MAX_CODE_TEXT } from "./code.js";

/** 1: `a?.b`, 2: `.c` in `a?.b.c`, which is not read either if there is no `a`. */
const chainOf = (
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression,
): number => (node.questionDotToken ? 1 : ts.isOptionalChain(node) ? 2 : 0);

const UNDEFINED: Code = [K.Const, 0];
const UNKNOWN: Code = [K.Unknown];

const text = (value: string): Code => (value.length > MAX_CODE_TEXT ? [K.AnyStr] : [K.Str, value]);

const LOGIC = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.AmpersandAmpersandToken, "&&"],
  [ts.SyntaxKind.BarBarToken, "||"],
  [ts.SyntaxKind.QuestionQuestionToken, "??"],
]);

const has = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (node.modifiers ?? []).some((modifier) => modifier.kind === kind);

/** JSX drops line breaks and the blanks around them. */
const jsxText = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");

const isTypeOnly = (node: ts.Node) =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  has(node, ts.SyntaxKind.DeclareKeyword);

/** The code of `file` as JSON, or null if it is too large. Throws RangeError if nested too deeply. */
export function lowerFile(file: ts.SourceFile, lineAt: (offset: number) => number): string | null {
  const startOf = (node: ts.Node) => lineAt(node.getStart(file));
  const endOf = (node: ts.Node) => lineAt(Math.max(node.getStart(file), node.end - 1));

  function pattern(name: ts.BindingName, start?: ts.Expression): Code {
    const own: Code = ts.isIdentifier(name)
      ? [K.Id, name.text]
      : ts.isObjectBindingPattern(name)
        ? objectPattern(name)
        : arrayPattern(name);
    return start ? [K.Default, own, expression(start)] : own;
  }

  function objectPattern(name: ts.ObjectBindingPattern): Code {
    let rest: Code | 0 = 0;
    const items: unknown[] = [];

    for (const element of name.elements) {
      if (element.dotDotDotToken) {
        rest = pattern(element.name);
      } else {
        const key = element.propertyName
          ? propertyName(element.propertyName)
          : (element.name as ts.Identifier).text;
        items.push([key, pattern(element.name, element.initializer)]);
      }
    }

    return [K.ObjPattern, items, rest];
  }

  function arrayPattern(name: ts.ArrayBindingPattern): Code {
    let rest: Code | 0 = 0;
    const items: (Code | 0)[] = [];

    for (const element of name.elements) {
      if (ts.isOmittedExpression(element)) {
        items.push(0);
      } else if (element.dotDotDotToken) {
        rest = pattern(element.name);
      } else {
        items.push(pattern(element.name, element.initializer));
      }
    }

    return [K.ArrPattern, items, rest];
  }

  /** `[a, b] = value` and `({ a } = value)` look like values. */
  function target(node: ts.Expression): Code {
    const own = bare(node);

    if (ts.isArrayLiteralExpression(own)) {
      let rest: Code | 0 = 0;
      const items = own.elements.flatMap((element): (Code | 0)[] => {
        if (ts.isSpreadElement(element)) {
          rest = target(element.expression);
          return [];
        }
        return [ts.isOmittedExpression(element) ? 0 : target(element)];
      });
      return [K.ArrPattern, items, rest];
    }

    if (ts.isObjectLiteralExpression(own)) {
      let rest: Code | 0 = 0;
      const items: unknown[] = [];

      for (const property of own.properties) {
        if (ts.isShorthandPropertyAssignment(property)) {
          const name: Code = [K.Id, property.name.text];
          const start = property.objectAssignmentInitializer;
          items.push([property.name.text, start ? [K.Default, name, expression(start)] : name]);
        } else if (ts.isPropertyAssignment(property)) {
          items.push([propertyName(property.name), target(property.initializer)]);
        } else if (ts.isSpreadAssignment(property)) {
          rest = target(property.expression);
        }
      }

      return [K.ObjPattern, items, rest];
    }

    if (ts.isBinaryExpression(own) && own.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return [K.Default, target(own.left), expression(own.right)];
    }

    return expression(own);
  }

  /** The name, or the code that makes it. */
  function propertyName(name: ts.PropertyName): string | Code {
    if (ts.isComputedPropertyName(name)) {
      const inner = bare(name.expression);
      return ts.isStringLiteralLike(inner) ? inner.text.slice(0, MAX_CODE_TEXT) : expression(inner);
    }

    return ts.isBigIntLiteral(name) ? UNKNOWN : name.text.slice(0, MAX_CODE_TEXT);
  }

  function bare(node: ts.Expression): ts.Expression {
    let own = node;

    while (
      ts.isParenthesizedExpression(own) ||
      ts.isAsExpression(own) ||
      ts.isNonNullExpression(own) ||
      ts.isSatisfiesExpression(own) ||
      ts.isTypeAssertionExpression(own) ||
      ts.isPartiallyEmittedExpression(own) ||
      ts.isExpressionWithTypeArguments(own)
    ) {
      own = own.expression;
    }

    return own;
  }

  /** `whole` is the declaration around it: `const save = () => …`. */
  function functionCode(
    node: ts.FunctionLikeDeclaration,
    name: string,
    extra = 0,
    whole: ts.Node = node,
  ): Code {
    const { body } = node;
    const before: Code[] = [];
    const parameters = node.parameters
      // `this` as a parameter is only a type.
      .filter((item) => !(ts.isIdentifier(item.name) && item.name.text === "this"))
      .map((item): Code => {
        const own = pattern(item.name, item.initializer);

        if (ts.isConstructorDeclaration(node) && item.modifiers && ts.isIdentifier(item.name)) {
          before.push([
            K.Expr,
            [K.Assign, "=", [K.Member, [K.This], item.name.text, 0], [K.Id, item.name.text], 0, 0],
          ]);
        }

        return item.dotDotDotToken ? [K.Rest, own] : own;
      });
    const isExpression = body !== undefined && !ts.isBlock(body);
    const flags =
      extra |
      (has(node, ts.SyntaxKind.AsyncKeyword) ? F.Async : 0) |
      (ts.isArrowFunction(node) ? F.Arrow : 0) |
      ("asteriskToken" in node && node.asteriskToken ? F.Generator : 0) |
      (isExpression ? F.Expression : 0);
    const code =
      body === undefined
        ? []
        : isExpression
          ? expression(body as ts.Expression)
          : [...before, ...statements((body as ts.Block).statements)];
    return [K.Fn, startOf(whole), endOf(whole), name, parameters, code, flags];
  }

  function classCode(node: ts.ClassLikeDeclaration, name: string): Code {
    const parent = node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)
      ?.types[0];
    const members: unknown[] = [];

    for (const member of node.members) {
      const isStatic = has(member, ts.SyntaxKind.StaticKeyword) ? 1 : 0;

      if (ts.isConstructorDeclaration(member)) {
        if (member.body) members.push(["constructor", functionCode(member, name), 0]);
      } else if (ts.isMethodDeclaration(member) || ts.isAccessor(member)) {
        if (member.body) {
          const key = propertyName(member.name);
          const flag = ts.isGetAccessor(member)
            ? F.Getter
            : ts.isSetAccessor(member)
              ? F.Setter
              : 0;
          members.push([
            key,
            functionCode(member, typeof key === "string" ? key : "", flag),
            isStatic,
          ]);
        }
      } else if (ts.isPropertyDeclaration(member)) {
        const key = propertyName(member.name);
        members.push([
          key,
          member.initializer
            ? named(member.initializer, typeof key === "string" ? key : "")
            : UNDEFINED,
          isStatic,
        ]);
      }
    }

    return [
      K.Class,
      startOf(node),
      endOf(node),
      name,
      parent ? expression(parent.expression) : 0,
      members,
    ];
  }

  /** A function without a name of its own is called by the name it is given to. */
  function named(node: ts.Expression, name: string, whole?: ts.Node): Code {
    const own = bare(node);

    if (ts.isArrowFunction(own) || ts.isFunctionExpression(own)) {
      return functionCode(own, own.name?.text ?? name, 0, whole);
    }

    return ts.isClassExpression(own) ? classCode(own, own.name?.text ?? name) : expression(own);
  }

  function propertiesOf(node: ts.ObjectLiteralExpression): unknown[] {
    const areOptions = isOptions;
    isOptions = false;
    return node.properties.map((property) => {
      if (ts.isSpreadAssignment(property)) {
        return [0, expression(property.expression)];
      }

      if (ts.isShorthandPropertyAssignment(property)) {
        return [property.name.text, [K.Id, property.name.text]];
      }

      const key = propertyName(property.name);
      const name = typeof key === "string" ? key : "";

      if (ts.isPropertyAssignment(property)) {
        return [key, named(property.initializer, areOptions ? "" : name)];
      }

      const flag = ts.isGetAccessor(property)
        ? F.Getter
        : ts.isSetAccessor(property)
          ? F.Setter
          : 0;
      return [key, functionCode(property, areOptions ? "" : name, flag)];
    });
  }

  /** Names of options such as `onSuccess` are not names that someone gave to a function. */
  let isOptions = false;

  function argumentsOf(items: readonly ts.Expression[] | undefined): Code[] {
    return (items ?? []).map((item) => {
      if (ts.isSpreadElement(item)) return [K.Spread, expression(item.expression)];
      const before = isOptions;
      isOptions = ts.isObjectLiteralExpression(bare(item));
      try {
        return expression(item);
      } finally {
        isOptions = before;
      }
    });
  }

  function tagName(node: ts.JsxTagNameExpression): Code | string {
    if (ts.isIdentifier(node)) {
      return /^[a-z]/.test(node.text) ? node.text : [K.Id, node.text];
    }

    return ts.isJsxNamespacedName(node)
      ? `${node.namespace.text}:${node.name.text}`
      : expression(node as ts.Expression);
  }

  function attributes(node: ts.JsxAttributes): unknown[] {
    return node.properties.map((property) => {
      if (ts.isJsxSpreadAttribute(property)) {
        return [0, expression(property.expression), startOf(property), endOf(property)];
      }

      const name = ts.isIdentifier(property.name)
        ? property.name.text
        : `${property.name.namespace.text}:${property.name.name.text}`;
      const { initializer } = property;
      const value: Code = !initializer
        ? [K.Const, 2]
        : ts.isStringLiteral(initializer)
          ? text(initializer.text)
          : ts.isJsxExpression(initializer)
            ? initializer.expression
              ? expression(initializer.expression)
              : UNDEFINED
            : expression(initializer);
      return [name, value, startOf(property), endOf(property)];
    });
  }

  function children(nodes: readonly ts.JsxChild[]): Code[] {
    return nodes.flatMap((node): Code[] => {
      if (ts.isJsxText(node)) {
        const value = jsxText(node.text);
        return value === ""
          ? []
          : [[K.JsxText, lineAt(node.end - 1), value.slice(0, MAX_CODE_TEXT)]];
      }

      if (ts.isJsxExpression(node)) {
        return node.expression
          ? [[K.JsxExpr, startOf(node), endOf(node), expression(node.expression)]]
          : [];
      }

      return [expression(node)];
    });
  }

  function expression(node: ts.Expression): Code {
    const own = bare(node);

    if (ts.isIdentifier(own)) {
      return own.text === "undefined" ? UNDEFINED : [K.Id, own.text];
    }

    if (ts.isStringLiteralLike(own)) return text(own.text);
    if (ts.isNumericLiteral(own)) return [K.Num, Number(own.text)];
    if (ts.isPropertyAccessExpression(own)) {
      return [K.Member, expression(own.expression), own.name.text, chainOf(own)];
    }

    if (ts.isElementAccessExpression(own)) {
      return [
        K.Index,
        expression(own.expression),
        expression(own.argumentExpression),
        chainOf(own),
      ];
    }

    if (ts.isCallExpression(own)) {
      if (own.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [module] = own.arguments;
        return [K.Import, module ? expression(module) : UNKNOWN];
      }

      // One call of a chain starts at its own name: `router.get(…)\n.post(…)`.
      const target = bare(own.expression);
      const isChained =
        ts.isPropertyAccessExpression(target) && ts.isCallExpression(bare(target.expression));

      return [
        K.Call,
        startOf(isChained ? target.name : own),
        endOf(own),
        expression(own.expression),
        argumentsOf(own.arguments),
        chainOf(own),
        // Where each argument is, if they are not all on one line.
        ...(startOf(own) === endOf(own)
          ? []
          : [own.arguments.flatMap((item) => [startOf(item), endOf(item)])]),
      ];
    }

    if (ts.isNewExpression(own)) {
      return [
        K.New,
        startOf(own),
        endOf(own),
        expression(own.expression),
        argumentsOf(own.arguments),
      ];
    }

    if (ts.isArrowFunction(own) || ts.isFunctionExpression(own)) {
      return functionCode(own, own.name?.text ?? "");
    }

    if (ts.isObjectLiteralExpression(own)) {
      return [K.Obj, startOf(own), endOf(own), propertiesOf(own)];
    }

    if (ts.isArrayLiteralExpression(own)) {
      return [
        K.Arr,
        own.elements.map((item) =>
          ts.isOmittedExpression(item)
            ? 0
            : ts.isSpreadElement(item)
              ? [K.Spread, expression(item.expression)]
              : expression(item),
        ),
      ];
    }

    if (ts.isTemplateExpression(own)) {
      return [
        K.Tpl,
        [own.head.text, ...own.templateSpans.map(({ literal }) => literal.text)].map((part) =>
          part.slice(0, MAX_CODE_TEXT),
        ),
        own.templateSpans.map((span) => expression(span.expression)),
      ];
    }

    if (ts.isTaggedTemplateExpression(own)) {
      const parts = ts.isTemplateExpression(own.template)
        ? own.template.templateSpans.map((span) => expression(span.expression))
        : [];
      return [K.Call, startOf(own), endOf(own), expression(own.tag), [[K.Unknown], ...parts], 0];
    }

    if (ts.isBinaryExpression(own)) {
      const { kind } = own.operatorToken;
      const logic = LOGIC.get(kind);

      if (logic !== undefined) {
        return [K.Logic, logic, expression(own.left), expression(own.right)];
      }

      if (kind === ts.SyntaxKind.CommaToken) {
        return [K.Seq, [expression(own.left), expression(own.right)]];
      }

      if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) {
        const left = bare(own.left);
        const name = ts.isIdentifier(left)
          ? left.text
          : ts.isPropertyAccessExpression(left)
            ? left.name.text
            : "";
        return [
          K.Assign,
          ts.tokenToString(kind) ?? "=",
          kind === ts.SyntaxKind.EqualsToken ? target(own.left) : expression(own.left),
          named(own.right, name),
          startOf(own),
          endOf(own),
        ];
      }

      return [K.Binary, ts.tokenToString(kind) ?? "", expression(own.left), expression(own.right)];
    }

    if (ts.isConditionalExpression(own)) {
      return [
        K.Cond,
        expression(own.condition),
        expression(own.whenTrue),
        expression(own.whenFalse),
        startOf(own),
      ];
    }

    if (ts.isAwaitExpression(own)) return [K.Await, expression(own.expression)];
    if (ts.isPrefixUnaryExpression(own)) {
      return own.operator === ts.SyntaxKind.PlusPlusToken ||
        own.operator === ts.SyntaxKind.MinusMinusToken
        ? [K.Update, expression(own.operand)]
        : [K.Unary, ts.tokenToString(own.operator) ?? "", expression(own.operand)];
    }

    if (ts.isPostfixUnaryExpression(own)) return [K.Update, expression(own.operand)];
    if (ts.isTypeOfExpression(own)) return [K.Unary, "typeof", expression(own.expression)];
    if (ts.isVoidExpression(own)) return [K.Unary, "void", expression(own.expression)];
    if (ts.isDeleteExpression(own)) return [K.Unary, "delete", expression(own.expression)];
    if (ts.isJsxElement(own)) {
      const { openingElement: open } = own;
      return [
        K.Jsx,
        startOf(own),
        endOf(own),
        tagName(open.tagName),
        attributes(open.attributes),
        children(own.children),
      ];
    }

    if (ts.isJsxSelfClosingElement(own)) {
      return [
        K.Jsx,
        startOf(own),
        endOf(own),
        tagName(own.tagName),
        attributes(own.attributes),
        [],
      ];
    }

    if (ts.isJsxFragment(own)) {
      return [K.Jsx, startOf(own), endOf(own), 0, [], children(own.children)];
    }

    if (ts.isClassExpression(own)) return classCode(own, own.name?.text ?? "");
    if (ts.isYieldExpression(own)) {
      return [K.Yield, own.expression ? expression(own.expression) : 0];
    }

    if (ts.isMetaProperty(own)) {
      return own.keywordToken === ts.SyntaxKind.ImportKeyword ? [K.Meta] : UNKNOWN;
    }

    switch (own.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return [K.Const, 2];
      case ts.SyntaxKind.FalseKeyword:
        return [K.Const, 3];
      case ts.SyntaxKind.NullKeyword:
        return [K.Const, 1];
      case ts.SyntaxKind.ThisKeyword:
        return [K.This];
      case ts.SyntaxKind.SuperKeyword:
        return [K.Super];
      case ts.SyntaxKind.RegularExpressionLiteral: {
        // What a simple one says is read later. It is never run.
        const { text } = own as ts.RegularExpressionLiteral;
        return text.length <= 200 ? [K.Regex, text] : [K.Regex];
      }
      default:
        return UNKNOWN;
    }
  }

  function declarations(list: ts.VariableDeclarationList): Code {
    return [
      K.Var,
      list.declarations.map((item) => [
        pattern(item.name),
        item.initializer
          ? named(item.initializer, ts.isIdentifier(item.name) ? item.name.text : "", item)
          : 0,
        startOf(item),
        endOf(item),
      ]),
      // `let` and `const` are there for their own block only, `var` for the whole function.
      (list.flags & ts.NodeFlags.BlockScoped) !== 0 ? 1 : 0,
    ];
  }

  const block = (node: ts.Statement): Code[] =>
    ts.isBlock(node) ? statements(node.statements) : statement(node);

  function exportNames(names: readonly string[]): Code {
    return [K.ExportNames, names.map((name) => [name, name]), 0];
  }

  function namesOf(name: ts.BindingName): string[] {
    return ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap((element) =>
          ts.isOmittedExpression(element) ? [] : namesOf(element.name),
        );
  }

  function statement(node: ts.Statement): Code[] {
    if (isTypeOnly(node)) return [];
    if (ts.isExpressionStatement(node)) return [[K.Expr, expression(node.expression)]];
    if (ts.isVariableStatement(node)) {
      const own = declarations(node.declarationList);
      return has(node, ts.SyntaxKind.ExportKeyword)
        ? [own, exportNames(node.declarationList.declarations.flatMap(({ name }) => namesOf(name)))]
        : [own];
    }

    if (ts.isReturnStatement(node)) {
      return [
        [K.Return, node.expression ? expression(node.expression) : 0, startOf(node), endOf(node)],
      ];
    }

    if (ts.isIfStatement(node)) {
      return [
        [
          K.If,
          expression(node.expression),
          block(node.thenStatement),
          node.elseStatement ? block(node.elseStatement) : [],
          startOf(node),
        ],
      ];
    }

    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
      if (ts.isFunctionDeclaration(node) && !node.body) return [];
      const isDefault = has(node, ts.SyntaxKind.DefaultKeyword);
      const name = node.name?.text ?? (isDefault ? "default" : "");
      const own: Code = ts.isFunctionDeclaration(node)
        ? [K.FnDecl, functionCode(node, name)]
        : [K.ClassDecl, classCode(node, name)];

      if (!has(node, ts.SyntaxKind.ExportKeyword)) return [own];
      return [own, isDefault ? [K.ExportNames, [[name, "default"]], 0] : exportNames([name])];
    }

    if (ts.isThrowStatement(node)) {
      return [[K.Throw, expression(node.expression), startOf(node), endOf(node)]];
    }

    if (ts.isTryStatement(node)) {
      const { catchClause, finallyBlock } = node;
      return [
        [
          K.Try,
          statements(node.tryBlock.statements),
          catchClause?.variableDeclaration ? pattern(catchClause.variableDeclaration.name) : 0,
          catchClause ? statements(catchClause.block.statements) : 0,
          finallyBlock ? statements(finallyBlock.statements) : 0,
        ],
      ];
    }

    if (ts.isBlock(node)) return [[K.Block, statements(node.statements)]];
    if (ts.isForStatement(node)) {
      const { initializer } = node;
      return [
        [
          K.For,
          initializer
            ? ts.isVariableDeclarationList(initializer)
              ? declarations(initializer)
              : [K.Expr, expression(initializer)]
            : 0,
          node.condition ? expression(node.condition) : 0,
          node.incrementor ? expression(node.incrementor) : 0,
          block(node.statement),
        ],
      ];
    }

    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const { initializer } = node;
      const [first] = ts.isVariableDeclarationList(initializer) ? initializer.declarations : [];
      return [
        [
          K.ForOf,
          first ? pattern(first.name) : target(initializer as ts.Expression),
          expression(node.expression),
          block(node.statement),
          ts.isForInStatement(node) ? 1 : 0,
        ],
      ];
    }

    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      return [
        [
          K.While,
          expression(node.expression),
          block(node.statement),
          ts.isDoStatement(node) ? 1 : 0,
        ],
      ];
    }

    if (ts.isSwitchStatement(node)) {
      return [
        [
          K.Switch,
          expression(node.expression),
          node.caseBlock.clauses.map((clause) => [
            ts.isCaseClause(clause) ? expression(clause.expression) : 0,
            statements(clause.statements),
          ]),
        ],
      ];
    }

    if (ts.isBreakStatement(node)) return [[K.Break]];
    if (ts.isContinueStatement(node)) return [[K.Continue]];
    if (ts.isLabeledStatement(node)) return statement(node.statement);
    if (ts.isImportDeclaration(node)) return importFrom(node);
    if (ts.isExportDeclaration(node)) return exportFrom(node);
    if (ts.isExportAssignment(node)) {
      return [[K.ExportDefault, named(node.expression, "")]];
    }

    if (ts.isImportEqualsDeclaration(node)) {
      const { moduleReference: from } = node;
      return !node.isTypeOnly &&
        ts.isExternalModuleReference(from) &&
        ts.isStringLiteralLike(from.expression)
        ? [[K.ImportFrom, from.expression.text, [["default", node.name.text]]]]
        : [];
    }

    if (ts.isEnumDeclaration(node)) {
      let next = 0;
      const members = node.members.map((member) => {
        const start = member.initializer;
        const value: Code = start ? expression(start) : [K.Num, next];
        next = value[0] === K.Num ? (value[1] as number) + 1 : next + 1;
        return [propertyName(member.name), value];
      });
      const own: Code = [
        K.Var,
        [
          [
            [K.Id, node.name.text],
            [K.Obj, startOf(node), endOf(node), members],
            startOf(node),
            endOf(node),
          ],
        ],
      ];
      return has(node, ts.SyntaxKind.ExportKeyword) ? [own, exportNames([node.name.text])] : [own];
    }

    return [];
  }

  function importFrom(node: ts.ImportDeclaration): Code[] {
    const { importClause: clause, moduleSpecifier } = node;

    if (!ts.isStringLiteral(moduleSpecifier)) return [];
    if (clause?.isTypeOnly) return [[K.TypesFrom, moduleSpecifier.text.slice(0, MAX_CODE_TEXT)]];
    const names: [string, string][] = [];
    if (clause?.name) names.push(["default", clause.name.text]);
    const bindings = clause?.namedBindings;

    if (bindings && ts.isNamespaceImport(bindings)) {
      names.push(["*", bindings.name.text]);
    } else if (bindings) {
      for (const item of bindings.elements) {
        if (!item.isTypeOnly) names.push([(item.propertyName ?? item.name).text, item.name.text]);
      }
    }

    return [[K.ImportFrom, moduleSpecifier.text.slice(0, MAX_CODE_TEXT), names]];
  }

  function exportFrom(node: ts.ExportDeclaration): Code[] {
    const { exportClause: clause, moduleSpecifier } = node;
    const from =
      moduleSpecifier && ts.isStringLiteral(moduleSpecifier)
        ? moduleSpecifier.text.slice(0, MAX_CODE_TEXT)
        : 0;
    if (node.isTypeOnly) return from === 0 ? [] : [[K.TypesFrom, from]];

    if (clause && ts.isNamedExports(clause)) {
      const names = clause.elements
        .filter((item) => !item.isTypeOnly)
        .map((item) => [(item.propertyName ?? item.name).text, item.name.text]);
      return [[K.ExportNames, names, from]];
    }

    return from === 0 ? [] : [[K.ExportAll, from, clause ? clause.name.text : 0]];
  }

  const statements = (nodes: readonly ts.Statement[]): Code[] => nodes.flatMap(statement);
  const code = JSON.stringify(statements(file.statements));
  return Buffer.byteLength(code) > MAX_CODE_BYTES ? null : code;
}
