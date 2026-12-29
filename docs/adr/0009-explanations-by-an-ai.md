# ADR 0009: Explanations by an AI (groundwork)

- Status: **Accepted** for the groundwork below (owner, 2026-12-29). The job that
  explains an analysis, its address in the API and the instructions for the AI are
  **not built**. They wait for the final test of the model and the owner's yes.
- Builds on ADR 0003 (database roles), ADR 0007 (map and source) and ADR 0008 (flows).

## What it is for

The facts say what a project does, not what it is for: "MyGeneration" is the page "My
thumbnails". An AI may write these words. It never changes a traced fact, its texts
are always marked, and without it everything works as before.

## Decisions

1. **Only the worker has the key**, as an optional secret file (`compose.ai.yaml`).
   Without the file, or with `DEVMIRROR_AI=off`, nothing is sent anywhere.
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
   repository is being deleted, can write nothing. After 15 minutes without a sign of
   life another worker goes on. Three bad starts end it; what is saved stays.
   Asked for again on another day, it gets a new chance.

## Rights

The API may only read `explanations` and `explanation_groups`, and does so with the
user's ID. It cannot see `ai_requests`. The worker cannot delete any of them, and
cannot change when a request was made, or whose texts they are. Rows go with their repository (foreign key on
owner and repository together).

## Known limits

- The plain check does not see whether a text is right. It was written with the mistakes
  of the first test in view, so only new texts show what it is worth.
- The plain check knows English words. It drops texts in other alphabets, but not every
  other way to say a forbidden thing.
- Texts of a commit that was replaced by a newer analysis stay until the repository is
  deleted. They are not written any more, and nobody can open them.
- If the worker dies between the answer and saving it, that request is lost and the
  group is asked for again.
- The limits hold for this app. Other programs with the same key use up the same day.
