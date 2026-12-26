# ADR 0004: Public repository scanner

- Status: **Accepted; live proofs passed 2026-12-22** (owner, 2026-12-22:
  plan, 12 confirmations and 10 amendments). Implemented in PR1
  `scan-isolation` (#39), PR2 `scan-job` (#40), PR3 `scan-api-ui` (#41) and
  review fixes (#43). The scanner-reuse risk under "Consequences" stays open.
- Date: 2026-12-22
- Amended by: ADR 0005 (128 processes; 200 s for download, scan and parsing;
  symbols are stored too)
- Builds on: ADR 0001 (GitHub App access), ADR 0002 (owner-only gate),
  ADR 0003 (PostgreSQL roles)

## Context

Phase 2 downloads repositories that anybody may have written. An archive can
attack the program that unpacks it (traversal, links, bombs), and its file
names can attack whatever shows them. The worker that downloads it also holds
the GitHub App key and the database password.

## Decision

1. **A separate `scanner` container parses archives.** Same image, no network,
   no secrets, no database, no Redis; read-only root and source, no
   capabilities, 512 MB (768 MB since ADR 0006), 1 CPU, 64 processes. The worker streams the archive to
   it through a Unix socket on a tmpfs volume that is read-only for the worker.
   Each scan runs in a fresh child process that is killed at its deadline.
2. **A hand-written reader for the tar subset `git archive` writes**, with no
   new dependency. Everything else is refused: absolute paths, empty, `.` and
   `..` components, `.git` in any case, hard links, devices, sparse files,
   duplicates, unknown, conflicting or oversized extended headers, a second top
   folder, a cut archive, data after the end. Path checks run on the final
   path, after extended headers. Symbolic links, control characters in names,
   binaries, Git LFS pointers and dependency or build folders are skipped and
   counted. Nothing is written to disk.
3. **Limits** (settings may only lower them): 50 MB compressed, checked in the
   worker and in the scanner; 200 MB decompressed, counting every byte; 100,000
   entries; 5,000 kept files; 1 MB per file; 1,024 bytes and 20 folders per
   path; 120 s for the download; 5 minutes per attempt. A limit fails the run
   with its own code; there are no partial results. There is no tree request:
   it is what timed out for very large repositories (ADR 0001).
4. **The worker does not trust the scanner**: exact message shapes, bounded
   sizes, every path checked again, its own deadline, cap and backpressure.
5. **Only metadata is stored** (path, language, SHA-256, size, lines). Logs hold
   run IDs, counts and fixed codes, never repository names or paths.
6. **Only the `worker` holds the GitHub App key.** The API stores a `PENDING`
   run; the worker polls PostgreSQL and queues it, so the API needs no queue
   access. Without a GitHub App the run fails with `GITHUB_NOT_CONFIGURED`;
   there is no unauthenticated request.
7. **The database decides.** A claim number fences every write of a worker. At
   most 3 starts; a rate-limit wait (at most 10 minutes per run) and a clean
   shutdown (at most 10) use none. Files and `COMPLETED` are one transaction. A
   cancel committed before it wins. A run whose job is gone for 10 minutes
   fails as `INTERRUPTED`, unless it is queued or waiting on purpose.
8. **Per user:** one active run, 10 submits in 24 hours, results never shared.
   The quota counts `usage_records`, which outlive runs and repositories.
   Deleting a repository with an active run answers 409. Since ADR 0006 the
   worker does the deleting, in the background.
9. **Retention:** results until the repository is deleted; failed and cancelled
   runs 30 days.
10. **Read-only source mounts** for `api` and `frontend` close the remaining
    risk of ADR 0003.

## Consequences

- **Open risk, to be resolved before the owner-only gate is lifted:** a
  compromised scan child runs as the same user in the same container as the
  scanner itself, so it could affect later scans until the container restarts:
  other users' results, for example. It has no network and no secrets, and the
  worker checks the shape of every answer, but not whether it is true. While
  the owner is the only user, there is nobody else to affect.
- A container is not a perfect sandbox: a kernel vulnerability could break it.
  Nothing here ever runs repository code; if that is ever needed, it needs a
  separate, hardened design.
- Files marked `export-ignore` are missing from GitHub's archives and therefore
  from the result. If an archive names no commit, that is shown.
- The isolation relies on `network_mode: none` for one container. On AWS
  Fargate all containers of a task share a network: Phase 12 needs a new design.
- A user's quota is bound to their account row; deleting the account (not
  possible yet) would remove its records.
- `maxStalledCount` is 2. After a third crash BullMQ gives the job up, and the
  run ends as `INTERRUPTED` through the 10-minute check.

## How it is tested

- Archive, protocol and socket tests; the isolation, crash and read-only-mount
  proofs in CI smoke step 24, whose configuration check also has to refuse 17
  weakened copies.
- The SQL as the real roles in step 02 (races, limits, users, privileges down
  to columns); real BullMQ and an analysis from row to result in step 03.
- Every guard was mutated in a scratch copy and its test went red.
- Live: owner-run against real GitHub on 2026-12-22, reported passed: a full
  analysis of `expressjs/express`, reuse of the same commit, `torvalds/linux`
  rejected at the 50 MB cap, a missing repository, a cancellation, a worker
  restart during an analysis and a repository delete.
