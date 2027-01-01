import type { Machine } from "./machine.js";
import { type Obj, type Val, isCallable, isStr, itemsOf, list, optionsOf } from "./values.js";

/** An error that the project makes itself, or one of a class of its own. */
const isOwnError = (value: Obj, machine: Machine) =>
  value.tag === "thrown" || (value.cls !== undefined && machine.isErrorClass(value.cls));

/**
 * What is left of a value in JSON. The message of an error is not: `res.json(new Error("No"))`
 * sends `{}`, and `{ error }` has an empty object in it. Nobody can read such a text.
 */
export function asJson(value: Val, machine: Machine, depth = 0): Val {
  if (depth > 4) return value;
  switch (value.k) {
    case "any":
      return { k: "any", options: value.options.map((one) => asJson(one, machine, depth)) };
    case "arr": {
      const all = itemsOf(value);
      const items = all.items.map((one) => asJson(one, machine, depth + 1));
      if (items.every((one, at) => one === all.items[at])) return value;
      return { ...value, store: new Map([["items", list(items, all.open)]]) };
    }
    case "obj": {
      if (value.cls) {
        const own = machine.get(value, "toJSON");
        if (own.k === "fn") return machine.call(own, [], machine.site("toJSON"), value);
      }
      const isError = isOwnError(value, machine);
      if (value.tag !== undefined && !isError) return value;
      const props = new Map<string, Val>();
      for (const [name, one] of value.props) {
        if (isError && (name === "stack" || isHidden(value, name))) continue;
        if (!isCallable(one)) props.set(name, asJson(one, machine, depth + 1));
      }
      if (!isError && [...props].every(([name, one]) => one === value.props.get(name)))
        return value;
      return { ...value, props, tag: isError ? undefined : value.tag, cls: undefined };
    }
    default:
      return value;
  }
}

function isHidden({ tag, data, props }: Obj, name: string): boolean {
  // `super(message)` has made it. `this.message = …` alone makes one that is seen.
  if (name === "message") return tag === "thrown" || data?.hasMessage === true;
  const own = props.get(name);
  // Every error has a name. Only `this.name = "…"` makes one of its own.
  return (
    name === "name" &&
    own !== undefined &&
    optionsOf(own).every((one) => isStr(one) && (tag === "thrown" || one.v === "Error"))
  );
}
