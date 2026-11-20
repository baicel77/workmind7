# server/Dockerfile
# ─────────────────────────────────────────────────────────────
# 多阶段构建：
# - deps 阶段只装生产依赖（devDependencies 不进镜像）
# - runtime 阶段只带运行需要的东西，非 root 用户运行
#
# 为什么不用「一个 node_modules 全塞进去」？
# 镜像会大几百 MB，而且把测试框架、构建工具、源码映射一起带上线，
# 既浪费带宽，也扩大了攻击面。
# ─────────────────────────────────────────────────────────────
FROM node:24-alpine AS deps

WORKDIR /app

# 固定 pnpm 版本：构建要可复现，不能用「当年最新版」
RUN npm install -g pnpm@11.5.1

# pnpm-workspace.yaml 里有 allowBuilds 配置，必须一起复制，
# 否则 pnpm 11 会因为「有被忽略的构建脚本」直接失败
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# --frozen-lockfile：lockfile 和 package.json 不一致就失败，防止「本地能装、CI 装出别的版本」
# --prod：不装 devDependencies（vitest/supertest/pino-pretty）
RUN pnpm install --frozen-lockfile --prod

# ── 运行时镜像 ─────────────────────────────────────────────────
FROM node:24-alpine AS runtime

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

# 非 root 运行：容器逃逸后的影响面小得多
RUN addgroup -S app && adduser -S app -G app \
 && mkdir -p /app/uploads \
 && chown -R app:app /app

COPY --from=deps --chown=app:app /app/node_modules ./node_modules
COPY --chown=app:app package.json ./
COPY --chown=app:app src ./src
COPY --chown=app:app migrations ./migrations
COPY --chown=app:app scripts ./scripts

USER app

EXPOSE 3000

# 用 liveness 而不是 readiness：readiness 查数据库，
# 数据库抖动时不该触发容器重启（会雪崩）
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1

CMD ["node", "src/index.js"]
