# Main 与生产部署能力本地融合设计

## 目标

在不触碰当前脏 `main` 工作树、不中断线上服务且不推送远端的前提下，形成一个可验证的本地候选分支，同时保留：

- `main@f603674ec1e7f82df85df6f611a67745afe03b4b` 的全部新功能和提交历史；
- `codex/single-ecs-public-deployment@469908fea8a76d1335e5ff9fe0b5b42474928458` 的全部生产部署历史与能力；
- `codex/product-card-final-audit@d88f88ac4b034d7048fdb22d76d3632a77cf4031` 中仍适用于当前 `main` 架构的安全校验和产品卡编排语义。

本轮只产生本地融合结果。远端推送、更新 ECS、启用真实 Provider、操作既有 OSS 对象或重新开放已停用验收账号都不在本轮范围内。

## 隔离与基线

当前主工作树 `C:\Users\EDY\Desktop\project_demo-main` 保持在 `main`，其中用户未提交的 `app.js`、`index.html`、`server/scripts/verifyMultiImageUpload.js`、`styles.css` 和 `tmp/` 不得被读取后重写、暂存、提交、清理或用于融合输入。

融合工作只在原干净部署 worktree 中进行，并从已提交的 `main@f603674ec1e7f82df85df6f611a67745afe03b4b` 创建 `codex/main-production-integration`。该分支以 `main` 为第一父提交；部署分支引用保留在 `469908fea8a76d1335e5ff9fe0b5b42474928458`，线上运行版本不因本地分支操作发生变化。

融合前后对 `a.md`、`baozhen.md`、`prompt.md` 计算并比较 Git blob ID，确保它们与 `main@f603674ec1e7f82df85df6f611a67745afe03b4b` 字节完全一致。不得引入薪酬研究文件、临时脚本或其他与生产融合无关的产物。

## 历史融合策略

将 `codex/single-ecs-public-deployment` 以正常 merge commit 合入集成分支，从而同时保留两侧历史。冲突按文件语义解决：

- 应用、服务端、依赖和测试以当前 `main` 功能架构为基准，再补入部署侧仍必需的生产契约；
- `deploy/`、生产验证脚本、运行手册和部署配置保留部署分支的安全能力，并调整到当前 `main` 的真实文件与命令；
- 禁止对应用、服务端或依赖文件使用整批 `ours`/`theirs` 作为冲突解决策略；
- 不修改当前线上发布状态，不把本地候选 SHA 写入 ECS。

融合完成后必须能从 Git 图确认 `main@f603674ec1e7f82df85df6f611a67745afe03b4b` 和部署 `469908fea8a76d1335e5ff9fe0b5b42474928458` 都是候选分支祖先。

## Product Card 安全与编排语义移植

不直接 cherry-pick `d88f88ac4b034d7048fdb22d76d3632a77cf4031`。该提交基于较旧的应用结构，与当前 `main` 的上传、依赖和界面实现存在大面积重叠，直接引入会覆盖新功能。采用测试驱动的语义移植，只保留仍有效的行为：

1. 每个 SKU 的必填事实必须一一对应，拒绝缺失、重复或归属错误的 SKU 标识。
2. 产品卡提交必须经过当前架构中的选择、规划、分析、审核、编译和生成编排；失败审计和进度状态保留可追踪的计划 ID。
3. 图片验证执行完整解码，并严格检查 PNG CRC、JPEG/GIF/WebP 边界或尾部，拒绝截断和伪装内容。
4. 上传请求执行聚合字节数、像素数和页数限制，不能只逐文件检查。
5. 仅在测试证明需要时同步 Node 最低版本、`sharp` 与 `adm-zip` 安全版本；避免引入无关依赖变化。

先从 `product-card-final-audit` 的测试和行为中提取失败用例，在集成分支验证 RED，再以当前代码结构完成最小实现并验证 GREEN。旧分支的页面结构或已被 `main` 替代的交互不得回迁。

## 其他分支处置

分支删除遵循“先证明，再删除”，并只删除用户明确授权的目标：

- `codex/audio-first-video-demo`：删除 GitLab 与 GitHub 远端分支；执行前精确核对远端 SHA 为 `03b6c8354fd68c4948c008469d1650ca37c87bae`。
- `codex/workspace-isolation-migration`：已确认两个补丁均被部署分支覆盖；再次核对 patch-equivalence 后删除本地分支。
- `codex/sku-auto-generation`：不得整批导入含无关薪酬研究产物的混合提交；确认当前融合候选已包含其有效 SKU 功能和计划语义后删除本地分支。
- `codex/sku-confirmation-feedback`：其旧确认状态机已被 `main` 的提示词驱动 SKU 流程替代；删除其 worktree 和本地分支，不移植旧交互。
- `codex/product-card-final-audit`：只在上述安全和编排语义全部移植、测试通过并完成独立评审后，删除其 worktree 和本地分支。

任何分支删除前都记录精确引用和可恢复 SHA。不得删除 `main`、`codex/single-ecs-public-deployment` 或新集成分支。

## 验证与失败处理

验证分层执行：

1. 合并前基线：记录工作树状态、引用、保护文件 blob、两侧祖先关系和目标分支 SHA。
2. 合并验证：检查无未解决冲突、两侧历史均为祖先、保护文件不变、无禁止产物进入。
3. TDD 验证：对 Product Card 身份校验、编排失败审计、图片完整性和聚合限制逐项保留 RED/GREEN 证据。
4. 回归验证：运行相关定向测试、完整测试套件和 `npm.cmd run verify:production`；对生产脚本执行适用的静态与行为验证。
5. 独立评审：检查功能正确性、部署契约、凭据/公网信息泄露、OSS/数据库隔离和变更范围。
6. 收尾验证：确认脏 `main` 工作树的状态和文件哈希与开始时一致，集成分支干净，线上与远端集成状态未变。

若合并或语义移植无法在不破坏当前 `main` 功能的情况下完成，则保留所有尚未删除的分支，停止在本地候选，不推送、不部署。若远端删除的精确 SHA 与预期不一致，必须停止并重新确认，不强行删除。

## 成功标准

- 本地集成分支同时包含 `f603674ec1e7f82df85df6f611a67745afe03b4b` 与 `469908fea8a76d1335e5ff9fe0b5b42474928458` 的提交历史。
- 当前 `main` 功能和生产部署能力均通过验证。
- Product Card 的有效安全与编排语义按当前架构实现，并有 RED/GREEN 与回归证据。
- `a.md`、`baozhen.md`、`prompt.md` 与 committed `main` 字节一致。
- 用户主工作树的未提交改动和 `tmp/` 完全不受影响。
- 仅删除已授权且满足删除条件的分支；保留可恢复 SHA 记录。
- 未推送本地集成分支，未更新 ECS，未产生真实 Provider 费用，未操作既有 OSS 对象。
