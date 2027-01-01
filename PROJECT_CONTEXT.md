# DevMirror — Project Context and System Design

- **Status:** Implementation is in progress. Phase 1a (foundation:
  scaffolding, PostgreSQL, migrations, Redis, BullMQ and the worker, CI
  and every Docker acceptance criterion) is complete (2026-12-13).
  Phase 1b (public GitHub App integration and authenticated public-repo
  access) is complete (2026-12-14; ADR 0001). Phase 1c (authentication)
  is complete (2026-12-15; ADR 0002; live proofs owner-run, passed). The
  PostgreSQL least-privilege role slice is complete (2026-12-22; ADR 0003).
  Phase 2 (public repository scanner) is complete (2026-12-22; ADR 0004;
  live proofs owner-run, reported passed). Phase 3 (JavaScript and
  TypeScript symbols) is complete (2026-12-25; ADR 0005; live proofs
  owner-run, reported passed). Phases 4 and 5 (relationships, and the graph
  with its queries) are complete (2026-12-26; ADR 0006; live proofs
  owner-run, reported passed). Phase 6 (interactive graph with clickable
  source, Milestone 1) is built (ADR 0007); the owner's live proofs are
  pending. Phase 6B (understand a MERN app) is built, with its UI (ADR 0008);
  the owner tried the UI with real projects (2026-12-29). Explanations by
  an AI are built and off by default (ADR 0009); no version of the
  instructions has met the goal yet, `v6` just missed it. The homepage, the new login page,
  "Quiz me" and optional logins are built; the owner tested them with the
  real login (2027-01-01).
  (Update this line and Section 21
  as slices are completed.)
- **Document precedence:** This file is the source of truth for product
  scope and architecture. `AGENTS.md` holds the working rules. If the two
  conflict, follow the stricter security rule and ask the owner before
  proceeding.
- **Product:** DevMirror — Understand any GitHub repository.
- **Positioning:** Professional code-intelligence platform.
- **Tagline:** Understand any codebase. Discover how everything connects.

## 1. Product vision

DevMirror turns an unfamiliar GitHub repository into an interactive,
searchable, explainable representation of its architecture and
implementation. It is not merely a code chatbot, code generator, or file
summarizer. Its differentiator is a shared **Repository Knowledge
Graph** that connects repositories, directories, files, symbols,
modules, APIs, database entities, dependencies, and architecture
components.

Primary users: developers, students, engineers, freelancers, and people
inheriting unfamiliar codebases.

Core user journey:

1. User signs in with Google or GitHub (allowlisted accounts only) and
   selects a public repository, or connects GitHub to select an
   authorized private repository. Public repositories can be analyzed
   without connecting GitHub; public fetches use authenticated GitHub
   App credentials, never unauthenticated requests (Section 6B).
2. DevMirror validates access and creates an analysis job.
3. Isolated background workers retrieve and scan source files without
   executing repository code.
4. Static analysis extracts symbols and relationships.
5. The system builds a repository knowledge graph and infers
   architecture.
6. The workspace displays interactive architecture, file exploration,
   data flow, documentation, impact analysis, and repository-aware AI
   chat.

## 2. Product modules

1.  **Architecture Mirror** — detect likely application layers and
    modules; render interactive diagrams; clickable nodes link to source
    files; show confidence and evidence.
2.  **Codebase Explorer** — file tree, source viewer, symbol search,
    file/function/class explanations, entry-point detection.
3.  **Data Flow Intelligence** — statically detectable function
    relationships, API request tracing, route/controller/service/model
    relationships, dependencies.
4.  **Ask DevMirror** — repository-aware Q&A; cross-file explanations;
    source references and line locations; beginner/expert explanation
    styles.
5.  **Documentation Intelligence** — project overview, setup guidance,
    architecture explanations, API docs, documentation-gap detection.
6.  **Impact Analysis** — direct and reverse dependencies, potential
    change impact, circular dependencies, coupling indicators.

All modules must consume the same analysis snapshot and knowledge graph.
Do not build six independent analyzers.

## 3. Product and business constraints

-   Standalone web application; avoid business dependencies on partners,
    suppliers, or operational networks.
-   Current purpose: a production-quality showcase project, deployed on
    AWS and presented at competitions. It will not be publicly
    accessible; backend-enforced allowlisting restricts who can sign in.
    No monetization, subscription, payment, or billing system is in
    scope. Per-user usage limits protect AI and infrastructure costs
    during demonstrations.
-   Public and authorized private repositories should be supported.
-   Apply per-user usage limits, repository-size limits, concurrency
    limits, and AI quotas to control infrastructure costs and abuse.
-   Keep third-party scripts and external integrations to the minimum
    required. Do not allow unnecessary third-party code to access
    repository content or private workspace data.
-   Private code sent to an external AI provider requires clear
    disclosure and user consent.
-   Do not assume zero operating cost. Present AWS service options and
    estimated costs and obtain owner approval before provisioning.
-   Phase 1a (foundation) is complete; Phase 1b (public GitHub App
    integration and authenticated public-repo access) is complete
    (2026-12-14, ADR 0001); Phase 1c (authentication) is complete
    (2026-12-15, ADR 0002); the PostgreSQL least-privilege roles are in
    place (2026-12-22, ADR 0003); Phase 2 is complete (2026-12-22, ADR
    0004); Phase 3 is complete (2026-12-25, ADR 0005). Do not
    silently change product decisions or begin large implementation
    without approval.

## 4. Technical architecture

Use a **modular monolith** for the API/application, with independently
runnable and scalable background worker processes from the same
codebase. Do not introduce microservices or Kubernetes prematurely.

| Layer | Preferred technology |
|---|---|
| Frontend | React + TypeScript |
| UI styling | Tailwind CSS |
| Graph visualization | React Flow / xyflow |
| Data fetching | TanStack Query |
| Client state | Zustand only where useful |
| Backend | Node.js + Express + TypeScript |
| Database | PostgreSQL |
| Queue | Redis + BullMQ |
| Parsing | Tree-sitter plus native language parsers |
| JS/TS parsing | TypeScript 6.0.3, its parser only, in the `scanner` (ADR 0005) |
| Python parsing | Python AST / Tree-sitter |
| Graph storage | PostgreSQL relational tables initially |
| Progress | Server-Sent Events |
| GitHub integration | GitHub App (see Section 20, D1) |
| Authentication | Google + GitHub sign-in, server-side sessions (D9) |
| Frontend tooling | Vite (dev server on port 5173) |
| Monorepo tooling | npm workspaces (see Section 4B) |
| Deployment | Docker and managed cloud services |
| Storage | Per-job ephemeral worker storage; object storage only if approved and needed |
| AI | Provider abstraction; avoid vendor lock-in |

Initial language priority: JavaScript and TypeScript, then Python. Later
consider Java and Go. Framework recognition candidates include React,
Next.js, Vue, Node.js, Express, NestJS, Django, Flask, FastAPI, and
Spring Boot. Detect from repository evidence, not dependency names
alone. Do not promise universal support.

Tree-sitter note: native Node bindings need build tools inside the Docker
image, while the WASM build (`web-tree-sitter`) avoids that. Compare both
for the Docker setup and justify the choice before adding either.

## 4A. Docker and Docker Compose specification

This section makes the container plan explicit. It supplements the
deployment section below and is the source of truth for the initial local
container topology.

### Why Docker is used

Docker provides repeatable development environments and consistent
packaging. It does not change the modular-monolith application design.
The API remains one modular backend application; the worker is a
separately runnable process from the same backend codebase and image.

### Initial local Docker Compose services

Create a root-level `compose.yaml` with these services only:

| Service | Image/build | Responsibility | Local port |
|---|---|---|---|
| `frontend` | Build from `apps/web/Dockerfile` | React (Vite) development server | `5173` |
| `api` | Build from `apps/api/Dockerfile` | Express HTTP API | `4000` |
| `worker` | Reuse the same backend image as `api`, different command | BullMQ repository-analysis jobs | No public port |
| `scanner` | Reuse the same backend image as `api`, different command | Parses untrusted repository archives for the worker; no network, no secrets (owner-approved 2026-12-22, ADR 0004) | No network |
| `postgres` | Official PostgreSQL image, pinned to a supported major version | Persistent relational database | Bind to `127.0.0.1:5432` only, if host access is useful |
| `redis` | Official Redis image, pinned to a supported major version | BullMQ queue and short-lived coordination data | Bind to `127.0.0.1:6379` only, if host access is useful |

Do not add an `ai-worker` service initially. AI orchestration is a
backend module used by the API (interactive chat) and by the worker
(batch AI jobs). Extracting it into a separate process is a future
scaling decision supported by evidence.

The `api` and `worker` must use the same backend build/image so runtime
dependencies and compiled code cannot drift. They differ only in their
startup command. Keep API startup and worker startup as separate
application entry points.

### Compose behavior

- Use a named Docker volume for PostgreSQL data. Configure Redis with
  `maxmemory-policy noeviction` (BullMQ can lose queued jobs if Redis
  evicts keys) and AOF persistence (`appendonly yes`) on a named volume.
  Document the durability behavior chosen.
- Add health checks for PostgreSQL and Redis.
- Make API startup wait for healthy PostgreSQL and Redis. Make worker
  startup wait for healthy Redis and the database if the worker reads or
  writes database records.
- Use Compose service DNS names (`postgres`, `redis`, `api`) for
  container-to-container communication. Do not use `localhost` to reach
  another container.
- Keep the default Compose network private to the Compose project.
- Do not publish worker, PostgreSQL, or Redis ports publicly. If database
  or Redis host access is needed for local tooling, bind ports to
  `127.0.0.1`, not `0.0.0.0`.
- Use `.env.example` with safe placeholders and validate required
  environment variables at startup. Keep real secrets in an ignored
  `.env` file or an appropriate secret mechanism; never commit it.
- Add `.dockerignore` files to prevent `.git`, `node_modules`, build
  output, local environment files, logs, and temporary repository
  downloads from entering build contexts.
- Use multi-stage Dockerfiles where useful, non-root runtime users,
  minimal runtime dependencies, and pinned major image versions.
- Add restart policies suitable for local development without hiding
  crash loops. Health checks must reflect actual readiness, not merely
  that a process exists.
- Provide documented commands for starting, stopping, rebuilding, viewing
  logs, and resetting local data. Clearly warn that deleting volumes
  destroys local database data.
- Do not use `privileged: true`, mount the Docker socket into application
  containers, or mount the developer's whole home directory.
- Do not bake credentials or GitHub tokens into images or build args.

### Development workflow and image conventions

- Each Dockerfile has a `dev` target (source mounted read-only, auto-restart
  on change, using Compose `watch` or bind mounts) and a `prod` target
  (compiled output, production dependencies only, non-root).
- Windows: keep the repository inside WSL2 and add a `.gitattributes`
  forcing LF line endings, so shell scripts do not break in containers.
- Base images: Debian-slim variants, not Alpine, to avoid musl and
  native-build problems (Tree-sitter, native addons). Use `npm ci` with a
  committed lockfile.
- Database migrations run as an explicit one-off command (for example
  `node scripts/dev-compose.mjs run --rm migrate`), not automatically on
  every API start and not as an extra long-running service. Codex proposes
  the migration tool; the owner approves.

### Environment variable contract

Document at least these variables in `.env.example` when their
corresponding modules are implemented:

- `NODE_ENV`
- `API_PORT` (default `4000`; port 5000 is avoided because macOS AirPlay
  uses it)
- `DATABASE_URL` (inside Compose, hostname is `postgres`)
- `REDIS_URL` (inside Compose, hostname is `redis`)
- `WEB_ORIGIN`
- GitHub App ID, client ID, client secret, and private key (the private
  key is a secret: never commit it; use an env var or a mounted secret
  file)
- GitHub webhook secret (required: used to verify webhook signatures)
- Google OAuth client ID and client secret. Implemented (Phase 1c PR2,
  ADR 0002) as `GOOGLE_OAUTH_CLIENT_ID` (plain setting) and the secret
  file named by `DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE` on the host
  (`GOOGLE_OAUTH_CLIENT_SECRET_FILE` inside the api container); the GitHub
  App's client ID and client secret for sign-in likewise as
  `GITHUB_APP_CLIENT_ID` and `DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE`
  (`GITHUB_APP_CLIENT_SECRET_FILE`). Each provider is all-or-nothing; an
  unconfigured provider's routes answer 503.
- Access allowlist settings (for example an enable flag plus allowed
  verified emails and GitHub numeric user IDs), or an equivalent table.
  Implemented as the `access_allowlist` table plus the owner-only gate
  settings `DEVMIRROR_OWNER_EMAIL` and `DEVMIRROR_OWNER_GITHUB_ID`
  (supplied by the owner at runtime, never committed; ADR 0002); there is
  no enable flag.
- No session/cookie signing secret: session IDs are opaque random values
  stored as SHA-256 hashes (ADR 0002), so nothing is signed.
- Encryption key for any stored credential. Expected to be unnecessary:
  user-level GitHub and Google tokens are not stored (Section 6B).
  Storing any such token requires owner approval.
- Limit settings from Section 13 (archive size, file count, file size,
  job timeout, per-user and global concurrency, daily quotas)
- AI provider key, optional until AI features are enabled

Use separate environment values for local development and the single
initial deployed environment. Do not create a staging environment unless
it is separately justified and approved. Never use local development
credentials in the deployed environment.

### Worker safety boundary

The worker processes untrusted repository data. For the initial product,
it must read and statically parse source files only. It must not execute
repository code, run package scripts, invoke build tools from the
repository, install dependencies, or source shell configuration from a
repository.

A normal Docker Compose worker container is useful process separation,
but must not be described as a complete security sandbox against
hostile code. Since repository code is not to be executed, enforce
resource limits, non-root execution, read-only mounts where practical,
temporary per-job directories, cleanup, restricted outbound network
access (see Worker container hardening for what Compose can and cannot
enforce), and strict archive/path validation. If code execution is ever
proposed, do not implement it as a routine worker feature; require a
separate security design and explicit approval first.

### Worker container hardening

Apply these settings to the `worker` service, and adjust only with a
documented reason if something breaks:

- `read_only: true` root filesystem.
- A size-capped `tmpfs` mount for per-job temporary directories, so an
  oversized archive cannot fill the host disk.
- `cap_drop: [ALL]` and `security_opt: ["no-new-privileges:true"]`.
- Memory, CPU, and process (PID) limits.
- Non-root user (already required).

Network: plain Compose cannot allowlist outbound domains by name. Locally,
outbound access is open; document that and do not claim domain-level
restriction exists. In AWS, enforce egress restrictions at deployment time
(security groups, plus an egress proxy or firewall allowlisting GitHub and
the AI provider if needed).

### Production deployment boundary

The local Compose topology is for developer machines and integration
testing. The initial production shape is:

- Frontend deployed to static hosting/CDN or an appropriately configured
  web container.
- API deployed as a container.
- One or more worker containers deployed independently from the same
  backend image.
- Managed PostgreSQL and managed Redis on AWS are the approved target.
  Present service options and costs for approval before provisioning.
  Confirm the managed Redis supports BullMQ requirements: a
  `noeviction` memory policy, and no cluster mode unless keys use hash
  tags.
- Bounded ephemeral worker storage for temporary artifacts. Object
  storage requires a demonstrated need and owner approval.
- Centralized secrets, HTTPS, backups, monitoring, and restricted
  network access.

Do not require Kubernetes. Do not assume local Compose volumes are
production backups. Do not choose a paid provider or incur a cost without
presenting the options and obtaining approval.

### Docker acceptance criteria

Before calling the Docker foundation complete, verify:

1. A clean checkout can build the images using documented commands.
2. `docker compose up --build` starts the expected services.
3. API readiness is not reported until required dependencies are healthy.
4. The API can connect to PostgreSQL and Redis using Compose service names.
5. The worker can consume a test BullMQ job and persist a result.
6. PostgreSQL data survives container recreation.
7. The worker has no public host port.
8. No real secrets are present in the repository or image layers.
9. Containers run as non-root where supported.
10. The documented stop/reset commands explain their data-loss effects.
11. Migrations run through the documented one-off command on a clean
    database.
12. Redis runs with `noeviction` and AOF, verified with
    `redis-cli CONFIG GET`.
13. The worker runs with the hardening settings above (read-only
    filesystem, capped tmpfs, dropped capabilities, resource limits).

Proofs recorded so far (CI smoke steps in `scripts/ci/smoke/`; nothing
here ticks Phase 1a):

- 1: `01-start.sh:7` builds the Compose images from the CI checkout with
  the documented `node scripts/dev-compose.mjs up --build` (README).
  The production image builds (`.github/workflows/ci.yml`) are not in the
  README and are not part of this criterion.
- 2: `01-start.sh:15-23`: the running services, sorted and compared whole,
  must be exactly `api frontend postgres redis scanner worker`.
- 3: `08-postgres-outage.sh:11-14` and `09-redis-outage.sh:15-16`:
  `/ready` answers 503 while PostgreSQL or Redis is down (and `/health`
  stays 200).
- 4: `01-start.sh:13`: `/ready` reports both dependencies ok, through the
  service names in `compose.yaml` (`postgres:5432`, `redis:6379`); step 03
  runs the integration tests against them.
- 5, 7, 13: recorded in 1a.3f (C1a): steps 03 and 15; step 13 and its
  negative control.
- 6: `08-postgres-outage.sh:7,18-19`: a marker row survives
  `--force-recreate` of postgres (and the migration history, `:22`).
- 8, 12: recorded in 1a.2d.
- 9: `01-start.sh:25-79`: in each of the six containers the main process
  (the only child of Docker's init) has real, effective and saved uid all
  non-zero, and no other process the init started runs as root, read from
  the running processes (`docker top`), not from the image's `USER`.
  "Where supported": Docker's init itself (`init: true`) runs as the
  container's configured user, so in `postgres`, which sets no `user:`
  because its entrypoint starts as root and drops to uid 999 itself, the
  init process stays root; it is reported in the step's output, not
  counted.
- 10 (ticked 2026-12-13): README:86, 125, 151 and 246 each state the
  data-loss effect of `down --volumes`, reviewed and accepted by the
  independent reviewer on 2026-12-13.
- 11: `02-migrations.sh:9-15`: on the fresh database `migrate:check` fails,
  then the documented one-off commands (README: `node
  scripts/dev-compose.mjs run --rm migrate`, and the same with
  `npm run migrate:status` or `npm run migrate:check`) pass.

## 4B. Monorepo layout

This is the starting layout. Review it in the planning task and propose
changes with reasons; do not add top-level packages beyond these without
approval.

```text
devmirror/
├── AGENTS.md
├── PROJECT_CONTEXT.md
├── README.md
├── compose.yaml
├── .env.example
├── .gitignore
├── .dockerignore
├── package.json            # npm workspaces root
├── apps/
│   ├── web/                # React + TypeScript + Vite + Tailwind
│   │   └── Dockerfile
│   └── api/                # Express API and worker: one codebase, one image
│       ├── Dockerfile
│       └── src/
│           ├── server.ts   # API entry point
│           ├── worker.ts   # worker entry point
│           ├── config/     # validated environment variables
│           ├── db/         # connection and migrations
│           ├── modules/    # auth, github, repositories, analysis,
│           │               # graph, ai, documentation, chat
│           └── jobs/       # BullMQ job processors
├── packages/
│   └── shared/             # shared TypeScript types (API contracts)
├── scripts/                # development tooling: Compose wrapper and
│                           # host-side Compose preflight (not a package)
├── fixtures/               # small test repositories, analyzed as data only
└── docs/                   # setup, architecture, security notes
```

- Package manager: npm workspaces, unless a strong reason for pnpm is
  presented and approved.
- `apps/api` produces one Docker image. The `api` service runs
  `server.ts`; the `worker` service runs `worker.ts`.
- Shared validation schemas (for example Zod) are added to
  `packages/shared` only after the dependency is approved.
- Files under `fixtures/` are never executed or installed.
- `scripts/` (added in Phase 1a.2a) holds host-side development tooling
  only: `dev-compose.mjs` wraps every documented `docker compose`
  command, and `compose-preflight.mjs` validates the PostgreSQL secret
  file and Compose inputs before Compose runs. It is not an npm
  workspace, is not part of the production API image, and must not
  read or print secret contents.

## 5. Logical system architecture

Browser → React frontend → Express API →
authentication/authorization/validation → PostgreSQL and Redis/BullMQ.

The API creates analysis records and enqueues work. Background workers:

- retrieve repository contents through authorized GitHub access;
- discover and filter files;
- detect languages;
- parse source into ASTs;
- extract symbols, imports, exports, calls, routes, and models;
- build graph nodes and edges;
- infer architecture components;
- generate evidence-grounded summaries and documentation;
- publish analysis results.

The AI service retrieves only relevant graph nodes and source snippets
for a question. Never send the entire repository to the model by
default.

AI orchestration is a backend module, not a separate service. Interactive
chat (`POST /repositories/:id/chat`) calls it from the API process and
streams the answer to the browser over Server-Sent Events, with per-user
quotas and timeouts. Long-running AI work (for example documentation
generation) runs in the worker through the queue. See Section 20, D3.

AI is optional for core analysis. If the model provider is unavailable,
static parsing, graph, file explorer, and architecture views should
continue to work.

## 6. Repository analysis pipeline

1.  Validate repository URL, identity, authorization, branch/commit.
2.  Record immutable commit SHA and analysis-engine version.
3.  Retrieve repository into isolated temporary storage using GitHub's
    archive/contents API at the recorded commit SHA. Do not `git clone`,
    and do not fetch submodules or Git LFS content.
4.  Discover files and apply limits.
5.  Exclude irrelevant/generated/binary/dependency directories,
    e.g. `.git`, `node_modules`, `dist`, `build`, `coverage`, `.next`,
    `vendor`, `__pycache__`.
6.  Detect languages and relevant configuration files.
7.  Parse supported files into ASTs.
8.  Extract files, symbols, functions, classes, methods, routes, models,
    imports and exports.
9.  Extract statically detectable calls and relationships.
10. Infer modules and architecture components.
11. Build knowledge graph.
12. Generate documentation/summaries and searchable context.
13. Mark analysis complete, publish results, and delete temporary
    artifacts according to retention policy.

Static analysis cannot prove every runtime behavior, dynamic import,
reflection, or dynamic call. Label relationships as detected, inferred,
uncertain, or unknown. Never fabricate certainty.

Every graph edge should carry relationship type, source and target,
evidence location, detection method, confidence, and analysis version.

## 6A. Source code storage and retention

DevMirror stores analysis metadata, not a permanent copy of repository
source. The values marked "proposed" are defaults for the owner to confirm
in the planning task.

-   **Stored per analysis snapshot:** file paths, language, content hashes,
    sizes, line counts, symbols with line ranges, graph nodes and edges
    with evidence locations, architecture components, findings, and
    generated documentation. An evidence location is
    (path, start_line, end_line) at the recorded commit SHA.
-   **Source viewer** (owner decision, 2026-12-26): the worker, the only
    process with the GitHub App key, fetches one file from GitHub on demand
    at the analysis's commit SHA. The API asks it over a Unix socket that
    only the two share, and sends IDs only. Both check that the file
    belongs to a finished analysis of the requesting user (and, for a private
    repository later, a recent `verified_at` in `repository_access`). The
    worker then asks GitHub whether the repository is still the same one
    and public, and fetches with a GitHub App installation token held in
    memory. It never uses a user-level token, because none is stored
    (Section 6B). If the repository, commit or file is no longer
    available (force-push, deletion, rename, revoked access), show
    "source unavailable" and keep the graph and metadata.
-   **Short-lived source cache** (owner decision, 2026-12-26): in the
    worker's memory only, at most 20 MB and 15 minutes, keyed by
    repository + commit SHA + path. Every read checks authorization and
    asks GitHub about the repository first; a cache hit saves only the
    request for the file. An entry of a repository that is deleted in
    DevMirror can no longer be read and leaves the memory within the 15
    minutes. Source is never written to PostgreSQL, Redis, disk or logs. A shared or longer cache needs a demonstrated need and
    owner approval. Never serve private-repository cache entries without an
    authorization check.
-   **AI context:** extract snippets at question time, redact secrets,
    keep them minimal, and send them only with consent for private
    repositories. Persist citations (path, line range, symbol ID) and the
    answer, not the raw prompt context. Chat answers may quote short
    snippets, so treat stored chat content as private repository data
    under the same authorization and deletion rules. Before returning
    chat history, answers, citations, or snippets, re-check the user's
    current repository authorization state. If access is revoked or the
    `verified_at` window is stale, deny access to all affected private
    chat content until the user re-authorizes. Do not expose previously
    generated answers merely because they were generated while access
    was valid. Apply the same gate to cached answers, search results,
    exports, and any API that can reveal private-derived content.
-   **Citation validation:** every citation must match stored analysis
    records (the path exists in `analysis_files`, the line range is within
    the file's line count, and the symbol exists where one is cited).
-   **Temporary artifacts and workspace:** each analysis job receives a
    unique, non-shared temporary directory owned by the worker. In local
    Docker Compose, place it on a size-capped `tmpfs` mount, with a
    per-job subdirectory and restrictive permissions. The initial worker
    concurrency is one analysis job at a time because the proposed
    archive + extracted-size limits can exceed a 512 MB shared tmpfs when
    two maximum-size jobs overlap. Do not raise concurrency until
    measured peak usage and a revised storage budget demonstrate safe
    headroom. The worker must
    never use a shared predictable path or let one job read another
    job's files. In AWS, use bounded ephemeral task/container storage
    for the worker; do not add S3 or another persistent artifact store
    unless a concrete requirement is demonstrated and the owner approves
    the service and cost.
-   **Cleanup lifecycle:** remove the job directory in a `finally`-style
    cleanup path after success, failure, cancellation, and timeout. The
    `cleanup` queue retries failed cleanup idempotently. Record only a
    job identifier and opaque workspace identifier in cleanup messages,
    not source content or credentials. A periodic independent sweeper
    scans the worker temp root for orphaned directories and removes
    entries whose job is no longer active. Proposed maximum artifact
    age is 1 hour; confirm the value against the maximum permitted job
    duration during planning. Cleanup must still run after a worker
    restart, so startup recovery and the periodic sweeper are required;
    correctness must not depend solely on the original worker process
    reaching its cleanup code. A size cap and container/task ephemeral
    storage limit are the final protection against disk exhaustion.
-   **Phasing (cleanup):** design the full cleanup lifecycle in the
    planning task. For Milestone 1, implement per-job directories, the
    `finally`-style cleanup path (success, failure, cancellation,
    timeout), and the size-capped tmpfs. The startup recovery and the
    periodic orphan sweeper described above are completed in slice 12
    (security hardening) at the latest, and must exist before the AWS
    showcase deployment.
-   **Cache authorization:** check current repository authorization
    before serving source from either a cache or a fresh GitHub fetch.
    A cache hit must never bypass user/repository authorization. Apply
    the same rule to cache population, refresh, and deletion.
-   **Retention (proposed):** analysis data is kept until the user removes
    the repository or deletes their account; database records are then
    deleted promptly, and backups follow the documented rotation schedule.
    Private-repository analyses not accessed for 90 days may be deleted
    automatically. Public-repository analyses may be kept longer for cache
    reuse.

## 6B. GitHub access model and token policy

Principle: store as few credentials as possible. A token that is never
stored cannot leak from the database.

| Credential | Purpose | Persisted by DevMirror? | GitHub/provider validity | DevMirror handling |
|---|---|---|---|---|
| GitHub user access token | Read identity and verify installation/repository access | No | Approximately 8 hours when token expiration is enabled | Use transiently in memory, then revoke or discard immediately after the required verification |
| GitHub refresh token | Refresh a GitHub user access token | No | Approximately 6 months when issued with expiring user tokens | Do not request offline access unnecessarily; never persist; revoke/discard with the associated authorization flow |
| Google ID token | Verify identity at sign-in | No | Short-lived; exact expiry is provider-controlled | Verify, then retain only `sub`, email, and `email_verified` |
| Google access/refresh tokens | Not needed for the approved sign-in flow | No | Not applicable | Do not request or store them |
| GitHub App installation token | Fetch repository contents | No | 1 hour | Keep in memory only; mint again when needed |
| GitHub App private key | Sign the short-lived JWT that mints installation tokens | Secret store or environment secret only | Long-lived; rotatable | Treat as a high-value application secret |
| Client secrets, webhook secret | OAuth exchange, webhook verification | Secret store or environment secret only | Long-lived; rotatable | Never commit, log, or expose to browser code |
| Session cookie | Keep the user signed in | Server-side session record; HTTP-only cookie | Application-configured session lifetime | Use secure cookie settings, idle/absolute expiry, and CSRF protection |

The GitHub validity column describes the provider-issued credential's
validity, not how long DevMirror keeps it. DevMirror retention for
user-level provider tokens is limited to the minimum in-memory time
needed to complete the operation; they are not persisted. The exact
provider behavior and revocation endpoint must be confirmed against
current GitHub documentation during implementation.

### Token rules

1.  **GitHub sign-in:** exchange the code, call the API to read the
    GitHub numeric user ID, login, and primary verified email, create the
    DevMirror session, then revoke the user token using the currently
    documented GitHub App token-revocation endpoint and discard it.
    Confirm the exact endpoint and required app settings during
    implementation. Enable user-token expiration in the GitHub App
    settings. Never log tokens. The approximately 8-hour provider
    validity is not DevMirror retention: the token should remain in
    memory only for the identity operation.
2.  **Google sign-in:** request only `openid email` (owner decision,
    2026-12-14, ADR 0002: `profile` dropped as minimum privilege), verify the ID
    token, and use no offline access. Store only identity fields.
3.  **Installing or linking the GitHub App:** GitHub warns that the
    `installation_id` on the setup URL can be spoofed. Use a transient
    user token to confirm the installation belongs to the signed-in user
    (`GET /user/installations`), record the link, then revoke or discard
    the token. The user access token's provider validity (approximately
    8 hours when expiration is enabled) does not authorize DevMirror to
    retain it for that duration.
4.  **Installation tokens:** mint on demand by signing a short-lived JWT
    with the app private key. Keep them in memory only (optionally
    cached in-process until shortly before expiry). Never write them to
    PostgreSQL, Redis, or logs.
5.  **Jobs carry IDs only** (`user_id`, `repository_id`, `analysis_id`),
    never tokens. The worker mints its own installation token when it
    runs, so the queue and worker hold no user credentials.
6.  Exceptions (storing any token) need explicit owner approval and must
    be encrypted, time-limited, and deleted when no longer needed.

### Verifying access without stored user tokens

DevMirror cannot ask GitHub "does this user still have access?" later
without a user token, so it records what it verified and when.

-   For private repositories, record user-to-repository access in
    `repository_access` with a `verified_at` timestamp. Obtain it with a
    transient user token at verification time
    (`GET /user/installations/:id/repositories`), which reflects both the
    installation's access and the user's own access.
-   Serve private-repository data (graph, source, chat) only while
    `verified_at` is recent (proposed window: 24 hours; the owner may
    shorten it). When stale, send the user through a quick GitHub
    re-authorization, refresh the records, and discard the token.
-   Process `installation` and `installation_repositories` webhooks
    (signature verified, handled idempotently) so removed repositories,
    uninstalls, and suspensions revoke access immediately.
-   **Stale authorization UX:** when `verified_at` exceeds the approved
    freshness window, block all private-derived data immediately and
    return a stable `REAUTHORIZATION_REQUIRED` response. The UI explains
    that GitHub access must be re-verified and offers a user-initiated
    reauthorization action. Do not silently downgrade the repository to
    public access or reveal cached/private-derived content while stale.
-   **Revocation and permission changes:** process verified installation
    and repository webhooks idempotently; mark affected access records
    revoked/suspended and deny access immediately. Webhooks are not the
    only control: re-verification is still required because webhook
    delivery can be delayed or missed. If a user loses repository access
    without an installation event, the residual exposure is bounded by
    the freshness window. Confirm the exact reauthorization flow and
    webhook coverage during implementation.
-   **Historical private-derived content:** chat answers, citations,
    documentation, graph data, search results, exports, and cached source
    are all private-derived data. After revocation or stale verification,
    deny their retrieval until reauthorization succeeds. On confirmed
    permanent revocation or repository removal, follow the deletion and
    retention policy; do not assume that hiding the source viewer alone
    is sufficient.

### Public repositories and GitHub rate limits

GitHub's documentation sets the unauthenticated REST limit at 60 requests
per hour per originating IP, and the minimum for a GitHub App installation
token at 5,000 per hour. Public repository requests therefore must never
rely on unauthenticated access.

-   **Primary hypothesis (not yet proven):** use a DevMirror-owned
    GitHub App installation as the platform credential for
    public-repository fetches. Do not assume that an installation token
    can read every public repository outside the installation's selected
    repository list merely because the repository is public. Confirm the
    exact permission and endpoint behavior in the required integration
    spike below, against current GitHub documentation and real API
    responses. Until the spike passes, public-repository access through
    this mechanism is an unresolved integration risk. Never fall back
    silently to unauthenticated GitHub API requests.
-   **Required integration spike (first task of slice 2):** verify the
    real end-to-end behavior for a public repository that is not selected
    in the platform installation. Test separately: (1) resolving the
    default branch and commit SHA, (2) reading repository metadata, (3)
    downloading the archive at that SHA, (4) inspecting rate-limit
    headers and resource buckets, and (5) following any archive-host
    redirect and recording its authentication and rate-limit behavior.
    Record exact endpoints, status codes, relevant response headers,
    permissions, and limitations in an ADR without recording tokens.
    Check current official GitHub documentation as part of the spike.
    Do not describe this capability as guaranteed until the spike passes.
-   **If the spike fails:** present options to the owner before
    proceeding. Candidates: (a) a job-scoped credential, which is the one
    exception to the token rules (encrypted, expiry no longer than the job
    timeout, deleted on completion, never logged); (b) fetching archives
    from GitHub's archive host instead of the REST API, after confirming
    how its limits work. Do not adopt either without approval.
-   **Spend few requests:** one metadata request and one archive download
    per analysis; no per-file contents API walks during analysis; no
    search or GraphQL endpoints; conditional requests with ETags where
    useful.
-   **Reuse results:** cache by repository + commit SHA + engine version,
    so repeat analyses of a commit cost no GitHub calls beyond resolving
    the ref.
-   **Throttle gracefully across workers:** all API and worker processes
    must coordinate GitHub rate-limit usage through the existing Redis
    service, keyed by the relevant GitHub App installation identity and
    rate-limit resource. Read and respect GitHub's rate-limit response
    headers, including remaining/reset information and `retry-after`.
    Maintain shared counters/state and a shared backoff deadline so
    multiple workers do not independently retry against an exhausted
    installation limit. Use atomic Redis operations or a carefully
    bounded distributed lock for updates; make coordination resilient
    to worker restarts. Apply per-user quotas as an additional control,
    limit concurrency, account for secondary limits, and use bounded
    exponential backoff with jitter. Record sanitized rate-limit events
    and consumption in `usage_records`; never log credentials. Do not
    add another infrastructure service.
-   **Phasing (rate limits):** design the full Redis-coordinated
    rate-limit scheme in the planning task. For Milestone 1, a single
    worker that reads GitHub's rate-limit headers, honors `retry-after`,
    backs off with jitter, and records usage in `usage_records` is
    enough. Shared cross-worker counters and the shared backoff deadline
    are completed in slice 12, and must exist before running more than
    one worker.
-   **Source viewer:** a view costs two GitHub requests, one of them again
    for a repeated view from the short-lived source cache (Section 6A). At
    most 60 views per minute and user, four at a time, and none, cached or
    not, once GitHub reports fewer than 500 requests left in the hour: those
    are for analyses.

## 7. Knowledge graph

Node types: repository, directory, file, function, class, method,
module, API endpoint, database model/entity, architecture component.

Edge types: CONTAINS, IMPORTS, EXPORTS, CALLS, USES, HANDLES,
DEPENDS_ON, IMPLEMENTS, CONNECTS_TO.

Example:

- `server.ts` IMPORTS `userRoutes.ts`
- `userRoutes.ts` HANDLES `userController.ts`
- `userController.ts` CALLS `userService.ts`
- `userService.ts` USES `User.ts`

Store graph in PostgreSQL initially. Use indexed SQL and recursive CTEs
for traversals. Evaluate a dedicated graph database only after measured
performance needs justify it.

Graph data is immutable per analysis snapshot. Analysis identity
includes repository, commit SHA, and analysis-engine version.

## 8. Database model

Phase 2 created `repositories`, `analysis_runs`, `analysis_files` and
`usage_records` (migration `1797954000000_create_analysis_tables`; ADR
0004), one repository row per user. Deferred: `analysis_jobs` (its state is
in `analysis_runs`), and `description` and `html_url` of `repositories`.
Phase 3 created `symbols` and `analysis_files.parse_status` (migration
`1798023515127_create_symbols`; ADR 0005). Phases 4 and 5 created
`relations`, `external_packages` and `routes`, two columns of
`analysis_files` and `repositories.delete_requested_at` (migration
`1798243200000_create_relations`; ADR 0006). They replace `graph_nodes`
and `graph_edges`: files and symbols are the nodes. Phase 6B created
`insights`, `insight_items`, `symbol_uses` and `personalizations`
(migration `1798372800000_create_insights`; ADR 0008). The groundwork for
texts by an AI created `ai_requests`, `explanations` and
`explanation_groups` (ADR 0009), and "This is wrong" created `text_reports`
(migration `1798804800000_create_text_reports`).

Core tables and responsibilities:

-   `users`: id, email, display_name, avatar_url, created_at,
    updated_at, deleted_at. Login identities live in `auth_identities`,
    not in this table.
-   `auth_identities`: user_id, provider (`google` or `github`),
    provider_user_id, email, email_verified, created_at. Unique on
    `(provider, provider_user_id)`. A user may have several identities.
    This is separate from `github_installations`: signing in with GitHub
    does not by itself grant repository access. No tokens are stored
    here (Section 6B).
-   `access_allowlist` (or an equivalent config mechanism): identifier
    type (verified email or GitHub numeric user ID), identifier,
    added_by, created_at. Used while the product is a private showcase.
-   `github_installations`: GitHub installation ID (unique), account
    login and type, repository selection mode, suspended_at,
    created_at, uninstalled_at. Includes the platform installation
    used for public repositories. Stores no tokens.
-   `user_installations`: user_id, installation_id, verified_at.
    Records that a user was verified (via a transient token) as having
    access to an installation. Never stores tokens.
-   `repositories`: GitHub repo ID, owner_user_id, full_name,
    description, visibility, default_branch, html_url, last_commit_sha,
    delete_requested_at (set: gone for every query, and the worker
    deletes it in the background).
-   `repository_access`: repository_id, user_id, role, granted_at,
    verified_at. Keep ownership separate from access. Private
    repository data is served only while `verified_at` is recent
    (Section 6B).
-   `analysis_runs`: repository_id, commit_sha, branch_name, status,
    analysis_version, started_at, completed_at, error_code, summary.
-   `analysis_files`: analysis_id, path, language, content_hash,
    size_bytes, line_count, is_generated, parse_status,
    reference_status, reference_counts. Unique `(analysis_id, path)`.
-   `symbols`: file_id, position, parent_position, kind, name,
    qualified_name, start_line, end_line, is_exported. Unique
    `(file_id, position)`. No metadata column.
-   `relations`: analysis_id, position, type, source file and optional
    symbol, exactly one target (file, symbol, package or route), method,
    confidence, candidate_group, is_type_only, start_line, end_line,
    occurrences. Composite foreign keys keep both ends in one run.
-   `external_packages`: analysis_id, name. Unique together.
-   `routes`: analysis_id, file_id, framework, method, path, is_complete,
    start_line, end_line.
-   `insights`, `insight_items`: what the flow analysis found in one result:
    the project, and its pages, routes, models, flows, forms and roles as
    size-capped JSON, each with the file it is written in.
-   `symbol_uses`: analysis_id, position, and which function of which file
    uses which. For the change check.
-   `personalizations`: user_id, repository_id, version, items (positions,
    sizes, colors, hidden items and notes). The worker has no access.
-   `ai_requests`: model, created_at, outcome, input_tokens,
    output_tokens. Every request to the AI, counted before it is sent; no
    user. The API has no access.
-   `explanations`, `explanation_groups`: the texts of an AI about one
    commit, unique for repository, commit, engine version, instructions
    and model, with their place in the line. No source code.
-   `text_reports`: AI texts that one user called wrong: user_id,
    repository_id, commit, instructions and model, the texts word for word,
    an optional note. Private, and deleted with the repository. The worker
    has no access.
-   `ai_status`: one row, whether AI is on and since when. The worker writes
    it; `repositories.texts_wanted_at` says that somebody opened an older
    project, so that it gets its texts, too.
-   `architecture_components`: analysis_id, name, component_type,
    description, confidence, metadata.
-   `analysis_jobs`: analysis_id, job_type, status, attempts, progress,
    timestamps, sanitized last_error.
-   `chat_sessions`: user_id, repository_id, title, timestamps.
-   `chat_messages`: session_id, role, content, references,
    model_metadata, created_at.
-   `documentation`: analysis_id, document_type, title, content,
    generated_at, generation_version, evidence.
-   `usage_records`: user_id, operation_type, repository_id,
    analysis_id, units_consumed, created_at.
-   `analysis_findings`: analysis_id, finding_type, severity, title,
    description, file_id, line_number, evidence.
-   `audit_logs`: actor_user_id, repository_id, action,
    resource_type/id, request_id, timestamp, safe metadata.

Important indexes: repositories by owner and GitHub ID; analysis runs by
`(repository_id, commit_sha)`; files by `(analysis_id, path)`; symbols
by `(file_id, position)` (name indexes come with symbol search);
relations by source and by target, each with the type; chat messages by `(session_id, created_at)`; usage by
`(user_id, created_at)`.

Use UUIDs internally. Use JSONB for flexible metadata, not as a
substitute for relational modeling. Enforce repository-scoped
authorization in every query path. Add unique constraints and foreign
keys.

## 9. API contracts

Base path: `/api/v1`.

Authentication:

- `GET /auth/github`
- `GET /auth/github/callback`
- `GET /auth/google`
- `GET /auth/google/callback`
- `POST /auth/logout`
- `POST /auth/sessions/revoke-all` (ends every session of the user;
  added in Phase 1c, ADR 0002)
- `GET /auth/me` (also returns the session's CSRF value)
- `GET /auth/identities` (deferred to a slice after Phase 1c)
- `DELETE /auth/identities/:id` (unlink; never the last identity;
  deferred to a slice after Phase 1c)

Propose the exact flow for linking a second provider while logged in,
and the GitHub App install flow, during planning. Email/password
endpoints are deferred (Section 20, D9).

GitHub webhooks:

- `POST /webhooks/github` (verify the signature header before
  processing; handle idempotently; used for `installation` and
  `installation_repositories` events)

Repositories:

- `GET /repositories` (deferred; the runs list shows the names)
- `POST /repositories` (Phase 2: submits `{ "name": "owner/name" }` and
  starts an analysis; 202 with the run's ID)
- `GET /repositories/:id`
- `DELETE /repositories/:id` (Phase 2; 409 while an analysis is active;
  since Phase 5 202, and the worker deletes in the background)
- `GET /repositories/:id/access`
- `POST /repositories/:id/access` (if sharing is implemented)

Analysis:

- `GET /analysis` (Phase 2: the user's latest 50 runs)
- `POST /repositories/:id/analyze` (deferred; submit the name again)
- `GET /analysis/:id` (Phase 2)
- `POST /analysis/:id/cancel` (Phase 2)
- `GET /analysis/:id/progress` (SSE, deferred; the page polls every 2 s)
- `GET /analysis/:id/files` (Phase 2; pages of 100; `?file=<file ID>` for one)
- `GET /analysis/:id/symbols?file=<file ID>` (Phase 3; pages of 100)
- `POST /analysis/:id/again` (Phase 5; the same commit once more, only for a
  result that a limit cut; 202 with the run's ID)
- `GET /analysis/:id/graph?level=folder|file&within=<path>` (Phase 5; at most
  500 nodes and 2,000 edges)
- `GET /analysis/:id/relations?file=|symbol=&direction=in|out&type=` (Phase 5;
  pages of 100, with evidence)
- `GET /analysis/:id/neighbors?file=&depth=1..5` (Phase 5)
- `GET /analysis/:id/routes` (Phase 5; pages of 100; `?file=<file ID>` for one
  file)
- `GET /analysis/:id/source?file=<file ID>` (Phase 6; the text of one file at
  the analyzed commit, never stored)
- `GET /analysis/:id/overview`, `/flows/:flowId`, `/loose-ends`, `/start-here`
  and `/change-check?file=<file ID>&symbol=` (Phase 6B; `docs/contract`)
- `GET` and `PUT /repositories/:id/personalization?analysis=<ID>` (Phase 6B)
- `GET /analysis/:id/architecture`
- `GET /analysis/:id/dependencies`
- `GET /analysis/:id/impact`

AI and docs:

- `POST /repositories/:id/chat`
- `GET /chat/sessions`
- `GET /chat/sessions/:id`
- `DELETE /chat/sessions/:id`
- `GET /analysis/:id/documentation`
- `POST /analysis/:id/documentation`
- `GET /documentation/:id`

Use consistent JSON errors with stable error codes and request IDs.
Validate all input. Paginate list endpoints. Use secure HTTP-only,
SameSite cookies and appropriate CSRF protection for browser sessions.
Controllers should be thin; business logic belongs in services.

## 10. Queue and worker design

Start with two BullMQ queues, and a third one, `ai`, that is only used if
AI is on (ADR 0009, owner 2026-12-29): `analysis` (one job runs the pipeline
stages in order and records progress per stage) and `cleanup`. Split
into finer-grained queues only when measured need appears. Candidates:
`repository-import`, `repository-scan`, `code-analysis`, `graph-build`,
`documentation`, `ai-tasks`. Use separate concurrency settings per
queue.

Analysis states: PENDING → QUEUED → RUNNING → COMPLETED / FAILED /
CANCELLED. Internal stages: FETCHING, SCANNING, PARSING,
EXTRACTING_RELATIONSHIPS, BUILDING_GRAPH, GENERATING_DOCUMENTATION,
FINALIZING.

Return an analysis ID immediately. Publish progress through SSE; allow
reconnection and status polling. Jobs must be idempotent. Retry
transient errors with exponential backoff and jitter; do not retry
permanent errors indefinitely. Use sanitized failure details.

## 11. Frontend design

Pages/workspaces:

- Homepage with a public example project (signed out)
- Sign in (Google / GitHub)
- Dashboard
- Connect GitHub / repository picker
- Repository workspace
  - Architecture Mirror
  - Codebase Explorer
  - Data Flow
  - Ask DevMirror
  - Documentation
  - Impact Analysis
- Settings

The repository workspace should show repository/branch/commit, analysis
status, navigation, graph, file explorer, selected-node details, and AI
panel. Selecting a graph node should provide contextual information to
the AI panel.

Suggested frontend structure: `src/app`, `components/ui`,
`components/layout`, `components/graph`, `components/code`,
`features/{auth,dashboard,repositories,architecture,explorer,data-flow,ai-chat,documentation,impact-analysis,settings}`,
`hooks`, `services`, `stores`, `types`, `utils`.

A full online IDE is out of scope initially; use source viewer with
line references. It shows plain text; syntax highlighting is deferred
(owner, 2026-12-26; ADR 0007).

## 12. Security and privacy — non-negotiable

-   Never execute repository code or install/run repository
    dependencies.
-   Workers must be isolated, non-root, resource-limited, disposable,
    and have restricted filesystem/network access.
-   Validate archive paths and defend against path traversal, archive
    bombs and oversized files.
-   Do not persist user-level GitHub or Google access/refresh tokens;
    use them transiently, then revoke or discard them. Installation
    tokens stay in memory. Jobs carry IDs, never tokens. No token is
    ever sent to the frontend or logged. Long-lived secrets (GitHub App
    private key, client secrets, webhook secret) live
    in environment variables or a managed secret store. See Section 6B.
-   Never use unauthenticated GitHub API requests for public
    repositories (Section 6B).
-   Use a GitHub App with the minimum permissions needed (read-only
    repository contents and metadata). Do not request broad OAuth
    scopes such as `repo`.
-   Sign-in uses Google and GitHub only for now. Validate OAuth `state`,
    use PKCE where supported, verify Google ID tokens, and allow only
    registered redirect URIs.
-   Link identities automatically only when the provider reports the
    email as verified. Otherwise require the user to be logged in and
    link the provider from Settings. Never allow unlinking the last
    identity.
-   Signing in with GitHub does not by itself grant repository access.
    Repository access comes only from the GitHub App installation and
    backend authorization checks.
-   Restrict access with an allowlist (verified email or GitHub numeric
    user ID), enforced in backend code after login while the product is
    a private showcase.
-   Verify repository authorization on every API request, job, graph
    query, cache hit, and AI retrieval.
-   Prevent cross-user cache collisions and IDOR.
-   Treat repository text/comments/README as untrusted data and possible
    prompt injection. They are never system instructions.
-   Secret-scan and redact before AI context construction.
-   Obtain clear user consent before sending private source to external
    AI providers.
-   Minimize source sent to models; validate citations against actual
    analysis records.
-   Do not use private source or repository metadata for model training
    without explicit approval and consent.
-   Keep third-party scripts and external integrations to the minimum
    required. Do not allow unnecessary third-party code to access
    repository content or private workspace data.
-   Provide disconnect, revocation and deletion workflows.
-   Do not expose sensitive source in logs, telemetry, or error
    messages.
-   Keep authorization decisions in backend code, never delegate them to
    an LLM.

## 13. Performance and cost controls

-   Cache completed analysis by repository + commit SHA + engine
    version, subject to authorization and retention.
-   Initially perform full analysis; implement incremental analysis
    after correctness is established.
-   Later reuse unchanged file results while recalculating affected
    relationships.
-   Enforce maximum repository size, file count, individual file size,
    nesting depth, CPU, memory, wall-clock time, concurrency, and AI
    request quotas. Proposed defaults are in the table below.
-   Ignore generated files, binaries and dependency directories.
-   Delete temporary archives.
-   Keep AI context small and evidence-selected.
-   AI outage must not break static analysis.
-   Cache must never bypass authorization.

### Proposed default limits

These are proposals for the owner to confirm or change in the planning
task. Make every value a validated, configurable environment variable
with the default shown. Exceeding a limit fails the analysis with a
clear, stable error code (or skips the file with a warning, where noted).

| Limit | Proposed default | On exceed |
|---|---|---|
| Archive download size | 50 MB | Reject the repository |
| Total extracted size | 200 MB | Abort (archive-bomb defense) |
| Analyzable files after exclusions | 5,000 | Reject the repository |
| Single file size | 1 MB | Skip the file, record a warning |
| Path nesting depth | 20 | Skip the entry, record a warning |
| Job wall-clock time | 5 minutes (provisional) | Cancel work, mark timed out, run cleanup |
| Worker container memory | 1 GB | Container is killed, job retried or failed |
| Worker container CPU | 1 CPU | Throttled |
| Worker tmpfs size | 512 MB | Job fails, cleanup runs |
| Concurrent analyses per user | 1 | Reject or queue the new request |
| Concurrent analyses overall (initial worker concurrency) | 1 | Jobs wait in the queue |
| Analyses per user per day | 10 | Reject with a quota error |
| Orphaned workspace maximum age | 1 hour | Removed by the sweeper |
| AI questions per user per day (slice 9) | 50 | Reject with a quota error |
| AI answer timeout (slice 9) | 60 seconds | Return a clear timeout message |

All values in this table are provisional starting hypotheses, not
benchmarked guarantees. In particular, the 50 MB archive plus 200 MB
extracted-data ceiling leaves only limited headroom in a 512 MB tmpfs
once temporary files and filesystem overhead are included. Start with
one active analysis job per worker. Before increasing concurrency,
measure peak tmpfs and memory use using worst-case fixtures and calculate
the aggregate budget across all simultaneous jobs. The orphaned
workspace age (1 hour) must stay above the enforced maximum job lifetime
plus shutdown/recovery margin, so the sweeper never removes a workspace
that an active job is still using. The timeout and age relationship must
be revisited together if the job timeout changes.

**Timeout and cancellation behavior:** enforce a wall-clock deadline in
application code; do not rely only on BullMQ lock/stall detection or a
container memory limit. Pass an `AbortSignal` or equivalent cancellation
signal through pipeline stages and stop scheduling new work when the
deadline expires. CPU-bound parser work that cannot observe cancellation
promptly must be bounded and isolated so it cannot stall the API process;
Codex must propose the simplest safe implementation before coding. Mark
the analysis with a stable `ANALYSIS_TIMEOUT` state/error. Never publish
a partial graph as a successful complete snapshot. Preserve partial
diagnostics only if the schema explicitly distinguishes them from a
completed analysis. Cleanup must run through the normal cleanup path and
be recoverable after process restart. Retries must be idempotent and must
not duplicate graph records. Benchmark representative fixture
repositories before treating five minutes as a final limit.

## 14. Deployment and DevOps

Local development uses the Docker Compose topology specified in
Section 4A: frontend, api, worker, postgres, and redis. The api and
worker share one backend image and run different commands.

Initial production deployment: static frontend hosting/CDN; API
container; independently scalable worker containers; managed
PostgreSQL and managed Redis on AWS; a managed secret store; HTTPS;
backups; and centralized logs. This is the approved target shape, not
approval to provision a particular AWS service or incur a charge:
present concrete service options and estimated costs for owner approval
before provisioning. Use bounded ephemeral worker storage for temporary
source archives. Add object storage only if a demonstrated requirement
cannot be met safely with ephemeral worker storage and the owner
approves the service and cost. Use separate credentials/data for local
and deployed environments; there is one deployed environment initially
and no staging environment.
Docker Compose is not a production orchestration requirement. Do not
start with Kubernetes. See Section 4A for Docker security boundaries
and acceptance criteria.

CI pipeline: install dependencies, lint, typecheck, run unit and
integration tests, run security/dependency checks, and build container
images. CI starts in the first slice as a GitHub Actions workflow. Since
the CI scope change (Section 21, "CI: docs-only scope and one run per
PR") it runs on every pull request and on pushes to main only, and a
docs-only pull request runs `format:check` instead of the full job.

CD is added after the first milestone. It deploys to the single AWS
environment described below, runs deployment smoke tests and health
checks, and authenticates with GitHub OIDC (no long-lived AWS keys
stored in GitHub). There is no staging environment initially. Keep a
manual approval gate before production deployment until the deployment
process has been proven reliable.

Monitor API latency/errors, queue depth, job duration/retries, worker
CPU/memory, database connections/slow queries, AI latency/token
use/cost, completed analyses, returning users and analysis failures.

### Showcase deployment on AWS (owner decision)

The product is deployed to AWS so it can be presented at competitions as a
real production-style system. It is not publicly accessible; the access
allowlist controls who can sign in.

- **Shape:** frontend on static hosting/CDN, API and worker as separate
  containers from one image, managed PostgreSQL, managed Redis. Present
  the specific AWS service options with estimated costs and get approval
  before choosing or provisioning anything. Never create AWS resources
  without approval.
- **One deployed environment** plus local development. A second
  environment doubles cost for no benefit at this scale.
- **Create the AWS account late.** AWS's current Free plan for new
  accounts runs up to 6 months from account creation or until credits are
  used, whichever is first, and is meant for evaluation, not sensitive
  data. Verify the current terms before signing up.
- **Data rule on the Free plan:** demo with public repositories or the
  owner's own repositories. Do not analyze other people's private code
  there.
- **Cost control:** set an AWS budget and billing alert on day one, enable
  MFA on the root user, create no root access keys, and tear down or
  snapshot managed databases between demos. Infrastructure as code
  (Terraform or AWS CDK, proposed by Codex and approved by the owner)
  makes switching on and off repeatable.
- **Fallback:** keep a recorded 2-3 minute demo of the full flow in case
  the live demo fails.

## 15. Reliability and error handling

-   GitHub authorization expires: require reconnect.
-   Repository deleted: mark unavailable.
-   GitHub rate limit: delay/retry.
-   Oversized repository: reject clearly.
-   Parser fails on one file: partial analysis with warning where safe.
-   Entire analysis fails: preserve sanitized error.
-   Redis unavailable: stop accepting expensive jobs safely.
-   AI unavailable: static analysis remains available.
-   Worker crash: retry recoverable idempotent job.
-   Database unavailable: fail safely and alert.
-   Revoked access: stop future retrieval and honor retention/deletion
    policy.

## 16. Testing

Test unit, integration, API, worker, security, frontend, end-to-end and
performance behavior.

Use fixture repositories:

1. Small MERN application.
2. React + TypeScript project.
3. Python backend.
4. Larger monorepo.
5. Unfamiliar open-source project.

**Milestone 1 acceptance tests:**
- Each slice has explicit acceptance criteria and tests before it is
  marked complete; record test commands and actual outcomes.
- Public repository import using authenticated GitHub App access.
- Public-repository analysis never uses unauthenticated GitHub API
  requests.
- Supported JavaScript/TypeScript file discovery and safe archive
  filtering.
- Function, class, import, export, and supported relationship
  extraction.
- Meaningful knowledge graph for the analyzed commit and engine
  version.
- Architecture nodes navigate to source at the analyzed commit.
- No cross-user access; authorization is checked on every relevant
  request and cache read.
- Same commit/engine version reuses a successful analysis.
- Archive traversal and oversized archive attacks are prevented.
- Repository code is never executed and repository dependencies are
  never installed.
- Worker cleanup is safe after success, failure, timeout, and
  cancellation (the per-job directory is always removed).
- A single worker respects GitHub rate-limit headers and `retry-after`,
  and backs off with jitter.

**Later milestone acceptance tests:**
- Authorized private repository import and installation ownership
  verification.
- Revoked or stale private-repository access blocks source, graph,
  chat history, citations, cached answers, and other private-derived
  content until re-authorization.
- AI answers cite valid source locations; private source is not sent to
  an external provider without consent and secret redaction.
- Generated documentation is grounded in the analysis snapshot.
- Static impact detection reports evidence and uncertainty honestly.
- Retries do not duplicate graph records.
- No user-level GitHub or Google access/refresh token is stored in the
  database, Redis, or logs.
- Spoofed `installation_id` values are rejected.
- Worker cleanup also recovers after a worker restart, and orphaned
  workspaces are swept (slice 12).
- GitHub rate-limit state and backoff are coordinated across multiple
  workers through Redis (slice 12).

## 17. Implementation roadmap

Build in vertical slices, not all modules simultaneously.

**Phase 0 - Validation (owner task, not Codex):** before heavy
investment, show mockups or a landing page to about 10 developers, ask
how they understand unfamiliar codebases today, and review competing
tools. Record what you learn and adjust scope if needed.

**1a. Foundation:** monorepo, TypeScript setup, Docker Compose,
PostgreSQL, migrations, Redis, health-checked API, and basic CI
(GitHub Actions: lint, typecheck, tests, image build). No
authentication yet.

**1b. Public GitHub App access spike:** configure the
platform-owned GitHub App installation and verify authenticated access
to public repositories using the integration spike in Section 6B. Resolve
repository metadata and commit SHAs; do not implement private-repo user
authorization as a prerequisite for this milestone.

**1c. Authentication:** Google + GitHub sign-in with backend
allowlisting and server-side sessions. Sign-in is distinct from
repository authorization. Compare auth libraries first (D9). Owner
decisions (2026-12-14, ADR 0002): hand-rolled with Node `crypto` and
`fetch` (no new dependency); sessions in PostgreSQL; GitHub sign-in
through the existing GitHub App's user authorization; Google scopes
`openid email` only; no session signing secret; `/auth/identities`
link/unlink deferred to a later slice; `POST /auth/sessions/revoke-all`
added; an enforced owner-only gate, which stays until an ADR 0002 amendment
removes it (the PostgreSQL least-privilege roles, ADR 0003, do not lift it).

2.  **Repository scanner:** retrieve a public repository archive at the
    resolved commit SHA, validate it safely, discover files, and apply
    filters and resource limits.
3.  **AST parsing and symbol extraction:** JavaScript/TypeScript only.
4.  **Relationship extraction:** imports, exports, calls, routes, and
    other statically detectable relationships; label inference and
    uncertainty honestly.
5.  **Knowledge graph storage and queries:** persist an immutable
    snapshot keyed by repository, commit SHA, and engine version.
6.  **Architecture graph UI and source navigation:** interactive graph,
    file tree, and clickable source files fetched at the analyzed commit.

**Phase 6B - understand a MERN app** (owner, 2026-12-27; ADR 0008).
A student opens an unfamiliar MERN project and understands what it is
made of, how a request travels, and what depends on what. Never guess:
what cannot be traced is an explicit gap with a reason. Built on the
branch `flow-analysis` and merged with one pull request when the owner
asked for it (2026-12-27). The new UI followed in its own pull request (#57).

-   Stage 1, data format: types in `packages/shared/src/flows.d.ts`, the
    guide and hand-traced samples in `docs/contract`. Later changes only add,
    and are listed in the guide.
-   Stage 2, analysis: the project type with evidence, also with several
    frontends; a role with a reason for every file; pages of React Router;
    the requests that a page can start; routes with mounts, routers and
    checks; the flow from the page to the function that waits for the answer,
    with every ending; the names of the fields that travel; what happens if a
    step fails; logins and roles; loose ends (always "possible"); at most
    five files to read first; the change check ("could", never "will");
    sentences from templates, no AI; a clear reason if it is not MERN.
-   Text rule: the scanner may also return messages of traced answers (at
    most 200 printable characters, "…" for inserted parts, nothing that looks
    like a secret), also those that a page shows by itself when a traced request
    fails, names of request fields and of login roles, and paths of pages and
    routes. The owner confirmed role names and texts of pages on 2026-12-27.
-   Stage 3, storage and API: a new engine version, limits, least-privilege
    grants, constraints inside one run, and personalizations per user and
    repository.
-   Proofs: the analysis reproduces the samples; ten named flows of two
    projects; all flows as right, gap or wrong, with 0 wrong; two unseen
    projects; hostile inputs; can-fail proofs; an independent review;
    measurements. General rules only, never one for a single repository.

**Added to Phase 6B** (owner, 2026-12-28 to 2027-01-01):

-   Explanations by an AI (ADR 0009): what a page, an action or a part of
    the server is for. **Off by default**: only `DEVMIRROR_AI=on` together
    with a key turns them on, and only the worker has the key. Public
    repositories only. The goal is at most 3 of 100 shown texts wrong or
    misleading, and none about a page or a button. No version has met it yet.
    `v6` is the best one and the default (owner, 2027-01-01): of 92 shown
    texts 3 were misleading and 0 wrong, so the goal was just missed; 2 of
    the 3 were about a page or a button. The owner uses it with a few test
    students, always marked "Written by AI". For everybody else AI stays off.
    A second AI as a checker was tried and dropped: it found none of the ten
    bad texts in the test. A check by plain code stays.
-   "This is wrong" at every AI text that is opened: one click hides it for
    this user and shows the facts, with Undo and an optional note. Private,
    saved with the account, deleted with the repository. The owner lists
    their own reports with a command in the terminal; there is no page for it.
    A student in the session of the owner reports as the owner.
-   A homepage with a public example, and a login page of its own.
-   "Quiz me": three to five questions, only from facts that were traced
    without a gap. No AI, and nothing is saved.
-   Optional logins (ADR 0008, point 5): "needs a login" means that nobody
    gets through without one. A check that sends people away is never
    called "open"; the known limits are listed there.

**Milestone 1 acceptance outcome:** a user on the allowlist can select a
public GitHub repository, DevMirror analyzes its JavaScript/TypeScript
code using authenticated GitHub App access, stores a knowledge graph,
and displays an interactive architecture graph with clickable source
files. The first milestone does not depend on private repository
support, AI chat, generated documentation, or impact analysis.

7.  **Private repository support:** GitHub App installation/linking for
    user-authorized private repositories, repository-level access
    verification, webhook-driven revocation, stale-access re-verification,
    and authorization tests for all private data paths.
8.  **Ask DevMirror:** repository-aware AI chat, consent for private
    source sent to an external AI provider, source validation, and
    authorization-aware chat history.
9. **Documentation Intelligence:** documentation generation and
    documentation-gap detection using the shared analysis snapshot.
10. **Data Flow and Impact Intelligence:** expand static relationship
    analysis, request tracing where detectable, and impact analysis.
11. **Security hardening and optimization:** limits, cleanup recovery,
    rate-limit coordination, caching, observability, and performance.
12. **AWS showcase deployment:** managed PostgreSQL and Redis, separate
    API and worker containers, CD pipeline, infrastructure as code,
    monitoring, cost controls, and demo preparation. Obtain approval
    for service choices and estimated costs before provisioning.

Keep the first milestone to JavaScript/TypeScript repositories only;
add Python after it works. The other product modules remain in the
product vision, but are not prerequisites for Milestone 1.

## 18. Working agreements for Codex

-   Start by reading this document and `AGENTS.md`.
-   Do not generate the entire application in one giant change.
-   Do not silently change product requirements or architecture
    decisions. No monetization, subscription, payment, or billing
    system is in the current scope.
-   Work in small, reviewable vertical slices.
-   Before each phase, inspect the repository and propose a short
    implementation plan.
-   Ask before adding major dependencies, paid services, external
    providers, or changing database architecture.
-   Prefer simple, maintainable solutions appropriate for a solo
    developer. Respect the AWS showcase deployment direction and obtain
    approval before any paid service or resource is selected or created.
-   Explain important decisions in beginner-friendly terms; the owner is
    learning full-stack development and DevOps.
-   Never hardcode secrets. Provide `.env.example` with placeholders and
    document required variables.
-   Never execute untrusted repository code.
-   Add tests for meaningful behavior and run relevant tests/typechecks
    after changes.
-   Report exact files changed, commands run, test results, known
    limitations, and next step.
-   Do not claim tests passed unless actually run.
-   Preserve security and privacy requirements above all convenience.
-   Keep architecture extensible, but avoid premature microservices,
    Kubernetes, or a dedicated graph database.
-   If a requirement is ambiguous or conflicts with this document,
    explain the conflict and ask before making a major decision.

## 19. First task for Codex — planning only

Before writing application code:

1. Read `AGENTS.md` and this entire document.
2. Inspect the current working directory and report whether it is empty,
   partially initialized, or an existing application.
3. Check whether Docker Desktop / Docker Engine and Docker Compose are
   available in the development environment. If unavailable, explain
   what must be installed; do not attempt privileged installation.
4. Review the monorepo layout (Section 4B), Docker layout (Section
   4A), roadmap (Section 17), and resolved decisions (Section 20).
   Identify contradictions and missing decisions. Include the public GitHub App integration spike (Section 6B),
   temporary-workspace cleanup/recovery design, and shared rate-limit
   coordination plan. Design these fully now; the simplified Milestone 1
   versions and the slice 12 completion are described in Sections 6A and
   6B.
5. Propose a phased plan beginning with the foundation and then the
   public-repository analysis milestone. Keep private repository
   authorization and advanced AI modules after Milestone 1, as stated
   in Section 17.
6. Explain each container, its command, dependencies, network access,
   ports, volumes, and environment variables.
7. Identify security risks, cost implications, and what is intentionally
   deferred.
8. Present the plan and wait for approval.

Do not create files, install packages, run migrations, generate code, or
start containers during this first planning-only task unless the owner
explicitly approves implementation.

## 20. Resolved design decisions

Section 19 remains the first task. These decisions were added after a
design review. The owner may override any of them. Confirm them in the
planning response; do not change them silently.

-   **D1 - GitHub integration:** use a GitHub App, not a classic OAuth
    App. Request read-only Contents and Metadata repository permissions,
    plus the read-only account permission needed to read the verified
    primary email at sign-in (confirm exact permission names during
    planning). Users install the app on selected repositories; the
    backend mints short-lived installation tokens on demand. User
    authorization tokens are used transiently and not stored (D13).
    Propose the exact install and authorize flow, and any extra
    endpoints it needs, in the planning step.
-   **D2 - Source storage:** no permanent copy of repository source. Fetch
    on demand at the recorded commit SHA. See Section 6A.
-   **D3 - Chat flow:** interactive chat runs in the API process and
    streams over SSE. Batch AI work (documentation) runs in the worker.
    No separate `ai-worker` container.
-   **D4 - Layout and tooling:** monorepo layout from Section 4B, npm
    workspaces, Vite for the frontend, API on port 4000.
-   **D5 - Queues:** start with `analysis` and `cleanup` only.
-   **D6 - No monetization system:** subscriptions, payment processing,
    and billing features are not part of the current product scope.
    Usage limits are operational cost and abuse controls, not a
    monetization mechanism.
-   **D7 - Repository retrieval:** GitHub archive/contents API at the
    recorded commit SHA. No `git clone`, submodules, or Git LFS.
-   **D8 - MVP scope:** JavaScript/TypeScript repositories only for the
    first milestone.
-   **D9 - Authentication:** Google and GitHub sign-in only. Email and
    password is deferred until the owner has a domain and an
    email-sending service. Identities live in `auth_identities`,
    separate from `github_installations`. Auto-link only on
    provider-verified email. Access is limited by an allowlist.
    Sessions are server-side, in HTTP-only cookies. Codex compares
    auth libraries (for example Passport.js and Better Auth) and
    justifies a choice; the owner approves.
-   **D10 - Container conventions:** dev and prod Docker targets,
    Debian-slim base images, one-off migrations, Redis with `noeviction`
    and AOF, and the worker hardening settings. See Section 4A.
-   **D11 - Showcase deployment:** AWS, managed PostgreSQL and Redis,
    separate API and worker containers, a single deployed environment,
    late account creation, teardown between demos, infrastructure as
    code, and no staging environment initially. See Section 14.
-   **D12 - Architecture stays a modular monolith.** Keep strict module
    boundaries: a module never reads another module's tables directly
    and talks to others through service interfaces, so extraction stays
    possible later. Revisit microservices only on measured evidence:
    (a) a component must scale independently in a way that more worker
    replicas cannot solve; (b) a component needs a different runtime
    (for example a parser in another language), in which case extract
    only that component as a narrow service; (c) several developers are
    blocked by a shared deployment. Do not split for appearance.
-   **D13 - Token minimization:** DevMirror stores no user-level GitHub
    or Google access or refresh tokens. Tokens are used in memory only
    for the required identity/access verification, then revoked or
    discarded. GitHub user access-token provider validity (approximately
    8 hours when expiration is enabled) and refresh-token validity
    (approximately 6 months when issued) are not DevMirror retention
    periods. Installation tokens are valid for approximately 1 hour
    and live in memory only. Jobs carry IDs, not tokens. Access to
    private repositories is tracked with `verified_at` timestamps and
    webhooks, and re-verified through quick GitHub re-authorization when
    stale (proposed window: 24 hours). Any exception needs owner
    approval. See Section 6B.
-   **D14 - Public repository access:** public repositories are never
    fetched using unauthenticated GitHub API requests. The primary
    hypothesis is a platform-owned GitHub App installation token, but
    access to public repositories outside the installation's selected
    repository list is not treated as guaranteed until the required
    integration spike verifies commit resolution, metadata, archive
    download, rate-limit headers, and archive-host behavior. Coordinate
    rate limits across workers through Redis before running multiple
    workers. If the spike fails, present alternatives and obtain owner
    approval before changing the credential or retrieval model. Spend
    few requests, reuse results, and throttle gracefully. See Section 6B.

## 21. Progress checklist

Update after each completed slice.

-   [ ] Phase 0: validation with potential users
-   [x] 1a. Foundation: monorepo, TypeScript, Docker Compose, PostgreSQL,
        Redis, health-checked API, basic CI. Completed 2026-12-13: every
        sub-item below is done and all 13 Docker acceptance criteria have
        a recorded proof (Section 4A). The last pull requests, #17
        (heartbeat-probe wait) and #18 (criteria 2 and 9), were
        rebase-merged into `main`; CI passed on GitHub Actions on `main`
        after the last merge: run 49128866940 at `45804f2`.
    -   [x] 1a.1 Project scaffolding: npm workspaces, React + Vite, Express health API, shared types, quality tooling, and frontend/API development containers.
    -   [x] 1a.2a PostgreSQL service and API readiness (completed
        2026-12-06; owner-accepted after a successful first local run).
        -   Implementation: Compose `postgres` service pinned to
            `postgres:18.7-bookworm` with the named volume
            `postgres_data` at `/var/lib/postgresql` (the PostgreSQL 18
            path), `pg_isready` health check, and host port bound to
            `127.0.0.1:5432` only. API `pg` connection pool (max 5,
            2 s connect timeout). `GET /api/v1/health` is liveness;
            `GET /api/v1/ready` runs `SELECT 1` (2 s query timeout,
            2.5 s overall deadline) and returns 503 with a generic body
            when PostgreSQL is unavailable. The API health check uses
            `/ready`, and the API waits for a healthy PostgreSQL.
        -   Decisions: the database password lives in a host file
            outside the workspace (default
            `$HOME/.config/devmirror/postgres_password`) and is mounted
            as a Compose file secret into `postgres` and `api` only (since
            ADR 0003: into `postgres` and `db-roles` only);
            `DATABASE_URL` must not contain a password and the API reads
            `DATABASE_PASSWORD_FILE`. All documented Compose commands
            run through `node scripts/dev-compose.mjs`. Restart policy
            `on-failure:3` on every service (bounded, so crash loops stay
            visible). The API dev image starts `tsx watch` directly, not
            through npm, so SIGTERM reaches the application. Migrations,
            Redis, BullMQ and the worker are out of scope for 1a.2a.
        -   Security measures: host-side preflight rejects a secret file
            that is relative, missing, not a regular file, hard-linked,
            or inside the workspace (including through symlinks); it
            requires `.gitignore` and `.dockerignore` (including nested
            `**/` forms) to ignore `.env` and `postgres_password` (since ADR
            0003 also the three role password files); and it
            refuses `-f`/`--file`, `--env-file`, `--project-directory`,
            `COMPOSE_FILE` and `COMPOSE_ENV_FILES`. Running plain
            `docker compose` bypasses the preflight (documented). The
            password is never placed in environment variables, logs,
            images or the frontend container.
        -   Graceful shutdown: stop accepting connections, drain
            in-flight requests for up to 5 s, close the pool within 3 s,
            hard exit at 9 s; Compose `stop_grace_period` is 10 s.
        -   Verification: format check, lint, typecheck, unit tests
            (56 passed, 1 integration test skipped outside Compose) and
            build pass. Live Compose runs (isolated `devmirror-verify`
            project): readiness 200; PostgreSQL stopped gives readiness
            503 while liveness stays 200; recovery to 200; data survives
            database container recreation; no secret in the frontend
            container; in-container integration test passed; API stop
            exits 0 in 439 ms idle and 5,256 ms with a stalled request.
            The CI smoke script, including the new graceful-shutdown
            check, passed when run locally. On GitHub Actions its first
            run failed in the smoke step (run 47617673496, `d2aadf0`);
            after the follow-up fix `9f05d7e` (frontend dependencies
            isolated in Compose) CI passed, including the smoke step
            (run 47620593157, main). Owner's first Ubuntu WSL install: all three
            containers healthy, `/health` and `/ready` returned 200, and
            the frontend reported the API as OK.
    -   [x] 1a.2b Database migrations (completed 2026-12-06;
        owner-accepted after isolated verification).
        -   Scope: migration infrastructure only. No application tables
            yet; each table is added by the phase whose code uses it.
        -   Tool: `node-pg-migrate` 9.0.1 (exact pin), a runtime
            dependency of `@devmirror/api`, used only through its
            programmatic runner. Its `create` command is used only to
            generate empty migration files.
        -   Migrations are plain SQL files in
            `apps/api/src/db/migrations/` with `-- Up Migration` and
            `-- Down Migration` sections. The prod Dockerfile stage
            copies them to `apps/api/dist/db/migrations`, and the runner
            resolves the directory next to its own module (src in
            development, dist in production). Only non-hidden `.sql`
            files are loaded.
        -   Commands (root and API workspace): `migrate` (apply all
            pending), `migrate:down` (exactly one), `migrate:status`
            (informational, exit 0 when status can be read),
            `migrate:check` (exit 1 if anything is pending, the
            migrations table is missing, or an applied file is
            missing), and `migrate:create`. Migrations never run on API
            start. Locally they run as a one-off
            `node scripts/dev-compose.mjs run --rm migrate` (its own service since
            ADR 0003).
            In the production image the command is
            `node apps/api/dist/db/migrate-cli.js up|down|status [--check]`.
        -   Decisions: history table `public.pgmigrations`; all pending
            migrations run in a single transaction; the advisory lock
            fails fast on a concurrent run; order is checked. Readiness
            stays connectivity-only and does not check for pending
            migrations.
        -   Security: credentials come from the existing
            `loadDatabaseConfig()` (password file, no password in any
            URL). The runner receives a connection object, never a
            connection string. Error output redacts the password as
            defense in depth.
        -   Tests: unit tests for argument parsing, runner options,
            status computation, directory resolution (dev and prod), and
            redaction. Gated integration tests each use a uniquely named
            temporary database (`devmirror_migtest_<hex>`): the name is
            pattern-checked, the database is verified after creation and
            `current_database()` is confirmed before migrating, and it
            is always dropped, also after a failed test. The tests
            cover apply/idempotence, roll back and reapply, a failing
            migration rolling back the whole batch, advisory-lock
            fail-fast, and the repository's own migrations round-trip.
        -   Verification: format check, lint, typecheck, unit tests
            (86 passed, 8 integration tests skipped outside Compose) and
            build pass. Isolated Compose run (`devmirror-migverify`, no
            published ports, throwaway secret):
            -   `migrate:check` fails on a fresh database and passes
                after `migrate`
            -   all 8 PostgreSQL integration tests pass
            -   no temporary database remains, including after a
                deliberately failing test
            -   migration history survives PostgreSQL container
                recreation
            -   the production image contains `dist/db/migrate-cli.js`
                and `dist/db/migrations`, and its compiled CLI ran
                `status --check`, `up` and `status` against the isolated
                database
            The CI changes passed on GitHub Actions, including the
            smoke step with the migration checks and the production
            migration-runner check (run 47628002261, `83a945b`, main).
    -   [x] 1a.2c Redis service and API connection (completed
        2026-12-06; owner-accepted after isolated verification).
        -   Scope: the Redis service, the API's Redis client, readiness
            and shutdown. Nothing stores data in Redis yet. BullMQ, the
            worker, and Docker acceptance criteria 5, 7 and 13 remain
            open for the worker slice.
        -   Service: `redis:8.2.12-bookworm`, host port bound to
            `127.0.0.1:6379` only, named volume `redis_data`, AOF with
            `appendfsync everysec`, no RDB snapshots, `maxmemory` 128 MB
            with `noeviction` (256 MB container limit), `protected-mode
            yes`, runs as the non-root `redis` user. The API waits for
            a healthy Redis under Compose.
        -   Secrets: a separate external password file (default
            `$HOME/.config/devmirror/redis_password`), mounted as a
            Compose file secret into `redis` and `api` only. The start
            script writes only the password's SHA-256 hash into an ACL
            file on a 64 KB tmpfs. The health check uses
            `redis-cli --askpass` with the secret file on standard
            input, so the password is never in process arguments or
            environment variables. `REDIS_URL` must not contain
            credentials or query parameters; the API reads
            `REDIS_PASSWORD_FILE`. The preflight applies the PostgreSQL
            secret-file checks to the Redis file and refuses the same
            file for both. The shared secret-file reader lives in
            `apps/api/src/config/secret-file.ts`. (Superseded by the
            per-user Redis access control in 1a.3a: the single
            `redis_password` and the `default` user are retired.)
        -   Client: `ioredis` 6.1.1 (exact pin). Connects in the
            background (API startup never waits for Redis), no offline
            queue, 2 s connect and command timeouts, reconnects forever
            (100 ms doubling to 2 s), sanitized error codes logged at
            most once per 30 s. A custom connector built on ioredis's
            public `AbstractConnector` resolves the host name with
            Node's cancellable `dns.Resolver` (a new query on every
            attempt, `/etc/hosts` not consulted except `localhost`, IP
            addresses without lookup), so a stopped Redis never delays
            process exit.
        -   Readiness: `GET /api/v1/ready` probes PostgreSQL and Redis
            (`PING`, 2 s) in parallel within the 2.5 s deadline and
            reports each as `ok` or `unavailable`; `/health` does not
            depend on either.
        -   Shutdown: drain HTTP for up to 5 s, then close the
            PostgreSQL pool and Redis (`QUIT`, then `disconnect` after
            2 s) in parallel within 3 s, and exit 0 as soon as cleanup
            finishes; failure sets exit code 1; the 9 s hard deadline
            and the 10 s Compose `stop_grace_period` are unchanged.
        -   Tests: unit tests for configuration, the secret-file reader,
            the client options, error logging, closing, readiness, the
            shutdown handler, and the connector (fake DNS server,
            child-process exit checks with an uncancelled-query
            control). Gated Redis integration tests (authenticated
            `PING`, `WRONGPASS`, `NOAUTH`, hashed ACL, configuration
            values, own random key prefix only, never `FLUSHDB` or
            `FLUSHALL`).
        -   Verification: format check, lint, typecheck, build and unit
            tests pass. The full CI smoke script passed in an isolated
            Compose project with throwaway secrets: Redis
            authentication and configuration, loopback binding, secret
            isolation per container, no password in `docker inspect`,
            process arguments, environment variables or logs, Redis
            outage (`/ready` 503, `/health` 200) and recovery without
            an API restart, AOF data surviving container recreation,
            reconnection after Redis's container IP changed, and
            graceful API stops with Redis available and stopped
            (container exit under 5 s; the original `FinishedAt`
            measurement was later replaced by monotonic timing, see "CI
            shutdown checks" below). These CI changes passed on GitHub
            Actions in their own commit (run 47648973396, `4b1a8cb`,
            main) and again with the later shutdown checks (run
            47692151161, main).
        -   PostgreSQL DNS follow-up (implemented): `pg` previously
            resolved its host with the system resolver (getaddrinfo),
            which Node cannot cancel; with PostgreSQL stopped, a pending
            lookup (about 8 s in Docker) delayed process exit after
            cleanup, possibly until SIGKILL. The pool now connects
            through `CancellableDnsSocket` (`apps/api/src/db/socket.ts`)
            via `pg`'s public `stream` option, reusing the cancellable
            lookup now shared in `apps/api/src/net/cancellable-lookup.ts`.
            One resolver per connection, a new query per connection, the
            query cancelled when the socket closes. Two timeouts: the
            2 s connection timeout (`POSTGRES_CONNECT_TIMEOUT_MS`) and a
            3 s DNS backstop (`POSTGRES_DNS_TIMEOUT_MS`, this resolver
            only). The DNS timeout is longer on purpose: with equal 2 s
            timers the resolver sometimes finished first (seen in every
            stalled lookup of the first isolated run), so a pending
            lookup was not reliably cancelled; now pg's connection
            timeout always closes the socket and cancels it. IP
            addresses and Unix sockets skip DNS. Sanitized log lines
            (no host or address) record each lookup's start and a
            cancellation before it finished, numbered per connection.
            TLS certificate checking is unaffected when TLS is enabled
            (the API does not enable TLS yet; tested with an explicit TLS
            configuration). Tests: unit tests (fake DNS, pg's `stream` usage
            pinned, pool timeout and end, child-process exit checks with
            an uncancelled-query control), a gated integration test
            through the real pool, and a gated TLS integration test
            against a throwaway TLS PostgreSQL with a per-run CA
            (verify-full, direct negotiation, wrong host name, IP
            address, unknown CA, parity with pg's own socket). CI adds
            the TLS test and a shutdown check with PostgreSQL stopped:
            it requires the system resolver to still be waiting after
            4 s, sends `/ready` straight to the API, waits for that
            connection's "lookup started" line before SIGTERM, requires
            lookup start < SIGTERM < that lookup's cancellation <=
            "shutdown complete", and requires the container to exit
            within 1 s of "shutdown complete" (Docker's `FinishedAt`;
            superseded, see "CI shutdown checks" below). Verified
            locally: format,
            lint, typecheck, unit tests, build, and the full CI smoke
            step in an isolated Compose project (own name, volumes,
            network, remapped loopback ports, throwaway secrets): lookup
            started 383 ms before SIGTERM, cancelled 1613 ms after it,
            container exit 27 ms after "shutdown complete". A local-only
            control in the same environment: the old pool configuration
            exited 1870 ms after `process.exit(0)`, the new one 12 ms.
        -   CI controlled slow DNS (follow-up): the first GitHub Actions
            run (commit `d28875e`) stopped at the precondition: on
            GitHub's runner the system resolver fails at once for the
            stopped container's name (`getent` exit 2 within about
            1 s), so the old code would not hang there and the check
            could not tell the fix from the bug. The shutdown phase now
            deliberately creates controlled slow DNS inside the
            temporary CI API container: a UDP listener on
            `127.0.0.2:53` that never answers becomes its only name
            server (`/etc/resolv.conf` rewritten in place, root only for
            that write; `timeout:5 attempts:2`). glibc and Node's c-ares
            both read that file, so the old and new code paths see the
            same DNS. This does not test Docker's DNS forwarding itself,
            and changes no Compose configuration or production code. The
            API's Redis connection is confirmed on the Redis server
            before the change (no `/ready` call) and again after it. A
            control in the same container requires the pre-fix pool
            (`new Pool(loadDatabaseConfig())`) to fail the 1 s exit
            limit with a system DNS lookup still pending, and the current
            `createDatabasePool()` to pass it with none. All earlier
            shutdown assertions and thresholds are unchanged. This
            updated workflow has passed local isolated verification
            (full smoke step in a separate Compose project: old pool
            8020 ms with one system DNS lookup pending, new pool 16 ms,
            container exit 36 ms after "shutdown complete") and has
            since passed on GitHub Actions (run 47692151161, main).
        -   CI shutdown checks (verified on GitHub Actions (run 47692151161, main); replace `FinishedAt`): per
            stop, its own SIGTERM and `shutdown complete in <N> ms`
            lines after a log line-count boundary, N < 7 s, exit 0 seen
            by `docker wait` within 7 s, stop < 15 s, all monotonic.
            Scenarios: `tests/ci/graceful-stop.test.sh`.
    -   [x] 1a.2d CI checks for Docker acceptance criteria 8 and 12
        (Slice A, PR #2, merged 2026-12-07; CI green on main, run
        47855163685).
        -   Criterion 8 (no real secrets in the repository or image
            layers): `scripts/ci/scan-image-secrets.sh` unpacks every
            layer of the dev and production images inside a locked-down
            container and searches file names, the run's password files,
            private keys, GitHub tokens and AWS key IDs, plus the image
            configuration and history. A negative control
            (`tests/ci/scan-image-secrets.test.sh`) plants generated
            values and requires each to be found. The allowlist
            (`scripts/ci/image-secret-scan-allowlist.txt`) holds one
            exact path: GnuTLS's built-in public self-test vectors.
        -   Criterion 12 (Redis `noeviction` and AOF, verified with
            `redis-cli CONFIG GET`): CI asserts `maxmemory-policy
            noeviction` and `appendonly yes`.
    -   [x] 1a.3a Redis access-control users (Slice B1, PR #3, merged
        into `main` as `de9831a`/`a8b3f1b`; CI passed on GitHub Actions
        for branch commit `1f4db64`: run 47882001083 (push) and run
        47882099276 (pull request); and on `main` after the merge: run
        47886062081).
        -   Scope: least-privilege Redis users before any BullMQ code.
            The rules come from a live, isolated evidence run (B0):
            MONITOR of the API's connection and of BullMQ 6.7.13 Queue
            and Worker flows, then the proposed rules loaded and the
            same flows rerun with zero denials, plus negative checks.
            Owner-approved (2026-12-07); any change needs approval.
        -   Rules (`compose.yaml`, written as hashes to the tmpfs ACL
            file): `default` off (`resetpass`, no keys, `-@all`); `api`
            with no keys and only `+ping +info +client|setinfo`; `ops`
            with keys `devmirror:ci:*` and only `+ping +config|get
            +client|list +get +set +del` (no `acl|*`, no `info`). No
            user has `+@all`. `HELLO`, `AUTH` and `QUIT` need no rule.
            The approved `worker` line (keys `devmirror:bull:*`, the
            Lua commands BullMQ's scripts use) is the baseline for
            Slice B2 and is not shipped here.
        -   Secrets: `redis_api_password` (mounted into `redis` and
            `api`) and `redis_ops_password` (`redis` only), from
            `DEVMIRROR_REDIS_API_PASSWORD_FILE` and
            `DEVMIRROR_REDIS_OPS_PASSWORD_FILE`. Redis refuses to start
            if a password is empty, contains whitespace, or is the same
            for both users. The preflight validates each file, requires
            every pair of secret files to differ, requires the new names
            in `.gitignore` and `.dockerignore`, and refuses the retired
            `DEVMIRROR_REDIS_PASSWORD_FILE` (exported or in `.env`) with
            migration guidance. The README documents the owner's
            migration, every command labelled "Ubuntu (WSL)".
        -   API: `REDIS_USERNAME` (required, lowercase ACL name,
            `default` refused) is passed to ioredis with the password
            from `REDIS_PASSWORD_FILE`. The health check runs as `ops`.
        -   CI: the ACL file must equal the approved lines with hashes
            masked inside the container (mode 600, owner `redis`, no
            plaintext password); live refusals for `SET` as `api`, a
            write to `devmirror:bull:*` and `ACL LIST` as `ops`, the
            `default` user and a wrong password (`AUTH failed:
            WRONGPASS`) and no credentials (`NOAUTH`), each with an
            anchored error prefix and a positive control (PONG/OK)
            through the same path; at least one Redis connection comes
            from the API container and all of them are `user=api`; a
            running `redis-cli` shows no password in its arguments, its
            environment or host processes; the gated Redis integration
            test runs as `api` and checks its denials. Configuration
            checks run as `ops`.
        -   Password files: the Redis start script strips trailing line
            breaks exactly like the API (`/[\r\n]+$/`, so CRLF files
            work on both sides); `redis-secret-parity.test.ts` runs the
            start script's block from `compose.yaml` and the API loader
            on 16 inputs and requires identical results. The image scan
            ignores a CR at line end in password files; negative-control
            case 6 covers the ops password file (CRLF and blank line).
        -   Image secret scan: file names `redis_*_password`, the new
            secret variables, and the private-key pattern
            `(\r?\n|(\\r)?\\n)` after the header, which also finds keys
            written with an escaped newline (JSON, environment strings).
            New negative-control cases: escaped `\n` and `\r\n` must
            match; a double-escaped `\\n` and a 39-character body must
            not.
    -   [x] 1a.3b Redis worker ACL user (Slice B2a, PR #4, merged into
        `main` as `9deef9d`/`0f3eb92`; CI passed on GitHub Actions for
        branch commit `ee18383`: run 47895698588 (push) and run
        47895770412 (pull request); and on `main` after the merge: run
        47897666661).
        -   Scope: the owner-approved `worker` line from B0, exactly:
            keys `devmirror:bull:*`, `-@all`, `+ping +info
            +client|setname +client|setinfo +evalsha +eval +bzpopmin`
            and the 60 data commands BullMQ's Lua scripts run. No
            `+hello/+auth/+quit` (always allowed), no `KEYS`, `SCAN`,
            `CONFIG`, `ACL`, `FLUSH*` or pub/sub. Nothing logs in as
            `worker` yet; the worker process is Slice B2b.
        -   Secret: `redis_worker_password` from
            `DEVMIRROR_REDIS_WORKER_PASSWORD_FILE`, mounted only into
            `redis` (in B2b also into the worker, and nowhere else).
            Redis refuses to start unless the api, ops and worker
            passwords all differ (`distinct_hashes` block, tested in
            `redis-secret-parity.test.ts` for every pair). The preflight
            requires four distinct secret files (all six pairs) and the
            new name in `.gitignore`/`.dockerignore`; the image scan
            covers the new variable (negative-control case 7).
        -   CI: the ACL file must hold four lines; worker positive
            controls (`PING`, `SET`/`DEL` on `devmirror:bull:*`) and
            refusals with `^NOPERM ` for a write to `devmirror:ci:*`,
            `KEYS`, `SCAN` and `ACL LIST`; `redis_worker_password` is
            present in `redis` and absent from `frontend`, `postgres`
            and `api`.
        -   Left for B2b: the shutdown-handler refactor, `bullmq`, the
            worker process and Compose service, the probe job and its
            migration, and the gated BullMQ integration test as
            `worker`. Left for Slice C: the worker hardening, no-port,
            graceful-stop and probe-flow CI proofs.
        -   KNOWN GAP, CLOSED 2026-12-22 (ADR 0003): the API and worker
            used the bootstrap superuser role devmirror. They now log in
            as `devmirror_api` and `devmirror_worker`.
    -   [x] 1a.3c BullMQ worker (Slice B2b, PR #5, merged into `main`
        as `f437abc`; CI passed on GitHub Actions for branch commit
        `467109a`: run 47986294115 (push) and run 47986365144 (pull
        request); and on `main` after the merge: run 47987689298).
        -   Shutdown: `createSignalShutdownHandler` (label, single run,
            unref'd hard deadline, monotonic "<label> shutdown complete
            in N ms") shared by the API and the worker; the API's
            behaviour and tests are unchanged.
        -   Dependency: `bullmq@6.7.13`, exact, `apps/api` only;
            installed in a throwaway Node 24.23.0 / npm 11.21.3
            container with `--ignore-scripts`. No allowScripts entry at
            the time, so a normal `npm ci` still ran msgpackr-extract's
            install script until 1a.3d denied it;
            one `ioredis@6.1.1`; `npm audit --audit-level=high` clean;
            the lockfile only adds packages.
            `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` on the worker
            service (so in the gated test too).
        -   Worker (`apps/api/src/worker.ts`): BullMQ workers for
            `analysis` and `cleanup`, concurrency 1, prefix
            `devmirror:bull`, Redis user `worker` (enforced in code),
            3 attempts with exponential backoff, bounded job history.
            Heartbeat file on `/tmp`, written only while Redis answers
            PING, both workers run and no error event was reported.
            Shutdown: stop the heartbeat, `close()` for up to 5 s (BullMQ
            6 cannot force a pending close; an unfinished job is
            recovered as stalled later), then PostgreSQL and Redis
            within 3 s; hard deadline 9 s. Never runs migrations
            (import-graph test).
        -   Compose `worker`: the api image (dev target), another
            command; no ports, `read_only`, `/tmp` tmpfs, user
            `1000:1000`, `cap_drop: ALL`, `no-new-privileges`, 1 GB,
            1 CPU, 256 pids; only `apps/` and `packages/` mounted,
            read-only (node_modules and root configuration come from
            the image, so there is no worker dependency volume); secrets
            `postgres_password` (since ADR 0003: `postgres_worker_password`)
            and `redis_worker_password` only;
            heartbeat health check.
        -   Probe (TEMPORARY SCAFFOLDING): job `probe` on `analysis`,
            migration `1796671288817_create_worker_probe_results` (the
            first migration), and the command
            `node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts`, run
            in the worker container without npm. The cleanup queue and
            any other analysis job fail as unrecoverable stubs.
        -   Tests: unit tests (connection options, queues, probe,
            processors, CLI arguments, heartbeat, worker shutdown,
            import graph); the gated `worker.integration.test.ts` runs
            in the worker container as `worker` against the real ACL
            file: add + duplicate, retry with backoff (>= 250 ms measured
            in the processor), delayed state, unrecoverable failures,
            lock extension beyond lockDuration, stalled-job recovery,
            `close()` during an active job, and completed-job trimming.
            Any worker or queue "error" event fails it. The repository-
            migrations integration test and the production-image
            migration check now require the probe migration (they
            passed trivially with an empty directory).
        -   CI (B2b only): the worker must be healthy in `up --wait`;
            the gated worker integration test; one probe end to end
            checked in PostgreSQL; `redis_worker_password` present in
            `redis` and `worker` only; the worker has no other secret;
            worker processes are scanned for passwords.
        -   Left for Slice C: the worker CI proofs, tracked as the
            separate unticked entry 1a.3f below (after the smoke-step
            split, 1a.3e). 1a.3c is complete without them.
        -   Tracked items: remove the probe scaffolding
            (`worker_probe_results`, `jobs/probe.ts`, the probe command)
            once real analysis tables exist; the dedicated least-privilege
            PostgreSQL role is done (ADR 0003);
            worker ACL minimization: the worker line includes commands
            the integration suite never uses (for example +pexpire);
            prune with measured evidence in a separate reviewed change;
            the production worker needs
            `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` (the prebuilt
            msgpackr native addon is installed in the production image
            too; denying msgpackr-extract's install script does not
            remove it): since C2c the production image sets it, the
            worker refuses to start without it, and smoke step 19 (R6,
            R11) checks both on the production image.
    -   [x] 1a.3d Dependency install-script policy (PR #6, merged
        into `main` as `026c8a9`..`cdcaf5b`; CI passed on GitHub Actions
        for branch commit `d2d497c`: run 48012560973 (push) and run
        48012576320 (pull request); and on `main` after the merge: run
        48013649409).
        -   Policy (npm 11.21.3): the root `package.json` `allowScripts`
            denies the only two locked install scripts, `esbuild`
            (postinstall) and `msgpackr-extract` (install), name-only
            `false`; `.npmrc` sets `strict-allow-scripts=true`, so any
            other unreviewed dependency install script fails `npm ci`
            and `npm install` (`ESTRICTALLOWSCRIPTS`, before anything is
            installed) instead of running with a warning. Approvals, if
            ever needed, are exact-version pins (`"pkg@1.2.3": true`)
            and need owner approval.
        -   Evidence (throwaway Node 24.23.0 / npm 11.21.3 containers):
            no script runs during `npm ci`; format, lint, typecheck,
            tests, build, `tsx`, the vite dev server and the gated worker
            integration test (isolated Compose project) pass. esbuild
            loads its binary from `@esbuild/<platform>` at runtime
            without its postinstall; fallback if that ever breaks:
            `"esbuild@0.28.2": true` (measured: runs only esbuild's
            postinstall). msgpackr's prebuilt native addon is still
            installed and stays off only through
            `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`.
        -   Enforcement: each Dockerfile `npm ci` (api dependencies, api
            prod, web dependencies) refuses to run unless
            `strict-allow-scripts` is `true` and
            `dangerously-allow-all-scripts` is `false`. CI runs
            `scripts/ci/check-install-script-policy.mjs` before `npm ci`:
            the strict line and no bypass in `.npmrc`; the effective npm
            configuration (including `npm_config_*` variables); no
            workspace `allowScripts`; and an EXACT match of the root
            `allowScripts` map, so any policy change edits the guard in
            the same diff. The guard first requires `npm --version` to
            be exactly 11.21.3 (and `engines.npm` to match): an older npm
            echoes unknown `.npmrc` keys (npm 10.9.4 prints
            `strict-allow-scripts=true` without enforcing it), so the
            configuration check could pass vacuously.
        -   Negative controls: `tests/ci/install-script-policy.test.sh`
            (in CI, 13 cases) fails the guard for ten weakened copies or
            environments (including an npm that is not exactly 11.21.3
            and a changed `engines.npm`), and requires `npm ci` to fail with
            `ESTRICTALLOWSCRIPTS` for a scratch local dependency whose
            postinstall writes a marker (never written), with a positive
            control that the marker is written under
            `--dangerously-allow-all-scripts`. Shown locally: with the
            strict line removed the test fails; a Docker build with the
            strict line removed fails at the Dockerfile assertion.
    -   [x] 1a.3e CI smoke-step split (refactor, no behaviour change;
        PR #7, merged into `main` as `610057d`..`5465497`; CI passed on
        GitHub Actions for branch commit `1f15db5`: run 48024075884
        (push) and run 48024388347 (pull request); and on `main` after
        the merge: run 48026200906).
        -   The single smoke step became twelve workflow steps
            (`Smoke: …`), one per script `scripts/ci/smoke/01-…12-*.sh`,
            in the same order, with the code moved verbatim. Shared:
            `lib.sh` (shell options, Compose command, helpers) and
            `graceful-stop.sh` (sourced by steps 10-12). No check, limit
            or order changed, none was added, and the only changed
            message is the diagnostics group title (below).
        -   Plumbing the split requires: the former EXIT trap's
            diagnostics run in a `Smoke diagnostics` step (only after a
            failed smoke step, before the cleanup step; its group title
            no longer shows the exit code); its TLS removal is step 04's
            own EXIT trap; teardown is the existing `Clean up
            integration services` step (a failed teardown now fails that
            step instead of the smoke step); the API container id passes
            from step 09 to steps 10-12 through `$GITHUB_ENV`.
        -   Proof: the old block and the flattened new scripts differ
            only by that plumbing (full-text diff); the ordered assertion
            inventory is identical; a local replay of the old and new
            workflow prints the same ordered check lines; one broken
            assertion each (Redis ACL, shutdown timing, secret isolation)
            fails in the expected step.
        -   `tests/ci/graceful-stop.test.sh` now sources
            `scripts/ci/smoke/graceful-stop.sh` (the real code) and fails
            unless steps 10, 11 and 12 each source it.
        -   Tracked item: the gated PostgreSQL integration tests inherit
            the app's 2 s pg connect timeout (`POSTGRES_CONNECT_TIMEOUT_MS`)
            and can fail under extreme CPU starvation (observed at
            0.04-0.06 CPU in 2 of 6 loaded runs after the 30 s test bound
            in `migrations.integration.test.ts`); not observed on GitHub
            or on the owner's machine; deliberately not changed there.
    -   [x] 1a.3f Worker CI proofs (Slice C, after 1a.3e; the proofs
        left open by 1a.3c). Completed 2026-12-11: PRs #9 to #15
        (C1a, C1b, C2a-1, C2a-2a, C2a-2b, C2b, C2c) rebase-merged into
        `main`; CI passed on GitHub Actions on `main` after the last
        merge: run 48802825978 at `cfee93c`. Split after a local spike (2026-12-08) into
        seven pull requests (C1a to C2c), each on its own branch from `main`:
        -   C1a (branch `worker-ci-proofs-c1a`): smoke steps 13-16 on the
            running Compose worker. 13: hardening from `docker inspect`
            (read-only root, `/tmp` tmpfs options compared as a set,
            `cap_drop ALL`, no `cap_add`, `no-new-privileges`, 1 GB, 1 CPU,
            256 pids, user `1000:1000`, not privileged, stop timeout 10 s)
            and no published port (`PortBindings`, `NetworkSettings.Ports`,
            `docker port`); through `docker exec`, every process's uid/gid
            1000, zero capabilities and `NoNewPrivs` 1, the cgroup v2
            limits, `/` read-only, `/tmp` `rw,nosuid,nodev,noexec` and 512
            MiB, and a write to `/workspace` (owned by uid 1000) that fails
            with `EROFS` next to a `/tmp` write that succeeds; the same
            checks must fail for the `redis` container. 14: exactly five
            Redis connections from the worker's address, all
            `user=worker`, two named `devmirror:bull:<base64 queue name>`
            and three unnamed (measured), no `worker` connection from
            elsewhere; the frontend's address (zero connections) and the
            API's (`user=api`) must fail. 15: the retry probe (two logged
            failures, recorded after attempt 3), the duplicate probe
            (`finishedOn` and attempts unchanged) and invalid arguments
            (exit 2, usage text). 16: heartbeat file not rewritten from 7 s
            to 18 s after Redis stops, unhealthy within 75 s, healthy again
            within 40 s of Redis returning (10 local runs: 29.4-33.9 s and
            9.5-14.6 s), no restart, identity exact again. Negative
            controls in CI: `tests/ci/worker-identity.test.sh` and
            `tests/ci/worker-hardening.test.sh`.
        -   [x] Docker acceptance criteria 5, 7 and 13, proved by C1a
            (PR #9, rebase-merged 2026-12-08; green on `main` in CI run
            48111346143 at `82b72a3`):
            -   Criterion 5 (the worker consumes a test BullMQ job and
                persists a result): `Smoke: PostgreSQL, Redis and worker
                integration tests and one probe` (step 03: one probe end
                to end through the running Compose worker) and `Smoke:
                worker probe flows (retry, duplicate, invalid arguments)`
                (step 15: the retry probe recorded after attempt 3 with
                two logged failures, the duplicate processed once).
            -   Criterion 7 (no public host port): `Smoke: worker
                hardening and no published ports` (step 13: no
                `PortBindings`, no published `NetworkSettings.Ports`,
                empty `docker port`; the same checks must fail for
                `redis`), with the negative control `Verify the worker
                hardening checks refuse weakened settings` (a published
                port must fail).
            -   Criterion 13 (worker hardening): the same step 13 (the
                configuration from `docker inspect`, and through `docker
                exec` the uid/gid, capabilities, `NoNewPrivs`, cgroup v2
                limits, read-only root, `/tmp` tmpfs options and an
                `EROFS` write) and its negative control (32 weakened
                copies, each failing with its expected message).
        -   C1b (branch `worker-ci-proofs-c1b`): dev worker stops in smoke
            steps 17 (stop 1, idle) and 18 (stop 2, an active job held by
            a table lock and released 2000 ms after the worker's SIGTERM
            line), checked by `scripts/ci/smoke/worker-graceful-stop.sh`.
            Under `tsx watch` a stop passes only with exactly one SIGTERM
            line and then exactly one "shutdown complete in N ms" line
            after a log boundary taken before the stop, no tsx "Force
            killing" line (tsx exits 0 after a force kill, so exit 0 alone
            proves nothing), no abandonment, "shutdown failed" or deadline
            line, exit code 0 from `docker wait` and `docker inspect`, the
            container's exit less than 5000 ms after this stop's SIGTERM
            line (before tsx's force-kill 5 s after SIGTERM), the stop
            command within 15 s and the worker healthy again within 60 s.
            The 5 s window uses the Docker daemon's own times only:
            `.State.FinishedAt` minus the `docker logs --timestamps` time of
            the SIGTERM line, both converted to epoch nanoseconds and
            rounded up to whole milliseconds. It is not measured from the
            client, whose start-up (the Compose wrapper) once took about
            4 s locally before SIGTERM was even sent.
            Stop 1: N < 2000 ms. Stop 2: exactly one probe INSERT waiting
            on the lock before the stop; 2000 <= N < 5000 ms; while the
            job is held, the heartbeat file is gone and the health command
            exits 1; the release (`pg_terminate_backend`) returns exactly
            one row; the probe is recorded after attempt 1. The heartbeat
            probe and the release are `docker exec` sessions opened before
            the stop and fired through a FIFO, because starting `docker
            exec` at the timed moment took up to 3.7 s locally under load.
            10 local runs: stop 1 N 10-15 ms, SIGTERM line to exit
            39-66 ms; stop 2 N 2090-2153 ms, SIGTERM line to exit
            2146-2192 ms; healthy again 11.5-12.5 s. A scratch step 17
            whose stop command waited 6 s on the client side still passed
            (SIGTERM line to exit 207 ms, stop command 7.7 s). CI also runs
            `tests/ci/worker-graceful-stop.test.sh`: 14 time-arithmetic
            cases (minute, day, year and leap-day boundaries, short
            fractions, rounding up, refused formats) and 18 simulated stops
            on the worker image, including workers that hang until the real
            `tsx watch` force-kills them, which must fail.
        -   C2a: a production worker run step (production image, plain
            `node apps/api/dist/worker.js`, same hardening) with production
            stops 3 (job outlives the 5 s close; spike: exit 0, N about
            7.0 s), 4 (connections stuck; spike: exit 1 at the 9 s deadline,
            seen about 9.37 s) and 5 (Redis stopped), at today's exit codes.
            Every stop step prints N, the exit code from `docker wait`, and
            the time from the SIGTERM line to the exit with its margin. That
            time, including stop 4's margin to Docker's 10 s kill, is
            measured from Docker's own timestamps (the SIGTERM line's
            `docker logs --timestamps` time to `.State.FinishedAt`), not
            from the client, as in C1b; if GitHub ever shows 9.7 s or more,
            or exit 137, the owner gets a proposal before any timeout
            change. The failure line is asserted through "deadline" only
            (it currently ends with a doubled period, fixed in C2b).
            Split after a spike (2026-12-09) into C2a-1 and C2a-2.
        -   C2a-1 (branch `worker-ci-proofs-c2a-1`): smoke step 19, the
            production worker run, checked by
            `scripts/ci/smoke/production-worker.sh`. "Build API production
            image" and "Verify migration runner" now run right after step 18,
            while the stack is up. Step 19 stops the Compose worker (it stays
            stopped) and starts `devmirror-api:ci` with `docker run` as
            `node apps/api/dist/worker.js` on `devmirror-ci_default`, with
            the worker service's hardening, secrets (read-only mounts) and
            environment, plus `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`
            (passed with `-e` until C2c put it in the image). Proofs: R1 parity with the stopped
            Compose worker over an explicit field list and every environment
            value except `NODE_ENV` (values never printed); R2-R4 the step 13
            hardening checks, with H14 writing into `apps/api/dist`, the only
            uid-1000 directory of the production image
            (`worker_hardening_write_dir`, default `/workspace`), and a live
            control that H14 in `/workspace` fails; R5 PID 1 `docker-init`,
            exactly one `node apps/api/dist/worker.js`, no tsx, `NODE_ENV`
            production; R6 msgpackr native acceleration off, and on for an
            exec with the variable false (the add-on is in the image); R7 the
            health command is `worker_health_js` (stored as CMD-SHELL), healthy
            within 60 s, and the stored command run in one-off containers
            exits 1 with no heartbeat file and with one 21 s old, each beside
            a fresh file that exits 0; R8/R9 the step 14 identity (5
            connections, 2 named, 3 unnamed, measured the same as the Compose
            worker; none from elsewhere, so the production worker is the only
            consumer) with the frontend and API live controls; R10 a probe
            through `dist/jobs/probe-cli.js` recorded after attempt 1. The
            container is never removed by step 19 (diagnostics print its
            state and logs); the cleanup step removes it first, because
            `compose down` exits 0 but leaves the network while it is
            attached, and then requires `devmirror-ci_default` to be gone. 10
            local runs: healthy 10.45-11.49 s (median 10.66 s), step 17.8-23.7
            s. `DEVMIRROR_CI_PRODUCTION_IMAGE` (never set in CI) lets a local
            run use another tag than `devmirror-api:ci`.
        -   C2a-2: production stops 3, 5 and 4 (in that order) and their
            simulation cases, with the limits measured in the C2a spike.
            Split after a spike (2026-12-10) into C2a-2a (the checks and
            their simulation) and C2a-2b (the smoke steps). In that spike,
            draft steps 20-22 passed 10 of 10 runs on the real production
            worker, and 3 of 3 under CPU load. Unloaded: stop 3 N 6536-6638
            ms, SIGTERM line to exit 6546-6651 ms, exit 0; stop 5 N 3-5 ms,
            11-18 ms, exit 0; stop 4 exit 1 at 9008-9011 ms, with the
            abandonment, failed and deadline lines at +5001-5005,
            +8003-8006 and +9001-9003 ms after the SIGTERM line. Loaded
            (not in those ranges): stop 4 at 9017-9061 ms, lines at
            +5004-5008, +8005-8006 and +9000-9002 ms. The spike's live
            mutations ran on those draft steps, which are not in C2a-2a;
            one of them (S3-10) proves a check, not a live stop. The live
            mutation proofs are redone in C2a-2b.
        -   C2a-2a (branch `worker-ci-proofs-c2a-2a`): the production stop
            checks and their simulation, no smoke step yet.
            `scripts/ci/smoke/worker-graceful-stop.sh` gets a stop profile
            whose defaults are today's dev stops 1 and 2 (steps 17 and 18
            unchanged): `worker_stop_label`, `worker_stop_via` (compose, or
            plain `docker stop` so the container's StopTimeout is tested),
            `worker_stop_expected_exit`, `worker_stop_exit_min_ms` and
            `worker_stop_exit_limit_ms` with their reasons,
            `worker_stop_kill_advice` (exit 137), `worker_stop_abandon_expected`,
            `worker_stop_outcome` (complete, or deadline: no complete line,
            one failed line asserted through "deadline", one deadline line,
            in the order SIGTERM, abandonment, failed, deadline by Docker's
            timestamps) and `worker_stop_hold_release` (never: the job stays
            held and the heartbeat probe must finish within the hold time).
            `scripts/ci/smoke/production-worker-stop.sh` holds
            `production_stop_profile` 3, 4 and 5: stop 3 exit 0, one
            abandonment line, SIGTERM line to exit below 9000 ms (N 6000-8000
            ms in the step); stop 5 exit 0, below 5000 ms (N below 3000 ms);
            stop 4 exit 1, 8500 <= t < 9700 ms, and an exit 137 message that
            asks for a proposal before any timeout change.
            `tests/ci/worker-graceful-stop.test.sh <image> production` (new
            CI step "Verify the production worker stop checks refuse bad
            shutdowns", on `devmirror-api:ci`) first requires the compiled
            files of the production image to contain every text the
            simulation imitates, then runs 13 simulated stops (plain node,
            `--init`, StopTimeout 10, plain `docker stop`): 4 that must pass
            (stop 3, stop 4 with the doubled and with a single period, stop
            5) and 9 that must fail with their messages. The 32 dev cases
            are byte-identical; the dev suite's verdicts were identical on
            main and the branch, and every other line too except the
            detail lines of "does not wait for the active job (complete at
            once)", whose worker exits about 30 ms after SIGTERM and races
            the heartbeat probe on unchanged main as well.
        -   C2a-2b: smoke steps 20 (stop 3), 21 (stop 5) and 22 (stop 4) on
            the production worker of step 19, with their helpers.
        -   C2a-2b (branch `worker-ci-proofs-c2a-2b`): three workflow steps
            after step 19, "Smoke: production worker stop 3 (active job
            outlives the 5 s close)", "Smoke: production worker stop 5 (Redis
            stopped)" and "Smoke: production worker stop 4 (job never
            released, 9 s deadline, exit 1)", each with `timeout-minutes: 5`
            (49 workflow steps). They stop `devmirror-ci-prodworker` with a
            plain `docker stop`, in the order 3, 5, 4, with
            `production_stop_profile` from
            `scripts/ci/smoke/production-worker-stop.sh` (the limits the
            stop simulation tests, unchanged), and judge time from Docker's
            timestamps only. That file gains the steps' helpers:
            preconditions (the container exists, running, healthy, 0
            restarts; Compose worker stopped; health command
            `worker_health_js`; probe queue empty, read as the `worker`
            Redis user in one `docker exec` with plain read commands and
            the password from its mounted file), the table-lock hold, the
            enqueuer (a one-off production-image container running
            probe-cli), the restart and the EXIT-trap cleanup. No step
            removes the production worker; the existing diagnostics step
            (`if: failure()`, not step-specific) prints it and the
            always-run cleanup removes it and every
            `devmirror-ci-prodworker*` container. Stop 3: exit 0, one
            abandonment line, 6000 <= N < 8000, t < 9000, the probe
            recorded after attempt 1, then queue 0/0/0 with the job
            completed and its lock gone; restarted. Stop 5: Redis stopped
            first, exit 0, N < 3000, t < 5000, no abandonment, failed or
            deadline line; Redis and the worker restarted. Stop 4: exit 1,
            8500 <= t < 9700, abandonment, failed and deadline lines in that
            order and no complete line; the "shutdown failed" line is matched
            only through "deadline" until C2b fixes its doubled period (the
            other lines are matched whole); 5 s later Running false with 0
            restarts, the orphaned INSERT terminated before the lock is
            released, no row, and the queue holding exactly
            `active=[probe-<id>]`. Step 22 leaves the worker stopped with
            that job active, so no step may be added after it without
            handling that state; `compose down --volumes` removes it. Every
            stop command < 15 s, every restart healthy within 60 s. The
            production simulation also requires steps 20-22 to source
            `worker-graceful-stop.sh` and `production-worker-stop.sh` and to
            call `stop_worker_gracefully` exactly once with the stop numbers
            it simulates, which both take from one definition in
            `tests/ci/worker-graceful-stop.test.sh`.
            Local runs (2026-12-10, Docker data on D:, steps 01-22 three
            times plus one under CPU load): stop 3 N 6580-6748 ms, t
            6610-6780 ms (loaded N 6636, t 6691); stop 5 N 4 ms, t 11-13 ms
            (loaded 6 and 22); stop 4 exit 1 at 9010-9012 ms (loaded 9114),
            lines at +5002-5006, +8004-8007 and +9001-9002 ms (loaded +5008,
            +8009, +9010). The first loaded attempt went red at the
            unchanged step 03 (a PostgreSQL connection timeout in the
            migrations integration test under load); the retry passed. In
            scratch copies, 26 mutations on these steps and one on the
            simulation's source check were each shown red with their
            message; S3-10 (the row query) and the lowered limits prove that
            a check can fire, not a live stop.
        -   C2b: whether an abandoned job should exit 1. Decided by the
            owner on 2026-12-11: no (Option A); see the next entry.
        -   C2b (branch `worker-ci-proofs-c2b`), owner decision: an
            abandoned job keeps exit 0. BullMQ's stalled-job recovery
            retries the job whatever the worker's exit code, and Docker
            ignores the exit code after `docker stop`. Exit 1 would risk a
            9 s exit (the failure path only sets the exit code and waits for
            the hard deadline) or false failures (in stop 3 the job
            completed), and would make routine deploys look like failures.
            Changes: the shutdown handler
            (`apps/api/src/server-lifecycle.ts`) adds a final period to the
            "shutdown failed" line only when the message does not already
            end with one, which fixes the doubled period of the worker's and
            the API's failed lines (noted in the C2a entries above); the
            worker's failed line is now matched whole in
            `scripts/ci/smoke/worker-graceful-stop.sh` (variable
            `worker_failed_line`), by step 22 and by both simulations; the
            production simulation's doubled-period case is now a failing
            case, and its text checks require the handler's `endsWith(".")`
            check in the production image. Exit codes, limits and the dev
            stops are unchanged. Local runs (2026-12-11, steps 01-22 twice):
            stop 3 N 6615-6635 ms, t 6644-6665 ms; stop 5 N 7-9 ms, t 24-26
            ms; stop 4 exit 1 at 9028-9037 ms, lines at +5006-5008,
            +8008-8009 and +8999-9002 ms. A production image built with the
            old handler turned step 22 red ("found 0 (shutdown failed lines:
            1)") and the production simulation red at the new text check.
        -   C2c: a worker start guard requiring
            `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`, and that variable
            in the production image.
        -   C2c (branch `worker-ci-proofs-c2c`), owner decisions: the guard
            is imported first (option A), its CI proof extends smoke step
            19 (no new workflow step), and 1a.3f is ticked in a separate
            documentation pull request. Why: msgpackr (BullMQ's
            serializer) reads the variable once, when its module is
            evaluated (`node_modules/msgpackr/node-index.js:10`), and loads
            its prebuilt native add-on, present in every image, unless the
            value is "true". The guard: `apps/api/src/config/msgpackr-guard.ts`
            (a pure function, no imports, no side effects) passes only the
            exact string `true` (no trimming, no case folding, although
            msgpackr also accepts `TRUE`); `msgpackr-guard-run.ts` (its only
            import is the pure guard) runs it on `process.env` and, on a
            failure, logs one line with `console.error` and exits 1;
            `apps/api/src/worker.ts` imports it first, because ES modules
            evaluate imports in order, so it runs before bullmq loads
            msgpackr (a check in the worker's body would run after every
            import). The two lines, which never repeat the value:
            `DevMirror worker could not start:
            MSGPACKR_NATIVE_ACCELERATION_DISABLED is not set; it must be
            "true" so that msgpackr's native add-on stays off.` and
            `DevMirror worker could not start:
            MSGPACKR_NATIVE_ACCELERATION_DISABLED must be exactly "true" so
            that msgpackr's native add-on stays off.` The production image
            sets `ENV MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`
            (`apps/api/Dockerfile`, `prod` stage); the API never loads
            msgpackr, so its behaviour is unchanged. Step 19 no longer
            passes the variable with `-e`, so R1, R5, R6 and steps 19-22
            prove that the image's value reaches the worker. Tests:
            `apps/api/tests/msgpackr-guard.test.ts` (16): the pure function
            (unset, empty, `false`, `1`, `TRUE`, `True`, ` true`, `true `,
            `yes`, each beside the `true` control; the value never in the
            message); the static order (the guard run is the worker's first
            import, its only import is the pure guard, which imports
            nothing); the worker started through tsx with an explicit
            environment (no inherited variables, no Redis or database
            settings, 30 s timeout): unset and `false` exit 1 with exactly
            one guard line, and `true` reaches the next check, `DevMirror
            worker could not start: REDIS_URL is required.` Step 19's R11,
            in one-off containers of the production image (`timeout 30`,
            `--rm`, no network, the worker's hardening, no secrets): R11a
            the image's `Config.Env` has exactly one
            `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`; R11b unset (`env
            -u`) and `false` exit 1 with exactly one guard line, beside the
            image's own value, which reaches the REDIS_URL line; R11c a
            preload (`module.registerHooks`) prints a marker if anything
            resolves `msgpackr-extract`: the refused worker with `false`
            shows none, and the control, `import("bullmq")` with `false`,
            shows one. Can-fail proofs (scratch copies, 2026-12-11): guard
            import deleted (subprocess and order tests red; R11b red, the
            worker reached REDIS_URL; R11c red, marker 1); guard import
            moved below bullmq (only the order test and R11c red, marker 1:
            every other test still passed); case-insensitive guard (`TRUE`
            and `True` red); the value in the message (10 tests red);
            Dockerfile ENV removed (R11a red, 0 entries; R11b control red,
            the worker refused with the image's own value); ENV `TRUE`
            (R11a and the R11b control red); R11b expecting exit 0 or the
            other line (red against the real image). Local runs
            (2026-12-11, a fresh Docker data root, so timings are not
            comparable with earlier ones): steps 01-22 green twice; step 19
            29.3-31.6 s, the R11 block about 5-6 s; stop 3 N 6622-6627 ms;
            stop 5 N 8 ms; stop 4 exit 1 at 9013-9018 ms; the dev stop suite
            32/32 and the production simulation 13/13.
        -   Heartbeat-probe wait (branch `worker-ci-heartbeat-wait`, after
            1a.3f; nothing ticked): the held stops' heartbeat probe
            (`scripts/ci/smoke/worker-graceful-stop.sh`, steps 18, 20 and
            22) no longer looks once: it polls every 10 ms, timed with
            `date +%s%N` inside the container, until the file is gone or a
            bound B has passed, prints `file=absent waited=<ms>` or
            `file=present waited=<ms>`, then runs the health command as
            before. B = 2250 ms = `HEARTBEAT_PING_TIMEOUT_MS` (2000 ms,
            `apps/api/src/jobs/heartbeat.ts:8`) + a stated 250 ms
            allowance (the in-flight check's write, the removal and
            event-loop delay, none of which has a timeout), as named
            constants. Why: `stop()` (`heartbeat.ts:147-155`) removes the
            file only after an in-flight check ends, by design, so that
            the check cannot write it again; PR #16's pull-request run
            48805143161 (attempt 1) failed stop 3 when the single look ran
            40 ms after the SIGTERM line was seen and found the file still
            there (the health command, a few ms later, already exited 1).
            Still strict: a file still present at B, or first seen gone at
            or after B, fails, and the message reports the time waited; the
            probe must still finish before the release. A guard
            (`worker_heartbeat_guard`) fails the held stops if
            `heartbeat.ts` no longer reads `export const
            HEARTBEAT_PING_TIMEOUT_MS = 2_000;`. The summary lines of steps
            18, 20 and 22 show the waited ms. Owner-approved timing change,
            only this: the dev stop 2 hold (step 18 and the simulation) is
            3000 ms (was 2000 ms) and its N range 3000 <= N < 5000 (was
            2000), so the probe finishes before the release; no production
            limit changed. The dev stop numbers are now defined once
            (`dev_stop_numbers_1` and `_2` in
            `tests/ci/worker-graceful-stop.test.sh`), which checks the calls
            in steps 17 and 18, as the production suite already did. No
            worker code changed. Simulation: the dev suite has 37 cases
            (was 32): removal 1500 ms after SIGTERM passes, 2600 ms fails,
            the kept file fails with the new message, and three guard cases
            (the real file passes; `3_000` and a missing line fail); the
            production suite has 17 (was 13): stop 3 with removal at
            1500 ms passes, at 2600 ms and never fail, stop 4 with removal
            at 1500 ms passes. The dev block's SHA-256 (from "The 5 s
            window is computed" to the end of the file) changed from
            `cf3003574d107af2b677920005bb396f1a5bdbea04bc5d72477f71c4e1d037f4`
            to
            `a36f7763b19e1cf16c39d3cf35e5ea6eafb8313ec022b24a2fcd98b4b871c8ee`.
            Can-fail proofs (scratch copies, 2026-12-13): `main`'s
            single-look helper fails the 1500 ms case ("was present after
            the SIGTERM line", health exit 0); `heartbeat.ts:8` changed to
            `3_000` trips the guard and fails every held stop. Local runs
            (2026-12-13, workflow steps from the password files to the end,
            twice, both green): file gone after 0-1 ms in steps 18, 20 and
            22; stop 2 N 3043-3058 ms; stop 3 N 6547-6563 ms; stop 5 N 3 ms;
            stop 4 exit 1 at 9009-9011 ms; dev suite 37/37, production
            simulation 17/17.
        -   Stalled-job recovery is not a smoke step (it took 33-94 s in the
            spike); the gated integration test covers it. Docker acceptance
            criteria 5, 7 and 13 are ticked in the documentation commit
            after the pull request that proves them.
        -   Tracked item: under `tsx watch` (the Compose dev worker), tsx
            4.23.15 force-kills the worker 5 s after SIGTERM and exits 0,
            so the dev worker never runs the 3 s connection close or the
            9 s deadline, and never exits 1.
        -   Tracked item (the ~4 s exit with Redis stopped): Not the
            worker process. Measured 2026-12-10, 12 runs per stop: with
            Redis stopped the production worker exits 11-18 ms after
            SIGTERM, but Docker's die and stop events arrive about 3.8-3.9 s
            after the container's FinishedAt (0.14-0.2 s with Redis up). The
            delay is in Docker's own stop handling after the process has
            exited; the cause is unexplained and not investigated. CI judges
            stops by FinishedAt, so it is unaffected. On GitHub, stop 5's
            stop command took 80-130 ms (C2a-2b pull request and main runs),
            against about 3.9 s locally.
        -   Tracked item: CI does not run shellcheck, and `main` has
            pre-existing findings (SC2148 and others); to be a separate
            pull request.
        -   Tracked item: the worker Redis user can write arbitrary
            `devmirror:bull:*` keys (`+set`); to be pruned in the
            ACL-minimization pull request, with evidence.
        -   Tracked item: the migrations integration test (smoke step 03)
            hit a PostgreSQL connection timeout under 6 local busy loops,
            once (2026-12-10, C2a-2b verification); the retry passed. Not
            seen on GitHub.
        -   Closed in C2b: `scripts/ci/smoke/worker-graceful-stop.sh` line 39
            said the smoke steps "follow in C2a-2b"; the comment now names
            steps 20-22. Also closed in C2b: the doubled period of the
            "shutdown failed" line.
        -   Tracked item: two abandonments of the same job fail it
            permanently. BullMQ's default `maxStalledCount` is 1
            (`node_modules/bullmq/dist/cjs/classes/worker.js:43`); the
            second stall sets the deferred failure "job stalled more than
            allowable limit" (`commands/moveStalledJobsToWait-9.lua:96-99`),
            and the next worker fails the job without running it or using
            its attempts (`classes/worker.js:587-591`, `:620-623`). Decide
            an explicit `maxStalledCount` or cooperative cancellation (an
            `AbortSignal` passed to the processor) BEFORE the first real
            analysis handler. CLOSED 2026-12-22 (ADR 0004):
            `maxStalledCount` is 2, the database allows three starts, and
            a running analysis stops through an `AbortSignal`.
        -   CLOSED 2026-12-22 (Phase 2, PR 2). Tracked item: the abandonment line says "it will be retried
            after the worker restarts", although in stop 3 the job
            completed during the resource close. Reword it together with
            the previous item, because steps 17-22 and both simulations
            match that line.
        -   Tracked item: step 20's "job completed" check depends on
            `exit(0)` racing the job's completion in Redis (BullMQ's
            `moveToCompleted` against the pool close). It held in 7 of 7
            local runs and in every CI run so far. If step 20 ever reports
            "completed no", bring the log to the owner; do not loosen the
            check.
        -   Tracked item: the probe stores `attemptsMade + 1`
            (`apps/api/src/jobs/probe.ts:84`), and a stalled job's rerun
            does not increment `attemptsMade` (only `moveToFinished`
            does), so the probe under-reports attempts after a stall.
        -   Tracked item: `.github/workflows/ci.yml` has no job-level
            `timeout-minutes` (GitHub's default is 360 minutes); to be added
            in a separate tiny change. CLOSED 2026-12-22 (Phase 2, PR 1:
            40 minutes).
        -   Tracked item: stop 5 once took N 1898 ms (run 48641112114,
            push c569573) vs 2-3 ms elsewhere; watch rule: if N >= 2500 ms
            or a failed line appears, bring the log, do not widen the
            limit.
        -   Closed (branch `worker-ci-heartbeat-wait`): stop 3's heartbeat
            check failed once in about 13 runs (run 48805143161, attempt 1:
            the file present 40 ms after the SIGTERM line was seen, which
            the worker's stop order allows); the probe now waits up to the
            derived 2250 ms bound and still fails a file kept or removed
            later.
-   [x] 1b. Public GitHub App integration and authenticated public-repo
        access spike (completed 2026-12-14: ADR 0001,
        `docs/adr/0001-github-app-public-repository-access-spike.md`,
        status "Spike passed for public repositories, with findings")
    -   Live run (owner, 2026-12-14, `main` `582b270`, development App,
        token granted exactly `contents:read` and `metadata:read`):
        `octocat/Hello-World` and `expressjs/express` (not selected in the
        installation) and `MuhammadUzaif30/DevMirror` (selected, control).
        All five Section 6B items passed: default branch and commit SHA,
        metadata and one non-truncated recursive tree each, the tarball at
        the SHA (`302` on the API host, one hop to `codeload.github.com`,
        `200`, `application/x-gzip`, 265 / 136,124 / 344,857 bytes),
        rate-limit headers on the API host (limit 5000, resource `core`;
        none on the archive host). No unauthenticated request was made.
        The first run failed to mint because of GitHub's stateless token
        format; fixed by PRs #27 and #28.
    -   Tracked item (a): large-repository behaviour. The recursive tree
        request for `torvalds/linux` failed with `TIMEOUT` after 30,000 ms,
        so the 50 MB archive cap was not proven live (unit tests only); a
        live cap test needs a repository whose tree call succeeds but
        whose archive exceeds 50 MB. Phase 2 must treat `TIMEOUT` and a
        truncated tree as expected outcomes with a defined behaviour.
        CLOSED 2026-12-22 (ADR 0004) for the behaviour: no tree request; an
        archive over 50 MB fails with `ARCHIVE_TOO_LARGE`. Live proof of
        the cap: CLOSED 2026-12-22, `torvalds/linux` was rejected at the
        50 MB cap (owner-run, Phase 2 list below).
    -   Tracked item (b): the rate-limit counters did not line up across
        calls (separate windows, a repeated reading, used 0 on one
        tarball request); read the headers from each response and never
        keep one remembered counter.
    -   PR 1 of 2 (branch `github-app-client`, PR #20): the GitHub App
        client (slices 1b.1 and 1b.2), not used by any route or job yet.
        Merged 2026-12-14 (rebase; main `a44a443`) after push run
        49138117649 and PR run 49138123699 at `56a857c`; main's run
        49286037483 at `a44a443` passed (stop 5 N 2 ms, stop 4 exit 1 at
        9007 ms). Owner-accepted wording exceptions to the merge checks:
        the test-only canary header template in
        `apps/api/tests/github-config.test.ts`, and a comment in
        `client.ts` naming `https://api.github.com` (the only definition is
        `GITHUB_API_ORIGIN` in `http.ts`).
        -   Decisions (owner, 2026-12-13): one development GitHub App on
            the owner's account, webhooks off, read-only Contents and
            Metadata; no Octokit (Node `crypto` and `fetch`, zero new
            dependencies); the private key is mounted into the api
            service only (the worker gets it in Phase 2); PR 2 is a CLI.
        -   Compose design: GitHub is optional, so the default stack and
            CI (no GitHub credentials) run unchanged. The key secret lives
            in `compose.github.yaml`, which Compose never loads by itself;
            `scripts/dev-compose.mjs` adds it (both files named with
            `--file`) only when `DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE`,
            `GITHUB_APP_ID` and `GITHUB_APP_INSTALLATION_ID` are all
            exported. It refuses a partial set, non-numeric IDs, and a key
            file that fails the password files' metadata rules (absolute,
            regular file, outside the workspace also through symlinks, no
            hard links) or is empty or over 16 KiB. The key is mounted at
            `/run/secrets/github_app_private_key` in api only. A required
            `${...:?}` secret in `compose.yaml` was rejected: it would break
            `docker compose up` for everyone without a key, CI included.
        -   API: `loadGitHubAppConfig` (none of the three settings: "not
            configured", one startup line, no effect on `/health` or
            `/ready`; some: startup refusal naming the missing ones;
            non-numeric IDs refused). The key is parsed once at startup
            into a `KeyObject` and must be an unencrypted RSA key of at
            least 2048 bits; messages never contain the path or the key.
        -   Client (`apps/api/src/github/`): RS256 app JWT (iat now - 60 s,
            exp now + 9 min, iss App ID); installation tokens requested
            for and accepted only with exactly `contents:read` and
            `metadata:read`, kept in memory only until 5 minutes before
            their stated expiry, one shared in-flight mint, never logged;
            fixed origin `https://api.github.com`; `redirect: "manual"`
            and every redirect refused; 10 s headers and 30 s total
            timeouts; a 1 MiB response cap enforced while reading; strict
            owner and repository regexes ("." and ".." refused) and URL
            encoding; pinned `Accept`, `X-GitHub-Api-Version: 2022-11-28`
            and `User-Agent: DevMirror-API`; rate-limit headers returned;
            `Retry-After` or `x-ratelimit-reset` honoured with one retry
            only when the wait is at most 30 s, otherwise a typed
            `RATE_LIMITED` error; every error and log line redacted.
        -   Tests: no network and no GitHub credentials (injected fetch and
            a 127.0.0.1 server; throwaway keys); smoke step 07 also checks
            that no container has the key and that the API logged "not
            configured" (no new workflow step; still 49 steps and 53
            entries).
        -   Not done in PR 1: the CLI, the spike and its ADR (PR 2); the
            worker's access to the key (Phase 2).
    -   PR 2 of 2 (branch `github-spike`): the spike CLI and the ADR
        skeleton; Phase 1b stays open until the owner's live run fills in
        the ADR.
        -   Wrapper fix: with the GitHub App configured, the wrapper names
            `compose.yaml`, `compose.override.yaml` (if present) and
            `compose.github.yaml`, in that order (naming any `--file` stops
            Compose from loading the override by itself, which PR 1
            silently dropped); `compose.override.yml` is refused in that
            mode. Without GitHub it names no file, as before.
        -   CLI (decision: a CLI first, not an HTTP endpoint):
            `npm run github:resolve -- <owner>/<repo> [--archive]`, run in
            the api container. Prints the repository id, visibility,
            default branch, its commit SHA
            (`GET /repos/{o}/{r}/git/ref/heads/{branch}`), one
            `GET /repos/{o}/{r}/git/trees/{sha}?recursive=1` (entry count,
            truncated; 8 MiB response cap, as GitHub truncates recursive
            trees at 100,000 entries or 7 MB) and each request's rate-limit
            headers. Typed one-line failures and non-zero exit codes
            (2 usage, 1 otherwise), including `NOT_CONFIGURED`.
        -   Archive spike (`--archive`): `GET /repos/{o}/{r}/tarball/{sha}`
            with `redirect: "manual"`; at most one redirect, followed only
            to an HTTPS URL on an exact-match host allowlist
            (`codeload.github.com`), default port, no credentials, never
            with the Authorization header. Prints the redirect host only
            (never the signed path or query), statuses, content-type, byte
            count, elapsed time and rate-limit headers. Body counted and
            discarded, capped at 50,000,000 bytes (Section 13, "Archive
            download size 50 MB", stricter decimal reading) and aborted on
            overflow; never written or extracted (extraction is Phase 2).
            Spike timeout: 120 s for the whole download.
        -   ADR skeleton: `docs/adr/0001-github-app-public-repository-access-spike.md`
            (the repo's first ADR; `docs/` per Section 4B), five items
            PENDING the owner's live run (README, "GitHub App spike: live
            run").
        -   Tests: injected fetch, throwaway keys, canary token and canary
            signed URL; no network, no GitHub credentials, no new workflow
            step (49 steps, 53 entries).
-   [ ] CI: docs-only scope and one run per PR (branch
        `ci-scope-and-concurrency`; items 1 and 2 of the CI speed-up plan)
    -   Triggers: `pull_request` (any base) and `push` on `main` only, so a
        branch push with an open PR starts one run, not two. Concurrency:
        one group per PR number with `cancel-in-progress` for
        `pull_request` only; on main one group per commit, never cancelled
        or queued.
    -   Job `scope` (5 min, no npm install) runs
        `scripts/ci/classify-ci-scope.mjs`: on `pull_request` it lists the
        changed files (`git diff --name-only --no-renames -z base...head`,
        full history, so a rename lists both paths), logs them
        (JSON-quoted) and the decision, and sets `docs_only=true` only if
        the list is non-empty and every path is under `docs/` or is a
        root-level `*.md`. Anything else, an empty list, a git error or a
        non-PR event gives `docs_only=false`: main always runs the full CI.
    -   `quality-and-images` (unchanged steps: still 49 steps, 53 entries)
        now has `needs: scope` and runs unless `docs_only` is `true`.
        `docs-check` (5 min) runs only when it is `true`: checkout, Node,
        approved npm, the install-script guard, `npm ci`,
        `npm run format:check` (kept in sync with the heavy job's steps).
    -   Readers of the docs paths checked first: no script, test or npm
        script reads `README.md`, `PROJECT_CONTEXT.md`, `AGENTS.md` or
        `docs/`; Prettier reads root `*.md` and `docs/` (`.prettierignore`
        skips `AGENTS.md`, `PROJECT_CONTEXT.md`, `CODEX_START_HERE.md`);
        the dev Dockerfiles' `COPY . .` copied them into the dev images,
        which the image secret scan reads. Owner decision: `.dockerignore`
        now excludes root `*.md` and `docs` (root-anchored), so the dev
        images no longer contain root docs, docs-only PRs are checked by
        `format:check` only, and the image secret scan no longer covers
        docs. GitHub secret scanning and push protection are enabled on
        the repository (checked 2026-12-14). The production images copy
        only built output and never contained them.
    -   Evidence rule from now on: the PR run green on its head SHA, then
        main's run green after the merge. "50 steps / 54 entries" (49 / 53
        before Phase 1c PR1 added smoke step 23) refers to the
        `quality-and-images` job on code runs; stop-rule values come from
        that job.
    -   Tracked item (a), deferred: split `quality-and-images` into
        parallel jobs (plan of 2026-12-14). Main run 49293603137 took
        11 min 13 s: steps 1-17 about 56 s, the stack smoke 18-43 about
        318 s, the simulations 44-46 about 208 s (46 alone 141 s), the
        image steps 47-49 about 87 s. Split estimate: about 7 min wall
        (smoke job on the critical path), more runner minutes; images by
        cached rebuild for the simulations and by artifact for the secret
        scan (same bytes as smoked); per-job step counts replace 50 / 54.
    -   Tracked item (b): before enabling branch protection, add an
        always-running gate job named `quality-and-images` (fails unless
        every needed job succeeded or was skipped as docs-only) and rename
        the heavy job, so a required check never stays "Expected".
    -   Tracked item (c): a `pull_request` run tests the merge ref, so the
        SHA in its logs is a merge SHA; evidence reports both that SHA and
        the PR head SHA.
    -   Merged 2026-12-14 (PR #22, main `9bd88dd`) after PR run
        49300230604, attempt 2 (attempt 1 failed on the dev stop 2 lower
        bound, below).
-   [ ] CI: dev stop 2 lower bound allowance (branch
        `dev-stop2-lower-bound`; owner-approved stated allowance, not a
        silent widening)
    -   Cause: PR #22's run 49300230604 attempt 1 failed the dev stop 2
        positive control "heartbeat file removed 1500 ms after SIGTERM"
        with "shutdown complete in 2999 ms, expected at least 3000 ms".
        The worker (and the simulation) measures N with
        `process.hrtime.bigint()` from its own SIGTERM, truncated to whole
        ms; the hold helper (`scripts/ci/smoke/worker-graceful-stop.sh`)
        times the 3000 ms hold from the moment it sees the SIGTERM line on
        `/proc/uptime`, which has 10 ms resolution, so the release can
        fire up to about 10 ms before a true 3000 ms. The lower bound had
        zero margin.
    -   Change: the dev stop 2 N range is 2900 <= N < 5000 (was 3000); the
        hold stays 3000 ms, the upper bound and every other limit stay.
        Defined once in `dev_stop_numbers_2`
        (`tests/ci/worker-graceful-stop.test.sh`) and used by step 18's
        call, which that file checks. Boundary cases added (simulation
        mode `held-logged:<N>`): N 2899 fails, 2900 and 2999 pass. The
        negative case relying on the bound ("does not wait for the active
        job") logs about 30 ms. Dev suite 40 cases (was 37); the dev
        block's SHA-256 changed from
        `a36f7763b19e1cf16c39d3cf35e5ea6eafb8313ec022b24a2fcd98b4b871c8ee`
        to
        `d7538df3f922993a8c575e4df74408b4e43deaa130f8e2ef4318220bb209222a`.
        Real stop 2 N in CI: 3037 ms (main runs 49286037483 and
        49293603137), 3044 and 3038 ms (run 49300230604 attempts 1 and 2).
-   [x] Phase 1b: clearer installation-token mint errors (branch
        `token-mint-errors`)
    -   Every mint failure reads "Could not mint the installation access
        token. Failed check: <status | token-shape | expiry |
        granted-permissions>. <detail>", worded so that the redactor
        (unchanged) leaves it intact. A non-2xx answer gives the HTTP
        status and GitHub's top-level `message` from the error body only
        (control characters removed, redacted, at most 200 characters;
        kept on `GitHubError.githubMessage`); HTTP 401 adds a fixed hint
        (App ID, key belongs to this App, system clock). A permission
        mismatch lists permission names and levels only. Nothing else from
        a 2xx body, and never the JWT, key, key path or Authorization
        header. Codes: non-2xx `HTTP_ERROR`; 2xx failures
        `INVALID_RESPONSE`. GitHub's real 401 text "A JSON web token could
        not be decoded" prints as "A JSON web token [REDACTED] not be
        decoded", because the redactor's rules are deliberately unchanged.
    -   Installation tokens are opaque and about 520 characters in
        GitHub's stateless format (`ghs_<app id>_<header>.<payload>.<signature>`,
        GitHub changelog 2026-10-02); their length varies. The mint checks
        only printable ASCII and a length of 20-4096 (owner-approved; was
        255), with no prefix or pattern. The redactor's `gh*_` pattern now
        removes the whole token, dots and hyphens included (broadened,
        no pattern removed).
    -   Tracked item (i): a 401 on an API call should drop the cached
        installation token. CLOSED 2026-12-22 (Phase 2, PR 2).
    -   Tracked item (ii): revisit the redaction that eats the word after
        "token" in GitHub's own messages (cosmetic).
    -   Merged as PRs #27 (`0c6b3a3`) and #28 (`582b270`); the owner's live
        run on 2026-12-14 showed the token-shape failure by name, and the
        mint succeeded after #28.
-   [x] 1c. Authentication: Google + GitHub sign-in, server-side
        sessions, and backend allowlist (ADR 0002; PR1 sessions, PR2
        providers, PR3 web UI). Complete 2026-12-15: PRs #31-#34 merged
        and every non-optional live proof owner-run, passed (tracked item
        (c)).
    -   [x] 1c PR1: sessions, cookies, CSRF, allowlist and the owner-only
            gate (branch `auth-sessions`; no provider code). Merged as PR
            #31 (main `66d6381`); main's push run was green.
        -   Migration `1797267394150_create_auth_tables`: `users`,
            `auth_identities` (unique provider + provider_user_id),
            `access_allowlist`, `sessions` (SHA-256 of the session ID, the
            per-session CSRF value in plaintext, times), and
            `oauth_transactions` (used from PR2). No provider-token column;
            the gated test pins the exact column list.
        -   Routes `GET /auth/me`, `POST /auth/logout`,
            `POST /auth/sessions/revoke-all`; the `allowlist` command
            (README "Sign-in sessions and the owner-only gate").
        -   CI: smoke step 23 (`scripts/ci/smoke/23-auth.sh`); the
            `quality-and-images` job is now 50 steps / 54 entries (was
            49 / 53). CI's owner values are dummies.
    -   [x] 1c PR2: Google and GitHub sign-in (branch `auth-providers`;
            ADR 0002 decisions 12-19). Merged as PR #32 (main `6eedb47`).
        -   Routes `GET /auth/{google,github}` and
            `GET /auth/{google,github}/callback`; redirect URIs from
            `WEB_ORIGIN`; fixed error codes only; `__Host-dm_oauth`
            transaction cookie; single-use `oauth_transactions` rows with a
            cap of 100 live rows.
        -   Google: `openid email`, PKCE S256, nonce, ID token verified in
            code (RS256 only, JWKS cache). GitHub: the App's user
            authorization with PKCE S256; the user token is always revoked.
        -   Owner gate decided before any row is written; refused sign-ins
            create nothing.
        -   Periodic sweep of expired `sessions` and `oauth_transactions`
            (startup and hourly) closes tracked item (b).
        -   Optional overlays `compose.auth-google.yaml` and
            `compose.auth-github.yaml` (mode-600 secret files); the default
            stack and CI are unchanged without them.
        -   CI: smoke step 23 extended (no new step; still 50 steps / 54
            entries): start routes, refused callbacks and no provider call,
            with dummy client IDs and generated dummy secrets; image scan
            checks `google-client-secret` and `google-access-token`.
    -   [x] 1c PR3: minimal sign-in web UI (branch `auth-web`; no new
            dependency). Merged as PR #33 (main `5ac4dbc`).
        -   On load the SPA calls `GET /auth/me`: 200 shows the app with
            the display name and Sign out, 401 goes to `/sign-in`, 503
            shows a fixed "Sign-in is not configured" page. Paths `/` and
            `/sign-in` are handled with the History API (no router
            package).
        -   `/sign-in`: two plain links (full-page navigation) to
            `/auth/google` and `/auth/github`; `?error=` is mapped only
            from the three fixed codes to fixed messages, anything else
            gets a generic message, and query text is never rendered.
        -   One fetch wrapper (`apps/web/src/api.ts`): `credentials:
            same-origin`, `X-CSRF-Token` only on non-GET, the CSRF value
            in memory only, any 401 goes to `/sign-in`. Sign out is
            `POST /auth/logout` with JSON `{}` and the CSRF header.
        -   No CI change (still 50 steps / 54 entries); the new web unit
            tests run in the existing test step.
    -   Tracked item (a), HARD GATE, closed 2026-12-22: the PostgreSQL
        least-privilege roles exist (entry below, ADR 0003), so this no
        longer blocks Phase 2. The owner-only gate (ADR 0002) stays
        enforced in code: only the owner may hold an allowlist entry or a
        session; there is no off flag. Lifting it needs a separate ADR
        0002 amendment.
    -   Tracked item (b), closed by PR2: expired sessions that are never
        presented again were never deleted; the startup and hourly sweep
        now deletes them and expired `oauth_transactions`.
    -   Tracked item (c): 1c live proofs (procedure in the README),
        against the real providers. Owner-run, passed, 2026-12-15:
        -   [x] real Google and GitHub sign-in;
        -   [x] a not-allowlisted account is refused: the owner's own
            allowlist row was removed for the test (sign-in answered
            `not_allowed`), then re-added;
        -   [x] the GitHub token revoke log shows `github-revoke answered
            204`;
        -   [x] cookie flags checked in the browser's DevTools (`HttpOnly`,
            `Secure`, `SameSite=Strict`, `Path=/`, no Domain), and
            `__Host-dm_oauth` gone after the callback;
        -   [x] sign out works; logout in tab A ends the session in tab B
            (tab B returns to the sign-in page, which the web app does only
            on a 401);
        -   [x] the first load after sign-in stays signed in (SameSite=Strict
            note in ADR 0002);
        -   [x] `github:resolve` still mints with exactly contents:read and
            metadata:read after the App permission change;
        -   [ ] optional, non-gating, not done: refresh-token hygiene check.
    -   Tracked item (d): in tests, prefer fake tokens built at run time
        (for example a repeated unit sliced to the length needed) over
        shortened literals, so lengths and shapes are tested as GitHub
        issues them without real-token shapes in the source or image. The
        GitHub sign-in tests do this since PR `auth-github-token-hardening`
        (tokens are opaque: printable ASCII, 20 to 4096 characters; a
        refused token of up to 8192 characters is revoked first).
    -   Tracked item (e): `apps/api/tests/postgres-socket.test.ts`, case
        "control: without cancellation the pending query keeps the process
        alive", failed once on the host under full-suite load and passes
        alone (timing flake). Investigate before it fails in CI.
    -   Tracked item (f), optional, not done: a refusal test with a second
        real (non-owner) account. The refusal path is covered by the
        can-fail test suite and by the owner's allowlist-row test in tracked item (c).
-   [x] PostgreSQL least-privilege roles (2026-12-22; ADR 0003; closes the
        KNOWN GAP and tracked item (a))
    -   [x] PR1 `db-roles` (#36, main `54347d9`): the three roles, the
        one-shot `db-roles` service, the grants migration
        `1797945971049_grant_runtime_roles`, the exact privilege matrix (85
        gated tests) and the scratch-server tests (12).
    -   [x] PR2 `db-roles-switch` (#37, main `1d00243`): the API, the worker,
        `migrate` and the allowlist command use their roles;
        `postgres_password` only in `postgres` and `db-roles`; smoke steps 07
        and 19 check the logins in `pg_stat_activity`. Still 50 steps / 54
        entries.
    -   Left: the refusal text of the allowlist command (`allowlist-cli.ts`)
        still says "until the PostgreSQL least-privilege role is in place".
        The gate's code was out of scope; correct the wording when the gate
        is next changed. CLOSED 2026-12-22 (Phase 2, PR 3).
-   [x] 2. Public repository scanner, archive safety, and filtering
        (ADR 0004). Complete 2026-12-22: PRs #39-#43 merged and the live
        proofs owner-run, reported passed.
    -   [x] PR 1 `scan-isolation` (#39, main `51a19d6`): the `scanner`
        container, the archive reader and its limits, read-only source
        mounts, smoke step 24 and a CI job timeout of 40 minutes. The CI
        job has 51 steps / 55 entries.
    -   [x] PR 2 `scan-job` (#40, main `a95f7de`): tables and column-level
        grants, the analysis job, the GitHub App key only in the worker.
    -   [x] PR 3 `scan-api-ui` (#41, main `b018e27`): the routes, the page
        and the allowlist wording.
    -   [x] Review fixes (#43): an independent review of #41's final fixes
        found no authorization, scoping, SQL or lock problem. Fixed: a
        stalled files request never ended, and look-alike blanks in paths
        were not written out; tests added for three guards that had none.
    -   [x] Live proofs: owner-run against real GitHub on 2026-12-22,
        reported passed:
        -   [x] `expressjs/express` completed and listed its files;
        -   [x] the same commit was reused on a second submit;
        -   [x] `torvalds/linux` was rejected at the 50 MB cap (closes the
            live proof of the archive cap);
        -   [x] a missing repository showed the not-found message;
        -   [x] a running analysis was cancelled;
        -   [x] a worker restart during an analysis recovered;
        -   [x] deleting a repository removed its analyses.
    -   Still open, HARD GATE for lifting the owner-only gate: a compromised
        scan child could affect later scans until the container restarts
        (ADR 0004).
    -   Parked: removal of the worker probe (Phase 11), pruning the worker's
        Redis ACL, shellcheck, splitting the CI job, the
        `postgres-socket.test.ts` flake (seen again locally under load), the
        redaction wording, shared rate-limit counters (Phase 11).
-   [x] 3. JavaScript/TypeScript AST parsing and symbol extraction
        (ADR 0005). Complete 2026-12-25: PRs #45-#47 merged and the live
        proofs owner-run, reported passed.
    -   [x] PR 1 `parse-isolation` (#45): the parser process in the
        scanner, its limits, and the checks of its results.
    -   [x] PR 2 `symbol-store` (#46): the table, its grants, the publish in
        batches, engine version `scan-2` and the symbols route. Also fixed: a
        database connection lost inside a transaction ended the process.
    -   [x] PR 3 `symbol-ui` (#47): the symbols on the page and ADR 0005.
    -   [x] Live proofs: owner-run, reported passed on 2026-12-25:
        -   [x] the symbols of `expressjs/express` matched GitHub;
        -   [x] a TypeScript repository showed its summary;
        -   [x] a larger repository ended cleanly;
        -   [x] a running analysis was cancelled;
        -   [x] a repository was deleted.
        The notice on a result from before symbols is covered by automated
        tests (`Projects.test.tsx`, `analysis-service.integration.test.ts`).
    -   Open, to decide with Phases 4 and 5 (ADR 0005 "Consequences"): the
        API's database connections have no statement time limit; deleting a
        repository takes longer with every stored commit; a result with
        files left unparsed by a busy server is reused.
-   [x] 4. Relationship extraction (complete, 2026-12-26; ADR 0006; PRs
        #49 `reference-extract` and #50 `resolve`)
-   [x] 5. Knowledge graph storage and queries (complete, 2026-12-26; ADR
        0006; PRs #51 `graph-store` and #52 `graph-api`)
    -   [x] Live proofs of both phases: owner-run, reported passed on
        2026-12-26:
        -   [x] a result from before relationships showed its notice;
        -   [x] the imports and "used by" of `expressjs/express`;
        -   [x] calls counted separately as resolved, ambiguous, external
            and unresolved;
        -   [x] internal imports of `vitejs/vite` led to files;
        -   [x] a repository was deleted while the worker restarted.
    -   Covered by automated tests only, not proven live: "Analyze again", and
        the 409 for a repository that is still being deleted
        (`analysis-graph.integration.test.ts`, `analysis-routes.test.ts`,
        `Projects.test.tsx`).
    -   [ ] Tracked: routes are missed when a router is passed as a parameter
        (`register(router)`, `app.use("/x", createRouter(service))`; ADR 0006
        "What is not found").
-   [ ] 6. Architecture graph UI and clickable source (Milestone 1)
    -   Built, not closed yet (ADR 0007): source through the worker, map and
        list, details, neighbors, source with marked lines.
    -   The interface was drawn again as "Constellation" (ADR 0007 "The look
        of the map"): folders as areas with their files in them, a selected
        file open in its place, what a change to it reaches, finding a file.
    -   [ ] Live proofs by the owner (README "The folder map").
-   [ ] 6B. Understand a MERN app (Section 17, ADR 0008)
    -   Built and merged: tracing in the scanner, storage, API and
        personalizations.
    -   Built: the new UI (#57). The list of projects with one card for each
        repository, the project page with "Overview" and "Request flow", and
        the folder map in the same look. Always dark after signing in.
    -   [x] The owner tried the UI with real projects (2026-12-29).
    -   Built: the cards show a sentence about the project and the number of
        pages, routes and models.
    -   Built: homepage, login page, "Quiz me", optional logins (Section 17).
    -   [x] The owner tested them with the real Google and GitHub login and
        real projects (2027-01-01, 8 checks passed).
    -   Built and **switched off**: explanations by an AI (ADR 0009), with
        their job, storage, limits and page.
        -   [ ] Open: no version of the instructions has met the goal. `v6`
            just missed it (3 of 92 misleading, 0 wrong). The owner decides
            if and when AI is turned on for everybody.
        -   Built: "This is wrong" and the owner's list of their own reports.
        -   [ ] Open: no explanation has run on a whole stack with a real key.
-   [ ] 7. Private repository authorization and revocation handling
-   [ ] 8. Ask DevMirror with source validation and private-data controls
-   [ ] 9. Documentation Intelligence
-   [ ] 10. Data Flow and Impact Intelligence
-   [ ] 11. Security hardening, cleanup recovery and orphan sweeper,
        cross-worker rate-limit coordination, limit tuning, caching, and
        optimization
-   [ ] 12. AWS showcase deployment, CI/CD, monitoring, and demo prep

## 22. Production-readiness checklist (deferred)

Not part of the first slices. Complete before the showcase deployment and
tick off as done.

-   [ ] Infrastructure as code for all AWS resources (approved tool)
-   [ ] Secrets in a managed secret store (for example AWS Secrets Manager
        or SSM Parameter Store), never in images or the repository
-   [ ] Structured logs, key metrics, and alarms (queue depth, job
        failures, API errors, cost)
-   [ ] Automated database backups and a restore that has actually been
        tested
-   [ ] Rate limiting and abuse protection on the API and chat endpoints
-   [ ] HTTPS everywhere and security headers
-   [ ] GitHub App settings verified (minimal permissions, user-token
        expiration on, webhook secret set and signatures verified)
-   [ ] Test or script confirming no user token appears in the
        database, Redis, or logs
-   [ ] Dependency and container-image vulnerability scanning in CI
-   [ ] A short written threat model (untrusted repositories, prompt
        injection, authorization, token handling)
-   [ ] Load test with a large repository against the configured limits
-   [ ] Graceful worker shutdown and verified job retries
-   [ ] Migration rollback plan
-   [ ] Privacy policy, terms, and working data-deletion flow
-   [ ] Short architecture decision records for D1-D14
-   [ ] Runbook: deploy, roll back, tear down, restore
-   [ ] README with architecture diagram, setup steps, and CI badge
-   [ ] Recorded fallback demo video
