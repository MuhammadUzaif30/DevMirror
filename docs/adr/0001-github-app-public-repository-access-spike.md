# ADR 0001: GitHub App access to public repositories (Phase 1b spike)

- Status: **Spike passed for public repositories, with findings** (live
  run 2026-12-14)
- Date: 2026-12-14
- Required by: `PROJECT_CONTEXT.md` Section 6B, "Required integration spike"
- Tooling: `npm run github:resolve -- <owner>/<repo> [--archive]` (README,
  "GitHub App spike: live run")

This record never contains a token, a private key, an Authorization header,
or a redirect URL's path or query (they are signed). Record hosts, statuses,
header names and values of the rate-limit headers only.

## Context

DevMirror reads GitHub only through a platform-owned GitHub App installation
(read-only Contents and Metadata, webhooks off), never unauthenticated. It
is not yet known whether an installation token can read a **public
repository that is not selected in the installation**, or how the archive
download, its redirect and the rate limits behave. Section 6B requires these
five items to be verified against real API responses and current official
GitHub documentation before the capability is described as working.

Test targets (live run 2026-12-14, against the merged client, `main`
`582b270`, with the development App): `octocat/Hello-World` and
`expressjs/express`, public repositories **not** selected in the
installation, and `MuhammadUzaif30/DevMirror`, the selected repository, as
the control. `torvalds/linux` was tried as a very large repository. The
installation token was granted exactly `contents:read` and
`metadata:read`. No unauthenticated request was made at any point.

## Results

Each item: exact endpoint, status code, relevant response headers,
permissions involved, limitations. Fill in from the CLI output; do not
paste anything else.

### 1. Default branch and its commit SHA

- Endpoints: `GET /repos/{owner}/{repo}` (`default_branch`), then
  `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` (`object.sha`).
- Result: **passed** for all three repositories.
  - `octocat/Hello-World`: default branch `master`, commit
    `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d`.
  - `expressjs/express`: default branch `master`, commit
    `43fca52d28a422c8be48fd489cbd4f2d6152bab6`.
  - `MuhammadUzaif30/DevMirror` (control): default branch `main`, commit
    `582b270f37aeb868886516d329696e60dde64774`.

### 2. Repository metadata

- Endpoint: `GET /repos/{owner}/{repo}` (id, visibility).
- Also recorded: one `GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1`
  (entry count, `truncated`).
- Result: **passed** for all three repositories; each tree came back in one
  request, not truncated.
  - `octocat/Hello-World`: id 1296269, public; tree 1 entry.
  - `expressjs/express`: id 237159, public; tree 284 entries.
  - `MuhammadUzaif30/DevMirror` (control): id 1484676606, public; tree 190
    entries.
- Limitation: for `torvalds/linux` the recursive tree request
  (`GET /repos/torvalds/linux/git/trees/{sha}?recursive=1`) failed with
  `[TIMEOUT]` after the client's 30,000 ms total timeout. One recursive
  tree call cannot be relied on for very large repositories.

### 3. Archive at that SHA

- Endpoint: `GET /repos/{owner}/{repo}/tarball/{sha}`, `redirect: manual`.
- Recorded: status, content-type, byte count (cap 50,000,000 bytes,
  `PROJECT_CONTEXT.md` Section 13), elapsed time. Body counted and discarded,
  never written or extracted.
- Result: **passed** for all three repositories. The API host answered
  `302`; after the one redirect (item 5) the archive host answered `200`
  with `content-type: application/x-gzip`. Bytes counted and discarded:
  - `octocat/Hello-World`: 265 bytes in 1307 ms.
  - `expressjs/express`: 136,124 bytes in 4275 ms.
  - `MuhammadUzaif30/DevMirror`: 344,857 bytes in 2488 ms.
- Limitation: the 50,000,000-byte cap was **not** exercised live. The
  `torvalds/linux` run stopped at the tree request, which runs before the
  archive. The cap (abort while streaming) is covered by unit tests only.

### 4. Rate-limit headers and resource buckets

- Recorded per request: `x-ratelimit-limit`, `-remaining`, `-used`,
  `-reset`, `-resource`.
- Result: **passed, with an unexplained observation.** The API host sent
  the headers on every request: `x-ratelimit-limit: 5000`,
  `x-ratelimit-resource: core`. The counters did not line up across calls
  (recorded raw, not explained):
  - the Hello-World and DevMirror calls counted in one window (used 1-6,
    then 7-9);
  - the Express calls started a separate window (used 1-3);
  - the Hello-World tarball request on the API host showed used 0;
  - the DevMirror tarball request on the API host repeated Express's
    numbers (remaining 4997, used 3).
- Design implication: read the rate-limit headers from each response; never
  keep one remembered counter.

### 5. Archive-host redirect

- Recorded: redirect status, target **host** only, whether the host needed
  the Authorization header (it is never sent there), and its rate-limit
  headers, if any. Allowlist at the time of the run: `codeload.github.com`.
- Result: **passed** for all three repositories. `302` on the API host,
  then exactly one hop to host `codeload.github.com` (`200`). The archive
  host served the archive without the Authorization header (which the
  client never sends there) and sent no rate-limit headers (`none`).

## Findings during the spike

- The first live run failed to mint: GitHub's stateless installation tokens
  (the App ID and a JWT behind the `ghs` prefix, about 520 characters, length
  varies; GitHub changelog 2026-10-02, "Stateless GitHub App installation
  tokens rolled out") exceeded the client's 255-character check. Fixed in
  PR #28: the token is treated as opaque, only printable ASCII and a length
  of 20-4096 are checked, and the redactor removes the whole new format.
  Mint errors name the failed check since PR #27, which is how the cause was
  found.

## Decision

All five items passed for public repositories that are **not** selected in
the installation. The installation-token approach (Section 6B primary
hypothesis) is adopted for Phase 2: public repositories are resolved and
their archives downloaded with the installation token alone, never
unauthenticated. Neither fallback in Section 6B ("If the spike fails") is
needed.

## Consequences

- Phase 2 must not rely on one recursive tree call for very large
  repositories. A `TIMEOUT` and a `truncated` tree are expected outcomes
  with a defined behaviour, not crashes.
- The 50,000,000-byte archive cap and the 120 s archive timeout stay.
- A live test of the cap remains open: it needs a repository whose tree
  call succeeds but whose archive exceeds 50 MB.
- Rate limits: read the headers on each response; do not keep a single
  remembered counter (item 4).
- Installation tokens are opaque: never validate them against a prefix,
  pattern or fixed length.
