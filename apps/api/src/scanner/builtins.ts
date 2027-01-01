import type { Machine } from "./machine.js";
import { textsOf } from "./rules.js";
import {
  type Arr,
  type Nat,
  type Prom,
  type Obj,
  type Prim,
  type Site,
  type Thrown,
  type Val,
  FALSE,
  NULL,
  fitsPattern,
  provenBy,
  type Notes,
  isNobody,
  HOLE,
  TRUE,
  UNDEF,
  arr,
  bool,
  isCallable,
  isOpen,
  isNullish,
  isNum,
  isStr,
  isSure,
  itemsOf,
  join,
  lib,
  list,
  nat,
  noteOf,
  obj,
  optionsOf,
  prim,
  prom,
  stepsOf,
  textOf,
  tidy,
  truth,
  unk,
  LAST_SLASH,
} from "./values.js";

/** What the language itself brings along, as far as flows need it. */

const MAX_EACH = 40;
const TEXT = prim(HOLE);
const NUMBER = unk({ type: "number" });
/** What was known about a text does not hold for what `trim()` leaves of it. */
const NOT_KNOWN = { truthy: undefined, size: undefined, field: undefined, spaces: undefined };

/** `["admin", "user"].includes(role)` */
const provenByList = (wanted: Val, texts: readonly string[] | undefined): Notes["proves"] =>
  wanted.k === "unk" && wanted.field !== undefined && texts
    ? {
        yes: [
          {
            field: wanted.field,
            known: { oneOf: texts, truthy: texts.every((one) => one !== "") || undefined },
          },
        ],
        no: [],
      }
    : undefined;
const isPlain = (value: Val | undefined): value is Prim & { v: string } =>
  value !== undefined && isStr(value) && !value.v.includes(HOLE);

export function installBuiltins(machine: Machine): void {
  const call = (fn: Val | undefined, args: Val[], site: Site): Val =>
    fn === undefined ? UNDEF : machine.call(fn, args, site);

  /** Calls `fn` for every item; for an item that may exist only perhaps. */
  function each(value: Arr, site: Site, fn: Val | undefined): { item: Val; result: Val }[] {
    const { items, open } = itemsOf(value);
    const results: { item: Val; result: Val }[] = [];

    // What was added last is what matters.
    const some =
      items.length > MAX_EACH ? [...items.slice(0, MAX_EACH - 5), ...items.slice(-5)] : items;
    const all = itemsOf(value);
    for (const [at, item] of some.entries()) {
      const run = () => call(fn, [item, prim(at), value], site);
      const result = isSure(all, item) ? run() : withoutUndefined(machine.maybe(run));
      results.push({ item, result });
    }

    if (open && items.length === 0) {
      const item = unk({ steps: value.data?.steps, truthy: true });
      const result = machine.maybe(() => call(fn, [item, NUMBER, value], site));
      results.push({ item, result: result.k === "any" ? withoutUndefined(result) : result });
    }

    return results;
  }

  const withoutUndefined = (value: Val): Val => {
    if (value.k !== "any") return value;
    const rest = optionsOf(value).filter((one) => !(one.k === "prim" && one.v === undefined));
    return rest.length === value.options.length ? value : join(...rest);
  };

  const change = (
    value: Arr,
    items: readonly Val[],
    open: boolean,
    sure?: ReadonlySet<Val>,
  ): void => {
    machine.write(value.store, "items", list(items, open, sure));
  };

  function arrayMethod(value: Arr, name: string): Val | undefined {
    const method = (run: (args: Val[], site: Site) => Val) => nat(name, run);
    const now = () => itemsOf(value);

    switch (name) {
      case "length":
        return now().open
          ? unk({ type: "number", steps: value.data?.steps })
          : prim(now().items.length);
      case "map":
        return method(([fn], site) => {
          const results = each(value, site, fn);
          const all = now();
          const sure = results.filter(({ item }) => isSure(all, item)).map(({ result }) => result);
          return arr(
            results.map(({ result }) => result),
            all.open,
            site.code,
            new Set(sure),
          );
        });
      case "flatMap":
        return method(([fn], site) => {
          const results = each(value, site, fn).map(({ result }) => result);
          return arr(
            results.flatMap((one) => (one.k === "arr" ? itemsOf(one).items : [one])),
            now().open || results.some((one) => one.k === "arr" && itemsOf(one).open),
            site.code,
          );
        });
      case "forEach":
        return method(([fn], site) => {
          each(value, site, fn);
          return UNDEF;
        });
      case "filter":
        return method(([fn], site) => {
          const all = now();
          let { open } = all;
          const sure = new Set<Val>();
          const kept = each(value, site, fn).flatMap(({ item, result }) => {
            const known = truth(result);
            if (known === undefined) open = true;
            else if (known && isSure(all, item)) sure.add(item);
            return known === false ? [] : [item];
          });
          return arr(kept, open, site.code, sure);
        });
      case "find":
      case "findLast":
        return method(([fn], site) => {
          const found = each(value, site, fn).filter(({ result }) => truth(result) !== false);
          const [first] = found;
          if (first && truth(first.result) === true && !now().open) return first.item;
          if (found.length === 0 && !now().open) return UNDEF;
          return join(...found.map(({ item }) => item), UNDEF);
        });
      case "some":
      case "every":
        return method(([fn], site) => {
          const known = each(value, site, fn).map(({ result }) => truth(result));
          const end = name === "some";
          if (known.includes(end) && !(now().open && now().items.length === 0)) return bool(end);
          return !now().open && known.every((one) => one === !end)
            ? bool(!end)
            : unk({ type: "boolean" });
        });
      case "reduce":
        return method(([fn, start], site) => {
          const { items, open } = now();
          let result = start ?? items[0] ?? unk();
          for (const [at, item] of items.slice(start ? 0 : 1, MAX_EACH).entries()) {
            result = call(fn, [result, item, prim(at), value], site);
          }
          if (open) {
            const before = result;
            result = machine.fork(
              () => before,
              () => call(fn, [before, unk(), NUMBER, value], site),
            );
          }
          return result;
        });
      case "includes":
      case "indexOf":
        return method(([wanted = UNDEF]) => {
          const { items, open } = now();
          // `KEYS.includes(token)`
          if (machine.isVisitor && isNobody(wanted)) return name === "indexOf" ? prim(-1) : FALSE;
          const texts = items.filter(isPlain).map(({ v }) => v);
          const same = items.map((item) => truth(machine.compare("===", item, wanted)));
          const isOneOf =
            wanted.k === "unk" && wanted.oneOf?.every((one) => texts.includes(one)) === true;
          const known =
            same.includes(true) || isOneOf
              ? true
              : !open && same.every((one) => one === false)
                ? false
                : undefined;
          if (name === "indexOf") return known === false ? prim(-1) : NUMBER;
          return known !== undefined
            ? bool(known)
            : unk({
                type: "boolean",
                steps: stepsOf(wanted),
                cmp: texts.length > 0 && texts.length <= 3 ? texts.join(" or ") : undefined,
                cmpOf: noteOf(wanted, "about"),
                auth: noteOf(wanted, "auth"),
                proves: provenByList(wanted, textsOf(value)),
              });
        });
      case "push":
      case "unshift":
        return method((args) => {
          const { items, open, sure = [] } = now();
          change(
            value,
            name === "push" ? [...items, ...args] : [...args, ...items],
            open,
            new Set([...sure, ...args]),
          );
          return NUMBER;
        });
      case "pop":
      case "shift":
        return method(() => {
          const { items, open } = now();
          change(value, name === "pop" ? items.slice(0, -1) : items.slice(1), open);
          return items.at(name === "pop" ? -1 : 0) ?? (open ? unk() : UNDEF);
        });
      case "splice":
        return method((args) => {
          change(value, [...now().items, ...args.slice(2)], true);
          return arr(now().items, true);
        });
      case "concat":
        return method((args, site) => {
          const all = [
            now(),
            ...args.map((one) => (one.k === "arr" ? itemsOf(one) : list([one], one.k === "unk"))),
          ];
          return arr(
            all.flatMap((one) => one.items),
            all.some((one) => one.open),
            site.code,
            new Set(all.flatMap((one) => one.items.filter((item) => isSure(one, item)))),
          );
        });
      case "join":
        return method(([separator]) => {
          const { items, open } = now();
          const between = separator && isPlain(separator) ? separator.v : ",";
          return open || items.length > MAX_EACH
            ? TEXT
            : {
                ...prim(
                  tidy(items.map((item) => (isNullish(item) ? "" : textOf(item))).join(between)),
                ),
                raw: tidy(items.map(() => HOLE).join(between)),
              };
        });
      case "slice":
        return method(([from, to], site) => {
          const { items, open } = now();
          const isKnown = [from, to].every((one) => one === undefined || isNum(one));
          return isKnown && !open
            ? arr(
                items.slice((from as Prim)?.v as number, (to as Prim)?.v as number),
                false,
                site.code,
              )
            : arr(items, true, site.code);
        });
      case "flat":
        return method((_, site) => {
          const { items, open } = now();
          return arr(
            items.flatMap((one) => (one.k === "arr" ? itemsOf(one).items : [one])),
            open,
            site.code,
          );
        });
      case "at":
        return method(([at = prim(0)]) =>
          isNum(at) && at.v < 0 && !now().open
            ? (now().items.at(at.v) ?? UNDEF)
            : machine.index(value, at),
        );
      case "sort":
      case "reverse":
      case "toSorted":
      case "toReversed":
      case "fill":
        return method(() => value);
      case "entries":
      case "keys":
      case "values":
        return method((_, site) =>
          arr(
            now().items.map((item, at) =>
              name === "values" ? item : name === "keys" ? prim(at) : arr([prim(at), item]),
            ),
            now().open,
            site.code,
          ),
        );
      default:
        return undefined;
    }
  }

  function textMethod(value: Prim & { v: string }, name: string): Val | undefined {
    const method = (run: (args: Val[], site: Site) => Val) => nat(name, run);
    const { v: text } = value;
    // The text as it is written, without what is inserted: only that may be shown.
    const written = value.raw ?? text;
    const isKnown = !text.includes(HOLE);
    const same = (next: string) => ({ ...value, v: next });

    switch (name) {
      case "length":
        return isKnown ? prim(text.length) : NUMBER;
      case "trim":
      case "trimEnd":
      case "trimStart":
        return method(() => same(text.trim()));
      case "toLowerCase":
        return method(() => same(text.toLowerCase()));
      case "toUpperCase":
        return method(() => same(text.toUpperCase()));
      case "toString":
      case "valueOf":
      case "normalize":
        return method(() => value);
      case "concat":
        return method((args) => ({
          ...prim(tidy(text + args.map(textOf).join(""))),
          raw: tidy(written + args.map(() => HOLE).join("")),
        }));
      case "replace":
      case "replaceAll":
        return method(([from, to]) => {
          if (isPlain(from) && isPlain(to)) {
            const next = same(text.replaceAll(from.v, to.v));
            return from.v !== "" && to.v !== "" && text.includes(from.v)
              ? { ...next, raw: tidy(written.replaceAll(from.v, HOLE)) }
              : next;
          }
          // `base.replace(/\/$/, "")`: the end of an address, which is compared without it.
          return /^(https?:\/\/|\/)/.test(text) ? same(text.replace(/\/$/, "")) : TEXT;
        });
      case "split":
        return method(([by], site) =>
          isKnown && isPlain(by)
            ? arr(
                text
                  .split(by.v)
                  .slice(0, MAX_EACH)
                  .map((part) => ({ ...prim(part), ...(value.raw && { raw: HOLE }) })),
                false,
                site.code,
              )
            : arr([], true, site.code),
        );
      case "slice":
      case "substring":
      case "substr":
        return method(([from, to]) =>
          isKnown && from && isNum(from) && (to === undefined || isNum(to)) && name !== "substr"
            ? same(text[name](from.v, to?.v))
            : TEXT,
        );
      case "startsWith":
      case "endsWith":
      case "includes":
        return method(([part]) =>
          isKnown && isPlain(part) ? bool(text[name](part.v)) : unk({ type: "boolean" }),
        );
      case "charAt":
        return method(([at]) => (isKnown && at && isNum(at) ? same(text.charAt(at.v)) : TEXT));
      default:
        return ["padStart", "padEnd", "repeat"].includes(name)
          ? method(() => TEXT)
          : machine.isVisitor && name === "match"
            ? method(([by]) => {
                const pattern = by?.k === "unk" ? by.pattern : undefined;
                const known = isKnown && pattern ? fitsPattern(pattern, text) : undefined;
                return known === false ? NULL : unk({ truthy: known });
              })
            : ["match", "matchAll", "search", "localeCompare", "indexOf", "charCodeAt"].includes(
                  name,
                )
              ? method(() => unk())
              : undefined;
    }
  }

  /** Runs a callback of a promise. What it throws makes the next promise fail. */
  const follow = (run: () => Val, others: readonly Thrown[] = []): Val => {
    const { value, errors } = machine.guard(() => machine.settle(run()));
    return prom(value, [...others, ...errors]);
  };

  /** `promise.then(…)`: the function runs with the answer, the code below it before that. */
  const later = (promise: Prom, name: string, run: Nat["call"]): Nat =>
    nat(name, (args, site, self) =>
      machine.afterwards(promise, () => {
        const value = run(args, site, self);
        if (value.k !== "prom" || value === promise) return value;
        const isAside = (promise.isAside && machine.isAside) || undefined;
        return { ...value, isAside, isOther: machine.isOther || undefined };
      }),
    );

  function promiseMethod(value: Val & { k: "prom" }, name: string): Val | undefined {
    switch (name) {
      case "unwrap":
        return nat(name, () => value.inner ?? value);
      case "then":
        return later(value, name, ([good, bad], site) => {
          const hasBad = bad !== undefined && isCallable(bad);
          const run = () =>
            value.value === null
              ? prom(null)
              : good && isCallable(good)
                ? follow(() => call(good, [value.value as Val], site))
                : prom(value.value);
          if (hasBad) {
            const ways = rescue(value.errors, bad, site);
            return inTurn(value.value === null ? ways : [run, ...ways]);
          }
          const { value: after, errors } = machine.onGoodWay(value.errors, run);
          const next = after as Val & { k: "prom" };
          return prom(next.value, [...next.errors, ...errors]);
        });
      case "catch":
        return later(value, name, ([bad], site) => {
          const good = prom(value.value);
          if (!bad || !isCallable(bad) || value.errors.length === 0) {
            return bad && isCallable(bad) ? good : value;
          }
          const ways = rescue(value.errors, bad, site);
          return inTurn(value.value === null ? ways : [() => good, ...ways]);
        });
      case "finally":
        return later(value, name, ([fn], site) => {
          call(fn, [], site);
          return value;
        });
      default:
        // `.sort()`, `.populate()`, `.lean()`: still the same query, which ends here.
        return value.query
          ? nat(name, (args, site) => {
              const [callback] = args;
              const [path, , end] = site.place;
              if (name === "populate") value.query?.more?.(args, site);
              const node = value.query?.node;
              if (node && node.place[0] === path && node.place[2] < end) {
                node.place = [path, node.place[1], end];
              }
              if (name === "exec" && callback && isCallable(callback)) {
                machine.tell(callback, value.value, value.errors, site);
                return UNDEF;
              }
              return value;
            })
          : undefined;
    }
  }

  /** Only one of the ways is gone. */
  const inTurn = (ways: readonly (() => Val)[]): Val =>
    ways.length === 1 ? (ways[0] as () => Val)() : machine.fork(...ways);

  const rescue = (errors: readonly Thrown[], bad: Val, site: Site): (() => Val)[] =>
    errors.slice(0, 12).map((thrown) => () => {
      machine.goBack(thrown);
      return follow(() =>
        machine.under(
          {
            steps: thrown.steps,
            cmp: undefined,
            auth: false,
            names: new Set(),
            holds: true,
            open: true,
            caught: thrown,
          },
          () => call(bad, [thrown.value], site),
        ),
      );
    });

  function functionMethod(value: Val, name: string): Val | undefined {
    switch (name) {
      case "call":
        return nat(name, ([self = UNDEF, ...args], site) => machine.call(value, args, site, self));
      case "apply":
        return nat(name, ([self = UNDEF, args], site) =>
          machine.call(value, args?.k === "arr" ? [...itemsOf(args).items] : [], site, self),
        );
      case "bind":
        return nat(name, ([self, ...first]) => {
          if (first.length > 0) {
            return nat("bound", (args, site) =>
              machine.call(value, [...first, ...args], site, self),
            );
          }
          return value.k === "fn" && self ? { ...value, self } : value;
        });
      default:
        return undefined;
    }
  }

  machine.builtin = (value, name) => {
    switch (value.k) {
      case "arr":
        return arrayMethod(value, name) ?? UNDEF;
      case "prim":
        if (isStr(value)) return textMethod(value, name);
        return ["toString", "toFixed", "toLocaleString"].includes(name)
          ? nat(name, () => (name === "toString" ? prim(textOf(value)) : TEXT))
          : undefined;
      case "prom":
        return promiseMethod(value, name);
      case "fn":
      case "nat":
        return functionMethod(value, name);
      case "obj":
        return name === "hasOwnProperty"
          ? nat(name, ([key]) =>
              isPlain(key) && !isOpen(value)
                ? bool(value.props.has(key.v))
                : unk({ type: "boolean" }),
            )
          : name === "toString"
            ? nat(name, () => TEXT)
            : undefined;
      case "unk":
        return unknownMethod(value, name);
      default:
        return undefined;
    }
  };

  /** Common methods of a value that is not known, so that callbacks are still followed. */
  function unknownMethod(value: Val & { k: "unk" }, name: string): Val | undefined {
    const items = () => {
      const all = arr([], true);
      all.data = { steps: value.steps };
      return all;
    };

    if (["map", "flatMap", "filter", "forEach", "find", "some", "every", "reduce"].includes(name)) {
      return arrayMethod(items(), name);
    }

    if (["toLowerCase", "toUpperCase", "trim", "toString", "toFixed"].includes(name)) {
      return nat(name, () =>
        name === "trim" && value.spaces
          ? unk({ ...value, type: "string", ...NOT_KNOWN })
          : { ...value, type: "string" },
      );
    }

    if (name === "replace" && value.setting !== undefined) {
      // `import.meta.env.VITE_API.replace(/\/$/, "")`: still the same address.
      return nat(name, ([from, to]) =>
        LAST_SLASH.test((from && noteOf(from, "pattern")) ?? "") && to && isStr(to) && to.v === ""
          ? { ...value, type: "string" }
          : unk({ type: "string", steps: value.steps }),
      );
    }

    if (["split", "slice", "concat", "sort", "reverse"].includes(name)) {
      return nat(name, () => ({
        ...value,
        setting: undefined,
        field: undefined,
        size: undefined,
        oneOf: undefined,
        passed: undefined,
      }));
    }

    if (name === "length") {
      return unk({
        type: "number",
        steps: value.steps,
        sizeOf: value.field,
        range: value.size,
        truthy: (value.size?.[0] ?? 0) > 0 || undefined,
      });
    }
    if (name === "startsWith" || name === "endsWith") {
      return nat(name, () => unk({ type: "boolean", steps: value.steps, auth: value.auth }));
    }

    if (name === "includes") {
      return nat(name, ([wanted]) =>
        unk({
          type: "boolean",
          steps: value.steps,
          auth: value.auth,
          cmp: isPlain(wanted) ? wanted.v : undefined,
        }),
      );
    }

    if (name === "then") {
      return nat(name, ([good], site) => {
        if (good && isCallable(good))
          return follow(() => call(good, [unk({ steps: value.steps })], site));
        return value;
      });
    }

    return name === "catch" || name === "finally" ? nat(name, () => value) : undefined;
  }

  /* -------------------------------------------------------------- Globals */

  const entriesOf = (value: Val, pick: (key: string, item: Val) => Val, site: Site): Val => {
    if (value.k === "any") return join(...value.options.map((one) => entriesOf(one, pick, site)));
    if (value.k === "arr") {
      return arr(
        itemsOf(value).items.map((item, at) => pick(String(at), item)),
        itemsOf(value).open,
        site.code,
      );
    }
    if (value.k !== "obj") {
      const all = arr([], true, site.code);
      all.data = { steps: stepsOf(value) };
      return all;
    }
    // What only one way through the code has added may be missing.
    const known = [...value.props].filter(([, item]) => !(isNullish(item) && item.v === undefined));
    const isSure = known.every(([, item]) => withoutUndefined(item) === item);
    const all = arr(
      known.map(([key, item]) => pick(key, withoutUndefined(item))),
      isOpen(value) || !isSure,
      site.code,
    );
    // The first item can be any of them.
    if (!isSure) all.data = { isLoose: true };
    return all;
  };

  const staticOf = (name: string, methods: Record<string, Nat["call"]>, make?: Nat["call"]): Nat =>
    nat(name, make ?? (() => unk()), {
      props: new Map(Object.entries(methods).map(([key, run]) => [key, nat(key, run)])),
    });

  const waitForAll = (value: Val | undefined): { items: Val[]; open: boolean } => {
    if (value?.k !== "arr") return { items: [], open: true };
    const { items, open } = itemsOf(value);
    return { items: items.map((item) => machine.settle(item)), open };
  };

  const all: Nat["call"] = ([value], site) => {
    const wasAside = machine.isAside;
    const { frame } = machine;
    const wasLate = frame.late;
    const result = follow(() => {
      const { items, open } = waitForAll(value);
      return arr(items, open, site.code);
    }) as Prom;
    // The answers of several requests come together: what is done with them belongs to each one.
    const isTogether =
      value?.k === "arr" && itemsOf(value).items.some((one) => one.k === "prom" && !one.isOther);
    if (isTogether && frame.late !== wasLate) frame.late = wasLate === true;
    return wasAside && machine.isAside ? { ...result, isAside: true } : result;
  };

  const test =
    (run: (value: unknown) => boolean): Nat["call"] =>
    ([value = UNDEF]) => {
      const options = optionsOf(value);
      const answers = options.flatMap((one) => (one.k === "prim" ? [run(one.v)] : []));
      const [first] = answers;
      return first !== undefined &&
        answers.length === options.length &&
        answers.every((one) => one === first)
        ? bool(first)
        : unk({ type: "boolean", steps: stepsOf(value) });
    };

  const globals = new Map<string, Val>(
    Object.entries({
      Object: staticOf(
        "Object",
        {
          keys: ([value = UNDEF], site) => entriesOf(value, (key) => prim(key), site),
          values: ([value = UNDEF], site) => entriesOf(value, (_, item) => item, site),
          entries: ([value = UNDEF], site) =>
            entriesOf(value, (key, item) => arr([prim(key), item]), site),
          assign: ([target = UNDEF, ...sources]) => {
            for (const source of sources.flatMap(optionsOf)) {
              if (source.k === "obj") {
                for (const [key, item] of source.props) machine.set(target, key, item);
                if (source.open && target.k === "obj") target.open = true;
              } else if (source.k === "unk" && target.k === "obj") {
                target.open = true;
              }
            }
            return target;
          },
          fromEntries: ([value], site) => {
            const result = obj({}, { site: site.code });
            const source = value?.k === "arr" ? itemsOf(value) : list([], true);
            result.open = source.open;
            for (const item of source.items) {
              if (item.k !== "arr") continue;
              const [key, own = unk()] = itemsOf(item).items;
              if (isPlain(key)) result.props.set(key.v, own);
              else result.open = true;
            }
            if (value?.k === "obj" && value.tag === "form") return value;
            return result;
          },
          freeze: ([value = UNDEF]) => value,
          // `Object.create(error)` has everything that the error has.
          create: ([from = UNDEF]) =>
            join(
              ...optionsOf(from).map((one) =>
                one.k === "obj"
                  ? { ...one, props: new Map(one.props) }
                  : one.k === "unk"
                    ? one
                    : obj({}, { open: true }),
              ),
            ),
          defineProperty: ([value = UNDEF]) => value,
          getOwnPropertyNames: ([value = UNDEF], site) =>
            entriesOf(value, (key) => prim(key), site),
        },
        ([value]) => value ?? obj(),
      ),
      Array: staticOf(
        "Array",
        {
          isArray: ([value = UNDEF]) => {
            const known = optionsOf(value).map((one) =>
              one.k === "unk" ? undefined : one.k === "arr",
            );
            return known.every((one) => one === known[0]) && known[0] !== undefined
              ? bool(known[0])
              : unk({ type: "boolean", steps: stepsOf(value) });
          },
          from: ([value, fn], site) => {
            const source =
              value?.k === "arr"
                ? value
                : value?.k === "obj" && value.data?.set
                  ? value.data.set
                  : null;
            if (source)
              return fn ? (arrayMethod(source, "map") as Nat).call([fn], site, UNDEF) : source;
            return (arrayMethod(arr([], true), "map") as Nat).call(
              [fn ?? nat("", ([one]) => one ?? unk())],
              site,
              UNDEF,
            );
          },
          of: (args, site) => arr(args, false, site.code),
        },
        () => arr([], true),
      ),
      Promise: staticOf(
        "Promise",
        {
          all,
          allSettled: all,
          race: ([value]) => follow(() => join(...waitForAll(value).items, unk())),
          any: ([value]) => follow(() => join(...waitForAll(value).items, unk())),
          resolve: ([value = UNDEF]) => (value.k === "prom" ? value : follow(() => value)),
          reject: ([value = UNDEF], site) =>
            prom(null, [{ value, where: machine.where(site.place), steps: [] }]),
        },
        ([run], site) => {
          const done: Val[] = [];
          const errors: Thrown[] = [];
          const good = nat("resolve", ([value = UNDEF]) => {
            const { value: result, errors: own } = machine.guard(() => machine.settle(value));
            if (result) done.push(result);
            errors.push(...own);
            return UNDEF;
          });
          const bad = nat("reject", ([value = UNDEF], at) => {
            const caught = machine.frames
              .flatMap(({ control }) => control)
              .findLast((one) => one.caught?.value === value)?.caught;
            const steps = value.k === "obj" ? (value.notes?.steps ?? []) : stepsOf(value);
            errors.push(
              caught ??
                (value.k === "obj" && value.tag === "error"
                  ? { value, where: null, steps }
                  : { value, where: machine.where(at.place), steps: [] }),
            );
            return UNDEF;
          });
          const { errors: own } = machine.guard(() => call(run, [good, bad], site));
          errors.push(...own);
          return prom(done.length > 0 ? join(...done) : errors.length > 0 ? null : unk(), errors);
        },
      ),
      JSON: staticOf("JSON", {
        stringify: ([value = UNDEF]) => obj({}, { tag: "json", data: { value } }),
        parse: ([value]) => {
          if (value?.k === "obj" && value.tag === "json") return value.data.value as Val;
          const result = unk({
            steps: value ? stepsOf(value) : undefined,
            auth: value && noteOf(value, "auth"),
          });
          // `JSON.parse(localStorage.getItem("user"))` is null if nothing is kept there.
          const nothing =
            // `localStorage.getItem("cart") ? JSON.parse(localStorage.getItem("cart")) : …` has asked.
            value &&
            machine.open === 0 &&
            optionsOf(value).find((one) => one.k === "prim" && one.stored !== undefined);
          return nothing ? join(nothing, result) : result;
        },
      }),
      String: nat("String", ([value = prim("")]) =>
        value.k === "prim"
          ? prim(textOf(value))
          : value.k === "unk"
            ? { ...value, type: "string" }
            : TEXT,
      ),
      Number: staticOf(
        "Number",
        {
          isInteger: test(Number.isInteger),
          isFinite: test(Number.isFinite),
          isNaN: test(Number.isNaN),
          parseInt: () => NUMBER,
          parseFloat: () => NUMBER,
        },
        ([value = prim(0)]) =>
          join(
            ...optionsOf(value).map((one) =>
              one.k === "prim" && typeof one.v !== "string"
                ? prim(Number(one.v))
                : unk({ type: "number", steps: stepsOf(one) }),
            ),
          ),
      ),
      Boolean: nat("Boolean", ([value = UNDEF]) => {
        const known = truth(value);
        return known !== undefined
          ? bool(known)
          : unk({
              type: "boolean",
              steps: stepsOf(value),
              cmp: noteOf(value, "cmp"),
              cmpOf: noteOf(value, "cmpOf"),
              isNot: noteOf(value, "isNot"),
              isMatch: noteOf(value, "isMatch"),
              about: noteOf(value, "about"),
              auth: noteOf(value, "auth"),
              proves: value.k === "unk" ? provenBy(value) : undefined,
            });
      }),
      parseInt: nat("parseInt", () => NUMBER),
      parseFloat: nat("parseFloat", () => NUMBER),
      isNaN: nat("isNaN", test(Number.isNaN)),
      Symbol: nat("Symbol", () => unk({ truthy: true })),
      Set: nat("Set", ([value], site) => {
        const own = value?.k === "arr" ? value : arr([], value !== undefined, site.code);
        return obj(
          {
            has: arrayMethod(own, "includes") as Val,
            add: nat("add", (args) => (arrayMethod(own, "push") as Nat).call(args, site, own)),
            forEach: arrayMethod(own, "forEach") as Val,
            delete: nat("delete", () => unk({ type: "boolean" })),
            clear: nat("clear", () => UNDEF),
            size: NUMBER,
          },
          { tag: "set", data: { set: own }, site: site.code },
        );
      }),
      Map: nat("Map", (_, site) => {
        const stored = obj({ value: UNDEF });
        const isWrong = (key?: Val) => machine.isVisitor && key !== undefined && isNobody(key);
        const any = () => join(stored.props.get("value") as Val, UNDEF, unk());
        return obj(
          {
            get: nat("get", ([key]) => (isWrong(key) ? UNDEF : any())),
            set: nat("set", ([, value = UNDEF]) => {
              machine.write(stored.props, "value", join(stored.props.get("value") as Val, value));
              return UNDEF;
            }),
            has: nat("has", ([key]) => (isWrong(key) ? FALSE : unk({ type: "boolean" }))),
            delete: nat("delete", () => unk({ type: "boolean" })),
            values: nat("values", () => arr([any()], true)),
            clear: nat("clear", () => UNDEF),
            size: NUMBER,
          },
          { site: site.code, open: true },
        );
      }),
      encodeURIComponent: nat("encodeURIComponent", ([value = UNDEF]) => prim(textOf(value))),
      encodeURI: nat("encodeURI", ([value = UNDEF]) => prim(textOf(value))),
      decodeURIComponent: nat("decodeURIComponent", ([value = UNDEF]) => prim(textOf(value))),
      structuredClone: nat("structuredClone", ([value = UNDEF]) => value),
      queueMicrotask: nat("queueMicrotask", ([fn], site) => call(fn, [], site)),
      URL: nat("URL", ([path, base], site) => {
        const text = path ? textOf(path) : HOLE;
        const from = base ? textOf(base) : "";
        const href = prim(tidy(text.startsWith("/") ? from.replace(/\/$/, "") + text : text));
        return obj(
          { href, pathname: href, toString: nat("toString", () => href) },
          { open: true, site: site.code, tag: "url" },
        );
      }),
      undefined: UNDEF,
      NaN: prim(NaN),
      Infinity: prim(Infinity),
      Math: staticOf(
        "Math",
        Object.fromEntries(
          ["round", "floor", "ceil", "abs", "max", "min", "random", "pow", "sqrt", "trunc"].map(
            (name) => [
              name,
              (args: Val[]) => {
                const numbers = args.filter(isNum).map(({ v }) => v);
                const run = Math[name as "max"] as ((...values: number[]) => number) | undefined;
                return name !== "random" && numbers.length === args.length && args.length > 0 && run
                  ? prim(run(...numbers))
                  : NUMBER;
              },
            ],
          ),
        ),
      ),
      Date: staticOf("Date", { now: () => NUMBER, UTC: () => NUMBER, parse: () => NUMBER }, () =>
        unk({ type: "object", truthy: true }),
      ),
    } satisfies Record<string, Val>),
  );
  globals.set("Intl", unk({ truthy: true }));

  machine.global = (name) =>
    globals.get(name) ?? (name === "true" ? TRUE : name === "false" ? FALSE : lib("", [name]));
}

/** The value of an object that was made with JSON.stringify, or the value itself. */
export const parsed = (value: Val): Val =>
  value.k === "obj" && value.tag === "json" ? ((value as Obj).data.value as Val) : value;
