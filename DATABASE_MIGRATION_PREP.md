# 数据库迁移准备

当前阶段不直接把 `db.json` 换成数据库。先把存储边界稳定下来，后续从 JSON 文件切到 SQLite，再切到 Postgres / Supabase 时，业务服务层不需要大改。

## 当前存储状态

当前 demo 存储文件：

```text
server/storage/db.json
```

当前 repository 入口：

```text
server/repositories/jsonRepository.js
```

当前对外方法：

```js
ensureDatabase()
readDatabase()
writeDatabase(data)
updateDatabase(updater)
```

这些方法已经把业务服务层和底层存储隔开。下一步迁移数据库时，优先保持服务层调用方式稳定。

## 第一阶段目标：稳定 Repository 边界

迁移数据库前，先完成这些约束：

```text
业务路由不直接读写 db.json
业务 service 不关心数据来自 JSON、SQLite 还是 Postgres
所有写入统一经过 repository
所有对象结构继续以 DATA_MODEL.md 为准
错误不要静默吞掉
生成失败、审核失败、存储失败都要能查到原因
```

## 建议的 SQLite 过渡方案

SQLite 适合作为公司内部试用前的过渡版本：

```text
本地开发简单
部署到单台公司服务器简单
比 db.json 更可靠
支持基本事务
后续迁移 Postgres 成本低
```

建议新增：

```text
server/repositories/sqliteRepository.js
server/storage/app.sqlite
server/storage/migrations/
```

环境变量：

```text
STORAGE_DRIVER=json | sqlite
DATABASE_URL=server/storage/app.sqlite
```

启动时根据 `STORAGE_DRIVER` 选择 repository。

当前已完成的准备：

```text
server/repositories/storageRepository.js
```

业务 service 已经改为依赖 `storageRepository`，不再直接依赖 `jsonRepository`。当前支持的 driver 仍然只有：

```text
STORAGE_DRIVER=json
```

后续新增 `sqliteRepository.js` 后，再把 `sqlite` 加入 driver map。

## 初版表结构建议

先按业务对象建表，不按前端页面建表：

```text
tasks
assets
generation_jobs
generated_versions
revision_requests
review_records
```

每张表保留：

```text
id
created_at
updated_at 或 completed_at
status
```

复杂字段先用 JSON 字段保存：

```text
brief
constraints
prompt
model_config
metadata
checks
```

这样能先完成迁移，不会过早把模型拆得太死。

## 迁移顺序

建议按这个顺序做：

```text
1. 保留 jsonRepository，新增 storageRepository 选择器
2. 新增 sqliteRepository，但先不删除 JSON 版本
3. 写建表 migration
4. 写 db.json -> SQLite 的一次性迁移脚本
5. 跑现有接口冒烟测试
6. 前端不改代码，只切 STORAGE_DRIVER=sqlite
7. 稳定后再考虑 Postgres / Supabase
```

## 不建议现在做的事

```text
不要直接引入复杂 ORM
不要一上来做用户权限
不要把上传文件直接塞进数据库
不要为了 SQLite 重写 service 层
不要删除 jsonRepository，保留它作为 demo / fallback
```

## 进入正式多人使用前必须补的能力

```text
用户登录和内部账号识别
权限控制
真实文件存储
数据库备份
操作日志
生成任务队列
AI provider 失败重试
生产 CORS 白名单
环境变量配置文档
```

## 当前结论

下一步可以继续使用 `db.json` 完成 demo 联调。等前端套图、单张、历史页链路稳定后，再把 repository 层切到 SQLite。这样路径更稳，也更容易部署到公司服务器。
