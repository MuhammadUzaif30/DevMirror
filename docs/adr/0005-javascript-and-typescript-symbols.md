# ADR 0005: JavaScript and TypeScript symbols

- Status: **Accepted; live proofs passed 2026-12-25** (owner, 2026-12-23: plan). Implemented
  in PR1 `parse-isolation` (#45), PR2 `symbol-store` (#46) and PR3 `symbol-ui`
  (#47).
- Date: 2026-12-23
- Builds on: ADR 0003 (PostgreSQL roles), ADR 0004 (scanner)

## Context

Phase 3 finds the functions, classes and other symbols of JavaScript and
TypeScript files. A parser is large and was not written for hostile input:
`async(` 24 times, 144 characters, keeps TypeScript's busy for longer than any
run may take. One bad file must not cost the rest of the result.

## Decision

1. **TypeScript 6.0.3, only its parser**, exactly pinned, a runtime dependency
   of the API package. No type checking, no module resolution, no
   configuration. One small module imports it (`scanner/extract.ts`), so it can
   be replaced; the alternative is `@babel/parser`. The API, the worker and the
   scanner's own processes never load it.
2. **A separate parser process** inside the scanner container (no network, no
   secrets): fresh for each scan, one file at a time, nothing but `NODE_ENV` in
   its environment. If a file takes too long, the process gets SIGKILL and the
   next file a new one. It ends together with its scan.
3. **Limits mark files, they never fail a run** (settings may only lower them):

   | Limit                                                       | Reached                                          |
   | ----------------------------------------------------------- | ------------------------------------------------ |
   | 2 s per file                                                | `timed_out`                                      |
   | 192 MB JavaScript heap; nested too deeply                   | `too_complex`                                    |
   | 2,000 symbols per file                                      | `limit_reached`, the first ones are kept         |
   | 150,000 symbols per run                                     | that file `limit_reached`, the rest `not_parsed` |
   | 20 killed files, 60 MB of source or 60 s of parsing per run | the rest `not_parsed`                            |

   The 60 s include starting and replacing processes, which is also what bounds
   files that are nested too deeply. Symbols may take at most 20 MB of the
   answer, so parsing cannot make it too large. Download, scan and parsing
   together have 200 s, an attempt still 5 minutes.

4. **Nobody trusts the process before.** The scanner checks its parser, the
   worker checks the scanner: exact shapes, known kinds, identifiers only, lines
   inside the file, existing parents, every cap and total counted again. A
   violation there fails the run.
5. **Stored:** name, qualified name (up to 1,024 bytes), kind, lines, parent and
   an exported flag for each symbol, a status for each file, totals for each
   run. Never source text, comments or values; names are in no log or error.
6. **Published at once.** Files are written first, then symbols in batches, and the run is
   completed last, all in one transaction. A cancellation is not kept waiting,
   and like a shutdown it is noticed between two batches. The database ends a
   transaction of the worker that is idle for 5 s.
7. **Engine version `scan-2`.** Older results stay readable, are never converted
   and never reused; the page says that they came before symbols.

## What counts as a symbol

Functions, classes, methods, interfaces, type aliases, enums, namespaces and
module-level variables, in `.ts .tsx .mts .cts .js .jsx .mjs .cjs` and
declaration files. JSX is accepted in every JavaScript file. Lines are 1-based
and inclusive and end at `\n`.

- **A function or class assigned to a name** has the kind of its value.
  `app.use = function` is a function with the parent `app` if the file declares
  `app` before; in the same way `Foo.prototype.bar = function` is a method, with
  the parent `Foo`. A class property holding a function is a method and one
  holding a class is a class; other properties are no symbols.
- **Overloads** next to each other are one symbol, from the first signature to
  the end of the implementation. **Merged declarations** are separate symbols;
  exporting the name marks all of them. **A getter and a setter** are two
  methods. A constructor is the method `constructor`.
- **Exports** set the flag of the symbol and create none: `export { a }`,
  `module.exports = { a }`, `exports.a = a`, `export default a`. An unnamed
  default function or class (also `export = function`) is called `default`, an
  unnamed `module.exports = function` is called `exports`. Members never have the flag.
- **Left out and counted:** computed, quoted and numeric names, which can carry
  any text, names above 256 bytes, qualified names above 1,024 bytes, and the
  members of what was left out.
- **Functions inside object literals** are methods since Phase 4 (engine version
  `scan-3`): `const store = { save() {} }` gives `store` and `store.save`,
  `export default { data() {} }` gives `default.data`, also for objects inside
  objects. They never have the exported flag. The functions directly in
  `module.exports = { ... }` stay exported functions, as before.
- **Left out and not counted: functions given to calls and in lists.**
  `const w = memo(function X() {})` is the variable `w` only.
- **Left out and not counted:** local variables, callbacks, everything inside function bodies
  and blocks, interface and enum members, exports built at run time and
  re-exports (Phase 4).

## Consequences

- The page says "symbols detected", never "all symbols". Files that hit a time
  limit can differ between two runs of the same commit.
- **A result is reused as it is, also if a busy server left files unparsed.**
  Only deleting the repository and submitting it again gives a new one.
- Identifiers can still deceive: `а` (Cyrillic) looks like `a`. Invisible and
  bidirectional characters are written out, look-alike letters are not.
- The 192 MB apply to the JavaScript heap; the whole process needs up to about
  300 MB. Killing it is not a sandbox: the open risk of ADR 0004, a
  compromised scan child, now includes the TypeScript parser.
- While a file is parsed, the download waits. GitHub could end a connection that
  waits too long; the run would then fail and can be started again.
- The API's database connections have no statement time limit. The largest
  delete was therefore measured against the worker's 15 s. That is one commit:
  the time grows with every stored commit of a repository, so several very large
  ones together can exceed the page's 15 s. The delete then still finishes, but
  the page reports a failure.

## How it is tested

- Hand-checked fixtures (TypeScript, TSX, JavaScript, CommonJS, broken syntax,
  Windows line endings, Unicode): names, kinds and lines match exactly.
- Hostile files with a good file next to each, which must still be parsed; runs
  that exhaust each limit and still finish; forged answers.
- In the real scanner container (CI step 24): hanging, nested and memory-hungry
  files; API, worker and scanner start with the TypeScript package hidden.
- As the real database roles (step 02): 150,000 symbols published and deleted;
  cancel, shutdown and a lost connection while they are written; other users.
- Measured 2026-12-23, scanner container: at most 306 MB (production image) and
  395 MB (development image) of its 512 MB, 28 and 67 of 128 processes. 150,000 symbols on a
  development machine: scanned in 3-7 s, published in 9-15 s, deleted in 4-5 s.
- Mutations in scratch copies: 31 of the parser, the protocol and the limits
  (#45), those of the publish, the grants and the user scoping (#46) and 13 of
  the page (#47) each turned a test red. That is not every guard: nothing
  checked that symbol names stay out of the worker's log, for example. That
  test comes with Phase 4. The condition that lets a cancellation win over a
  publish was mutated again on 2026-12-26, in both places it is used.
- Live: owner-run against real GitHub, reported passed on 2026-12-25: symbols
  of `expressjs/express` matched GitHub, a TypeScript repository showed its
  summary, a larger repository ended cleanly, a cancellation and a repository
  delete worked. The notice on results from before symbols is covered by
  automated tests, not by a live proof.
