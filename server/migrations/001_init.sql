-- server/migrations/001_init.sql
-- ─────────────────────────────────────────────────────────────
-- 初始 schema：用户 / 会话 / 消息 / 文档
--
-- 设计约定（每条都能被面试追问）：
-- 1. 主键用 uuid 而不是自增整数：避免被遍历（/api/chat/1、/2 猜数据），
--    也方便将来分库/多端写入时不冲突。
-- 2. 时间字段一律 timestamptz，不用 timestamp：
--    timestamp 不带时区，服务器换个时区数据就错 8 小时。
-- 3. 外键一律 ON DELETE CASCADE：删用户时他的会话/消息/文档自动清理，
--    否则会留下孤儿数据（而且会被 GDPR 类合规要求追着跑）。
-- 4. 邮箱唯一性用 lower(email) 唯一索引，而不是 UNIQUE(email)：
--    否则 Foo@x.com 和 foo@x.com 会被当成两个账号。
-- 5. 这里不用 CREATE TABLE IF NOT EXISTS：
--    迁移的幂等性由 schema_migrations 表保证，不是靠 IF NOT EXISTS 掩盖。
-- ─────────────────────────────────────────────────────────────

-- gen_random_uuid() 在 PG13+ 内置；pgcrypto 是给更老版本兜底
CREATE EXTENSION IF NOT EXISTS pgcrypto;
-- 冲刺 3 的向量检索要用；现在装上，避免到时候换镜像
CREATE EXTENSION IF NOT EXISTS vector;

-- ── 用户 ──────────────────────────────────────────────────────
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  -- 只存 bcrypt 哈希，永远不存明文/可逆加密
  password_hash text NOT NULL,
  display_name  text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

-- ── 会话 ──────────────────────────────────────────────────────
CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT '新对话',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 列表页最常见的查询：某用户的会话，按最近活跃排序
CREATE INDEX conversations_user_updated_idx
  ON conversations (user_id, updated_at DESC);

-- ── 消息 ──────────────────────────────────────────────────────
CREATE TABLE messages (
  -- 消息是「追加写 + 按顺序读」，用 identity 自增比 uuid 更省索引空间、天然有序
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content         text NOT NULL,
  -- 为冲刺 4 的成本统计预留：每条消息记下真实 token 消耗
  input_tokens    integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens   integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 拉某会话的历史消息：按会话 + 自增 id 排序，走这个索引
CREATE INDEX messages_conversation_idx ON messages (conversation_id, id);

-- ── 文档（知识库元数据）────────────────────────────────────────
-- 注意：这里只存「文档元数据」，不存切分后的 chunk。
-- chunk 表在冲刺 3 建，因为它的 embedding 维度取决于到时候选定的
-- embedding 模型（智谱 embedding-3 是 1024，OpenAI small 是 1536），
-- 现在写死维度 = 给自己埋雷。
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       text NOT NULL,
  file_name   text NOT NULL,
  category    text NOT NULL DEFAULT '通用',
  char_count  integer NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  -- 现在解析是同步的：插入即 ready；processing/failed 是给冲刺 3 的
  -- 异步解析预留的（PDF 解析 + 向量化可能几十秒，不能占着请求线程）
  status      text NOT NULL DEFAULT 'ready'
              CHECK (status IN ('processing', 'ready', 'failed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_user_created_idx ON documents (user_id, created_at DESC);
