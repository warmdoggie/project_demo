# Final Branch Review Fix Report

日期：2026-08-15

工作树：`C:\Users\EDY\Desktop\project_demo-main\.worktrees\chinese-prompt-review`

审查基线：`45bc55410315e9b56949aeb9dc9a680308691abd`

状态：四个 Important finding 已按 TDD 修复；brief 明确延后的两个 Minor 未处理。

## Finding 1：copy 碰撞破坏产品事实

### RED

- 先在 `verifyPromptCompiler.js` 增加真实行为覆盖：
  - 产品名 `Product Dimensions` 与 dimensions 默认 copy 同字；
  - approved claim `GLASS-LIKE SHINE` 与 approved copy 同字；
  - package original 与默认 copy 同字；
  - runtime 正文含 copy 0 次、1 次、2 次的行为；
  - direct、suite、regeneration 的 exact-copy 计数继续覆盖共用路径。
- 命令：`npm.cmd run verify:prompt-compiler`
- 首次结果：exit `1`，失败于 `Runtime assembly rejects ambiguous repeated English copy without deleting source text`，证明旧实现仍会静默归一化并删除第二个来源。
- 自审补测结果：exit `1`，失败于 `Runtime instruction refers to an existing matching original without relabeling its fact source`，证明旧指令仍会把合法事实原文误标成新增 copy 来源。

### GREEN

- 删除 compiler 对 `englishAdCopy` 的全局 `.split(copy).join("")`。
- 删除 runtime 的 `normalizeCopyOccurrences()`；0 次时在硬指令附加 exact literal，1 次时引用正文既有原文且不再附加 literal，2 次以上返回带 `occurrences` 的 `VALIDATION_ERROR`，不删除任何来源。
- `approvedClaims()` 同时服务 claim 渲染和 allowlist，碰撞 claim 不丢失。
- 最终命令：`npm.cmd run verify:prompt-compiler`，exit `0`，`{ "ok": true }`。

## Finding 2：Style IR 受控字段接受未映射值

### RED

- 在 `verifyPromptVisualIr.js` 对 `visualDensity`、`negativeSpace`、`viewAngle`、`contrast` 分别加入非法 token，并断言 `{ field, issueType: "enum", expected, actual }` 与 `repairable: true`。
- 在 provider 行为测试加入首答 `medium-low`、单次 repair 返回 `medium`、随后实际编译并本地化；另加两次都非法时终止。
- 命令与结果：
  - `npm.cmd run verify:prompt-visual-ir`：exit `1`，`medium-low` 被错误接受（`expected rejection`）。
  - `npm.cmd run verify:prompt-visual-provider`：exit `1`，只请求 1 次而未触发 repair（`Invalid Style IR enum is repaired exactly once`）。

### GREEN

- 在 `visualIrValidator.js` 增加与 `promptReviewLocalization` 现有键一致的四个精确 frozen allowlist，并通过 `controlledEnum()` 产出 repairable 结构化 issue。
- provider 首次非法后只 repair 一次；合法回复通过 validator，并在 compiler 中本地化为 `中等`；第二次仍非法时以 `VALIDATION_ERROR` 结束。
- 最终结果：`verify:prompt-visual-ir` exit `0`（21 cases）；`verify:prompt-visual-provider` exit `0`（22 cases）。

## Finding 3：pending reference-only claim 绕过语言门

### RED

- 加入三项 compiler 行为：pending `clinically proven` 出现在 user direction 必须失败；实际引用/渲染的 verified `VISIBLE RESULTS` 可保留；未渲染的 approved claim 不能成为全局豁免。
- 命令：`npm.cmd run verify:prompt-compiler`
- 结果：exit `1`，失败于 `Pending reference-only claim cannot bypass the generated Prompt language gate`。

### GREEN

- registry allowlist 只收 `lockLevel === "exact"` 的产品事实。
- claim allowlist 单独取当前 item 由 `approvedClaims()` 实际渲染的 verified/approved 值；未引用 claim 不放行。
- 最终命令：`npm.cmd run verify:prompt-compiler`，exit `0`。

## Finding 4：copy meaning 为英文、嵌入标签或保存后陈旧

### RED

- `verifyPromptBriefAndClaims.js`：中文 claim meaning 不含 UI 标签；English-only claim 必须返回诚实中文状态。
- `verifyPromptCompiler.js`：默认/approved meaning 只含 review 内容。
- `verifyPromptOptimization.js`：copy 不变保留 meaning；copy 改变原子失效；revision、reload 保持；fallback 与 changed 两种状态均不进入 runtime。
- `verifyPromptOptimizationUi.js`：reload 后 UI 自己渲染唯一 `中文释义：` 标签。
- 结果：brief-claims、compiler、optimization 均 exit `1`，分别命中嵌入标签、默认 meaning 带标签、stale meaning；UI characterization exit `0`。

### GREEN

- `approvedCopyMeaningMap()` 从含中文 source claim 提取中文 review 内容；English-only source 使用 `该英文文案对应已核验卖点，暂无中文释义，请人工复核。`。
- compiler 不再拼接 `审核释义：`；UI 保持标签所有权。
- `savePlanItemPrompt()` 比较 exact `englishAdCopy`：不变时保留 meaning；改变时在同一个 `updateDatabase()` item 更新和 revision 中写入 `英文文案已修改，中文释义需重新确认。`。
- 最终结果：brief-claims、compiler、optimization、optimization-ui 均 exit `0`。

## 完整验证

以下命令均在最终工作树上新鲜运行并 exit `0`：

1. `npm.cmd run encoding:check` — `Encoding check passed.`
2. `npm.cmd run verify:prompt-compiler` — ok
3. `npm.cmd run verify:prompt-contract-runner` — 12 cases
4. `npm.cmd run verify:prompt-visual-ir` — 21 cases
5. `npm.cmd run verify:prompt-visual-provider` — 22 cases
6. `npm.cmd run verify:prompt-brief-claims` — 9 cases
7. `npm.cmd run verify:prompt-optimization` — ok
8. `npm.cmd run verify:prompt-suite-generation` — 54 cases
9. `npm.cmd run verify:prompt-optimization-ui` — 190 cases
10. `npm.cmd run verify:prompt-golden-set` — 6 fixtures；fact coverage 1；unauthorized claim rate 0；deterministic recompile rate 1
11. `npm.cmd run verify:fidelity-provider` — 9 cases

辅助自检：`git diff --check` 无输出；敏感模式扫描未发现 copy 全局删除、`normalizeCopyOccurrences` 或 meaning 进入 `userPrompt`。

## 修改文件

- Production：
  - `server/agents/visualIrValidator.js`
  - `server/services/promptClaimRegistry.js`
  - `server/services/promptCompiler.js`
  - `server/services/promptExecutionPackage.js`
  - `server/services/promptOptimizationService.js`
- Behavior verification：
  - `server/scripts/verifyPromptBriefAndClaims.js`
  - `server/scripts/verifyPromptCompiler.js`
  - `server/scripts/verifyPromptOptimization.js`
  - `server/scripts/verifyPromptOptimizationUi.js`
  - `server/scripts/verifyPromptVisualAnalyzerProvider.js`
  - `server/scripts/verifyPromptVisualIr.js`
- Report：本文件。

## 提交与自检

- 单提交标题：`fix: close final prompt review findings`
- 精确 SHA 在提交完成后的任务回复中给出；commit 无法可靠内嵌自身 SHA（内容变化会改变 SHA）。
- `package-lock.json` 是进入本轮前已有的用户改动（仅 package name 变化），未修改、未暂存、未提交。
- direct 与 suite 均委托 `promptOptimizationService.startItemGeneration()`；regeneration 只改变 attempt/idempotency，三者继续共用 `appendEnglishAdCopyInstruction()`。
- 单次 contract repair 行为未扩展；第二次非法回复终止。
- 失败 replanning 保留既有 Prompt items 的原测试继续通过。
- meaning 只在 item/revision/UI review 元数据中流动，未参与 runtime `userPrompt` 拼装。
- 未增加依赖、迁移、provider、workspace 或无关重构；两个 deferred Minor 未触碰。

## 疑虑

无未解决功能疑虑。唯一工作树噪音是用户已有且明确排除的 `package-lock.json`，提交后仍会保持未暂存状态。

## User-authorized residual fix（2026-08-17）

范围：仅修复 Finding 2 残余的受控 Style IR token 空白绕过；未改 compiler、其他 Style 字段、其余 finding 或 deferred Minor。

### Review verification

- 代码路径确认：旧 `controlledEnum()` 先调用 `text()` 并以 trim 后值检查 allowlist，但 `validateStyleIr()` 忽略返回值、最终深拷贝原 IR，因此 `" medium"` 会验证通过并保留空白，随后 compiler 以不可 repair 的 `missing_localization` 失败。
- 技术结论：review finding 对当前代码成立；应在 validator boundary 要求 raw string 与 allowlist token exact 相等，不能写回或静默 trim。

### RED

- `verifyPromptVisualIr.js` 为四个 controlled fields 分别加入前/后空白 token：
  - `visualDensity: " medium"`
  - `negativeSpace: "top_left "`
  - `viewAngle: "\tfront_three_quarter"`
  - `contrast: "medium\n"`
- 每项断言 `VALIDATION_ERROR`、`repairable: true`、`issueType: "enum"`，且 `actual` 保留 raw 空白值；另以空串和非字符串 characterization 保护既有文本错误语义。
- provider 行为首答返回 `contrast: " medium"`，要求触发一次 structured enum repair 后以合法 `medium` 成功；另一路连续返回 `"medium "`、`" cinematic"`，要求单次 repair 后终止。
- RED 结果：
  - `npm.cmd run verify:prompt-visual-ir` — exit `1`，失败于 `styleIr.composition.visualDensity rejects an allowed token wrapped in whitespace: expected rejection`。
  - `npm.cmd run verify:prompt-visual-provider` — exit `1`，失败于 `Invalid Style IR enum is repaired exactly once`，证明旧实现只请求一次、没有 repair。

### GREEN

- `controlledEnum()` 仍先调用原 `text(value, field)`，所以空字符串、非字符串和长度错误继续使用既有文本错误语义。
- allowlist 改为检查原始 `value`，不依赖返回值、不写回、不 trim；空白包裹值以 repairable enum issue 返回，`actual` 保存原值。
- targeted GREEN：
  - `npm.cmd run verify:prompt-visual-ir` — exit `0`，27 cases。
  - `npm.cmd run verify:prompt-visual-provider` — exit `0`，22 cases；空白 token 单次 repair 成功，第二次非法回复终止。

### Final verification

- `npm.cmd run verify:prompt-visual-ir` — exit `0`，27 cases。
- `npm.cmd run verify:prompt-visual-provider` — exit `0`，22 cases。
- `npm.cmd run verify:prompt-compiler` — exit `0`。
- `npm.cmd run verify:prompt-optimization` — exit `0`。
- `npm.cmd run encoding:check` — exit `0`，`Encoding check passed.`
- 独立提交标题：`fix: require exact style IR enum tokens`；精确 SHA 在提交后的任务回复给出。
- `package-lock.json` 继续保持用户未暂存改动，不进入提交。
