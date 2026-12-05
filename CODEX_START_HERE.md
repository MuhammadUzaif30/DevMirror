# DevMirror — Start Here (Codex)

Place `AGENTS.md`, `PROJECT_CONTEXT.md`, and this file in the root of the DevMirror project folder. Open that folder in Codex.

## First task: planning and inspection only

Read `AGENTS.md` and the entire `PROJECT_CONTEXT.md` before doing anything else.

Do not implement the application yet. Do not create or modify files, install packages, run migrations, start containers, create GitHub Apps, provision AWS resources, or create paid services. This first task is read-only inspection and planning.

### What to do

1. Inspect the current project directory and report whether it is empty, partially initialized, or already contains an application. Do not overwrite existing work.
2. Inspect the available development environment: operating system, Node.js/npm versions, Git, Docker Desktop/Engine, and Docker Compose. Only run safe version/status checks. Do not install or change anything.
3. Read and cross-check the monorepo, Docker Compose, security, database, queue, GitHub access, source-retention, testing, and roadmap requirements in `PROJECT_CONTEXT.md`.
4. Identify contradictions, missing decisions, risky assumptions, and anything that is technically impossible or unverified. Do not silently resolve owner decisions.
5. Pay particular attention to:
   - The public GitHub App access integration spike. Treat public-repository access outside the installation's selected repositories as unverified until tested against GitHub.
   - The no-user-token-persistence rule and the private repository reauthorization/revocation flow.
   - Temporary workspace isolation, cleanup after failure/cancellation/timeout, startup recovery, and orphan sweeping.
   - Source-cache `expires_at` enforcement on every read and actual deletion by the cleanup process.
   - The initial one-analysis-per-worker concurrency and worst-case tmpfs/memory budget.
   - Real wall-clock timeout and cancellation behavior; BullMQ lock expiry alone is not sufficient.
   - Redis-coordinated GitHub rate limiting before running multiple workers.
6. Explain the proposed local containers, each container's command, dependencies, network access, ports, volumes, health checks, and environment variables. Explain Docker networking in beginner-friendly terms.
7. Present a phased implementation plan. Start with the foundation, then build toward the first end-to-end milestone: public JavaScript/TypeScript GitHub repository → safe retrieval → static analysis → PostgreSQL knowledge graph → interactive architecture graph → clickable source at the analyzed commit.
8. For every phase, provide concrete acceptance criteria and the tests needed to prove it works. Include unit, integration, end-to-end, security, and manual verification where appropriate. Recommend small fixture repositories with known expected parser and graph results.
9. Identify security risks, cost implications, unverified assumptions, and intentionally deferred features. Do not select or provision paid AWS services; present options and estimated costs for later owner approval.
10. End with the exact first implementation task you recommend, its scope, affected areas, acceptance criteria, and commands you expect to run after approval.

### Required response format

- Current repository/environment status
- Key findings and contradictions
- Decisions already approved (confirm without changing)
- Unverified assumptions and integration spikes
- Proposed local architecture and Docker explanation
- Phased implementation plan with acceptance criteria
- Testing and quality strategy
- Security risks and mitigations
- Cost/deployment considerations (no provisioning)
- Recommended first implementation slice
- Questions that genuinely require owner decisions

Wait for explicit approval before implementation. A response that only says "ready to start" is insufficient; provide the actual inspection findings and actionable plan.
