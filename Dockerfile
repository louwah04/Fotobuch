# Fotobuch – self-hosted family photobook
# Node 24 is required for the built-in node:sqlite module.
FROM node:24-bookworm-slim

# exiftool (exiftool-vendored) needs perl; ca-certificates is useful for Nextcloud WebDAV.
RUN apt-get update \
 && apt-get install -y --no-install-recommends perl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    FOTOBUCH_DATA_DIR=/data \
    PORT=8080 \
    HOST=0.0.0.0

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY web ./web
COPY shared ./shared
COPY guard ./guard

RUN mkdir -p /data && chown -R node:node /app /data

USER node
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.js"]
