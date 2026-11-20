# 冲刺 1-A · 数据库入门（零基础版）

> 前置：会 JSON、会一点 SQL（不会就先看 [LEARNING-GUIDE 的一小时清单](./LEARNING-GUIDE.md)）。
> 这一节对应代码：
> [migrations/001_init.sql](../migrations/001_init.sql)、
> [scripts/migrate.mjs](../scripts/migrate.mjs)、
> [src/db/pool.js](../src/db/pool.js)

---

## 0.0 先认识这些词（看不懂就回来查）

| 词 | 人话 | 前端类比 |
|----|------|----------|
| 数据库 | 专门存数据、支持查询和并发的软件 | 加强版 localStorage |
| 表 / 行 / 列 | 表 = 一组同类数据；行 = 一条记录；列 = 一个字段 | 数组 / 对象 / 字段 |
| 主键 | 唯一标识一行的字段（通常是 id） | 数组项的 `id` |
| 外键 | 这个字段的值必须存在于另一张表 | `comment.postId` 必须对应真实帖子 |
| 索引 | 让查询变快的「目录」 | 书的目录 |
| SQL | 操作数据库的语言 | 数组方法的声明式版本 |
| 迁移 | 用文件记录表结构变更，可重复执行 | 数据库的 git commit |
| 连接池 | 复用一批数据库连接，避免每次新建 | 浏览器连接复用 |
| 事务 | 一批操作要么全成功、要么全失败 | 批量更新，要么全成要么全不动 |
| 约束 | 数据库强制执行的数据规则 | 表单 rules，但绕不过去 |
| 容器 | 打包好的运行环境 | 装好依赖的虚拟机 |
| 实例 | 一个正在运行的服务副本；生产上常同时跑多个 | 同一个页面开了 3 个标签 |
| 仓储（Repository） | 专门写 SQL 的那一层函数 | 前端的 `api/` 目录 |
| 端口 | 一个程序在网络上的门牌号 | `localhost:5173` 的 5173 |

> 不用背。**这一章的目的是知道「有这么个东西、它在哪」，不是背定义。**

---

### 0.0.1 你会敲的命令（看不懂就回来查）

先认识三个基础词：

- **终端 / 命令行**：你输入命令的那个黑框
- **命令 + 子命令 + 选项**：`docker ps` 里 `docker` 是命令、`ps` 是子命令；`-d` 这种带横杠的是选项
- **npm script**：`pnpm db:up` 是 `package.json` 里定义的快捷方式，等价于一长串命令

#### Docker 相关

先理解三个东西：

| 词 | 是什么 | 类比 |
|----|--------|------|
| 镜像（image） | 打包好的运行环境模板 | 安装包 |
| 容器（container） | 镜像跑起来的一个实例 | 装好并正在运行的程序 |
| 数据卷（volume） | 容器外面的硬盘，删容器数据还在 | 外接硬盘 |

| 命令 | 干什么 | 常见选项 |
|------|--------|----------|
| `docker ps` | 看正在运行的容器 | `-a` 连已停止的也看 |
| `docker compose -f 文件 up -d` | 按 compose 文件启动一组容器 | `-d` = 后台运行（不占着终端） |
| `docker compose -f 文件 logs db` | 看 `db` 容器的日志 | `-f` = 持续跟踪（Ctrl+C 退出） |
| `docker stop 容器名` | 停止容器（**不删数据**） | |
| `docker start 容器名` | 重新启动 | |
| `docker compose -f 文件 down` | 停止并删除容器、网络 | `-v` 连数据卷一起删（**数据会没，慎用**） |

> `docker` 和 `docker compose` 的区别：
> `docker` 管单个容器；`docker compose` 按一个 YAML 文件管一组容器（数据库 + 应用 + 迁移任务）。

#### psql 相关

`psql` 是 PostgreSQL 的命令行客户端——**连上数据库之后，可以直接敲 SQL**。

```bash
psql "postgres://workmind:workmind@localhost:5433/workmind"
```

这串叫**连接串**，拆开看：

```
postgres://workmind:workmind@localhost:5433/workmind
协议       用户名    密码      主机      端口   数据库名
```

连上之后：

| 命令 | 干什么 |
|------|--------|
| `\dt` | 列出所有表（**不是 SQL**，是 psql 的快捷命令） |
| `\d users` | 看 `users` 表的结构、索引、外键 |
| `\q` | 退出 psql |
| `SELECT * FROM users;` | 这才是 SQL，**必须以分号结尾** |

> 反斜杠开头的是 psql 自己的命令；不带反斜杠的才是 SQL。

#### 项目脚本

| 你敲的 | 实际执行 | 干什么 |
|--------|----------|--------|
| `pnpm db:up` | `docker compose -f docker-compose.dev.yml up -d` | 起数据库 |
| `pnpm migrate` | `node scripts/migrate.mjs` | 执行迁移 |
| `pnpm migrate:status` | `node scripts/migrate.mjs --status` | 只看状态 |
| `pnpm verify:db` | `node scripts/verify-db.mjs` | 跑约束验收 |
| `pnpm dev` | `node --watch src/index.js` | 启动服务（改代码自动重启） |

这些定义都在 [package.json](../package.json) 的 `scripts` 里，可以自己打开对照。

#### 其他会看到的符号

| 符号 | 意思 | 例子 |
|------|------|------|
| `curl` | 命令行发 HTTP 请求 | `curl localhost:3000/health/live` |
| `\|` | 管道：前一个命令的输出交给后一个 | `docker ps \| grep db` |
| `$(...)` | 先执行括号里的命令，把结果填进来 | `demo_$(date +%s)@example.com` |
| `>` | 把输出写进文件（覆盖） | `node src/index.js > app.log` |
| `--help` | 看某个命令的帮助 | `docker ps --help` |

#### curl 常用参数

`curl` 是命令行里的「浏览器」，用来发 HTTP 请求。

| 参数 | 意思 | 例子 |
|------|------|------|
| （不写） | 直接请求，打印响应体 | `curl localhost:3000/health/live` |
| `-s` | 静默模式：不显示进度条和错误提示 | `curl -s ...` |
| `-i` | 连响应头一起打印 | `curl -i ...` |
| `-X POST` | 指定请求方法 | `curl -X POST ...` |
| `-H 'k: v'` | 加一个请求头 | `curl -H 'content-type: application/json'` |
| `-d '...'` | 请求体 | `curl -d '{"message":"hi"}' ...` |
| `-w "..."` | 响应结束后再打印一段自定义格式 | `-w "\nHTTP %{http_code}\n"` |

`%{http_code}` 是 curl 的内置变量，会被替换成状态码（200、404、503…）。
`\n` 是换行。

> **zsh 小坑**：macOS 默认 shell 是 zsh，双引号里的 `!` 会触发历史展开。
> 比如 `"Passw0rd!2024"` 会报 `no such event: 2024`。
> 解决：换成单引号、写成 `\!`，或先执行 `set +H`。
>
> 命令记不住没关系。**知道「这一行在干什么、去哪查」就够了**，用多了自然会。

---

## 0. 先搞懂：数据库到底是什么

### 0.1 一个前端类比

你肯定用过 `localStorage`：

```js
localStorage.setItem('user', JSON.stringify({ name: '张三', age: 28 }))
```

数据库就是**加强版的 localStorage**：

| 能力 | localStorage | 数据库（Postgres） |
|------|--------------|-------------------|
| 存对象 | 只能存字符串 | 存成表，能按字段查 |
| 多人同时写 | 会互相覆盖 | 有并发控制 |
| 查询 | 只能整体读出来再过滤 | 用 SQL 按条件查 |
| 崩溃 | 可能写坏 | 有事务，要么全成要么全败 |
| 约束 | 没有 | 能强制「邮箱不能重复」 |

### 0.2 表、行、列是什么

```js
// 前端里你可能会这么写
const users = [
  { id: '1', email: 'a@x.com', name: '张三' },
  { id: '2', email: 'b@x.com', name: '李四' },
]
```

在数据库里：

- **表（table）** = 这个数组
- **行（row）** = 数组里的一个对象
- **列（column）** = 对象的字段
- **主键（primary key）** = 唯一标识一行的字段（通常是 `id`）

### 0.3 为什么不能用 JSON 文件

小项目可以，但这个项目不行，因为：

1. **并发**：两个用户同时发消息，同时写同一个文件会互相覆盖
2. **查询**：「查我最近 20 条会话」需要把整个文件读进内存再过滤
3. **崩溃**：写到一半断电，文件就坏了
4. **约束**：邮箱重复、角色只能是三种值，文件没法强制

### 0.4 这个项目要存什么

| 数据 | 改造前 | 改造后 |
|------|--------|--------|
| 用户 | 不存在 | `users` 表 |
| 会话 | 内存 `Map` | `conversations` 表 |
| 消息 | 内存 `Map` | `messages` 表 |
| 知识库文档元数据 | 内存 `Map` | `documents` 表 |
| 幂等键 | 不存在 | `idempotency_keys` 表（第 2 份冲刺讲） |

---

## 1. 起一个数据库

### 1.1 Docker 是什么

一句话：**Docker 是「打包好的运行环境」**。

你不用在本机装 Postgres、配环境变量、处理版本冲突——拉一个镜像，一行命令就能跑起来。

### 1.2 看 compose 文件

[docker-compose.dev.yml](../docker-compose.dev.yml)：

```yaml
services:
  db:
    image: pgvector/pgvector:pg17   # 用哪个镜像
    ports:
      - "5433:5432"                 # 本机 5433 → 容器 5432
    environment:
      POSTGRES_USER: workmind
      POSTGRES_PASSWORD: workmind
      POSTGRES_DB: workmind
    volumes:
      - workmind-db-data:/var/lib/postgresql/data   # 数据存哪
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U workmind"]
```

逐行解释：

- `image`：镜像名。`pg17` 是 Postgres 17，带 pgvector 扩展（以后做向量检索用）
- `ports`：**左边是本机端口，右边是容器端口**。用 5433 是因为你本机可能已经有 5432 的 Postgres
- `environment`：容器里的用户名/密码/数据库名
- `volumes`：数据持久化。不加的话，删容器 = 数据全没
- `healthcheck`：平台怎么判断「数据库起来了」

### 1.3 动手：把库跑起来（5 分钟）

```bash
# 启动
pnpm db:up

# 看状态，应该显示 healthy
docker ps --format "{{.Names}}\t{{.Status}}"

# 如果一直 unhealthy，看日志
docker compose -f docker-compose.dev.yml logs db
```

### 1.4 连上去看看

```bash
psql "postgres://workmind:workmind@localhost:5433/workmind"
```

进去之后敲：

```sql
\dt        -- 列出所有表（现在是空的）
\q         -- 退出
```

现在还没表，下一步设计。

---

## 2. 设计表：从「对象」到「表」

### 2.1 先看数据之间的关系

```
一个用户
├── 有很多会话（conversations）
│   └── 每个会话有很多消息（messages）
└── 有很多文档（documents）
```

画成图：

```
users 1 ──── n conversations 1 ──── n messages
  │
  └──── n documents
```

### 2.2 四张表

完整 SQL 在 [migrations/001_init.sql](../migrations/001_init.sql)，这里讲「为什么」。

#### users：用户

```sql
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  display_name  text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
```

| 字段 | 什么意思 |
|------|----------|
| `uuid` | 一种随机 ID，比如 `c7a84176-e1ea-...` |
| `gen_random_uuid()` | 自动生成 uuid |
| `PRIMARY KEY` | 主键，唯一标识一行 |
| `NOT NULL` | 必填 |
| `DEFAULT` | 不填时的默认值 |
| `timestamptz` | 带时区的时间 |

**为什么主键用 uuid，不用 1、2、3？**

因为自增 id 可以被遍历：`/api/chat/1`、`/2`、`/3` 就能把别人的数据爬出来。
uuid 猜不到。

> 例外：`messages` 用自增（`bigint`），因为消息是「按顺序追加」，自增天然有序、索引更小。

**为什么时间用 `timestamptz` 不用 `timestamp`？**

`timestamp` 不带时区。服务器换个时区，数据就差 8 小时。
`timestamptz` 存的是绝对时间点，显示时再转换。

#### conversations：会话

```sql
CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT '新对话',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

`REFERENCES users(id)` 是**外键**：这个 `user_id` 必须是 `users` 表里存在的 id。

前端类比你熟：`comment.postId` 必须对应一个真实帖子。

`ON DELETE CASCADE` 的意思是：**删用户时，他的会话自动删掉**。

不加会怎样？删了用户，他的会话变成「孤儿数据」，越积越多。

> 代价：误删用户会连带删光数据。生产上常用「软删除 + 归档」，这是取舍，不是对错。

#### messages：消息

```sql
CREATE TABLE messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content         text NOT NULL,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
```

**为什么消息用自增，而用户/会话用 uuid？**

| | 用户 / 会话 | 消息 |
|---|---|---|
| 会不会出现在 URL 里 | 会 | 不会 |
| 主键类型 | `uuid`（防枚举） | `bigint` 自增 |
| 插入模式 | 随机 | **追加**（永远加在最后） |
| 怎么排序 | 按 `updated_at` | 按 `id` 本身就够 |

三个原因：

1. **省空间**：`bigint` 占 8 字节，`uuid` 占 16 字节。索引里每条记录都要存主键，100 万条消息，索引能差将近一半。
2. **插入快**：自增值永远变大，B 树索引只需要在最右边追加；uuid 是随机的，可能插到索引中间，导致「页分裂」和碎片。
3. **天然有序**：查一个会话的消息，直接 `ORDER BY id` 就是时间顺序，不用额外按 `created_at` 排序，也不用再建一个时间索引。

> 类比：自增像银行排队取号（1、2、3，新号永远在最后）；uuid 像随机发号，每次来的人都可能插到队伍中间。

`GENERATED ALWAYS AS IDENTITY` 是 SQL 标准的自增写法：

- `GENERATED ALWAYS`：不允许你手动指定 id（防止插错）
- `IDENTITY`：由数据库自动生成

> 老写法是 `bigserial`，也能用，但 `IDENTITY` 是标准、权限更严格。

**那消息 id 会不会被猜？** 会，但消息必须带上 `conversation_id`，而会话有归属校验（下一节 authz 讲）。单独猜一个消息 id 拿不到数据。

---

`CHECK (role IN (...))` 是**约束**：role 只能是这三个值，写 `hacker` 会直接报错。

为什么约束要放在数据库，而不是只写在代码里？

- 应用层校验是为了给用户友好提示
- 数据库约束是**最后一道防线**：防有人绕过 API 直接改库、防你的代码有 bug

#### documents：文档元数据

```sql
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       text NOT NULL,
  file_name   text NOT NULL,
  category    text NOT NULL DEFAULT '通用',
  char_count  integer NOT NULL DEFAULT 0,
  chunk_count integer NOT NULL DEFAULT 0,
  status      text NOT NULL DEFAULT 'ready'
              CHECK (status IN ('processing', 'ready', 'failed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
```

> 这里**故意没有建 chunk 表**。因为 chunk 的向量维度取决于以后选哪个 embedding 模型，现在写死就是埋雷。

### 2.3 唯一索引：邮箱不能重复

```sql
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));
```

`UNIQUE INDEX` = 唯一索引：插入重复值会报错。

为什么是 `lower(email)` 而不是 `email`？

否则 `Foo@x.com` 和 `foo@x.com` 会被当成两个账号，用户会疯。

**关键细节**：查询时也必须写 `lower(email) = lower($1)`，索引才会生效。

> 这是「建了索引却没用上」的经典事故。

### 2.4 索引是什么

书前面有目录，找内容不用翻完整本。索引就是数据库的目录。

这个项目建了这些：

| 索引 | 给哪个查询用 |
|------|--------------|
| `conversations (user_id, updated_at DESC)` | 「我的会话，按最近活跃排序」 |
| `messages (conversation_id, id)` | 「拉某个会话的历史消息」 |
| `documents (user_id, created_at DESC)` | 「我的文档，按时间排序」 |

没有索引会怎样？数据少时没事，数据一多，每次查询都全表扫描。

#### 举个例子：复合索引的「顺序」为什么重要

假设 `conversations` 表有这几行：

| id | user_id | updated_at |
|----|---------|------------|
| c1 | u1 | 1 月 1 日 |
| c2 | u2 | 1 月 3 日 |
| c3 | u1 | 1 月 5 日 |

索引 `(user_id, updated_at DESC)` 内部会排成这样：

```
u1 → 1月5日 (c3)
u1 → 1月1日 (c1)
u2 → 1月3日 (c2)
```

查「u1 的会话，按最近排序」时：

1. 先在索引里跳到 `u1` 那一段
2. 这段本身已经按时间倒序排好
3. 直接取前 10 条，**不用扫全表，也不用额外排序**

如果把索引写成 `(updated_at, user_id)`，它会先按时间排：

```
1月5日 → u1
1月3日 → u2
1月1日 → u1
```

这时你要找 u1，就得一条条往后翻、过滤掉 u2。**列的顺序反了，索引就不好用了。**

这就是「复合索引」的规则，记住一句：

> **查询条件要从索引的第一列开始用，顺序不能跳。**

- ✅ `WHERE user_id = ? ORDER BY updated_at DESC` → 用得上
- ❌ `WHERE updated_at > ?`（不带 user_id）→ 用不上这个索引

#### 三个普通索引分别服务谁

| 索引 | 服务的查询 | 第一列为什么是它 |
|------|------------|------------------|
| `conversations (user_id, updated_at DESC)` | 我的会话列表 | 先按人过滤 |
| `messages (conversation_id, id)` | 某个会话的历史消息 | 先按会话过滤 |
| `documents (user_id, created_at DESC)` | 我的文档列表 | 先按人过滤 |

它们都是**普通索引**（只加速查询，不限制重复）。

而 `users_email_lower_uq` 是**唯一索引**：除了加速，还强制「不能重复」。

#### 为什么不多建几个索引

- 每次 INSERT / UPDATE，索引也要跟着改 → **写变慢**
- 索引占磁盘
- 优化器面对太多索引反而可能选错

**只给「经常按它查/排序」的列建索引。**

### 2.5 动手：看表结构（10 分钟）

先跑迁移（下一节讲原理，这里先用）：

```bash
pnpm migrate

psql "postgres://workmind:workmind@localhost:5433/workmind"
```

```sql
\dt                          -- 看有哪些表
\d users                     -- 看 users 的字段和索引
\d conversations            -- 看外键
SELECT indexname FROM pg_indexes WHERE tablename = 'users';
\q
```

> `pg_indexes` 是 PostgreSQL 自带的「索引清单」视图（`pg_` 开头的一般都是系统内置的）。
> 它每个索引一行，列有 `tablename`、`indexname`、`indexdef`（完整的建索引语句）。
>
> 想看完整定义，可以用：
>
> ```sql
> SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'users';
> ```
>
> `\d users` 是「给人看的排版版」，`pg_indexes` 是「给程序/查询用的表」——信息一样，用途不同。

### 2.6 自测

- 为什么主键用 uuid？消息表为什么例外？
- `ON DELETE CASCADE` 的作用和代价？
- 为什么唯一索引要写 `lower(email)`？

---

## 3. 迁移：数据库的 git

> 一句话：**把「改表结构」写成一张张有编号的施工单，按顺序执行一次，执行过的打勾。**

### 3.1 先看一个事故

假设你直接在 `psql` 里敲：

```sql
ALTER TABLE users ADD COLUMN phone text;
```

你本地好了。但是：

- 测试环境没加 → 上线时查询报错「column phone does not exist」
- 同事拉代码，不知道你改过 → 他本地也没有
- 线上出问题想回滚，但你不知道当时改了哪几句、顺序是什么
- 三个实例同时启动，都去执行 → 冲突

**问题不是 SQL 写错了，是「改动没有被记录、没有按顺序执行」。**

### 3.2 迁移由三部分组成

| 部分 | 是什么 | 在这个项目里 |
|------|--------|--------------|
| 迁移文件 | 一个个 `.sql` 文件，按编号排序 | `migrations/001_init.sql`、`002_idempotency.sql` |
| 记录表 | 记「哪些文件执行过」 | `schema_migrations` |
| 执行器 | 读文件、判断、执行、记录 | [scripts/migrate.mjs](../scripts/migrate.mjs) |

记录表长这样：

```sql
CREATE TABLE schema_migrations (
  version    text PRIMARY KEY,      -- 文件名，如 001_init
  checksum   text NOT NULL,         -- 文件内容的指纹
  applied_at timestamptz NOT NULL DEFAULT now()  -- 什么时候执行的
);
```

每执行完一个文件，就插一行。**下次再跑，看到这行就跳过。**

### 3.3 执行器到底做了什么

`pnpm migrate` 背后是 `node scripts/migrate.mjs`，它按顺序做 7 步：

```
1. 连上数据库
2. 拿一把「只有我能进」的锁（advisory lock）
3. 确保 schema_migrations 表存在
4. 读出已经执行过的版本号
5. 扫描 migrations/ 下的所有 .sql，按文件名排序
6. 对每个文件：
     a. 算它的指纹（checksum）
     b. 执行过？
          → 指纹一致：跳过
          → 指纹不一致：报错，停止
     c. 没执行过？
          → BEGIN（开事务）
          → 执行文件里的 SQL
          → 插入一行记录
          → COMMIT
          → 失败就 ROLLBACK
7. 放锁、断开连接
```

**核心就一句：执行过的跳过，没执行过的执行，执行完记一笔。**

### 3.4 三个「为什么」

#### ① 为什么用记录表，而不是 `CREATE TABLE IF NOT EXISTS`

`CREATE TABLE IF NOT EXISTS` 只能保证「表存在」，**不能保证「表是最新的」**。

假设你后来给 users 加了一列 phone，但用的是 `IF NOT EXISTS`：

```sql
CREATE TABLE IF NOT EXISTS users (...);   -- 表已存在，整句被跳过
```

新列根本不会加上去，而你以为改成功了。

**记录表保证的是「这个文件执行过没有」，和表结构无关。**

#### ② 为什么要有 checksum

checksum = 文件内容的指纹（一段哈希）。

场景：你执行过 `001`，后来偷偷改了 `001` 里的一句话。下次执行时：

- 没 checksum：执行器以为「001 执行过了」，直接跳过 → 你的修改永远不会生效
- 有 checksum：对不上 → 直接报错「文件被改过」

所以规则是：**已执行的迁移不许改，想改就新增 002。**

#### ③ 为什么要有 advisory lock

> **先解释「锁」**：一种「同一时间只允许一个人做某件事」的机制。
>
> 生活里到处都是：
> - 试衣间门上的锁：里面有人，外面就得等
> - 施工队挂在门上的牌子：这间我在装，别人别进
> - 抢票时的「排队中」：先来后到，不能同时抢
>
> 数据库是**多个进程共享**的。两个进程同时改同一张表，会互相踩踏，所以需要锁。
>
> 数据库里的锁分两类：
>
> | 类型 | 谁加的 | 例子 |
> |------|--------|------|
> | 行锁 / 表锁 | **数据库自动加** | 你 `UPDATE` 一行，别人改同一行要等你提交 |
> | **advisory lock** | **应用自己加** | 我们约定「数字 12345 代表迁移」，谁拿到谁干活 |
>
> advisory（顾问式）的意思是：**数据库不关心你锁的是什么，它只认一个数字**。
> 你说「我要锁 12345」，它保证同一时间只有一个连接能拿到 12345。
>
> **先解释「实例」**：一个正在运行的服务副本。
>
> 本地 `pnpm dev` 只起 **1 个**。生产上会同时跑 2~5 个一模一样的副本，原因有三个：
> - **高可用**：一个挂了，另一个还能接客
> - **扩容**：一个扛不住流量，多开几个分担
> - **滚动发布**：不停服更新，新旧副本会短暂共存
>
> 滚动发布的过程：
>
> ```
> 开始：  [v1] [v1] [v1]
> 起新：  [v1] [v1] [v2]   ← 此时 v1 和 v2 同时存在
> 停旧：  [v1] [v2]
> 再起：  [v1] [v2] [v2]
> ...
> 结束：  [v2] [v2] [v2]
> ```
>
> 如果「执行迁移」写在应用启动逻辑里，那么上图的每一步，都可能有多个实例同时跑迁移。

`pg_advisory_lock` 是 PostgreSQL 提供的一把「应用层锁」——数据库帮你保证：同一时间只有一个进程能拿到它。

场景：滚动发布时 3 个实例同时启动，都跑迁移：

```
实例 A 拿到锁 → 开始建表
实例 B/C 在等锁 → 等 A 放锁后，它们发现「已经执行过」→ 跳过
```

没有这把锁，3 个实例可能同时执行同一条 `CREATE TABLE`，轻则报错，重则互相卡死。

**advisory lock 的几个用法：**

| 写法 | 行为 |
|------|------|
| `pg_advisory_lock(n)` | 拿锁，**拿不到就一直等** |
| `pg_try_advisory_lock(n)` | 拿锁，拿不到**立刻返回 false**，不等 |
| `pg_advisory_unlock(n)` | 放锁 |
| `pg_advisory_xact_lock(n)` | 事务级锁，事务结束自动放 |

我们用的是第一种：反正迁移必须跑，等一下没关系。

**为什么 key 要用 `hashtext`？**
advisory lock 的 key 必须是数字，`hashtext('workmind:migrations')` 把字符串转成一个固定数字。
好处是可读：看到代码就知道这把锁是给迁移用的，而不是一个魔法数字 `12345`。

**为什么不用唯一约束兜底？**
`schema_migrations.version` 是主键，第二个进程插入时会冲突、回滚。
理论上也能防止「记录两条」，但：
- 两个进程会**白跑一遍 DDL**（建表、改表）
- 第二个进程会抛一个难看的唯一冲突错误
- 你还得处理「冲突了怎么重试」

**锁是「一开始就别进来」，唯一约束是「撞了再说」。** 迁移这种重活，前者更合适。

**锁会不会死锁？**

> **先解释「死锁」**：两个人各拿着对方需要的东西，谁也不肯先松手。
>
> 生活例子：两辆车在窄路相遇，都让对方倒车，结果谁都走不了。
>
> 数据库里的经典例子：
>
> ```
> 事务 1：锁了 A 行 → 想锁 B 行（等）
> 事务 2：锁了 B 行 → 想锁 A 行（等）
> ```
>
> 两边都在等对方放手，**永远等下去**。
>
> **死锁 vs 阻塞：**
>
> | | 谁在等谁 | 会不会自己解开 |
> |---|---|---|
> | 阻塞 | A 拿着，B 等 A 干完 | 会（A 完了 B 就继续） |
> | 死锁 | A 等 B，B 等 A | **不会**（除非杀一个） |
>
> PostgreSQL 会检测死锁，然后主动杀掉其中一个事务，报
> `deadlock detected`，让另一个继续。

我们的迁移**不会死锁**，因为：

1. 只用了**一个** key，没有「A 锁 1 等 2、B 锁 2 等 1」
2. 所有进程都是「先抢同一把锁」，最坏情况只是**排队**
3. 进程崩了，连接断开，数据库自动释放锁

真正容易死锁的是「一个事务里锁多张表、顺序还不一致」。所以经验法则是：
**多个事务访问同样的资源时，按同样的顺序加锁。**

#### ④ 为什么每个迁移要单独一个事务

假设 `001` 里有 5 条 SQL，第 3 条失败了：

- 有事务：前 2 条回滚，数据库干净，修好再跑
- 没事务：前 2 条已经生效，第 3 条失败，数据库处于「一半」的状态，很难收拾

### 3.5 动手（10 分钟）

```bash
# 第一次：执行
pnpm migrate
# → 执行 001_init ...
# ✓ 001_init 完成

# 第二次：幂等（重复执行结果一样）
pnpm migrate
# = 001_init 已执行，跳过

# 只看状态
pnpm migrate:status
```

**故意破坏一次，理解 checksum：**

```bash
# 1. 在 migrations/001_init.sql 里随便加一个空格
# 2. 再跑
pnpm migrate
# 应该报：迁移 001_init 已执行过，但文件内容被修改过
# 3. 把空格删掉，恢复原样
```

**再观察一次事务：**

```bash
# 新建 migrations/003_bad.sql，内容：
#   CREATE TABLE demo_ok (id int);
#   这是一句语法错误的 SQL;
# 跑 pnpm migrate
# 应该报错，并且 schema_migrations 里没有 003，demo_ok 表也不存在
# 删掉 003_bad.sql
```

### 3.6 常见误解

**「迁移就是建表脚本」**
→ 不只是建表，加列、改类型、加索引、写初始数据都算。

**「迁移可以随便改」**
→ 已执行的不能改，只能新增。

**「迁移失败重跑就行」**
→ 要看失败在哪一步。有事务保护时重跑安全；手动改过库就可能不一致。

### 3.7 自测

1. 迁移表 `schema_migrations` 里存了什么？为什么需要它？
2. checksum 不一致时，执行器为什么必须报错而不是跳过？
3. advisory lock 解决什么场景的问题？
4. 为什么每个迁移要单独一个事务？
5. 为什么不能用 `CREATE TABLE IF NOT EXISTS` 代替迁移？

---

### 3.8 附：`migrate.mjs` 逐段解读

看不懂 `scripts/migrate.mjs` 的话，对着下面一段段看。

#### ① 导入：每个包干什么

```js
import 'dotenv/config'                        // 把 .env 读进 process.env
import { readdir, readFile } from 'node:fs/promises'  // 异步读目录/读文件
import { createHash } from 'node:crypto'      // 算哈希（checksum）
import path from 'node:path'                  // 拼路径、取文件名
import { fileURLToPath } from 'node:url'      // file:// URL 转成本地路径
import pg from 'pg'                           // PostgreSQL 客户端
```

- `node:` 前缀表示 Node 内置模块，不用安装
- `fs/promises` 是「异步版的文件操作」，用法都是 `await`
- `import.meta.url` 是「当前这个文件自己的路径」

#### ② 算出迁移目录

```js
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url))
```

`new URL('../migrations/', import.meta.url)` = 以当前文件为起点，找上一层的 `migrations/` 目录。
好处：**不管你在哪个目录执行命令，都能找对位置**。

#### ③ 建一个数据库连接

```js
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  application_name: 'workmind-migrate',
})

await client.connect()
```

- `Client` = **一条**数据库连接
- `Pool`（项目别处用的）= 一个连接池，一次给多条
- 这里用 `Client` 是因为：advisory lock 是**会话级**的，必须始终用同一条连接
- `application_name` 会出现在数据库的 `pg_stat_activity` 里，排查时能认出是谁

#### ④ `client.query()` 是什么

```js
const result = await client.query('SELECT version, checksum FROM schema_migrations')
// result = { rows: [{ version, checksum }, ...], rowCount: 2 }
```

- 第一个参数是 SQL 字符串
- 第二个参数（可选）是**参数数组**，SQL 里用 `$1`、`$2` 占位：

```js
await client.query(
  'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
  [version, checksum]
)
```

**为什么不用字符串拼接？** 防 SQL 注入。`$1` 会被数据库当成「值」，不会被当成 SQL 代码。

#### ⑤ advisory lock：一次只让一个人进

```js
await client.query('SELECT pg_advisory_lock(hashtext($1))', [LOCK_KEY])
```

- `pg_advisory_lock(n)`：数据库提供的一把「应用层锁」，会话级
- `hashtext('workmind:migrations')`：把字符串转成一个数字（锁需要一个数字 key）
- 拿到锁的进程继续；别的进程会**阻塞等待**

收尾时释放：

```js
await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {})
await client.end()
```

`.catch(() => {})`：连接已经断了的话，解锁会报错，忽略即可（断开也会自动释放）。

#### ⑥ 读文件、算 checksum

```js
const files = (await readdir(MIGRATIONS_DIR))
  .filter((f) => f.endsWith('.sql'))
  .sort()

for (const file of files) {
  const version = path.basename(file, '.sql')          // 001_init.sql → 001_init
  const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8')
  const checksum = createHash('sha256').update(sql).digest('hex').slice(0, 16)
  ...
}
```

- `readdir` 列出目录内容
- `filter` 只要 `.sql`
- `sort` 按文件名排序（`001`、`002` 的顺序）
- `createHash('sha256')` 算指纹，`.slice(0, 16)` 只留前 16 位，够用又好看
- `.digest('hex')` 是「收尾输出」：`update` 喂数据，`digest` 出结果，且只能调用一次

#### ⑦ 已执行的记录放进 Map

```js
const appliedRows = await client.query('SELECT version, checksum FROM schema_migrations')
const applied = new Map(appliedRows.rows.map((r) => [r.version, r.checksum]))
```

`Map` 就是「键 → 值」的字典，之后用 `applied.has(version)` 判断「跑过没」，O(1)。

#### ⑧ 事务三步

```js
await client.query('BEGIN')        // 开始事务
await client.query(sql)            // 执行迁移文件里的 SQL
await client.query('INSERT ...')   // 记一笔
await client.query('COMMIT')       // 提交

// 任何一步失败：
await client.query('ROLLBACK')     // 回滚，前面全白做
```

> SQL 事务不是 JS 的 try/catch，它是数据库层面的「要么全成、要么全败」。

#### ⑨ 命令行参数

```js
const statusOnly = process.argv.includes('--status')
```

`process.argv` 是命令行参数的数组。`pnpm migrate:status` 实际执行 `node scripts/migrate.mjs --status`，所以能检测到。

#### API 速查表

| API | 作用 | 一句话 |
|-----|------|--------|
| `client.connect()` | 建立连接 | 打电话 |
| `client.query(sql, params)` | 执行 SQL | 说一句话 |
| `client.end()` | 关闭连接 | 挂电话 |
| `pg_advisory_lock(n)` | 拿会话锁 | 进门前拿钥匙 |
| `readdir` / `readFile` | 读目录/文件 | 打开文件夹/文件 |
| `createHash('sha256')` | 算指纹 | 给文件按手印 |
| `path.join` / `basename` | 拼路径/取文件名 | 路径工具 |
| `new Map(pairs)` | 建字典 | 查表 |
| `process.argv` | 命令行参数 | 你敲命令时带的东西 |

---

## 4. 连接池与事务

> 这一节两个东西：**连接池**（怎么省着用连接）和**事务**（怎么保证一批操作不出错）。

### 4.1 先搞懂：一个「连接」是什么

你的 Node 进程要操作数据库，必须先**建立一条连接**。过程大概是这样：

```
1. TCP 三次握手（网络层握手）
2. 身份认证（用户名/密码）
3. 数据库为你分配资源
```

这个过程要 **几十毫秒**。

如果每个请求都新建一条连接：

- 100 个并发请求 → 100 次握手 + 100 次认证
- 数据库的连接数是有上限的（默认 100 左右），很快就爆

> 类比：你给客服打电话。每次咨询都重新拨号、听一遍菜单、报一遍身份证——很慢。
> 连接池就是「**通话保持**」：打完这通，下个问题接着用同一条线。

### 4.2 连接池是什么

**连接池 = 预先建好一批连接，用完不关，放回去给下一个请求用。**

[src/db/pool.js](../src/db/pool.js)：

```js
new Pool({
  connectionString: config.db.url,
  max: 10,                        // 池子里最多 10 条连接
  idleTimeoutMillis: 30_000,      // 空闲 30 秒就释放
  connectionTimeoutMillis: 3_000, // 拿不到连接最多等 3 秒
})
```

逐个解释：

| 参数 | 意思 | 为什么这么设 |
|------|------|--------------|
| `max: 10` | 最多同时 10 条 | 再多数据库扛不住 |
| `idleTimeoutMillis` | 空闲 30 秒就关掉 | 占着不用是浪费 |
| `connectionTimeoutMillis` | 拿连接最多等 3 秒 | 等不到就报错，别让请求无限挂起 |

**`max` 不是越大越好。**

Postgres 每一条连接在数据库里都是一个**独立进程**，占内存。
经验公式：

```
实例数 × poolMax < 数据库最大连接数 × 0.8
```

比如 3 个实例、数据库上限 100：每个实例 `max` 设 20 左右，而不是 100。

### 4.3 事务是什么

**场景：转账。**

```
A 账户 -100
B 账户 +100
```

如果第一步成功、第二步失败：

- 没有事务：A 少了 100，B 没加 → **钱凭空消失**
- 有事务：两步要么都成功，要么都不做

**事务 = 一批操作，要么全成功、要么全失败。**

#### 三个 SQL 命令

| 命令 | 意思 |
|------|------|
| `BEGIN` | 开始事务：接下来的操作先「暂存」 |
| `COMMIT` | 提交：把暂存的操作真正写进去 |
| `ROLLBACK` | 回滚：把暂存的操作全部撤销 |

#### 代码怎么写

[src/db/pool.js](../src/db/pool.js)：

```js
export async function withTransaction(fn) {
  const client = await pool.connect()   // 1. 从池里拿一条连接
  try {
    await client.query('BEGIN')         // 2. 开始事务

    const result = await fn(client)     // 3. 执行你的操作

    await client.query('COMMIT')        // 4. 全部成功 → 提交
    return result
  } catch (err) {
    await client.query('ROLLBACK')      // 5. 任何一步失败 → 回滚
    throw err
  } finally {
    client.release()                    // 6. 把连接还给池子（不是关闭！）
  }
}
```

用法：

```js
await withTransaction(async (client) => {
  await client.query('UPDATE accounts SET balance = balance - 100 WHERE id = $1', [a])
  await client.query('UPDATE accounts SET balance = balance + 100 WHERE id = $1', [b])
})
```

中间任何一步抛错，`catch` 里会 `ROLLBACK`，两步都不生效。

> `client.release()` 和 `client.end()` 不一样：
> - `release()`：把连接**还回池子**，下次还能用
> - `end()`：真正**关闭**连接

### 4.4 最大的坑：事务绑定在「连接」上

这是这一节最重要的一句话：

> **`BEGIN` 是在某一条具体的连接上说的，不是在整个数据库上说的。**

#### 错误示范

```js
await withTransaction(async (client) => {
  await client.query('UPDATE A ...')   // ✅ 在连接 1 上，事务里
  await query('UPDATE B ...')          // ❌ 全局 query，从池里拿了连接 2！
})
```

发生了什么：

```
连接 1：BEGIN → UPDATE A → ...（等着 COMMIT）
连接 2：UPDATE B          ← 不在事务里，立刻生效了
连接 1：ROLLBACK          ← 只回滚了 A，B 已经改完了
```

**结果：你以为回滚了，其实 B 没回滚。**

#### 想亲眼看到「是两条连接」？

PostgreSQL 每条连接都有一个进程 id，用 `pg_backend_pid()` 能看到：

```js
import { pool, query, withTransaction } from './src/db/pool.js'

await withTransaction(async (client) => {
  const a = await client.query('SELECT pg_backend_pid() AS pid')
  const b = await query('SELECT pg_backend_pid() AS pid')
  console.log('client 的 pid:', a.rows[0].pid)   // 比如 1234
  console.log('query 的 pid: ', b.rows[0].pid)   // 比如 5678
})
```

两个 pid 不一样，就说明**它们真的是两条不同的连接**。

为什么 `query()` 不会拿到同一条？

因为 `pool.connect()` 把连接**借出去**了，在 `release()` 之前，这条连接不在池子里，`pool.query()` 只能拿别的。

#### 先解释：什么是「仓储函数」

**仓储（Repository）= 专门和数据库打交道的函数集合。**

- 路由里**不写 SQL**，只调用仓储函数
- 仓储函数里**只有 SQL**，不处理 HTTP

前端类比：组件里不直接写 `axios.get('/api/user')`，而是调用 `api/user.js` 里的 `getUser()`。
仓储就是后端版的 `api/` 目录。

这个项目里：

```
src/db/repositories/
├── users.js           // createUser / findUserByEmail / findUserById
├── conversations.js   // createConversation / listConversations / findConversationById
└── messages.js        // appendMessage / listRecentMessages
```

调用链：

```
路由 routes/chat.js
  → 调用 createConversation({ userId, title }, client)
    → 仓储 conversations.js 里执行 INSERT
      → 连接池 pool.js
        → PostgreSQL
```

所以「仓储函数」就是这些文件里导出的函数，比如：

```js
// src/db/repositories/conversations.js
export async function createConversation({ userId, title }, client) {
  const run = db(client)
  const { rows } = await run(
    `INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING *`,
    [userId, title]
  )
  return mapConversation(rows[0])
}
```

**好处**：以后要换表结构、加缓存、换数据库，只改仓储层，路由不用动。

#### 为什么仓储函数要接收 `client`

```js
export async function createConversation({ userId, title }, client) {
  const run = db(client)   // 传了 client 就用它；没传就用池
  const { rows } = await run(`INSERT ...`, [userId, title])
  ...
}
```

`db(client)` 就是个小工厂：

```js
export function db(client) {
  if (!client) return query                      // 没传 → 用池
  return (text, params) => client.query(text, params)  // 传了 → 用这条连接
}
```

调用方把 `client` 一路传下去，所有操作就都在同一个事务里：

```js
await withTransaction(async (client) => {
  const conv = await createConversation({ userId, title }, client)
  await appendMessage({ conversationId: conv.id, content }, client)
})
```

> 面试话术：**「事务绑定在连接上，不是绑定在数据库上。所以仓储必须支持传入事务连接。」**

### 4.5 为什么不能在事务里等 LLM

假设你这样写：

```js
await withTransaction(async (client) => {
  await appendMessage(...)                 // 写用户消息
  const reply = await chatModel.invoke(...) // 调模型，30 秒
  await appendMessage(...)                 // 写回复
})
```

这 30 秒里，这条连接**一直被占着**。

池子只有 10 条连接，10 个用户同时发消息 → 池子满了 → 第 11 个请求等 3 秒后超时。

**正确做法：把事务拆小，模型调用放在事务外面。**

```
事务 1：写用户消息 → 提交
（不在事务里）调模型
事务 2：写助手回复 + 更新会话时间 → 提交
```

代价：如果第 2 步失败，用户消息已经落库了——但这是可接受的，比「连接池被打爆」好得多。

### 4.6 动手：验证约束和事务（10 分钟）

```bash
pnpm verify:db
```

应该看到 5 项全过：

```
✓ 邮箱唯一性不区分大小写
✓ 删除用户级联清理会话与消息
✓ CHECK 约束拦住非法 role
✓ 事务抛错后自动回滚
✓ 事务提交后数据可见
```

其中「事务抛错后自动回滚」和「事务提交后数据可见」，就是这一节的实验。

### 4.7 自测

1. 为什么连接池 `max` 不能设很大？
2. `client.release()` 和 `client.end()` 有什么区别？
3. `BEGIN` 是在数据库上生效，还是在连接上生效？
4. 为什么仓储函数要接收 `client` 参数？
5. 为什么不能在事务里等 LLM？

---

## 5. 接进健康检查## 5. 接进健康检查

[src/db/pool.js](../src/db/pool.js) 在加载时做了两件事：

```js
registerCheck('postgres', async () => {
  await pool.query('SELECT 1')
})

onShutdown('postgres', async () => {
  await pool.end()
})
```

于是 `/health/ready` 会自动多一项 `postgres` 检查，退出时也会自动关连接池。

### 动手（5 分钟）

```bash
pnpm dev
curl -s localhost:3000/health/ready

docker stop workmind-db
curl -s -w "\nHTTP %{http_code}\n" localhost:3000/health/ready   # 预期输出最后一行是 HTTP 503

docker start workmind-db
```

---

## 6. 完整动手（30 分钟，按顺序）

```bash
# 1. 起库
pnpm db:up

# 2. 跑迁移
pnpm migrate

# 3. 看表结构
psql "postgres://workmind:workmind@localhost:5433/workmind" -c "\d users"

# 4. 验证约束和事务
pnpm verify:db

# 5. 健康检查
pnpm dev
curl -s localhost:3000/health/ready
```

---

## 7. 小结（三句话）

```
问题：数据放内存，重启就丢，也没法多实例
做法：Postgres + 迁移 + 外键/索引/约束 + 连接池 + 事务
边界：chunk/向量还没落库；迁移只增不改，改表要新增 002
```

---

## 8. 代码对照表

| 你想看 | 打开 |
|--------|------|
| 建表 SQL | [migrations/001_init.sql](../migrations/001_init.sql) |
| 迁移执行器 | [scripts/migrate.mjs](../scripts/migrate.mjs) |
| 连接池 + 事务 | [src/db/pool.js](../src/db/pool.js) |
| 验收脚本 | [scripts/verify-db.mjs](../scripts/verify-db.mjs) |
| 配置里的数据库项 | [src/config/schema.js](../src/config/schema.js) 的 `DATABASE_URL` |

---

## 9. 常见误解

**「数据库就是存数据的地方」**
→ 它还负责并发控制、约束、事务、查询优化。

**「表结构随便改」**
→ 线上表结构是契约，改要迁移、要兼容、要回滚。

**「索引越多越好」**
→ 索引会让写入变慢、占空间。只给「经常按它查」的字段建。

**「事务越大越好」**
→ 事务会占着连接。绝不能在事务里等 LLM（模块 1 讲过连接池）。

---

## 10. 验收清单

```bash
pnpm db:up
pnpm migrate            # 成功
pnpm migrate            # 幂等，跳过
pnpm verify:db          # 5 项全过
curl -s localhost:3000/health/ready   # postgres ok
```

全部通过，这一节就算过。

---

## 附：设计笔记版

想看更细的设计说明（面试前复习）：[sprint-01-postgres-notes.md](./sprint-01-postgres-notes.md)
