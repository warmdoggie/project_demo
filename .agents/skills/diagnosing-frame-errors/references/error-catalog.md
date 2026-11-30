# FRAME Error Catalog

## 套图把额外品牌与包装印刷混为一谈、将质量与容量误判冲突，并遗漏指定模特

- Module: `server/services/suiteOntologyPipelineService.js` 的 `buildSuiteProductFacts`, `server/services/suiteUsageEvidence.js`, `server/visualOntology/slotCreativePlan.js`, `server/visualOntology/promptSegmentCompiler.js`, `server/services/suiteDesignReview.js`
- Trigger: 用户输入额外品牌、带质量单位的规格并在风格描述中指定模特；身份图上有不同品牌及容量印刷，且没有指定步骤参考图。
- Error signature: HTTP 422 / `SUITE_DESIGN_REVIEW_FAILED`，包括 `Contradictory brand instruction`、`serving as the required brand identifier`、`Contradictory specification` 或使用场景 `still-life ... no model`。
- Misleading wrapper: 等待约四分钟后出现“自动修正后仍未达标，尚未提交图片生成”，容易被当成图片生成服务耗时后失败。
- Root cause: L0 虽保留独立用户事实与包装保真要求，却缺少共享的来源/作用范围政策，模型把不同包装品牌当作用户要求的品牌文字。检查端虽有 g/ml 类型说明，但未明确只能比较同一物理量，误将质量与容量判作数值冲突。无步骤参考的 usage 角色卡又被替换成只围绕产品的静态展示义务，没有保留用户明确要求的人物，促成静物布局。
- Fix: L0 生成一份 `overlayPolicy`，经风格、文案、排版、检查与最终编译完整传递：原有印刷独立保真，不同品牌不能代替指定新增品牌；质量/容量不做无密度换算，同物理量真实冲突仍检查。无步骤参考仅限制虚构结构与操作，保留明确要求的人物、外观和姿态，不要求为普通持物姿态提供步骤参考。
- Regression test: `verifySuiteDesignQuality.js` 用不同新增品牌与包装品牌、2g 质量与 4ml 容量覆盖事实政策及编译结果，观察到缺失政策 RED，修复后 GREEN。`verifySuiteDesignFlow.js` 覆盖四阶段政策传递和指定模特正常入队；移除 usage 修复后观察到 RED，恢复后 GREEN。保留无步骤教程拒绝、失败零入队及四组合隐藏名称检查。
- Verification: `npm.cmd run verify:suite-design-quality`; `node server/scripts/verifySuiteNameVisibility.js`; `node server/scripts/verifySuitePipeline.js`（185）；`node server/scripts/verifySuiteOntologyPipeline.js`（129）；`node server/scripts/verifySuiteConsistencyGate.js`（82）；`node server/scripts/verifySuiteStyleContract.js`（109）；`node server/scripts/checkEncoding.js`；精确 hotfix 候选检查 `local_candidate: ok`。
- Evidence: 生产版本 `eb318cc2b9e2ab5d8e8519f46323972adeb04ab1` 的只读日志/错误事件 `2026-11-10T04:18:58.466Z` 与用户截图一致。隔离候选 `e84c3e58e740a83854e6755122e2da1979486c0f` 的上述离线回归及独立审查通过。用户另行授权的一套真实 APIMart/Qwen 方案校验以 119.9 秒、四次完成请求、四个支持图位全部一次通过结束，`repaired=false`，最终检查耗时 58.7 秒；探针在设计检查完成处停止，生图请求/业务写入均为零，原任务的图片 Job 只读核对为零。证据为根权限日志区唯一的 `suite-plan-only-e84c3e58-*.log` 和本地 `.local/suite-fact-scopes-20261110`。该方案结果不等于实际图片质量验收，历史运行无逐阶段耗时，不能把本次时长直接用于历史归因。
- Production acceptance: 2026-11-10 12:48 CST 已发布 `e84c3e58e740a83854e6755122e2da1979486c0f`；七个运行文件摘要、精确构建归档、版本标签、权威状态及公网/回环健康一致。运行镜像内套图质量及模拟完整流程回归通过；备份校验、数据库容器不变、运维快照和网络规则保留、临时认证清理均通过。证据为 `/srv/frame/logs/scope-postverify-e84c3e58-1794286083.json`。发布阶段没有新增付费模型或图片生成请求，实际出图质量仍待正常业务生成观察。
- Confirmed: 2026-11-10
- Supersedes: None

## 套图设计检查把独立刷具扇形摆放判为结构变化，对比图生成两种已涂抹色样

- Module: `server/services/suiteUsageEvidence.js`, `server/services/suiteDesignReview.js`, `server/visualOntology/slotCreativePlan.js`, `server/visualOntology/slotRoleCards.js`
- Trigger: 未指定步骤参考图的刷具套装采用静态扇形构图；同套 comparison 将 matte/shimmer 两种已涂抹色样作为使用前后。
- Error signature: HTTP 422 / `SUITE_DESIGN_REVIEW_FAILED`，包含 `perfect fan shape`、`radiating outward like sun rays`、`two treated states`；或最终文案 `state labels 'Matte Finish' and 'Shimmer Finish'` 与 bare-skin baseline 冲突。
- Misleading wrapper: “自动修正后仍未达标”同时包含规则误拦截与真实的对比证据错误；并非图片供应商提交失败。
- Root cause: 无步骤参考图政策把禁止虚构拆装扩大成禁止任何 rearrangement，检查器又明确拒绝 new arrangements，误锁定独立物品在身份图里的二维摆放。对比图的检查端明确要求未涂抹基线，而生成端仅泛称 untreated/treated，缺少对应的可见基线要求和排除两个已涂抹状态的约束。进一步定位到文案生产边界：`generateSlotCopy` 的任务投影丢失 `card.mustNot`，图位标签只检查数量、未绑定未使用/使用后语义。`assembleSlotCopy` 原样接受模型的两个 finish 标签，L3 却遵守前后状态卡，编译再将错误标签变成强制精确文字。最终检查正确拦截，但整套自动重做一次仍没有消除这个输入自由度。
- Fix: 使用场景证据卡、共享证据政策与检查端允许已分别展示的独立物品静态移位/旋转，继续保留形状、数量、尺度、连接关系与禁止虚构操作的约束。对比角色卡和排版政策明确未使用侧没有涂抹，只允许使用侧出现有事实支撑的效果，拒绝两种已涂抹效果冒充前后。后续修复由 comparison 的 `copyBrief.stateLabels` 明确拥有 BEFORE/AFTER 及阅读顺序；文案组装从同一卡读取固定标签，再传给排版和最终编译，并补齐文案任务的 mustNot。保留其他图位的自由标签、原模型响应和最终审核。
- Regression test: `verifySuiteDesignQuality.js` 观察到静态摆放边界断言 RED，修复后 GREEN；覆盖实际角色卡、编译后的 usage/comparison 提示词及发往策划和检查模型的系统指令。`verifySuiteDesignFlow.js` 保留自动修正及失败时零生图入队检查。
- Verification: `npm.cmd run verify:suite-design-quality`; `npm.cmd run verify:suite-pipeline`（185）；`npm.cmd run verify:suite-consistency-gate`（82）；`npm.cmd run verify:suite-ontology-pipeline`（129）；`npm.cmd run verify:suite-style-contract`（109）。
- Evidence: 2026-11-10 只读生产日志在版本 `78104f433196d930611f4708aa6cc1c1d2443a20` 复核完整错误；错误事件时间为 `2026-11-10T03:47:28.186Z`。隔离修复提交 `eb318cc2b9e2ab5d8e8519f46323972adeb04ab1` 的策略与编译回归通过；精确 hotfix 候选检查退出零并返回 `local_candidate: ok`（共享入口证据按未修改相关路径继承）。尚未发布或新增收费模型/生图请求，不能把离线契约验证等同于真实模型本次生成通过。
- Production acceptance: 2026-11-10 12:09 CST 已发布 `eb318cc2b9e2ab5d8e8519f46323972adeb04ab1`；公网和回环健康、运行代码摘要、精确构建归档、版本标签及权威状态一致。新运行容器内的套图质量及模拟完整流程回归通过；备份校验、数据库容器未变、网络规则保留及临时凭据清理通过。证据为 `/srv/frame/logs/suite-postverify-eb318cc2-1794283798.json`。没有新增收费策划或图片生成请求，真实新图片验收待用户正常生成观察。
- Follow-up regression: `275b72ddfa9b30467e5a3c2af3a1379bf0db0541` 使用线上原样的 Matte Finish/Shimmer Finish 标签，在旧生产实现下分别观察到真实 assembler/compiler 及完整链路 RED；修复后 GREEN。六个支持图位真正执行 copy→layout→compile→review→queue，断言无图位被跳过、最终六个 Job、comparison 的持久化 renderedPromptText 为 BEFORE/AFTER；保留审核失败零入队。质量/流程、pipeline 185、ontology 129、consistency 82、style 109、四组合名称可见性及编码通过，独立审查无阻塞项。
- Follow-up evidence and limits: 生产 `e84c3e58e740a83854e6755122e2da1979486c0f` 的错误事件 `2026-11-10T05:01:29.430Z` 与用户截图一致；本地 `.local/suite-comparison-source-20261110` 保存 RED/GREEN 及审查结论。前次 119.9 秒真实方案检查因无卖点而跳过 comparison，只验证四个支持图位，不能覆盖本次故障。精确 hotfix 候选检查退出 0、`local_candidate: ok`（编码/生产/运维产物通过，共享入口沿用未变基线证据）。候选功能验证使用模拟外部 completion；没有追加付费请求，不能声称真实六图位模型或实际生图已验收。
- Follow-up production acceptance: 2026-11-10 13:43 CST 已发布 `275b72ddfa9b30467e5a3c2af3a1379bf0db0541`，独立验收退出 0。精确归档、五个运行文件摘要、版本标签及权威状态一致；新容器内质量、pipeline 及六图位完整流程回归通过，明确 `sixSlotComparisonCopy=true`。公网/回环健康、备份摘要、数据库容器未变、网络/运维快照保留和临时认证清理均通过。证据 `/srv/frame/logs/compare-postverify-275b72dd-1794289412.json`。本次未新增收费模型或图片生成请求。
- Confirmed: 2026-11-10
- Supersedes: None

## Release rejects transient container APIMart TLS and stops a healthy recorded app during recovery

- Module: `deploy/scripts/release.sh`, `server/scripts/verifyOperationsArtifacts.js`.
- Trigger: Host route readiness succeeds after Mihomo restart, but the first container TLS attempt fails; or the APIMart route remains unavailable while the recorded app can still serve healthy exact-SHA HTTP responses.
- Error signature: `release health verification failed` followed by `previous app recovery failed` and app stop; public FRAME health returns 502 while PostgreSQL remains healthy.
- Misleading wrapper: An external provider-route failure can appear to be application or database failure and can unnecessarily remove application availability.
- Root cause: Container TLS ran once outside the existing bounded readiness loop. Recorded-image recovery reused full activation, so APIMart route failure prevented checking whether the old app itself was healthy before stopping it.
- Fix: Poll container TLS inside the same bounded route-readiness loop, report a fixed readiness stage, and keep only the recorded app online after original environment restoration, database/app health, exact-SHA loopback/public health and OCI/runtime identity all pass. New release still fails, and authoritative state stays unchanged when provider routing is unavailable.
- Regression test: Focused real Bash release harness observed RED for transient container TLS and for stopping the old healthy app during persistent route failure, then GREEN. Persistent host/container failures never publish the candidate; mismatched recovered runtime identity or HTTP version still stops the unsafe app.
- Verification: Isolated Linux focused `verifyReleaseRuntime` harness; Windows `node server/scripts/verifyOperationsArtifacts.js`; Linux `node server/scripts/verifyCoHostedIngress.js`; `node server/scripts/verifyProductionArtifacts.js`; `npm.cmd run encoding:check`; `git diff --check`.
- Evidence: Released `5573a19c2a8bb575f9a43b188cbb5237dab5169e` on 2026-10-23 with exit 0; state, OCI/runtime identity, manifest-verified root snapshot, clean checkout and loopback/public health independently matched. Production activation of `333ed4ac` had failed and stopped the recorded app; guarded restart restored `f70e75ae` availability. Old logs omit the failing stage, so the exact historical readiness failure is unresolved. Post-release probes still observed intermittent resets; local regressions prove the described code failure modes, not permanent APIMart recovery.
- Confirmed: `2026-10-23`
- Supersedes: None

## 白底节日套图反复被设计检查拒绝，修正照抄旧方案

- Module: `server/visualOntology/suiteStyleContract.js`, `server/agents/suiteStyleContractAgent.js`, `server/visualOntology/slotCreativePlan.js`, `server/visualOntology/slotCopy.js`, `server/visualOntology/promptSegmentCompiler.js`, `server/services/suiteUsageEvidence.js`, `server/services/suiteDesignReview.js`, `server/services/suiteOntologyPipelineService.js`
- Trigger: 白底、圣诞风格、浓眉模特和白色质地的六图需求，同时选择卖点与产品详情图位。
- Error signature: `SUITE_DESIGN_REVIEW_FAILED`；多个图位缺少节日元素、卖点证据不对、白底水印违规，混入 `may obscure` / `Ensure ... readable` 等风险建议；修正结果保留原来被拒绝的排版。
- Misleading wrapper: “自动修正后仍未达标”混合真实设计缺陷、检查误判和建议；发生在图片任务提交前，不能据此认定图片供应商生成失败或由关闭深度思考单独引起。
- Root cause: 白底契约部分描述仅允许产品与阴影；L3 旧规则要求每个技术图位都添加具体主题符号；卖点卡仍提供部件细节证据，与同套含详情图时的功能证据要求不同。笼统禁止 magnified crops 又把眉部等真实应用目标局部展示与部件特写混淆。检查未区分建议与明确违规，并误读已展示的拔出刷杆状态、标题和状态标签的不同位置。修正意见位于旧设计与图片之前，真实调用中出现照抄旧表达。
- Fix: 区分纯白背景和允许的前景主体/主题图形，统一整套主题要求；卖点策划卡按本套图位要求真实应用证据，允许一幅相关证据服务多个卖点，明确允许应用目标局部展示。无步骤参考图时，使用场景政策、策划卡、文案及排版统一允许身份照片已经展示的静态分离状态，继续禁止推断拆装动作、新连接和新排列。检查单独返回非阻断 warnings，澄清照片已支持状态、标题/标签范围及共享证据；仍拦截真实缺项、背景水印和产品保真违规。L3 将本轮修正指令作为最后一条用户消息，覆盖具体错误表达，保留原有两轮上限。最终检查独立恢复默认推理，风格/文案/排版保留快速模式；隐藏品名时覆盖主图文案卡原来的产品标题命令，改用批准卖点或事实描述。
- Regression test: `verifySuiteDesignQuality.js` 覆盖所有白底变体、功能证据任务、应用目标局部展示、旧逐图符号命令移除、修正指令末置及建议不触发重建；`verifySuiteDesignFlow.js` 验证建议返回接口、持续失败不创建图片任务。新增任务/指令断言均观察到修复前失败、修复后通过。
- Verification: `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifySuiteStyleContract.js`（109）；`node server/scripts/verifySuiteOntologyPipeline.js`（129）；`node server/scripts/verifySuiteConsistencyGate.js`（82）；`node server/scripts/verifySuiteNameVisibility.js`；`node server/scripts/verifyPromptAgentProvider.js`（79）；`npm.cmd run encoding:check`；修改文件的 `git diff --check`。
- Evidence: 本地任务 `task_1793167691352_e8583945a851` 14:08:11–14:12:41 CST；同两张产品图、四张参考图和原风格/卖点的真实文字方案验证，规格采用包装可读的 8ml，品牌显示、品名隐藏，未声称恢复了未持久化的原始全部表单开关。真实请求 reasoning_tokens=0 时仍复现检查误判与修正照抄；末置修正后实际出现眉部卖点证据、移除对比背景水印。同份方案不开推理时 29 秒误报刷头没有白色凝胶；恢复默认推理时 64 秒、2486 reasoning tokens，认可使用场景并识别真正的隐藏品名冲突。最终复用有效风格、重新生成文案及排版后，结构门禁和六个图位真实模型检查全部通过；文案 22 秒、排版 42 秒、检查 69 秒，合计 133 秒不包含已复用的风格阶段，记录见 `.local/christmas-quality-final-3/result.json`，不能当作完整新任务耗时承诺。本地服务已重启并通过健康检查。文字验证未提交图片任务；期间另一次上游连接异常不在本条修复范围。
- Confirmed: 2026-10-28
- Supersedes: None

## New suite plans invent usage steps without a user-designated step reference

- Module: `suiteStudio.js`, `server/services/suiteUsageEvidence.js`, `server/services/suiteOntologyPipelineService.js`, suite style/copy/creative/review agents and `promptSegmentCompiler.js`.
- Trigger: Submit product and ordinary style images; generated usage copy introduces ordered actions and the plan constructs a tutorial with unsupported product-part arrangements.
- Error signature: An unreferenced numbered usage sequence can reach generation; product fidelity text exists but does not define whether steps are authorized.
- Misleading wrapper: A slot marked completed means an image was saved, not that its physical product construction is correct.
- Root cause: Reference images had only style roles, copy could infer a multi-action procedure, usage obligations demanded demonstrations, and review checked copy/layout agreement without a shared explicit step-evidence boundary.
- Fix: Opt in per reference image; validate step asset IDs as a subset of owned request references. Propagate one server-derived evidence policy and image-role mapping through all suite planning stages and execution manifest. Without references use an intact-product display card; reject explicit unsupported numbered/tutorial plans through the existing bounded design-repair gate. Semantic review checks other unsupported actions and part arrangements. Keep identity-photo authority when references are supplied.
- Regression test: `verifySuiteStudio.js` RED/GREEN for missing purpose state, role persistence and checkbox sizing; `verifySuiteDesignFlow.js` RED/GREEN for invalid step asset IDs and lost Job manifest role. Integrated checks cover both evidence modes, no Jobs after unsupported numbered plans even with a permissive reviewer, and non-procedural/negative-clause false positives.
- Verification: `npm.cmd run verify:suite-studio`; `npm.cmd run verify:suite-design-quality`; `npm.cmd run verify:suite-ontology-pipeline`; `npm.cmd run verify:suite-style-contract`; `npm.cmd run verify:suite-pipeline`; `npm.cmd run verify:suite-consistency-gate`; `npm.cmd run verify:prompt-copy-agent`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-optimization-ui`; `git diff --check`.
- Evidence: Working-tree checks on 2026-10-20; `docs/operations/2026-10-20-suite-step-reference-boundary.md`. This repairs planning authorization, not generated-image fidelity certification. Unnumbered procedures still depend on semantic review. Global UI V2 has an unrelated pre-existing Dock SVG-count failure.
- Confirmed: `2026-10-20`
- Supersedes: None

## Suite slots fail with `other side closed` or `fetch failed` during APIMart network interruption

- Module: `server/providers/providerTransport.js`, `server/providers/openaiCompatibleProvider.js`, `server/services/generationRunner.js`, `server/services/generationFailureDiagnostics.js`, `server/services/generationService.js`
- Trigger: APIMart status GET loses its socket, or reference-image multipart upload encounters a temporary network failure.
- Error signature: `task status request failed: other side closed` or bare `fetch failed`, persisted as `failureCategory: unknown`; an accepted provider task may already be completed while the local slot is failed.
- Misleading wrapper: The slot appears to have failed image generation although it failed during upload or status retrieval.
- Root cause: Socket-close code/signature was absent from transport classification, bypassing query retries and accepted-task recovery. Reference upload had no bounded retry and lost transport context. Retrying a locally failed accepted query cleared its upstream ID and could submit generation again.
- Fix: Classify `UND_ERR_SOCKET` / `other side closed` as network errors; reuse existing query recovery. Restore failed legacy network-query tasks by original upstream ID, excluding terminal provider failures/timeouts and fidelity repairs. Retry temporary reference uploads at most three times with fresh multipart bodies, 1s/2s backoff and parent cancellation. Preserve whitelisted stage/code diagnostics in failed slots and audit logs. Do not broaden automatic generation POST retries.
- Regression test: `verifySuiteNetworkRecovery.js` observed RED/GREEN for classification, upload recovery, HTTP 408, response-body interruption and diagnostics; verifies bounded attempts, authentication rejection, cancellation and a single generation submission. `verifyAsyncGeneration.js` observed RED/GREEN for a failed historical query retaining its task ID; existing terminal-timeout and fidelity cases remain passing.
- Verification: `node server/scripts/verifySuiteNetworkRecovery.js`; `npm.cmd run verify:providers`; `npm.cmd run verify:async-generation`; `npm.cmd run verify:generation-state`; `npm.cmd run verify:suite-ontology-pipeline`; changed-file encoding check using `checkEncoding.js`; `git diff --check`.
- Evidence: Local task `task_1792462103534_357633119874`, existing upstream task read returned `completed`, matching proxy timeout log, offline RED/GREEN. After local restart, the authenticated retry preserved the original upstream ID and saved usage_scene as `succeeded` with version `version_1792467699763_e110e26d1842`; three existing successful versions were unchanged. See `docs/operations/2026-10-20-local-suite-network-failure-investigation.md` for historical evidence limits. Loaded locally only; no production deployment.
- Production follow-up: On 2026-10-23, production `f70e75ae` had 20 failed slots at 09:56–10:14 Asia/Shanghai, all `fetch failed` / `unknown`, no retained upstream ID, and 1.1–5.5s durations. Five matching Mihomo APIMart dial timeouts were observed at 10:12–10:14; later container probes also observed fast resets. Direct proxy TCP/authentication and an APIMart TLS probe later passed, establishing intermittency, not permanent recovery. Production lacks upload stage/cause evidence, so individual historical upload failures remain inferred from the code signature.
- Production hotfix: Upload/classification/diagnostic fixes from `333ed4ac01ba75d2e573e99d04c0c8760387b431` shipped in `5573a19c2a8bb575f9a43b188cbb5237dab5169e`, one direct child of the prior production `f70e75ae`, together with the release-readiness repair cataloged above. Accepted-task runner recovery is outside this hotfix. Empty non-JSON HTTP 408 explicitly retains `timeout` classification after a demonstrated RED/GREEN regression. Slot/audit stage/code persistence also has RED/GREEN coverage. Network recovery, 99 async cases, 102 provider cases, 23 generation-state cases, download retry, encoding, production/operations artifacts and independent review passed. The application-only candidate checker passed for `333ed4ac`; for `5573a19c`, Windows shared-ingress fixture validation failed while the byte-identical Linux verifier passed 85 checks, as disclosed before approval. Production release/identity/health checks passed; intermittent network resets remain observed and no paid generation acceptance is claimed.
- Confirmed: `2026-10-23`
- Supersedes: None

## Suite design review returns `Unexpected server error` on an incomplete model response

- Module: `server/services/suiteDesignReview.js`, `server/agents/suiteVisualContext.js`
- Trigger: Submit the new suite wizard and receive `INCOMPLETE_RESPONSE` during pre-generation design review.
- Error signature: `Prompt agent response was incomplete` at `reviewSuiteDesign`; the API returns `INTERNAL_ERROR` with `Unexpected server error`.
- Misleading wrapper: The page reports a generic server failure before image jobs are submitted.
- Root cause: The initial review request ran outside its existing repair block, so transport-level incomplete responses bypassed repair. Chat completion errors also lacked the HTTP status required by the API error middleware. The retained historical event does not establish whether truncation, missing choices, or another finish reason caused the incomplete response.
- Fix: Include the initial review request in the bounded repair flow, retry incomplete responses once, and double the output budget only for an explicit `length` finish reason. Keep all review validation and propagate other request errors without repair. Convert suite Chat incomplete errors to HTTP 503 with readable copy and preserve provider/model/finish-reason diagnostics.
- Regression test: `server/scripts/verifySuiteDesignQuality.js` observed RED for the missing HTTP status, then RED for the escaped review request, then GREEN. Covers real Chat transport length recovery, two-attempt cap, and no authentication retry. `verifySuiteDesignFlow.js` verifies failed reviews queue no image jobs.
- Verification: `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `npm.cmd run verify:suite-studio` (126 cases); `npm.cmd run verify:suite-ontology-pipeline` (129 cases); `npm.cmd run verify:prompt-agent-provider` (79 cases).
- Evidence: Local event `error_1792379409539_4bbd7f97a489` on `2026-10-19`; working-tree regression checks on `2026-10-20`. The current screenshot has not yet been correlated with this event. Local repair only, with no live provider acceptance or production release.
- Confirmed: `2026-10-20`
- Supersedes: None

## Image download failure erases the previously accepted upstream task ID

- Module: `server/services/generationService.js` / `failSlot`
- Trigger: An accepted APIMart task reaches image retrieval, which throws an error without upstream task metadata.
- Error signature: A failed slot retains its download error but loses its previously persisted `upstreamTaskId` and `providerStatus`.
- Misleading wrapper: The UI reports that the image was generated but retrieval failed; the stored job no longer contains the identifier needed to query the original result.
- Root cause: `failSlot` overwrote accepted task metadata with missing fields from the new error diagnostic. The failure audit and error event also omitted those identifiers.
- Fix: When the new diagnostic has no upstream task ID or status, preserve the slot's existing values before persisting the failed slot, audit, and error event. Explicit metadata supplied by the new error still takes precedence.
- Regression test: `server/scripts/verifyAsyncGeneration.js` accepts a task, throws the real download-validation error shape without upstream fields, and checks that the failed slot, audit, and error event retain the original task ID. The test failed before the repair and passed afterward; the existing explicit-upstream-failure contract remains covered.
- Verification: `node server/scripts/verifyAsyncGeneration.js` (100 cases); `node --check server/services/generationService.js`; `git diff --check -- server/services/generationService.js server/scripts/verifyAsyncGeneration.js`.
- Evidence: Local working-tree RED/GREEN on 2026-10-29. This prevents future identifier loss; it does not reconstruct identifiers or result URLs already removed from historical jobs. Historical image recovery remains dependent on the provider's original task records.
- Confirmed: `2026-10-29`
- Supersedes: None

## `generated image download target must resolve only to public IP addresses` on a local Clash Verge network

- Module: Local Clash Verge global merge override and active DNS configuration; `server/providers/openaiCompatibleProvider.js` / `validatePublicDownloadTarget`
- Trigger: Retrieve an APIMart image from `getapib.org` while the workstation proxy resolves that hostname to a Fake-IP in `198.18.0.0/15`.
- Error signature: `generated image download target must resolve only to public IP addresses`; download diagnostics stop in `dns` with zero bytes and no retry.
- Misleading wrapper: `图片已生成，但取回图片时失败，请稍后重试；若持续出现，请联系管理员。`
- Root cause: Local proxy DNS returned a synthetic, non-public destination. The existing public-address validation rejected it before HTTP retrieval. The committed downloader reproduced the same failure independently of the save-all frontend change.
- Fix: Back up local configuration, add only `+.getapib.org` to the persistent global DNS Fake-IP blacklist filter and active configuration, validate and reload Mihomo, then clear local DNS cache. Preserve the application safety checks and all other routing/DNS settings.
- Regression test: The real-system-DNS downloader boundary probe in `docs/operations/2026-10-29-local-generated-image-fake-ip.md` failed before repair and reached the injected HTTP boundary afterward. Existing download retry verification retains non-public-address rejection.
- Verification: Installed Mihomo configuration validation; authenticated loopback reload (HTTP 204); Windows DNS cache clear; real `dns.lookup`; downloader boundary probe; real HTTPS reachability (HTTP 403); `node server/scripts/verifyGeneratedImageDownloadRetry.js`.
- Evidence: Local repair and before/after evidence in `docs/operations/2026-10-29-local-generated-image-fake-ip.md`. Real DNS validation and HTTPS connectivity passed; no new generation or full image transfer acceptance is claimed. An old retained URL returned `AccessDenied`.
- Confirmed: `2026-10-29`
- Supersedes: None

## `generated image download timed out` immediately terminates an otherwise completed generation

- Module: `server/providers/openaiCompatibleProvider.js`, `server/scripts/verifyGeneratedImageDownloadRetry.js`, `server/scripts/verifyProviderContracts.js`
- Trigger: The provider returns an image URL, then fetching that image encounters a temporary timeout, connection/body interruption, or HTTP 408/429/500/502/503/504.
- Error signature: `generated image download timed out`, `generated image download connection failed for host ...`, or `failed to download generated image: ...` followed by a failed generation slot.
- Misleading wrapper: The UI reports generation failure although the failure occurred while retrieving the provider's existing image.
- Root cause: Image retrieval previously executed once outside provider submission/polling recovery. A temporary retrieval failure escaped directly to slot failure. The network/source cause of the historical 2026-10-16 timeouts remains unproven because those records contain neither image hostnames nor transfer-stage timings.
- Fix: Retry only the same image URL at most three times with 1-second/2-second backoff, preserve public-DNS validation and pinning for every attempt/redirect, release response resources, and honor parent cancellation. Reject permanent HTTP, certificate, MIME, size, and SSRF errors without retry. Emit sanitized hostname and DNS/header/body/total timings without signed URLs or resolved addresses.
- Regression test: `server/scripts/verifyGeneratedImageDownloadRetry.js` demonstrates RED/GREEN for temporary connection failure; proves bounded attempts, error classification, interrupted-body/timeout recovery, rebinding rejection, cancellation, diagnostic privacy/timings, and one generation submission despite multiple downloads. Invoked by `verifyProviderContracts.js`.
- Verification: `node server/scripts/verifyGeneratedImageDownloadRetry.js`; `npm.cmd run verify:providers`; `npm.cmd run verify:async-generation`; `npm.cmd run verify:generation-state`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Working-tree RED/GREEN on 2026-10-16; read-only production evidence and limitations in `docs/operations/2026-10-16-generated-image-download-investigation.md`. Local repair only; not deployed.
- Confirmed: `2026-10-16`
- Supersedes: None

## New suite page is blank after starting FRAME with `npm.cmd start`

- Module: `index.html`, `server/index.js`, `suiteStudio.js`, `server/scripts/verifySuiteStudio.js`
- Trigger: Start the full FRAME server, open the new suite-generation Dock entry, or navigate to `/?view=suiteStudio`.
- Error signature: The Dock marks the new suite entry active but the workspace stays empty; `GET /suiteStudio.js` returns HTTP 404 and `window.FrameSuiteStudio` is unavailable.
- Misleading wrapper: No visible error copy; the empty gradient workspace can look like an unfinished UI render.
- Root cause: The new browser module was loaded by `index.html` but was omitted from the explicit frontend asset route in `server/index.js`. The original suite entry had also been repointed and hidden instead of remaining alongside the new module.
- Fix: Serve `/suiteStudio.js` from the full FRAME server, restore the original `promptOptimization` Dock and home entries, and expose `suiteStudio` through separate new entries.
- Regression test: `server/scripts/verifySuiteStudio.js` verifies the server asset boundary and loads the real page to prove the old entry opens `promptOptimizationView` while the new entry opens `suiteStudioView`.
- Verification: `npm.cmd run verify:suite-studio`; `npm.cmd run verify:ui-v2`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:generation-ui`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Working-tree RED/GREEN reproduction on `2026-09-09`.
- Confirmed: `2026-09-09`
- Supersedes: None

## AI 套图提示词分析网络中断后原任务持续显示“正在分析”且无法重试

- Module: `suiteWorkspaceState.js`, `promptOptimizationWorkspace.js`, `productCardUiAdapters.js`, `server/scripts/verifyPromptOptimizationUi.js`
- Trigger: AI 套图提示词分析已经在服务端持久化为 `started` 后，浏览器连接中断或未收到分析响应；用户随后重新打开原任务。
- Error signature: 原 Plan 仍为 `draft` 且最新 Prompt Execution 为 `started`；页面恢复 `activity.planning: true` 并禁用“生成提示词分析”操作。重复请求还可能收到 HTTP 409 `PROMPT_EXECUTION_IN_PROGRESS`，用户只能新建任务重新填写。
- Misleading wrapper: 页面持续显示“正在分析商品与风格，请稍等”，但不会主动重新读取服务端终态，因此看起来像分析仍在正常推进。
- Root cause: 任务读模型会在执行租约内把持久化的 `started` 状态恢复成防重复提交锁，但前端既未轮询原任务，也未在 `pending` 重放分支继续状态协调；同任务旧刷新响应还可能覆盖更新后的终态。
- Fix: 对恢复中的准备/分析执行按任务工作区键轮询任务详情；保留原 `task`、详情、表单和素材快照，服务端成功时恢复结果、失败或租约失效时解锁原操作。使用每任务刷新版本拒绝晚到的旧响应，并保留服务端并发执行保护；更新脚本缓存版本确保浏览器加载修复。
- Regression test: `server/scripts/verifyPromptOptimizationUi.js` 的 `verifyReloadedActiveAnalysisReconcilesWithoutReentry` 覆盖 `started -> started -> failed`、继续轮询、保留原输入并只对原 Plan 调用 `/analyze`；`verifyStaleRecoveryResponseCannotRelockReopenedTask` 覆盖同任务旧响应晚到不能重新锁住任务。两项断言均在修复前 RED、修复后 GREEN。
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:suite-workspace-state`; `npm.cmd run verify:product-card-ui`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:ui-v2`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: `2026-09-09` 工作树 RED/GREEN 回归及只读代码复核。
- Confirmed: `2026-09-09`
- Supersedes: None

## `productVisualIr.uncertainties[0] must use Simplified Chinese` for visible English package text

- Module: `server/agents/visualIrValidator.js`, `server/services/promptCompiler.js`, `server/visualOntology/promptConstraintAdapter.js`
- Trigger: Freeform套图视觉分析或 Prompt 生成返回英文/中英混合的产品观察、不确定性、参考风格描述或已签名视觉规则。
- Error signature: HTTP 400 `VALIDATION_ERROR` with `productVisualIr.<field> must use Simplified Chinese`; deterministic slots could also emit `PROMPT_MANUAL_STYLE_CHINESE_REQUIRED`, and signed visual rules could emit `VISUAL_CONSTRAINT_REVIEW_LOCALIZATION_MISSING`。
- Misleading wrapper: The visible text may quote immutable English package text such as `WATERPROOF` or `HIGH PIGMENT`, but the failure is a generated-language gate rather than a schema, evidence, identity, or Claim failure。
- Root cause: Product/Style Visual IR, deterministic visual-style compilation, and signed-rule review rendering treated Simplified Chinese as a hard validity boundary. This rejected valid English originals and mixed-language visual observations before later identity and product-count gates could run。
- Fix: Remove only the language-only rejection from the套图 visual IR and Prompt compilation path. Preserve non-empty text/schema checks, controlled enums, evidence and asset ownership, signatures, identity fidelity, Claim authorization, copy safety, and unknown-rule rejection. English remains a model-output preference where applicable, not an input rejection condition。
- Regression test: `server/scripts/verifyPromptVisualIr.js` accepts English and mixed-language Product/Style IR descriptions; `server/scripts/verifyPromptVisualAnalyzerProvider.js` confirms no language-only repair call; `server/scripts/verifyPromptCompiler.js` accepts English image-reference style in deterministic slots; `server/scripts/verifyPromptVisualConstraints.js` accepts signed English visual prose while rejecting unknown rules; `server/scripts/verifyPromptOptimization.js` confirms historical English Style IR proceeds without recovery。
- Verification: `node server/scripts/verifyPromptVisualIr.js`; `node server/scripts/verifyPromptVisualAnalyzerProvider.js`; `node server/scripts/verifyPromptCompiler.js`; `node server/scripts/verifyPromptVisualConstraints.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `node server/scripts/verifyPromptAgentProvider.js`
- Evidence: Working-tree RED/GREEN reproduction on `2026-09-07`.
- Confirmed: `2026-09-07`
- Supersedes: None

## `Product identity cannot be established from the supplied assets` for `productCount > 1`

- Module: `server/services/productIdentityIr.js`
- Trigger: Visual analysis identifies multiple observed products or color variants while the supplied reference assets still contain a resolvable canonical identity.
- Error signature: HTTP 400 `VALIDATION_ERROR` with `details.issues: [{ type: "different_products", productCount: 2|3|... }]`.
- Root cause: The identity builder treated the analyzer's count as proof of different product identities, even when the image showed one product family with multiple shades.
- Fix: Temporarily stop deriving a blocking `different_products` issue from numeric `productCount`. Explicit identity-conflict signals, occlusion, and ambiguous asset roles remain blocking.
- Regression test: `server/scripts/verifyPromptVisualIr.js` accepts a three-variant Product Visual IR for identity construction while retaining explicit blocking-issue tests.
- Verification: `node server/scripts/verifyPromptVisualIr.js`; `node server/scripts/verifyPromptAgentProvider.js`; `node server/scripts/verifyPromptOptimization.js`
- Evidence: Working-tree RED/GREEN reproduction on `2026-09-08`.
- Confirmed: `2026-09-08`
- Supersedes: The numeric-count portion of the earlier multiple-product identity gate; explicit conflict signals are unchanged.

## `Product identity analysis must describe exactly one consistent product` for matching multi-variant counts

- Module: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Trigger: Combined identity analysis returns the same non-1 count in both `productVisualIr.productCount` and `visualAnalysis.productCount`, such as three color variants of one product family.
- Error signature: HTTP 400 `VALIDATION_ERROR` at `productIdentityAnalysis.productCount` with `issueType: "identity_conflict"`.
- Root cause: The combined analyzer validator conflated “one consistent product family” with a literal count of one, despite both sub-analyses agreeing on the observed variant count.
- Fix: Require the two product counts to agree, but allow matching counts greater than one. A count mismatch remains a hard identity conflict.
- Regression test: `server/scripts/verifyPromptVisualAnalyzerProvider.js` accepts matching `productCount: 3` values and continues to reject contradictory counts.
- Verification: `node server/scripts/verifyPromptVisualAnalyzerProvider.js`; `node server/scripts/verifyPromptVisualIr.js`; `node server/scripts/verifyPromptOptimization.js`
- Evidence: Working-tree RED/GREEN reproduction on `2026-09-08`.
- Confirmed: `2026-09-08`
- Supersedes: The literal-single-product portion of the identity analysis count gate.

## `hero.composition.productCount is outside the allowed range` after reviewing multiple products

- Module: `server/services/temuSlotSkills.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/agents/creativeIrValidator.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Analyze and review a product identity image containing multiple products, then generate a legacy Creative IR plan containing a `hero` slot.
- Error signature: HTTP 400 `VALIDATION_ERROR` with `hero.composition.productCount is outside the allowed range`; the creative-planning stage records one failed attempt and later compilation and quality stages are skipped.
- Misleading wrapper: The model response looks inconsistent with the static hero schema, but its multi-product count matches the previously analyzed and reviewed product identity.
- Root cause: The planner received verified `productVisualIr.productCount` separately while the hero slot skill, diversity directive, output example, and final validator still enforced the static `1..1` range. The planner policy allowed verified product facts to override diversity guidance, but the server validator did not use the same contextual contract.
- Fix: Resolve a contextual hero slot skill from the validated Product Visual IR. Ordinary hero planning allows `1..verified product count` and removes the fixed count from the diversity directive; an explicit all-products or all-shades slot direction binds the exact verified count. Use the same contextual range in planner context, output example, and final validation, while preserving static rules for non-hero slots.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` proves that a three-product Product Visual IR accepts a two-product hero with a `1..3` range and no hidden diversity pin, while an explicit `展示全部色号` direction produces an exact `3..3` planner contract. Both assertions were observed RED before their respective repairs and GREEN afterward.
- Verification: `node server/scripts/verifyPromptAgentProvider.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyPromptSuiteDiversity.js`
- Evidence: `2026-09-02` PostgreSQL execution `prompt_execution_1788345954793_409433785d9f` plus working-tree RED/GREEN verification.
- Confirmed: `2026-09-02`
- Supersedes: None

Search by the visible message first, then by module, workflow, status code, or symptom. Treat every entry as versioned evidence, not a substitute for reproducing the current failure.

## 商品经营页点击“导入 / 刷新商品数据”后显示 `Unexpected server error`

- Module: `commerceDashboard.js`, `app.js`, `server/scripts/verifyCommerceDashboardUi.js`
- Trigger: 在商品经营页输入至少一个平台 SPU 后点击“导入 / 刷新商品数据”。
- Error signature: `POST /api/commerce/my-spus` 返回 HTTP 400；服务端记录 `Unexpected token '"', ""{\"platfo"... is not valid JSON`，页面状态区显示 `Unexpected server error`。
- Misleading wrapper: 固定采集器已经正常运行，店铺与商品只读接口也正常，但通用错误文案容易把问题误判为采集器、领星登录或 PostgreSQL 故障。
- Root cause: `commerceDashboard.js` 的经营写请求先对 body 调用 `JSON.stringify()`，而全局 `apiRequest()` 会再次序列化所有非 `FormData` body，导致服务端收到 JSON 字符串包裹的 JSON 文本并在 body-parser 边界拒绝请求；商品映射和主图登记存在相同调用错误。
- Fix: 经营看板的保存 SPU、商品映射和主图登记统一向 `apiRequest()` 传递对象 body，由全局请求封装仅序列化一次。
- Regression test: `server/scripts/verifyCommerceDashboardUi.js` 验证经营写请求边界返回对象 body；新增断言在修复前以 `actual 'undefined' !== expected 'function'` RED，修复后与 22 项经营看板检查一起 GREEN。
- Verification: `npm.cmd run verify:commerce`
- Evidence: PostgreSQL 错误事件 `error_1788766080617_03c0836de7d2`、`error_1788766088212_cc803c7e6197`、`error_1788766092563_ecc2ee48a5fe` 及 `2026-09-07` 工作树 RED/GREEN 验证。
- Confirmed: `2026-09-07`
- Supersedes: None

## 商品经营页按回车或清空导入框后已导入数据消失

- Module: `commerceDashboard.js`, `server/scripts/verifyCommerceTrafficDashboardUi.js`
- Trigger: 已导入 SPU 并看到商品经营数据后，在平台 SPU 导入框中按回车、编辑或清空内容。
- Error signature: 商品经营表立即变为空状态并提示“当前日期范围暂无商品数据，请输入 SPU 后导入”，刷新页面后数据重新出现。
- Misleading wrapper: 页面仍可显示“数据刷新成功”，服务端也保留了用户 SPU 和经营指标，因此现象看起来像采集结果时有时无。
- Root cause: `renderProductTable()` 使用导入框的实时文本过滤商品，且导入框的 `input` 事件无条件用空数据重绘表格；临时草稿状态错误地成为持久商品列表的展示来源。
- Fix: 商品表只以服务端加载并在导入后更新的 `savedSpus` 为展示条件；导入框只承担新增输入，页面打开和导入成功后保持空白，输入事件不再清空商品表。
- Regression test: `server/scripts/verifyCommerceTrafficDashboardUi.js` 证明空白导入草稿仍展示持久 SPU，未导入草稿不会提前展示；修复前以 `actual []` 对比两个持久商品 RED，修复后 21 项经营流量看板检查 GREEN。
- Verification: `npm.cmd run verify:commerce`
- Evidence: `2026-09-07` 用户复现截图及工作树 RED/GREEN 验证。
- Confirmed: `2026-09-07`
- Supersedes: None

## 套图第一步只显示 GPT Image 2 / Nano Banana Pro，看不到 TOS

- Module: `index.html`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifyImageModelSelectionUi.js`
- Trigger: 打开套图页面第一步并查找图片生成供应商或 `tos.run` 选项。
- Error signature: 页面中标为“生成模型”的可见控件只有“GPT Image 2”和“Nano Banana Pro”；实际的 `#temuImageModelSelect` 位于带有 `hidden` 属性的 `#temuGenerateBar` 中。
- Misleading wrapper: 可见控件看起来像模型/供应商选择器，容易误判为 3001 端口运行了旧代码或 TOS 模型目录没有加载。
- Root cause: `#temuPromptPipelineVersion` 是传统套图与身份创意之间的流程选择器，却被标为“生成模型”；真正承载 APIMart/TOS 选项的图片模型选择器只在后续隐藏生成栏里渲染。
- Fix: 将流程控件明确标为“生成流程”，把 `#temuImageModelSelect` 移到第一步可见区域并标为“生图模型”，同时从隐藏生成栏移除原位置。
- Regression test: 浏览器断言在修复前明确失败并报告 `TOS provider selector is still inside the hidden generation bar`；`server/scripts/verifyPromptOptimizationUi.js` 增加相同结构断言并经历 RED/GREEN，图片模型 UI 验证器确认 TOS 选项仍由模型目录提供。
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:image-model-selection-ui`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree browser assertion and verifier RED/GREEN evidence on `2026-09-02`.
- Confirmed: `2026-09-02`
- Supersedes: None

## `Copy suggestion adds unsupported numbers` for `三合一` → `3-in-1`

- Module: `server/agents/openaiCompatiblePromptCopyAgent.js`, `server/agents/promptContractRunner.js`, `server/services/promptOptimizationService.js`, `server/scripts/verifyPromptCopyAgent.js`
- Trigger: Analyze a plan whose user-submitted claim contains a localized numeric expression such as `三合一` or `二合一`, and the copy agent returns an editable English candidate such as `3-in-1 Multi-Use Blush Stick` or `2-in-1 Multi-Use Product`.
- Error signature: The `copy_suggestions` stage fails with `VALIDATION_ERROR · Copy suggestion adds unsupported numbers`; the error details report the English digits even though the source claim expresses the same numbers in Chinese.
- Misleading wrapper: The page includes the complete copy-agent JSON response, making all suggestions look invalid even though the first numeric candidate alone aborted validation and every candidate was still awaiting user review.
- Root cause: `validateCopySuggestions()` treated unsupported numbers and regulated/comparative words as fatal contract violations by comparing only ASCII digit and word tokens. Content risk was therefore conflated with structural response validity, despite downstream copy candidates remaining unapproved until the user edits or approves them.
- Fix: Keep schema, cardinality, claim identity, unique ID, English-ASCII, and length validation, but stop rejecting candidate content for added numbers or regulated/comparative words. Retain the model policy against invention and the existing explicit user-approval boundary.
- Regression test: `server/scripts/verifyPromptCopyAgent.js` proves `3-in-1`, `2-in-1`, numeric/comparative, and regulated-language candidates remain available as unapproved review results. The regulated-language assertion and the localized numeric assertion were each observed RED against the former fatal checks and GREEN after their removal.
- Verification: `npm.cmd run verify:prompt-copy-agent`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-brief-claims`; `npm.cmd run verify:prompt-contract-runner`; `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run encoding:check`
- Evidence: Production execution `prompt_execution_1788425545392_e6266594c8e5`, stage `prompt_stage_1788425545392_686811788ca3`, plus observed working-tree RED/GREEN evidence on `2026-09-03`.
- Confirmed: `2026-09-03`
- Supersedes: None

## `Image model tos:gpt-image-2 is not available from apimart` during suite second edit

- Module: `server/services/revisionBatchService.js`, `suiteStudio.js`, `server/scripts/verifyRevisionBatches.js`
- Trigger: Select a suite image generated with the TOS model, enter a second-edit instruction, and submit it.
- Error signature: The second-edit status shows `二次修改失败: Image model tos:gpt-image-2 is not available from apimart`.
- Misleading wrapper: The UI presents this as a generic second-edit failure even though the selected image and prompt are valid.
- Root cause: The revision batch created a new generation job without inheriting the source version's original `modelConfig`, so generation fell back to the APIMart provider while retaining an incompatible TOS model identifier.
- Fix: Resolve the source version's original generation job and inherit its provider/model configuration for non-precision revisions when the caller does not provide an explicit override.
- Regression test: `server/scripts/verifyRevisionBatches.js` mutates an original generated job to `tos:gpt-image-2` and requires the created suite revision job to retain both `provider: "tos"` and `model: "tos:gpt-image-2"`; the assertion failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:revision-batches`; `npm.cmd run verify:suite-studio-v2`; `npm.cmd run verify:suite-studio`; `npm.cmd run verify:ui-v2`; `npm.cmd run verify:single-conversation`; `git diff --check`
- Evidence: Working-tree RED/GREEN reproduction on `2026-09-22`.
- Confirmed: `2026-09-22`
- Supersedes: None

## `onUpdate is not a function` after conversational single-image submission

- Module: `singleConversationWorkspace.js`, `app.js`, `generationLifecycle.js`, `server/scripts/verifySingleConversationContext.js`, `server/scripts/verifyUiV2.js`
- Trigger: Submit the first prompt in the conversational single-image workspace after adding a product image; the generation Job is accepted and polling reads its first detail.
- Error signature: The composer status changes to `onUpdate is not a function` even though the Provider Job may continue and succeed in the background.
- Misleading wrapper: The raw callback exception appears in the generation status area, making the failure look like a model or Provider rejection.
- Root cause: `createFirstTurn` and `createRevision` invoked their injected `pollJob` with only `jobId`, while the `app.js` adapter also accepted only `jobId`; `GenerationLifecycle.pollJob` requires and directly invokes `onUpdate`, so the missing callback failed after paid submission rather than before it.
- Fix: Supply the required progress callback from both conversational controller paths and forward it unchanged through the `app.js` adapter into `GenerationLifecycle.pollJob`; do not weaken the lifecycle contract with optional invocation.
- Regression test: `server/scripts/verifySingleConversationContext.js` requires the injected poller to receive and invoke a function-valued `onUpdate`; `server/scripts/verifyUiV2.js` scopes its adapter assertion to the conversational workspace mount and requires callback forwarding. Both assertions were observed RED before the repair and GREEN afterward.
- Verification: `node server/scripts/verifySingleConversationContext.js`; `node server/scripts/verifyUiV2.js`; `node server/scripts/verifyGenerationUi.js`; `node server/scripts/verifyAsyncGeneration.js`
- Evidence: `2026-09-02` working-tree reproduction plus a completed real APIMart Job whose generated version and asset persisted despite the UI callback failure.
- Confirmed: `2026-09-02`
- Supersedes: None

## Conversational V2/V3 is visibly regenerated instead of staying based on the previous image

- Module: `server/services/revisionBatchService.js`, `server/providers/openaiCompatibleProvider.js`, `server/scripts/verifyRevisionBatches.js`
- Trigger: Generate V1 in the conversational single-image workspace, then submit one or more follow-up modification prompts through `/api/revision-batches` while retaining product and layout references.
- Error signature: The persisted lineage is correct (`V2.parentVersionId = V1`, `V3.parentVersionId = V2`) and the prior output is sent first, but the returned image substantially redesigns the scene instead of changing only the requested details.
- Misleading wrapper: The UI states `已用上一张结果作为修改基准。` even though the Provider prompt describes every uploaded image only as a mandatory visual reference.
- Root cause: `createRevisionBatch` identified the selected generated asset as `sourceImageId` but created a normal `generate` Job without a revision-specific system instruction. `openaiCompatibleProvider.buildPrompt` therefore ordered the source first yet gave it no sole-baseline/edit role, allowing the Provider to treat the request as a fresh multi-reference generation.
- Fix: Persist a non-precision revision system instruction that declares Image 1 the current generated image, sole revision baseline, and only image to edit; require unchanged composition and details to remain as close as possible, and limit all other images to product-identity verification.
- Regression test: `server/scripts/verifyRevisionBatches.js` requires every ordinary revision Job to persist the sole-baseline instruction in addition to its source role and source-first asset order. The assertion was observed RED before the repair and GREEN afterward.
- Verification: `node server/scripts/verifyRevisionBatches.js`; `npm.cmd run verify:providers`; `npm.cmd run verify:async-generation`; `node server/scripts/verifySingleConversationContext.js`; `npm.cmd run verify:ui-v2`
- Evidence: `2026-09-02` working-tree inspection of task `task_1788340665524_11039a3f8d34` showed a valid V1→V2→V3 lineage whose V2 and V3 Jobs both used `operationMode: generate` with `sourceImageId`, while the visible outputs substantially redesigned the image; observed working-tree RED/GREEN verifier evidence.
- Confirmed: `2026-09-02`
- Supersedes: None

## 精修提交显示 `You do not have permission for this action`

- Module: `server/routes/precisionWorkflows.js`, `server/middleware/auth.js`, `precisionWorkspace.js`, `server/scripts/verifyPrecisionHttp.js`
- Trigger: 已登录的 `operator` 或 `reviewer` 在精修对照画布登记原稿并提交严格精修。
- Error signature: `POST /api/precision-items/:itemId/exact-edits` 或其前置的 `POST /api/precision-items/:itemId/source-versions` 返回 HTTP 403、错误码 `FORBIDDEN` 和消息 `You do not have permission for this action`。
- Misleading wrapper: 页面把前置原稿登记失败也显示为整体“精修失败”；即使最终 `exact-edits` 已放开，用户仍可能在真正提交精修前被拦截，容易误判为模型或图片处理失败。
- Root cause: 精修的最终提交和必经的原稿版本登记使用了两套不一致的角色门禁；第一次修复只放开 `exact-edits`，但 `source-versions` 仍只允许 `admin` 和 `designer`，导致 `operator` 在 `resolveLibrarySelections()` 或原稿登记阶段提前返回 403。
- Fix: 让 `exact-edits` 及其 `source-versions` 前置接口一致允许全部已登录角色 `admin`、`operator`、`designer`、`reviewer`，同时保留登录校验和服务层资源归属写权限校验。
- Regression test: `server/scripts/verifyPrecisionHttp.js` 使用真实 HTTP 会话证明 `operator`、`designer`、`reviewer` 均能越过 source-version 与 exact-edit 两个路由门禁，而未登录请求仍返回 `UNAUTHORIZED`；source-version 新断言在修复前以 `operator: 403 !== 404` RED，修改后 51 项 HTTP 检查 GREEN。
- Verification: `npm.cmd run verify:precision-http`; `npm.cmd run verify:precision-domain`; `npm.cmd run verify:precision-ui`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: `2026-09-03` 线上脱敏错误事件及隔离热修复工作树中的 HTTP RED/GREEN 结果。
- Confirmed: `2026-09-03`
- Supersedes: None

## 商品事实输入框同时弹出系统历史和浏览器自动填充记录

- Module: `inputHistory.js`, `promptOptimizationWorkspace.js`, `server/scripts/verifyPromptOptimizationUi.js`
- Trigger: 浏览器曾保存“产品名”等商品事实输入后，再次聚焦由 FRAME 输入历史组件管理的同一字段。
- Error signature: 系统历史下拉和浏览器原生自动完成下拉同时出现并互相遮挡；回归断言中受管字段的 `autocomplete` 实际为 `undefined` 而不是 `off`。
- Misleading wrapper: 两套下拉都显示曾输入过的商品值，看起来像系统重复渲染记录，但其中一套由浏览器原生自动完成生成。
- Root cause: `mountInputHistories` 只挂载 FRAME 自定义历史控件，没有在同一入口关闭受管字段的浏览器自动完成，因此浏览器和系统都成为历史建议的生产者。
- Fix: 输入历史组件挂载每个受管字段时统一设置 `autocomplete="off"`，保留 FRAME 自定义历史的存储、选择和删除行为。
- Regression test: `server/scripts/verifyPromptOptimizationUi.js` 断言受管字段关闭浏览器自动完成；该断言修复前以 `undefined !== 'off'` 失败，修复后与 216 项 Prompt 工作区 UI 检查一起通过。
- Verification: `node server/scripts/verifyPromptOptimizationUi.js`; `npm.cmd run verify:ui-v2`; `npm.cmd run encoding:check`; `git diff --check -- inputHistory.js server/scripts/verifyPromptOptimizationUi.js .agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Evidence: `2026-09-01` 当前工作树中观察到上述 RED/GREEN 结果。
- Confirmed: `2026-09-01`
- Supersedes: None

## Provider/API/browser failure only leaves safe UI copy and cannot be reconstructed later

- Module: `server/services/errorEventService.js`, `server/services/generationService.js`, `server/repositories/storageRepository.js`, `server/repositories/jsonRepository.js`, `server/repositories/postgresRepository.js`, `server/routes/errorEvents.js`, `errorEventReporter.js`, `server/scripts/exportErrorEvents.js`
- Trigger: A Provider generation, server API request, or browser runtime operation fails, then investigation starts after the transient request or browser console is gone.
- Error signature: The user sees localized safe copy, but there is no durable sanitized Provider response preview, response hash and keys, failure fingerprint, or task/job/slot/upstream-task correlation.
- Root cause: API and browser failures had no shared persistence sink, and the storage repositories had no queryable error-event collection or retention policy.
- Fix: Persist structured `errorEvents` with correlated identifiers, sanitized response previews plus SHA-256 metadata, dedicated JSON/PostgreSQL append/list/prune operations, browser/API/generation capture, administrator-only querying, 90-day retention, bounded API-boundary writes, and escaped local Markdown export.
- Regression test: `server/scripts/verifyErrorEvents.js`, `verifyErrorEventRepository.js`, `verifyErrorEventAuthorization.js`, `verifyErrorEventHttp.js`, and `verifyErrorEventExport.js` cover redaction, correlation, retention, storage isolation, authorization, capture, timeout behavior, report filtering, and Markdown injection.
- Verification: `npm.cmd run verify:error-events`; `node server/scripts/verifyAsyncGeneration.js`; `npm.cmd run encoding:check`; `git diff --check`
- Confirmed: `2026-08-23`
- Supersedes: None

**Performance**

## 套图启动超时后，历史六图 Job 被误认为本次启动成功

- Module: `tools/suite-load-test/index.js`, `server/scripts/verifySuiteLoadTest.js`, `docs/operations/frame-suite-load-test.zh-CN.md`
- Trigger: 复用一个以前已经生成过六图 Job 的已确认方案；新的付费 `generate-suite` POST 超时或断开，随后压测工具进入只读启动对账。
- Error signature: 对账返回六个历史 Job 后，工具把超时启动记为 `succeeded`，继续下一轮并再次发送付费 POST；同一组六个旧 Job ID 可以被多次计入成功套图。
- Misleading wrapper: 任务详情确实包含六个与 Plan item 匹配的 Job，且这些 Job 已成功，但它们只能证明历史启动成功，不能证明当前结果不明确的 POST 已被服务端受理。
- Root cause: `reconcileSuiteLaunch` 只按 `promptOptimizationItemId` 选择每个图位最新的 Job，没有在付费 POST 前记录已有 Job ID，因此无法区分历史 Job 与本次启动产生的新 Job。
- Fix: 在每次付费启动前只读记录 task、六个 item 及全部已有 Job ID；结果不明确时仅接受基线中不存在、task/item 映射未变化且每个图位恰好一个的新 Job。基线无法建立或新 Job 无法唯一归属时保持 `ambiguous_launch_outcome` 并停止新增请求。
- Regression test: `server/scripts/verifySuiteLoadTest.js` 预置六个成功的历史 Job，让连续启动请求超时；修复前观察到两次付费启动和两次虚假成功，修复后仅启动一次、成功数为零且结果为 unfinished。
- Verification: `node server/scripts/verifySuiteLoadTest.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: `codex/fix-suite-reliability` 工作树内观察到的 RED/GREEN 证据，日期 `2026-08-30`；未调用任何付费 Provider。
- Confirmed: `2026-08-30`
- Supersedes: None

## 压测存在 unfinished 套图时，完整套图成功率仍显示 `100%`

- Module: `tools/suite-load-test/index.js`, `server/scripts/verifySuiteLoadTest.js`
- Trigger: 压测启动多套生成任务，其中至少一套在 drain 截止时仍为 `unfinished`，其余已结束套图全部成功。
- Error signature: 4 套已启动、3 套成功、1 套 `unfinished` 时，报告的完整套图成功率显示 `100.00%`，而按全部已启动套数计算应为 `75.00%`。
- Misleading wrapper: `suitesStarted` 和 `suitesUnfinished` 计数本身正确，但同一摘要中的 `suiteSuccessRate` 只使用已结束套图作为分母，使报告看起来没有受到未完成任务影响。
- Root cause: `summarize` 将主套图成功率定义为 `succeeded / terminal`，提前排除了全部 `unfinished` 记录，因而把“已知终态中的成功率”误当成了“全部已启动套图的确认成功率”。
- Fix: 将主指标 `suiteSuccessRate` 改为 `succeeded / suitesStarted`，并新增 `suiteTerminalSuccessRate = succeeded / suitesTerminal`；Markdown 分别显示“完整套图确认成功率”和“已结束套图成功率”。
- Regression test: `server/scripts/verifySuiteLoadTest.js` 构造 4 套已启动、3 套成功、1 套未完成的真实汇总路径，断言 JSON 主成功率为 `0.75`、已结束成功率为 `1`，Markdown 分别显示 `75.00%` 和 `100.00%`；该断言修复前得到 `1` 并失败，修复后通过。
- Verification: `node server/scripts/verifySuiteLoadTest.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: `codex/fix-suite-reliability` 工作树内观察到的 RED/GREEN 证据，日期 `2026-08-30`；未调用任何付费 Provider。
- Confirmed: `2026-08-30`
- Supersedes: None

## ECS CPU 周期性升高，两个用户打开任务侧栏后 FRAME 与 PostgreSQL 持续突发

- Module: `workspaceTaskList.js`, `server/routes/tasks.js`, `server/services/taskService.js`, `server/repositories/storageRepository.js`, `server/repositories/postgresRepository.js`
- Trigger: 一个或多个已登录用户保持 FRAME 页面打开，任务侧栏每三秒请求一次 `GET /api/tasks/summaries`；即使没有运行中的任务或页面已隐藏，旧客户端仍持续请求。
- Error signature: 2 vCPU ECS 在无图片构建时的十秒平均 CPU 仍约为 42.3%；`node` 与 PostgreSQL 进程分别约占 31% 和 30% 单核，任务切换及双人并发操作出现卡顿风险。
- Misleading wrapper: 发布期间 Docker 构建也会产生 90%–100% 峰值，但发布结束后的周期性 Node/PostgreSQL 突发来自任务摘要读取，不能全部归因于发布。
- Root cause: `workspaceTaskList` 无条件以三秒固定间隔轮询；`listTaskWorkspaceSummaries` 每次调用通用 `readDatabase()`，让 PostgreSQL 返回并由 Node 还原所有普通集合后才筛选任务。默认 Express ETag 只能在完整响应生成后计算，无法阻止昂贵读取。
- Fix: PostgreSQL 使用 actor-scoped 专用字段级投影：普通用户只读取自己可见的任务及关联生成任务、版本和 slot 状态，管理员读取全局任务及可见 owner 的最小用户字段；相同可见记录集合的轻量行版本指纹先于投影查询执行，命中强 ETag、弱 ETag 或 `If-None-Match: *` 时直接返回 304，并以保留 `Origin` 的 `Vary: Origin, Cookie` 隔离会话缓存；前端仅在运行任务存在时维持三秒轮询，无运行任务时降为三十秒，页面隐藏时取消轮询并在恢复可见时刷新一次。
- Regression test: `server/scripts/verifyPostgresStorage.js` 证明投影排除密码、Prompt 请求、Provider task ID、对象 key 和错误档案，普通用户互不读取或失效对方的摘要版本，管理员仍保留全局视图，且 slot 顺序稳定；`server/scripts/verifyTaskWorkspaceSummaries.js` 禁止摘要服务使用整库读取，验证 actor-scoped ETag、缓存 `Vary` 合并及各种合法验证器在投影前 304 短路；`server/scripts/verifyMultiTaskWorkspaceUi.js` 验证运行、空闲、隐藏、恢复可见和 dispose 的定时器生命周期。上述检查均在修复前观察到预期 RED、修复后转为 GREEN。
- Verification: `npm.cmd run verify:task-workspace-summaries`; `npm.cmd run verify:postgres`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:multi-task-workspace-http`; `npm.cmd run verify:task-sidebar-removal`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run verify:http`; `npm.cmd run encoding:check`; `npm.cmd run verify`（加载本地 `.env` 且为离线测试临时设置 `PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false`）; `git diff --check`
- Evidence: 生产只读采样与 `codex/fix-task-summary-cpu` 工作树内观察到的 RED/GREEN 证据，日期 `2026-08-29`；全量验证未调用付费 Provider。
- Confirmed: `2026-08-29`
- Supersedes: None

## 扩容到 4 vCPU 后打开 FRAME 页面仍约占 69.5%，失效登录页面持续写入 401

- Module: `app.js`, `workspaceTaskList.js`, `server/middleware/auth.js`, `server/services/authService.js`, `server/services/taskService.js`, `server/services/generationAdoptionMetricsService.js`, `server/services/imageModelPreferenceService.js`, `server/repositories/storageRepository.js`, `server/repositories/postgresRepository.js`
- Trigger: 登录会话过期后继续保留任务侧栏页面，或以有效会话首次打开默认工作区页面。
- Error signature: 4 vCPU ECS 上 `frame-app` 为 `147.49%`、`frame-postgres` 为 `125.72%`，折合约 2.73 核并与阿里云 `69.521%` 一致；PostgreSQL 同时出现 4 条 `SELECT collection, data FROM records WHERE collection = ANY($1::text[])`；最近 30 分钟存在 509 条 401，其中 479 条来自 `GET /api/tasks/summaries`。
- Misleading wrapper: ECS 已扩容且内存仍有约 10 GiB 可用，页面也会在错误提示后继续生成，使问题看起来像浏览器残留、内存不足或扩容未生效；实际高占用由失效会话轮询与页面启动整库读取共同产生。
- Root cause: 共享 `apiRequest()` 收到 401 时只显示登录框，没有把认证状态切换为未登录，因此任务列表保留上一次 `hasActiveServerTasks=true` 并继续每三秒轮询和写入客户端错误事件；同时全局 `attachCurrentUser` 通过 `findUserById()` 为每个请求读取完整数据库，首页任务列表、采用率统计和图片模型偏好随后又分别使用通用 `readDatabase()`，把约 12.6 MB 普通快照并发传给 Node 解析。
- Fix: 首次 401 通过幂等会话转换调用 `updateAuthUI(null)`，同步拆除任务列表和工作区 runtime，后续并发 401 不重复转换或打开弹窗；会话附加改为按用户 ID 的单行投影，首页任务列表只读取可见任务及各任务最新 Job，采用率只读取 actor-scoped 统计字段，图片模型偏好复用已附加用户并在缺失时仅查询单个用户。所有投影排除密码、Provider 请求快照、对象 key、审计日志和错误档案。
- Regression test: `server/scripts/verifyMultiTaskWorkspaceUi.js` 证明第一次 401 清空认证 runtime、并发 401 幂等；`server/scripts/verifyStartupReadModels.js` 在禁止通用快照读取时运行真实服务行为，覆盖会话用户、任务列表、采用率和模型偏好；`server/scripts/verifyPostgresStorage.js` 在临时 PostgreSQL 中执行真实投影 SQL，证明用户隔离、最新 Job 语义和敏感字段排除。前两项断言在修复前分别因缺少会话转换和触发整库读取而失败，修复后通过。
- Verification: `npm.cmd run verify:startup-read-models`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:workspace-roots`; `npm.cmd run verify:task-workspace-summaries`; `npm.cmd run verify:generation-adoption-metrics`; `npm.cmd run verify:generation-adoption-counting`; `npm.cmd run verify:image-model-selection`; `npm.cmd run verify:postgres`; `npm.cmd run verify:http`; 临时设置 `PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false` 后执行 `npm.cmd run verify`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: 生产只读采样与 `main` 工作树内观察到的 RED/GREEN 证据，日期 `2026-08-31`；全量验证退出码为 0，Provider 检查报告 `providerCalls: 0`。
- Confirmed: `2026-08-31`
- Supersedes: None（这是前两次 CPU 修复后残余根因的后续条目）

**Git and workspace safety**

## 未合并 WIP 被误判为旧代码并在有效行为迁移前删除

- Module: Git branch integration and cleanup workflow; `main`; `codex/recovered-main-wip-20260821`; `promptOptimizationWorkspace.js`; `suiteWorkspaceState.js`; `workspaceTaskList.js`; `imageModelSelection.js`
- Trigger: A feature branch starts from `main` v1 and continues feature work while direct bug fixes independently advance `main` to v2; later, an operator compares only the two tip trees, sees overlapping or older-looking files, interprets an ambiguous `discard` as permission to delete, and removes the branch before proving every branch behavior is integrated.
- Error signature: The recovered branch remains listed by `git branch --no-merged main`, while expected behaviors such as draft Prompt restoration, startup/activity restoration, background task deletion, model selection, and Prompt-suite error handling are absent or regressed on `main`; the original branch ref has already been deleted.
- Misleading wrapper: Similar filenames and partially overlapping features on `main` make the WIP look obsolete or already merged. A newer `main` file is not proof that all changes from the older-base branch are present, and a plain `git diff branch..main` cannot distinguish branch-only work from independent main-only fixes.
- Root cause: Branch cleanup was decided from tip-to-tip file appearance and an ambiguous user word instead of the common ancestor. The workflow failed to separately inspect `merge-base..branch` and `merge-base..main`, failed to map each branch behavior to a main commit and regression test, and treated branch deletion as ordinary cleanup rather than a destructive action requiring explicit confirmation.
- Fix: Recover the deleted tip as `codex/recovered-main-wip-20260821` at `dc6121c`, preserve it as an insurance ref, then migrate behavior-by-behavior using three-way differences without whole-file overwrite. Before any future branch deletion: record the branch SHA and merge-base; inspect both base-to-tip change sets; map every behavior to main code and a passing regression test; merge and reverify on `main`; ask for explicit deletion confirmation when equivalence was achieved by manual port, squash, or cherry-pick; use `git branch -d` by default and stop rather than force with `-D` when ancestry is unproven. Never interpret `discard`, “先不处理”, or similar wording as permission to delete a branch without naming the exact ref and consequence.
- Regression test: `server/scripts/verifySuiteWorkspaceState.js`, `verifyMultiTaskWorkspaceUi.js`, `verifyPromptOptimization.js`, `verifyPromptOptimizationUi.js`, `verifyPromptSuiteGeneration.js`, and `verifyImageModelSelectionUi.js` cover the recovered workspace, deletion, Prompt, and model behaviors that the premature cleanup had failed to prove present.
- Verification: `node server/scripts/verifySuiteWorkspaceState.js`; `node server/scripts/verifyMultiTaskWorkspaceUi.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyPromptOptimizationUi.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `node server/scripts/verifyImageModelSelectionUi.js`; `git diff --check`; `git branch --no-merged main --list codex/recovered-main-wip-20260821`
- Evidence: Original recovered tip `dc6121c`; behavior recovery commit `cb03e53`; merge commit `dd5d770`; model-loader repair `e1f851b`; suite pipeline mapping repair `1d7c114`; observed RED/GREEN verifier evidence during the recovery on `2026-08-24`.
- Confirmed: `2026-08-24`
- Supersedes: None

**Prompt analysis**

## `Visual analyzer provider is unavailable` after submitting a curated suite template

- Module: `promptOptimizationWorkspace.js`, `productCardUiAdapters.js`, `server/services/promptOptimizationService.js`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifyProductCardUi.js`, `server/scripts/verifyPromptOptimization.js`
- Trigger: Select `套图模板规划`, prepare an editable curated suite brief, retain product reference images for later generation, then click `智能生成套图 Prompt` while the visual analyzer role is unavailable.
- Error signature: The UI says `正在上传素材并分析商品与风格…`, calls `POST /api/prompt-optimizations/:id/analyze`, and surfaces `Visual analyzer provider is unavailable` instead of producing different slot copy and Prompts from the template brief.
- Misleading wrapper: The failure suggests that visual product analysis is required, although the curated path is a text-planning workflow whose selected product images only need to remain attached as generation references.
- Root cause: The curated-template feature isolated its form fields and slot count but did not propagate its execution mode across workspace, preparation adapter, and Plan persistence. Every newly created Plan therefore remained `draft`, and the shared adapter unconditionally entered the legacy visual-analysis endpoint; merely skipping that request also left identity planning and Prompt compilation without a product reference signal.
- Fix: Persist `creativeInputMode=curated_template`; create those Plans directly in `analyzed` state with deterministic text Style IR and a whole-image product-reference anchor derived only from the user's explicit product-image selection; do not create visual observations or analyzer executions; skip `/analyze` and continue through review plus text planning. Keep `freeform` on the existing analysis path and show mode-accurate progress copy.
- Regression test: `server/scripts/verifyPromptOptimizationUi.js` proves the selected mode reaches preparation; `server/scripts/verifyProductCardUi.js` proves the curated request makes no `/analyze` call; `server/scripts/verifyPromptOptimization.js` proves no visual execution or invented observation is recorded and the Plan proceeds to generated slot items. These checks failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:product-card-ui`; `npm.cmd run verify:prompt-identity-planning`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED/GREEN evidence on `2026-08-26`, including the original Provider error, missing mode propagation, an attempted direct Plan blocked by missing product planning signal, and the final direct text-planning path.
- Confirmed: `2026-08-26`
- Supersedes: None

## 套图模板草稿为空，提交后显示 `Unexpected server error`

- Module: `index.html`, `suiteBriefTemplates.js`, `server/index.js`, `server/scripts/verifyHttpApi.js`
- Trigger: 打开 Prompt 优化工作台，选择 `套图模板规划`，填写市场、图片数、色号或可变细节后更新模板草稿并提交。
- Error signature: 页面静态下拉框正常显示，但模板草稿仍为空；`GET /suiteBriefTemplates.js` 返回 HTTP 404，后续提交可能退回自由描述/视觉分析路径并最终显示 `Unexpected server error`。
- Misleading wrapper: 静态 HTML 让模板功能看起来已经加载；最终 500 文案又隐藏了最早发生的前端运行时 404。
- Root cause: `index.html` 引用了 `suiteBriefTemplates.js`，但服务端显式前端资源白名单没有注册该路径。浏览器因此没有 `FrameSuiteBriefTemplates`，可选调用静默跳过模板草稿生成、模板模式读取和 `creativeInputMode=curated_template` 传递。
- Fix: 将现有 `suiteBriefTemplates.js` 加入服务端前端 JavaScript 白名单，不改变模板内容或其他静态资源策略。
- Regression test: `server/scripts/verifyHttpApi.js` 通过真实 HTTP 请求要求模板运行时返回成功、JavaScript Content-Type 且包含浏览器导出；该检查修复前在 `Root entry should serve the curated suite template runtime` 失败，修复后随 49 个 HTTP 用例通过。
- Verification: `npm.cmd run verify:http`; `npm.cmd run verify:suite-brief-templates`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:product-card-ui`; `npm.cmd run verify:prompt-identity-planning`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED/GREEN HTTP evidence on `2026-08-27`.
- Confirmed: `2026-08-27`
- Supersedes: None

## `styleIr.composition.layoutFamily must be a non-empty string` after submitting a curated suite template

- Module: `suiteBriefTemplates.js`, `server/services/promptOptimizationService.js`, `server/agents/visualIrValidator.js`, `server/scripts/verifyPromptOptimization.js`
- Trigger: 选择套图模板并提交超过 300 字的真实概括提示词，例如“马卡龙挂件透明唇油”在 3 张、2 色号时生成 388 字模板。
- Error signature: 创建直达模板 Plan 时返回 HTTP 400 `VALIDATION_ERROR`，消息为 `styleIr.composition.layoutFamily must be a non-empty string`，详情包含 `maxLength: 300`。
- Misleading wrapper: 文案声称字段为空，实际值非空但超过 300 字；模板编辑区允许 1000 字，因此用户无法从界面预判该结构字段上限。
- Root cause: 直达模板路径将完整 `userDirection` 同时写入 Plan 的全局模板要求和 Style IR 的 `composition.layoutFamily`。前者允许 1000 字，后者只允许 300 字，真实模板跨越边界后在 Plan 创建阶段失败。
- Fix: 完整模板继续原样保存在 `plan.userDirection` 并作为规划强约束；Style IR 的布局字段改用短结构标签 `模板驱动的差异化商业构图`，不再复制模板正文。
- Regression test: `server/scripts/verifyPromptOptimization.js` 使用真实模板生成器构造 388 字输入，要求完整模板无损保留、Style IR 使用短布局标签并能继续完成规划；该用例修复前复现相同校验错误，修复后通过。
- Verification: `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:suite-brief-templates`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:prompt-identity-planning`; `npm.cmd run verify:http`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED/GREEN evidence on `2026-08-27`.
- Confirmed: `2026-08-27`
- Supersedes: None

## `PROMPT_PREPARATION_IDEMPOTENCY_CONFLICT` when retrying a failed restored suite task

- Module: `promptOptimizationWorkspace.js`, `suiteWorkspaceState.js`, `productCardUiAdapters.js`, `server/services/promptExecutionLease.js`, `server/services/promptOptimizationService.js`, `server/services/taskService.js`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifySuiteWorkspaceState.js`
- Trigger: Reopen an owned server task with an existing Prompt Plan at any persisted checkpoint, return to the facts stage, then click `智能生成套图 Prompt` to continue.
- Error signature: `POST /api/prompt-optimizations` returns HTTP `409` because the restored task reuses its original preparation key with a different reconstructed fingerprint; the existing Plan, task, and assets are still present.
- Misleading wrapper: The conflict suggests a duplicate submission, although the user is continuing the same Plan and the browser cannot reconstruct hidden facts such as the original `skuFacts` exactly after reload.
- Root cause: Resume dispatch recognized only the special case `draft` plus a failed execution. Restored `analyzed`, `reviewed`, `planned`, and `confirmed` Plans fell through to the new-preparation orchestration, which rebuilt facts/assets and attempted to create a Plan with the old preparation identity. Identity planning also persists its active lease in `plan.identityPlanning`, outside the legacy `promptExecutions` list, so the restored UI did not disable duplicate actions for that pipeline.
- Fix: Dispatch restored server tasks by the persisted Plan checkpoint: resume `draft` through `/analyze`, resume `reviewed` through `/generate`, and restore `analyzed`, `planned`, or `confirmed` checkpoints in place without replaying preparation. Return the exact server-owned `identityPlanningLeaseMs` with Plan/task reads, classify identity claims with that value, block active work at the button and function boundary, and renew an expired identity claim through `/direction` before resuming `/generate`. Keep the server fingerprint conflict intact and never recreate or re-upload the existing task, Plan, or assets.
- Regression test: `verifyFailedDraftPlanRetriesAnalysisInPlace`, `verifyReviewedPlanResumeRetriesPlanningInPlace`, `verifyConfirmedPlanResumeSkipsPlanCreation`, `verifyActiveReviewedPlanCannotSubmitAgain`, and `verifyExpiredIdentityPlanningClaimResumesThroughDirection` in `server/scripts/verifyPromptOptimizationUi.js` prove stage-local continuation, zero preparation-orchestrator calls, retained assets/items, no requests for a completed checkpoint, no duplicate request while identity planning is active, and safe renewal of an expired identity claim.
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:suite-workspace-state`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run verify:product-card-ui`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Local task `task_1787293465837_ccf399a052aa` retained confirmed Plan `prompt_plan_1787293483195_1cc19dff53b9`, four Prompt items, four historical failed planning executions, and a later successful execution; the UI emitted the 409 before the repair. The confirmed-checkpoint verifier failed with one preparation call before the repair and passed afterward on `2026-08-28`.
- Confirmed: `2026-08-28`
- Supersedes: None

## Returning to facts after a completed suite restores the old Prompt instead of analyzing edited information

- Module: `promptOptimizationWorkspace.js`, `suiteWorkspaceState.js`, `server/services/suiteTaskCopyService.js`, `server/routes/tasks.js`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifySuiteTaskCopy.js`, `server/scripts/verifySuiteTaskCopyHttp.js`
- Trigger: Open an owned suite task with an existing Prompt Plan, return to the facts stage, edit product facts, direction, slots, or source assets, then click the Plan creation action again.
- Error signature: The workspace immediately returns to the old Prompt checkpoint, makes no task-copy or Plan-creation request, and discards the edited facts from the execution path.
- Misleading wrapper: The facts form remains editable and the action looks like a new analysis submission, while persisted-checkpoint dispatch treats every server task with a Plan as an unchanged resume.
- Root cause: Stage navigation changed only the visible panel. `createPromptOptimizationPlan()` selected its `existingServerPlan` resume branch solely from the server-task identity and Plan status, without comparing the current facts, direction, slots, or assets with the restored snapshot.
- Fix: Compare normalized current preparation inputs with the restored server snapshot. Resume the existing checkpoint when they are unchanged; when they differ, idempotently copy the owned suite task and its source assets, activate the fresh task, preserve the source task and Plan, bind the edited form to a fresh submission identity, and run normal analysis/Plan creation on the copy. Restore curated-template mode and its saved direction so an unchanged curated task does not fork accidentally, and release a completed fork key so later edits can create another task.
- Regression test: `verifyEditedServerTaskForksNewAnalysis` in `server/scripts/verifyPromptOptimizationUi.js` failed with zero copy requests before the repair and now proves separate source/target Plans, edited input propagation, copied-task identity, source preservation, and fork-key release. `verifyUnchangedCuratedServerTaskResumesWithoutFork` protects unchanged checkpoint continuation. The suite-copy service and HTTP verifiers prove owner authorization, independent assets, idempotency, and retained administrator copy behavior.
- Verification: `node server/scripts/verifyPromptOptimizationUi.js`; `node server/scripts/verifySuiteWorkspaceState.js`; `node server/scripts/verifySuiteTaskCopy.js`; `npm.cmd run verify:suite-task-copy-http`; `npm.cmd run verify:workspace-ui`; `npm.cmd run verify:product-card-ui`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED with expected `POST /api/tasks/task_fork_source/copies` but actual request list `[]`, followed by focused GREEN on `2026-08-31`; no Provider request was made.
- Confirmed: `2026-08-31`
- Supersedes: None

## `SUITE_TASK_COPY_CONFLICT` after creating and retrying a new suite task

- Module: `promptOptimizationWorkspace.js`, `productCardUiAdapters.js`, `server/services/assetService.js`, `server/services/suiteTaskCopyService.js`, `server/scripts/verifyPromptOptimizationUi.js`
- Trigger: Create a new suite task from a local draft with product or style files, let the upload and Plan preparation complete, then click the Plan action again without changing the facts; the same false-positive path also persisted across later retries.
- Error signature: `POST /api/tasks/:id/copies` returns HTTP `409` with `SUITE_TASK_COPY_CONFLICT` and `The source task changed before it could be copied`, often repeated for the same newly-created task.
- Misleading wrapper: The message describes a source-task copy conflict even though the user created a new task and did not request or edit an older task.
- Root cause: Draft promotion changed the active workspace identity to `server-task` while successful upload left the already-consumed local files in `localFilesByInput` and the snapshot attachments. `serverTaskInputsChanged()` therefore classified an unchanged retry as an edited server task and called the copy endpoint. The retained task object still carried its creation-time `updatedAt`, while task-owned asset and generation writes advanced the authoritative server `updatedAt`, so `copySuiteTask()` correctly rejected the unintended copy as stale. Because the consumed local-file marker remained present, later user retries repeated the same false branch.
- Fix: Clear the native file inputs, local file collections, previews, and snapshot attachments after task asset preparation succeeds, so an unchanged new-task retry resumes its existing Plan instead of copying. Preserve the intended edit-and-fork behavior for genuinely changed server tasks, but refresh the source task immediately before the fork and submit its latest `updatedAt`; the server lock still rejects a change that races between that refresh and the copy mutation.
- Regression test: `verifyNewTaskUploadRetryDoesNotFork` in `server/scripts/verifyPromptOptimizationUi.js` reproduces local-draft promotion with an uploaded file and proves that the unchanged second action makes zero copy requests and retains zero consumed attachments. `verifyEditedServerTaskForksNewAnalysis` proves that a genuine restored-task edit reads the latest task before copying, uses the refreshed version, preserves the source Plan, and analyzes the copied task.
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:suite-workspace-state`; `npm.cmd run verify:suite-task-copy`; `npm.cmd run verify:suite-task-copy-http`; `npm.cmd run verify:product-card-ui`; `npm.cmd run verify:workspace-ui`; `npm.cmd run encoding:check`; `git diff --check -- promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js .agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Evidence: Production task `task_1788226178381_4c0eaa8ef90b` was created without any source-task field, accumulated task-owned asset writes, created zero copies, and nevertheless emitted repeated `POST /api/tasks/:id/copies` conflicts. The new-task verifier failed before the repair with an unexpected copy request carrying the creation-time version, while the refreshed-fork verifier failed with no source refresh; both passed after the producer-side repair on `2026-09-01`. No Provider request was made by the regression checks.
- Confirmed: `2026-09-01`
- Supersedes: None

## `VALIDATION_ERROR: comparison.creativeDirection must use Simplified Chinese` with `paired_comparison`

- Module: `server/services/promptReviewLocalization.js`, `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: The Prompt planner copies a registered structural enum token such as `paired_comparison` into `objective`, `creativeDirection`, or `graphicMotifs` while keeping the structured enum field valid.
- Error signature: Creative planning returns HTTP `400` with `VALIDATION_ERROR` for an artist-facing field that is otherwise Simplified Chinese, for example `采用 paired_comparison 构图，产品均匀分布`; one language-repair attempt can repeat the same failure.
- Misleading wrapper: The message makes the whole sentence look untranslated, but only a machine enum token leaked into artist-facing prose.
- Root cause: Planner and repair policies required Simplified Chinese artist text while also instructing the model to preserve every enum token exactly; validation ran before registered review-label localization.
- Fix: Preserve enum tokens only in structured enum fields, deterministically replace registered tokens in the three artist-facing fields with their existing Chinese review labels before language validation, and continue rejecting unrelated English and preserving evidence-backed originals.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` verifies `paired_comparison` becomes `成对对比` in all three artist-facing fields, while existing unrelated-English rejection and verified-original cases remain green.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production creative-planning execution `prompt_execution_1787647420572_1a53492161c6` reported the exact comparison-field validation failure; local RED/GREEN reproduction confirmed the token boundary on `2026-08-25`.
- Confirmed: `2026-08-25`
- Supersedes: None

## `suite_slot_01.objective must use Simplified Chinese` for Chinese-readable Qwen output containing English names

- Module: `server/services/promptReviewLocalization.js`, `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/services/promptCompiler.js`, `server/services/promptExecutionPackage.js`, `server/services/promptOptimizationService.js`
- Trigger: Qwen returns an artist-facing `objective`, `creativeDirection`, graphic motif, or prop description whose visual instructions are in Chinese but which also preserves an English brand, product name, package text, SKU, style name, or visual term, such as `突出轻狂色管身与 ASMR VELVET MATTE SILK LIP TINT 标识`.
- Error signature: Creative planning returns HTTP `400`, code `VALIDATION_ERROR`, and `<slot>.objective must use Simplified Chinese`; the bounded Provider repair can repeat the same readable mixed-language value and fail again.
- Misleading wrapper: The message says the field must use Simplified Chinese even though the field already contains substantial Chinese guidance and the remaining English is readable identity or visual terminology.
- Root cause: The artist-facing language gate enforced English purity instead of Chinese readability: after reconstructing and removing authorized originals, any remaining two-letter Latin token failed the entire field. This conflated language presentation with fact, copy, and provenance authorization, so every new English name or term created another false-positive boundary.
- Fix: Give artist-facing Creative IR a dedicated readability gate: `objective` and `creativeDirection` require at least four Chinese characters, while short motif and prop labels require at least two; English names and terms no longer cause a language failure. Keep English-only or token-Chinese output repairable and keep strict generated-description checks for visual analysis. Do not infer advertising-copy provenance from free-form artist prose: actual rendered copy remains selected only by validated `copy.approvedCopyId`, `copy.claimRefs`, and `copy.factRefs`. The runtime `【画面文字硬约束】` explicitly declares artist prose non-renderable as added text and permits added advertising text only from the structured copy instruction. The final compiled review Prompt verifies Chinese presence instead of reconstructing an English allowlist.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` reproduces the production `ASMR VELVET MATTE SILK LIP TINT` objective and requires one successful Qwen attempt without source reconstruction; covers the exact 3/4-character objective/direction and 1/2-character motif/prop boundaries; keeps pure-English and insufficient-Chinese fields failing or repairable; accepts arbitrary English names, visual terms, and copy-like wording in Chinese-readable artist prose without a repair loop while the initial Qwen policy still requires actual advertising-copy selection through `copy.approvedCopyId` and `copy.claimRefs`. Direct tests retain selected approved-copy and selected verified-claim validation. `server/scripts/verifyPromptCompiler.js` proves copy-like artist prose cannot replace the `englishAdCopy` selected by `approvedCopyId`, and that the runtime hard constraint marks artist prose non-renderable; it also preserves English visual terminology inside a Chinese review Prompt and continues rejecting an English-only Prompt. `server/scripts/verifyPromptOptimization.js` compiles the persisted legacy generation job through the actual GPT Image request compiler and requires the submitted Provider prompt—not only `userPrompt`—to contain both the hard boundary and exact structured English copy.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-compiler`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production screenshot captured Qwen's Chinese-readable `suite_slot_01.objective` failing on `ASMR VELVET MATTE SILK LIP TINT`; the exact objective failed twice before the readability repair and passed in one Provider attempt afterward. Repeated substring, punctuation, label, and visual-term probes demonstrated that free-text copy inference alternately bypassed or overblocked, so it was removed from Classic artist fields. The copy-like artist-prose Provider case failed before that removal and passed afterward; the runtime boundary check failed before the hard constraint and passed afterward in isolated worktree `codex/fix-chinese-readability-gate` on `2026-08-29`.
- Confirmed: `2026-08-29`
- Supersedes: `VALIDATION_ERROR` / `Generated review Prompt contains unexplained English` for authorized user or product originals

## `VALIDATION_ERROR` / `Generated review Prompt contains unexplained English` for authorized user or product originals

- Status: Superseded by `suite_slot_01.objective must use Simplified Chinese` for Chinese-readable Qwen output containing English names.

- Module: `server/services/promptReviewLocalization.js`, `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/services/promptCompiler.js`
- Trigger: Replan or compile Prompts containing an English or mixed-language value that came from suite `visualStyle`, per-slot `userDirection`, an exact product fact such as product name/brand/SKU/package text, the current slot's selected `approvedCopyId`, or verified visual identity. In the user-input variant, Qwen quotes only a bounded phrase such as `Clean Girl` from a longer mixed-language suite visual style; in the product-name variant, it can emit a unique shortened fragment such as `Velvet Lip Gloss` for registered `Velvet Lip Gloss - Pre-merge Preview`.
- Error signature: creative planning or deterministic compilation fails with HTTP `400`, code `VALIDATION_ERROR`, and either `<slot>.<field> must use Simplified Chinese` or `Generated review Prompt contains unexplained English`, even though the Latin text has an authorized source.
- Misleading wrapper: The same text may pass when it happens to be Chinese or exactly matches a previously added local exception, making the failure appear to be random Qwen copying instead of inconsistent source attribution across validation boundaries.
- Root cause: Language gates originally validated whole assembled fields without a shared source model. The first source-aware repair authorized only a complete per-slot `userDirection`; it omitted suite-level `visualStyle` at Creative IR and service boundaries and only conditionally authorized it during compilation. Qwen's legitimate quotation of a smaller visual-style phrase therefore lost its provenance and was classified as AI-authored English. The three validation boundaries reconstructed their allowlists independently, allowing one path to pass while another rejected the same text.
- Fix: Build server-owned source records containing `sourceType`, `sourceId`, and the exact `value`, including `user_visual_style/suite_visual_style` for every slot and `user_direction/<slotInstanceId>` where present. At each language gate, derive only maximal, non-overlapping, exact-case and boundary-preserving Latin fragments that actually occur in the candidate field, avoiding a precomputed or downstream quadratic allowlist. Facts, selected approved copy, approved claims, and verified visual identity retain their stricter authorization rules. Pass the same per-slot source records through Provider validation and service revalidation, and derive final compiler authorization from the same helper without guessing from Style IR type. Preserve `Clean Girl`, and continue rejecting longer words such as `Clean Girls` and unrelated AI-authored English.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` reproduces `suite_slot_01.objective must use Simplified Chinese` when Qwen quotes `Clean Girl` from a longer mixed-language suite `visualStyle`, proves the source record retains its type, suite identity, exact value and derived fragment, checks the longer-word boundary, and requires an exact 80-word source to produce one maximal fragment instead of 3,240 overlaps. `server/scripts/verifyPromptOptimization.js` carries the same partial quotation through Plan creation, Provider validation, service revalidation, compilation, and persistence while the slot direction itself remains Chinese. Both language checks and the performance-shape check failed before their repairs and passed afterward; existing unrelated-English, product-original, approved-copy, enum-localization, and mutation-safety cases remain green.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-compiler`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Local Plan `prompt_plan_1787879815024_f91ca709b4cb`, execution `prompt_execution_1787880503778_ff948f2744c1`, and stage `prompt_stage_1787880503778_1807f67c3213` recorded the compiler symptom; the corrected `visualStyle`-based `Clean Girl` Provider test failed twice with `suite_slot_01.objective must use Simplified Chinese`, then the full Plan test failed at `prompt_compilation` with unexplained English. Both passed after the structured source repair in isolated worktree `codex/fix-user-original-provenance` on `2026-08-28`.
- Confirmed: `2026-08-28`
- Supersedes: `VALIDATION_ERROR: core_selling_point.objective must use Simplified Chinese` with a registered product name

## `VALIDATION_ERROR: Review Prompt contains ambiguous repeated English ad copy` when copy equals a repeated product fact

- Module: `server/services/promptExecutionPackage.js`, `server/scripts/verifyPromptCompiler.js`
- Trigger: Start single-image or suite generation when the selected English ad copy is also a legitimate repeated product value, such as the SKU/color label `Coral` appearing in product name, SKU, verified facts, and sales direction.
- Error signature: Generation fails deterministically with HTTP `400`, code `VALIDATION_ERROR`, and message `Review Prompt contains ambiguous repeated English ad copy` before any image Provider request.
- Misleading wrapper: Repeated occurrences look like duplicated advertising copy, but they are source-qualified product facts that must remain available to the image model.
- Root cause: Runtime assembly counted every literal substring equal to `englishAdCopy` across the complete Review Prompt and treated any count above one as duplicate ad-copy placement, without distinguishing product-fact lines from dedicated advertising-copy lines.
- Fix: Detect ambiguity only when the complete selected copy is repeated as standalone copy text or under a dedicated advertising-copy label; retain the existing instruction path when the same literal occurs in product facts, without appending another literal copy.
- Regression test: `server/scripts/verifyPromptCompiler.js` reproduces four legitimate `Coral` product-fact occurrences and requires generation assembly to preserve them without error or another literal, while the existing two-standalone-copy case remains rejected with the exact dedicated occurrence count.
- Verification: `node server/scripts/verifyPromptCompiler.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyHttpApi.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Local persisted Plan `prompt_plan_1787879815024_f91ca709b4cb` contained 13 legitimate `Coral` occurrences for `suite_slot_02`; focused RED reproduced `details.occurrences: 4`, GREEN passed after source-qualified counting, and all listed verifiers passed on `2026-08-28`.
- Confirmed: `2026-08-28`
- Supersedes: None

## `VALIDATION_ERROR: core_selling_point.objective must use Simplified Chinese` with a registered product name

- Module: `server/services/promptReviewLocalization.js`, `server/agents/creativeIrValidator.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Replan detailed Prompts when the planner writes otherwise Chinese artist-facing text containing a composite display name assembled from registered brand, a contiguous portion of the registered product name, and a registered SKU label, for example `FRAME Velvet Lip Gloss (Coral)`.
- Error signature: Creative planning returns HTTP `400` with `VALIDATION_ERROR` and `core_selling_point.objective must use Simplified Chinese`; the bounded language-repair attempt repeats the same registered product wording and fails again.
- Misleading wrapper: The response preview looks Chinese and the visible English is legitimate product identity, but the validator reports the whole field as untranslated.
- Root cause: The language scrubber allowed only complete exact fact strings. It removed the separately registered brand and SKU label, but could not recognize `Velvet Lip Gloss` as a contiguous portion of the exact registered value `Velvet Lip Gloss - Pre-merge Preview`, so the remaining product-name text was treated as unexplained English.
- Fix: After removing complete registered originals, allow only multi-word Latin phrases whose normalized word sequence is contiguous within a registered original; continue rejecting unrelated English and non-contiguous recombinations.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` reproduces the production composite `FRAME Velvet Lip Gloss (Coral)` in Chinese objective text and proves it passes, while the existing unrelated-English rejection remains green.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production Plan `prompt_plan_1787708228493_2b60a43a2d40`, execution `prompt_execution_1787730891295_d46c883b46d5`, and stage `prompt_stage_1787730891295_151a79565f55` recorded the same objective failure on both Provider attempts; observed focused RED/GREEN verifier evidence on `2026-08-26`.
- Confirmed: `2026-08-26`
- Supersedes: None
- Superseded by: `VALIDATION_ERROR · Generated review Prompt contains unexplained English` after successful creative planning

## `Copy suggestion must be English-only ASCII text` during Prompt analysis

- Module: `server/agents/openaiCompatiblePromptCopyAgent.js`, `server/agents/promptContractRunner.js`, `server/scripts/verifyPromptCopyAgent.js`
- Trigger: Analyze a Prompt optimization plan when the copy model returns otherwise valid JSON whose suggestion text contains non-ASCII characters or no English letters.
- Error signature: The `copy_suggestions` stage returns HTTP `400`, code `VALIDATION_ERROR`, and message `Copy suggestion must be English-only ASCII text`; the recorded attempt has no validation issues and no repair request is made.
- Misleading wrapper: The message describes the invalid model output correctly, but exposing it as a local system error suggests the user must rewrite input even though the existing contract runner can make one bounded repair request.
- Root cause: `validateCopySuggestions()` rejected non-English text without field-level issues or `repairable: true`, so `runPromptContract()` could not route the language violation through its existing repair attempt.
- Fix: Mark the suggestion text as a repairable `language` issue and instruct the bounded repair request to rewrite only the listed text as short English-only ASCII copy while preserving IDs, order, and source-claim meaning.
- Regression test: `server/scripts/verifyPromptCopyAgent.js` sends Chinese suggestion text on the first Provider response, verifies one language repair request, and requires the second response to return ASCII-only English copy; the test failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:prompt-copy-agent`; `npm.cmd run verify:prompt-contract-runner`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run encoding:check`
- Evidence: Observed RED (`Copy suggestion must be English-only ASCII text` with one attempt and empty `validationIssues`) and GREEN (23 prompt-copy cases) working-tree evidence on `2026-08-26`.
- Confirmed: `2026-08-26`
- Supersedes: None

## `Copy suggestion must be English-only ASCII text` after repair repeats an exact numeric claim

- Module: `server/agents/openaiCompatiblePromptCopyAgent.js`, `server/scripts/verifyPromptCopyAgent.js`
- Trigger: Analyze a Prompt optimization plan whose registered source claim is entirely numeric ASCII text, such as the user-submitted selling point `11`, and the copy model preserves that exact source on both the initial and bounded repair responses.
- Error signature: The `copy_suggestions` stage returns HTTP `400`, code `VALIDATION_ERROR`, and message `Copy suggestion must be English-only ASCII text`; both recorded attempts contain the exact numeric source and the second attempt is marked `repairAttempt: true`.
- Misleading wrapper: The message implies that the model ignored an English-language repair, but converting `11` to an English phrase would alter an exact source while keeping `11` violates the validator's separate letter requirement.
- Root cause: `validateCopySuggestions()` required every suggestion to contain an ASCII letter without considering the registered claim source, while the model policy and repair policy prohibited inventing or changing source meaning. A numeric-only source therefore made the two contracts mutually unsatisfiable.
- Fix: Permit letterless ASCII copy only when it exactly equals the registered source and that source contains a digit; keep rejecting non-ASCII text, punctuation-only text, and any changed numeric value.
- Regression test: `server/scripts/verifyPromptCopyAgent.js` accepts exact source `11` for claim `11` and rejects `12` for the same claim; the exact-source assertion failed before the repair and the focused verifier passed afterward.
- Verification: `node server/scripts/verifyPromptCopyAgent.js`; `node server/scripts/verifyPromptContractRunner.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyHttpApi.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Plan `prompt_plan_1787891481156_5722e50021e3`, execution `prompt_execution_1787891484046_7d29fd6bf467`, and stage `prompt_stage_1787891484047_c57f9f537b31` recorded initial and repair responses with `text: "11"`; observed focused RED/GREEN evidence on `2026-08-28`.
- Confirmed: `2026-08-28`
- Supersedes: None

## `INCOMPLETE_RESPONSE: Prompt copy response was incomplete` during Prompt analysis

- Module: `server/agents/openaiCompatiblePromptCopyAgent.js`, `server/scripts/verifyPromptCopyAgent.js`
- Trigger: Analyze a Prompt optimization plan whose copy stage must return enough structured output for several claims while `PROMPT_AGENT_MAX_TOKENS` is configured above the copy agent's local fallback.
- Error signature: `POST /api/prompt-optimizations/:id/analyze` returns HTTP `503`, code `INCOMPLETE_RESPONSE`, message `Prompt copy response was incomplete`, and stage `copy_suggestions`; the Provider response has `finish_reason: length` and the stage records no contract attempts.
- Misleading wrapper: The message suggests malformed or missing JSON, but the response is rejected before contract parsing because generation stopped at the output-token limit.
- Root cause: The `suggestCopies()` runtime adapter forwarded the shared timeout but omitted `PROMPT_AGENT_MAX_TOKENS`; `suggestCopiesWithConfig()` therefore used its 1200-token fallback even though the runtime was configured for 4000 tokens.
- Fix: Forward `process.env.PROMPT_AGENT_MAX_TOKENS` as `maxTokens` from the copy runtime adapter, matching the other Prompt agents.
- Regression test: `server/scripts/verifyPromptCopyAgent.js` invokes the real runtime adapter with a stubbed Provider and asserts the configured 4000-token limit reaches `max_tokens`; the assertion failed before the repair and passed after it.
- Verification: `npm.cmd run verify:prompt-copy-agent`; `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run encoding:check`; `git diff --check`; live same-plan copy call returned 8 items with `finishReason: stop` in one attempt.
- Evidence: Inspected working-tree evidence for execution `prompt_execution_1787549690348_c0a7468a40f6`, a live pre-fix reproduction returning `finishReason: length`, observed RED/GREEN verifier evidence, and a post-fix live same-input call on `2026-08-24`.
- Confirmed: `2026-08-24`
- Supersedes: None

## `INCOMPLETE_RESPONSE: Prompt agent response was incomplete` during Prompt analysis

- Module: `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Analyze a Prompt optimization plan on the `legacy_v5` pipeline with APIMart `qwen3.7-plus` when the creative-planning stage needs more than the planner's initial output budget to return its structured JSON.
- Error signature: `POST /api/prompt-optimizations/:id/analyze` returns HTTP `503`, code `INCOMPLETE_RESPONSE`, message `Prompt agent response was incomplete`, and stage `creative_planning`; the Provider response ends with `finish_reason: length` before Creative IR contract parsing starts.
- Misleading wrapper: The message suggests malformed or missing JSON, but the planner is rejected immediately on truncation even though the response is otherwise a normal Provider completion.
- Root cause: `requestCompletion()` in `openaiCompatibleTemuPromptAgent` treated every non-`stop` finish reason as terminal. For `qwen3.7-plus`, the planner's 4000-token output budget was insufficient for this plan, but the agent did not spend its existing transient retry budget on the recoverable `finish_reason: length` case.
- Fix: Keep the existing transient retry loop, but retry only `finish_reason: length` responses with a doubled planner output budget on each retry (`4000 -> 8000` in the verified reproduction). Preserve exhausted truncation attempts in `promptAttempts` and keep `finishReason: length` on the terminal `INCOMPLETE_RESPONSE` when retries are exhausted.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` now forces a first planner response with `finish_reason: "length"` at `max_tokens=4000`, verifies RED with `Prompt agent response was incomplete`, then verifies GREEN by succeeding on the retry at `max_tokens=8000` and asserting only the planner output budget changed.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`; live same-plan planner reproduction for execution `prompt_execution_1787555971820_1d75917b4788` finished with `finishReason: stop` after 3 attempts.
- Evidence: Inspected working-tree evidence for plan `prompt_plan_1787555780560_0dac69f3ab12`, observed RED/GREEN verifier output in `server/scripts/verifyPromptAgentProvider.js`, and a post-fix live same-input reproduction on `2026-08-24`.
- Confirmed: `2026-08-24`
- Supersedes: None

## `INCOMPLETE_RESPONSE: Prompt agent response was incomplete` after a missing server-owned Creative IR identity

- Module: `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/agents/creativeIrValidator.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Plan a Creative IR batch with `qwen3.7-plus` when the first parseable response omits or corrupts deterministic slot identity or the resolved `strategyId`, then the bounded contract-repair completion is itself incomplete.
- Error signature: Creative planning returns HTTP `503`, code `INCOMPLETE_RESPONSE`, and message `Prompt agent response was incomplete`; the failed stage records two contract attempts, where attempt 1 has `responseKeys: ["items"]` plus a `missing` issue for `item.strategyId`, and repair attempt 2 has no response keys. Production execution `prompt_execution_1787723780936_e2b9b3d64f27` failed this way after 185638 milliseconds.
- Misleading wrapper: The terminal message matches an output-token truncation incident, but the first Provider response was parseable and contained the requested creative batch; it entered repair only because the model had been required to copy a deterministic server-resolved field.
- Root cause: The planner output contract still delegated slot identity and resolved strategy identity to Qwen. Asset references were already rebound from the trusted manifest and missing slot identity could be restored, but a missing `strategyId` or corrupted identity still consumed the only contract-repair attempt, making an otherwise usable creative response depend on a second model completion.
- Fix: Bind `slotId`, instance-aware `slotType`/`slotInstanceId`/`slotIndex`, and `strategyId` from the trusted requested slots and resolved strategies before Creative IR validation; continue binding asset references from the trusted manifest. Remove all three server-owned identity groups from the model output contract while retaining strategies, selected slots, and the asset manifest in planner context for creative guidance. Keep item-count, creative enums, approved copy, fact references, claim references, and all other semantic validation fail-closed.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` makes Qwen omit and then corrupt every server-owned Creative IR identity, requires one Provider call with trusted final identities, and verifies the outbound output contract omits slot, strategy, and asset identity values while planner context retains their trusted guidance data. The verifier failed before the repair with missing identity fields and passed afterward.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-contract-runner`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run verify:prompt-compiler`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production execution `prompt_execution_1787723780936_e2b9b3d64f27`, stage `prompt_stage_1787723780936_1826b8b5072f`, and observed working-tree RED/GREEN verifier evidence on `2026-08-26`.
- Confirmed: `2026-08-26`
- Supersedes: None

## `VALIDATION_ERROR: usage_scene.props[0].name is not allowed` during suite Prompt generation

- Module: `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Generate a suite whose usage-scene planner selects a genuine contextual prop and returns its artist-facing name in Simplified Chinese, such as `修眉工具`.
- Error signature: Creative planning fails with code `VALIDATION_ERROR`, issue type `invalid_value`, and field `usage_scene.props[0].name`; execution `prompt_execution_1787619014985_80e178c9a3e6` returned `修眉工具` at that field.
- Misleading wrapper: The value appears to be an unsupported prop, but the slot skill permits contextual props and the compiler already supports Chinese artist-facing prop names.
- Root cause: `creativeIrValidator` exposed and enforced a five-value `propName` enum containing only English pedestal and surface tokens, while the slot skill allowed `contextual` and `decorative` props. The planner contract therefore could not represent valid category-specific scene props.
- Fix: Preserve the five registered English surface tokens for backward compatibility, but validate all other prop names as non-empty Simplified Chinese artist-facing text bounded to 120 characters; stop exposing `propName` as an enum in the planner context. Keep prop type, position, and count allowlists unchanged.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` validates a `usage_scene` Creative IR item containing `{ type: "contextual", name: "修眉工具", position: "foreground_left" }`; the verifier failed with the production error before the repair and passed afterward.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-compiler`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Inspected execution `prompt_execution_1787619014985_80e178c9a3e6`, reproduced the exact validator failure locally, and observed RED/GREEN verifier evidence in the working tree on `2026-08-25`.
- Confirmed: `2026-08-25`
- Supersedes: None

## `VALIDATION_ERROR · props.name` 被 Creative IR 或 Prompt 编译阶段要求中文

- Module: `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/services/promptCompiler.js`, `server/scripts/verifyPromptAgentProvider.js`, `server/scripts/verifyPromptCompiler.js`
- Trigger: 分析后生成套图 Prompt 时，Qwen 返回结构正确的 Creative IR，但 `objective`、`creativeDirection`、`artDirection.graphicMotifs[]` 或 `props[].name` 使用英文、英文夹杂或未达到硬编码汉字数量；即使 Creative IR 校验通过，编译器仍可能再次处理自由文本 `props.name`。
- Error signature: Creative planning 返回 `must include readable Simplified Chinese`、`issueType=language`；或 Prompt 编译返回 `Missing Chinese review label for props.name`、`issueType=missing_localization`。
- Misleading wrapper: 字段可能包含可读中文，或本来就是允许的英文自由文本，但错误看起来像模型结构无效；第一层语言门槛移除后，第二层编译器门槛仍可能在同一次 Prompt Execution 中失败。
- Root cause: Creative IR 结构校验器曾同时承担语言政策并触发语言修复；Prompt 编译器又把模型自由文本 `props.name` 当成受控枚举送入 `reviewLabel()`，并对最终 Prompt 执行总中文断言，导致相同语言政策跨两层重复存在。
- Fix: 模型生成的 Creative IR 文本只做非空、长度和结构校验并原样保留；编译器直接渲染 `props.name`，移除最终 Prompt 的中文断言。`props.type`、`props.position` 等受控枚举，以及商品事实、Claim、素材引用和商业文案安全边界继续严格校验。
- Regression test: `server/scripts/verifyPromptAgentProvider.js` 使用全英文 Creative IR 文本，要求原样保留且只调用一次模型；`server/scripts/verifyPromptCompiler.js` 使用未注册的 `outdoor natural ground`，修复前稳定抛出 `Missing Chinese review label for props.name`，修复后原样进入 Prompt，同时受控枚举仍本地化。
- Verification: `npm.cmd run verify:prompt-compiler`; `npm.cmd run verify:prompt-identity-planning`; `npm.cmd run verify:prompt-pipeline`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: 用户提供的两次生产失败及 Execution `prompt_execution_1788100922915_6c672dd80aa8`、Stage `prompt_stage_1788100922915_236230bba18d`；工作树 RED/GREEN 证据，日期 `2026-08-30`；未调用付费 Provider。
- Confirmed: `2026-08-30`
- Supersedes: `VALIDATION_ERROR: usage_scene.props[0].name is not allowed during suite Prompt generation` 的 Simplified Chinese 语言门槛

## `VALIDATION_ERROR: Creative IR references assets with unknown or incorrect roles` after a model-corrupted asset ID

- Module: `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/agents/creativeIrValidator.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Generate a suite Prompt when `qwen3.7-plus` must reproduce multiple opaque product asset IDs in Creative IR `referenceControl` and changes part of one ID suffix while generating the JSON response.
- Error signature: Creative planning returns HTTP `400`, code `VALIDATION_ERROR`, and message `Creative IR references assets with unknown or incorrect roles`; `invalidProductAssets` contains the generated ID even though its timestamp prefix matches a real uploaded asset. Execution `prompt_execution_1787711907624_ed982856cedf` changed `asset_1787711795115_d699d17da8c7` to `asset_1787711795115_d692a491463`.
- Misleading wrapper: The message suggests an upload-role or user-selection problem, but all six uploads were valid and five IDs were copied exactly; only one opaque suffix was regenerated incorrectly by the model.
- Root cause: The creative planner contract asked a probabilistic model to reproduce server-owned asset identifiers, and `validateCreativeIr()` trusted the returned `referenceControl` until its role lookup rejected the model-corrupted ID.
- Fix: Before Creative IR validation, deterministically bind `referenceControl.productIdentityAssetIds` and `styleAssetIds` from the server-owned `assetManifest`; keep the existing validator as a fail-closed check for genuine server-side manifest conflicts and spend no Provider repair call on deterministic data.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` reproduces the exact corrupted suffix, requires the returned Creative IR to contain the two literal server-owned product asset IDs, and asserts that recovery completes after one Provider call; a negative case keeps rejecting one server-owned asset assigned both roles without Provider repair. The production reproduction failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-contract-runner`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production execution `prompt_execution_1787711907624_ed982856cedf`, stage `prompt_stage_1787711907624_ccd2c06a620a`, response SHA-256 `b9117d13cb28596b8a737ef2aa73519bd051a5de10d2e2201bc18c6012130daa`, uploaded-asset comparison, and observed RED/GREEN verifier evidence on `2026-08-26`.
- Confirmed: `2026-08-26`
- Supersedes: None

## `VALIDATION_ERROR: This slot requires traceable fact references` after Creative IR planning

- Module: `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/agents/creativeIrValidator.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Generate a suite Prompt containing a slot whose skill requires traceable facts, such as `core_selling_point`, when the creative-planning model returns an empty or omitted `copy.factRefs` array even though the verified Fact Registry contains a matching selling point.
- Error signature: Before repair, creative planning returns HTTP `400`, code `VALIDATION_ERROR`, and message `This slot requires traceable fact references`; the failed stage is `creative_planning` and records no validation issues.
- Misleading wrapper: The message suggests that the user omitted a required selling point, but the same verified input can succeed on another attempt because the missing value was an opaque Fact Registry ID that the model was asked to reproduce.
- Root cause: The planner output contract assigned a server-owned Fact Registry identifier to a probabilistic model. `validateCreativeIr()` then rejected the model's empty reference before any deterministic server binding or repair could occur.
- Fix: Remove `allowedFactIds` and `copy.factRefs` from the model-owned planner contract and ignore every model-supplied fact reference. Bind an empty list for slots that do not require fact tracing. For required slots, resolve an `approvedCopyId` to its owner in the trusted Claim Registry and bind that owner as the only `claimRefs` value; otherwise retain verified model-selected claims. Then bind facts with the same verified value and a type in the slot skill's `requiredFactTypes`; when no claim is selected, use the first matching required fact. If the verified registry truly has no matching fact, validation remains fail-closed and emits a non-repairable `missing_required_fact` issue with the exact slot field and required fact types.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` first returns a `core_selling_point` item with empty `factRefs` and selects the second of two verified claims, requiring literal server-owned `claim_002`. A second case selects an approved copy owned by the first claim while the model supplies the conflicting second claim, and requires the server to return `claimRefs: ["claim_first"]` with `factRefs: ["claim_001"]`. A third case supplies no verified selling point and requires the terminal error to expose `suite_slot_01.copy.factRefs`, `missing_required_fact`, expected `["selling_point"]`, and actual `[]`. The general Provider case omits `factRefs` from a non-required `hero` item and requires the server to bind `[]`; the claim-repair case also proves that a model-supplied `product_name` reference is discarded. Recovery cases spend no Provider repair call, and the request no longer asks the model to reproduce `allowedFactIds` or output `factRefs`. The verifier failed on each pre-repair provenance, diagnostics, or omitted-key mismatch and passed after the repairs.
- Verification: `node server/scripts/verifyPromptAgentProvider.js`; `node server/scripts/verifyPromptContractRunner.js`; `node server/scripts/verifyPromptCompiler.js`; `node server/scripts/verifyPromptOptimization.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `node server/scripts/verifyPromptGoldenSet.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production plan `prompt_plan_1788019745449_3eaf50d75f41`, observed `creative_planning` failure, and observed RED/GREEN verifier evidence in the working tree on `2026-08-30`.
- Confirmed: `2026-08-30`
- Supersedes: None

## `VALIDATION_ERROR: comparison.composition.negativeSpaceZone is not allowed`

- Module: `server/agents/creativeIrValidator.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/scripts/verifyPromptAgentProvider.js`
- Trigger: Generate a `comparison` Creative IR item when the text model selects a negative-space enum outside that slot's allowlist, such as `top_left` instead of `top_center` or `bottom_center`.
- Error signature: Creative planning returns HTTP `400`, code `VALIDATION_ERROR`, issue type `invalid_value`, and message `comparison.composition.negativeSpaceZone is not allowed`; the failed stage records only one Provider attempt even though one schema-repair attempt is configured.
- Misleading wrapper: The UI retains an earlier successful planning execution, so its execution count can look like the current request retried twice; production evidence showed the failed stage itself had `attemptCount: 1`.
- Root cause: `enumValue()` exposed the rejected value and allowlist but did not mark the error repairable or emit the allowlist in its validation issue. `runPromptContract()` therefore failed before invoking the existing repair callback.
- Fix: Mark only validator failures backed by an explicit enum allowlist as repairable, emit the exact allowed and actual values in the issue, and instruct the repair model to change only listed enum fields by copying an exact allowed value. Server-side merge applies only an unambiguous replacement from that allowlist to the recorded baseline; all other model changes are discarded. Keep all other semantic validation failures fail-closed and retain the one-repair-attempt limit.
- Regression test: `server/scripts/verifyPromptAgentProvider.js` reproduces a `comparison` response with `negativeSpaceZone: "top_left"`, returns `top_center` plus an unrelated creative-field mutation on the bounded repair call, and asserts the repair receives the exact field, `["top_center","bottom_center"]` allowlist, and rejected value while the unrelated mutation is discarded. It also repairs the indexed enum path `background.palette[0]` without accepting another field mutation. A second invalid enum response remains terminal after exactly two Provider calls. The verifier failed with the production error, the preservation assertion, and the indexed-path error before the complete repair, and passed afterward.
- Verification: `npm.cmd run verify:prompt-contract-runner`; `npm.cmd run verify:prompt-agent-provider`; `npm.cmd run verify:prompt-compiler`; `npm.cmd run verify:prompt-optimization`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:prompt-golden-set`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Production plan `prompt_plan_1787733090410_879416ef8c88`, execution `prompt_execution_1787733546316_94a4af8a6999`, stage `prompt_stage_1787733546316_72e1124cf910`, response SHA-256 `8dc52c30d6cc5f83f2f0e5f1c5437ad5e4c3495424e73bd921d60161e6da9c58`, and observed RED/GREEN verifier evidence on `2026-08-26`.
- Confirmed: `2026-08-26`
- Supersedes: None

**Workspace lifecycle**

## 删除一次侧栏任务后，后续“删除草稿”或“暂停并移除”弹窗的两个按钮都点不动

- Module: `workspaceTaskList.js`, `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Trigger: 从侧栏确认暂停并移除一个服务端任务，随后对任意草稿或服务端任务再次打开删除确认弹窗。
- Error signature: 第二次弹窗正常显示，按钮文案也正确，但取消和确认按钮都保留 `disabled === true`，点击无响应；刷新页面可暂时恢复。
- Misleading wrapper: 两类弹窗文案不同，看起来像草稿删除和服务端任务移除分别失效，实际共用同一个弹窗和按钮节点。
- Root cause: 服务端任务确认移除时同时禁用两个按钮并立即关闭弹窗，同时把 `pendingDelete` 清空；`finally` 因而不会重新启用按钮，而 `showDelete()` 再次打开共享弹窗时只更新文案，没有重置残留的禁用状态。
- Fix: 在 `showDelete()` 这个弹窗状态生产位置，每次展示前显式启用确认和取消按钮。
- Regression test: `verifyDeleteDialogPendingFeedback` 在 `server/scripts/verifyMultiTaskWorkspaceUi.js` 中走完服务端任务移除成功路径，再次打开共享弹窗并断言两个按钮均可用；修复前断言失败，修复后通过。
- Verification: `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:sidebar-task-visual`; `npm.cmd run verify:sidebar-scroll-layout`; `npm.cmd run verify:workspace-coordinator`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed RED/GREEN verifier evidence in the working tree on `2026-08-24`; final verification repeated on `2026-08-25`.
- Confirmed: `2026-08-25`
- Supersedes: None

## 管理员打开其他用户的套图任务后，删除图位无响应且 `智能生成套图 Prompt` 不可用

- Module: `promptOptimizationWorkspace.js`, `app.js`, `server/services/suiteTaskCopyService.js`, `server/routes/tasks.js`
- Trigger: 管理员登录后，从任务侧栏打开归其他用户所有的 suite 任务，尝试删除动态生成的图位或点击 `智能生成套图 Prompt`。
- Error signature: `#temuCreatePlan.disabled === true`，但修复前 `[data-suite-slot-remove]` 仍呈 enabled；点击删除后图位数量不变，Prompt 请求不发出。相同管理员新建并拥有的 suite 草稿可正常删除图位，证明按钮与 Prompt 链本身可用。
- Misleading wrapper: 动态删除按钮具有可点击外观但处理器因 `state.readOnly` 静默返回；用户容易把只读隔离误判为 APIMart、Prompt 模型、OSS、网络或发布工件故障。
- Root cause: `FrameWorkspaceAccess.canMutate` 正确限制写入为任务所有者，管理员只有跨用户读取权；套图工作区在只读状态应用之后重新渲染动态图位，导致新控件逃逸 disabled 投影，同时页面没有解释跨用户只读状态或提供安全续作路径。
- Fix: 保留跨用户写隔离，在每次动态图位渲染时直接投影真实 disabled，并明确显示外来任务只读原因；管理员需通过 `POST /api/tasks/:id/copies` 复制为本人任务。服务为新任务和资产分配独立身份，把所有 `frame/` 受管源对象复制到新任务对象键，不复制 Prompt、生成、版本或审核历史，失败时补偿清理新对象，成功后通过既有 generation workspace coordinator 激活副本。
- Regression test: `server/scripts/verifyPromptOptimizationUi.js` 证明外来任务动态控件真实禁用、删除点击不改变图位、本人任务不显示复制入口、失败保留原任务且成功只激活副本；`server/scripts/verifySuiteTaskCopy.js` 和 `server/scripts/verifySuiteTaskCopyHttp.js` 证明权限、源记录不变、独立对象键、历史排除、幂等与对象/数据库回滚；`server/scripts/verifyMultiTaskWorkspaceUi.js` 证明激活失败保留原任务。
- Verification: `npm.cmd run verify:suite-task-copy`; `npm.cmd run verify:suite-task-copy-http`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:workspace-ui`; `npm.cmd run verify:workspace-http`; `npm.cmd run verify:object-storage`; `npm.cmd run verify:production-artifacts`; `npm.cmd run encoding:check`
- Evidence: `6a4c203`, `4130186`, `53bb8d2`, `15b0d83` plus observed RED/GREEN verifier evidence on `2026-08-19`.
- Confirmed: `2026-08-19`
- Supersedes: None

## `智能生成套图 Prompt`、删除图位和单图生成点击无反应，单图任务不进侧栏

- Module: `app.js`, `workspaceCoordinator.js`, `promptOptimizationWorkspace.js`
- Trigger: 从首页“AI 生成套图”或“单张制图”入口进入编辑器，而不是从侧栏已存在任务或“新建任务”入口进入；随后删除套图图位、生成套图 Prompt 或生成单图。
- Error signature: 页面切换成功但没有 local draft/active workspace；单图任务不出现在侧栏；套图生成、删除图位和单图生成没有请求、状态变化或可见错误。行为 RED 中首页点击后的 `launched` 为 `[]`，延迟会话测试错误刷新 `session-b`。
- Misleading wrapper: 删除按钮和主按钮仍具有可点击外观，让问题看起来像两个独立按钮失效。
- Root cause: 首页 `[data-method]` 处理器直接调用 `showView`，绕过 `startNewGenerationWorkflow` 和 `workspaceCoordinator.createDraft`。套图和单图都依赖 active local draft 提供侧栏记录、自动保存及服务端任务提升身份；没有该生产者时，下游守卫只能静默返回。
- Fix: 首页 suite/single 与侧栏新建入口共用 `createGenerationWorkflowEntry`，由 coordinator 创建工作流隔离的草稿，成功后刷新启动时捕获的 task list；未初始化时返回 `GENERATION_WORKSPACE_NOT_READY` 可见错误。套图图位增删继续复用独立的草稿自动保存调度器。
- Regression test: `verifyHomepageEntryCreatesIsolatedSuiteAndSingleDrafts`, `verifyHomepageButtonsUseTheWorkspaceEntryProducer` and `verifyHomepageEntryRefreshStaysWithOriginSession` in `server/scripts/verifyMultiTaskWorkspaceUi.js` cover separate workflow identities, real homepage wiring, visible failure and session-bound refresh.
- Verification: `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:workspace-coordinator`; `npm.cmd run verify:single-prompt-draft`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:generation-ui`; `npm.cmd run verify`
- Evidence: `bfd3af5`, `f475244`, `ea6c4e1`, `2c9c254`, `e000da2`
- Confirmed: `2026-08-17`
- Supersedes: None

## `草稿未保存：Local draft <id> was not found`，但 Prompt 仍继续生成

- Module: `workspaceCoordinator.js`, `app.js`, `promptOptimizationWorkspace.js`, `server/scripts/verifyWorkspaceCoordinator.js`
- Trigger: Start Prompt planning from the active local suite draft; task creation promotes and deletes that draft, then a later workspace activation or refresh reads the coordinator's active identity.
- Error signature: The Prompt action area shows `草稿未保存：Local draft <uuid> was not found` while the server-owned Prompt task continues and later produces results.
- Misleading wrapper: `createGenerationActivationErrorReporter` labels every local-draft activation failure as `草稿未保存`, although this failure occurs after successful promotion and deletion rather than during a failed draft write.
- Root cause: Promotion changed the page-level active reference and rekeyed the suite snapshot, but `workspaceCoordinator.promoteDraft` deleted the local record without replacing its own matching `activeRef`. The coordinator therefore retained an identity whose IndexedDB record no longer existed.
- Fix: After promotion deletion, atomically replace the coordinator's `activeRef` with the authoritative server-task reference only when the promoted local draft is still active; leave a different concurrently active workspace untouched.
- Regression test: `verifyActiveDraftPromotesToServerTask` in `server/scripts/verifyWorkspaceCoordinator.js` asserts the coordinator identity changes to the server task and `refreshActive()` loads that task instead of the deleted draft; existing non-active and concurrent promotion cases protect workspace isolation.
- Verification: `npm.cmd run verify:workspace-coordinator`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:workspace-drafts`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED/GREEN evidence on `2026-08-31`; no Provider request was made.
- Confirmed: `2026-08-31`
- Supersedes: None

## `草稿未保存：context.isCurrent is not a function`

- Module: `app.js`, `workspaceCoordinator.js`
- Trigger: Open, create, or switch to a generation workspace through `workspaceCoordinator.activate`, especially a local suite draft.
- Error signature: `TypeError: context.isCurrent is not a function`
- Misleading wrapper: Local-draft activation wraps the underlying render exception as `草稿未保存：...`; the draft write is not necessarily the failing operation.
- Root cause: `renderWorkspace` consumes a required `context.isCurrent()` lifecycle guard. Commit `f1b005b7` added it to activation and refresh contexts, but the activation path lost the field during the `eb3c79e` lifecycle rewrite while the refresh path retained it.
- Fix: Restore `isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted` at the activation context producer. Do not hide the contract violation with optional chaining at the consumer.
- Regression test: `verifyActivationRenderContextTracksCurrentWorkspace` in `server/scripts/verifyWorkspaceCoordinator.js` proves the callback exists, is true for the active render, and becomes false after a later activation.
- Verification: `npm run verify:workspace-coordinator`; `npm run verify:multi-task-workspace-ui`; `npm run encoding:check`
- Evidence: `f1b005b7`, `eb3c79e`, `5cd344a`
- Confirmed: `2026-08-15`
- Supersedes: None

## `render target failed` leaves attachment on the failed workspace

- Module: `workspaceCoordinator.js`
- Trigger: Save the previous workspace successfully, attach the target, then throw while rendering the target.
- Error signature: After render rejection, `getActiveRef()` identifies the failed target or loses the retained previous draft attachment.
- Misleading wrapper: None
- Root cause: The render-error path reported the failure but did not restore coordinator attachment according to the reporter's `retainPreviousAttachment` result.
- Fix: After reporting the active render failure, restore `save.ref || previousRef` unless the reporter explicitly returns `retainPreviousAttachment: false`; stale failures must not overwrite a newer activation.
- Regression test: Render-failure attachment, detachment, stale-failure, and reporter-rejection cases in `server/scripts/verifyWorkspaceCoordinator.js`.
- Verification: `npm run verify:workspace-coordinator`
- Evidence: `8031caa`
- Confirmed: `2026-08-15`
- Supersedes: None

## `精修 A 提交后切换并提交 B，两个任务互相干扰`

- Module: `precisionWorkspace.js`, `server/scripts/verifyPrecisionUi.js`
- Trigger: 在精修任务 A 点击“执行严格精修”，趁素材解析或生成轮询尚未完成时打开精修任务 B；继续编辑或提交 B，并等待 A 返回。
- Error signature: A 的进度、完成、失败或按钮清理覆盖 B 的画布；A 完成后可能请求 B 的 `/precision-workspace`；素材解析窗口内，A 的点击可能向 B 的 `itemId` 提交 exact edit。修复前回归首先失败于 `Opening precision B aborts A polling`，新建任务窗口失败于 `A aborted workspace creation cannot replace B feedback`。
- Misleading wrapper: 后端 A、B GenerationJob 可以都正常排队或完成，因此侧栏看起来支持并发；干扰发生在共享精修前端状态和 DOM 投影，容易被误判为 Provider 或调度器串任务。
- Root cause: `runEdit`、`resolveLibrarySelections` 和完成刷新跨越多个 `await` 后继续读取全局可变的 `state.taskId`、`state.itemId` 和素材数组；精修打开路径只有 open token，但 exact-edit 操作没有捕获提交身份、没有 AbortController，也没有在进度、完成、错误和 finally 回写前验证投影所有权。切换到 B 后，A 因而沿用 B 的当前身份和共享 DOM。
- Fix: 在任何异步精修准备前建立包含 `taskId`、`itemId`、`openToken` 和专属 AbortController 的操作上下文；素材解析、exact-edit URL、轮询和完成刷新只使用该上下文。打开或重置工作区时中止旧浏览器工作，所有状态与 DOM 回写先验证操作仍拥有当前投影；中止轮询不取消已经由服务端接受的 Provider Job。
- Regression test: `verifyStalePrecisionEditCannotMutateNewWorkspace`, `verifyStalePrecisionPreparationCannotSubmitToNewWorkspace`, and `verifyStaleNewPrecisionPreparationIsSilent` in `server/scripts/verifyPrecisionUi.js` cover post-submit polling, pre-submit reference resolution, and new-workspace creation races.
- Verification: `npm.cmd run verify:precision-ui`; `npm.cmd run verify:precision-domain`; `npm.cmd run verify:precision-http`; `npm.cmd run verify:precision-region-selection`; `npm.cmd run verify:precision-region-selection-http`; `npm.cmd run verify:workspace-ui`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run encoding:check`
- Evidence: `a03e5f3` plus observed RED/GREEN verifier output on `2026-08-18`.
- Confirmed: `2026-08-18`
- Supersedes: None

**Image uploads**

## `Image file extension and declared MIME type do not agree`

- Module: `server/middleware/validateImageUpload.js`, Prompt workspace task-asset upload
- Trigger: Choose a supported local image whose filename extension differs from the browser-declared MIME type, then click `智能生成套图 Prompt`.
- Error signature: HTTP `400` with code `VALIDATION_ERROR` and message `Image file extension and declared MIME type do not agree`.
- Misleading wrapper: The Prompt workspace displays the upload validation message beside the generation action even though no Prompt model request has started.
- Root cause: `validateImageFile` compared the untrusted filename extension with the browser-declared MIME type before reading the image bytes, so a valid supported image was rejected before the authoritative `file-type` and `sharp` checks.
- Fix: Require a supported filename extension, detect the actual format from magic bytes, and use the detected MIME type and extension as authoritative while retaining decode, size, and pixel-limit checks.
- Regression test: `validationCases` in `server/scripts/verifyStoredImageUpload.js` submits PNG bytes as `pixel.jpg` with both `image/png` and `image/jpeg` browser declarations and expects normalized PNG metadata; unsupported-extension and invalid-byte cases remain rejected.
- Verification: `npm.cmd run verify:stored-image-upload`; `npm.cmd run verify:multi-upload`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run encoding:check`
- Evidence: Inspected working-tree evidence recorded the exact error before the repair and `23`, `53`, and `189` passing verifier cases after the repair.
- Confirmed: `2026-08-15`
- Supersedes: None

**History downloads**

## `保存历史只显示最新 50 张，旧图片不可见`

- Module: `server/services/historyService.js`, `server/routes/history.js`, `historyPagination.js`, `app.js`
- Trigger: 当前用户拥有超过 50 条可见生成历史时打开“保存历史”，或使用制作方式/采纳状态筛选查找较早记录。
- Error signature: 历史网格始终最多 50 张且没有页码或加载入口；全量“生成图片”统计明显大于可见历史数量，较早记录仍存在于 PostgreSQL 但无法从页面访问。
- Misleading wrapper: “全部”筛选看起来表示全部历史，实际只在后端默认截取的最新 50 条上执行前端筛选。
- Root cause: `listHistory` 在完整过滤结果末尾使用默认 `limit=50` 的 `.slice(0, limit)`，集合路由只返回 `items`，前端请求不传分页参数也没有导航；制作方式和采纳状态又在这 50 条返回后才由浏览器过滤。
- Fix: 新增先做权限与业务筛选、再排序分页的 `listHistoryPage`，路由返回页码元数据；前端固定每页 50 张并渲染页码，筛选改为服务端全量筛选，翻页或换筛选时清空不可见选择。
- Regression test: `server/scripts/verifyHistoryPagination.js` 证明 126 条记录按 50/50/26 无重复无遗漏分页，并覆盖筛选、越界页与权限；`server/scripts/verifyHistoryPaginationUi.js` 和 `server/scripts/verifyHistorySelection.js` 覆盖页码窗口、边界禁用、请求参数和翻页清空选择。
- Verification: `npm.cmd run verify:history-pagination`; `npm.cmd run verify:history-pagination-ui`; `npm.cmd run verify:history-selection`; `npm.cmd run verify:history-adoption-read-model`; `npm.cmd run verify:history-batch-adoption-ui`; `npm.cmd run verify:history-download`; `npm.cmd run verify:history-download-route`; `npm.cmd run verify:history-ui`; `npm.cmd run verify:generation-adoption-metrics`; `npm.cmd run verify:generation-adoption-metrics-ui`; `npm.cmd run verify:workspace-reads`; `npm.cmd run verify:http`; `npm.cmd run verify:production-artifacts`; `npm.cmd run encoding:check`
- Evidence: `c181267` plus local PostgreSQL acceptance showing 131 unique visible records across 50/50/31 and July records on page 3.
- Confirmed: `2026-08-17`
- Supersedes: None

## Selected history images download only once or compete for navigation

- Module: `app.js`, `historySelection.js`
- Trigger: Select multiple history images and start a batch download.
- Error signature: Only one selected file is saved, later downloads replace earlier navigation, or one failed record prevents independent later saves.
- Misleading wrapper: UI copy may say multiple downloads were initiated even when repeated `window.location.assign` calls competed for a single page navigation.
- Root cause: A sequential loop invoked navigation for every record, but navigation is shared page state rather than an independent file-save operation.
- Fix: Fetch each protected attachment with credentials, convert each successful response to a Blob, and create/click/revoke a separate object URL for every record. Continue after non-auth failures and stop on `401`.
- Regression test: `server/scripts/verifyHistorySelection.js` checks independent fetch/save behavior and partial failure; `server/scripts/verifyHistoryUi.js` checks Blob download wiring and rejects navigation-based batching.
- Verification: `npm run verify:history-selection`; `npm run verify:history-ui`
- Evidence: `b701636`, `9021d12`
- Confirmed: `2026-08-15`
- Supersedes: None

**Image generation**

## 三张套图长期停在“正在保存图片”，生成总耗时随 PostgreSQL 历史数据增长

- Module: `server/repositories/postgresRepository.js`, `server/repositories/storageRepository.js`, `server/services/generationService.js`, `server/scripts/verifyPostgresStorage.js`
- Trigger: Generate several suite images concurrently after the shared PostgreSQL `records` table has accumulated a large durable error-event and audit history.
- Error signature: All result cards show `正在保存图片` and the suite remains `0/N`; the Provider attempts later succeed without retry or error, but individual saving tails complete minutes apart while serialized database mutations drain.
- Misleading wrapper: The UI copy suggests that image bytes or OSS are slow. In the verified development reproduction the generated files used local object storage and were only 1.1–1.8 MB; the long tail was the metadata transaction behind the saving state.
- Root cause: Generic `updateDatabase()` read the snapshot and called `replaceAllRecords()`, deleting and reinserting every row in every collection for each one-record status change. The process-local mutation queue and PostgreSQL advisory lock correctly serialized writers, so three concurrent completions each waited for full rewrites that included 20,000 retained error events and thousands of audit rows.
- Fix: Keep the existing snapshot updater contract, transaction, process queue, and cross-process advisory lock, but capture the pre-update snapshot and persist only stable-ID additions, actual JSON changes, and removals. Unchanged durable records retain their row and `updated_at`; error retention remains intact.
- Regression test: `server/scripts/verifyPostgresStorage.js` fixes an unrelated error event's row timestamp, updates one task through the real PostgreSQL repository, and asserts the error event data and timestamp remain untouched while the task changes; the assertion failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:postgres`; `npm.cmd run verify:error-events`; `npm.cmd run verify:generation-state`; `npm.cmd run verify:generation-slot-claims`; `npm.cmd run verify:async-generation`; `npm.cmd run verify:generated-object-persistence`
- Evidence: Task `task_1787620278789_6c01e1067f8c` had three one-attempt APIMart Jobs visible in saving state at `2026-08-25T01:30:26Z`, then completed at `01:31:38Z`, `01:32:32Z`, and `01:36:58Z` without error events. The live 25,264-row post-fix no-change transaction completed in 501 ms with unchanged row count and maximum `updated_at`; observed RED/GREEN verifier evidence on `2026-08-25`.
- Confirmed: `2026-08-25`
- Supersedes: None

## FRAME 与 PostgreSQL 持续高 CPU，任务切换和工作区加载明显变慢

- Module: `server/repositories/postgresRepository.js`, `server/repositories/storageRepository.js`, `server/services/errorEventService.js`, `server/scripts/verifyErrorEventRepository.js`, `server/scripts/verifyPostgresStorage.js`
- Trigger: Open or poll ordinary FRAME task/workspace APIs after the retained PostgreSQL `errorEvents` archive has grown to thousands of rows.
- Error signature: `frame-app` and `frame-postgres` remain near one CPU core while concurrent PostgreSQL sessions repeatedly execute `SELECT collection, data FROM records WHERE collection = ANY($1::text[])`; task switching and workspace activation become visibly slow even though container health remains green.
- Misleading wrapper: Workspace activation failures and slow Prompt preparation suggest a task-switching or Provider problem, but the dominant cost occurs before Provider work while ordinary repository snapshots fetch and parse unrelated diagnostic history.
- Root cause: PostgreSQL `readDatabaseWithClient()` selected every collection declared by `emptyDatabase`, including the append-only `errorEvents` archive. Every ordinary read and generic mutation therefore transferred and parsed the complete diagnostic archive even though production error-event reads already use the dedicated filtered `listErrorEventRecords()` path.
- Fix: Exclude `errorEvents` from ordinary PostgreSQL snapshots and generic incremental mutations while retaining full-replacement locking and the dedicated append/list/prune repository boundary. Normal task mutations no longer read, delete, or rewrite diagnostic rows.
- Regression test: `server/scripts/verifyErrorEventRepository.js` records a real PostgreSQL error event and proves an ordinary snapshot returns an empty diagnostic projection; `server/scripts/verifyPostgresStorage.js` writes the diagnostic through the dedicated repository path and proves a later task update preserves its data and row timestamp. The ordinary-snapshot assertion failed before the repair and passed afterward.
- Verification: `node server/scripts/verifyErrorEventRepository.js`; `npm.cmd run verify:error-events`; `npm.cmd run verify:postgres`; `npm.cmd run verify:workspace-coordinator`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify` with the production-only identity toggle disabled for the offline mock-provider suite; `git diff --check`
- Evidence: Production read-only evidence showed `frame-app` at 87.25% CPU and `frame-postgres` at 83.62%, three concurrent bulk snapshot queries taking up to 1.647 seconds, and 17,135 retained `errorEvents` rows totaling 25,081,707 JSON bytes; observed working-tree RED/GREEN verifier evidence on `2026-08-28`.
- Confirmed: `2026-08-28`
- Supersedes: None

## APIMart suite failure resubmits itself and a broken image appears successful

- Module: `server/providers/apimartProvider.js`, `server/providers/openaiCompatibleProvider.js`, `server/services/generationRunner.js`, generation slot storage
- Trigger: Generate a Prompt suite with `gemini-3-pro-image-preview-official` while another backend process shares PostgreSQL, especially when that process uses the Mock Provider and a different local object root.
- Error signature: APIMart task failure `The requested option isn't supported by the provider.` followed by new task submissions; one slot may become `succeeded` while its image renders only `Generated candidate N` alt text.
- Misleading wrapper: The final suite card and completed count report a generated version even when the persisted asset is the 70-byte Mock 1x1 PNG and the serving backend cannot read its object.
- Root cause: The common request builder treated APIMart `size` as a GPT pixel field and converted ratio `1:1` to unsupported `1024x1024`; terminal unsupported-option responses were classified as retryable `upstream`; polling slots had no cross-process execution lease; and accepted-task recovery preferred the backend process's `AI_PROVIDER` over the persisted Job provider, allowing a Mock backend to replace an accepted APIMart task with a fake success stored under another local root.
- Fix: Give Nano Banana Pro models an explicit ratio `size` plus `resolution` request profile, classify deterministic unsupported-option task failures as `validation`, pin accepted-task recovery to the persisted Job provider, and lease every slot execution across backend processes. Remove only a confirmed Mock artifact through an exact-ID/provider/size guarded repair.
- Regression test: `server/scripts/verifyProviderContracts.js` proves the official request shape and validation classification; `server/scripts/verifyAsyncGeneration.js` proves one deterministic submission while retaining bounded transient recovery; `server/scripts/verifyGenerationSlotClaims.js` proves one PostgreSQL owner and one Provider operation; `server/scripts/verifyMockSuiteArtifactRepair.js` proves exact guarded cleanup and idempotence.
- Verification: `npm run verify:providers`; `npm run verify:async-generation`; `npm run verify:generation-slot-claims`; `npm run verify:mock-suite-repair`; `npm run verify:prompt-suite-generation`; `npm run verify:generation-ui`; `npm run verify:object-storage`; `npm run verify:generated-object-persistence`; `npm run verify:generation-scheduler`; `npm run verify:production-artifacts`; `npm run encoding:check`
- Evidence: `472d881`, `e933226`, `4b9a920`, `93d5b47`, `6ad8ee4`, `009c2a7`
- Confirmed: `2026-08-15`
- Supersedes: None

## `修改失败：idempotencyKey is required for a workspace task submission`

- Module: `server/services/revisionBatchService.js`, `server/services/generationService.js`, `server/scripts/verifyRevisionBatches.js`
- Trigger: Generate a suite from a workspace-created task, select one or more generated versions, and submit a later suite modification through `/api/revision-batches`.
- Error signature: HTTP 400 `VALIDATION_ERROR` with `idempotencyKey is required for a workspace task submission`
- Misleading wrapper: The UI prefixes the backend validation message with `修改失败：`; APIMart is never reached.
- Root cause: `createRevisionBatch` fanned one user revision action into child generation jobs without assigning their mandatory workspace `idempotencyKey`, while the legacy test fixture omitted `clientSubmissionId` and bypassed that invariant.
- Fix: Derive each child job key as `revision-batch:<batchId>:version:<originalVersionId>` at the revision-batch producer boundary and verify multi-image uniqueness plus a distinct follow-up V3 key.
- Regression test: `server/scripts/verifyRevisionBatches.js` creates a workspace suite, observed the pre-fix validation failure, and proves V2 and V3 revision jobs persist distinct batch/version keys after the repair.
- Verification: `npm run verify:revision-batches`; `npm run verify:http`; `npm run verify:generation-ui`; `npm run verify:async-generation`; `npm run verify:task-submission-idempotency`; `npm run encoding:check`; `npm run verify`; `git diff --check`
- Evidence: `8339419`, `9c03133`
- Confirmed: `2026-08-17`
- Supersedes: None

## `修改失败：Cannot read properties of undefined (reading 'dataset')`，但新图稍后仍会生成

- Module: `app.js`, suite revision submission handler
- Trigger: Select a generated suite image, submit a second modification through `/api/revision-batches`, and let the workspace refresh the artboard projection while the submission response is pending.
- Error signature: `修改失败：Cannot read properties of undefined (reading 'dataset')`; the accepted revision Job continues and its generated image can appear after a later workspace refresh.
- Misleading wrapper: `修改失败：` wraps a client-side result-to-artboard correlation exception even though the backend accepted the revision submission.
- Root cause: The submission captured only mutable artboard elements, then matched each response `originalVersionId` against the artboard's live `dataset.versionId` after awaiting the API. A concurrent workspace refresh could replace that live version ID, so lookup returned `undefined` and the polling callback threw while the persisted Job continued.
- Fix: Capture immutable `{ originalVersionId, artboard }` pairs before the first await, submit those captured IDs, and correlate response items against the captured identity rather than refreshed DOM state.
- Regression test: `verifySuiteRevisionTargetsKeepSubmittedVersionIdentity` and `verifySuiteRevisionRefreshCannotBreakAcceptedSubmission` in `server/scripts/verifyGenerationUi.js` mutate the artboard version identity while the request is pending; the old handler reports failure and misses the result, while the repaired handler updates the submitted artboard and reports completion.
- Verification: `npm.cmd run verify:generation-ui`; `npm.cmd run verify:revision-batches`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:workspace-ui`
- Evidence: Inspected working-tree RED/GREEN evidence on `2026-08-17`.
- Confirmed: `2026-08-17`
- Supersedes: None

## Operator 修改自己创建的套图时返回 `FORBIDDEN`，画板一直显示“正在生成新版本”

- Module: `server/routes/revisionBatches.js`, `server/services/revisionBatchService.js`, `app.js`
- Trigger: An active `operator` opens a suite task owned by the same user, selects one succeeded fidelity-accepted image, and submits a local revision through `/api/revision-batches`.
- Error signature: HTTP 403 `FORBIDDEN`; the selected artboard can remain locally projected as `running` with label `正在生成新版本` although the backend did not accept a revision Job.
- Misleading wrapper: The stale running projection suggests generation is active after the submission was rejected before any Job existed.
- Root cause: Suite task and generation routes allowed `operator`, but the revision-batch route allowed only `admin` and `designer`; the UI optimistically changed artboard state before POST and did not restore the prior projection on a pre-acceptance failure.
- Fix: Allow `operator` at the general revision-batch route, retain designer/admin-only enforcement for strict precision revisions in the service, and restore each selected artboard's prior status and label only when submission fails before backend acceptance. Keep accepted submissions and their later failures truthful.
- Regression test: `server/scripts/verifyRevisionBatchRoute.js` proves an operator can revise an owned suite; `server/scripts/verifyRevisionBatches.js` proves operator strict precision remains forbidden; `server/scripts/verifyGenerationUi.js` proves a rejected POST restores the prior artboard projection and exposes accurate selection-disable reasons. These assertions failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:revision-batches`; `npm.cmd run verify:generation-ui`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run encoding:check`; `npm.cmd run verify:http`; `npm.cmd run verify:precision-http`; `npm.cmd run verify:production-security`
- Evidence: Production error events showed four `/api/revision-batches` `FORBIDDEN` responses for active operator `user_1786332122653_26bb7444df8d`, while the affected tasks had the same owner; observed working-tree RED/GREEN verifier evidence on `2026-08-27`.
- Confirmed: `2026-08-27`
- Supersedes: None

## 历史套图右上角勾选按钮点不动，始终显示“已选择 0 张保真通过图片”

- Module: `app.js`, `index.html`, `generationLifecycle.js`
- Trigger: Open an owned suite containing a succeeded historical generated version whose fidelity status is `not_required` from a period when automatic verification was paused, after automatic verification has been enabled again.
- Error signature: The `.slot-select` button is disabled, clicks emit no event, the selected count remains `0`, and the revision prompt and submit button remain disabled.
- Misleading wrapper: The generated image and checkmark are visible without an actionable explanation, so the control appears broken; a stale local dev server can additionally keep serving the previous selector rule after `main` changes.
- Root cause: `renderSuiteJob` reused `fidelityAcceptedForVersion`, which is the current save/adoption policy, as the source-image eligibility policy for revision. A historical `not_required` version is intentionally not adoptable after fidelity is re-enabled, but it remains a valid succeeded source for a new revision that will follow the current verification pipeline.
- Fix: Gate suite revision selection only by task ownership and succeeded slot status. Keep manual-review, running, failed, and foreign-task images disabled; keep the existing fidelity policy unchanged for saving and adoption. Update the selection summary to describe generated images rather than fidelity-passed images.
- Regression test: `verifySuiteRevisionSelectionReasons` in `server/scripts/verifyGenerationUi.js` proves a succeeded historical image remains selectable when its former fidelity status was not required, while manual-review and foreign-task images remain blocked. The historical case failed before the repair and passed afterward.
- Verification: `npm.cmd run verify:generation-ui`; `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify`; local `/api/health`, `/app.js`, and `/` reads confirmed the restarted development server served the repaired selector rule and copy.
- Evidence: PostgreSQL task inspection found succeeded `EYEBROW STYLING GEL` versions including `version_1787298928137_9de61c6ca621` with `verificationStatus: not_required`; the pre-fix selector returned disabled for the equivalent state and the RED/GREEN verifier was observed on `2026-08-27`.
- Confirmed: `2026-08-27`
- Supersedes: None

**Workspace metrics**

## Older or previous-identity adoption metrics overwrite the current workspace

- Module: `workspaceRefreshCoordinator.js`, `app.js`
- Trigger: Overlap workspace refreshes or change the signed-in identity while a metrics request is pending.
- Error signature: Stale generated/adopted counts appear after a newer refresh, logout, or user/role switch; a failed refresh can leave old counts visible.
- Misleading wrapper: None
- Root cause: Async refresh results were applied without checking both request generation and the identity that issued the request, and failure/identity changes did not consistently reset metrics.
- Fix: Capture a monotonically increasing generation plus identity key for each refresh; apply success or failure only while both remain current, invalidate on identity changes, and reset metrics before loads and current failures.
- Regression test: `server/scripts/verifyGenerationAdoptionMetricsUi.js` covers identity drift, failed refresh reset, and older-response suppression.
- Verification: `npm run verify:generation-adoption-metrics-ui`; `npm run verify:workspace-ui`
- Evidence: `656a2c9`
- Confirmed: `2026-08-15`
- Supersedes: None

**Verification contracts**

## `Sidebar should render ten semantic navigation icons`

- Module: `server/scripts/verifyUiV2.js`, `index.html`
- Trigger: Run `npm.cmd run verify:ui-v2` after adding or renaming a semantic sidebar destination.
- Error signature: `Error: Sidebar should render ten semantic navigation icons` or a stale required-label assertion.
- Misleading wrapper: None
- Root cause: The verifier hard-coded both the total navigation count and an older label list, so valid navigation additions failed the contract even when every item still had exactly one label, icon, and decorative SVG.
- Fix: Derive the expected icon, label, and SVG counts from the actual `.nav-item` count, while retaining explicit assertions for required current labels.
- Regression test: `server/scripts/verifyUiV2.js` now checks one semantic icon, one label, and one decorative SVG per sidebar navigation item.
- Verification: `npm.cmd run verify:ui-v2`
- Evidence: Inspected working-tree RED/GREEN evidence on `2026-08-17`.
- Confirmed: `2026-08-17`
- Supersedes: None

## Visual research UI quote fixture renders `Quote expired; refresh required`

- Module: `server/scripts/verifyVisualResearchUi.js`, `visualResearchWorkspace.js`
- Trigger: Run `npm.cmd run verify:visual-research` after the fixed default quote expiry date used by the UI fixture has passed.
- Error signature: Expected `/provider-test/`, but the rendered quote card contains `Quote expired; refresh required`.
- Misleading wrapper: The production expiry behavior is correct; only the test's default wall-clock dependency is stale.
- Root cause: Most quote tests used a fixed `2026-08-16` expiry with the real system clock, while only explicit expiry-lifecycle cases injected a deterministic clock.
- Fix: Wrap the workspace constructor in the test with a deterministic default clock; explicit clock tests continue to override it and still exercise expiry/replacement behavior.
- Regression test: `server/scripts/verifyVisualResearchUi.js` keeps valid default quotes visible while its explicit expired-quote fixtures still cover expiry branches.
- Verification: `npm.cmd run verify:visual-research`
- Evidence: Inspected working-tree RED/GREEN evidence on `2026-08-17`.
- Confirmed: `2026-08-17`
- Supersedes: None

**Product images and generation recovery**

## 已完成整套后再次点击“生成整套并进入成片”，图片和进度保持原样

- Module: `promptOptimizationWorkspace.js`, `server/services/promptSuiteGenerationService.js`, `server/scripts/verifyPromptOptimizationUi.js`
- Trigger: 打开已有 Prompt 和 4–6 张成功成片的套图任务，回到 Prompt 阶段，再次点击底部 `生成整套并进入成片`。
- Error signature: 请求成功但仍返回上一轮的 Generation Job ID；右侧继续显示原版 V1，完成数量和图片均不变化，也没有可见错误。
- Misleading wrapper: 按钮和进度文案表示正在启动整套生成，但服务端把这次用户主动操作解释成首次提交的幂等重放。
- Root cause: `generatePromptSuite()` 没有区分首次启动与已完成后的主动再次生成，始终以空的重生成目标调用 `/generate-suite`；`startPromptSuiteGeneration()` 对所有非失败的最新 Job 按首次提交规则直接复用，因此成功图位不会创建新尝试。
- Fix: 仅当当前 Plan 的每个 Prompt Item 的最新 Job 都已成功或进入人工审核时，把全部当前 `slotInstanceId` 作为 `regenerateSlotIds` 提交；服务端沿用已有显式图位重生成路径，为每个图位创建新的幂等尝试。首次提交仍不传该字段，活动 Job 期间禁用整套按钮，并把已完成状态的按钮明确标为 `重新生成整套并进入成片`。
- Regression test: `verifyCompletedSuiteClickRegeneratesEveryCurrentSlot` in `server/scripts/verifyPromptOptimizationUi.js` 恢复一套已完成任务，修复前观察到请求没有 `regenerateSlotIds`，修复后要求提交全部当前图位并把新 Job 投影回工作区。
- Verification: `npm.cmd run verify:prompt-optimization-ui`; `npm.cmd run verify:prompt-suite-generation`; `npm.cmd run verify:generation-ui`; `npm.cmd run verify:async-generation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: 用户截图复现已完成 4/4 后再次点击仍显示原版 V1；工作区中观察到回归测试 RED（`regenerateSlotIds` 为 `undefined`）和 GREEN（209 项通过）证据，日期 `2026-08-26`。
- Confirmed: `2026-08-26`
- Supersedes: None

## `商品原图已失效，请在商品卡中重新上传后再生成`

- Module: `server/routes/productCards.js`, `server/services/storedImageService.js`, product-image records and private object routes
- Trigger: Upload a product-card image, release a new application container, then reopen the product or start generation from that image.
- Error signature: A product-image record still exists but its former `/uploads/...` file is absent; generation now reports `商品原图已失效，请在商品卡中重新上传后再生成`.
- Misleading wrapper: Before the repair, the product card could still display image metadata even though the container-local file had disappeared.
- Root cause: The upload route wrote product images into the application container writable layer, while releases replace that layer and only preserve durable object storage and database records.
- Fix: Store uploaded bytes in the configured private object store before recording the product image, roll the object back if the record write fails, serve it through the authenticated product-image object route, and verify object existence before generation. Legacy local records remain readable only while their files still exist.
- Regression test: `server/scripts/verifyStoredImageUpload.js`, `server/scripts/verifyPrivateObjectHttp.js`, `server/scripts/verifyProductCardDomain.js`, `server/scripts/verifyProductCardService.js`, `server/scripts/verifyProductCardHttp.js`, and `server/scripts/verifyProductCardSelection.js` cover durable storage, authenticated reads, missing legacy records, and generation selection.
- Verification: `npm.cmd run verify:stored-image-upload`; `npm.cmd run verify:private-object-http`; `npm.cmd run verify:product-card-domain`; `npm.cmd run verify:product-card-service`; `npm.cmd run verify:product-card-http`; `npm.cmd run verify:product-card-selection`; `npm.cmd run encoding:check`
- Evidence: `fb99695`, `90ba463`
- Confirmed: `2026-08-18`
- Supersedes: None

## `Client network socket disconnected before secure TLS connection was established`

- Module: `server/providers/providerTransport.js`, `server/providers/openaiCompatibleProvider.js`, `server/services/generationFailureDiagnostics.js`
- Trigger: Submit one APIMart image request and lose the connection before the TLS session is established.
- Error signature: The transport cause contains `before secure TLS connection was established`; the normalized failure category is `pre_tls_network`.
- Misleading wrapper: A generic network failure does not establish whether APIMart received a billable request, so treating all network errors alike either risks duplicate submissions or prevents a demonstrably safe retry.
- Root cause: Submission retry previously allowed only rate limiting, and diagnostics collapsed the pre-TLS no-request-sent signature into generic `network`.
- Fix: Recognize only the explicit pre-TLS signature as `pre_tls_network` and permit one bounded submission retry for that category; ambiguous `fetch failed`, ordinary network failures, and unknown submission outcomes remain non-retryable.
- Regression test: `server/scripts/verifyProviderContracts.js` proves one retry then success for the explicit pre-TLS cause and exactly one call for ambiguous failure; `server/scripts/verifyAsyncGeneration.js` proves the category survives the diagnostic boundary.
- Verification: `node server/scripts/verifyProviderContracts.js`; `node server/scripts/verifyAsyncGeneration.js`; `npm.cmd run encoding:check`
- Evidence: `fada93e`
- Confirmed: `2026-08-18`
- Supersedes: None

## `task ... completed without images` after concurrent precision submissions

- Module: `server/providers/openaiCompatibleProvider.js`, `precisionWorkspace.js`, `server/scripts/verifyProviderContracts.js`, `server/scripts/verifyPrecisionUi.js`
- Trigger: Submit two precision edits close together while APIMart is processing both accepted task IDs; a status response then reports `completed` without an image and may place a policy failure in `data.message`, or expose the image only on a later status read.
- Error signature: The slot fails as `invalid_response` with `task <id> completed without images. Shape: {"data":{"id":"string","message":"string","progress":"number","status":"string"}}`; the precision UI can display the raw Provider message even though the two Jobs retain distinct upstream task IDs.
- Misleading wrapper: Two overlapping edits can both appear to be a concurrency failure, but persisted Jobs and APIMart task IDs show no overwrite or cancellation; one is an unrecognized terminal policy message or a prematurely terminated eventually consistent result.
- Root cause: `resolveAsyncImageTask` extracted structured `error.message` fields but ignored terminal `data.message`, then treated the second non-pending response without an image as an immediate `invalid_response`. Its initial terminal-message repair also treated an absent status as non-pending and did not read `data.result.status`, so a nested pending message could become `providerStatus: failed` plus `failureCategory: upstream` and trigger a replacement submission.
- Fix: Read status from every supported message container and consume plain messages only when the status belongs to an explicit terminal set; reuse the existing sanitized `content_policy` classification. Keep polling the same upstream task when status is pending, missing, or `completed` without an image or explicit failure. Bound reconciliation with the existing poll budget and generation deadline, never issue a replacement submission, and map `content_policy` to safe Chinese precision feedback.
- Regression test: `server/scripts/verifyProviderContracts.js` covers terminal `data.message`, nested pending and missing statuses, proves two empty completions can later resolve, and asserts one submission with five status polls; `server/scripts/verifyAsyncGeneration.js` runs the real adapter through the runner and proves one submission, three polls, and one slot attempt; `server/scripts/verifyPrecisionUi.js` proves localized policy feedback and rejects raw Provider copy.
- Verification: `npm.cmd run verify:providers`; `npm.cmd run verify:async-generation`; `npm.cmd run verify:precision-provider`; `npm.cmd run verify:precision-domain`; `npm.cmd run verify:precision-http`; `npm.cmd run verify:precision-ui`; `npm.cmd run verify:workspace-isolation`; `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run encoding:check`; `npm.cmd run verify`
- Evidence: `082cb05`, `beae4da`, `4887a95`, `77d8eeb` plus observed RED/GREEN verifier output on `2026-08-18`.
- Confirmed: `2026-08-18`
- Supersedes: None

## `输入图片或描述可能触发供应商内容审核，请调整后重试`

- Module: `server/providers/openaiCompatibleProvider.js`, `server/services/generationRunner.js`, `generationLifecycle.js`, `skuImageWorkspace.js`, `server/services/skuImagePromptCompiler.js`
- Trigger: APIMart accepts an image task and later returns an explicit content-policy or safety-policy rejection.
- Error signature: The normalized terminal category is `content_policy`; UI copy is `输入图片或描述可能触发供应商内容审核，请调整后重试` and never includes the raw provider rejection text.
- Misleading wrapper: Treating the rejection as generic `upstream` caused automatic identical replacement submissions and exposed raw English provider text to artists. The later `安全精简描述重试` recovery label also hid that the compiler deleted free text, SKU name, and notes before creating a new potentially billable task.
- Root cause: The provider terminal classifier originally did not distinguish explicit policy rejection, while the runner's bounded replacement path allowed generic upstream failures to submit again. The recovery controller then overloaded `safeSimplified=true` as an implicit input-mutation instruction instead of preserving the artist's current state.
- Fix: Classify explicit policy text as terminal `content_policy`, localize it at provider and lifecycle boundaries, and exclude it from automatic replacement. SKU recovery preserves the current free text and every structured fact, labels the explicit action `按当前描述重试`, places it beside the failure guidance, and warns that it creates two potentially billable outputs and may fail again when the reference image is unchanged. Legacy `safeSimplified=true` remains accepted but cannot delete user input.
- Regression test: `server/scripts/verifyProviderContracts.js` and `server/scripts/verifyAsyncGeneration.js` prove one provider call and sanitized persistence; the SKU compiler, service, HTTP, and UI verifiers prove complete input preservation, one user-triggered two-slot group, direct UI submission, visible fee/risk copy, and no automatic retry.
- Verification: `node server/scripts/verifyProviderContracts.js`; `node server/scripts/verifyAsyncGeneration.js`; `node server/scripts/verifyGenerationUi.js`; `node server/scripts/verifySkuImagePromptCompiler.js`; `node server/scripts/verifySkuImageService.js`; `node server/scripts/verifySkuImageHttp.js`; `node server/scripts/verifySkuImageUi.js`; `npm.cmd run encoding:check`
- Evidence: `fada93e`, `9798e15`, `f6fe2dd`, `b418c7a`, `242a078`, `223ee60`
- Follow-up evidence (2026-11-12): Production read-only records showed three `gpt-image-2.5-flare` Jobs rejected with `Your request did not pass content safety review`, each with `attemptCount=3`, while 31 same-day Jobs succeeded. `providerTransport.js` did not recognize this explicit rejection and returned `upstream`, reproducing the misleading `图片生成服务暂时异常，请稍后重试；若持续出现，请联系管理员。` copy locally. Add only the explicit rejection phrase to the existing policy classifier. The real adapter regression in `verifyProviderContracts.js` failed before the repair and passed afterward, including localized output and non-retryable classification. `node server/scripts/verifyProviderContracts.js` (102 cases), `node server/scripts/verifyAsyncGeneration.js` (100 cases), and `node server/scripts/verifyGenerationUi.js` (129 cases) passed. This is a local working-tree repair; production was not changed and no real provider request was submitted. The provider response does not identify which input triggered review or prove an actual billing amount.
- Expanded read-only audit (2026-11-12): The running `dca20613446573c61b32458353a832028a75e08b` code was verified against tracked Git blobs. All seven failed Jobs then present that day and two matching success controls were reconstructed with the deployed adapter and real stored image reads, intercepting every provider upload and generation call. Stored hashes, full image decode, uploaded bytes, reference order and preserved user text all passed. Both failure/success pairs had equal request hashes after replacing temporary reference URLs with image-content hashes. Direct status queries for all seven existing upstream tasks returned HTTP 200, terminal `failed`, `reason=content_policy_violation`, and empty `param`. Six fresh container connections returned HTTP 404 from the APIMart root; the initial diagnostic-client compatibility failures occurred before network I/O and are excluded. These observations do not establish which moderation rule fired or that historical networking was always healthy. Legacy HTTP request bodies and temporary upload URLs were not retained, so reconstruction is not a historical wire capture. A separate GPT size-field contract mismatch was found, as described below; it is not demonstrated to cause these policy rejections.
- Superseding retry decision (2026-11-12): After review of the same-input success controls and possible repeated input charges, the user explicitly selected `保留最多 3 次自动尝试`. For legacy generation, keep accurate content-policy classification but permit bounded replacement after an explicit terminal failed status. The slot budget is at most three total attempts even when failure categories change or the configured maximum is higher; lower configured limits and the identity pipeline's no-replacement rule remain effective. Transport-level policy retries remain disabled, avoiding a nested submission multiplier. RED/GREEN integration cases cover second/third-attempt success, exhausted attempts, configured five capped at three, mixed `content_policy -> content_policy -> upstream`, and configured one. The five-file production-based candidate is `4b6fe782e63bfcf8e784f7c0383eedddaa1c9c4f`; Provider, async, UI, generation state, model selection, scheduler, independent review and the clean exact hotfix checker passed. This supersedes earlier no-automatic-replacement wording for legacy policy rejections. Production remains unchanged pending exact release, Git push, release-backup and route-refresh gates; the read-only host check also reports a 79% disk warning with 8.2 GiB available.
- Confirmed: `2026-08-18`
- Supersedes: None

## `生成超过 3 分钟，请重试`

- Module: `server/services/generationDeadline.js`, `server/services/generationRunner.js`, `generationLifecycle.js`, `skuImageWorkspace.js`
- Trigger: Any APIMart generation slot remains unfinished for 180000 milliseconds from its first submission start.
- Error signature: At 179999 milliseconds the slot is active; at 180000 milliseconds it becomes terminal `timeout` with `生成超过 3 分钟，请重试`.
- Misleading wrapper: Earlier timeout copy mixed connection, polling, and revision timeout meanings, and an accepted task could remain in recovery beyond the user-visible limit.
- Root cause: The runner enforced revision budgets and a longer recovery window but had no exact per-slot generation deadline spanning submission, polling, waiting recovery, saving, and restart recovery.
- Fix: Race provider work against the earlier revision or generation deadline, cap recovery scheduling at that deadline, and enforce the same boundary after restart. Reload the latest slot before failure so an accepted upstream task and its provider status remain attached; manual retry resets the local three-minute window and polls only that original task instead of submitting a new paid request.
- Regression test: `server/scripts/verifyGenerationState.js` proves the 179999/180000 boundary; `server/scripts/verifyAsyncGeneration.js` proves terminal localized timeout, retained accepted-task identity, and one original-task poll after manual retry; UI verifiers prove stable copy without raw errors.
- Verification: `node server/scripts/verifyGenerationState.js`; `node server/scripts/verifyAsyncGeneration.js`; `node server/scripts/verifyGenerationUi.js`; `node server/scripts/verifySkuImageUi.js`; `npm.cmd run encoding:check`
- Evidence: `b8862fb`, `9798e15`
- Confirmed: `2026-08-18`
- Supersedes: None

## 线上仍显示 `生成超过 3 分钟，请重试`，且 APIMart 默认请求先于新 deadline 终止

- Module: `server/services/generationDeadline.js`, `server/providers/apimartProvider.js`, `generationLifecycle.js`, `server/scripts/verifyGenerationState.js`, `server/scripts/verifyProviderContracts.js`, `server/scripts/verifyGenerationUi.js`, `server/scripts/verifySkuImageUi.js`
- Trigger: 图片生成进入 `timeout` 失败分类，或未配置 `APIMART_TIMEOUT_MS` 的 APIMart 提交请求持续等待。
- Error signature: 页面仍显示 `生成超过 3 分钟，请重试`；服务端未接单槽位 deadline 为 300000 毫秒，APIMart 默认请求超时也为 300000 毫秒，均短于要求的 360000 毫秒。
- Misleading wrapper: 固定的三分钟 UI 文案与服务端五分钟 deadline 不一致；若只把提示改成六分钟，Provider 仍可能在第五分钟抢先超时。
- Root cause: 生成 deadline、APIMart 默认请求超时和前端安全提示分别硬编码，之前只调整了服务端 deadline，没有同步其余消费者，导致线上行为和文案发生漂移。
- Fix: 将未接单生成 deadline 与 APIMart 默认请求超时统一为 360000 毫秒，并把所有 `timeout` 用户提示统一为 `生成超过 6 分钟，请重试`；已接单任务继续保留原任务 ID 并使用三十分钟恢复窗口。
- Regression test: `server/scripts/verifyGenerationState.js` 证明 359999/360000 毫秒边界和服务端提示；`server/scripts/verifyProviderContracts.js` 通过真实 Provider 配置路径证明默认请求信号为 360000 毫秒；生成 UI 与 SKU UI 验证器证明终态提示统一且不泄漏原始错误。上述断言在修改前失败、修改后通过。
- Verification: `npm.cmd run verify:generation-state`; `npm.cmd run verify:generation-ui`; `npm.cmd run verify:sku-image-ui`; `npm.cmd run verify:providers`; `npm.cmd run verify:async-generation`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Observed working-tree RED/GREEN evidence on `2026-08-27`.
- Confirmed: `2026-08-27`
- Supersedes: `生成超过 3 分钟，请重试`

## `生成超过 6 分钟，请重试` 在实际 19.8 秒的 APIMart 连接失败后出现

- Module: `generationLifecycle.js`, `server/providers/providerTransport.js`, `server/services/generationDeadline.js`, `server/scripts/verifyGenerationUi.js`, `server/scripts/verifySkuImageUi.js`
- Trigger: APIMart 图片请求在取得上游任务 ID 之前发生短时连接超时，生成槽被记录为 `failureCategory=timeout`，但没有 `providerStatus=timeout`。
- Error signature: 槽位从 `startedAt` 到 `completedAt` 仅 19.8 秒，持久化错误为“连接 APIMart 超时，请检查代理或网络后重试”，页面却显示“生成超过 6 分钟，请重试”；人工重试后可正常接单并成功。
- Misleading wrapper: `timeout` 同时表示传输层连接超时和生成期限到期，前端未检查 Provider 状态便把两者统一渲染为六分钟超时。
- Root cause: `slotStatusCopy()` 对所有 `failureCategory=timeout` 无条件返回六分钟文案，覆盖了后端已经保存的短时 APIMart 连接失败语义。
- Fix: 只有带有期限终态 `providerStatus=timeout` 的槽显示“生成超过 6 分钟”；未接单的传输层 `timeout` 使用固定且脱敏的“连接 APIMart 超时，请重试”，不渲染原始上游错误。
- Regression test: `server/scripts/verifyGenerationUi.js` 和 `server/scripts/verifySkuImageUi.js` 分别覆盖未接单短时连接超时与期限终态；连接超时断言修复前得到六分钟文案并失败，修复后两类文案分别通过。
- Verification: `npm.cmd run verify:generation-ui`; `npm.cmd run verify:sku-image-ui`; `npm.cmd run verify:apimart-failure-recovery`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: 生产 Job `job_1788097504691_77e255611334` 的脱敏槽元数据与工作树 RED/GREEN 证据，日期 `2026-08-30`；未调用付费 Provider。
- Confirmed: `2026-08-30`
- Supersedes: `线上仍显示 生成超过 3 分钟，请重试，且 APIMart 默认请求先于新 deadline 终止` 中“所有 timeout 统一显示六分钟”的部分

## 点击“重试此图”后仍显示 `生成超过 6 分钟，请重试`

- Module: `server/services/generationRunner.js`, `server/routes/generationJobs.js`, `suiteStudio.js`
- Trigger: 套图图位已经以 `failureCategory=timeout` 和 `providerStatus=timeout` 进入终态失败，用户点击该图位的“重试此图”。
- Error signature: 重试请求成功返回后，图位立即再次显示“生成超过 6 分钟，请重试”；失败记录保留旧的 `startedAt`，并可能继续保留旧的 `upstreamTaskId`。
- Misleading wrapper: 前端按钮、HTTP 重试请求和图位状态更新都看起来成功，容易误判为 APIMart 再次生成失败；实际可能没有新的 Provider 提交，因为调度器先用旧开始时间判定新图位已超时。
- Root cause: `retryGenerationSlot()` 曾只检查 `upstreamTaskId` 和 `providerStatus`，没有排除已经是 `failed` 的终态图位；即使终态重试已改为清除旧上游任务号，重置分支仍遗漏 `startedAt`。`markSlotSubmitting()` 会保留非空开始时间，导致调度器在重新提交前立即触发旧的六分钟 deadline。
- Fix: 仅对 `polling` 或 `waiting_recovery` 状态恢复已有上游任务；终态失败重试清除旧任务号和旧开始时间并重新排队，由新的提交动作建立新的 deadline。
- Regression test: `server/scripts/verifyAsyncGeneration.js` 新增终态 APIMart 超时重试场景，显式写入早于六分钟的旧开始时间；修复前重试立即失败，修复后以新的 Provider 提交完成，并与 99 项异步生成检查一起通过。
- Verification: `node server/scripts/verifyAsyncGeneration.js`; `node server/scripts/verifyGenerationUi.js`; `node server/scripts/verifySkuImageUi.js`; `node server/scripts/verifySuiteStudioV2.js`; `node server/scripts/verifyProviderContracts.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `git diff --check`
- Evidence: `2026-09-28` 本地 PostgreSQL 记录显示重试后的失败图位保留了前一天的 `startedAt`；工作树 RED/GREEN 回归证据。
- Confirmed: `2026-09-28`
- Supersedes: None

## `verify:postgres` requires retired SQLite migration artifacts

- Module: `server/scripts/verifyPostgresStorage.js`, `server/scripts/verifyHttpApi.js`
- Trigger: Run `npm.cmd run verify:postgres` on the current PostgreSQL-only repository.
- Error signature: First `Cannot find module 'better-sqlite3'`, then `SQLite-to-PostgreSQL migration command should exist` if the undeclared package is installed temporarily.
- Misleading wrapper: The PostgreSQL server and isolated database are healthy; the failure appears to be a PostgreSQL storage failure but occurs in stale verifier setup.
- Root cause: Commit `4094c4e` retired SQLite runtime support, the migration command, and `better-sqlite3`, but `verifyPostgresStorage.js` kept importing that package and asserting the deleted migration and an older HTTP verifier driver contract.
- Fix: Verify the current PostgreSQL tables, repository round trip, isolated HTTP PostgreSQL database setup, and child-server driver directly; remove checks for retired SQLite artifacts.
- Regression test: `server/scripts/verifyPostgresStorage.js` itself now creates an isolated PostgreSQL database, checks `records` and `generation_slot_claims`, round-trips a current record, and checks current HTTP verifier wiring.
- Verification: `npm.cmd run verify:postgres`; `git diff --check`
- Evidence: `4094c4e` plus inspected RED/GREEN working-tree evidence on `2026-08-18`.
- Confirmed: `2026-08-18`
- Supersedes: None

## `verify:prompt-visual-provider` fails with `proxy_unavailable` under an inherited Qwen proxy

- Module: `server/scripts/verifyPromptVisualAnalyzerProvider.js`, `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/config/promptModelRoles.js`
- Trigger: Run `npm.cmd run verify:prompt-visual-provider` with `PROMPT_PROVIDER_QWEN_PROXY_URL` inherited from the environment while the wrapper test replaces `globalThis.fetch` with its deterministic response.
- Error signature: `Visual analyzer network request failed` with `failureCategory: proxy_unavailable` at `analyzeThroughWrapper`.
- Misleading wrapper: The failure appears to be a Qwen provider or proxy outage, but an offline verifier has escaped its mocked transport and made a real network attempt.
- Root cause: The wrapper fixture saved and replaced the Qwen base URL and API key but left the inherited proxy URL active. `selectPromptFetch` therefore selected `undici.fetch` for proxy mode instead of the fixture's `globalThis.fetch`, bypassing the deterministic transport.
- Fix: Include `PROMPT_PROVIDER_QWEN_PROXY_URL` in the fixture's saved environment, clear it for the mocked wrapper call, and restore it afterward.
- Regression test: `server/scripts/verifyPromptVisualAnalyzerProvider.js` installs an unreachable inherited proxy before the wrapper call and proves all 51 cases still complete through the deterministic response.
- Verification: `npm.cmd run verify:prompt-visual-provider`; the same command after loading the repository `.env`
- Evidence: Observed RED (`proxy_unavailable`) and GREEN (51 cases) verifier output on `2026-08-19`.
- Confirmed: `2026-08-19`
- Supersedes: None

## `verify:http` exits before health when identity creative is enabled with mock providers

- Module: `server/scripts/verifyHttpApi.js`, `server/config/validateRuntimeConfig.js`, `server/providers/generationProvider.js`
- Trigger: Run the HTTP verifier with `PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=true` while its single FRAME child retains mock Provider values.
- Error signature: Before health, startup reports both `AI_PROVIDER=apimart is required when identity_creative_v1 is enabled` and `APIMART_IMAGE_SIZE_PARAMETER must equal aspect_ratio when identity_creative_v1 is enabled`; the discarded single-child configuration then fails legacy generation with `apimart image generation failed with nano-banana-pro: Image asset URL is not supported`.
- Misleading wrapper: The first failure looks like health or HTTP-fixture startup instability, while the later image error appears to be a mock-generation failure.
- Root cause: Identity Creative validates global APIMart startup configuration. Supplying it to the one shared child makes `generationProvider` resolve `process.env.AI_PROVIDER` before a legacy Job's `modelConfig.provider=mock`, so legacy mock Jobs enter APIMart request preparation.
- Fix: Run the identity planning/replanning assertions in an APIMart-configured child that creates zero image-generation Jobs, then run legacy generation and fidelity assertions in a separate mock-only child; each child owns its port, PostgreSQL database, storage directory, process, and cleanup boundary.
- Regression test: `server/scripts/verifyHttpApi.js` runs the two sequential phases; identity ends with zero image-generation Jobs and legacy completes mock generation plus mock fidelity, reporting 49 cases and `phases: ["identity", "legacy"]`.
- Verification: PowerShell `$envFile = 'C:\Users\EDY\Desktop\project_demo-main\.env'; Get-Content -LiteralPath $envFile | ForEach-Object { if ($_ -match '^\s*([^#=\s]+)\s*=\s*(.*?)\s*$') { $name = $matches[1]; $value = $matches[2]; if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1, $value.Length - 2) }; [System.Environment]::SetEnvironmentVariable($name, $value, 'Process') } }; npm.cmd run verify:http`; `npm.cmd run encoding:check`; `git diff --check`.
- Evidence: Observed startup RED plus the discarded single-child Provider-precedence RED; observed 49-case two-phase GREEN on `2026-08-19`.
- Confirmed: `2026-08-19`
- Supersedes: None

## 单图或套图生成提示素材无效，私有对象返回 `Private object is temporarily unavailable`

- Module: `server/services/referenceAssetAvailability.js`, `server/services/referenceAssetService.js`, `server/services/assetService.js`, `server/services/generationService.js`, reference/task asset records and local private object storage
- Trigger: 从素材库选择，或在已有任务中继续使用一条数据库记录仍存在、但 `server/storage/objects` 中对应本地对象已经缺失的产品图或参考图，再提交单图或套图生成。
- Error signature: 私有对象读取返回 `Private object is temporarily unavailable`；单图任务可能停在 `draft` 且没有任务素材或 Generation Job；套图的多个图位可能全部显示 `Image asset is unavailable`；旧流程后续也可能包装为参考图无效。
- Misleading wrapper: 图片记录、文件名和缩略图 URL 仍能出现在素材库，令用户以为图片内容有效；供应商侧的参考图错误隐藏了实际缺失发生在本地私有对象边界。
- Root cause: 素材库列表和 `createAssetsFromReferenceLibrary()` 曾只验证数据库记录与工作区归属；第一次修复覆盖了素材库选择与复用，但已有任务的 Generation Job 创建仍只验证素材记录属于任务，没有验证 `storageType=local` 的 `objectKey` 或旧 `/uploads/...` 文件实际存在，因此套图可把同一失效素材传播到多个 Provider 请求。
- Fix: 在素材库读取边界过滤缺失对象、在任务复用写入前再次校验，并在统一的 `createGenerationJob()` 入口对所有输入素材做最后一次可用性预检；失效时在 Job 入库和 Provider 调用前返回 `IMAGE_ASSET_UNAVAILABLE` 和重新上传提示。不删除失效记录或历史任务数据。
- Regression test: `server/scripts/verifyReferenceLibrary.js` 覆盖失效素材库记录；`server/scripts/verifyAsyncGeneration.js` 创建只有 task asset 记录、没有本地对象的输入素材，证明创建 Job 前拒绝且 Job 数不变；`server/scripts/verifyPromptSuiteGeneration.js` 证明共享产品图失效时不会产生部分套图 Jobs。
- Verification: `node server/scripts/verifyAsyncGeneration.js`; `node server/scripts/verifyPromptSuiteGeneration.js`; `node server/scripts/verifyPrivateImageConsumers.js`; `node server/scripts/verifyStoredImageUpload.js`; `node server/scripts/verifyProviderContracts.js`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: Inspected PostgreSQL task/error-event records for `error_1788416619870_1e9f815be907`; confirmed `asset_1788344315621_882ef41528a6` retained a local object key while its object and metadata were absent; observed the Generation Job regression fail before the repair and pass afterward on `2026-09-03`.
- Confirmed: `2026-09-03`
- Supersedes: None
## 对话单图反复产生空草稿，删除当前草稿后跳回首页

- Module: `app.js`, `singleConversationWorkspace.js`, `workspaceCoordinator.js`, `workspaceTaskList.js`
- Trigger: 重新登录后点击对话单图导航，或删除当前对话草稿。
- Error signature: 侧栏积累“未命名对话式单图”；删除后切换到首页；删除界面提交期间旧工作区保存可能重新写入已删除草稿。
- Misleading wrapper: 删除界面已更新，但旧工作区身份尚未撤销。
- Root cause: 导航直接调用新建草稿；删除回调固定进入 `request`；删除流程先提交界面变化再撤销协调器中的任务身份，留下旧视图保存窗口。
- Fix: 导航恢复最近已有对话，无历史时使用不持久化的空白输入区；首次发送携带输入与附件创建协调草稿；删除先撤销工作区再提交界面，留在对话模块；空白输入区不清理其他对话的内存分区。
- Regression test: `server/scripts/verifyConversationDraftLifecycle.js` 覆盖重复进入不创建草稿、恢复已有任务、首发输入投影和删除提交期间不重建草稿；`server/scripts/verifySingleConversationContext.js` 覆盖首发附件保留、空白输入区清空及其他任务状态保留。输入投影和删除时序断言均在修复前失败、修复后通过。
- Verification: `npm.cmd run verify:multi-task-workspace-ui`; `npm.cmd run verify:workspace-coordinator`; `npm.cmd run verify:single-conversation`; `npm.cmd run verify:workspace-drafts`; `node server/scripts/verifySingleConversationPromptUi.js`; `node server/scripts/verifySidebarNavigation.js`; `git diff --check`。
- Evidence: 2026-10-14 本地工作树自动回归；未部署，未修改线上数据。
- Confirmed: 2026-10-14
- Supersedes: None

## 切回 main 后已发布的 Mint UI 不再显示

- Module: `index.html`, `assets/mint-ui/`, local HTTP server
- Trigger: UI 提交仅在功能分支，工作区切换到尚未接入该提交的 main，本地服务仍运行并读取当前工作区文件。
- Error signature: `/?ui=mint` 返回的 HTML 缺少 `/assets/mint-ui/boot.js`；实际运行入口没有新版资源。
- Misleading wrapper: 浏览器已打开的页面仍保留之前的新版 DOM，让磁盘版本与当前显示结果看似一致。
- Root cause: 功能分支上的 UI 提交未合入当前运行的主分支，URL 参数不能加载不存在的脚本。
- Fix: 将 UI 提交独立合入 main，保留字体库与画布文字功能；记录主分支专用回退快照和新版标签。
- Regression test: `.local/ui-release-20261026/verify-live-entry.cjs` 检查实际 HTTP 入口、三个 UI 资源及两个新增画布控件；`server/scripts/verifyUiThemeSwitch.js` 检查主题切换。
- Verification: HTTP 检查先失败 `Served index must load boot.js`，接入后通过；主题切换 8 项通过；浏览器重新加载后显示 Mint 工作区。
- Evidence: UI 接入提交 `814d3d9d`；接入前快照 `codex/ui-before-mint-main-20261026`；`docs/operations/2026-10-26-mint-ui-release.md`。
- Confirmed: 2026-10-26
- Supersedes: None

## 对话发送箭头和停止方块在圆形按钮中向上偏移

- Module: `styles.css`, `assets/mint-ui/theme.css`, `#singleConversationSubmit`
- Trigger: 以零字号隐藏按钮文字，使用 Grid 放置图标伪元素。
- Error signature: 实际 3000 样式的截图测量显示箭头向上偏 3 CSS 像素、停止方块向上偏 5 CSS 像素；390、768、1440 宽度均复现。
- Misleading wrapper: `place-items:center` 只居中各自网格区域，未保证可见图标位于整个按钮中心。
- Root cause: 隐藏文字仍参与布局并占据行高，伪元素与匿名文字网格项分处不同区域。
- Fix: 图标伪元素改为相对按钮圆心绝对定位，使用 `left/top:50%` 和 `translate(-50%,-50%)`；同步实际运行目录并更新主题资源版本。
- Regression test: `.local/conversation-stop/check-centering.cjs --live` 对真实 HTTP 样式生成截图并测量深色图标像素边界；修复前偏移断言失败，修复后两种状态、三个宽度的横纵偏移均为零。
- Verification: `node .local/conversation-stop/check-centering.cjs --live`; `node .local/conversation-stop/verify-live.cjs`; `node .local/conversation-stop/verify-browser-live.cjs`; CSS diff whitespace 检查。
- Evidence: 2026-11-11 本地 3000 实际资源和按钮截图核验通过，停止点击验证使用模拟请求。
- Confirmed: 2026-11-11
- Supersedes: None

## 本地修改已验证，但 3000 端口仍显示旧版对话按钮

- Module: `singleConversationWorkspace.js`, `assets/mint-ui/boot.js`, `index.html`, local server launcher
- Trigger: 在主目录修改并验证功能，而 3000 服务由启动脚本切换到另一个修复工作区运行。
- Error signature: 实际 HTTP 返回的对话脚本、主题 CSS 不包含 `is-stopping`，与主目录文件不同。
- Misleading wrapper: 当前目录测试通过，容易被误认为浏览器访问的运行实例已经更新。
- Root cause: 运行入口使用独立修复工作区，主目录修改不会自动同步；主题资源另有七天缓存，未变更 URL 时可继续显示旧样式。
- Fix: 检查端口进程命令和启动脚本工作目录，仅同步本次功能并保留修复工作区已有改动；更新入口、主题和相关脚本版本号，确认活动生成任务为零后重启本地实例。
- Regression test: `.local/conversation-stop/verify-live.cjs` 比对实际 HTTP 与运行目录文件并检查资源版本；修复前因缺少停止控件失败，修复后通过。`.local/conversation-stop/verify-browser-live.cjs` 使用实际 3000 页面与模拟生成请求验证显示及点击停止。
- Verification: 运行目录 `npm run verify:single-conversation-stop`; `node server/scripts/verifyWorkspaceCoordinator.js`; `node server/scripts/verifyConversationDraftLifecycle.js`; 主目录 `node .local/conversation-stop/verify-live.cjs`; `node .local/conversation-stop/verify-browser-live.cjs`。
- Evidence: 2026-11-11 检查原进程实际使用 `suite-evidence-repair/project_demo-main`；同步后本地健康版本带 `conversation-stop-local` 标记，HTTP 和浏览器验证通过。仅更新本地 3000；未调用真实生成服务。
- Confirmed: 2026-11-11
- Supersedes: None

## 上传较大图片显示 `Unexpected server error`，生成失败直接显示上游英文

- Module: `server/middleware/upload.js`, `server/utils/response.js`, `server/index.js`, `app.js`, `generationLifecycle.js`, `singleOutputState.js`, `singleConversationWorkspace.js`, `skuImageWorkspace.js`, `suiteStudio.js`, `templateApply.js`
- Trigger: 上传达到线上单张 10485760 字节限制的图片，或查看已分类的生成失败。
- Error signature: 上传接口原始错误为 `LIMIT_FILE_SIZE / File too large`，响应却为 500 和 `Unexpected server error`；部分生成入口直接显示 `lastErrorMessage` 或 `errorMessage`。
- Misleading wrapper: 上传尺寸超限被包装为服务器异常，用户无法区分图片问题、账号问题和生成服务故障。
- Root cause: Multer 超限错误具有 `code` 但没有 `status`，最终错误处理器要求二者同时存在，否则回退为通用 500；单图终态和 SKU 图部分分支绕过统一分类文案。
- Fix: 在响应边界按明确代码、已知校验原因和实际上传配置生成中文原因与操作建议，超限返回 413，日志保留原始异常；对话/普通单图、SKU、套图、模板及修改汇总统一使用分类提示，保留明确的接口拒绝原因与保真失败语义，未知原因明确标注未知，浏览器断网提示先确认操作结果。
- Regression test: `server/scripts/verifyUserFacingErrors.js` 使用真实上传中间件与最终错误处理器验证 10 MiB 前一字节、临界点和后一字节；检查图片/账号错误分类、单图/SKU 分类、原始错误不外露和非 JSON/断网反馈。超限修复前为 500、分类修复前显示上游原文，修复后通过。
- Verification: `node server/scripts/verifyUserFacingErrors.js`; `node server/scripts/verifyGenerationUi.js`; `node server/scripts/verifySkuImageUi.js`; `node server/scripts/verifyProductCardHttp.js`; `node server/scripts/verifyStoredImageUpload.js`; `node server/scripts/verifyFileUploadUi.js`; `node server/scripts/verifyGenerationState.js`; `node server/scripts/verifyHttpApi.js`; `node server/scripts/verifyAsyncGeneration.js`; `npm.cmd run encoding:check`; `git diff --check`。
- Evidence: 2026-10-26 线上脱敏日志中 14:55–15:06 的五次上传超限，以及本地 RED/GREEN 回归；本次代码尚未部署。
- Confirmed: 2026-10-26
- Supersedes: None

## 生成任务失败有审计记录，错误中心没有历史记录；底层网络异常丢失

- Module: `server/services/generationService.js`, `server/repositories/postgresRepository.js`, `server/services/errorEventService.js`, `server/services/generationFailureDiagnostics.js`, `server/providers/openaiCompatibleProvider.js`
- Trigger: PostgreSQL 模式下生成图位失败，或参考图上传、任务提交、状态查询抛出被多层包装的网络异常。
- Error signature: `generation.failed` 审计存在，但按相同 Job/Slot 查询错误中心为零条；最终只剩 `pre_tls_network` / `ECONNRESET` 和通用提示，底层异常链缺失。
- Misleading wrapper: 实时错误通知能到达前端，但不代表历史事件已经落库；通用用户提示也不代表原始连接错误已保存。
- Root cause: `failSlot()` 将错误事件追加到通用数据库快照；PostgreSQL 增量保存刻意排除 `errorEvents`，因此该事件仅被广播。Provider 重新创建异常时又未保留 `cause`。
- Fix: 图位状态和审计提交后调用已有 `recordErrorEvent()` 专用持久化入口，沿用保留期限和数量上限，成功保存后广播。Provider 包装保留异常链，诊断边界仅提取最多六层名称、代码和脱敏消息，移除 URL、地址、凭证及请求内容，保存到图位、审计和错误历史，支持导出。
- Regression test: `verifyGenerationErrorPersistence.js` 使用独立 PostgreSQL 测试库验证失败历史持久化、独立进程读取、配置数量上限和 Job/Slot 关联；`verifyGenerationTransportDiagnostics.js` 覆盖嵌套异常、AggregateError、循环、长度上限与敏感信息脱敏；已有网络恢复验证覆盖上传、提交、状态查询包装。
- Verification: `npm run verify:error-events`（通过已有验证入口包含新检查）；`node server/scripts/verifyAsyncGeneration.js`（99）；`node server/scripts/verifyProviderContracts.js`（102）；`node server/scripts/verifySuiteNetworkRecovery.js`；`npm run encoding:check`；`git diff --check`。
- Evidence: 2026-10-27 脱敏交叉查询确认 24 条失败审计对应零条错误历史；本地分别观察到缺失历史、丢失 cause、配置上限不生效的 RED，修复后 GREEN。修复提交 `9a5c85a3f404d65b3770f6b20119a060f056929c` 已于 2026-10-28 上线，10:23 CST 验证版本、运行代码摘要和脱敏检查一致；当时上线后尚无自然生成失败，未制造线上错误。此条记录日志缺陷修复，不将 Mihomo 秒断根因标记为已解决。
- Confirmed: 2026-10-28
- Supersedes: None

## 套图自动修正后仍因品牌水印与清晰可读要求冲突而失败

- Module: `server/services/suiteDesignReview.js`, `server/services/suiteOntologyPipelineService.js`, `server/agents/suiteStyleContractAgent.js`, `server/visualOntology/slotCreativePlan.js`, `server/visualOntology/slotCopy.js`
- Trigger: 新套图生成的设计检查拒绝品牌水印等具体排版处理，进入唯一一次自动修正。
- Error signature: `SUITE_DESIGN_REVIEW_FAILED`；`product_detail` 报 `faintly watermarked` 与品牌 `spelled exactly and legible` 冲突，尚未提交图片生成。
- Misleading wrapper: “自动修正”实际上只传递检查意见，没有携带上一轮实际被检查的设计；不表示已经对冲突表达做过定点修改。
- Root cause: `prepareSuiteDesign()` 丢弃上一轮设计，仅将问题字符串交给下一次完整重建。各策划任务无法对照原风格、文案和排版修改。L3 的 `productContext` 还遗漏 L0 的 `mustAppear`，导致必显品牌的准确可读要求未完整传递至具体排版。
- Fix: 在原有两轮上限内将前一轮实际契约、文案和已清理排版分别传给对应策划阶段，明确修改冲突表达并保留无关决定。向 L3 传递 `mustAppear`，明确必显品牌不能以模糊水印替代。最终设计检查及失败不提交图片的限制保留。
- Regression test: `server/scripts/verifySuiteDesignFlow.js` 注入淡水印排版及检查拒绝，验证修正请求包含上一轮被检查的设计和必显品牌要求，最终入队 Prompt 不含被拒绝水印处理；检查持续失败时仍不增加图片任务。缺失修正上下文断言修复前失败、修复后通过。
- Verification: `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteNameVisibility.js`; `node server/scripts/verifySuiteStyleContract.js`（109）; `node server/scripts/verifySuiteOntologyPipeline.js`（129）; `node server/scripts/verifySuiteConsistencyGate.js`（82）; 修改文件的 `git diff --check`。
- Evidence: 本地 2026-10-28 11:24:35 CST 的 `/api/suite-studio/generate` 错误记录及工作区 RED/GREEN 回归。本项证明修正上下文传递缺陷已修复；不将离线模型响应桩等同于真实 Qwen 出图验收，也不涵盖独立的网络超时问题。
- Confirmed: 2026-10-28
- Supersedes: None

## 本地套图准备等待近十分钟：重复 PNG 上传与 Qwen 检查深度思考

- Module: `server/agents/suiteVisualContext.js`, `server/config/promptModelRoles.js`
- Trigger: 本地新套图使用两张产品图和四张参考图，Qwen 串行生成风格、文案、排版并检查；被拒绝后进入现有整套修正轮次。
- Error signature: 2026-10-28 13:48:25 创建任务，13:58:16 返回 `SUITE_DESIGN_REVIEW_FAILED`，总等待约 9 分 51 秒，尚无图片 Generation Job。
- Misleading wrapper: 统一显示“正在生成”和“通常需要 2–4 分钟”，不能区分提示词准备、检查、整套修正和实际图片生成。
- Root cause: 具体排版先前关闭 Qwen 深度思考，但复用风格角色的设计检查及文案没有关闭。本次最后一次检查实际 usage 为 completion_tokens=3539，其中 reasoning_tokens=3115、text_tokens=423。另一路将所有参考图转成无损 PNG 并在每次模型请求中重复附带；本次单轮图片 base64 约 17.59 MB，对应本地任务到 APIMart 的同一代理连接累计上传约 123.6 MB。串行四阶段、可选结构修复及整套重做进一步累计耗时。现有记录不能还原每个历史阶段的精确耗时，不能将全部延迟归于代理或思考。
- Fix: 为 APIMart Chat Completions 的 Qwen 风格和文案角色同样发送 enable_thinking=false。分析副本保留 1600 像素上限，不透明图使用 quality=90、4:4:4 的 JPEG，带 alpha 的图继续使用 PNG；存储原图与最终生图素材保持不变，设计门禁和修正轮数保持不变。最初设计检查也复用快速配置；同日后续真实质量对照发现误判，最终检查已独立恢复默认推理，参见“白底节日套图反复被设计检查拒绝，修正照抄旧方案”，风格/文案/排版仍使用快速模式。
- Regression test: `server/scripts/verifySuiteDesignQuality.js` 分别观察到 PNG 格式断言及风格调用 enable_thinking 缺失的 RED；修改后 GREEN。检查实际请求体、非 Qwen 协议隔离、颜色容差、透明 alpha 和源 Buffer 不变。
- Verification: `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifyPromptAgentProvider.js`（79）; `node server/scripts/verifySuiteOntologyPipeline.js`（129）; `node server/scripts/verifySuiteNameVisibility.js`; 修改文件的 `git diff --check`。同组本地资产离线测量每次图片请求由 17590168 字节降为 2433458 字节，减少 86.2%。
- Evidence: 本地任务 task_1793166505112_dbb2a893ce49、只读数据库与 Mihomo 连接统计、短时运行诊断采集的真实 response usage；诊断断点已移除且本地 inspector 已关闭。没有为验证重复提交收费模型或生图请求，不能据离线体积与参数检查承诺真实总耗时恢复到四分钟。
- Confirmed: 2026-10-28
- Supersedes: None

## 最终套图检查断连显示原因未确认，已完成的策划被整次丢弃

- Module: `server/agents/openaiCompatibleTemuPromptAgent.js`, `server/services/suiteDesignReview.js`, `server/services/errorEventService.js`
- Trigger: 套图完成风格、文案和排版后，最终 Qwen 设计检查等待响应时发生连接中断。
- Error signature: `/api/suite-studio/generate` 返回 500 / `INTERNAL_ERROR`；底层记录 `failureCategory=network`、`Prompt agent request failed: 代理链路或 APIMart 上游网络连接异常。`，栈位于 `reviewSuiteDesign()`；没有图片 Generation Job。
- Misleading wrapper: 页面显示“服务器暂时无法完成本次操作，原因尚未确认”，隐去了已经确认的失败阶段和网络类别。
- Root cause: 通用结构化 Prompt 请求只恢复已确认的 pre-TLS 连接失败，遇到不明确的 socket 断连按原策略立即抛出；最终设计检查没有独立的有限恢复逻辑，导致检查前的已完成设计一并失去。异常包装又丢弃原始 cause 与传输代码，并且缺少供 HTTP 边界识别的 status/code。历史记录不能还原本次具体传输代码，不能确认是代理节点还是 APIMart 上游主动断开。
- Fix: 仅在最终文字设计检查中对 network/timeout 复用相同请求恢复一次；第一次检查和 JSON 格式修复共用一次网络恢复预算。认证、验证、代理未启动和底层已处理的 pre-TLS 失败不增加重试；通用 Prompt 请求和图片计费提交的重试策略保持不变。耗尽后返回明确的 503 / `SUITE_DESIGN_REVIEW_UNAVAILABLE` 和“方案检查连接中断、尚未提交图片生成”。结构化请求保留 cause 及安全格式传输代码，错误历史仅持久化白名单代码与 `suite_design_review` 阶段。
- Regression test: `server/scripts/verifySuiteDesignQuality.js` 注入真实结构化请求边界的 `UND_ERR_SOCKET`，验证相同请求恢复、只构建设计一次、持续失败仅两次请求、格式修复共用预算、503 中文反馈、cause 保留及安全诊断落入错误事件。首次断连及格式修复断连分别观察到 RED，修改后 GREEN。
- Verification: `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifyPromptAgentProvider.js`（79，含通用 socket 请求仍只提交一次）；`node server/scripts/verifyErrorEvents.js`（40）；`node server/scripts/verifyUserFacingErrors.js`；修改文件的 `git diff --check`。
- Evidence: 本地任务 `task_1793181320100_ad37f136db18` 17:55:20 创建，错误 `error_1793181448615_6478d6f6ef7d` 于 17:57:28 CST 记录；只读查询显示此时段零个图片任务。三次无凭证、不计费的 APIMart GET 连通性检查返回 HTTP 404，耗时 2458/471/467ms，只能证明检查时可连接，不证明长请求稳定。本次验证没有重复调用真实模型或生图服务，未更改代理路由；不将恢复与诊断修复等同于底层网络根因已解决。
- Confirmed: 2026-10-28
- Supersedes: None

## 未勾选额外品牌或品名后，产品包装原有印刷被抹除

- Module: `suiteStudio.js`, `server/services/suiteOntologyPipelineService.js`, `server/visualOntology/promptSegmentCompiler.js`, `server/agents/suiteStyleContractAgent.js`, `server/visualOntology/slotCreativePlan.js`, `server/visualOntology/slotCopy.js`, `server/services/suiteDesignReview.js`
- Trigger: 生成套图时取消品牌名或产品名选项，产品身份图中的包装本身带有品牌、Logo 或产品名印刷。
- Error signature: 成功生成的产品外形保留，但瓶身与包装上的原有印刷变为空白；提示词包含 `Do not display any brand names ... including on the photographed packaging` 或 `Do not display the product name anywhere`。
- Misleading wrapper: “展示品牌 / 产品名称”被实现为擦除产品印刷，用户实际要求仅是不在画面额外添加名称或 Logo。
- Root cause: 两个开关同时删除 L0 的 brand_name/packaging_text 身份锁与包装文字事实，并在中英文编译、风格、排版、检查及二次修改指令中明确排除包装上的名字。无文案时的 `Set no text at all` 以及所有文字必须为英文的命令，也没有区分原始印刷与额外文案。
- Fix: 所有开关组合都保留完整产品身份锁和已知包装印刷事实；开关仅约束产品之外额外添加的品牌、Logo、品名标题或文案。四个策划/检查阶段、中英文提示词及二次修改统一要求保留原有印刷，不擦除、遮盖、替换或翻译；无文案和语言设置只约束新增叠加文案。界面改为“额外添加品牌 / 产品名称”，明确提示包装原有印刷始终保留。保持开关字段、默认值、草稿兼容与勾选时的名称校验。
- Regression test: `verifySuiteNameVisibility.js` 覆盖四种组合的身份锁、包装文字事实、必显品牌独立控制、中英文指令、四个模型阶段、无文案语言范围、草稿恢复、二次修改和真实浏览器控件；观察到关闭开关删除 brand_name 身份锁的 RED，修复后 GREEN。`verifySuiteDesignFlow.js` 验证新语义传递到完整入队链路，`verifySuitePipeline.js` 检查无文案只禁止额外文字。
- Verification: `node server/scripts/verifySuiteNameVisibility.js`; `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifySuitePipeline.js`（185）；`node server/scripts/verifySuiteStudioV2.js`（365）；`node server/scripts/verifySuiteOntologyPipeline.js`（129）；修改文件的 `git diff --check`。
- Evidence: 2026-10-28 用户提供的已完成六图截图显示瓶身印刷被抹除，代码中可直接追溯到去除包装文字的指令；本地四组合 RED/GREEN 和浏览器回归通过。此次未新增收费生图请求，不将规则及离线验证等同于新生成图片的逐字保真验收。此前记录中的“隐藏品名”从本项起均指不额外添加品名，原包装印刷继续保留。
- Confirmed: 2026-10-28
- Supersedes: None

## 套图六个图位逐张等待：本地同任务并发配置为一

- Module: 本地 `.env`, `server/services/generationRunner.js`, `server/services/generationScheduler.js`
- Trigger: 用户希望一套六张同时提交生成，但本地同任务图位排队逐张启动。
- Error signature: 同一套图只有一个正在处理的图位，其余保持 queued；并发数不是供应商完成顺序造成的错觉。
- Misleading wrapper: 代码和示例默认已经是总并发 12、同任务 6，但本地显式环境配置覆盖为总并发 4、同任务 1。
- Root cause: 调度器按任务 ID 执行 `GENERATION_TASK_CONCURRENCY` 限制；六个独立 Job 仍属于同一个任务。创建 Job 的短暂数据库顺序写入不要求等待图片完成，逐张等待来自运行时同任务并发上限。
- Fix: 按用户要求将本地总并发与同任务并发均设为 6，沿用现有队列、任务租约和重复入队保护。多套图共享总计六个执行位，不修改其他生成入口或供应商计费提交的重试策略。
- Regression test: 使用本地实际环境构建真实 `createGenerationScheduler()`，六个图位由同一个完成屏障阻塞；旧配置只启动 1 个，观察到 `1 !== 6` 的 RED，新配置在任何图位完成前启动全部 6 个，GREEN。没有调用真实生图服务。
- Verification: 实际环境六并发屏障检查；`node server/scripts/verifyGenerationScheduler.js`（21）；`node server/scripts/verifyAsyncGeneration.js`（99，含同任务六并发、重复提交保护与中断恢复）。
- Evidence: 2026-10-28 本地非敏感配置读取确认为 4/1，修改后 6/6，屏障实测 startedTogether=6；实际队列只读观察同任务一张 polling、其余 queued。等待当时任务处理结束并确认活动任务为零后，19:02 后重启本地服务加载配置，健康检查 status=ok。配置只针对本地，未部署生产。
- Confirmed: 2026-10-28
- Supersedes: None

## FRAME 登录约八小时后失效，无法覆盖九小时工作时段

- Module: `server/services/sessionService.js`, `server/config/validateRuntimeConfig.js`, `.env.example`, `deploy/env/production.env.example`
- Trigger: 登录后持续保留页面，超过原有八小时 Cookie 有效期再执行需要登录的操作。
- Error signature: HTTP `401` / `UNAUTHORIZED`，登录框提示“请先登录后再继续操作”。
- Misleading wrapper: 看起来像每天定时或午夜强制退出；已确认的代码路径是从登录起计算八小时有效期，未发现按日退出逻辑。
- Root cause: 会话默认 `maxAge=28800000`，生产启动校验与会话选项均拒绝其他值；未启用 rolling Cookie，因此后台请求不能延长浏览器中最初的 Cookie 有效期。
- Fix: 默认值及环境示例改为 `32400000`（九小时）；生产校验同时接受旧八小时配置与新九小时配置，但新程序的生产 Cookie 统一使用九小时，使受保护环境可以维持旧值以兼容旧镜像恢复。成功登录后重建会话，避免已有 Cookie 的 `originalMaxAge` 继续沿用八小时；旧 SID 立即失效。保留安全属性与主动退出、账号停用、密码重置的失效机制；发布后重新登录获取新 Cookie。
- Regression test: `verifyPostgresSessions.js` 通过真实 HTTP 响应检查跨午夜的九小时 Cookie 到期时间，模拟登录后八小时五十九分钟仍可读取会话；修复前到期时间少一小时的断言 RED，修复后 GREEN。`verifyRuntimeConfig.js` 先观察到九小时生产配置被拒绝，再验证修复后接受该配置。
- Verification: `node server/scripts/verifyPostgresSessions.js --unit`; `node server/scripts/verifyPostgresSessions.js`（独立临时 PostgreSQL，重启与失效检查通过并已清理）；`node server/scripts/verifyRuntimeConfig.js`; `node server/scripts/verifyProductionSecurity.js`; `node server/scripts/verifyProductionArtifacts.js`; `node server/scripts/checkEncoding.js`。安全检查退出零，但其既有错误事件持久化路径出现测试数据库密码认证警告，不把该路径计为已验证。
- Evidence: 2026-11-09 工作区 diff 与上述 RED/GREEN；本项只证明八小时配置不足九小时，不能单独解释“刚登录不久又弹框”。18:22 CST 生产版本 `78104f433196d930611f4708aa6cc1c1d2443a20` 独立验收通过：公网与回环健康、精确归档及运行代码一致，生产 Cookie 选项实测为九小时且安全属性保留；原受保护八小时配置未改，数据库容器未更换，备份及临时凭据清理通过。证据为 `/srv/frame/logs/auth-postverify-78104f43-1794219740.json`；用户刷新并重新登录取得新 Cookie，不将配置验收表述为已观察九小时的真实线上时长。
- Confirmed: 2026-11-09
- Supersedes: None

## 重新登录后旧请求返回 401，错误清空新登录并再次弹框

- Module: `app.js` 的 `apiRequest`, `createUnauthorizedSessionTransition`, `loadCurrentUser`
- Trigger: 登录前或旧登录中的请求尚未完成，新登录已成功，旧请求随后才返回 401；或启动时的旧 `/api/auth/me` 响应晚于新登录返回。
- Error signature: 登录成功并关闭登录框后，旧请求又清空 `currentUser` 并弹出“请先登录后再继续操作”；旧用户查询成功响应也能覆盖新用户。
- Misleading wrapper: 登录框文案看起来像新会话过期，实际可能是旧请求在客户端覆盖了新状态。
- Root cause: API 请求未捕获其所属登录状态的 epoch，401 处理直接清除响应到达时的当前身份；`loadCurrentUser` 在成功和异常分支也无条件更新当前用户。
- Fix: 请求发起时捕获现有工作区会话 epoch，401 与启动用户查询只接受 epoch 仍匹配的响应；`updateAuthUI` 在启动任何异步操作前递增 epoch，覆盖同账号重新登录以及“未登录→登录→退出→未登录”的旧响应回写。当前会话发出的真实 401 仍正常清空认证并提示登录。
- Regression test: `server/scripts/verifyAuthSessionUi.js` 运行实际 API 与登录、退出函数，控制响应顺序，覆盖匿名请求、同账号旧请求、启动用户查询的 401 与成功响应，以及退出后的旧成功/失败响应；观察到旧请求清空新登录及退出后恢复旧用户的 RED，修复后六场景 GREEN，并检查当前会话真实 401 仍退出登录。
- Verification: `node server/scripts/verifyAuthSessionUi.js`（6）；`node server/scripts/verifyMultiTaskWorkspaceUi.js`（162）；`node server/scripts/verifyPostgresSessions.js --unit`（31）；`node server/scripts/verifyRuntimeConfig.js`（38）。
- Evidence: 2026-11-09 本地 RED/GREEN；原线上前端含相同的无会话上下文 401 处理。管理员错误日志有全站认证失败记录，但没有与该用户登录成功时间及请求先后顺序的关联证据，不能据此把本项认定为用户全部频繁弹框的唯一原因。18:22 CST 已发布 `78104f433196d930611f4708aa6cc1c1d2443a20`；运行镜像内六个客户端竞态场景、运行源文件摘要、公网与回环健康均通过，独立验收记录为 `/srv/frame/logs/auth-postverify-78104f43-1794219740.json`。
- Confirmed: 2026-11-09
- Supersedes: None

## 新套图方案反复被拒绝：证据规则互相覆盖、英文文案漏检与细节画面缺少对应

- Module: `server/visualOntology/slotRoleCards.js`, `slotCopy.js`, `slotCreativePlan.js`, `promptSegmentCompiler.js`, `server/services/suiteDesignReview.js`, `suiteOntologyPipelineService.js`, `server/agents/promptResponseContracts.js`
- Trigger: 新套图同时选择核心卖点、细节和对比图；输入包含套装配置、便携卖点及中文场景描述。
- Error signature: `SUITE_DESIGN_REVIEW_FAILED`；核心卖点被强制要求真人使用结果；英文支持文案夹带中文；细节文案提到收纳袋但画面没有对应；开盒/合盒或两种妆效被当作使用前后。
- Misleading wrapper: “自动修正后仍未达标”是最终门禁结果；不意味着图片供应商生成失败，也不意味着此前一次修改已统一所有阶段的证据定义。
- Root cause: L3及编译器在同时存在细节图时覆盖角色卡，将所有核心卖点改成必须提供使用结果；最终审核也有相同的全局规则。文案校验只检查形状/长度，细节布局没有逐条文案到画面的映射。固定BEFORE/AFTER标签只修了名字，没有确认对比对象、状态和依据。新增契约若未同步示例、规范化图位ID或检查自由文本，还会产生字段冲突与校验绕过。
- Fix: 核心卖点按批准卖点选择真实配置、便携或使用证据；英文新增文案在进入布局前做ASCII语言检查并复用已有一次修复。细节布局逐条返回copyRef/view，缺失、重复、未知引用进入原有修复。对比图仅允许同一真实使用部位的使用前后，明确依据不足则跳过；其余图位继续，只有对比图且不足则明确失败。有效图位同步至布局、编译、审核及入队。同步JSON示例和版本，在检查前规范化图位及旧instanceId，将新增画面说明纳入额外文字检查。
- Regression test: `verifySuiteEvidenceContracts.js` 验证对比依据、ID空格与旧ID绕过、漏收纳袋修复及映射进入最终Prompt；`verifySuiteDesignQuality.js` 验证六类英文文案混入中文进入有限修复及核心证据不被覆盖；`verifySuiteDesignFlow.js` 验证六变五、仅对比不足零Job、细节修复耗尽即使模型审核通过也零Job。
- Verification: `node server/scripts/verifySuiteEvidenceContracts.js`; `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifySuitePipeline.js`（185）; `node server/scripts/verifySuiteOntologyPipeline.js`（129）; `node server/scripts/verifySuiteConsistencyGate.js`（82）; `node server/scripts/verifySuiteStyleContract.js`（109）; `node server/scripts/verifySuiteNameVisibility.js`; `node server/scripts/verifyPromptContractRunner.js`（12）; `node server/scripts/verifyPromptCopyAgent.js`（26）; `node server/scripts/verifySuiteStudioV2.js`（365）; `node server/scripts/checkEncoding.js`; `git diff --check`。
- Evidence: 2026-11-10 用户提供的线上错误与卖点/风格截图；隔离工作树RED/GREEN和独立代码复审；本地候选 `0bf18391905b87987a08f39278929bf1761a19d7`，基于线上 `275b72ddfa9b30467e5a3c2af3a1379bf0db0541`。所有本次模型响应均为本地mock，无真实模型或生图请求；不能据此承诺真实模型不再误判或最终图片满足全部要求。本项截至记录时未上线。
- Confirmed: 2026-11-10
- Supersedes: None

## 新套图因事实文案或构图复用被重复检查强制拒绝

- Module: `server/services/suiteDesignReview.js`, `suiteOntologyPipelineService.js`, `server/visualOntology/slotCopy.js`, `slotCreativePlan.js`, `suiteConsistencyGate.js`
- Trigger: 核心卖点、主图或细节图复用真实套装/部件、支持文案、版式或图形；用户要求将差异化设计从硬门槛放宽为建议。
- Error signature: `SUITE_DESIGN_REVIEW_FAILED`，包含 `repeat the same supporting messages`、`版式雷同` 或 `图形装置雷同`；即使模型审核通过也会整套重做后失败。
- Misleading wrapper: 重复被当作缺少证据；用户可能误以为要改写卖点才能被接受。
- Root cause: `findSuiteCopyRepetition()` 被纳入阻断 `qualityIssues`；一致性检查将构图、图形及相邻背景复用标为fail，再被服务统一升级为阻断。文案、布局和审核还包含强制差异化指令，与允许真实部件复用冲突。
- Fix: 重复事实文案改为 `SUITE_COPY_REPETITION_ADVICE`；布局/图形/背景复用在gate中改warn，并将gate.warnings返回响应。文案、L3和审核统一允许复用，变化作为设计偏好。保留事实、显式要求、产品保真、细节对应、语言及已选定的同部位使用前后对比规则。
- Regression test: `verifySuiteDesignFlow.js` 先复现重复支持文案两轮拒绝，再复现同版式/图形两轮拒绝；修改后五个有效图位四阶段一次通过并返回文案和版式建议，未触发整套修复。`verifySuiteConsistencyGate.js` 验证三个复用判断为warn；`verifySuiteDesignQuality.js` 检查生成指令无旧强制求异规则。原有无依据使用步骤和修复耗尽零Job仍通过。
- Verification: `node server/scripts/verifySuiteDesignFlow.js`; `node server/scripts/verifySuiteDesignQuality.js`; `node server/scripts/verifySuiteEvidenceContracts.js`; `node server/scripts/verifySuiteConsistencyGate.js`（82）; `node server/scripts/verifySuitePipeline.js`（185）; `node server/scripts/verifySuiteOntologyPipeline.js`（129）; `node server/scripts/verifySuiteStyleContract.js`（109）; `node server/scripts/verifySuiteNameVisibility.js`; `node server/scripts/checkEncoding.js`; `git diff --check`。
- Evidence: 2026-11-10 本地两类RED/GREEN与独立复审；未推送候选已更新为 `8c08408817a17f606302f3dbdd4295dabce20db4`，替代本地未发布候选 `0bf18391905b87987a08f39278929bf1761a19d7`。本地3000服务健康及版本匹配后生效，生产未变；无真实模型或生图调用，新SHA尚未重新执行完整发布候选检查。
- Confirmed: 2026-11-10
- Supersedes: None

## 正常图片上传被误报损坏：图片识别组件的ESM依赖未解析

- Module: `server/middleware/validateImageUpload.js`、本地修复工作树依赖设置、`server/utils/response.js`既有错误映射
- Trigger: 从无node_modules的独立工作树启动本地服务，仅通过NODE_PATH借用主目录依赖，然后上传有效PNG。
- Error signature: 上传接口HTTP400 / VALIDATION_ERROR / `Image signature could not be read`；底层动态import(file-type)实际为ERR_MODULE_NOT_FOUND。
- Misleading wrapper: “图片文件可能已损坏，请重新导出图片后上传。”这次实际发生在组件加载阶段，并未检测图片字节。
- Root cause: NODE_PATH能够让CommonJS的sharp解析成功，却不用于file-type的动态ESM解析；原try同时包住组件加载和格式检测，所有异常都被转成图片签名不可读，导致服务依赖问题归咎于用户文件。
- Fix: 为本地工作树建立指向已安装项目依赖的node_modules Junction，使实际ESM解析成立。应用代码将组件加载与字节检测拆开：加载失败503 CONFIGURATION_ERROR并保留cause，实际字节检测异常仍按原VALIDATION_ERROR处理。保留格式、大小、解码、尺寸和动图像素限制。
- Regression test: `verifyStoredImageUpload.js`复制真实validator及errors到临时隔离fixture，CJS sharp通过NODE_PATH可用而ESM组件缺失；修改前观察到400!=503的RED，修改后status/code/cause及客户端不再提示损坏均GREEN。正常8×8 PNG在主目录通过而旧修复树失败，补依赖后修复树无需NODE_PATH即可通过。
- Verification: `node server/scripts/verifyStoredImageUpload.js`（24）；`node server/scripts/verifyMultiImageUpload.js`（48）；`node server/scripts/verifyUserFacingErrors.js`；`node server/scripts/verifySuiteDesignFlow.js`；`node server/scripts/verifySuiteDesignQuality.js`；`node server/scripts/verifySuiteEvidenceContracts.js`；`node server/scripts/checkEncoding.js`；`git diff --check`。
- Evidence: 本地error_1794359841745_3f6c65c199ab于2026-11-11 09:17:21 CST记录，前日也有相同上传错误。候选已更新为4586811d76b30a8cdc1aa65a6b6ef3d5b94b46fd，本地3000服务健康及版本一致，独立复审通过。测试使用程序生成的有效PNG和隔离HTTP测试；未通过浏览器重复上传用户原始文件，未调用真实模型或生图，生产未变。新SHA完整发布候选检查仍待执行。
- Confirmed: 2026-11-11
- Supersedes: None


## 对话点击停止等待取消确认，停止后旧任务图片重新出现

- Module: `singleConversationWorkspace.js`, `server/services/generationRunner.js`
- Trigger: 取消接口响应缓慢，已受理的图片任务仍在查询，或停止后重新打开任务。
- Error signature: `正在停止本轮生成…` 最长等待15秒；旧任务返回图片、重新恢复轮询或读取任务详情。
- Misleading wrapper: `正在停止`将后台取消同步与本地停止混为一个状态；排队取消不代表运行中的查询已中断。
- Root cause: 控制器等待服务器确认才进入stopped；runner只取消scheduler队列，没有将取消信号传入已运行的Provider请求。任务恢复将全部持久化版本和活动Job作为权威状态，遗漏本地及持久化停止轮次；恢复后的详情GET也未绑定取消信号。
- Fix: 点击后同步进入stopped并丢弃当前回调；按轮次保留停止标记，过滤旧Job及版本。后台取消保留独立确认/失败重试，不覆盖后续发送。runner按Job/slot保存执行AbortController并传递至查图、下载链路，取消后不再保存或重试该轮次；恢复详情GET使用同一取消信号。
- Regression test: `verifyConversationStop.js` 延迟取消确认的RED/GREEN与下一轮隔离；`--runner`真实Provider解析链路配合隔离HTTP替身，已发任务取消后信号中断、迟到URL零下载、无后续task-ID查询及版本写入。`verifyConversationStopUi.js`验证按钮立即恢复、重新打开不恢复旧Job/存储版本、详情读取中断、持久化停止标记及保留先前完成轮次。
- Verification: `node server/scripts/verifyConversationStop.js`; `node server/scripts/verifyConversationStop.js --server`; `node server/scripts/verifyConversationStop.js --runner`; `node server/scripts/verifyConversationStopUi.js`; `node server/scripts/verifyAsyncGeneration.js`（100）; `node server/scripts/verifyGenerationScheduler.js`（21）; `node server/scripts/verifyConversationDraftLifecycle.js`; `node server/scripts/verifyWorkspaceCoordinator.js`（105）; `node server/scripts/verifyProviderContracts.js`（102）; `node .local/conversation-stop/verify-live.cjs`; `git diff --check`。
- Evidence: 候选 `dca20613446573c61b32458353a832028a75e08b`，基于当前生产`1166381a16e23581560b2acf3ebb89efb62834ed`，仅5个相关文件。本地3000资源同步且服务已重启验证。测试均使用隔离数据和模拟网络，无付费模型请求；补丁已发布，线上运行代码/停止控制器/服务/执行器、公网与回环健康、备份、数据库身份及清理验收均通过。根权限证据 `/srv/frame/logs/conversation-postverify-dca20613.json`。
- Confirmed: 2026-11-12
- Supersedes: None

## APIMart GPT 请求发送 `aspect_ratio`，与当前文档要求的 `size` 不一致

- Module: `server/providers/apimartProvider.js`, `server/scripts/verifyProviderContracts.js`
- Trigger: 使用 GPT Image 2 或 GPT Image 2.5 Flare，运行环境共享配置为 `APIMART_IMAGE_SIZE_PARAMETER=aspect_ratio`。
- Error signature: 实际适配器重建的请求包含 `aspect_ratio`、没有 `size`；当前官方 GPT 接口文档使用 `size` 表达 auto/比例，`resolution` 表达小写像素档位。
- Misleading wrapper: 上游已受理且部分任务成功，不能据此认定所有请求字段符合当前接口契约；本项也不能据此被认定为内容审核拒绝的根因。
- Root cause: GPT 字段构建器复用了其他模型需要的全局比例字段配置，把共享 `aspect_ratio` 设置用于 GPT 接口。
- Fix: 仅 GPT 字段构建器固定输出 `size`，保持用户所选比例及 resolution；保留共享配置和 Nano/其他模型构建器。
- Regression test: 真实 APIMart 适配器在共享配置分别为 size/aspect_ratio 时，对两种 GPT 模型及上传参考图路径断言 size 正确、无 aspect_ratio；修复前以 GPT Image 2 的字段断言失败，修复后通过。
- Verification: `node server/scripts/verifyProviderContracts.js`; `node server/scripts/verifyAsyncGeneration.js`; `node server/scripts/verifyImageModelSelection.js`; `git diff --check -- server/providers/apimartProvider.js server/providers/providerTransport.js server/scripts/verifyProviderContracts.js`
- Evidence: 2026-11-12 本地 RED/GREEN 输出；生产只读重建请求与 [APIMart GPT Image 2.5 文档](https://docs.apimart.ai/en/api-reference/images/gpt-image-2.5/generation.md) 对照。仅本地工作区已修正，生产未发布，未新增真实 Provider 上传或付费生成。尚未通过实际生图证明字段修正影响输出尺寸或审核结果。
- Confirmed: 2026-11-12
- Supersedes: None
## 公共垫图模板库看起来按用户分开，其他用户的上传不出现

- Module: `templateDock.js`, `server/services/templateLibraryService.js`
- Trigger: 两个用户同时打开模板库，其中一个上传图片或修改分类，另一个继续使用原页面；多人并发维护同一库。
- Error signature: 重新展开仍显示旧图片数量；两个并发新增分类操作完成后，清单中只剩一个新增分类。
- Misleading wrapper: 页面各自持有旧快照，看起来像每个用户使用独立的模板库。
- Root cause: 服务端使用同一个 `assets/templates.json`，没有用户归属筛选。客户端只在首次加载及自身修改后读取清单，展开和 `refresh` 仅重新渲染；服务端多个读改写操作未串行化，会覆盖彼此的快照。
- Fix: 展开、窗口聚焦及页面恢复可见时重新读取公共库，展开可见期间每 15 秒同步；保留已选图片和滚动位置，忽略过期响应，后台暂时失败保留可用快照。按库目录串行执行分类、上传、删除及导入操作。
- Regression test: `verifyTemplateLibrarySync.js` 修复前复现另一用户上传后展开仍仅一张；`verifyTemplateLibraryConcurrent.js` 修复前复现并发新增分类丢失。修复后分别通过 10 项同步检查和 5 项并发检查。
- Verification: `npm.cmd run verify:template-library`; `npm.cmd run verify:template-library-ui`; `npm.cmd run encoding:check`; `git diff --check`
- Evidence: 本地候选 `1d7c42ce61f2d38663ba49ad2d1d81ce4e11bbf4`，尚未发布；2026-11-24 公共接口和服务器清单均为 229 张，原图和缩略图无缺失。用户指定账号已核对为有效 operator，数据库没有独立的模板集合；运行容器尚未挂载持久 assets 目录。已准备保留完整 assets 的发布迁移，真实 Linux 容器演练证明迁移、普通运行用户写入、容器替换及回滚均保留图片；部署前仍须完成新的准确版本授权，不得使用镜像初始库覆盖。
- Confirmed: 2026-11-24
- Supersedes: None
