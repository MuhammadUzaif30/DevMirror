# ADR 0008: Understanding a MERN project (flows)

- Status: **Accepted** (owner, 2026-12-27: the plan, and later that day both open
  points of the text rule and the pull request).
- Phase: 6B
- Builds on ADR 0004 (scanner), ADR 0005 (symbols) and ADR 0006 (relationships).

## What it answers

What an unfamiliar MERN project is made of, how a request travels from the page to
the database and back, and what depends on what. It never guesses: what cannot be
followed is a gap with a reason (`FlowGapCode`). The format is in
`docs/contract/README.md`.

## The text rule

Until now the scanner returned names, lines, hashes and paths, but no text of the
source. It may now also return, and nothing else:

1. **Texts that a traced answer or error shows**: string literals of at most 200
   printable characters. What is put in while the app runs is "…". Line breaks
   become blanks. This includes a text that a page shows by itself when a traced
   request fails ("Login failed"), with the same filter and the same limits
   (**confirmed by the owner, 2026-12-27**). Without it, "what the user sees" would
   be empty for a lost connection. What a page says by itself about a success is not
   kept: the result is then "a message", without words.
2. **Names of the fields** that a request or an answer carries. Never their values.
3. **Paths of pages and of routes.**
4. **Names of roles** in a lock ("Needs a login as admin"; **confirmed by the owner,
   2026-12-27**). A compared text counts as a role only if it is compared with a
   field that holds one (`role`, `type`, `userType`, `rank`, `permissions`, …) and is
   one to four plain words of at most 40 characters that do not look like a secret.
   The worker checks the words again; it cannot see what they were compared with.
   The review before the merge made this stricter: a value that is only found with
   the role (`keys[user.role] !== "…"`) and fields that are read directly from
   the request (`req.body.type`, headers, cookies, files) do not count. After a call
   (`JSON.parse(req.headers.user).role`) this is no longer known, and the words are
   only checked by their shape. A name like `isAdmin`
   gives the role "admin", from a fixed list of such names. `isOwner` is not in it:
   it mostly asks whether something belongs to the user.

A text that looks like a secret is dropped, not shortened: known shapes of keys,
tokens and private keys, addresses with a password, addresses of databases,
`password=…` with digits, and long runs of mixed letters and digits
(`scanner/texts.ts`). A filter by shape cannot know every secret. What it misses
could only be a literal that the repository, which is public, already shows to its
own visitors as a message.

Texts are untrusted data: they are checked in the tracer, in the scan process and
again in the worker, stored as data, never written to a log, and shown as plain
text only.

## How the code is followed

1. **The parser process turns each file into a small code form** (`lower.ts`,
   `code.ts`) while it has the syntax tree. TypeScript is loaded nowhere else.
2. **A tracer process follows it** (`tracer.ts`, `trace.ts`) once all files are
   read and the parser has ended. It is an interpreter without any access: the code
   of the repository is data, and nothing of it is ever run. It loads no file,
   opens no connection, and starts nothing (`scanner-boundary.test.ts`).
3. **Values are sets of possibilities.** Both ways of a condition are followed.
   What comes from outside (a request, an answer, a parameter of the address) is a
   named hole. If a value stays unknown, the result is a gap, or alternatives that
   are all shown.
4. **The server first, then each website.** One pass per server registers mounts,
   routers, checks and handlers in their order. For every page the components, hooks
   and contexts are shown, and every handler, effect and callback is started once.
   A request found this way is compared with the routes (`match.ts`), and each
   ending of the route is sent back into the function that waits for it.
   Exactly one route is not enough to call it certain. It has to fit whatever the
   unknown parts are: `/${role}/login` can only _possibly_ mean `/admin/login`, also
   if there is no other route like it. The same is true for an address on another
   machine, for one of several addresses, for a method that is not known, if two
   servers of the repository have the route, and if the beginning is unknown and a
   longer route ends the same way. An unknown beginning before a complete path
   (`${import.meta.env.VITE_API}/admin/login`) counts as this server.
   **A value that is a whole part of an address belongs to the route with a parameter there.**
   `/products/${id}` is `/products/:id`, and `/products/top` beside it is not listed: it would
   be a claim that nobody can find in the code. The order of Express stays: what an earlier
   route answers never reaches a later one. If the code says which word it is (a constant, or a
   choice between two texts), the routes with these words are taken. If only fixed routes fit,
   all of them are `possible`.
   What a setting at the beginning already contains (`VITE_API` = `https://…/api`) is learned
   from all requests of a website with the same setting, if one beginning explains at least two
   addresses and no other one explains as many. It says nothing about another setting: that can
   be another server. A setting that is a whole part further behind (`/api/${VITE_VERSION}/…`)
   can be one of the fixed words. What somebody picks at a `<select>` or a button with a value
   is one of these values, if the code names them. **Known limit:** not if `react-hook-form` reads
   the field.
   **Only what is certain is a fact.** `routeIds` and `flowIds` hold what is certain;
   `possibleRouteIds`, `possibleFlowIds` and `possibleFlows` the rest. A possible route is no
   line of the map, is in no number, in no question of the quiz and in no fact for the AI, and
   has the word "possible" wherever it is shown. **Known limit:**
   nearly always this is a setting, but the analysis does not tell a setting from
   another unknown value there, so `${id}/login` is certain for `/login`, too. The
   port of an address is not compared either: a route that only one of several servers
   has is taken for the one that is meant.
5. **What the code does decides about roles; names come second.**
   A check that cannot be read (a package, a missing file) is shown with the gap
   `check_unknown`. It may have left a user in the request, and whether the route
   needs a login is then "unknown", never "open to everyone".
   **"Needs a login" means that nobody gets through without one.** A route that seems to
   need a login is followed a second time, as somebody without a login: cookies and tokens
   are missing or wrong, a lookup with them finds nothing, and the address of the route is
   known. If some of these requests get a good answer, or the check answers and still goes
   on, the lock is `unknown` with a place: "Some requests get through without a login." If
   that could not be seen, it is `unknown` without a place. The second look changes nothing
   else.
   **"Open to everyone" is checked the same way** if the route sends somebody to another page
   (`res.redirect`), refuses somebody, or a token is wrong. What only somebody with a login
   gets is compared with what a visitor gets. If every visitor is sent away, the route needs a
   login. If that is not certain, the lock is `unknown` without a place: "DevMirror could not
   see whether this needs a login." What somebody types in to log in is no login that they
   already have, so the routes for logging in (also with Passport, like `local` or `google`),
   signing up and leaving stay open. A signature
   that is checked by hand with `crypto.createHmac` counts as a token; one that is opened with
   `createDecipheriv` is `unknown`. A page that sends people away who have no token is the
   same: to a login page it needs a login, to any other page it is `unknown`.
   **Known limits.** Too strict, or "Some requests get through without a login": an own strategy
   of Passport that lets everybody in, a login with Passport that hands over to a second
   function by itself, a captcha that answers 401, a question about cookies (consent) before a
   redirect, and some pages of the login itself: behind one check for the whole app that has a
   list of open addresses, or behind a check for guests that looks at a cookie. Guards of pages
   in the browser are not followed twice, so a guard that a setting turns off still says "needs
   a login". Still "open": work or a check that only crashes without a login (`req.user.id`), a
   form that sends visitors to another page because of a cookie with a name of its own, a check
   that asks for the login inside of another `if` and then sends everybody else away, and work
   that answers with the login page itself, or with a 200 that says no, instead of sending
   people away.
   **Errors of a check or a controller that leave through a wrapper of the project**
   (`asyncHandler`, `catchAsync`) are followed to what the wrapper answers. A status that was
   set before the error counts if Express or an error handler answers. So a login that is
   refused with 500 is still a login, and the role admin is found with any status.
6. **When a page opens.** A request has `sometimes` if something decides whether it leaves that
   has nothing to do with who is logged in (`if (!order.isPaid)`, a part that is only there
   after something has loaded). Only the question whether somebody is logged in does not count:
   a role, somebody's own page, a chosen user or "nobody is logged in" does. Two parts of a page that ask a library the same question count
   once, because the library sends it once. What a click starts stays a click, also in the
   callback of the browser (`navigator.geolocation`).
   **Known limits.** Not listed: that a list is loaded again after something was changed
   (`refetch()`, tags of RTK Query), a request that leaves again because a filter was ticked,
   and a button without `type` that also sends its form. A request
   that gets no answer at all is not pointed out. A page for guests only says "Open to
   everyone". A value named exactly `user` or `token` in a condition counts as the question
   whether somebody is logged in, also if it means something else.
7. **What the user sees after a failure.** A mutation of RTK Query without `unwrap()` gives an
   answer without `data`, so `data.name` is an error and no success message appears. What a
   timer does after a request of its own belongs to that request. `react-toastify` shows
   nothing for an error object, a list or a missing text, and `react-hot-toast` has no `toast.info`.
   **Every start is followed back to the screen.** A page that does something else with the answer
   than the first one has its own entry (`otherScreens`). If that could not be followed (a limit,
   or a result from before `scan-8`), DevMirror says so, on the page and to the AI.
   **What somebody sees is only told if it surely happens.** Otherwise it is left out, and
   DevMirror "could not see" it. Checks with projects of strangers have shown that half of the
   sentences with "could" were wrong, and some with "the page does not tell the user". So:
   - A message or another page that only sometimes comes is not told. A value that may be no text
     is no sure message of a package.
   - "The page does not tell the user" is only said if the page surely goes on: not if showing it
     again can end with an error, and not if it sends a request by itself each time it is shown.
   - While a page loads, a new text is a message only if it is about an error. It can be a title.
   - It is not said either if something got to work after the failure that nobody can look into: a
     function of an unknown package, an element of the page that the code changes itself, or a part
     of a package that is given something new, such as `<Snackbar open={…} message={…} />`, or a class, a style or `hidden`
     that changes: words can be there and only become visible. After a success, "Nothing visible
     happens" follows the same rule.
   - If two buttons of a page do different things with an answer, the Overview does not say what
     the page does. "Request flow" shows each of them.
   - A name that nobody makes is an error only if nobody can have made it: `global.io = …` in any
     file, all of `global` in other hands, or a package that makes names count as made.
   - A page that is only shown if a condition holds "needs a login" only if the condition asks for
     a login that the browser keeps. State that is called `user` can also still be loading: then
     DevMirror could not see it. Waiting alone (`authReady`) is no login. At `/` visitors often
     get another page, so nothing is said there either. `!token ? <Login /> : <Cart />` is not open
     to everyone: what is found there is only for visitors.
   - A message of a package only appears if its container (`<ToastContainer />`, `<Toaster />`) is
     on the page, or on the next page that the app goes to. Objects and lists are no message.
   - `response.json()` fails if the server sends only text. An `Error` has no message in JSON.
   - What a page does with the answer of _another_ request is told at that request only. If
     `Promise.all` waits for both, it belongs to both.
   - If the page breaks with an answer, or nobody knows the status of the answer, DevMirror
     "could not see" it.
   - A page that reads something kept by the browser without asking if it is there may need a
     login: that is "could not see", not "open to everyone".
     **Known limits.** Not listed: a request that the body of a component sends while it is shown,
     messages of a mail service, and an error of Mongoose for a whole object as an ID.
     **What a check has refused is not refused again.** If `express-validator`, zod, joi, yup or a
     question of the project itself has refused a request, a later answer for the same reason is not
     listed. Only what surely follows counts: `notEmpty()` lets `false` and 0 through, so for a field
     like `isAdmin` or `price` the later question stays. A name that nobody makes, or one of a `try`
     that its `catch` asks for, is an error. What nothing puts into a request (`req.student`) is empty.
8. **`populate()` reads the other model**, the one that the schema names with `ref`. It is
   shown as "only sometimes", because without any ID nothing is read.
9. **Knowledge of packages is a list** (`packages.ts`, `kits.ts`, `builtins.ts`):
   Express, Mongoose, React, React Router, axios, React Query and some others.
   There is no rule for a single repository.

## Limits

- Tracing has 45 s (`DEVMIRROR_SCAN_MAX_TRACE_MS`), 288 MB of heap, and 30 MB of code.
  A large project that reaches one of these limits still shows its pages, routes and requests, and says that it was too large to follow everything: looking for requests stops after half of the time and keeps the last complete round, and a tracer whose memory is nearly full writes down what it has instead of ending without a result.
  If there was no time to read the files, for example right after the computer has started, the project says so, and never that it has no pages and no routes.
  If the tracer dies or is stopped, the scan keeps everything else and the project
  is `partial` with the reason. A run never fails because of it.
- `FACT_LIMITS` in `factcheck.ts`: 400 pages, 1,500 routes, 1,500 flows, 300 models,
  5,000 roles, 40,000 uses, 120 steps and 40 endings for a route, 200 kB for one
  fact, 16 MB for all. What is cut is named, with the real total.
- **The worker trusts none of it.** `FactCollector` accepts only known fields and
  codes, files of this scan with lines that exist, keys that were listed before,
  and texts that pass the text rule. One wrong row refuses the whole answer.

## Storage

- `insights` (one row for each result), `insight_items` (pages, routes, flows, …) and
  `symbol_uses`. The JSON names files by path and other items by key, never by an ID
  of the database, and is read only together with its run. Every ID is a foreign key
  together with the run, so nothing can lead into another run.
- Written in the transaction that publishes the run, deleted by the worker in steps.
- Engine version `scan-10`. New since `scan-9`: answers that never come because the page has
  asked first ("This page always sends what the server asks for here"), `res.cookie(…).json(…)`,
  logins that redux-persist or zustand's `persist` keeps, `PrivateRoute` with `render`, `connect`
  and `withRouter` of older apps, menus with many items, steps of a form, files that are read
  before `onload` is set, and large projects that keep their finished part. `npm run measure`
  counts all of this for 69 public projects.
- `scan-9`, new since `scan-8`: names made with `global`, pages that wait for a
  login, and messages in parts that nobody can look into. New since `scan-7`: every start is followed to its screen, what a
  check has refused is not refused again, and a sentence without "could" only for what surely
  happens. New since `scan-6`: the rule for values in an address, errors
  through a wrapper, `sometimes` of a start, `populate()`, and `App` is no shared part unless
  it sends a request itself. "Analyze again" gives the new results. Results
  from before `scan-4` have no flows. Older results stay readable; for flows they answer
  `409 FLOWS_NOT_SUPPORTED`.
- Sentences are made by the API from templates (`flows/words.ts`). No AI, and
  nothing of them is stored.

## Personalizations

One row for each user and repository, at most 1,000 items, 2,000 characters for a
note and 1 MB in all. Every save names the version it is based on, so two tabs
cannot overwrite each other. The worker has no right on the table. The rows go with
the repository.

## Left out

- Servers other than Express (JavaScript or TypeScript), and websites other than
  React with React Router. They are named, and the folder map works as before.
- GraphQL, WebSocket messages, class components with state, Redux and similar
  stores, and code that is loaded by a name made up at runtime: gaps, or not listed.
- Loose ends are only ever "possible".
