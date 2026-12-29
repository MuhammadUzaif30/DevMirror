FROM node:24.23.0-bookworm-slim AS dependencies
WORKDIR /workspace
RUN npm install --global npm@11.21.3 \
    && test "$(node --version)" = "v24.23.0" \
    && test "$(npm --version)" = "11.21.3"
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
# Dependency install scripts run only when the root package.json allowScripts
# approves them: .npmrc sets strict-allow-scripts, so an unreviewed script fails
# the install. Refuse to install if that setting did not reach this stage.
RUN if [ "$(npm config get strict-allow-scripts)" != "true" ] \
        || [ "$(npm config get dangerously-allow-all-scripts)" != "false" ]; then \
        echo "npm install-script policy is not active (.npmrc strict-allow-scripts=true required); refusing to install dependencies." >&2; \
        exit 1; \
    fi \
    && npm ci
COPY . .
RUN chown -R node:node /workspace
USER node

FROM dependencies AS dev
ENV NODE_ENV=development
EXPOSE 4000
CMD ["/workspace/node_modules/.bin/tsx", "watch", "--tsconfig", "apps/api/tsconfig.json", "apps/api/src/server.ts"]

FROM dependencies AS build
RUN npm run build --workspace=@devmirror/api

FROM node:24.23.0-bookworm-slim AS prod
WORKDIR /workspace
RUN npm install --global npm@11.21.3 \
    && test "$(node --version)" = "v24.23.0" \
    && test "$(npm --version)" = "11.21.3"
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/shared/src/index.d.ts packages/shared/src/index.d.ts
# Dependency install scripts run only when the root package.json allowScripts
# approves them: .npmrc sets strict-allow-scripts, so an unreviewed script fails
# the install. Refuse to install if that setting did not reach this stage.
RUN if [ "$(npm config get strict-allow-scripts)" != "true" ] \
        || [ "$(npm config get dangerously-allow-all-scripts)" != "false" ]; then \
        echo "npm install-script policy is not active (.npmrc strict-allow-scripts=true required); refusing to install dependencies." >&2; \
        exit 1; \
    fi \
    && npm ci --omit=dev --workspace=@devmirror/api --workspace=@devmirror/shared --include-workspace-root=false
COPY --from=build --chown=node:node /workspace/apps/api/dist apps/api/dist
# tsc does not copy .sql files. The migration runner resolves its directory
# next to itself, so the SQL migrations must sit at dist/db/migrations.
COPY --from=build --chown=node:node /workspace/apps/api/src/db/migrations apps/api/dist/db/migrations
# The same for the instructions for the AI, which are text files.
COPY --from=build --chown=node:node /workspace/apps/api/src/explanations/instructions apps/api/dist/explanations/instructions
ENV NODE_ENV=production
# The worker refuses to start without this (apps/api/src/config/msgpackr-guard.ts):
# msgpackr, a BullMQ dependency, must never load its prebuilt native add-on,
# which this image still contains. The API never loads msgpackr.
ENV MSGPACKR_NATIVE_ACCELERATION_DISABLED=true
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/server.js"]
