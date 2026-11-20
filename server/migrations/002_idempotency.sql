-- server/migrations/002_idempotency.sql
-- ─────────────────────────────────────────────────────────────
-- 幂等键表：同一个用户 + 同一个 Idempotency-Key 的请求，只真正执行一次。
--
-- 为什么主键是 (user_id, key) 而不是 key？
-- 1. 隔离：A 用了 key="abc"，不能挡住 B 也用 "abc"
-- 2. 查询天然带 user_id，和我们的权限模型一致
--
-- 为什么用数据库而不是内存/Redis？
-- 因为「防重复提交」必须跨进程、跨重启有效。
-- 内存方案在重启或换实例后就失效了 —— 那正是重复提交最容易发生的时刻。
-- ─────────────────────────────────────────────────────────────
CREATE TABLE idempotency_keys (
  key             text NOT NULL,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- 请求指纹：同一个 key 配不同的 body 必须报错，避免「复用 key 改参数」
  request_hash    text NOT NULL,
  status          text NOT NULL DEFAULT 'processing'
                  CHECK (status IN ('processing', 'completed')),
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  PRIMARY KEY (user_id, key)
);

-- 定期清理过期键时用（默认保留 24 小时）
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);
