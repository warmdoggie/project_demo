# 发现与决策

## 需求

- 制定合理、详细的项目后期实施计划。
- 删除已经达成、无引用或后续不再使用的文档/草稿，使根目录轻量化。
- 暂不处理 `ui-redesign-industrial/`，不修改原版 UI。

## 研究发现

- 当前代码已具备 SQLite、认证与角色、上传、审计、版本审核/返修和多 Provider 支持。
- `npm run verify` 已覆盖编码、配置、Provider 离线契约、HTTP/Session、返修审核和 SQLite/认证链路。
- `BACKEND_DEVELOPMENT_PLAN.md` 的 Phase 4 目标已在代码中实现；其“Phase 5”需要用新的可执行路线收敛。
- `DATABASE_MIGRATION_PREP.md` 仍假定 SQLite 未实现，与当前默认 SQLite 实现冲突。
- `deep-research-report (1).md` 与 `p.md` 没有被 README、代码或脚本引用。
- 参考素材此前只能作为当前任务的 Asset 上传；新增独立 `referenceAssets` 集合后，可跨任务复用同一上传文件。

## 技术决策

| 决策 | 理由 |
|------|------|
| 新建 PROJECT_ROADMAP.md 作为唯一活跃路线图 | 让后续开发、试用和部署按当前真实代码基线推进。 |
| 保留 ENCODING.md、PROVIDER_INTEGRATION_RUNBOOK.md，并新增 ARCHITECTURE.md 与 PROJECT_ROADMAP.md | 保留运行约束和联调流程，以当前代码事实替代过期的数据、Demo、迁移和阶段计划。 |
| 删除已完成的阶段计划与无引用研究草稿 | 减少根目录认知负担，且 Git 历史可恢复。 |

## 遇到的问题

| 问题 | 解决方案 |
|------|----------|
| GitHub API 匿名请求触发限流 | 改用仓库网页目录确认安装路径。 |

## 资源

- 当前后期计划：PROJECT_ROADMAP.md
- Provider 联调流程：PROVIDER_INTEGRATION_RUNBOOK.md
- 全量离线验证：npm run verify
