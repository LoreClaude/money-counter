# Docker-образ — «коробка», в которой лежат Node.js, наш код и библиотеки.
# На любом сервере с Docker она запускается одинаково.

FROM node:26-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8767 \
    DB_PATH=/data/money.db

WORKDIR /app

# Сначала только список библиотек: Docker кэширует этот слой,
# и при изменении кода библиотеки не скачиваются заново.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Папка для базы и бэкапов. Сервис работает не от root, а от обычного
# пользователя node: даже при взломе у него минимум прав.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data

EXPOSE 8767

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8767/api/health > /dev/null || exit 1

CMD ["node", "src/server.ts"]
