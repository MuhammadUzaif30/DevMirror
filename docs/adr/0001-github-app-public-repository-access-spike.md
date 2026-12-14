# ADR 0001: GitHub App access to public repositories (Phase 1b spike)

- Status: **Proposed, results PENDING** the owner's live run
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

Test target: one public repository **not** selected in the development
installation (owner/repo to be filled in), and, as a control, one repository
that is selected.

## Results

Each item: exact endpoint, status code, relevant response headers,
permissions involved, limitations. Fill in from the CLI output; do not
paste anything else.

### 1. Default branch and its commit SHA

- Endpoints: `GET /repos/{owner}/{repo}` (`default_branch`), then
  `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` (`object.sha`).
- Result: **PENDING**

### 2. Repository metadata

- Endpoint: `GET /repos/{owner}/{repo}` (id, visibility).
- Also recorded: one `GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1`
  (entry count, `truncated`).
- Result: **PENDING**

### 3. Archive at that SHA

- Endpoint: `GET /repos/{owner}/{repo}/tarball/{sha}`, `redirect: manual`.
- Recorded: status, content-type, byte count (cap 50,000,000 bytes,
  `PROJECT_CONTEXT.md` Section 13), elapsed time. Body counted and discarded,
  never written or extracted.
- Result: **PENDING**

### 4. Rate-limit headers and resource buckets

- Recorded per request: `x-ratelimit-limit`, `-remaining`, `-used`,
  `-reset`, `-resource`.
- Result: **PENDING**

### 5. Archive-host redirect

- Recorded: redirect status, target **host** only, whether the host needed
  the Authorization header (it is never sent there), and its rate-limit
  headers, if any. Allowlist at the time of the run: `codeload.github.com`.
- Result: **PENDING**

## Decision

PENDING. If all five items pass for the unselected public repository, the
installation-token approach (Section 6B primary hypothesis) is adopted for
Phase 2. If any fails, the options in Section 6B ("If the spike fails") go
to the owner; neither is adopted without approval.

## Consequences

PENDING.

<!-- CI scope proof (throwaway, never merged) -->
