#!/bin/sh
# 生产启动脚本：先跑迁移，成功后再启动应用。
# 单独写成脚本，避免 Render 的 dockerCommand 对 "sh -c ..." 的解析问题。
set -e

echo "[start] running migrations..."
node scripts/migrate.mjs

echo "[start] starting app..."
exec node src/index.js
