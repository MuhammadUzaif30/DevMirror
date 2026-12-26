import { writeFile } from "node:fs/promises";
import { format, resolveConfig } from "prettier";
import { samples } from "./samples.js";

/** npx tsx apps/api/tests/flow-samples/write.ts, from the root of the repository. */
const folder = new URL("../../../../docs/contract/", import.meta.url);

for (const [name, sample] of Object.entries(samples())) {
  const file = new URL(name, folder);
  const options = await resolveConfig(file);
  await writeFile(file, await format(JSON.stringify(sample), { ...options, parser: "json" }));
}
