# PostgreSQL 单一存储与并发安全设计

## 背景

FRAME 第一阶段预计部署为单服务器、单应用实例，供 3～10 名公司内部人员使用。生产方向已经确定为 PostgreSQL，现有 SQLite 和 JSON 中没有需要迁移的真实数据。

当前业务服务统一调用 `readDatabase`、`writeDatabase` 和 `updateDatabase`。进程内的 Promise 队列只能串行化同一个 Node.js 进程中的写操作，PostgreSQL Repository 的“读取—计算—整库写回”也不在同一个事务中。第二个进程、部署切换期间的重叠进程或直接调用 Repository 的并发操作仍可能读取相同旧状态并互相覆盖。

## 目标

- 将运行时和自动化集成测试统一到 PostgreSQL。
- 保持现有业务服务的数据访问接口，避免改写任务、素材、生成、审核和用户业务。
- 使用 PostgreSQL 事务和数据库级互斥锁消除丢失更新。
- 将整集合清空重建改为逐记录差异写入。
- 保证失败时完整回滚，成功提交后才向调用方返回。

## 非目标

- 本次不把统一 `records` 表拆成任务、用户、素材、版本等独立关系表。
- 本次不支持多应用实例的高吞吐横向扩展。
- 本次不引入 Redis、消息队列或对象存储。
- 本次不保留 SQLite/JSON 的运行时回退或数据迁移工具。

## 方案选择

采用“PostgreSQL 单一存储 + 事务级 advisory lock + 逐记录差异写入”。

相比乐观锁，该方案不需要修改每个业务对象或向上层传播冲突重试语义。相比立即关系表化，它能以较小改动解决当前 3～10 人内部试用的实际并发风险。所有写操作串行执行会限制未来多实例吞吐，但符合当前范围；达到扩容门槛后再将热点业务迁移为独立表和细粒度事务。

advisory lock key 必须在单一模块中集中定义为 `FRAME_WRITE_LOCK_NAMESPACE = 1179795789` 和 `FRAME_WRITE_LOCK_ID = 1`，不允许在多个调用方复制魔法数字，也不允许运行时临时哈希字符串。`updateDatabase`、`writeDatabase`、测试数据初始化/清理以及任何直接批量修改 `records` 的管理脚本必须复用同一锁。

## 运行时架构

系统只保留 `postgresRepository`。`storageRepository` 继续作为业务层的稳定入口，但不再读取 `STORAGE_DRIVER` 或选择实现。

当前 collection 清单不得继续由待删除的 JSON Repository 间接提供。新增独立的 PostgreSQL collection catalog，集中定义现有业务集合，并允许后续“生成效果与成本统计”子项目增加 `generationOutcomeEvents`、`generationCostRecords` 和 `providerPricingRules`，而不重新引入存储驱动耦合。

`DATABASE_URL` 是唯一存储连接配置。数据库不可连接时，初始化失败，服务拒绝启动；系统不得创建本地数据库或静默降级。

统一的 `records` 表结构保持不变：

```text
collection + id 组成主键
data 保存 JSONB 业务记录
created_at 保存数据库首次写入时间
updated_at 保存数据库最后修改时间
```

`records.created_at` 和 `records.updated_at` 是存储层时间，由 PostgreSQL 生成；`data.createdAt` 和 `data.updatedAt` 是业务对象时间，继续由业务服务维护。两组时间不得互相代替。

## 写入事务与数据流

每次 `updateDatabase(updater)` 必须使用同一个 PostgreSQL client 完成以下步骤：

1. 使用专用 PostgreSQL client 开始事务。
2. 显式设置事务隔离级别为 `READ COMMITTED`。
3. 使用 `SET LOCAL` 设置锁等待和语句执行超时；默认 `lock_timeout = 3000ms`、`statement_timeout = 15000ms`，并始终保证 `lock_timeout < statement_timeout`。
4. 使用集中定义的固定 key 获取 FRAME 专用事务级 advisory lock。
5. 获取锁后，使用同一 client 读取全部当前记录并规范化为现有数据库对象。
6. 调用业务 `updater`，允许同步返回，或仅为内部计算而异步返回新数据库对象。
7. 比较修改前后的 `(collection, id)` 记录集合。
8. 对新增或变化的记录执行参数化 `INSERT ... ON CONFLICT DO UPDATE`。
9. 对新状态中已不存在的记录执行参数化 `DELETE`。
10. 提交事务。

事务锁在提交或回滚时由 PostgreSQL 自动释放。两个写请求并发时，后到请求必须等待前一个事务完成，然后读取提交后的最新状态，因此不会使用旧快照覆盖新数据。

普通 `readDatabase()` 不获取写锁，可以并行读取 PostgreSQL 已提交状态。`writeDatabase(data)` 作为完整替换入口时也必须复用相同事务与锁，避免绕过并发保护。

事务中的所有 SQL 必须使用同一个 client，不得混用 `pool.query()`。`updater` 内禁止调用 AI Provider、文件上传、HTTP 请求、轮询、计时等待或其他不可控外部 I/O。密码哈希等显著 CPU 工作也应在进入事务前完成，尽量缩短全局写锁持有时间。

进程内 `mutationTail` 在数据库锁落地后删除。正确性只依赖 PostgreSQL 事务和 advisory lock，不保留第二套并发控制边界。

## 差异写入规则

- 记录身份由 `collection` 和字符串化的 `id` 唯一确定。
- 没有有效 `id` 的记录不写入数据库，保持现有兼容行为。
- 新记录执行插入；`records.created_at` 和 `records.updated_at` 使用 PostgreSQL `transaction_timestamp()`，不信任业务记录提供的时间。
- `data` 没有变化的记录不执行 SQL，原 `created_at` 和 `updated_at` 保持不变。
- 已存在且 `data` 变化的记录只更新 `data` 和 `updated_at`，不得覆盖原 `created_at`；`updated_at` 使用 `transaction_timestamp()`。
- 旧状态存在而新状态不存在的记录执行精确删除，不清空整个 collection。
- 删除、插入和更新属于同一个事务，任何一步失败都必须一起回滚。

应用层可以先做差异判断以减少 SQL，但 UPSERT 必须保留数据库级保护：

```sql
ON CONFLICT (collection, id)
DO UPDATE SET
  data = EXCLUDED.data,
  updated_at = transaction_timestamp()
WHERE records.data IS DISTINCT FROM EXCLUDED.data
```

最终是否变化由 JSONB 语义比较决定，不依赖 `JSON.stringify()` 的对象键顺序。

## 错误处理

- `updater` 抛出的业务错误原样向上传播，事务回滚，不改写其状态码或业务错误码。
- PostgreSQL 连接、锁等待或 SQL 执行失败时回滚事务，并保留底层错误作为日志诊断依据。
- 锁等待和语句执行必须有有限超时，不能让请求无限挂起。
- 锁超时默认值和语句超时默认值必须集中配置并接受测试；锁超时必须严格小于语句超时，以便稳定分类错误。
- 超时应映射为稳定、可识别的数据库繁忙错误；不得误报成功。
- 回滚失败不得覆盖最初触发失败的错误，但应被记录。
- 获取连接后必须在 `finally` 中释放；测试和进程关闭路径必须能够结束连接池。

## PostgreSQL 单一存储清理

本次移除：

- `server/repositories/jsonRepository.js`
- `server/repositories/sqliteRepository.js`
- `better-sqlite3` 运行依赖
- `STORAGE_DRIVER` 配置、校验和文档
- SQLite 到 PostgreSQL 的迁移脚本与 npm 命令
- 仅验证 SQLite、JSON 或存储驱动切换的测试分支

同时新增独立 collection catalog，接管原先 `jsonRepository.emptyDatabase` 隐含承担的集合清单职责。PostgreSQL Repository、测试数据初始化和后续集合扩展都依赖该 catalog。

需要同步更新现有验证脚本，使其连接隔离的 PostgreSQL 测试数据库。生产配置继续强制 `AUTH_REQUIRED=true`、非默认 `SESSION_SECRET` 和明确的 `ALLOWED_ORIGINS`。

## 测试设计

所有数据层集成测试必须使用真实 PostgreSQL 临时数据库，不以 SQLite、JSON 文件或内存对象替代事务行为。

必测场景：

1. 两个独立 PostgreSQL Repository 写入同时开始，最终两项修改都保留。
2. 第二个事务先等待 advisory lock，获得锁后能读取第一个事务刚提交的数据，验证显式 `READ COMMITTED` 行为。
3. updater 抛错时，事务内的新增、修改和删除全部回滚。
4. 单条修改不会删除重建其他记录，未变化记录的存储层时间戳保持不变。
5. 业务对象时间不会污染 `records.created_at/updated_at`，同一事务的存储变更使用一致时间。
6. JSONB 键顺序不同但语义相同的数据不触发更新。
7. 新增、修改和删除分别产生正确的最终数据。
8. `updateDatabase`、`writeDatabase` 和测试清理使用相同 advisory lock key。
9. 锁等待或 SQL 超时返回明确错误，释放资源后后续请求仍可成功。
10. 数据库不可连接时初始化失败，服务不监听端口。
11. 依赖、配置和运行时代码不再包含 SQLite、JSON、`STORAGE_DRIVER` 或 `mutationTail`。
12. 调整后的完整 `npm run verify` 通过。
13. 任务创建、上传、生成、审核、历史记录和用户登录完成 HTTP 回归验证。

并发验收直接使用两个独立连接或 Repository 上下文模拟两个应用实例，不依赖任何进程内队列。连续多轮并发修改均不得丢失记录，任何失败场景均不得留下半写入状态。

## 部署边界与后续演进

本设计服务于单服务器、单应用实例和 3～10 人内部试用。advisory lock 同时覆盖部署切换期间短暂重叠的进程，因此安全性不依赖 Node.js 进程内队列。

当写入等待成为可观测瓶颈、需要多个长期并行应用实例，或统一 JSONB 数据模型妨碍查询和约束时，应另立设计，将高频对象拆为关系表，并把全局写锁替换为按业务对象的事务、行锁或乐观并发控制。

## 验收标准

- 运行时只有 PostgreSQL 一种存储实现。
- 两个模拟应用实例连续多轮并发写入不丢记录。
- 事务失败不产生部分数据。
- 差异写入不重建未变化记录。
- 数据库不可用时服务明确失败，不降级。
- 调整后的自动化验证和关键 HTTP 回归全部通过。
