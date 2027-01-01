import {
  HOLE,
  type Known,
  type Notes,
  type Proof,
  type Val,
  isNum,
  isStr,
  itemsOf,
  optionsOf,
} from "./values.js";

/**
 * What a checked request looks like. A project often asks twice: first a package for checks
 * (`body("email").isEmail()`), then its own code (`if (!email) …`). What the first one has
 * refused never gets to the second one, so its answer cannot happen.
 *
 * Only what the rules really say counts. `notEmpty().trim()` lets "  " through, and that is
 * empty afterwards.
 */

/** The rules of one field so far. They are never changed, only replaced. */
export interface Rules {
  fields: readonly string[];
  known: Known;
  /** It was only looked at whether something is there: "  " is something. */
  isWeak?: boolean;
  isNegated?: boolean;
  /** It can be missing, or the rules hold only sometimes. */
  isOptional?: boolean;
  isNumber?: boolean;
  /** It is surely a text by now: what the package cleans becomes one. */
  isText?: boolean;
  /** A rule that no `false` and no 0 passes. */
  isFirm?: boolean;
}

/**
 * The package asks about the text of a value: `false` is "false" and not empty. So
 * `check("isAdmin").notEmpty()` lets `false` through, and a 0 as well.
 */
const LETS_FALSE_THROUGH =
  /^(notEmpty|exists|isLength|isAlpha|isAlphanumeric|isHexadecimal|isSlug|isPort)$/;
const FLAG =
  /^(is|has|can|should|was|will|allow|enable|show)([A-Z_]|$)|^(active|enabled|disabled|completed|done|checked|published|verified|available|featured|paid|admin|remember|agree[d]?|accepted|approved|default|private|public)$/;
const AMOUNT =
  /(price|amount|quantity|qty|count|stock|age|rating|total|discount|number|index|order|score|points|balance|fee|cost|salary|days|hours)$/i;
/** Whether `false` or 0 can be meant by a field with this name. */
export const canBeFalse = (field: string): boolean => {
  const name = field.slice(field.lastIndexOf(".") + 1);
  return FLAG.test(name) || AMOUNT.test(name);
};

const LOCATIONS: Record<string, readonly string[]> = {
  body: ["body"],
  query: ["query"],
  param: ["params"],
  // It looks everywhere. Nobody sends the same field twice.
  check: ["body", "query", "params"],
};

/** Of `express-validator` and `validator`: nothing empty passes them. */
const FILLED =
  /^is(Email|MongoId|URL|UUID|MobilePhone|StrongPassword|Alpha|Alphanumeric|Hexadecimal|HexColor|CreditCard|PostalCode|IP|FQDN|JWT|Slug|ISO8601|Date|Time|RFC3339|IBAN|ISBN|MD5|Hash|Currency|MimeType|Port|LatLong|SemVer|Ethereum|ISO31661Alpha[23])$/;
const NUMERIC = /^is(Int|Float|Numeric|Decimal)$/;
/** They only change how it is written. */
const HARMLESS = /^(withMessage|bail|hide|escape|normalizeEmail|toLowerCase|toUpperCase)$/;
/** They give a text, whatever came in. */
const MAKES_TEXT = /^(escape|normalizeEmail|isString)$/;
const TRIMS = /^(trim|ltrim|rtrim|stripLow|blacklist|whitelist|unescape)$/;
const TEXT_ONLY =
  /^(isString|custom|exists|isBoolean|isBase64|isJSON|isArray|isObject|contains|matches|isDivisibleBy|isLowercase|isUppercase|isAscii)$/;

const numberIn = (options: Val | undefined, ...names: string[]): number | undefined => {
  for (const name of names) {
    const value = options?.k === "obj" ? options.props.get(name) : undefined;
    if (value && isNum(value)) return value.v;
  }
  return undefined;
};
const isOn = (options: Val | undefined, name: string) => {
  const value = options?.k === "obj" ? options.props.get(name) : undefined;
  return value?.k === "prim" && value.v === true;
};

/** All texts of a list, or nothing if one of them is not known. */
export function textsOf(value: Val | undefined): readonly string[] | undefined {
  if (value?.k !== "arr") return undefined;
  const { items, open } = itemsOf(value);
  const texts = items.flatMap((one) => (isStr(one) && !one.v.includes(HOLE) ? [one.v] : []));
  return !open && texts.length === items.length && texts.length > 0 ? texts : undefined;
}

const fromTo = (least = -Infinity, most = Infinity): readonly [number, number] | undefined =>
  least === -Infinity && most === Infinity ? undefined : [least, most];

const oneOf = (texts: readonly string[] | undefined): Known =>
  texts ? { oneOf: texts, truthy: texts.every((one) => one !== "") || undefined } : {};

/** `body("email")`, `check(["a", "b"])` */
export function rulesFor(location: string, [name]: readonly Val[]): Rules | undefined {
  const places = LOCATIONS[location];
  if (!places || !name) return undefined;
  const names = isStr(name) ? [name.v] : (textsOf(name) ?? []);
  return {
    fields: names
      .filter((one) => /^[\w$-]+(\.[\w$-]+)*$/.test(one))
      .flatMap((one) => places.map((place) => `${place}.${one}`)),
    known: {},
  };
}

/** The next part of the chain: `.isLength({ min: 3 })`. */
export function nextRule(rules: Rules, name: string, args: readonly Val[]): Rules {
  const { known } = rules;
  const [options] = args;
  const passes = (more: Known, isWeak = false): Rules => ({
    ...rules,
    known: { ...known, ...more },
    isWeak: known.truthy ? Boolean(rules.isWeak) && isWeak : isWeak,
    isFirm:
      rules.isFirm ||
      // "false" has five letters.
      (name === "isLength" ? (more.size?.[0] ?? 0) > 5 : !LETS_FALSE_THROUGH.test(name)),
  });
  const truthy = true;
  if (MAKES_TEXT.test(name) && !rules.isNegated && !rules.isText) {
    return nextRule({ ...rules, isText: true }, name, args);
  }

  if (HARMLESS.test(name)) {
    return name.startsWith("to") ? { ...rules, known: { ...known, oneOf: undefined } } : rules;
  }
  if (name === "not") return { ...rules, isNegated: !rules.isNegated };
  if (rules.isNegated) {
    const next: Rules = { ...rules, isNegated: false };
    return name === "isEmpty" ? nextRule(next, "notEmpty", args) : next;
  }
  if (name === "optional" || name === "if") return { ...rules, isOptional: true };
  if (TRIMS.test(name)) {
    return {
      ...rules,
      isText: true,
      known: { ...known, size: undefined, truthy: rules.isWeak ? undefined : known.truthy },
    };
  }
  if (name === "notEmpty") return passes({ truthy }, !isOn(options, "ignore_whitespace"));
  if (name === "exists") {
    const by = options?.k === "obj" ? options.props.get("values") : undefined;
    const isFalsy = isOn(options, "checkFalsy") || (by && isStr(by) && by.v === "falsy");
    return isFalsy ? passes({ truthy }, true) : rules;
  }
  if (name === "isLength") {
    const [least, most] = [numberIn(options, "min"), numberIn(options, "max")];
    return passes({ size: fromTo(least ?? 0, most), ...(least ? { truthy } : {}) }, true);
  }
  if (name === "isIn") return passes(oneOf(textsOf(options)));
  if (name === "equals") return options && isStr(options) ? passes(oneOf([options.v])) : rules;
  if (NUMERIC.test(name)) {
    const least = numberIn(options, "min", "gt");
    // Only a body can hold a real 0.
    const isText = rules.fields.every((one) => !one.startsWith("body."));
    return {
      ...passes({
        range: fromTo(least, numberIn(options, "max", "lt")),
        passed: [...(known.passed ?? []), "isNumeric"],
        ...(isText || (least ?? 0) > 0 ? { truthy } : {}),
      }),
      isNumber: true,
    };
  }
  if (/^to(Int|Float)$/.test(name) && rules.isNumber) {
    return (known.range?.[0] ?? 0) > 0
      ? rules
      : { ...rules, known: { ...known, truthy: undefined, size: undefined } };
  }
  if (FILLED.test(name)) {
    return passes({
      truthy,
      // With options of its own it is another question.
      ...(args.length === 0 ? { passed: [...(known.passed ?? []), name] } : {}),
    });
  }
  // `default()`, `customSanitizer()`, `toBoolean()`: it is another value now.
  return TEXT_ONLY.test(name) ? rules : { ...rules, known: {} };
}

export const proofOf = (
  { fields, known, isOptional, isText, isFirm }: Rules,
  isFalseToo = canBeFalse,
): Proof[] => {
  if (isOptional) return [];
  return fields.flatMap((field) => {
    const isOpen = !isText && !isFirm && field.startsWith("body.") && isFalseToo(field);
    const own = isOpen ? { ...known, truthy: undefined, size: undefined } : known;
    return Object.values(own).every((one) => one === undefined) ? [] : [{ field, known: own }];
  });
};

/** That one of the checks of `validator` holds: `validator.isEmail(email)`. */
export const passes = (value: Val, test: string): boolean =>
  optionsOf(value).every((one) => one.k === "unk" && one.passed?.includes(test) === true);

export const provesTest = ({ field }: Notes, test: string): Notes =>
  field === undefined
    ? {}
    : { proves: { yes: [{ field, known: { truthy: true, passed: [test] } }], no: [] } };

/* ------------------------------------------------- Shapes: zod, joi, yup */

/** What is known about one value of a shape, and about the values in it. */
export interface Shape {
  known: Known;
  isOptional?: boolean;
  /** `Joi.string()` refuses "", but it can be missing. */
  isFilled?: boolean;
  kind?: string;
  parts?: ReadonlyMap<string, Shape>;
}

const KINDS =
  /^(object|string|number|boolean|bool|array|enum|nativeEnum|literal|date|email|url|uuid|int|any|unknown|mixed|coerce|alternatives|union|record)$/;

function partsOf(value: Val | undefined): ReadonlyMap<string, Shape> | undefined {
  if (value?.k !== "obj") return undefined;
  return new Map(
    [...value.props].flatMap(([name, one]) => {
      const shape =
        one.k === "lib" ? (one.data as { shape?: Shape } | undefined)?.shape : undefined;
      return shape && name !== HOLE ? [[name, shape] as const] : [];
    }),
  );
}

/** The next part of `z.string().min(3)`. */
export function nextShape(
  pkg: string,
  shape: Shape | undefined,
  name: string,
  args: readonly Val[],
): Shape | undefined {
  const [first] = args;
  const isZod = pkg === "zod";

  if (!shape) {
    if (!KINDS.test(name)) return undefined;
    // In the others, everything can be missing until somebody says `required()`.
    const isOptional = !isZod;
    if (name === "object")
      return { kind: name, known: {}, isOptional, parts: partsOf(first) ?? new Map() };
    if (name === "enum") return { kind: name, known: oneOf(textsOf(first)) };
    if (name === "literal")
      return { kind: name, known: first && isStr(first) ? oneOf([first.v]) : {} };
    const isText = /^(email|url|uuid)$/.test(name);
    return {
      kind: name,
      isOptional,
      known: isText || name === "array" || name === "date" ? { truthy: true } : {},
      isFilled: name === "string" && pkg === "joi",
    };
  }

  const { known, kind } = shape;
  const size = kind === "number" ? "range" : "size";
  const [least, most] = known[size] ?? [];
  const value = first && isNum(first) ? first.v : undefined;
  const filled = { ...known, truthy: true };
  switch (name) {
    case "keys":
    case "extend":
    case "shape":
      return { ...shape, parts: new Map([...(shape.parts ?? []), ...(partsOf(first) ?? [])]) };
    case "required":
      return {
        ...shape,
        isOptional: false,
        known: shape.isFilled || (pkg === "yup" && kind === "string") ? filled : known,
      };
    case "min":
    case "gte":
      if (value === undefined) return shape;
      return {
        ...shape,
        known: {
          ...known,
          [size]: fromTo(value, most),
          truthy: value > 0 && kind !== "date" ? true : known.truthy,
        },
      };
    case "max":
    case "lte":
      return value === undefined
        ? shape
        : { ...shape, known: { ...known, [size]: fromTo(least, value) } };
    case "length":
      return value ? { ...shape, known: { ...filled, size: [value, value] } } : shape;
    case "positive":
    case "nonempty":
    case "email":
    case "url":
    case "uri":
    case "uuid":
    case "cuid":
    case "datetime":
      return { ...shape, known: filled };
    case "valid":
    case "oneOf": {
      const texts =
        textsOf(first) ??
        (args.every((one) => isStr(one) && !one.v.includes(HOLE))
          ? args.map((one) => (isStr(one) ? one.v : ""))
          : undefined);
      return { ...shape, known: texts ? { ...known, ...oneOf(texts) } : known };
    }
    // ` a ` can be empty afterwards, if nothing is asked later.
    case "trim":
      return { ...shape, known: pkg === "joi" ? known : {} };
    case "allow":
    case "optional":
    case "nullish":
    case "nullable":
    case "default":
    case "catch":
    case "partial":
    case "when":
    case "transform":
    case "or":
    case "pipe":
    case "preprocess":
      return { known: {}, isOptional: true, kind: "changed" };
    default:
      return shape;
  }
}

/** What is known about the value behind `field` if the shape fits. */
export function proofOfShape(shape: Shape | undefined, field: string, depth = 0): Proof[] {
  if (!shape || depth > 4 || (shape.isOptional && depth > 0)) return [];
  const own = Object.values(shape.known).some((one) => one !== undefined)
    ? [{ field, known: shape.known }]
    : [];
  return [
    ...(depth > 0 ? own : []),
    ...[...(shape.parts ?? [])].flatMap(([name, one]) =>
      proofOfShape(one, `${field}.${name}`, depth + 1),
    ),
  ];
}
