import { expect, it } from "vitest";

const contract = import.meta.glob<string>("../../../../docs/contract/*.sample.json", {
  query: "?raw",
  import: "default",
  eager: true,
});
const copies = import.meta.glob<string>("../../samples/*.sample.json", {
  query: "?raw",
  import: "default",
  eager: true,
});
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

it("has the same samples as the contract", () => {
  const own = new Map(Object.entries(copies).map(([path, text]) => [nameOf(path), text]));
  expect(Object.keys(contract)).toHaveLength(3);
  for (const [path, text] of Object.entries(contract)) {
    const isSame = own.get(nameOf(path)) === text;
    expect(isSame, `Copy docs/contract/${nameOf(path)} to apps/web/samples.`).toBe(true);
  }
});
