# DevMirror

DevMirror is a code-intelligence platform for understanding how a GitHub repository is structured and how its parts connect.

## Phase 1a.1 scaffold

This slice provides the npm workspace monorepo, a React + Vite frontend, an Express API, a shared API type, local quality checks, and a two-service Docker development setup. PostgreSQL, Redis, and the worker are intentionally added in a later foundation sub-slice before analysis work begins.

## Requirements

- WSL2 Ubuntu with Node.js `24.23.0` and npm `11.21.3`
- Docker Engine and Docker Compose

The repository stays inside the WSL Linux filesystem at `/home/masab/projects/DevMirror`. Run the following in Ubuntu. If NVM is not loaded automatically in that terminal, source its initialization script first:

```sh
source "$HOME/.nvm/nvm.sh"
nvm use
node --version
npm --version
```

The output should be `v24.23.0` and `11.21.3`.

## Run with Docker Compose

From the repository root:

```sh
docker compose up --build
```

Open [http://localhost:5173](http://localhost:5173). The page calls `/api/v1/health` through Vite's development proxy and should report that the API is connected.

The API is also bound to local port 4000 for direct checks:

```sh
curl --fail http://localhost:4000/api/v1/health
```

Useful commands:

```sh
docker compose logs -f
docker compose down
docker compose build
```

This slice has no database volumes, so `docker compose down` does not remove database data. The later PostgreSQL/Redis slice will document the separate data-reset command before adding persistent volumes.

## Run the applications directly in WSL

Install the locked workspace dependencies once:

```sh
source "$HOME/.nvm/nvm.sh"
nvm use
npm ci
```

Then run the API and frontend in two Ubuntu terminals:

```sh
npm run dev:api
```

```sh
npm run dev:web
```

When Vite runs directly in Ubuntu, its default `/api` proxy target is `http://127.0.0.1:4000`. When Vite runs in Compose, Compose sets the target to `http://api:4000`; the name `api` is resolved on the private Compose network.

## Quality checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

The local API test uses Supertest against the Express app without opening a network port. The frontend test uses a browser-like DOM and verifies the API-connected and unavailable states. GitHub Actions runs these checks and builds both production Docker targets on pushes and pull requests.

## Current network boundary

Compose publishes the API and Vite ports only on the local machine. The frontend container talks to the API using the Compose service name `api`, while the browser talks to Vite at `localhost:5173`. Vite forwards browser requests beginning with `/api` to the API. No credentials or external services are needed for this scaffold.
