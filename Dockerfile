FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY web ./web
COPY worker/index.js ./worker/index.js
COPY server ./server

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    PITWALL_DATA_DIR=/data

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 || exit 1

CMD ["node", "server/index.mjs"]
