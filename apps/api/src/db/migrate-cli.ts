// One-off migration command. It is never started automatically by the API.
// Usage: migrate-cli <up | down | status [--check]>
import { runMigrateCommand } from "./migrate.js";

process.exitCode = await runMigrateCommand(process.argv.slice(2));
