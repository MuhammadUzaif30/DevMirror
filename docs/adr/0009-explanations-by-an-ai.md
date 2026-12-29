# ADR 0009: Explanations by an AI

- Status: **Accepted** (owner, 2026-12-29), with the job that writes the texts and its
  address in the API. It is built and **stays turned off** until the final test of the
  model is judged and the owner approves the texts.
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
   second AI that checks the first.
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
6. **One line, oldest first.** When the day is used up, everybody waits until the next
   day, and the order stays. A user gets five explained analyses a day; the sixth waits,
   and others go on. One counts when its first texts are saved. The API says "waiting until tomorrow" and when.
7. **A claim is a number**, as for analyses: a worker that lost its explanation, or whose
   repository is being deleted, can write nothing. It gives a sign of life every five
   seconds, also while it waits; after 5 minutes without one another worker goes on.
   Three bad starts end it; what is saved stays. It gets a new chance when the user
   analyzes the repository again, on another day.
8. **It starts by itself, after the analysis and never in its way.** A round every five
   seconds gives the latest finished analysis of every public repository its place in the
   line (`dispatcher.ts`). The queue `ai` has its own BullMQ worker, and only exists if AI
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
12. **What happens when it goes wrong:** the AI is busy: pauses of 1, 2, 4, 8 and then 15
    minutes, until the day is used up. A bad or missing answer: the other groups come
    first, then up to three tries for a group and six for a start, then again after six
    hours, three starts in all; so one project never costs the others more than about one
    day. A project with two refused questions uses up a start and others get their turn;
    only if the questions of two projects are refused, everybody waits six hours, and the
    log says to check the key and the model.
13. **Nothing stays open for ever.** Every round ends what was cancelled, what lost its
    third worker, and what was replaced by a newer commit or by other instructions.
14. **The user can stop it** (`POST …/explanations/cancel`). What is written stays.

## Rights

The API may read `explanations`, `explanation_groups` and `ai_status`, and set
`explanations.cancel_requested_at`, always with the user's ID. The worker may read
`insights` now, because it explains them. The API cannot see `ai_requests`. The worker cannot delete any of them, and
cannot change when a request was made, or whose texts they are. Rows go with their repository (foreign key on
owner and repository together).

## Known limits

- The plain check does not see whether a text is right. It was written with the mistakes
  of the first test in view, so only new texts show what it is worth.
- The plain check knows English words. It drops texts in other alphabets, but not every
  other way to say a forbidden thing.
- Texts of a commit that was replaced by a newer analysis are not written any more. What
  is there stays with the old analysis until the repository is deleted.
- If the worker dies between the answer and saving it, that request is lost and the
  group is asked for again.
- Shared parts, and files with the role `other`, get no text: the tested instructions do
  not know them.
- When AI is turned on, the latest analysis of every project that is already there gets its
  turn as well, the oldest first.
- One worker writes one project at a time. While the AI is busy for one, the others wait,
  because it is busy for them, too.
- The redaction finds secrets that look like secrets. Code of public repositories is
  public already; this only keeps us from passing on what somebody published by mistake.
- The limits hold for this app. Other programs with the same key use up the same day.
