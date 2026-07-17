# PostgreSQL 存储迁移设计

## 目标

将本地默认持久化从 SQLite 切换为 Docker 运行的 PostgreSQL，并把现有
`server/storage/app.sqlite` 数据一次性迁移到 PostgreSQL。业务服务、数据模型和
`records` 表的逻辑结构保持不变。

## 范围与约束

- PostgreSQL 是本地开发和默认运行时的存储驱动。
- SQLite 和 JSON 仓储保留为显式可选的回退驱动，不删除现有实现。
- 不拆分现有通用 `records` 表，不改变 collection、id、JSON data 与时间戳字段的语义。
- 迁移来源固定为 `server/storage/app.sqlite`，不修改或删除该文件。
- 迁移重复执行必须幂等：按 `(collection, id)` 写入，后一次运行更新同一记录而不重复插入。
- PostgreSQL 连接信息只从环境变量读取，不提交密码或运行数据。

## 架构

`storageRepository` 继续是业务层唯一入口。它根据 `STORAGE_DRIVER` 选择
`postgresRepository`、`sqliteRepository` 或 `jsonRepository`；服务、路由和业务对象
不感知具体数据库。

新增 PostgreSQL 仓储使用 `pg` 连接池，提供与现有仓储相同的
`ensureDatabase`、`readDatabase`、`writeDatabase` 和 `updateDatabase` 接口。
初始化时创建：

```sql
CREATE TABLE IF NOT EXISTS records (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (collection, id)
);
CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection);
```

JSONB 保持记录整体 JSON 的语义，同时让 PostgreSQL 可在未来按 JSON 字段查询；当前业务
仍通过既有 collection 与完整记录读写，不引入新表或新查询路径。

## 本地运行

新增 `docker-compose.yml`，提供单一 `postgres` 服务和持久化 Docker volume。默认端口
使用 `5432`；Compose 从 `.env` 或明确的开发默认值读取数据库名、用户名与密码。

应用通过 `DATABASE_URL` 连接，例如：

```text
postgresql://frame:frame_dev_password@127.0.0.1:5432/frame
```

`.env.example` 提供不敏感的本地示例，实际 `.env` 可覆盖。启动说明将先启动数据库，
再启动 Node 服务。

## 数据迁移

新增显式命令 `npm run db:migrate:sqlite-to-postgres`：

1. 验证 `DATABASE_URL`、SQLite 文件和 PostgreSQL 连接可用。
2. 从 SQLite 的 `records` 表读取所有记录。
3. 在 PostgreSQL 事务中创建表结构并以 `(collection, id)` UPSERT 写入记录。
4. 保留 `data`、`created_at`、`updated_at` 的原值。
5. 输出各 collection 的源记录数、写入数与迁移总数；任一失败回滚本次事务并返回非零退出码。

迁移不自动在服务启动时执行，避免生产环境或错误配置下把本地 SQLite 数据意外写入远程数据库。

## 错误处理与安全

- PostgreSQL 驱动未知、缺少 `DATABASE_URL`、连接失败或迁移失败时，返回明确的
  `STORAGE_DRIVER_ERROR` 或 `STORAGE_ERROR`。
- 迁移输出不打印连接字符串、密码或完整记录内容。
- Docker 数据位于命名 volume；删除容器不会删除数据，除非使用明确的 volume 删除操作。

## 验证

- 单元/契约校验覆盖 PostgreSQL 的建表、空库读取、写入、更新与 collection 隔离。
- 迁移校验创建临时 SQLite 源数据与临时 PostgreSQL 数据库，验证计数、字段保真和幂等重跑。
- HTTP 集成校验以 `STORAGE_DRIVER=postgres` 运行，验证认证、任务、上传、生成和审计流程。
- `npm run verify` 保持为无外部 PostgreSQL 的离线校验；新增 Docker 可用时的 PostgreSQL
  集成命令单独运行，避免日常校验因本机 Docker 未启动而失败。

## 成功标准

- `docker compose up -d postgres` 后，应用在 `STORAGE_DRIVER=postgres` 下可正常启动和运行。
- SQLite 中现有数据迁移到 PostgreSQL 后，集合记录数与关键字段一致。
- 迁移脚本连续运行两次，第二次不产生重复记录。
- 既有 SQLite/JSON 校验与新增 PostgreSQL 校验均通过。
