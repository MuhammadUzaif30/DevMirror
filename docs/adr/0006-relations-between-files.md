# ADR 0006: Imports, calls and routes as a graph

- Status: **Accepted; complete** (owner, 2026-12-25: plan; live proofs reported passed 2026-12-26)
- Phases: 4 and 5
- Builds on ADR 0004 (scanner) and ADR 0005 (symbols).

This part covers what the parser reports about one file, how that is resolved
across files, and how it is stored, read and deleted. Showing it is Phase 6.

## What a file says about other code

1. **Only what the file itself settles.** Names are followed scope by scope:
   parameters, `let`, `const`, `var`, functions, classes, caught values and
   namespaces hide a name of the same spelling further out. What a name means in
   another file is not guessed here.
2. **Imports**: `import`, `export ... from`, `import x = require()`, and
   `require()` and `import()` with a literal text. Imports of types only are
   marked. Computed ones, and texts that cannot be a file or package, are counted.
3. **Calls** include `new` and tagged templates, and belong to the nearest symbol
   around them, or else to the file. JSX is not a call.
4. **`x.save()` with an unknown `x` is never matched by its name**; it is counted.
   Known are: imports and names of the file, `this` in a class or a named object,
   `super`, and a constant holding `new Service()`. A variable that is changed
   anywhere in the file is not known.
5. **Exports** name the symbol that is created or named there. A computed value
   (`exports.save = wrap(save)`) is an export without a symbol.
6. **Express**, only in files that import it: applications and routers with a
   name, `app.get()` and its relatives, `route()` chains and `use()`. The last
   argument answers the request. A path must be plain printable text of at most
   256 bytes, written there or in a constant; others are counted.
7. **Limits** for one file: 4,000 facts and 1 MB. What does not fit is counted by
   reason, and the file is marked as incomplete. Whatever goes wrong with the
   references, the symbols of the file are kept.
8. **Checked again by the receiver**, like symbols: exact shapes, positions that
   exist, lines inside the file, known reasons, all caps. Names, route paths and
   package names are in no log or error.

## How it is resolved

Once all files are known, the scan process itself follows the references: no
network, nothing installed, nothing read but the archive.

1. **Imports, in this order**: relative paths (the exact file, known extensions,
   `.js` to `.ts`, a folder's `package.json` entry or index); `paths` and
   `baseUrl` of the nearest `tsconfig.json` or `jsconfig.json`, through at most 5
   levels of `extends` inside the repository; workspace packages by name, with
   `exports`, `main` or their index; Node.js modules; other packages. Of a
   package only its checked name is kept. If a workspace package points to output
   that is not in the repository, `src/index` stands for it, as "inferred". With a
   `pnpm-workspace.yaml` (which is not read) a package of the repository is meant
   if the version asked for is `workspace:`, `*` or missing, or has the same major
   version; that is "inferred" as well. Otherwise it is the external one.
2. **Names** are followed through imports, any chain of re-exports, classes and
   what they extend: at most 200 steps for one reference, circles end by
   themselves. A name not followed to its end gets no relation.
3. **Confidence.** "detected": the name leads to exactly one declaration.
   "inferred": a rule was needed (an instance, an inherited member, an unbuilt
   package, a Next.js file name, a package that no `package.json` lists).
   "uncertain": several candidates, at most 5, stored as one group. Unknown has
   no relation, only a count for its file and reason.
4. **Packages are an answer of their own**: a call into a package or into Node.js
   leads to that package and is never counted as unresolved. Calls of built-in
   globals (`parseInt()`) are counted as such.
5. **Routes** of Express get the prefixes of the places where their router is
   mounted, at most 5. If a place is not known, the route is marked as
   incomplete. Next.js files count only if the nearest `package.json` lists `next`.
6. **Configurations are untrusted**: 256 KB each and 8 MB together, comments and
   trailing commas allowed, patterns compared as text and never built into
   regular expressions, and no path ever leaves the repository. Of all of them
   together at most 100,000 names, patterns and targets are kept.
7. **Limits never fail a run**: 30 s, 2,000 relations and routes for one file,
   200,000 for a run. The rest is counted and the file marked. The answer may
   have 48 MB, of which relations take at most 13.5 MB.
8. **The worker checks it all again**: types, methods, confidences and targets
   that go together, both ends exist, lines inside the file, groups of 2 to 5, no
   relation twice, all limits. A violation fails the run.

## How it is stored

1. **Files and symbols are the nodes**; packages and routes have tables of their
   own. `relations` has one row per edge: the source file and optional symbol,
   exactly one target (a file, a symbol in it, a package or a route), type,
   method, confidence, lines and how often it occurs. Never source text.
2. **The database itself keeps both ends in one run.** Every edge carries its
   run, and its foreign keys to files, packages and routes include it. A symbol
   is referred to by its position in a file, so it is in that run as well.
   `CHECK`s repeat the known words, which target belongs to which type, and what
   an uncertain relation has. The worker checks more (type and method, group rules).
3. **Published at once**, as before (ADR 0005): files, symbols, packages, routes
   and relations in batches of 5,000 and the run's `COMPLETED` are one
   transaction; a cancel committed before its last statement wins.
4. **Engine version `scan-3`.** Older results stay readable and are not reused.
   Undoing the migration keeps the results, but under a name of their own, so
   that a later "up" does not take them for complete ones.
5. **The worker never reads a table from end to end** (`enable_seqscan=off` for its
   connections). After a large delete PostgreSQL takes the tables for empty and
   checked each foreign key of the next result by reading the whole table: a
   publish that takes seconds did not end within minutes.

## How a repository is deleted

1. The API only sets `delete_requested_at` and answers 202. It may no longer
   delete a repository. From then on every query leaves it out, and submitting
   it again answers 409 `REPOSITORY_DELETING` until it is gone.
2. The worker looks for marked repositories every 2 s and deletes in steps:
   5,000 relations or packages, 5 files with their symbols, 100 runs, then the
   repository. Each is a transaction that asks for the mark again and starts from
   what is left, so a crash or restart needs no repair. A shutdown waits for the
   step in progress only. One worker deletes at a time. Usage records stay.
3. All statements of the API end after 5 s.

## Analyzing the same commit again

1. Offered only for a result in which a file timed out, was not parsed or reached
   a limit (`POST /analysis/:id/again`; otherwise 409 `ANALYSIS_COMPLETE`), and
   not for results of an earlier engine version, which are not reused anyway. It
   counts toward the 10 analyses in 24 hours like any other.
2. The new run remembers which run it replaces and scans that commit, not the
   latest one. If the name now leads to another repository, it fails.
3. The old result is replaced in the transaction that completes the new one. A
   failed or cancelled attempt changes nothing. Runs that only showed the old
   result show the new one from then on.
4. The replaced result is hidden at once and deleted like a repository, in steps.

## How it is read

1. **`/analysis/:id/graph`, `/relations`, `/neighbors` and `/routes`.** Every query
   starts from one finished run of the signed-in user, and every table is joined
   by that run. A file, symbol or folder of another run is a 404, like one that
   does not exist.
2. **Limits:** 500 nodes, 2,000 edges, 5 steps, pages of 100, 5 s. A cut answer
   says `truncated`. Neighbors are looked for step by step and only until there
   are more files than can be shown, so circles end.
3. Edges between the same two nodes are combined by type, with their number and
   the **lowest** confidence. A handler leads to the file that registers its
   route. Packages are no nodes: they are among the relations of a file. The
   relations _to_ a file do not list handlers; `/routes` does.
4. Evidence is a commit, a path and lines. Nothing of the source is stored.
5. Queries over a whole run read each table once and join by hashing
   (`enable_nestloop=off` for that transaction). On a new database, or after a
   large delete, PostgreSQL has no useful statistics and chose nested loops: 7 s
   instead of 0.1 s.
6. Results from before relationships were supported answer 409
   `RELATIONS_NOT_SUPPORTED`, and the page says so.

## What is not found

- **Routers handed over as parameters**: `register(router)` and
  `app.use("/x", createRouter(service))` need the flow of values. This repository
  registers its own routes that way, so most of them are not found.
- `x.save()` with an unknown `x` (parameters, results of calls, properties): the
  largest group of unresolved calls in most repositories.
- Only the nearest `tsconfig.json` is used, not `references`. Vite, webpack and
  Babel aliases and `imports` in `package.json` are not read.

## Measured

2026-12-26, scanner container with 1 CPU, 54.6 MB of source with 150,000 symbols
and 200,000 relations: 391 MB (production image) and 426 MB (development image),
30 and 38 s. The container had 512 MB; because a peak is above 400 MB it now has
768 MB, as planned.

2026-12-26, PostgreSQL with 512 MB on a loaded development machine, the largest
result (150,000 symbols, 1,000 routes, 199,000 relations): published in 29-53 s,
marked as deleted in 20-160 ms, deleted in 12-18 s by 64 steps of at most 1.5 s.

2026-12-26, the same PostgreSQL, 5,000 files with 150,000 symbols and 200,000
relations, spread evenly or towards 40 files, with and without statistics: the
slowest graph 420 ms, neighbors 85 ms, one page of relations 45 ms. Of 43,700
routes with long paths, a page takes 0.1 s (2.8 s before they were sorted by byte).
