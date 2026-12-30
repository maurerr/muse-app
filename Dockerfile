# syntax=docker/dockerfile:1

# muse-app has zero runtime dependencies and needs Node.js >= 22
# (state is SQLite via the built-in node:sqlite), so the runtime image
# is just Node plus the application files. No build stage is needed.
FROM node:24-alpine

ENV NODE_ENV=production \
    MUSE_APP_HOST=0.0.0.0 \
    MUSE_APP_PORT=18765 \
    MUSE_APP_DATA_DIR=/data \
    MUSE_APP_NO_BROWSER_COOKIE=1 \
    MUSE_APP_NO_UPDATE_CHECK=1

WORKDIR /app

# Runtime files only. docs/assets is required by the admin dashboard,
# CHANGELOG.md by its "What's new" dialog, and extensions/ by the
# `muse-app install` CLI commands.
COPY --chown=node:node package.json CHANGELOG.md LICENSE ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node src ./src
COPY --chown=node:node extensions ./extensions
COPY --chown=node:node docs/assets ./docs/assets

# /data holds muse-app.db (accounts/cookies, settings, API keys), so it
# must persist across container replacements. A named volume inherits
# the node user's ownership from the image; a bind mount must be
# writable by uid 1000.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

USER node
EXPOSE 18765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.MUSE_APP_PORT || 18765) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "bin/muse-app.mjs"]
CMD ["serve"]
