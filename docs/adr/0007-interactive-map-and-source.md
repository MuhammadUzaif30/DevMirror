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
   no install scripts). Dagre only orders the files within an area; the page places
   everything else itself. They are loaded with the first map only. React Flow's
   attribution link stays.
2. **It starts at the top folders**, or further down while there is nothing but one
   folder to choose.
3. **At most one arrow in each direction between two boxes**, with a count and the
   lowest confidence of its parts: solid is detected, dashed inferred, dotted with
   "?" uncertain. An arrow between two areas is drawn as one thread for each of its
   parts if these start or end at one box, or are three at most, and only if they are
   known completely.
   Text stands only at the arrows of the box that is pointed at, or else of the
   selected one.
4. **At most 120 boxes and 300 arrows are drawn**, those with the most connections;
   the page says what is left out, also of what lies outside of the folder. The list shows all that was loaded (500 and
   2,000), and says so if even that is not everything.
5. **The list is a full alternative**: the same boxes and relationships of the
   folder, from the same model. What the map draws within its areas is in the list
   of that folder. Windows narrower than 900 pixels have the list only.
6. What is not known is never an arrow: the number of unresolved references is under
   the name of an area, on the card next to a box that is pointed at, in the list, and
   in the details by reason. Where an answer is cut off, the page says so, and its
   numbers say "at least".
7. **The address holds folder, file, neighborhood, source file, lines and whether
   the reach of a change is shown.** Closing
   the source goes back in the history, so that Back does not open it again.
8. The pages after signing in are always dark (owner, 2026-12-27). Before that, light
   and dark followed the system.

## The look of the map

Added 2026-12-26 ("Constellation", chosen by the owner from drafts in Figma). The
answers of the API are the same as before; there is no new dependency.

1. **A folder is an area with its files in it**, if the result has at most 500 files or
   for the up to six most connected folders. This takes `/graph?level=file` or
   `/graph?within=` for them; without these answers the map is drawn without contents.
2. **A color stands for a folder at the top**, the same everywhere, and means nothing
   else. There are eight; with more folders they repeat, and the names tell. A larger
   file has more relationships. Filled is code that DevMirror looks into, an open ring
   is any other file.
3. **A selected file opens in its place**: a ring of what it defines, longer for more
   lines, and the calls within the file. For screen readers the ring is a picture, its
   contents are in the details.
4. **"See what a change reaches" follows imports backwards**, nothing else, from
   `/graph?level=file` of the whole repository. Above 500 files it is made of the
   neighbors up to 5 steps away and says "at least".
5. **The places depend on the contents only**: the same result always looks the same,
   and a filter moves nothing.
6. Motion shows what belongs together: the map comes in once, a file opens in half a
   second, a reach goes from step to step (at most 80 lines). With "reduce motion"
   nothing travels; things only fade.
7. Panels for the tree and the folder are closed at first, next to the map; the list
   has them open.

## API additions

- `GET /analysis/:id/source?file=`: the text, with `matches`.
- `/graph` and `/neighbors`: `counts` by confidence, `unresolved` for each node, and
  the links that lead outside of a folder.
- `files?file=` and `routes?file=`: one file only.
- `/relations`: `evidence.fileId`, the file that the lines are in. For a handled
  route that is the file of the route, not of the handler.

## What is left out

- Private repositories, syntax highlighting, search in the source, and choosing another
  commit or branch. A file is found by its path, among the files that the page loads.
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

2026-12-26, after the map was drawn again. The same machine for both versions, Chrome
with a graphics card, production build, answers from a stand-in for the API; 120 boxes
and 300 arrows, made up. Frames of 16.7 ms are smooth.

| At the limit                       | Before           | Now              |
| ---------------------------------- | ---------------- | ---------------- |
| First box                          | 1.2 s            | 0.7 s            |
| Pointing at boxes, median and 95 % | 33 ms, 233 ms    | 17 ms, 50 ms     |
| Moving the map                     | 17 ms, 33 ms     | 17 ms, 50 ms     |
| Selecting a file, longest frame    | 633 ms, then 433 | 233 ms, then 167 |
| Reach of a change, longest frame   | did not exist    | 700 ms, once     |

- `expressjs/express` had 14 boxes and 6 arrows at the top and now has 120 and 155: it
  appears after 0.5 s and moves at 17 ms for each frame. The first time that something
  is pointed at, the graphics card needs up to 0.4 s.
- With the laptop on battery, the same steps take 33 ms for each frame, up to 67 ms at
  the limit while the map is moved (before: 17 and 33 ms).
- JavaScript: 256 kB (81 kB compressed), and 422 kB (143 kB) more with the first map.
