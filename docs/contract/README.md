# Flow format (Phase 6B)

What the API answers about a MERN project, for the UI. The types are in
`packages/shared/src/flows.d.ts`; every field is explained there. This page says
how they fit together.

| File                                             | What it shows                                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| [`thumbify.sample.json`](./thumbify.sample.json) | React, Express and Mongoose in TypeScript                                                                                       |
| [`medislot.sample.json`](./medislot.sample.json) | Two frontends, services, roles, React Query                                                                                     |
| [`projects.sample.json`](./projects.sample.json) | The list of projects: with a text by an AI, without one, and one that is not finished                                           |
| [`states.sample.json`](./states.sample.json)     | Every other state: a gap, a Java backend, an unsupported project, a large project, an empty result, an analysis that is too old |

The samples were traced by hand from the real code, at the commit in their
`commitSha`. They are the expected answers for the analysis. Ids of files and
analyses are made up; paths and lines are real. `states.sample.json` shows only
excerpts, and its large project is Thumbify with lists cut short on purpose.
[`explanations.sample.json`](./explanations.sample.json) belongs to the Thumbify sample
and holds texts that an AI wrote in a test; see [Explanations](#explanations).

## Endpoints

All of them need a login and only answer for analyses of the user. The first
part is `/api/v1/analysis/:id`.

| Request                                      | Answer                | In the samples |
| -------------------------------------------- | --------------------- | -------------- |
| `GET /overview`                              | `ProjectOverview`     | `overview`     |
| `GET /flows/:flowId`                         | `FlowDetail`          | `flows[id]`    |
| `GET /loose-ends`                            | `LooseEndsResponse`   | `looseEnds`    |
| `GET /start-here`                            | `StartHereResponse`   | `startHere`    |
| `GET /change-check?file=:fileId&symbol=name` | `ChangeCheckResponse` | `changeCheck`  |

`symbol` is optional: without it the whole file is meant. For a method like
`Mailer.send` the class is checked, and `target.symbol` says so. Errors:
`400 INVALID_CHANGE_QUERY`, and 404 for a file, a flow or a name that the analysis
does not have.

Personalization belongs to a user and a repository, not to one analysis:

| Request                                                   | Body                     | Answer                    |
| --------------------------------------------------------- | ------------------------ | ------------------------- |
| `GET /api/v1/repositories/:id/personalization?analysis=…` |                          | `PersonalizationResponse` |
| `PUT /api/v1/repositories/:id/personalization?analysis=…` | `PersonalizationRequest` | `PersonalizationResponse` |

`PUT` replaces the whole list and needs the CSRF header, like every other change.
Send back the `version` you received. If somebody saved in between (another tab),
the answer is `409 PERSONALIZATION_CHANGED`: load again and repeat the change. An
item is found by `path` and `role`, so it survives a new analysis; `missing` says
that the analysis in the query has no such item. Missing items are kept.
The empty `path` with a role is everything with this role: a whole territory of the
map. It is never `missing`.

A page that goes away while a save has no answer yet can send its last change all the
same: with the same `version`, and with `previous`, the list that the first save sent. It
is taken if nothing was saved since `version`, or only `previous`. Anything else is a
change of somebody else, and the answer is `409` as always.

An item has exactly the seven fields of `PersonalItem`. At most 1,000 items, 2,000
characters for a note (plain text; line breaks and tabs are fine), one megabyte for
all of it; positions from -1,000,000 to 1,000,000, sizes from 1 to 10,000. Anything
else is `400 INVALID_PERSONALIZATION`. `version` is 0 until the first save.

An analysis made before Phase 6B answers `409 FLOWS_NOT_SUPPORTED`.

## States

`overview.state` decides what the page shows:

- `ready`: everything is filled in.
- `partial`: filled in, but something is left out. Show `reasons`. Examples are a
  Java backend, where every flow stops at the server, and a project that is larger
  than the limits. `limits` then lists what was cut, with the real total.
- `unsupported`: nothing to trace, for example Next.js. Show `sentence` and
  `reasons`. The folder map keeps working.
- `empty`: no JavaScript or TypeScript at all.

## A flow

A flow is one request in the code, together with all the ways to start it.

```
starts[0].steps → request → targets[0].steps → targets[0].endings[n] → its screen
```

- **`starts`**: the pages or shared parts, what the user does (`trigger`), and the
  functions up to the request. A flow without starts has the gap `start_unknown`.
  `sometimes` says that a page does not send it every time it opens.
- **`targets`**: usually one, with `certainty: "certain"`. If the address depends on
  a value, every possible route is listed as `possible`. A single target can be
  `possible`, too: the address does not surely lead there. Never show the first one
  as if it were the answer, and never count or draw it without the word "possible".
  In the overview, `routeIds` and `flowIds` hold only what is certain;
  `possibleRouteIds` and `possibleFlowIds` hold the rest. A target without a route has a `gap`.
- **`steps`**: in the order in which they run. `depth` says how deep a call is
  nested, `sometimes` that it only runs in some cases.
- **`endings`**: every answer the server can give, and at the end always one of the
  kind `no_answer` for a server that cannot be reached. `stepIds` says which steps
  can lead there, `screen` what the user then sees. `screen` describes the page of
  the first start.
- **`otherScreens`**: the other starts (`startIds`) whose page does something else with the
  answer. `screens` has one entry for each of `endings`, in the same order. A start that is not
  in any entry does the same as the first one. Show the screen of the page that is open.
- **`groups`**: the Simple view. The same steps in at most seven boxes, in order.
  The Detailed view is `starts[n].steps`, `request`, `steps` and `endings`.

`step.ifItFails` is null for a step that does nothing that can fail on its own. If it
is set, `endingIds` leads to the endings.

## What the texts mean

Show `sentence` wherever there is one. The sentences are built from templates; none
is written by an AI. For gaps, always show `sentence`: new codes can be added.

`…` in a path or a message stands for a part that is only known when the app runs.
`messages` with more than one entry means "one of these", and `otherMessages` that
there can be others.

All texts from the repository are plain text. Never put them into the page as HTML.

## What is left out on purpose

- General setup on the server that is the same for every request (security headers,
  CORS, reading JSON, logging, sessions) is not a step, and neither are its errors.
  Checks that decide about a request, such as a rate limit, are steps.
- Validation, date and text functions, and helpers that only send the answer are
  not steps.
- `fields` holds names, never values.

## Loose ends, start here, change check

- Loose ends are always `possible`. Webhooks, health checks and the text at `/` are
  never listed as routes without a request.
- Start here names at most five files. `rule` explains how they were picked.
- The change check says what _could_ be affected, nearest first. `distance` 1 uses
  the changed code directly. For a flow, 0 means that the changed code is a part of
  it. `untraced` always comes with a sentence; show it below the lists. `possibleFlows`
  are requests that only possibly go there: they are in no number.

## The list of projects

`GET /api/v1/analysis` (and `GET /api/v1/analysis/:id`) has `project` for every
finished analysis: the numbers of pages, routes and models, the traced `sentence`, and
`about`, one or two sentences by an AI. Show `about` with its mark if it is there, else
`sentence`. `project` is null while an analysis is not finished, and for results from
before Phase 6B. `pages` is the number of pages that the Overview draws, for all websites
together: a page with several addresses counts once, and shared parts are not pages.
`summary.flows.pages` counts addresses, so do not use it for this. The numbers of routes
and models are the real ones, also if a limit left something out.
`summary` is shortened to null in the sample; it is as before.

## Explanations

Plain words about what things are for. The types are in
`packages/shared/src/explanations.d.ts`, an example is in
[`explanations.sample.json`](./explanations.sample.json).

These texts are extra. They never change a traced fact, and any of them can be
missing: then show the facts alone, as before. `writtenBy: "ai"` must always be
visible next to the text.

| List       | Belongs to                           | Found by                                             |
| ---------- | ------------------------------------ | ---------------------------------------------------- |
| `purposes` | a page, a route, a file with a role  | `role` and `path`, and `name` if it is set           |
| `pages`    | the name of a page                   | `pageId`                                             |
| `routes`   | the name of a route                  | `path`: "METHOD /path"                               |
| `actions`  | one way to start a request           | `flowId` and `startId` (null: every way to start it) |
| `steps`    | a step, in every flow that passes it | `path`, `line` and `name`                            |

- The AI never writes about login, permissions, roles, whether a payment succeeded,
  or security. Show these from the facts (`lock`, `checks`, `endings`). Plain
  code looks for such texts, and for some that a fact contradicts, and drops them
  before they are saved. It finds words, not every way to say something. The names of pages and routes may say "Log in".
- `about` says in one or two sentences what the whole project is for. Null: not written
  (yet).
- All texts are plain text. Never put them into the page as HTML.

| Request                                         | Answer                                        |
| ----------------------------------------------- | --------------------------------------------- |
| `GET /api/v1/analysis/:id/explanations`         | `ExplanationsResponse`, or 304 without a body |
| `POST /api/v1/analysis/:id/explanations/cancel` | 202 `{ id }`, or `409 EXPLANATIONS_FINISHED`  |

Nobody has to start it: the texts are written by themselves after an analysis, if AI is
on. A project that was analyzed before AI was turned on gets them after somebody opened it:
this request, made when the page opens, is the wish for them, and the answer is `waiting`.
So do not ask it for projects that nobody opened, for example from the list. `state` says how far it is. Always show `sentence`, because new states can be added.
`states` in the sample has one answer for each:

| `state`                  | Meaning                                                                                    | Ask again    |
| ------------------------ | ------------------------------------------------------------------------------------------ | ------------ |
| `off`                    | AI is turned off, and there are no texts                                                   | no           |
| `none`                   | No texts for this analysis, for example because there is a newer one                       | every minute |
| `waiting`                | In the line, the newest analysis first                                                     | every minute |
| `waiting_until_tomorrow` | The requests of today are used up, for everybody or for this user. `continuesAt` says when | every minute |
| `running`                | Being written. `progress` says how many parts are done; null until they are counted        | every 10 s   |
| `ready`                  | All texts are there                                                                        | no           |
| `partial`                | Finished, but some texts are missing                                                       | no           |
| `failed`                 | Finished without any text                                                                  | no           |
| `cancelled`              | The user stopped it. What was written stays                                                | no           |

- Texts arrive part by part, the project and its pages first. Show what is there in every
  state: only `off`, `none` and `failed` never have texts. `waiting` can have some after a
  restart, or while the AI is left alone for a few hours; `sentence` says so.
- Asking again is cheap: keep the `ETag` of the last answer and send it as
  `If-None-Match`. 304 has no body and means that nothing is new. The browser does not do
  this by itself here, because it may not store these answers (`no-store`).
- `reports` says which texts this user called wrong. They are still in the lists: do not show
  them, show the facts. A report without any text in this answer is left out.

"This is wrong", with the CSRF header and a JSON body like every change:

| Request                                                | Body                       | Answer                                                  |
| ------------------------------------------------------ | -------------------------- | ------------------------------------------------------- |
| `POST /api/v1/analysis/:id/explanations/reports`       | `{ texts }`: 1 to 50 texts | 201 `TextReport`. The same texts again: the same report |
| `PUT /api/v1/analysis/:id/explanations/reports/:id`    | `{ note }`: 500 characters | 200 `{ id }`. Null or only spaces: no note              |
| `DELETE /api/v1/analysis/:id/explanations/reports/:id` | `{}`                       | 200 `{ id }`. Undo                                      |

A text is sent as it was answered, with its `kind`. `409 TEXT_UNKNOWN`: this is no text of
this analysis (any more). `409 REPORTS_FULL`: there are 500 already. `400 INVALID_REPORT`:
anything else than described here. `404`: no such report of this user.

- Cancel needs the CSRF header and the body `{}`, like cancelling an analysis. It stops
  only the texts. A new analysis of the repository starts the rest again.

## Changes to the format

Later changes only add fields, codes or files. They are listed here.

- 2026-12-27: first version.
- 2026-12-27: the format is the same, but the samples had mistakes that the
  analysis found: fields of `document.save()`, field errors next to their inputs, a
  few ranges of lines, three more ways to start a flow, two file roles in Thumbify
  (`navlinks.ts` is not used by anything) and the place of three messages.
- 2026-12-27: the API exists. This page named the wrong addresses before: all of
  them start with `/api/v1/analysis` and `/api/v1/repositories`. New:
  `summary.flows` of an analysis says in short what was found; it is missing for
  older analyses. `ChangeCheckResponse.target.symbol` can be the class of a method.
- 2026-12-27: `lock.login` is `unknown` if a check could not be read. More than one
  target is `possible` if a changing part of an address can also be the name of
  another route. A screen `sentence` says the same thing once only; `effects` still
  has every place. In the MediSlot sample, three endings of the image upload name
  only `parseForm`, which is what failed. Saved positions and sizes have two decimals.
- 2026-12-27: a single target is `possible` if the address only _can_ lead there:
  `/${role}/login` with one route like it, or a request to a server with another
  name (`https://api.example.com/...`) that has the path of a route. It was `certain`
  before. The same is true if the method is not known, or if two servers have the
  route. If the beginning of the address is unknown, the routes that end like it are
  listed. More than eight are not: seven, and one target with the gap `limit_reached`.
- 2026-12-27: the sentence of a `possible` target is "The server can receive it at …",
  and start here counts only requests that are certain. In the MediSlot sample this
  changes four sentences and two numbers.
- 2026-12-29: new are the types and a sample of the explanations. Nothing else changed,
  and there is no address for them yet.
- 2026-12-29: `GET /explanations` and its cancel exist. New in `ExplanationsResponse`:
  `about`, `progress` and the state `cancelled`; samples of all nine states. New in the
  list of analyses: `project` (`projects.sample.json`). The empty `path` of a
  personalization is a whole territory.
- 2026-12-29: `project.pages` is the number that the Overview draws (it counted addresses
  before; the sample has the new numbers). Opening a project from before AI was turned on
  is the wish for its texts. The format is the same.
- 2026-12-31: `PersonalizationRequest.previous` is new and optional, for a page that goes
  away while a save has no answer yet. Requests without it work as before.
- 2027-01-01: new in `ExplanationsResponse`: `reports`, and the three requests for "This is
  wrong". `about` in the list of analyses is null if the user called it wrong.
- 2027-01-01 (engine version `scan-7`): new are `possibleRouteIds`, `possibleFlowIds`,
  `possibleFlows` and `sometimes` of a start. `routeIds` and `flowIds` no longer hold
  routes that are only `possible`. A value that is a whole part of an address belongs to
  the route with a parameter there, and not to the fixed names beside it. In the MediSlot
  sample, two requests go to one of two routes: they are in no number any more, so the
  change check counts two flows instead of three.
- 2027-01-01 (engine version `scan-8`): new is `otherScreens` of a target. A message or another
  page is only told if it surely comes. Otherwise the screen has a `gap`. Older results can still
  have effects that are not `certain`: show them with "could", never like a fact. Their sentence
  reads "The user could see “…”" and no longer "… or another message", because it can also be
  that nothing appears.
