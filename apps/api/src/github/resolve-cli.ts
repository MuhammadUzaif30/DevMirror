// Phase 1b spike command, run by hand inside the worker container; never started
// by the API or the worker. Usage: github:resolve <owner>/<repo> [--archive]
import { runResolveCommand } from "./resolve.js";

process.exitCode = await runResolveCommand(process.argv.slice(2), {
  environment: process.env,
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
});
