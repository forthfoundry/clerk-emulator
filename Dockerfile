# The emulator as a container image, ghcr.io/forthfoundry/clerk-emulator, which publish.yml builds
# and pushes for each version. This fork is published only as this image: run it, rather than
# installing a package (README, Run it with Docker).
#
# Dependencies install at build time, the @clerk/clerk-js and @clerk/ui bundles the emulator serves
# to the browser included, so the running container needs no network.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsup.config.ts ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE NOTICE CHANGELOG.md ./

# Where `--persist` keeps the store: mount a volume here to keep users, organizations and sessions
# across restarts. Owned by the image's unprivileged user, which a new named volume copies.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node

# The CLI reads PORT (default 4000) and binds HOST (default 0.0.0.0), so the Backend API, JWKS and
# Frontend API are reachable on the published port.
ENV PORT=4000
EXPOSE 4000

# 127.0.0.1, not localhost: in some containers localhost resolves to ::1 first, where nothing
# listens. busybox wget comes with the alpine base.
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=10 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/v1/jwks" || exit 1

# Arguments go to the CLI: `docker run … ghcr.io/forthfoundry/clerk-emulator --persist /data/clerk.json`.
ENTRYPOINT ["node", "dist/cli.js"]
