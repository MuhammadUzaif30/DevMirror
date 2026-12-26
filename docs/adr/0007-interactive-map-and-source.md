# ADR 0007: The interactive map and its source view

- Status: **Accepted; built** (owner, 2026-12-26: plan). The owner's live proofs are pending.
- Phase: 6 (Milestone 1)
- Builds on ADR 0004 (scanner) and ADR 0006 (relationships).

## How source is read

1. **The GitHub App key stays in the worker.** The API asks the worker for one
   file over a Unix socket, on a volume in memory that only these two share. The
   API mounts it read-only: it can connect, but not replace the socket. No new
   secret, no port, no queue.
2. **The browser sends an analysis ID and a file ID**, the API adds the user's ID
   and sends these three, nothing else. The path, the commit and the repository
   come from the worker's own database.
3. **Checked for every request, in this order**: session, owner gate and user scope
   (API); at most 60 requests per minute and user, and 4 at the same time (worker);
   that the file belongs to a finished run which this user may see (worker, again);
   that GitHub's repository of that name still has the same ID and is public.
   Only then the cache is looked at, or the file is fetched. A renamed, deleted,
   replaced or private repository is "Source unavailable", also for cached files.
4. **The file is fetched at the analyzed commit** with the installation token: each
   part of the path is encoded, no redirect is followed, at most 1 MB and 10 s. The
   last 500 requests of GitHub's hourly limit are left to the analyses.
5. **The cache is memory of the worker**: 20 MB, 15 minutes, by repository, commit
   and path. The browser keeps only the file that is open; opening it again asks
   again. Source is never written to the database, a disk, Redis or a log, and
   its responses are `no-store`.
6. **The stored SHA-256 tells whether it is the analyzed content.** GitHub's
   archives can differ from it (line ends, `export-subst`): then the page says that
   line numbers may be off.
7. If the worker does not answer, the page says so and offers to try again. The
   map does not need it.

## How source is shown

1. **Text nodes only.** No HTML, no link made from what a file says, no syntax
   highlighting yet.
2. **Characters that cannot be seen, or that change the order of others, are written
   out by their code**: controls, zero-width and bidirectional characters, odd
   blanks, private and unassigned ones. The same list is used for names and paths.
   Combining marks are left alone, because many languages need them.
3. Lines end with a line feed only, as in the parser, so its line numbers fit.
4. The link to GitHub has the same commit and lines. There is none for a path with
   `.`, `..`, empty parts or half of a surrogate pair.
5. A file with more than 100,000 lines is not drawn.

## The map

1. **React Flow and dagre** (`@xyflow/react`, `@dagrejs/dagre`; MIT, exact versions,
   no install scripts). They are loaded with the first map only. React Flow's
   attribution link stays.
2. **It starts at the top folders**, or further down while there is nothing but one
   folder to choose.
3. **At most one arrow in each direction between two boxes**, with a count and the
   lowest confidence of its parts: solid is detected, dashed inferred, dotted with
   "?" uncertain. Text stands only on the arrows of the box that is pointed at, or
   else of the selected one.
4. **At most 120 boxes and 300 arrows are drawn**, those with the most connections;
   the page says what is left out. The list shows all that was loaded (500 and
   2,000), and says so if even that is not everything.
5. **The list is a full alternative**: the same boxes and relationships, from the
   same model. Windows narrower than 900 pixels have the list only.
6. What is not known is never an arrow: the number of unresolved references is on
   the box and in the details, by reason.
7. **The address holds folder, file, neighborhood, source file and lines.** Closing
   the source goes back in the history, so that Back does not open it again.
8. Light and dark follow the system, on all pages.

## API additions

- `GET /analysis/:id/source?file=`: the text, with `matches`.
- `/graph` and `/neighbors`: `counts` by confidence, `unresolved` for each node, and
  the links that lead outside of a folder.
- `files?file=` and `routes?file=`: one file only.
- `/relations`: `evidence.fileId`, the file that the lines are in. For a handled
  route that is the file of the route, not of the handler.

## What is left out

- Private repositories, syntax highlighting, search, and choosing another commit or
  branch.
- Browser tests in the repository or CI. The page was tried by hand with a
  headless browser; its behavior is covered by tests without one.
- Routes of routers that are handed over as parameters are still missed (ADR 0006).

## Measured

2026-12-26, a development machine, headless Chromium, production build:

- First map, from opening the address to visible arrows: 0.85-0.87 s for express,
  hono and a result of 5,000 files with 200,000 relations.
- Layout of 500 boxes and 2,000 random arrows: 4.1 s, and 1.1 s with the ranker
  "tight-tree". In the browser, all of them took 8 s to appear and 0.2 s for each
  zoom step. Therefore 120 and 300.
- Source of 1 MB: 1.0 s with 33,000 lines, 2.5 s with 100,000 lines, 15 s with
  500,000 lines. Therefore 100,000.
- JavaScript: 246 kB before (77 kB compressed), now 251 kB (79 kB), and 350 kB
  (118 kB) with the first map.
- Worker while serving source: 72 MB, 115 MB at most, of 1 GB.
