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
RUN mkdir -p apps/web/node_modules
RUN chown -R node:node /workspace
USER node

FROM dependencies AS dev
ENV NODE_ENV=development
EXPOSE 5173
CMD ["npm", "run", "dev", "--workspace=@devmirror/web"]

FROM dependencies AS build
RUN npm run build --workspace=@devmirror/web

FROM scratch AS prod
COPY --from=build --chown=65532:65532 /workspace/apps/web/dist /dist
USER 65532:65532
