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
  // The other two are answers of the API without a project of their own.
  const shared = Object.entries(contract).filter(
    ([path]) => !/^(explanations|projects)\./.test(nameOf(path)),
  );
  expect(shared).toHaveLength(3);
  for (const [path, text] of shared) {
    const isSame = own.get(nameOf(path)) === text;
    expect(isSame, `Copy docs/contract/${nameOf(path)} to apps/web/samples.`).toBe(true);
  }
});
