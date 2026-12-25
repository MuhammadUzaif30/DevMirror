# ADR 0006: Imports, calls and routes as a graph

- Status: **Accepted; being built** (owner, 2026-12-25: plan)
- Phases: 4 and 5
- Builds on ADR 0004 (scanner) and ADR 0005 (symbols).

This part covers what the parser reports about one file. Resolving it across
files, storing it and showing it follow with their pull requests.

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
