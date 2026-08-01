# Provider 联调与开发测试流程

## 1. 开发顺序

1. 定义 Provider 契约：配置键、模型、请求字段、超时、重试、轮询和图片下载策略。
2. 在 `server/providers/` 实现供应商差异，统一返回 `{ outputs }`；任务、版本和审计持久化留在 service 层。
3. 补离线契约测试，禁止用真实调用代替响应解析和异常分支测试。
4. 运行隔离 HTTP/Session 测试，避免污染项目 SQLite、上传目录和登录状态。
5. 所有离线门禁通过后，只发起一次单图真实联调。
6. 修复后重新执行全量回归，再决定是否进入内部试用。

## 2. 日常验证

```powershell
npm run verify
```

该命令不访问真实模型，不产生模型费用，依次验证：

- 编码；
- 开发/生产配置；
- Provider 选择、参数映射、参考图、响应解析和错误透传；
- HTTP 健康检查、写接口鉴权、Session Cookie；
- 返修、审核和父子版本；
- SQLite、用户身份、生成记录和审计日志。

任一门禁失败时，先修复再进行真实调用。

## 3. 真实 Provider 最小联调

```powershell
npm run smoke:provider-live
```

执行约束：

- 使用 `.env` 的 `AI_PROVIDER`；
- 仅请求 1 张低质量方形图；
- 使用通用非敏感商品提示词；
- 不上传公司素材；
- 写入系统临时目录；
- 可能产生一次供应商费用；
- 脱敏报告写入临时目录的 `smoke-report.json`。

首次连通成功后，再单独验证一次参考图，避免把网络、鉴权和参考图问题混在同一次排查中。

## 4. 失败分类

| 类别 | 常见表现 | 处理 |
| --- | --- | --- |
| 配置 | 缺少 Key、Base URL、模型 | 修正配置，不重试 |
| 鉴权/余额 | 401、403、额度不足 | 停止调用，处理账号 |
| 参数 | 400、不支持字段 | 对照脱敏请求结构修正 Provider |
| 限流 | 429 | 遵守等待时间和重试上限 |
| 网络/供应商 | 超时、连接重置、5xx | 只按配置上限重试 |
| 异步任务 | failed、无图片、轮询超时 | 保留任务状态和脱敏错误 |
| 下载 | 已生成但下载失败 | 保留外链并记录 `downloadError` |
| 持久化 | 已生成但任务/版本未落库 | 发布阻断，核对孤立文件 |
| 执行通道中断 | 无最终输出、进程被终止 | 查看 `smoke-report.json`，不要盲目重复计费 |

## 5. 内部试用发布门槛

- `npm run verify` 全部通过；
- 目标 Provider 单图真实联调成功；
- Provider 失败能落为 failed job 并留下审计记录；
- 生产环境不安全配置会拒绝启动；
- Git 差异不包含 `.env`、SQLite、上传图片、Session 或 `db.json` 数据；
- `.env.example`、README 与代码一致；
- Session 持久化、上传备份、限流和监控已解决，或明确列为部署阻断项。

## 6. 本次联调记录

### Prompt Agent（按角色选择兼容供应商）

- `VISUAL_ANALYZER_PROVIDER`、`CREATIVE_PLANNER_PROVIDER`、`COPY_AGENT_PROVIDER` 分别选择供应商；模型由对应的 `*_MODEL` 配置。
- 生文连接信息使用 `PROMPT_PROVIDER_<供应商>_BASE_URL`、`API_KEY`、`PATH` 和 `PROXY_URL`，不得回退复用生图的 `APIMART_API_KEY` 或代理。
- 离线门禁：`npm run verify:prompt-agent-provider`，不访问外部服务、不计费。
- 真实预检使用 `creative_planner` 当前选择的供应商档案：`npm run verify:prompt-agent-live`。仅在获得一次可能计费调用的明确批准后执行，不自动重试。
- 预检成功后，设置 `PROMPT_AGENT_LIVE_MODE=planner` 可再验证一次单 `hero` Creative IR；该步骤只生文，不生图。
- 401、402、模型无权限、模型不存在分别归类为 `INVALID_API_KEY`、`INSUFFICIENT_BALANCE`、`MODEL_NOT_AUTHORIZED`、`MODEL_NOT_FOUND`。
- 输出禁止包含 Key、Authorization、完整请求、Base64 图片或原始失败响应。

2026-07-13：APIMart 最小单图请求已发起，但执行通道约 100 秒后无最终 JSON、无生成文件、无残留进程。当前证据不足以判断供应商成功或失败，因此状态记为“不确定”，不自动重复请求。已为脚本增加阶段报告持久化，后续调用可从 `smoke-report.json` 判断中断点。

## 7. 精确编辑 Provider 联调

精确编辑与普通文生图分开验收。未通过以下检查时，保持 `APIMART_EXACT_EDIT_ENABLED=false`，系统会在创建任务和付费请求前阻断。

最低前置条件：

- 用户已明确授权一次可能计费的真实调用；
- 仅使用一张非敏感原稿和一张非敏感替换参照；
- 目标模型明确支持编辑现有图片、多参考图角色和局部修改区域；
- 选择最低可用成本和单张输出；
- `APIMART_BASE_URL`、`APIMART_API_KEY`、`APIMART_IMAGE_MODEL` 已配置；
- `APIMART_EXACT_EDIT_ENABLED=true` 只在本次隔离联调环境启用。
- 当前代码仅允许 APIMart `wan2.7-image` / `wan2.7-image-pro` 通过严格区域门禁，使用 `bbox_list`；Gemini 多参考图能力不等于严格区域编辑能力。
- 每次真实精准冒烟测试固定一次请求、一张输出。鉴权、余额、参数错误和未知终态均不得自动重新提交。
- 回滚时设置 `APIMART_EXACT_EDIT_ENABLED=false`，无需关闭普通 APIMart 生图。
- `PRECISION_FIDELITY_PROVIDER=mock` 只验证流程证据，不能证明真实视觉保真。

建议验收用例：只替换模特手中的通用水果，锁定人物身份、脸部、手势、服装、背景、构图和文案。替换物必须匹配参照的形状、颜色、纹理和细节。

每次真实联调必须记录并脱敏：

| 字段 | 要求 |
| --- | --- |
| operationId / jobId / versionId | 完整保存到内部报告，不复制敏感素材 |
| Provider / 模型 | 记录实际解析后的 Provider 和模型 |
| 耗时 / 费用 | 单张总耗时和供应商可见费用 |
| 四项保真 | 原稿保留、产品事实、替换匹配、局部融合 |
| 人工结论 | 通过、需小改、重做或拒绝 |
| 失败 | 只保存脱敏错误、上游任务 ID 和是否已计费 |

禁止行为：能力不支持时改走普通生成、在上游终态不明时自动重提、未经授权连续试模型、使用公司敏感原稿做首次联调。
