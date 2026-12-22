# Caserra in one image: the API serves the built web UI on the same port,
# and Chromium is included so automation runs work out of the box.
#
# It needs a PostgreSQL server next to it, so the normal way to run it is
#
#   docker compose up --build
#
# which starts both (see compose.yaml). To use your own server instead:
#
#   docker build -t caserra .
#   docker run --rm -p 127.0.0.1:3001:3001 -v caserra-data:/data \
#     -e CASERRA_DATABASE_URL=postgres://user:password@host:5432/caserra caserra
#
# Then open http://127.0.0.1:3001. The port is published on loopback
# only in this example on purpose: Caserra has no authentication yet.

# ---- Build ---------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Install dependencies first so this layer is cached until they change.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/automation/package.json apps/automation/
RUN npm ci --no-audit --no-fund

COPY apps ./apps
RUN npm run build \
  && npm prune --omit=dev --no-audit --no-fund

# ---- Runtime -------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    CASERRA_UPLOADS_DIR=/data/uploads \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/migrations apps/api/migrations
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=build /app/apps/automation apps/automation
COPY docker-entrypoint.sh ./

# Chromium plus its system libraries, matching the @playwright/test
# version in the lockfile. This is most of the image size; it is what
# makes "Run automation" work in the container with no extra setup.
RUN ./node_modules/.bin/playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/* \
  && chmod -R a+rX /ms-playwright \
  && chmod +x docker-entrypoint.sh \
  && mkdir -p /data \
  && ln -s /data /app/data \
  && chown -R node:node /data /app/apps/automation

USER node
VOLUME ["/data"]
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/docker-entrypoint.sh"]
