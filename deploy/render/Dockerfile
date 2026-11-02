# Render 专用镜像：一个容器里同时跑 api(:3001) 与 web(PORT)，
# 采集/分析用的 worker 不在这里跑——那部分留在本地，Render 上只是只读展示。
FROM node:24-trixie-slim AS base
WORKDIR /app
# psql 用于首次启动时导入种子库（跨境直连 5432 不通，只能由容器自己灌）
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates postgresql-client \
 && rm -rf /var/lib/apt/lists/*

FROM base AS build
ARG NPM_REGISTRY=
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/backend/package.json packages/backend/
COPY packages/contracts/package.json packages/contracts/
COPY industry/package.json industry/
COPY site/package.json site/
RUN npm ci --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY}
COPY . .
RUN npm run build -w @aihot/web && npm prune --omit=dev --no-audit --no-fund

FROM base
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
# 显式把最新种子打进镜像（独立 COPY：种子文件内容一变，这一层就会重新 COPY，
# 不依赖 COPY . . 的整层缓存，避免一直导入旧快照）。entrypoint 导入 /app/seed.sql.gz。
COPY deploy/render/seed.sql.gz /app/seed.sql.gz
RUN chmod +x /app/deploy/render/entrypoint.sh \
 && mkdir -p /tmp/data \
 && chown node:node /tmp/data
USER node
EXPOSE 10000
ENTRYPOINT ["/app/deploy/render/entrypoint.sh"]
