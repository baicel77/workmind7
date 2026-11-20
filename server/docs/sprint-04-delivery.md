# 冲刺 4 · 交付上线（零基础版）

> 这一份从「代码」讲到「线上 URL」：只讲 6 个关卡，不堆细节。
>
> 最初的设计笔记在 [sprint-04-delivery-notes.md](./sprint-04-delivery-notes.md)。

---

## 0. 全貌

### 0.1 一句话

> **让别人能通过一个 URL 稳定地用你的服务；出了问题，你能查、能修、能退。**

### 0.2 从代码到 URL，要过 6 关

```
你的代码
  ↓ ① 打包成镜像
  ↓ ② 准备数据库（跑迁移）
  ↓ ③ 启动应用（连上数据库）
  ↓ ④ 健康检查（平台确认你能接客）
  ↓ ⑤ 冒烟测试（上线后点一遍）
  ↓
线上 URL
  ↓ 出问题
  ⑥ 回滚
```

| 关卡 | 解决什么 | 方案 |
|------|----------|------|
| ① 打包 | 换台机器怎么还能跑 | Docker 镜像 |
| ② 数据库 | 表结构怎么跟着代码走 | 迁移任务 |
| ③ 启动 | 数据库和应用怎么一起跑 | compose |
| ④ 健康 | 平台怎么知道你能接客 | live / ready |
| ⑤ 验收 | 线上真的能用吗 | 冒烟测试 |
| ⑥ 回滚 | 上线坏了怎么退 | 应用回滚 / 数据库补偿 |

还有三件保障：**密钥管理**、**CI**、**部署平台**（本文 §6 一页讲完）。

### 0.3 一个类比：开餐厅

| 交付概念 | 餐厅里对应什么 |
|----------|----------------|
| 代码 | 菜谱 |
| 镜像 | 菜谱 + 食材 + 厨具打包成「开店套装」 |
| 容器 | 用套装开火营业 |
| 迁移 | 摆好桌椅、装好收银机 |
| live | 店门开着、店员在 |
| ready | 厨房能出菜 |
| CI | 每天开业前检查煤气、食材 |
| 冒烟测试 | 试营业点几个招牌菜 |
| 回滚 | 新菜谱出问题，换回上一版 |

### 0.4 读完这一份，你应该能回答

1. 镜像和容器的区别？
2. 为什么迁移要独立成任务？
3. `live` 和 `ready` 分别什么时候用？
4. CI 至少跑哪三件事？
5. 应用能回滚，数据库为什么不能？

答不上来就回到对应小节，不用往下赶。

---

## 1. 第 1 关：打包成镜像

### 1.0 先认识这些词

| 词 | 人话 | 类比 |
|----|------|------|
| Docker | 打包和运行容器的工具 | 集装箱系统 |
| Docker Desktop | 你电脑上的 Docker 服务 | 码头 |
| daemon | 后台真正干活的进程 | 码头工人 |
| 镜像（image） | 只读模板：代码 + 依赖 + 环境 | 安装包 |
| 容器（container） | 镜像跑起来的一个实例 | 装好并运行的程序 |
| Dockerfile | 构建镜像的脚本 | 菜谱 |
| 基础镜像 | `FROM` 的那个镜像 | 半成品底料 |
| 构建上下文 | `docker build .` 发给 Docker 的目录 | 装箱的食材 |
| 层（layer） | Dockerfile 每条指令生成一层 | 千层饼的一层 |
| 仓库（registry） | 存镜像的地方，如 Docker Hub | 应用商店 |
| 标签（tag） | 镜像的版本号，如 `latest` | 版本号 |
| 数据卷（volume） | 独立于容器的持久化存储 | 外接硬盘 |
| 网络（network） | 容器之间怎么通信 | 内部电话线 |
| 端口映射 | 宿主机端口 → 容器端口 | 前台转接分机 |
| Compose | 用一个 YAML 管多个容器 | 整张餐桌的摆盘 |

**它们的关系：**

```
Dockerfile ──build──→ 镜像 ──run──→ 容器
                        ↑
                    registry（仓库）
```

**三个最容易混的：**

| 对比 | 区别 |
|------|------|
| 镜像 vs 容器 | 安装包 vs 运行实例；一个镜像可以起很多容器 |
| Dockerfile vs compose | 做一个镜像 vs 跑一组容器 |
| 容器端口 vs 宿主机端口 | `-p 3100:3000`，左边是宿主机，右边是容器 |

### 1.1 问题

你在 Mac 上：

```bash
node src/index.js
```

放到服务器上可能报错：

```
Cannot find module 'xxx'
```

因为服务器上 Node 版本、依赖、系统库都可能不一样。

**Docker 解决的就是：把「代码 + 运行环境」一起打包。**

### 1.2 镜像和容器

| 词 | 是什么 | 类比 |
|----|--------|------|
| 镜像 | 只读模板：代码 + 依赖 + 环境 | 安装包 |
| 容器 | 镜像跑起来的一个实例 | 装好并运行的程序 |

**一个镜像可以启动很多个容器。**

### 1.3 Dockerfile 的 5 个指令

```dockerfile
FROM node:24-alpine     # 基础镜像
WORKDIR /app            # 进入 /app（镜像里的目录）
COPY package.json ./    # 把文件拷进镜像
RUN pnpm install        # 构建时执行
CMD ["node", "src/index.js"]  # 容器启动时执行
```

| 指令 | 什么时候执行 |
|------|--------------|
| `FROM` | 选基础镜像 |
| `COPY` | 构建时，把文件拷进镜像 |
| `RUN` | 构建时，执行命令（结果写进镜像） |
| `CMD` | 容器启动时，执行命令 |

**`RUN` 只执行一次；`CMD` 每次启动容器都执行。**

### 1.4 项目镜像只做两件关键事

**① 只装生产依赖**

```dockerfile
RUN pnpm install --frozen-lockfile --prod
```

`--prod` 让 vitest、supertest、pino-pretty 不进镜像。

**② 非 root 运行**

```dockerfile
RUN adduser -S app -G app
USER app
```

容器里的 root 等于宿主机的 uid 0；换成 `app`（uid 100）后，即使容器逃逸，影响也小得多。

### 1.5 顺便看懂：多阶段构建

项目 Dockerfile 有两个阶段：

```dockerfile
FROM node:24-alpine AS deps      # 阶段 1：装依赖
...
FROM node:24-alpine AS runtime   # 阶段 2：只放运行需要的东西
COPY --from=deps /app/node_modules ./node_modules
```

| 写法 | 意思 |
|------|------|
| `AS deps` | 给这个阶段起名 |
| `COPY --from=deps` | 从 deps 阶段拿文件，**不是从你的电脑拿** |

**为什么分两段？**

一个阶段会把测试框架、构建工具也打进镜像；分两段，厨房的东西不上桌。

**再补两个指令：**

| 指令 | 意思 |
|------|------|
| `WORKDIR /app` | 在镜像里建 `/app` 并进入；之后的 `./` 都是 `/app` |
| `COPY a b ./` | 把多个文件复制到当前目录（`/app`） |

### 1.6 验证

```bash
pnpm docker:build
docker images | grep workmind
```

**预期输出**（名字可能多一个 `migrate`）：

```
workmind-app:latest       d814e35201d2   550MB
workmind-migrate:latest   917b7b515493   550MB
```

说明：

- **两个镜像**：compose 给 `app` 和 `migrate` 各建了一个，Dockerfile 相同
- **550MB 左右**：大头是 `@langchain/*` + `chromadb`
- **没有输出**：要么还在构建，要么构建失败了

> 第一次构建要 3~5 分钟；看到 `naming to ... done` 才算完成。

**镜像名怎么来的？**

默认公式：

```
<compose 项目名>-<服务名>:<tag>
```

项目名来自 [docker-compose.prod.yml](../docker-compose.prod.yml) 第一行：

```yaml
name: workmind
```

所以：

| 服务 | 默认镜像名 |
|------|------------|
| `app` | `workmind-app:latest` |
| `migrate` | `workmind-migrate:latest` |

没有写 tag → 默认 `latest`。

**如果服务里写了 `image:`，就用你写的名字：**

```yaml
app:
  build: .
  image: ghcr.io/me/workmind-api:1.2.3
```

这时不会叫 `workmind-app`，而是 `ghcr.io/me/workmind-api:1.2.3`。

**为什么没有数据库镜像？**

因为数据库不是 `build` 出来的，而是直接用现成镜像：

```yaml
db:
  image: pgvector/pgvector:pg17
```

| 服务 | compose 写法 | 镜像从哪来 |
|------|--------------|------------|
| `app` | `build:` | 本地构建 `workmind-app` |
| `migrate` | `build:` | 本地构建 `workmind-migrate` |
| `db` | `image:` | 从 Docker Hub 拉 `pgvector/pgvector:pg17` |

`docker images | grep workmind` 只匹配**名字里含 workmind** 的镜像；
数据库镜像叫 `pgvector/pgvector`，所以不显示。

看数据库镜像：

```bash
docker images | grep pgvector
# pgvector/pgvector:pg17
```

看 compose 涉及的所有镜像：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod.local config --images
# workmind-app
# pgvector/pgvector:pg17
# workmind-migrate
```

**取镜像名，验证运行用户：**

```bash
IMAGE=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep '^workmind-app' | head -1)
echo "$IMAGE"
# workmind-app:latest

docker run --rm "$IMAGE" whoami
# app
```

看有没有测试框架：

```bash
docker run --rm <镜像名> ls node_modules/.bin | grep vitest
# 没有输出
```

### 1.7 Docker 常用命令速查

#### 最常用的 10 条

| 命令 | 作用 |
|------|------|
| `docker build -t 名字:tag .` | 构建镜像 |
| `docker images` | 看本机镜像 |
| `docker run -d -p 3100:3000 镜像` | 后台启动容器并映射端口 |
| `docker ps` | 看运行中的容器 |
| `docker ps -a` | 连已停止的也看 |
| `docker logs -f 容器` | 跟踪日志 |
| `docker exec -it 容器 sh` | 进容器 |
| `docker compose up -d` | 起整套服务 |
| `docker compose ps` | 看整套服务状态 |
| `docker compose down` | 停并删容器（保留卷） |

#### 镜像

| 命令 | 作用 |
|------|------|
| `docker build -t workmind-app:local .` | 用当前目录的 Dockerfile 构建 |
| `docker images` | 列出镜像 |
| `docker images \| grep workmind` | 过滤 |
| `docker rmi 镜像` | 删除镜像 |
| `docker tag 旧名 新名` | 给镜像打新标签 |
| `docker inspect 镜像` | 看镜像详情（大小、环境变量、层） |
| `docker history 镜像` | 看每一层怎么来的 |
| `docker pull 镜像` | 从仓库拉镜像 |

#### 容器

| 命令 | 作用 |
|------|------|
| `docker run 镜像` | 前台启动 |
| `docker run -d 镜像` | 后台启动 |
| `docker run --rm 镜像` | 退出后自动删容器 |
| `docker run -p 3100:3000 镜像` | 端口映射：宿主机 3100 → 容器 3000 |
| `docker run -e KEY=value 镜像` | 传环境变量 |
| `docker run -v 卷名:/路径 镜像` | 挂数据卷 |
| `docker run --name 名字 镜像` | 指定容器名 |
| `docker ps` / `docker ps -a` | 看运行中 / 全部容器 |
| `docker stop 容器` | 停止 |
| `docker start 容器` | 启动已停止的 |
| `docker restart 容器` | 重启 |
| `docker rm 容器` | 删除容器（先 stop） |
| `docker logs 容器` | 看日志 |
| `docker logs -f --tail=100 容器` | 跟踪最后 100 行 |
| `docker exec -it 容器 sh` | 进容器交互 |
| `docker exec 容器 命令` | 在容器里执行一条命令 |
| `docker inspect 容器` | 看容器详情 |
| `docker stats` | 看 CPU/内存占用 |

> `docker run` = 创建并启动一个新容器；`docker exec` = 在已运行的容器里执行命令。

#### compose（本项目）

| 命令 | 作用 |
|------|------|
| `docker compose up -d` | 起整套（db + migrate + app） |
| `docker compose ps` | 看状态 |
| `docker compose logs -f app` | 跟踪 app 日志 |
| `docker compose logs migrate` | 看迁移日志 |
| `docker compose build` | 只构建镜像 |
| `docker compose config` | 校验并展开配置 |
| `docker compose images` | 看这套服务用了哪些镜像 |
| `docker compose exec app sh` | 进 app 容器 |
| `docker compose restart app` | 重启 app |
| `docker compose stop db` | 只停数据库 |
| `docker compose start db` | 再启动数据库 |
| `docker compose down` | 停并删容器（保留数据卷） |
| `docker compose down -v` | **连数据卷一起删（危险）** |

项目封装好的脚本：

```bash
pnpm docker:build   # 构建
pnpm docker:up      # 起
pnpm docker:down    # 停
pnpm docker:logs    # 跟踪 app 日志
```

#### 清理（谨慎）

| 命令 | 作用 | 风险 |
|------|------|------|
| `docker system df` | 看磁盘占用 | 安全 |
| `docker system prune` | 删停止的容器、无用网络 | 较低 |
| `docker system prune -a` | 连未使用镜像一起删 | **中** |
| `docker volume ls` | 列出数据卷 | 安全 |
| `docker volume rm 卷名` | 删数据卷 | **高，数据没了** |
| `docker network ls` | 列出网络 | 安全 |

> 不要随手 `docker system prune -a`——它会把你好不容易构建的镜像删掉，下次要重新构建 3~5 分钟。

---

## 2. 第 2 关：数据库和启动

> **先分清两个文件：**
>
> | | `Dockerfile` | `docker-compose.prod.yml` |
> |---|---|---|
> | 管什么 | **怎么做一个镜像** | **怎么把多个容器跑起来** |
> | 范围 | 一个镜像 | 一组服务 |
> | 关键内容 | `FROM` / `COPY` / `RUN` / `USER` / `CMD` | `services` / `ports` / `environment` / `volumes` / `depends_on` |
> | 命令 | `docker build` | `docker compose up` |
> | 类比 | 一道菜的菜谱 | 整张餐桌的摆盘 |
>
> **Dockerfile 不会定义「先启动数据库」；compose 不会定义「怎么装 pnpm」。**
>
> 项目里：
>
> - Dockerfile 负责产出 `workmind-app` / `workmind-migrate`
> - compose 负责 `db`、`migrate`、`app` 三个容器怎么协作

### 2.1 为什么迁移要独立成任务

如果迁移塞在应用启动里：

```
多实例滚动发布
  → 每个实例启动都执行迁移
    → 冲突
```

所以迁移是一个**独立的一次性任务**，应用等它成功后再启动。

> 🟢 **零基础第一遍读到这里就够了。**
> 你只需要记住：**迁移最好独立跑一次，别让每个实例都跑。**
> 下面的「多实例 / 滚动发布 / 锁的边界」是进阶内容，可以先跳过。

**独立任务解决什么：**

| 问题 | 解决了吗 |
|------|----------|
| 每个实例都跑迁移 | ✅ 只跑一次 |
| 应用不等迁移完成 | ✅ `service_completed_successfully` |
| 迁移失败无限重启 | ✅ `restart: "no"` |

**不解决什么：**

| 问题 | 为什么 |
|------|--------|
| 滚动发布时旧实例还在跑 | 迁移改了 schema，旧代码可能立刻坏 → 迁移必须向后兼容 |
| 多台服务器 | compose 只管单机；多机要独立 Job / 发布流水线 |
| 迁移失败后的回滚 | 数据库只能补偿，不能自动回滚 |
| 长迁移卡住发布 | 需要超时 / 告警 |

**和 Render 启动脚本比：**

| | compose 独立 migrate | Render start.sh |
|---|---|---|
| 迁移跑几次 | 每次 `up` 一次（已执行会跳过） | 每个实例每次启动都跑 |
| 应用何时启动 | 迁移成功后 | 迁移成功后 |
| 失败影响 | 只影响这次部署 | 所有新实例起不来 |
| 适合 | 单机多容器 | 单实例简化 |

### 2.2 compose 里的三个服务

[docker-compose.prod.yml](../docker-compose.prod.yml)：

```yaml
services:
  db:       # 数据库
  migrate:  # 跑迁移，跑完退出
  app:      # 应用
```

关键两行：

```yaml
migrate:
  restart: "no"          # 一次性任务，不要无限重启
  depends_on:
    db: { condition: service_healthy }

app:
  depends_on:
    migrate: { condition: service_completed_successfully }
```

**`service_completed_successfully`** = 迁移成功退出后，才启动应用。

比 `sleep 10` 靠谱。

### 2.3 先准备 `.env.prod.local`

`pnpm docker:up` 的脚本写死了：

```bash
docker compose ... --env-file .env.prod.local up -d
```

没有这个文件会报：

```
couldn't find env file: .../.env.prod.local
```

先复制模板并改值：

```bash
cp .env.prod.example .env.prod.local
```

练习用配置：

```bash
POSTGRES_PASSWORD=workmind
JWT_SECRET=0123456789abcdef0123456789abcdef
DEEPSEEK_API_KEY=sk-dummy
APP_PORT=3100
ALLOWED_ORIGINS=http://localhost:5173
```

> `APP_PORT=3100` 是为了避开本机 3000 上可能跑着的 `pnpm dev`。

### 2.4 启动

```bash
pnpm docker:up
docker compose --env-file .env.prod.local -f docker-compose.prod.yml ps
```

预期：

```
workmind-db-1      Up (healthy)
workmind-migrate-1 Exited (0)
workmind-app-1     Up (healthy)
```

**这些容器名怎么来的？**

默认公式：

```
<compose 项目名>-<服务名>-<序号>
```

- 项目名：`name: workmind`
- 服务名：`db` / `migrate` / `app`
- 序号：从 1 开始

所以：

| 服务 | 容器名 |
|------|--------|
| `db` | `workmind-db-1` |
| `migrate` | `workmind-migrate-1` |
| `app` | `workmind-app-1` |

**序号是副本编号。** 如果扩到两个 app：

```bash
docker compose ... up -d --scale app=2
```

会看到 `workmind-app-1`、`workmind-app-2`。

**如果写了 `container_name:`，名字就固定：**

```yaml
app:
  container_name: workmind-api
```

这时叫 `workmind-api`，没有 `-1`，也不能 `--scale`。

> 旧版 compose（v1）用下划线：`workmind_app_1`；v2 改成连字符。

**`Exited (0)` 是好事**：迁移跑完就退出。

看迁移日志：

```bash
docker compose --env-file .env.prod.local -f docker-compose.prod.yml logs migrate
```

### 2.5 重启会丢数据吗

默认会——容器的文件系统是临时的。

项目挂了两个数据卷：

```yaml
volumes:
  - pgdata:/var/lib/postgresql/data
  - uploads:/app/uploads
```

`docker compose down` 只删容器，**不删卷**；`down -v` 才会连数据一起删。

---

## 3. 第 3 关：健康检查

### 3.1 两个接口，用途不同

| 接口 | 意思 | 谁用 |
|------|------|------|
| `/health/live` | 进程还活着吗 | Docker `HEALTHCHECK` |
| `/health/ready` | 能接流量吗（数据库通吗） | compose / Render |

**为什么 Dockerfile 用 `live`？**

数据库抖 2 秒 → `ready` 失败 → Docker 重启容器 → 雪崩。

**进程活着，就不该重启。**

### 3.2 实测差别

停掉数据库：

```bash
docker compose --env-file .env.prod.local -f docker-compose.prod.yml stop db
```

```bash
curl -s -o /dev/null -w "live: %{http_code}\n" localhost:3100/health/live
# live: 200

curl -s -o /dev/null -w "ready: %{http_code}\n" localhost:3100/health/ready
# ready: 503
```

恢复：

```bash
docker compose --env-file .env.prod.local -f docker-compose.prod.yml start db
```

---

## 4. 第 4 关：上线验收

### 4.1 冒烟测试是什么

部署完成后，用脚本自动跑一遍关键功能。

不是单元测试，是「线上这个环境到底能不能用」。

```bash
BASE_URL=http://localhost:3100 pnpm smoke
```

### 4.2 检查什么（18 项）

| 组 | 检查 |
|----|------|
| 健康 | live、ready、postgres |
| 错误契约 | 404、401、错误体结构 |
| 认证 | 注册、登录、/me、伪造 token |
| 越权 | B 读 A 的会话 → 404 |
| 幂等 | 首次 201、重放同一个 id |

预期最后一行：

```
上线验收全部通过（18 项检查）
```

任何一项失败 → 退出码 1。

---

## 5. 第 5 关：回滚

### 5.1 什么是回滚

你发布了 v2，线上出问题，要退回 v1。

要退的东西有三样：

| 对象 | 例子 |
|------|------|
| 应用 | v2 镜像 → v1 镜像 |
| 配置 | 改错的环境变量改回去 |
| 数据库 | 表结构、数据 |

**应用和配置都好退；数据库最难。**

### 5.2 应用回滚为什么容易

因为镜像是**只读的、带标签的**：

```
workmind-app:v1   ← 还在
workmind-app:v2   ← 现在跑的
```

回滚就是重新部署 v1 镜像：

```bash
# 本地（前提：v1 的镜像还在）
docker tag workmind-app:v1 workmind-app:latest
docker compose ... up -d --force-recreate app

# Render
# 控制台选上一个 Deploy → Rollback
```

**代码没有「状态」，换回旧文件就行。**

### 5.3 数据库回滚为什么难

因为数据库**有状态**：表结构改了，数据也搬了。

看一个真实例子。

**v1 的表：**

```sql
users(id, name)
```

**v2 的迁移：**

```sql
ALTER TABLE users RENAME COLUMN name TO full_name;
```

**现在回滚应用：**

```
v2 镜像 → v1 镜像
v1 代码：SELECT name FROM users
```

结果：

```
ERROR: column "name" does not exist
```

**v1 起不来了。**

#### 为什么不能简单把列名改回去

因为数据库里**只有一列**。

| 列名叫什么 | v1 能跑吗 | v2 能跑吗 |
|------------|-----------|-----------|
| `name` | ✅ | ❌（找不到 `full_name`） |
| `full_name` | ❌ | ✅ |

**你只能在 v1 和 v2 之间二选一，没法同时兼容。**

改回去，v1 活了，但 v2 又挂了。

#### 回滚时，v2 真的不再用了吗？

**不一定。发布和回滚都不是瞬间切换。**

| 场景 | 会出现 v1 + v2 同时跑吗 |
|------|--------------------------|
| 滚动发布 | ✅ 旧实例还没停，新实例已经起来 |
| 金丝雀发布 | ✅ 10% 流量走 v2，90% 走 v1 |
| 多实例 | ✅ 一部分机器更新了，一部分没有 |
| 蓝绿部署 | ✅ 两套环境同时存在 |
| 长任务 | ✅ v2 启动的 job 还在跑 |

即使你最终只想留 v1，**切换过程中**也会有一段时间两个版本都在。

如果数据库只支持其中一个，另一个就会报错。

**而且 v2 以后还会回来：**

- 修好 bug，要重新发 v2
- 迁移已经应用，不会自动回退
- 下次发布，还是面对同一套表结构

所以迁移的目标不是「只让当前版本能跑」，而是：

> **让「当前版本」和「下一个版本」都能跑。**

#### 更糟的是：数据可能已经变了

**例子 1：列被删了**

v1 的表：

```sql
users(id, name, phone)
```

v2 把 `phone` 搬到 `contacts` 表，然后：

```sql
ALTER TABLE users DROP COLUMN phone;
```

回滚 v1：

```sql
SELECT phone FROM users;   -- 列不存在
```

你把 `phone` 列加回来：

```sql
ALTER TABLE users ADD COLUMN phone text;
```

结果：

```
id | name | phone
1  | 张三 | NULL
2  | 李四 | NULL
```

**列回来了，值没了。**

**例子 2：值被改写了**

v2 的迁移：

```sql
UPDATE users SET name = upper(name);
```

回滚后：

```
原来：Alice
v2：ALICE
回滚：ALICE   ← 原始大小写已经没了
```

（中文没有大小写，所以用英文名举例。）

**例子 3：行被删了**

v2 清理数据：

```sql
DELETE FROM users WHERE last_login < now() - interval '1 year';
```

回滚代码，但**删掉的行不会回来**。

> 回滚应用 = 换文件；回滚数据库 = 撤销已经发生的事实。

> 所以「改回去也恢复不了数据」不是指列名改不回去，
> 而是指：**值可能被覆盖、被转换、被删除，schema 能重建，数据不能。**

### 5.4 正确做法：扩展-收缩（expand-contract）

原则：

> **每一次迁移，都要让「旧代码」和「新代码」都能跑。**

这样发布过程中随时可以退。

以「把 `name` 改成 `full_name`」为例，拆成 3 次发布。

#### 第 1 次：加新列，双写

```sql
ALTER TABLE users ADD COLUMN full_name text;
```

代码写的时候两列都写：

```js
await db.query(
  'INSERT INTO users (name, full_name) VALUES ($1, $1)',
  [name]
)
```

读的时候还读旧列：

```js
const displayName = row.name
```

**现在 v1 和 v2 都能跑。**

#### 第 2 次：回填 + 切读

把旧数据补到新列：

```sql
UPDATE users
SET full_name = name
WHERE full_name IS NULL;
```

代码改成读新列，但保留兜底：

```js
const displayName = row.full_name ?? row.name
```

**现在 v1 和 v2 都还能跑。**

#### 第 3 次：确认无误后，删旧列

```sql
ALTER TABLE users DROP COLUMN name;
```

到这一步，v1 才真正不能跑了。

**所以要等：观察几天，确认没有回滚需求，再做删除。**

### 5.5 时间线

```
发布 1：加 full_name，双写
  v1 可用 ✅   v2 可用 ✅   ← 可回滚

发布 2：回填，切读 full_name
  v1 可用 ✅   v2 可用 ✅   ← 可回滚

观察几天
  ↓
发布 3：删 name
  v1 不可用 ❌  v2 可用 ✅   ← 不回滚了
```

**破坏性操作（删列/删表/改类型）永远放在最后一次发布。**

### 5.6 哪些是「破坏性变更」

| 操作 | 为什么危险 |
|------|------------|
| `DROP COLUMN` | 旧代码读不到 |
| `DROP TABLE` | 数据直接没了 |
| `RENAME COLUMN` | 旧代码找不到 |
| `ADD COLUMN ... NOT NULL` 无默认值 | 旧代码插入会失败 |
| 改列类型 | 旧代码可能不兼容 |
| `DELETE` 数据 | 删了就没了 |

**这些都不要和「代码发布」放在同一次。**

### 5.7 数据本身怎么恢复

数据库回滚 ≠ 数据恢复。

如果数据被误删，只能靠：

- 备份
- PostgreSQL 的 PITR（时间点恢复）

而且恢复会**丢掉恢复点之后的新数据**。

**这是最后手段，不是常规回滚。**

### 5.8 三条铁律

1. **已执行的迁移不能改**（迁移表记录版本 + checksum）
2. **每次迁移都要向后兼容**（旧代码还能跑）
3. **破坏性变更拆到最后一次发布**

> 面试话术：**「应用可以回滚，数据库只能前进。所以破坏性变更必须拆成三次发布：加列双写 → 回填切读 → 删旧列。」**

---

## 6. 保障：密钥 / CI / 平台（一页）

### 6.1 密钥

| 规则 | 原因 |
|------|------|
| 只由平台注入 | 不进代码、不进镜像、不进 git |
| `.env` 在 `.dockerignore` 里 | 镜像层删不掉 |
| 启动时校验 | 缺密钥就退出，别带病运行 |

**「平台」指谁？**

不只是 Render。**任何在运行时把环境变量交给进程的地方，都算「平台」：**

| 环境 | 谁注入 | 怎么注入 |
|------|--------|----------|
| 本地 | Docker Compose | `--env-file .env.prod.local` |
| 本地 | 你的 shell | `export KEY=value` |
| CI | GitHub Actions | workflow 里的 `env:` |
| 生产 | Render | 控制台环境变量 / `render.yaml` |
| K8s | Kubernetes | Secret / ConfigMap |

**共同点：**

- 运行时才注入
- 不写进代码
- 不写进镜像
- 不提交到 git

**四个 env 文件，分别干什么？**

| 文件 | 提交 git？ | 谁读 | 内容 |
|------|------------|------|------|
| `.env` | ❌ | 本地开发（dotenv） | 真实开发值 |
| `.env.example` | ✅ | 人 | 开发模板，占位符 |
| `.env.prod.example` | ✅ | 人 | 生产模板，占位符 |
| `.env.prod.local` | ❌ | 本地 compose | 本地跑生产栈的真实值 |

**值怎么进进程：**

| 环境 | 链路 |
|------|------|
| 本地开发 | `.env` → `dotenv` → `process.env` |
| 本地生产栈 | `.env.prod.local` → compose 变量替换 → `environment:` → 容器 `process.env` |
| CI | workflow 的 `env:` → `process.env` |
| Render | 控制台环境变量 → 容器 `process.env` |

**关键：`.env.prod.local` 不是给容器里的 Node 读的。**

它只用于 compose 文件里的 `${...}` 替换；容器里的 `process.env` 来自 `environment:`。

**安全检查：**

```bash
git check-ignore -v server/.env
# .gitignore:6:.env

git check-ignore -v server/.env.prod.local
# .gitignore:5:.env.prod.local
```

**生产必填：**

| 变量 | 说明 |
|------|------|
| `DATABASE_URL` | Neon 连接串，带 `?sslmode=require` |
| `JWT_SECRET` | 至少 32 字符 |
| `DEEPSEEK_API_KEY` | 对话模型 |
| `ALLOWED_ORIGINS` | 前端域名，不要用 `*` |
| `EMBEDDING_PROVIDER` | 生产用 `zhipu` |

> 为什么生产模板里没有 `DATABASE_URL`？
> 本地 compose 用 `POSTGRES_*` 拼出来；Render 上直接填 Neon 的连接串。

**为什么字段不完全对齐？**

因为 env 文件只写「这个环境要覆盖的差异」，默认值在代码里（[schema.js](../src/config/schema.js)）。

| 变量 | `.env` | `.env.prod.local` | 原因 |
|------|--------|-------------------|------|
| `PRIMARY_MODEL` | ✅ | ❌ | 默认 `deepseek-chat` |
| `EMBED_MODEL` | ✅ | ❌ | 默认 `BAAI/bge-m3`；只对 openai 生效 |
| `CACHE_TTL` | ✅ | ❌ | 默认 30 分钟 |
| `DB_POOL_MAX` | ✅ | ❌ | 默认 10 |
| `JWT_TTL` | ✅ | ❌ | 默认 7d |
| `PORT` | ✅ | ❌ | compose 固定传 `PORT=3000` |
| `APP_PORT` | ❌ | ✅ | 只用于宿主机端口映射 |
| `DATABASE_URL` | ✅ | ❌ | compose 用 `POSTGRES_*` 拼 |
| `POSTGRES_*` | ❌ | ✅ | 只给 db 容器 |
| `CHROMA_URL` | 已删 | ❌ | 代码没用到，旧配置 |

**原则：**

- **必须不同的**：两边都写（密钥、数据库、CORS）
- **有默认值的**：只在该环境要改时写
- **只属于某一层的**：只在该层写（`POSTGRES_*` 只给 db；`APP_PORT` 只给 compose）

> 数据库密码只用字母数字：它会被拼进 `DATABASE_URL`，带 `@ : / #` 会破坏 URL 解析。

### 6.2 CI

#### 先理解：CI 是什么

**CI = Continuous Integration（持续集成）。**

一句话：

> **每次 push / PR，自动在干净环境跑一遍检查，回答「这次改动有没有把项目弄坏」。**

没有 CI 时：

| 问题 | 后果 |
|------|------|
| 本地只跑自己改的那部分 | 改 A 坏了 B，发现不了 |
| 「我电脑上能跑」 | 换台机器、少个目录就挂 |
| 合并后才发现 | 回滚成本高 |

有 CI 时：

| 好处 | 说明 |
|------|------|
| 干净环境 | 不依赖你本地的 `uploads/`、`.env`、数据库 |
| 每次提交有记录 | 红了能定位到具体哪一步 |
| 可以强制 | 配了 branch protection，红就不能合 |

#### 这个项目检查什么

| 步骤 | 抓什么问题 |
|------|------------|
| `pnpm install --frozen-lockfile` | 依赖漂移：本地能装，CI 装出另一个版本 |
| `pnpm migrate` | SQL 在**干净数据库**上跑不通 |
| `pnpm test` | 45 个用例：认证、越权、安全、重试、限流 |
| `pnpm eval:ci` | 检索质量退化：Recall 低于 0.9 就红 |
| `docker compose config` | compose 配置写错 |
| `docker build` | Dockerfile 坏了，镜像构建不出来 |

**六道关卡，任何一道失败，流水线就红。**

#### 一个真实例子

这次 CI 抓到了：

```
ENOENT: uploads/attendance.md
```

原因：`uploads/` 被 gitignore，CI 干净环境没有这个目录；你本地有，所以永远发现不了。

**这就是 CI 的价值：它站在「另一台干净机器」上帮你跑。**

#### CI 不做什么

| 不做 | 谁做 |
|------|------|
| 真正部署到云 | Render / Vercel |
| 调真实模型 | 手动 / 发版前评测 |
| 浏览器 E2E | 目前没做 |
| 性能压测 | 没做 |

> CI 管「代码有没有坏」，部署平台管「能不能跑起来」。

#### 三句话

1. 每次 push / PR，GitHub Actions 自动跑
2. 安装 → 迁移 → 测试 → 离线评测 → 构建镜像
3. 流程上：任何一步失败**不合并**

> **注意：这是流程约定，不是 GitHub 自动行为。**
>
> 默认情况下，CI 红了**仍然可以点 Merge**。
> 要强制拦截，需要在 `main` 上开 **branch protection**，
> 勾选 **Require status checks to pass before merging**。
> 当前仓库还没配置，所以现在是「约定」，不是「门禁」。

#### 生效需要三个条件

1. 文件在**仓库根**：`.github/workflows/ci.yml`
2. 仓库有 **GitHub remote**
3. 推到 `on.push.branches` 里的分支（当前是 `main`、`feat/cy-workmind7`），
   或开 PR，或手动触发 `workflow_dispatch`

**只 commit 到本地不会跑。**

要生效：

```bash
# 注意：是仓库根 workmind7，不是 server
cd /Users/chenyong/Downloads/workmind7
mkdir -p .github/workflows
cp server/ci/ci.yml .github/workflows/ci.yml
git add .github/workflows/ci.yml
git commit -m "ci: add GitHub Actions"
```

**怎么确认仓库根：**

```bash
git rev-parse --show-toplevel
# /Users/chenyong/Downloads/workmind7
```

**为什么不能放在 `server/`：**

GitHub 只读**仓库根**的 `.github/workflows/`。

放到 `server/.github/...` 不会触发。

**检查是否真的跑了：**

打开 GitHub 仓库 → **Actions** 标签，看有没有 `CI` 的运行记录。

#### CI 和部署的区别

| | CI | 部署 |
|---|---|---|
| 平台 | GitHub Actions | Render / Vercel |
| 做什么 | 检查代码 | 构建并运行 |
| 失败后果 | 流程上不该合并 | 线上没有新版本 |
| 谁触发 | push / PR | 平台检测到新提交 |

**CI 不负责部署**；部署是 Render / Vercel 的事。

### 6.3 部署平台

| 组件 | 选型 | 原因 |
|------|------|------|
| API | Render | 支持 Dockerfile、健康检查、免费额度 |
| DB | Neon | 免费 Postgres，**支持 pgvector** |

#### Render 和 Docker 是什么关系

| | Docker | Render |
|---|---|---|
| 是什么 | 打包和运行容器的技术 | 运行应用的云平台 |
| 管什么 | 镜像里有什么、怎么启动 | 机器、网络、域名、TLS、重启、日志 |
| 类比 | 便当盒 + 菜谱 | 商场里的摊位，提供水电和门牌 |

```text
代码 + Dockerfile
  → push 到 GitHub
    → Render 拉代码
      → Render 执行 docker build
        → 启动容器
          → 分配 URL、健康检查、自动重启
```

本项目的分工：

- **Dockerfile**：Node、依赖、源码、非 root、启动命令
- **render.yaml**：Dockerfile 路径、健康检查、环境变量、启动命令
- **Render**：构建镜像、运行容器、提供公网访问

> Render 不是 Docker 的替代品；它是「帮你运行 Docker 镜像的地方」。

#### render.yaml 和 docker-compose.prod.yml 的区别

| | `docker-compose.prod.yml` | `render.yaml` |
|---|---|---|
| 归属 | Docker Compose | Render |
| 怎么用 | `docker compose up` | Render Blueprint |
| 范围 | 一台机器上的**多容器** | 一个 **Web Service** |
| 数据库 | 自己起 `db` 服务 | 外部 Neon |
| 迁移 | 独立的 `migrate` 服务 | `dockerCommand` 里跑 |
| 端口 | `ports: 3100:3000` | Render 分配 URL |
| 数据卷 | 命名卷 `pgdata` | Render Disk（本项目未配） |

**Render 不会读 compose 文件。**

Render 只认两样：

1. **Dockerfile**：怎么构建镜像
2. **render.yaml**：怎么建服务、填什么环境变量、健康检查路径

`docker-compose.prod.yml` 是给你**本地或自有服务器**用的：

```bash
docker compose -f docker-compose.prod.yml up -d
```

它会一次起 db + migrate + app 三个容器。

Render 上没有「三个容器」这个概念：它只跑你一个 app 容器，数据库用 Neon，迁移在启动脚本里做。

> **准确说：**
>
> - 在**当前 Render + Neon 方案**里，compose 不参与线上运行
> - 但 compose **不是「只能本地」**：它可以在任何 Docker 主机上跑（VPS、EC2、家里的服务器）
> - 如果以后不用 Render，直接在一台云服务器上 `docker compose up -d`，它就成了线上部署方式

> 🟢 **这一段是行业背景，不是部署必会；第一遍可以跳过。**

#### 公司里一般怎么选

| 团队阶段 | 常见选择 |
|----------|----------|
| 小团队 / MVP | Render、Railway、Vercel 等 PaaS |
| 中型团队 | 云服务器 + Docker，或托管容器（ECS、Cloud Run） |
| 大型团队 | Kubernetes + Terraform + 内部平台 |

> Render 不是大厂标配，但 **Docker、CI、环境变量、健康检查、回滚**这些能力是通用的；
> 学会它们，换到 ECS/K8s 只是换一层编排。

#### 如果用云服务器

单台 VPS / ECS 上，`docker-compose.prod.yml` 就是部署文件：

```bash
# 1. 装 Docker 和 compose 插件
# 2. clone 仓库
git clone <repo> && cd workmind7/server

# 3. 准备真实环境变量
cp .env.prod.example .env.prod.local
# 编辑：POSTGRES_PASSWORD、JWT_SECRET、DEEPSEEK_API_KEY...

# 4. 起全套（db + migrate + app）
docker compose -f docker-compose.prod.yml --env-file .env.prod.local up -d
```

然后：

- 用 Nginx / Caddy 反代 `127.0.0.1:3100` → 域名 + HTTPS
- 防火墙只开 `22`、`80`、`443`
- 不要把 `3000/3100` 直接暴露到公网

**注意：**

| 项 | 说明 |
|----|------|
| 数据库 | 在 compose 里（`pgdata` 卷），要定期 `pg_dump` 备份 |
| 多台服务器 | compose 只管单机；多台要 K8s / 托管容器 |
| 用 RDS | 去掉 `db` 服务，`DATABASE_URL` 指向 RDS |
| 日志 | 配 Docker 日志轮转，避免磁盘写满 |

**Render 帮你做的事，在云服务器上要自己做：**

- 系统更新、Docker 升级
- TLS 证书（Caddy 可自动）
- 防火墙
- 备份
- 监控告警

**关键坑**：迁移 001 有 `CREATE EXTENSION vector`。

数据库选型第一条不是「便宜」，是「支持我要的扩展」。

Render 蓝图在 [ci/render.yaml](../ci/render.yaml)；
完整步骤见 [deploy.md](./deploy.md)。

> 真正部署需要你的云账号和密钥，这一步只能你自己操作。

---

## 7. 常见报错

| 报错 | 原因 | 解决 |
|------|------|------|
| `couldn't find env file` | 没有 `.env.prod.local` | `cp .env.prod.example .env.prod.local` |
| `port is already allocated` | 端口被占用 | `.env.prod.local` 里改 `APP_PORT=3100` |
| `app` 一直 unhealthy | 配置/数据库连接 | `logs app` 看错误 |
| `migrate` 失败 | 数据库没起来 / SQL 错 | `logs migrate`，确认 db healthy |
| 聊天接口报错 | 用的是假 key | 换真实 `DEEPSEEK_API_KEY` |

## 8. 面试话术

**Q：镜像怎么构建的？**

> 多阶段：deps 阶段只装生产依赖，runtime 阶段只拷 node_modules、src、migrations，非 root 运行。
> `.dockerignore` 排除 `.env`。

**Q：迁移怎么发布？**

> 独立的一次性任务，`service_completed_successfully` 保证迁移成功才启动应用。

**Q：发布出问题怎么回滚？**

> 应用重新部署上一个镜像；数据库不回滚，破坏性变更拆成「加列 → 双写 → 切读 → 删列」。

**Q：CI 跑什么？**

> 装依赖、迁移、测试、离线评测、构建镜像；流程上任何一步失败不合并，仓库里用 branch protection 强制。

## 9. 练习

1. 把 `APP_PORT` 改成 3100，重启，确认访问端口变了。
2. 停掉 db，观察 `live` 和 `ready` 的差别。
3. 把 `JWT_SECRET` 改短，确认应用拒绝启动。

## 10. 自测

1. 镜像和容器的区别？
2. 为什么迁移要独立成任务？
3. `live` 和 `ready` 分别什么时候用？
4. CI 至少跑哪三件事？
5. 应用能回滚，数据库为什么不能？

## 11. 下一步

- 真正部署：看 [deploy.md](./deploy.md)
- 最初的设计笔记：[sprint-04-delivery-notes.md](./sprint-04-delivery-notes.md)
- 动手：按本文 §2~§4 的命令跑一遍
