import { asPath, type Browser, type Cell, type Instance } from "./browser.js";
import type { Spot } from "./facts.js";
import { type Machine, toldBy } from "./machine.js";
import type { React } from "./react.js";
import {
  type Elem,
  type Fn,
  type Lib,
  type Obj,
  type Prom,
  type Site,
  type Val,
  FALSE,
  HOLE,
  NULL,
  TRUE,
  UNDEF,
  arr,
  bool,
  isCallable,
  isNullish,
  isStr,
  itemsOf,
  join,
  nat,
  obj,
  optionsOf,
  prim,
  prom,
  sameValue,
  snapshot,
  textOf,
  truth,
  unk,
  pieceOf,
  textFrom,
} from "./values.js";

/** Packages that many React apps use for requests, forms and state. */

export interface Kit {
  get(value: Lib | Obj, name: string): Val | undefined;
  call(value: Lib, args: Val[], site: Site): Val | undefined;
  make(value: Lib, args: Val[], site: Site): Val | undefined;
  /** True if it knows how to show the element. */
  render(
    elem: Elem,
    type: Lib | Obj,
    render: (value: Val | undefined, contexts?: ReadonlyMap<unknown, Val>) => void,
  ): boolean;
}

const ZUSTAND_WRAPPER = /^(persist|devtools|immer|subscribeWithSelector|useShallow)$/;
const QUERY = /^(@tanstack\/react-query|react-query)$/;
const REDUX = /^(@reduxjs\/toolkit(\/query(\/react)?)?|redux|redux-thunk)$/;
const TOOLKIT_QUERY = /^@reduxjs\/toolkit\/query/;

const none = () => UNDEF;
const quiet = (name: string) => nat(name, none, { tag: "quiet" });
const maybeTrue = unk({ type: "boolean" });

export function kits(browser: Browser, react: React): Kit {
  const has = (value: Val | undefined, name: string): Val | undefined =>
    value?.k === "obj" ? value.props.get(name) : undefined;
  const run = (fn: Val | undefined, args: Val[], site: Site): Val =>
    fn && optionsOf(fn).some(isCallable) ? browser.machine.call(fn, args, site) : UNDEF;
  const settled = (fn: Val | undefined, args: Val[], site: Site): Val =>
    browser.machine.settle(run(fn, args, site));

  /** Follows the good way and the bad ones, as far as each of them is possible. */
  function outcome(work: () => Val, good: (value: Val) => void, bad: (error: Val) => void): Prom {
    const { machine } = browser;
    return machine.unwaited(() => outcomeOf(machine.guard(work), good, bad));
  }

  function outcomeOf(
    { value, errors }: ReturnType<Machine["guard"]>,
    good: (value: Val) => void,
    bad: (error: Val) => void,
  ): Prom {
    const { machine } = browser;
    const ways: (() => Val)[] = [];
    if (value) {
      ways.push(() => {
        good(value);
        return UNDEF;
      });
    }
    for (const { value: error } of errors.slice(0, 3)) {
      ways.push(() => {
        bad(error);
        return UNDEF;
      });
    }
    if (ways.length === 1) ways[0]?.();
    else if (ways.length > 1) machine.fork(...ways);
    return prom(value, errors);
  }

  /* -------------------------------------------------------- Server state */

  /** `["doctors", id]` as a text. */
  function keyText(value: Val | undefined, depth = 0): string {
    if (!value || depth > 4) return HOLE;
    if (value.k === "arr")
      return `[${itemsOf(value)
        .items.map((one) => keyText(one, depth + 1))
        .join()}]`;
    if (value.k === "obj") {
      return `{${[...value.props].map(([name, one]) => `${name}:${keyText(one, depth + 1)}`).join()}}`;
    }
    return textOf(value);
  }

  interface Answers {
    data: Cell;
    error: Cell;
  }
  const answers = (key: string, instance: Instance | null = null): Answers => ({
    data: browser.cell(`${key}|data`, () => UNDEF, "", instance),
    error: browser.cell(`${key}|error`, () => NULL, "", instance),
  });

  function flags({ data, error }: Answers): Record<string, Val> {
    const has = truth(browser.read(data));
    const failed = truth(browser.read(error));
    const isMissing = isNullish(browser.read(data));
    const isDone = has === true || failed === true;
    const waits = isDone
      ? FALSE
      : isMissing && failed === false && !browser.isAfter
        ? TRUE
        : maybeTrue;
    const known = (value: boolean | undefined) => (value === undefined ? maybeTrue : bool(value));
    return {
      isPending: waits,
      isLoading: waits,
      isInitialLoading: waits,
      isFetching: isDone ? FALSE : maybeTrue,
      isValidating: isDone ? FALSE : maybeTrue,
      isRefetching: isDone ? FALSE : maybeTrue,
      isError: known(failed),
      isSuccess: known(failed === true ? false : has),
      isFetched: isDone ? TRUE : maybeTrue,
      status: unk({ type: "string" }),
    };
  }

  /** Asks the server when the component appears, and keeps the answer under its key. */
  function query(
    key: string,
    work: () => Val,
    isOff: boolean,
    site: Site,
    place = site.place,
  ): Answers {
    const own = answers(key);
    if (!isOff) {
      const fetch = nat("query", () => {
        outcome(
          () => {
            const before = browser.cache;
            // With a value that is not known, two questions can be different ones.
            browser.cache = key.includes(HOLE) ? null : key;
            try {
              return work();
            } finally {
              browser.cache = before;
            }
          },
          (value) => {
            browser.machine.write(own.data.store, "value", value);
            browser.machine.write(own.error.store, "value", NULL);
            browser.effect("update", place);
          },
          (error) => {
            browser.machine.write(own.error.store, "value", error);
            browser.machine.write(own.data.store, "value", UNDEF);
          },
        );
        return UNDEF;
      });
      react.effect(fetch, arr([]), site, `${react.keyOf(site)}>${key}`);
    }
    return own;
  }

  /** Asking the same question again is not a start of its own, but it renews what is shown. */
  const again = nat("refetch", (_, { place }) => {
    browser.effect("reload", place);
    return prom(unk());
  });

  function useQuery(args: Val[], site: Site): Val {
    let [options] = args;
    if (options?.k !== "obj" || args.length > 1) {
      // Version 4 and before: `useQuery(key, fn, options)`
      const own = args.find((one) => one.k === "obj");
      const props = new Map(own?.k === "obj" ? own.props : []);
      if (options?.k !== "obj" && options) props.set("queryKey", options);
      const fn = args.find(isCallable);
      if (fn) props.set("queryFn", fn);
      options = obj({}, {});
      options.props = props;
    }
    const fn = has(options, "queryFn");
    const enabled = has(options, "enabled");
    const key = `query:${keyText(has(options, "queryKey"))}`;
    const isOff = enabled !== undefined && truth(enabled) === false;
    const context = obj({
      signal: unk({ truthy: true }),
      queryKey: has(options, "queryKey") ?? UNDEF,
    });
    context.props.set("pageParam", unk());
    const own = query(key, () => settled(fn, [context], site), isOff, site);
    const select = has(options, "select");
    const data = browser.read(own.data);
    const picked =
      select && isCallable(select)
        ? join(...optionsOf(data).map((one) => (isNullish(one) ? one : run(select, [one], site))))
        : data;
    return obj({
      ...flags(own),
      data: picked,
      error: browser.read(own.error),
      refetch: again,
      fetchNextPage: again,
      hasNextPage: maybeTrue,
    });
  }

  function useMutation(args: Val[], site: Site): Val {
    let [options] = args;
    if (options && isCallable(options)) {
      const props = new Map(args[1]?.k === "obj" ? args[1].props : []);
      props.set("mutationFn", options);
      options = obj();
      options.props = props;
    }
    const own = answers(`${react.keyOf(site)}|mutation`, react.instance);
    const { machine } = browser;

    const mutate = (variables: Val, extra: Val | undefined, at: Site): Prom => {
      const context = settled(has(options, "onMutate"), [variables], at);
      const each = (name: string, values: Val[]) => {
        settled(has(options, name), values, at);
        settled(has(extra, name), values, at);
      };
      return outcome(
        () => settled(has(options, "mutationFn"), [variables], at),
        (value) => {
          machine.write(own.data.store, "value", value);
          machine.write(own.error.store, "value", NULL);
          each("onSuccess", [value, variables, context]);
          each("onSettled", [value, NULL, variables, context]);
        },
        (error) => {
          machine.write(own.error.store, "value", error);
          each("onError", [error, variables, context]);
          each("onSettled", [UNDEF, error, variables, context]);
        },
      );
    };

    const send = nat("mutate", ([variables = UNDEF, extra], at) => {
      mutate(variables, extra, at);
      return UNDEF;
    });
    const sendAndWait = nat("mutateAsync", ([variables = UNDEF, extra], at) =>
      mutate(variables, extra, at),
    );
    for (const one of [send, sendAndWait]) one.owner = react.instance;
    const state = flags(own);
    return obj({
      ...state,
      isPending: state.isFetching as Val,
      isLoading: state.isFetching as Val,
      isIdle: maybeTrue,
      mutate: send,
      mutateAsync: sendAndWait,
      data: browser.read(own.data),
      error: browser.read(own.error),
      variables: unk({ truthy: true, type: "object" }),
      reset: nat("reset", () => {
        machine.write(own.error.store, "value", NULL);
        return UNDEF;
      }),
    });
  }

  const client = obj({}, { tag: "queries", site: "queries" });

  function clientGet(name: string): Val | undefined {
    const { machine } = browser;
    const cellOf = (value: Val | undefined) =>
      answers(`query:${keyText(has(value, "queryKey") ?? value)}`).data;
    switch (name) {
      case "getQueryData":
        return nat(name, ([key]) => join(UNDEF, browser.read(cellOf(key))));
      case "setQueryData":
        return nat(name, ([key, value = UNDEF], site) => {
          const { store } = cellOf(key);
          const now = store.get("value") ?? UNDEF;
          machine.write(
            store,
            "value",
            isCallable(value) ? machine.call(value, [now], site) : value,
          );
          browser.effect("update", site.place);
          return UNDEF;
        });
      case "invalidateQueries":
      case "refetchQueries":
        return nat(name, (_, { place }) => {
          browser.effect("reload", place);
          return prom(UNDEF);
        });
      case "fetchQuery":
      case "ensureQueryData":
      case "prefetchQuery":
        return nat(name, ([options], site) => {
          const { value, errors } = machine.guard(() =>
            settled(has(options, "queryFn"), [obj()], site),
          );
          return prom(value, errors);
        });
      default:
        return /^(cancel|remove|reset|clear)/.test(name) ? nat(name, () => prom(UNDEF)) : undefined;
    }
  }

  /* --------------------------------------------------------------- Forms */

  function useForm([options]: Val[], site: Site): Val {
    const { machine } = browser;
    const errors = react.cell(site, () => obj(), "", "errors");
    const given = has(options, "defaultValues");
    const values = react.cell(
      site,
      () => {
        const start = obj({}, { site: "values" });
        for (const one of given ? optionsOf(given) : []) {
          if (one.k !== "obj") continue;
          for (const [name, value] of one.props) {
            start.props.set(
              name,
              value.k === "obj" || value.k === "arr" ? value : unk({ type: undefined }),
            );
          }
          start.open ||= one.open;
        }
        return start;
      },
      "",
      "values",
    );
    const all = browser.read(values) as Obj;
    const add = (name: Val | undefined) => {
      const [own = ""] = name && isStr(name) ? name.v.split(/[.[]/) : [];
      if (/^[\w$-]+$/.test(own) && !all.props.has(own)) all.props.set(own, unk());
    };
    const setErrors = (value: Val) => machine.write(errors.store, "value", value);
    const known = obj({}, { open: true });
    const control = obj({}, { tag: "control", data: { all, add } });
    const watch = (args: Val[]): Val => {
      const [name] = args;
      if (!name) return all;
      return name.k === "arr"
        ? arr(
            itemsOf(name).items.map(() => unk()),
            true,
          )
        : unk();
    };

    return obj(
      {
        register: nat("register", ([name]) => {
          add(name);
          return obj({
            name: name ?? UNDEF,
            onChange: quiet("onChange"),
            onBlur: quiet("onBlur"),
            ref: UNDEF,
          });
        }),
        handleSubmit: nat("handleSubmit", ([good, bad]) => {
          const submit = nat("submit", ([event = UNDEF], at) => {
            machine.write(errors.store, "value", obj());
            // The rules of the form are not met: nothing is sent.
            if (bad && !browser.goal) machine.maybe(() => run(bad, [known, event], at));
            return machine.call(good ?? UNDEF, [all, event], at);
          });
          submit.owner = react.instance;
          return submit;
        }),
        setError: nat("setError", ([name = UNDEF, error = UNDEF]) => {
          const now = browser.read(errors);
          const next = obj({}, { tag: "field-errors" });
          next.props = new Map(now.k === "obj" ? now.props : []);
          if (isStr(name) && !name.v.includes(HOLE)) {
            // `setError("address.line1", …)` is read as `errors.address.line1`.
            const [key = "", ...rest] = name.v.split(".");
            next.props.set(
              key,
              rest.reduceRight<Val>((inner, own) => obj({ [own]: inner }), error),
            );
          } else if (error.k === "obj") {
            // Any field, on the first level or on the second one.
            const props = new Map(error.props).set(HOLE, error);
            next.props.set(HOLE, { ...error, props });
          } else next.props.set(HOLE, error);
          setErrors(next);
          return UNDEF;
        }),
        clearErrors: nat("clearErrors", () => {
          setErrors(obj());
          return UNDEF;
        }),
        setValue: nat("setValue", ([name]) => {
          add(name);
          return UNDEF;
        }),
        getValues: nat("getValues", watch),
        watch: nat("watch", watch),
        reset: nat("reset", none),
        resetField: nat("resetField", none),
        setFocus: nat("setFocus", none),
        trigger: nat("trigger", () => prom(maybeTrue)),
        control,
        formState: obj(
          { errors: browser.isAfter ? browser.read(errors) : known, isSubmitting: maybeTrue },
          { open: true },
        ),
      },
      { open: true },
    );
  }

  function useFormik([options]: Val[], site: Site): Obj {
    const { machine } = browser;
    const errors = react.cell(site, () => obj(), "", "errors");
    const known = obj({}, { open: true });
    const start = has(options, "initialValues");
    const values = obj({}, { site: "values", open: start?.k !== "obj" });
    if (start?.k === "obj") {
      for (const [name, value] of start.props) {
        values.props.set(name, value.k === "obj" || value.k === "arr" ? value : unk());
      }
    }
    const helpers = obj(
      {
        setSubmitting: nat("", none),
        resetForm: nat("", none),
        setFieldValue: nat("", none),
        setFieldError: nat("setFieldError", ([name = UNDEF, text = UNDEF]) => {
          machine.write(errors.store, "value", obj({ [isStr(name) ? name.v : HOLE]: text }));
          return UNDEF;
        }),
        setErrors: nat("setErrors", ([all = UNDEF]) => {
          machine.write(errors.store, "value", all);
          return UNDEF;
        }),
        setStatus: nat("", none),
      },
      { open: true },
    );
    const submit = nat("handleSubmit", (_, at) =>
      run(has(options, "onSubmit"), [values, helpers], at),
    );
    submit.owner = react.instance;
    const props = new Map([...helpers.props]);
    const form = obj({}, { open: true });
    form.props = props;
    props.set("values", values);
    props.set("errors", browser.isAfter ? browser.read(errors) : known);
    props.set("touched", unk({ truthy: true }));
    props.set("isSubmitting", maybeTrue);
    props.set("handleSubmit", submit);
    props.set("handleChange", quiet("handleChange"));
    props.set("handleBlur", quiet("handleBlur"));
    props.set(
      "getFieldProps",
      nat("getFieldProps", ([name = UNDEF]) => obj({ name })),
    );
    return form;
  }

  /* -------------------------------------------------------------- Stores */

  /** Stores of Redux by the name of their part. */
  const parts = new Map<
    string,
    { cell: Cell; reduce: (state: Val, action: Val, site: Site) => Val }
  >();

  const typeOf = (value: Val | undefined): string | null => {
    const own = value && isCallable(value) ? value.props?.get("type") : has(value, "type");
    const text = own ?? value;
    return text && isStr(text) ? text.v : null;
  };

  function reducerOf(value: Val): (state: Val, action: Val, site: Site) => Val {
    const { machine } = browser;
    if (value.k !== "obj" || value.tag !== "reducer") {
      return (state, action, site) =>
        isCallable(value) ? machine.call(value, [state, action], site) : state;
    }
    const { cases } = value.data as { cases: () => { type: string | null; fn: Val }[] };
    return (state, action, site) => {
      const type = typeOf(action);
      let now = state;
      for (const one of cases()) {
        if (one.type !== null && one.type !== type) continue;
        // Toolkit reducers change a draft of the state.
        const draft = snapshot(now);
        const result = machine.call(one.fn, [draft, action], site);
        now = isNullish(result) ? draft : result;
      }
      return now;
    };
  }

  function initialOf(value: Val, site: Site): Val {
    if (value.k === "obj" && value.tag === "reducer") return value.data.initial as Val;
    return run(value, [UNDEF, obj({ type: prim("@@INIT") })], site);
  }

  function useStore(reducer: Val, site: Site, prefix = ""): void {
    const inner =
      reducer.k === "obj" && reducer.tag === "parts" ? (reducer.data.parts as Obj) : reducer;
    if (inner.k === "obj" && inner.tag === undefined) {
      for (const [name, one] of inner.props)
        useStore(one, site, prefix === "" ? name : `${prefix}.${name}`);
      return;
    }
    if (parts.has(prefix)) return;
    const cell = browser.cell(`redux:${prefix}`, () => initialOf(reducer, site), prefix);
    parts.set(prefix, { cell, reduce: reducerOf(reducer) });
  }

  function stateOfStore(): Val {
    const whole = parts.get("");
    if (whole && parts.size === 1) return browser.read(whole.cell);
    const state = obj({}, { open: parts.size === 0 });
    for (const [name, { cell }] of parts) {
      const [first = "", ...rest] = name.split(".");
      if (rest.length === 0) state.props.set(first, browser.read(cell));
      else {
        const holder = state.props.get(first) ?? obj();
        if (holder.k === "obj") holder.props.set(rest.join("."), browser.read(cell));
        state.props.set(first, holder);
      }
    }
    return state;
  }

  function reduceAll(action: Val, site: Site): void {
    for (const { cell, reduce } of parts.values()) {
      const before = browser.read(cell);
      const next = reduce(before, action, site);
      if (next === before) continue;
      const names =
        next.k === "obj" && before.k === "obj"
          ? [...next.props].flatMap(([name, value]) => {
              const old = before.props.get(name);
              return old && sameValue(old, value) ? [] : [name];
            })
          : [cell.name];
      if (names.length > 0) browser.change(cell, next, site, names);
    }
  }

  const dispatch = nat("dispatch", ([action = UNDEF], site): Val => {
    const { machine } = browser;
    if (action.k === "any")
      return machine.fork(...action.options.map((one) => () => dispatch.call([one], site, UNDEF)));
    if (isCallable(action))
      return machine.call(action, [dispatch, nat("getState", stateOfStore)], site);
    if (action.k !== "obj") return action;
    if (action.tag !== "thunk") {
      reduceAll(action, site);
      return action;
    }

    return machine.unwaited(() => runThunk(action, site));
  });

  function runThunk(action: Obj, site: Site): Val {
    const { machine } = browser;
    const { type, fn, arg } = action.data as { type: string; fn: Val; arg: Val };
    const say = (end: string, props: Record<string, Val>) => {
      const own = obj({
        type: prim(`${type}/${end}`),
        meta: obj({ requestStatus: prim(end), arg }),
        ...props,
      });
      reduceAll(own, site);
      return own;
    };
    say("pending", {});
    const api = obj({
      dispatch,
      getState: nat("getState", stateOfStore),
      signal: unk({ truthy: true }),
      rejectWithValue: nat("rejectWithValue", ([value = UNDEF]) =>
        obj({ value }, { tag: "rejected" }),
      ),
      fulfillWithValue: nat("fulfillWithValue", ([value = UNDEF]) => value),
    });
    const { value, errors } = machine.guard(() =>
      machine.settle(machine.call(fn, [arg, api], site)),
    );
    const rejected: Val[] = [];
    const good: Val[] = [];
    for (const one of value ? optionsOf(value) : []) {
      if (one.k === "obj" && one.tag === "rejected") rejected.push(one.props.get("value") ?? UNDEF);
      else good.push(one);
    }
    const results: Val[] = [];
    const ways: (() => Val)[] = [];
    if (good.length > 0) {
      ways.push(() => {
        results.push(say("fulfilled", { payload: join(...good) }));
        return UNDEF;
      });
    }
    for (const payload of rejected.slice(0, 3)) {
      ways.push(() => {
        const error = obj({ message: prim("Rejected") });
        results.push(say("rejected", { payload, error }));
        return UNDEF;
      });
    }
    for (const thrown of errors.slice(0, 3)) {
      ways.push(() => {
        results.push(say("rejected", { payload: UNDEF, error: thrown.value }));
        return UNDEF;
      });
    }
    if (ways.length === 1) ways[0]?.();
    else if (ways.length > 1) machine.fork(...ways);
    const promise = prom(results.length > 0 ? join(...results) : unk());
    promise.inner = prom(good.length > 0 ? join(...good) : null, [
      ...errors,
      ...rejected.map((one) => ({ value: one, where: null, steps: [] })),
    ]);
    return promise;
  }

  function slice([options]: Val[], site: Site): Val {
    const name = textOf(has(options, "name") ?? prim(""));
    const reducers = has(options, "reducers");
    const actions = obj();
    const own: { type: string | null; fn: Val }[] = [];
    for (const [key, value] of reducers?.k === "obj" ? reducers.props : []) {
      const type = `${name}/${key}`;
      const reducer = value.k === "obj" ? value.props.get("reducer") : value;
      const prepare = value.k === "obj" ? value.props.get("prepare") : undefined;
      actions.props.set(key, actionOf(type, prepare));
      if (reducer) own.push({ type, fn: reducer });
    }
    const start = has(options, "initialState") ?? UNDEF;
    const initial = isCallable(start) ? run(start, [], site) : start;
    const cases = casesOf(own, has(options, "extraReducers"), site);
    const reducer = obj({}, { tag: "reducer", data: { initial, cases } });
    return obj({ name: prim(name), actions, reducer });
  }

  const actionOf = (type: string, prepare?: Val) => {
    const make = nat(type, ([payload = UNDEF], site) => {
      const made = prepare ? run(prepare, [payload], site) : undefined;
      return obj({ type: prim(type), payload: has(made, "payload") ?? payload });
    });
    make.props = new Map<string, Val>([
      ["type", prim(type)],
      [
        "match",
        nat("match", ([one]) => (typeOf(one) === null ? maybeTrue : bool(typeOf(one) === type))),
      ],
    ]);
    return make;
  };

  /** `extraReducers` are read when they are needed: other slices may not be loaded yet. */
  function casesOf(own: { type: string | null; fn: Val }[], extra: Val | undefined, site: Site) {
    let all: typeof own | null = null;
    return () => {
      if (all) return all;
      const found = [...own];
      const builder: Obj = obj({}, { site: "builder" });
      const add = (isCase: boolean) =>
        nat("add", ([first = UNDEF, fn], at) => {
          if (isCase) found.push({ type: typeOf(first), fn: fn ?? UNDEF });
          else {
            // `addMatcher((action) => action.type.endsWith("/pending"), …)`
            found.push({
              type: null,
              fn: nat("matcher", ([state = UNDEF, action = UNDEF]) => {
                const fits = truth(run(first, [action], at));
                return fits === false ? UNDEF : run(fn, [state, action], at);
              }),
            });
          }
          return builder;
        });
      builder.props.set("addCase", add(true));
      builder.props.set("addMatcher", add(false));
      builder.props.set(
        "addDefaultCase",
        nat("addDefaultCase", () => builder),
      );
      if (extra && isCallable(extra)) run(extra, [builder], site);
      else if (extra?.k === "obj") for (const [type, fn] of extra.props) found.push({ type, fn });
      all = found;
      return found;
    };
  }

  function redux(name: string, args: Val[], site: Site): Val | undefined {
    const [first = UNDEF, second = UNDEF] = args;
    switch (name) {
      case "createSlice":
        return slice(args, site);
      case "createAction":
        return actionOf(textOf(first), args[1]);
      case "createReducer": {
        const cases = casesOf([], second, site);
        return obj({}, { tag: "reducer", data: { initial: first, cases } });
      }
      case "createAsyncThunk": {
        const type = textOf(first);
        const make = nat(type, ([arg = UNDEF]) =>
          obj({}, { tag: "thunk", data: { type, fn: second, arg } }),
        );
        make.props = new Map<string, Val>([
          ["typePrefix", prim(type)],
          ...["pending", "fulfilled", "rejected"].map(
            (end) => [end, actionOf(`${type}/${end}`)] as const,
          ),
        ]);
        return make;
      }
      case "combineReducers":
        return obj({}, { tag: "parts", data: { parts: first } });
      case "configureStore":
      case "createStore":
      case "legacy_createStore": {
        useStore(name === "configureStore" ? (has(first, "reducer") ?? UNDEF) : first, site);
        return obj({
          dispatch,
          getState: nat("getState", stateOfStore),
          subscribe: nat("subscribe", none),
        });
      }
      case "bindActionCreators":
        return first;
      case "applyMiddleware":
      case "compose":
      case "setupListeners":
        return unk({ truthy: true });
      case "fetchBaseQuery":
        return obj({}, { tag: "base", data: { base: has(first, "baseUrl") ?? UNDEF } });
      case "createApi":
        return toolkitApi(first, site);
      default:
        return undefined;
    }
  }

  function toolkitApi(options: Val, site: Site): Val {
    const { machine } = browser;
    const base = has(options, "baseQuery");
    const ends = new Map<string, { kind: "query" | "mutation"; options: Val }>();
    const builder = obj(
      Object.fromEntries(
        (["query", "mutation"] as const).map((kind) => [
          kind,
          nat(kind, ([own = UNDEF]) => obj({}, { tag: "endpoint", data: { kind, options: own } })),
        ]),
      ),
    );
    const read = (endpoints: Val | undefined) => {
      const found = run(endpoints, [builder], site);
      for (const [name, one] of found.k === "obj" ? found.props : []) {
        if (one.k === "obj" && one.tag === "endpoint") ends.set(name, one.data as never);
      }
    };
    read(has(options, "endpoints"));

    const ask = (name: string, kind: string, own: Val, arg: Val, at: Site): Val => {
      const fn = has(own, "query");
      const made = fn ? run(fn, [arg], at) : UNDEF;
      const url = made.k === "obj" ? (made.props.get("url") ?? UNDEF) : made;
      const place: Spot =
        fn?.k === "fn" ? [fn.path, fn.code[1] as number, fn.code[2] as number] : at.place;
      const start = base?.k === "obj" && base.tag === "base" ? (base.data.base as Val) : unk();
      const request = {
        method: has(made, "method"),
        url: join(
          ...optionsOf(start).flatMap((a) =>
            optionsOf(url).map((b) =>
              textFrom(asPath(isNullish(a) ? { text: "" } : pieceOf(a), pieceOf(b))),
            ),
          ),
        ),
        place,
        name,
        ...(has(made, "body") ? { body: has(made, "body") as Val } : {}),
        ...(has(made, "params") ? { query: has(made, "params") as Val } : {}),
      };
      const answer = machine.settle(browser.send(request, "axios"));
      const data = machine.get(answer, "data");
      const change = has(own, "transformResponse");
      return change ? run(change, [data], at) : data;
    };

    const api = obj({}, { open: true, site: "api" });
    const install = () => {
      for (const [name, { kind, options: own }] of ends) {
        const title = name.charAt(0).toUpperCase() + name.slice(1);
        if (kind === "query") {
          const use = nat(name, ([arg = UNDEF, extra], at) => {
            const skip = has(extra, "skip");
            const isOff = skip !== undefined && truth(skip) === true;
            const key = `api:${name}:${keyText(arg)}`;
            const all = query(key, () => ask(name, kind, own, arg, at), isOff, at);
            return obj({
              ...flags(all),
              data: browser.read(all.data),
              error: refusedOf(browser.read(all.error)),
              refetch: again,
            });
          });
          api.props.set(`use${title}Query`, use);
        } else {
          api.props.set(
            `use${title}Mutation`,
            nat(name, (_, at) => {
              const all = answers(`${react.keyOf(at)}|${name}`, react.instance);
              const send = nat(name, ([arg = UNDEF], here) => {
                const inner = outcome(
                  () => ask(name, kind, own, arg, here),
                  (value) => machine.write(all.data.store, "value", value),
                  (error) => machine.write(all.error.store, "value", refusedOf(error)),
                );
                const result = [
                  ...(inner.value ? [obj({ data: inner.value })] : []),
                  ...inner.errors.map(({ value }) =>
                    // `const { data } = await save()` and then `data.name`: there is no data.
                    obj({ error: refusedOf(value) }, { notes: { told: toldBy(value) } }),
                  ),
                ];
                if (inner.value && has(own, "invalidatesTags"))
                  browser.effect("reload", here.place);
                const promise = prom(join(...result));
                promise.inner = prom(
                  inner.value,
                  inner.errors.map((one) => ({ ...one, value: refusedOf(one.value) })),
                );
                return promise;
              });
              send.owner = react.instance;
              return arr([
                send,
                obj({
                  ...flags(all),
                  data: browser.read(all.data),
                  error: refusedOf(browser.read(all.error)),
                }),
              ]);
            }),
          );
        }
      }
    };
    install();
    api.props.set("reducer", unk({ truthy: true }));
    api.props.set("reducerPath", has(options, "reducerPath") ?? prim("api"));
    api.props.set("middleware", unk({ truthy: true }));
    api.props.set(
      "injectEndpoints",
      nat("injectEndpoints", ([more]) => {
        read(has(more, "endpoints"));
        install();
        return api;
      }),
    );
    return api;
  }

  /** `error.data.message` instead of `error.response.data.message` */
  const refusedOf = (error: Val): Val => {
    if (error.k === "any") return join(...error.options.map(refusedOf));
    const response = has(error, "response");
    if (!response) return error;
    return join(
      ...optionsOf(response).map((one) =>
        one.k === "obj"
          ? obj(
              {
                status: has(one, "status") ?? unk(),
                data: has(one, "data") ?? unk(),
                // An answer that is not JSON is an error of its own, with a text in `error.error`.
                ...(optionsOf(has(one, "data") ?? unk()).every(isStr)
                  ? { error: has(error, "message") ?? unk() }
                  : {}),
              },
              { notes: {} },
            )
          : // Nothing came back: `error.data.message` is an error of its own.
            obj(
              { status: prim("FETCH_ERROR"), error: has(error, "message") ?? unk() },
              { notes: { told: toldBy(error) } },
            ),
      ),
    );
  };

  /** zustand: `create((set, get) => ({ … }))` */
  function zustand(first: Val, site: Site): Val {
    const { machine } = browser;
    const key = `store:${site.place.join(":")}`;
    const merge = (state: Val, part: Val): Obj => {
      const next = obj({}, { open: state.k !== "obj" || state.open, site: "store" });
      next.props = new Map([
        ...(state.k === "obj" ? state.props : []),
        ...(part.k === "obj" ? part.props : []),
      ]);
      return next;
    };
    const get = nat("get", () => browser.read(cell));
    const set = nat("set", ([value = UNDEF], at) => {
      const now = browser.read(cell);
      const part = isCallable(value) ? machine.call(value, [snapshot(now)], at) : value;
      browser.change(cell, merge(now, part), at, part.k === "obj" ? [...part.props.keys()] : []);
      return UNDEF;
    });
    const cell: Cell = browser.cell(key, () => obj(), "store");
    const state = run(first, [set, get, obj({ setState: set, getState: get })], site);
    cell.store.set("value", merge(obj(), state));
    const hook = nat("useStore", ([pick], at) =>
      pick && isCallable(pick) ? machine.call(pick, [browser.read(cell)], at) : browser.read(cell),
    );
    hook.props = new Map<string, Val>([
      ["getState", get],
      ["setState", set],
      ["subscribe", nat("subscribe", none)],
    ]);
    return hook;
  }

  /* ------------------------------------------------------------- Exports */

  return {
    get(value, name) {
      if (value.k === "obj") {
        if (value.tag === "queries") return clientGet(name);
        // An error of `address.line1` is not under `errors["address.line1"]`.
        if (value.tag === "field-errors" && name.includes(".")) return UNDEF;
        return undefined;
      }
      return undefined;
    },

    call(value, args, site) {
      const { pkg, chain } = value;
      const last = chain.at(-1) ?? "";
      const [first = UNDEF, second] = args;

      if (QUERY.test(pkg)) {
        switch (last) {
          case "queryOptions":
          case "infiniteQueryOptions":
          case "mutationOptions":
            return first;
          case "useQuery":
          case "useSuspenseQuery":
          case "useInfiniteQuery":
          case "useSuspenseInfiniteQuery":
            return useQuery(args, site);
          case "useQueries": {
            const all = has(first, "queries");
            const { items, open } = all?.k === "arr" ? itemsOf(all) : { items: [], open: true };
            return arr(
              items.map((one) => useQuery([one], site)),
              open,
            );
          }
          case "useMutation":
            return useMutation(args, site);
          case "useQueryClient":
            return client;
          case "useIsFetching":
          case "useIsMutating":
            return unk({ type: "number" });
          default:
            return undefined;
        }
      }

      if (pkg === "swr" || pkg.startsWith("swr/")) {
        const key = isCallable(first) ? run(first, [], site) : first;
        if (last === "useSWRMutation") {
          return useMutation(
            [
              obj({
                mutationFn: nat("", ([arg = UNDEF], at) => run(second, [key, obj({ arg })], at)),
              }),
            ],
            site,
          );
        }
        if (last === "useSWRConfig") return obj({ mutate: again });
        if (last === "mutate") return again.call(args, site, UNDEF);
        const shared = react.instance?.contexts.get("swr");
        const fetcher = second && isCallable(second) ? second : has(shared, "fetcher");
        const real = optionsOf(key).filter((one) => truth(one) !== false);
        const wanted = real.length > 0 ? join(...real) : UNDEF;
        const own = query(
          `swr:${keyText(key)}`,
          () => settled(fetcher, wanted.k === "arr" ? [wanted] : [wanted], site),
          real.length === 0,
          site,
        );
        return obj({
          ...flags(own),
          data: browser.read(own.data),
          error: browser.read(own.error),
          mutate: again,
        });
      }

      if (pkg === "react-hook-form") {
        switch (last) {
          case "useForm":
            return useForm(args, site);
          case "useFormContext":
            return react.instance?.contexts.get("form") ?? unk();
          case "useWatch":
            return unk();
          case "useController": {
            const control = has(first, "control");
            if (control?.k === "obj")
              (control.data?.add as ((name?: Val) => void) | undefined)?.(has(first, "name"));
            return obj({ field: fieldOf(has(first, "name")), fieldState: obj({}, { open: true }) });
          }
          case "useFieldArray":
            return obj({ fields: arr([], true) }, { open: true });
          default:
            return unk({ truthy: true });
        }
      }

      if (pkg.startsWith("@hookform/resolvers")) return unk({ truthy: true });

      if (pkg === "formik") {
        if (last === "useFormik") return useFormik(args, site);
        if (last === "useFormikContext") return react.instance?.contexts.get("form") ?? unk();
        return undefined;
      }

      if (REDUX.test(pkg)) return redux(last, args, site);

      // What the browser keeps comes from the same reducer.
      if (/^redux-persist(\/|$)/.test(pkg)) {
        if (last === "persistReducer") return second ?? UNDEF;
        if (last === "persistCombineReducers") {
          return obj({}, { tag: "parts", data: { parts: second ?? UNDEF } });
        }
        return last === "persistStore" ? obj({}, { open: true }) : undefined;
      }

      if (pkg === "react-redux") {
        switch (last) {
          case "useDispatch":
            return dispatch;
          case "useSelector":
            return run(first, [stateOfStore()], site);
          case "useStore":
            return obj({ dispatch, getState: nat("getState", stateOfStore) });
          case "connect":
            return nat("connect", ([inner = UNDEF]) =>
              obj({}, { tag: "connected", data: { inner, state: first, actions: second, site } }),
            );
          case "withTypes":
            return undefined;
          default:
            return undefined;
        }
      }

      if (pkg === "zustand") {
        if (last === "create" || last === "default" || last === "createStore" || last === "") {
          return isCallable(first)
            ? zustand(first, site)
            : nat("create", ([inner = UNDEF], at) => zustand(inner, at));
        }
        // `zustand/middleware` and `zustand/react/shallow` wrap a function and change nothing that is seen.
        if (ZUSTAND_WRAPPER.test(last)) return first;
        // `combine({ user: null }, (set) => ({ login }))`
        if (last === "combine") {
          return nat("combine", (given, at) =>
            obj(
              Object.fromEntries(
                [first, run(second, given, at)].flatMap((one) =>
                  one.k === "obj" ? [...one.props] : [],
                ),
              ),
            ),
          );
        }
        return last === "useStore" ? run(first, second ? [second] : [], site) : undefined;
      }

      return undefined;
    },

    make(value) {
      if (QUERY.test(value.pkg)) return value.chain.at(-1) === "QueryClient" ? client : undefined;
      return undefined;
    },

    render(elem, type, render) {
      const { props } = elem;
      const children = props.props.get("children");
      const inner =
        children?.k === "obj" && children.tag === "child" ? children.props.get("value") : children;

      if (type.k === "obj") {
        if (type.tag !== "connected") return false;
        const {
          inner: own,
          state,
          actions,
          site,
        } = type.data as Record<string, Val> & { site: Site };
        const all = new Map(props.props);
        const more = isCallable(state as Val) ? run(state, [stateOfStore(), props], site) : UNDEF;
        if (more.k === "obj") for (const [name, value] of more.props) all.set(name, value);
        const given =
          actions && isCallable(actions) ? run(actions, [dispatch, props], site) : actions;
        for (const [name, value] of given?.k === "obj" ? given.props : []) {
          all.set(
            name,
            actions && isCallable(actions)
              ? value
              : nat(name, (args, at) => dispatch.call([run(value, args, at)], at, UNDEF)),
          );
        }
        all.set("dispatch", dispatch);
        render({ ...elem, type: own as Val, props: { ...props, props: all } });
        return true;
      }

      const last = type.chain.at(-1) ?? "";
      if (type.pkg === "swr" && last === "SWRConfig") {
        render(children, new Map([["swr", props.props.get("value") ?? UNDEF]]));
        return true;
      }
      if (type.pkg === "react-hook-form") {
        if (last === "FormProvider") {
          render(children, new Map([["form", props]]));
          return true;
        }
        if (last === "Controller") {
          const name = props.props.get("name");
          const control = props.props.get("control");
          if (control?.k === "obj")
            (control.data?.add as ((name?: Val) => void) | undefined)?.(name);
          const show = props.props.get("render");
          const site: Site = { place: elem.place, name: "", code: [0] };
          render(
            run(
              show,
              [obj({ field: fieldOf(name), fieldState: obj({}, { open: true }) }, { open: true })],
              site,
            ),
          );
          return true;
        }
      }
      if (type.pkg === "formik") {
        const site: Site = { place: elem.place, name: "", code: [0] };
        if (last === "Formik") {
          const form = useFormik([props], site);
          const place = elem.attrs.get("onSubmit") ?? elem.place;
          form.props.set("place", obj({}, { data: { place } }));
          const shown = inner && isCallable(inner) ? run(inner, [form], site) : children;
          render(shown, new Map([["form", form]]));
          return true;
        }
      }
      return false;
    },
  };

  function fieldOf(name: Val | undefined): Obj {
    return obj({
      name: name ?? UNDEF,
      value: unk(),
      onChange: quiet("onChange"),
      onBlur: quiet("onBlur"),
      ref: UNDEF,
    });
  }
}

export { TOOLKIT_QUERY };
export type { Fn };
