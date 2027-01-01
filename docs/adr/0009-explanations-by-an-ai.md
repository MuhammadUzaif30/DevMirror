# ADR 0009: Explanations by an AI

- Status: **Accepted** (owner, 2026-12-29), with the job that writes the texts and its
  address in the API. It is built and **off by default**. The owner uses it with
  a few test students since 2027-01-01, although no version has met the goal.
- Builds on ADR 0003 (database roles), ADR 0007 (map and source) and ADR 0008 (flows).

## What it is for

The facts say what a project does, not what it is for: "MyGeneration" is the page "My
thumbnails". An AI may write these words. It never changes a traced fact, its texts
are always marked, and without it everything works as before.

## Decisions

1. **Only the worker has the key**, as an optional secret file (`compose.ai.yaml`).
   Without the file, or without `DEVMIRROR_AI=on`, nothing is sent anywhere. The worker
   writes into `ai_status` whether AI is on, because the API cannot know it.
2. **One small interface** (`provider.ts`) with one adapter (`gemini.ts`): plain fetch,
   one constant address, no redirects, limits for time and size, no tools, and the
   provider is told to store nothing. The model is a setting. An error is a code, never
   the provider's words. No test can reach the real address (`tests/no-real-ai.ts`).
3. **The answer is untrusted**, because a stranger's code was a part of the question.
   `answer.ts` takes only IDs that were asked for, and plain sentences of a limited
   length. Then the plain check (`plain-check.ts`) drops whatever speaks about login,
   permissions, roles, payment or security, and what the facts contradict. There is no
   second AI that checks the first: that was tried with real answers on 2027-01-01, found
   none of 10 bad texts and dropped 1 of 62 right ones, and was left out.
4. **Every request is counted before it is sent** (`limits.ts`, table `ai_requests`).
   One number for the whole app and day (18), one for a minute (5). Requests that were
   refused or failed count, because the provider counts them. If the provider says that
   the day is over, or that something would cost money, nothing more is sent that day.
   The day starts at midnight in California, like the provider's. The table knows no
   user, so deleting something gives nothing back.
5. **Texts belong to a commit**: `explanations` is unique for repository, commit, engine
   version, version of the instructions, and model. A new analysis of the same commit
   finds them again. Every group of texts is saved as soon as it is checked and is
   never asked for twice.
6. **One line, the newest analysis first.** One that is begun is finished before a newer
   one starts. But after as many requests as the app has in one day (18), a project goes
   behind all that had fewer turns, so nobody waits longer than one day for a project that
   gets no answers. The database counts the requests, also over restarts. When the day is
   used up, everybody waits until the next day. A user gets five explained analyses a day; the sixth waits,
   and others go on. One counts when its first texts are saved. The API says "waiting until tomorrow" and when.
7. **A claim is a number**, as for analyses: a worker that lost its explanation, or whose
   repository is being deleted, can write nothing. It gives a sign of life every five
   seconds, also while it waits; after 5 minutes without one another worker goes on.
   Three bad starts end it; what is saved stays. It gets a new chance when the user
   analyzes the repository again, on another day.
8. **It starts by itself, after the analysis and never in its way.** A round every five
   seconds gives new finished analyses of public repositories their place in the line
   (`dispatcher.ts`). **Projects from before AI was turned on get no texts by themselves**:
   they would use up the requests of many days for nobody. Reading their explanations,
   which the page does when somebody opens the project, is the wish for them
   (`repositories.texts_wanted_at`). The same is true after a change of the instructions or
   the model: the old texts stay, and new ones come after somebody opened the project. The queue `ai` has its own BullMQ worker, and only exists if AI
   is on. A job carries nothing: the database decides whose turn it is.
9. **The plan is the same for the same facts** (`plan.ts`): the project in one or two
   sentences, pages and actions, the parts of the server, then the steps of the five most
   important requests (the longest ones, each to another route). A group has at most 60
   items and about 95 kB of code, and a project at most 12 groups. A saved group is
   recognized by a hash of what it was asked about, so a restart asks for nothing twice.
10. **The code is read from GitHub at the analyzed commit**, file by file, with the App's
    token, into memory only. Before every request to the AI, GitHub is asked whether the
    repository is still the same and public. A file whose content is not the analyzed one,
    and files that exist to hold secrets, are left out. Secrets and email addresses are
    removed from code and facts (`code-text.ts`).
11. **The instructions are files with a version** (`instructions/`), chosen by a setting.
    Better instructions are new files. The old texts are shown until the new ones are
    finished. `v4` is word for word what the final test uses; `v4.project.txt`, for the
    sentence about the project, was **not** a part of that test.
    The goal is at most 3 of 100 shown texts wrong or misleading, and none about a page or a
    button. **No version has met it yet**: `v4` had 11 of 300, `v5` 10 of 71 in one project.
    `v6` just missed it: 3 of 92 were misleading, 0 wrong, and 2 of the 3 were about a page
    or a button. It is clearly the best one, so it is the default (owner, 2027-01-01).
    From `v6` on, the AI may name the password as something people type in. The plain
    check allows only sentences of one known shape for it, for texts of every version.
12. **What happens when it goes wrong:** the AI is busy: pauses of 1, 2, 4, 8 and then 15
    minutes. After two busy answers in a row, or one bad or missing one, the next group gets
    its turn. A group that failed three times is asked in two halves, each with its own
    code. A half that fails three times is left out, and the project ends as `partial`. The
    failures are counted in the database, so a group costs nine requests at most, whatever
    restarts. A project with two refused questions uses up a start and others get their turn;
    only if the questions of two projects are refused, everybody waits six hours, and the
    log says to check the key and the model.
13. **Nothing stays open for ever.** Every round ends what was cancelled, what lost its
    third worker, and what was replaced by a newer commit or by other instructions.
14. **The user can stop it** (`POST …/explanations/cancel`). What is written stays.
15. **"This is wrong" hides a text for one user** (`text_reports`, `reports.ts`). The browser
    sends the text that it shows. The API looks for it in the saved texts of that user's
    analysis and keeps its own copy, with the version of the instructions and the model: only
    the note is free text. A report is about words, not about a place: the same words about the
    same thing stay hidden, also after a new analysis, and another text is shown. The answer
    still has the hidden texts, so Undo needs no request to come back. At most 500 reports for
    a repository.
16. **Reports are private.** They belong to the account that is logged in: whoever uses the
    owner's open session (a student at the owner's computer) reports as the owner. The owner's
    command in the terminal (`npm run reports`) lists only those of the owner's own account.
    To collect those of other people, they would have to be asked and told first. Whatever it
    prints has no control characters: notes, names and texts come from strangers.

## Rights

The API may read `explanations`, `explanation_groups` and `ai_status`, and set
`explanations.cancel_requested_at` and `repositories.texts_wanted_at`, always with the
user's ID. The worker may read
`insights` now, because it explains them. The API cannot see `ai_requests`. The worker cannot delete any of them, and
cannot change when a request was made, or whose texts they are. In `text_reports` the API may
add and delete rows and change the note, nothing else; the worker has no access. Rows go with their repository (foreign key on
owner and repository together).

## Known limits

- The plain check does not see whether a text is right. It was written with the mistakes
  of the first test in view, so only new texts show what it is worth.
- The plain check knows English words. It drops texts in other alphabets, but not every
  other way to say a forbidden thing.
- The sentences that may name a password are few. A good text in another shape is
  dropped, and the page shows the facts.
- Texts of a commit that was replaced by a newer analysis are not written any more. What
  is there stays with the old analysis until the repository is deleted.
- If the worker dies between the answer and saving it, that request is lost and the
  group is asked for again.
- Shared parts, and files with the role `other`, get no text: the tested instructions do
  not know them.
- The newest goes first: while new analyses keep coming, an old one can wait for days.
- One worker writes one project at a time. While the AI is busy for one, the others wait
  through its pauses, but not longer than its turn.
- The redaction finds secrets that look like secrets. Code of public repositories is
  public already; this only keeps us from passing on what somebody published by mistake.
- The limits hold for this app. Other programs with the same key use up the same day.
