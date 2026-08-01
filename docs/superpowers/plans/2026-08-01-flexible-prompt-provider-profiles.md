# 灵活生文供应商档案 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让三个实际生文角色分别选择 APIMart、千问官方或任意未来的 OpenAI Chat Completions 兼容供应商，并删除旧的全局供应商回退和两个未使用角色。

**Architecture:** `promptModelRoles.js` 根据角色环境变量解析供应商档案，所有非 Mock 角色复用一个 OpenAI 兼容传输层。公开 Agent 入口只负责按角色选择 Mock 或兼容传输层，传输层的元数据和错误始终使用解析出的真实供应商身份。

**Tech Stack:** Node.js 22、CommonJS、原生/Undici `fetch`、项目现有脚本式契约测试。

## Global Constraints

- 只保留 `visual_analyzer`、`creative_planner`、`copy_agent` 三个运行中角色。
- 不读取或回退到旧的 `PROMPT_AGENT_PROVIDER/BASE_URL/API_KEY/PATH/PROXY_URL`。
- `mock` 不需要供应商档案或模型；空角色供应商保持未配置，不能等同于 `mock`。
- 非 Mock 供应商必须符合 OpenAI Chat Completions 兼容协议。
- 供应商标识只允许 ASCII 字母、数字、下划线和连字符；连字符映射为环境变量下划线。
- 不修改生图链路中的 `AI_PROVIDER`、`APIMART_API_KEY`、`APIMART_BASE_URL`、`APIMART_IMAGE_MODEL`。
- 不写入真实地址、模型或 API Key；`.env.example` 中等待用户填写的字段保持空值。
- 不执行未获授权、可能产生费用的真实模型调用。

---

### Task 1: 按角色解析供应商档案

**Files:**
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `server/config/promptModelRoles.js`
- Modify: `server/config/providerReadiness.js`
- Modify: `server/config/validateRuntimeConfig.js`

**Interfaces:**
- Produces: `providerEnvPrefix(provider): string | null`
- Produces: `isValidPromptProviderId(provider): boolean`
- Produces: `getPromptRoleConfig(role, env): PromptRoleConfig`
- Produces: `getPromptRoleReadiness(role, env): { status, role, provider, missing, invalid }`
- Produces: `assertPromptRoleReady(role, env): PromptRoleConfig`
- `PromptRoleConfig` contains `provider`, `providerKey`, `model`, `modelKey`, `baseUrl`, `apiKey`, `path`, `proxyUrl`, and existing role capability flags.

- [ ] **Step 1: 写入失败的配置契约测试**

在 `server/scripts/verifyRuntimeConfig.js` 中用下面的角色/档案配置替换旧的全局生文配置断言，并保留现有生图与运行配置断言：

```js
const mixedPromptEnv = {
  VISUAL_ANALYZER_PROVIDER: "apimart",
  VISUAL_ANALYZER_MODEL: "apimart-vision-model",
  CREATIVE_PLANNER_PROVIDER: "qwen",
  CREATIVE_PLANNER_MODEL: "qwen-planner-model",
  COPY_AGENT_PROVIDER: "mock",
  PROMPT_PROVIDER_APIMART_BASE_URL: "https://apimart.example.test/v1",
  PROMPT_PROVIDER_APIMART_API_KEY: "apimart-secret",
  PROMPT_PROVIDER_QWEN_BASE_URL: "https://qwen.example.test/v1",
  PROMPT_PROVIDER_QWEN_API_KEY: "qwen-secret"
};

const visual = getPromptRoleConfig("visual_analyzer", mixedPromptEnv);
expect(visual.provider === "apimart", "Visual analyzer selects APIMart independently");
expect(visual.baseUrl === mixedPromptEnv.PROMPT_PROVIDER_APIMART_BASE_URL, "Visual analyzer resolves the APIMart profile");

const planner = getPromptRoleConfig("creative_planner", mixedPromptEnv);
expect(planner.provider === "qwen", "Creative planner selects Qwen independently");
expect(planner.baseUrl === mixedPromptEnv.PROMPT_PROVIDER_QWEN_BASE_URL, "Creative planner resolves the Qwen profile");

const custom = getPromptRoleConfig("creative_planner", {
  CREATIVE_PLANNER_PROVIDER: "future-gateway",
  CREATIVE_PLANNER_MODEL: "future-model",
  PROMPT_PROVIDER_FUTURE_GATEWAY_BASE_URL: "https://future.example.test/v1",
  PROMPT_PROVIDER_FUTURE_GATEWAY_API_KEY: "future-secret"
});
expect(custom.provider === "future-gateway", "A future compatible provider needs no code registration");
expect(custom.path === "/chat/completions", "Compatible profiles default the chat path");

const mockCopy = getPromptRoleReadiness("copy_agent", { COPY_AGENT_PROVIDER: "mock" });
expect(mockCopy.status === "MOCK" && mockCopy.missing.length === 0, "Mock copy needs no profile or model");

const emptyPlanner = getPromptRoleReadiness("creative_planner", {});
expect(emptyPlanner.missing.includes("CREATIVE_PLANNER_PROVIDER"), "An empty role does not fall back to mock");

const missingQwenKey = getPromptRoleReadiness("creative_planner", {
  CREATIVE_PLANNER_PROVIDER: "qwen",
  CREATIVE_PLANNER_MODEL: "qwen-planner-model",
  PROMPT_PROVIDER_QWEN_BASE_URL: "https://qwen.example.test/v1"
});
expect(missingQwenKey.missing.includes("PROMPT_PROVIDER_QWEN_API_KEY"), "Readiness names the resolved profile key");

const invalidProvider = getPromptRoleReadiness("creative_planner", {
  CREATIVE_PLANNER_PROVIDER: "qwen official"
});
expect(invalidProvider.invalid.includes("CREATIVE_PLANNER_PROVIDER"), "Invalid provider identifiers are rejected");

let removedRoleError;
try { getPromptRoleConfig("patch_agent", {}); } catch (error) { removedRoleError = error; }
expect(removedRoleError?.code === "CONFIGURATION_ERROR", "Unused patch role is removed");
```

- [ ] **Step 2: 运行配置测试并确认按预期失败**

Run: `npm run verify:config`

Expected: FAIL，因为当前实现仍读取 `PROMPT_AGENT_PROVIDER` 和 `PROMPT_AGENT_*` 档案，且仍注册 `patch_agent` 与 `evaluator`。

- [ ] **Step 3: 实现最小角色和档案解析**

将 `server/config/promptModelRoles.js` 的角色表缩减为三个角色，并增加明确的 Provider Key：

```js
const ROLE_SPECS = Object.freeze({
  visual_analyzer: Object.freeze({ providerKey: "VISUAL_ANALYZER_PROVIDER", modelKey: "VISUAL_ANALYZER_MODEL", requiresImages: true, structuredOutput: true }),
  creative_planner: Object.freeze({ providerKey: "CREATIVE_PLANNER_PROVIDER", modelKey: "CREATIVE_PLANNER_MODEL", requiresImages: false, structuredOutput: true }),
  copy_agent: Object.freeze({ providerKey: "COPY_AGENT_PROVIDER", modelKey: "COPY_AGENT_MODEL", requiresImages: false, structuredOutput: true })
});

function isValidPromptProviderId(provider) {
  return /^[a-z0-9_-]+$/i.test(String(provider || ""));
}

function providerEnvPrefix(provider) {
  if (!isValidPromptProviderId(provider)) return null;
  return `PROMPT_PROVIDER_${String(provider).toUpperCase().replace(/-/g, "_")}`;
}
```

`getPromptRoleConfig()` 必须只使用角色选择和动态档案：

```js
const provider = value(env, roleSpec.providerKey).toLowerCase();
const prefix = providerEnvPrefix(provider);
return {
  role,
  provider,
  providerKey: roleSpec.providerKey,
  model: value(env, roleSpec.modelKey),
  modelKey: roleSpec.modelKey,
  baseUrl: prefix ? value(env, `${prefix}_BASE_URL`) : "",
  apiKey: prefix ? value(env, `${prefix}_API_KEY`) : "",
  path: prefix ? value(env, `${prefix}_PATH`) || "/chat/completions" : "/chat/completions",
  proxyUrl: prefix ? value(env, `${prefix}_PROXY_URL`) : "",
  requiresImages: roleSpec.requiresImages,
  structuredOutput: roleSpec.structuredOutput
};
```

`getPromptRoleReadiness()` 的规则必须是：空 Provider 缺少 `<ROLE>_PROVIDER`；`mock` 直接返回 `MOCK`；非法 Provider 填入 `invalid`；真实 Provider 缺少模型、档案 Base URL 或 API Key 时返回这些动态环境变量名。`assertPromptRoleReady()` 在 `READY` 和 `MOCK` 时返回配置，其他状态继续抛出 `PROMPT_AGENT_CONFIGURATION_ERROR`。

删除 `providerReadiness.js` 中固定的 `PROMPT_AGENT_REQUIRED_KEYS`。`validateRuntimeConfig.js` 删除固定 Provider 白名单和全局默认值，仅对已经填写的三个 `*_PROVIDER` 调用 `isValidPromptProviderId()` 做语法检查；留空不阻止服务启动。

- [ ] **Step 4: 运行配置契约测试并确认通过**

Run: `npm run verify:config`

Expected: PASS，输出 JSON 中 `ok: true`，并且错误文本不包含任何测试 API Key。

- [ ] **Step 5: 提交配置解析改动**

```powershell
git add server/config/promptModelRoles.js server/config/providerReadiness.js server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js
git commit -m "feat: resolve prompt providers per role"
```

---

### Task 2: 将 APIMart 专用命名改为通用兼容传输层

**Files:**
- Create: `server/agents/openaiCompatibleTemuPromptAgent.js`
- Create: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Create: `server/agents/openaiCompatiblePromptCopyAgent.js`
- Delete: `server/agents/apimartTemuPromptAgent.js`
- Delete: `server/agents/apimartPromptVisualAnalyzer.js`
- Delete: `server/agents/apimartPromptCopyAgent.js`
- Modify: `server/services/singlePromptDraftService.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`
- Modify: `server/scripts/verifyPromptVisualAnalyzerProvider.js`
- Modify: `server/scripts/verifyPromptCopyAgent.js`
- Modify: `server/scripts/verifyPromptContractRunner.js`

**Interfaces:**
- Preserves: `planSlots(input)`, `planSlotsWithConfig(input, config)`, `selectPromptFetch(config, implementations)`, `classifyPromptProviderFailure(status, message)`.
- Preserves: `analyzeProductWithConfig`, `analyzeStyleWithConfig`, `suggestCopiesWithConfig`, and their public runtime wrappers.
- Adds to compatible config: `provider: string`; direct low-level tests that omit it receive transport identity `openai-compatible`.

- [ ] **Step 1: 先改测试导入并增加真实供应商身份断言**

将三个供应商契约脚本改为导入 `openaiCompatible*` 文件。在各自成功和失败用例中向配置加入 `provider: "qwen"` 或 `provider: "apimart"`，并增加以下等价断言：

```js
expect(result.meta.provider === "qwen", "Planner metadata retains the configured provider");
expect(forbidden.provider === "qwen", "Planner errors retain the configured provider");
```

视觉分析和文案测试分别断言 `result.meta.provider` 与授权失败错误中的 `provider`。至少保留一个 APIMart 用例，证明两个供应商身份可以共用同一传输实现。

- [ ] **Step 2: 运行三个测试并确认按预期失败**

Run: `npm run verify:prompt-agent-provider`

Expected: FAIL，找不到 `openaiCompatibleTemuPromptAgent.js`。

Run: `npm run verify:prompt-visual-provider`

Expected: FAIL，找不到 `openaiCompatiblePromptVisualAnalyzer.js`。

Run: `npm run verify:prompt-copy-agent`

Expected: FAIL，找不到 `openaiCompatiblePromptCopyAgent.js`。

- [ ] **Step 3: 重命名兼容传输层并传播 Provider 身份**

将三个原 APIMart 文件移动到新的 `openaiCompatible*` 文件名，保持请求、合约和重试逻辑不变。每个请求函数开头解析：

```js
const provider = String(config.provider || "openai-compatible").trim().toLowerCase();
```

把这三个文件中用于生文传输的所有 `provider: "apimart"`、`error.provider || "apimart"` 和同义局部变量改为 `provider`。运行时包装函数必须把 `assertPromptRoleReady()` 或 `getPromptRoleConfig()` 返回的完整角色配置传入低层函数。

更新 `singlePromptDraftService.js` 和测试脚本的导入路径。不要修改 `server/providers/apimartProvider.js` 或图片生成的 `server/providers/openaiCompatibleProvider.js`。

- [ ] **Step 4: 运行传输层契约测试并确认通过**

Run: `npm run verify:prompt-agent-provider`

Expected: PASS。

Run: `npm run verify:prompt-visual-provider`

Expected: PASS。

Run: `npm run verify:prompt-copy-agent`

Expected: PASS。

Run: `npm run verify:prompt-contract-runner`

Expected: PASS。

- [ ] **Step 5: 提交通用传输层改动**

```powershell
git add server/agents server/services/singlePromptDraftService.js server/scripts/verifyPromptAgentProvider.js server/scripts/verifyPromptVisualAnalyzerProvider.js server/scripts/verifyPromptCopyAgent.js server/scripts/verifyPromptContractRunner.js
git commit -m "refactor: generalize prompt compatible transport"
```

---

### Task 3: 按角色路由、更新示例配置和真实接口检查

**Files:**
- Modify: `server/agents/temuPromptAgent.js`
- Modify: `server/agents/promptVisualAnalyzer.js`
- Modify: `server/agents/promptCopyAgent.js`
- Modify: `server/services/promptPlanningRun.js`
- Modify: `server/scripts/verifyPromptAgentLive.js`
- Modify: `server/scripts/verifyImageProcessingHttp.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyProductCardHttp.js`
- Modify: `server/scripts/verifyProductRetouchHttp.js`
- Modify: `server/scripts/verifyPromptOptimization.js`
- Modify: `server/scripts/verifyPromptSuiteGeneration.js`
- Modify: `server/scripts/verifySinglePromptDraft.js`
- Modify: `.env.example`

**Interfaces:**
- `getPromptAgent()` resolves `creative_planner`.
- `getPromptVisualAnalyzer()` resolves `visual_analyzer`.
- `getPromptCopyAgent()` resolves `copy_agent`.
- `verifyPromptAgentLive.js` checks the resolved `creative_planner` profile and never assumes APIMart.

- [ ] **Step 1: 增加角色路由回归断言**

在现有路由相关验证中明确设置不同角色，例如：

```js
process.env.VISUAL_ANALYZER_PROVIDER = "mock";
process.env.CREATIVE_PLANNER_PROVIDER = "mock";
process.env.COPY_AGENT_PROVIDER = "mock";
```

在 `verifyPromptAgentLive.js` 可测试的配置函数中断言返回的 `provider`、`baseUrl`、`apiKey`、`model` 和 `path` 全部来自 `assertPromptRoleReady("creative_planner")`，而不是任何旧全局环境变量。

- [ ] **Step 2: 运行路由相关测试并确认按预期失败**

Run: `npm run verify:prompt-optimization`

Expected: FAIL，因为公开入口仍读取 `PROMPT_AGENT_PROVIDER`。

Run: `npm run verify:prompt-suite-generation`

Expected: FAIL，原因相同或角色保持未配置。

- [ ] **Step 3: 实现按角色路由和动态真实接口检查**

三个公开入口采用同一最小模式；以创意规划为例：

```js
function getPromptAgent() {
  const config = assertPromptRoleReady("creative_planner");
  return config.provider === "mock" ? mockAgent : openaiCompatibleAgent;
}
```

视觉分析和文案入口分别解析自己的角色。删除不再需要的固定供应商错误分支。

`promptPlanningRun.js` 使用 `getPromptRoleConfig("creative_planner")` 写入 `provider` 和 `requestedModel`。`verifyPromptAgentLive.js` 使用 `assertPromptRoleReady("creative_planner")` 返回的完整配置构造检查请求，并把报告中的 Provider 设置为 `options.provider`；删除“必须是 apimart”的限制。

所有测试脚本把旧的 `PROMPT_AGENT_PROVIDER=mock` 替换为实际用到的角色级 Mock 配置。

`.env.example` 删除五个旧全局供应商变量以及 `PATCH_MODEL`、`EVALUATOR_MODEL`，加入下面的空白配置：

```env
VISUAL_ANALYZER_PROVIDER=
VISUAL_ANALYZER_MODEL=
CREATIVE_PLANNER_PROVIDER=
CREATIVE_PLANNER_MODEL=
COPY_AGENT_PROVIDER=
COPY_AGENT_MODEL=

PROMPT_PROVIDER_APIMART_BASE_URL=
PROMPT_PROVIDER_APIMART_API_KEY=
PROMPT_PROVIDER_APIMART_PATH=/chat/completions
PROMPT_PROVIDER_APIMART_PROXY_URL=

PROMPT_PROVIDER_QWEN_BASE_URL=
PROMPT_PROVIDER_QWEN_API_KEY=
PROMPT_PROVIDER_QWEN_PATH=/chat/completions
PROMPT_PROVIDER_QWEN_PROXY_URL=
```

保留 `PROMPT_AGENT_TIMEOUT_MS`、`PROMPT_AGENT_TEMPERATURE`、`PROMPT_AGENT_MAX_TOKENS`、重试和结构修复等与供应商无关的全局执行配置。

- [ ] **Step 4: 运行生文专项回归**

Run: `npm run verify:config`

Expected: PASS。

Run: `npm run verify:prompt-agent-provider`

Expected: PASS。

Run: `npm run verify:prompt-visual-provider`

Expected: PASS。

Run: `npm run verify:prompt-copy-agent`

Expected: PASS。

Run: `npm run verify:prompt-contract-runner`

Expected: PASS。

Run: `npm run verify:prompt-optimization`

Expected: PASS。

Run: `npm run verify:prompt-suite-generation`

Expected: PASS。

Run: `npm run verify:single-prompt-draft`

Expected: PASS。

- [ ] **Step 5: 执行静态残留检查**

Run:

```powershell
rg -n 'PROMPT_AGENT_(PROVIDER|BASE_URL|API_KEY|PATH|PROXY_URL)|apimartTemuPromptAgent|apimartPromptVisualAnalyzer|apimartPromptCopyAgent|provider:\s*"apimart"' server .env.example
```

Expected: 不返回生文链路残留。允许图片生成文件继续使用 `APIMART_*`，历史设计与计划文档不在本检查范围内。

Run: `git diff --check`

Expected: 无输出，退出码为 0。

- [ ] **Step 6: 提交路由和示例配置改动**

```powershell
git add .env.example server/agents/temuPromptAgent.js server/agents/promptVisualAnalyzer.js server/agents/promptCopyAgent.js server/services/promptPlanningRun.js server/scripts
git commit -m "feat: route prompt roles through provider profiles"
```
