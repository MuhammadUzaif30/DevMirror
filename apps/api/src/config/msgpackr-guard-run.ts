// Runs the msgpackr start guard as soon as this module is evaluated. worker.ts
// imports it first: ES modules evaluate their imports in source order, so the
// worker exits here before bullmq (and so msgpackr) is evaluated. A guard in
// worker.ts's own body would run only after every import, too late.
// Its only import is the guard itself (tests/msgpackr-guard.test.ts).
import { msgpackrGuardFailure } from "./msgpackr-guard.js";

const failure = msgpackrGuardFailure(process.env);

if (failure !== undefined) {
  console.error(failure);
  process.exit(1);
}
