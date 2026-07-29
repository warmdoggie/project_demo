# APIMart Configurable Image Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make APIMart image model names pass through unchanged and switch the local test configuration to `gpt-image-2` without adding a user-facing selector or model-family branches.

**Architecture:** Keep the existing two-level model resolution: a job-level `modelConfig.model` overrides the server default `APIMART_IMAGE_MODEL`. Keep request-shape settings independent in environment variables, so administrators can switch models without changing Provider code.

**Tech Stack:** Node.js 22, CommonJS, existing script-based provider contract tests, dotenv environment configuration.

## Global Constraints

- Do not add a model selector to the UI.
- Do not add Gemini/GPT model-name conditionals, a whitelist, or a model registry.
- Pass every non-empty configured APIMart model name through unchanged.
- Keep `APIMART_EXACT_EDIT_ENABLED=false`; do not claim exact-edit support for `gpt-image-2`.
- Do not run a billed live provider smoke test without separate user authorization.
- Preserve all unrelated working-tree changes.

---

### Task 1: APIMart model passthrough and local test configuration

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:112-170`
- Modify: `server/providers/openaiCompatibleProvider.js:107-112`
- Modify (ignored local configuration): `.env:16-21`

**Interfaces:**
- Consumes: `generateWithConfig(input, config)` with `input.modelConfig.model?: string` and `config.imageModel?: string`.
- Produces: APIMart request body `{ model: string, size?: string, aspect_ratio?: string }` where a non-empty selected model is unchanged.

- [ ] **Step 1: Write the failing APIMart contract assertions**

In `server/scripts/verifyProviderContracts.js`, after the existing explicit-model assertion and before the precision-edit fixture, add:

```js
    process.env.APIMART_IMAGE_MODEL = "gpt-image-2";
    process.env.APIMART_IMAGE_SIZE_PARAMETER = "size";
    await apimartProvider.generate({
      prompt: { userPrompt: "configurable default model" },
      modelConfig: { size: "16:9" },
      requestedCount: 1
    });
    expect(apimartRequest.body.model === "gpt-image-2", "APIMart should pass the configured image model through unchanged");
    expect(apimartRequest.body.size === "1536x1024", "APIMart should use the configured size parameter");
    expect(apimartRequest.body.aspect_ratio === undefined, "APIMart should not send an unconfigured aspect_ratio parameter");
```

Increase the final reported case count from `29` to `32` so the script output matches the assertions.

- [ ] **Step 2: Run the provider contract test and verify the model assertion fails**

Run:

```powershell
npm run verify:providers
```

Expected: FAIL with `APIMart should pass the configured image model through unchanged`, because `normalizeImageModel` currently rewrites `gpt-image-2` to `gpt-image-1`.

- [ ] **Step 3: Remove only the hard-coded model rewrite**

Change `normalizeImageModel` in `server/providers/openaiCompatibleProvider.js` to:

```js
function normalizeImageModel(model) {
  const value = String(model || "").trim();

  if (!value) return "gpt-image-1";
  return value;
}
```

Do not add model-name branching elsewhere. The existing expression `input.modelConfig?.model || config.imageModel` continues to select the task override before the server default.

- [ ] **Step 4: Run the focused contract test and verify it passes**

Run:

```powershell
npm run verify:providers
```

Expected: PASS with JSON containing `"ok": true` and `"cases": 32`.

- [ ] **Step 5: Switch the ignored local APIMart test configuration**

In `.env`, change only these values:

```dotenv
APIMART_IMAGE_MODEL=gpt-image-2
APIMART_IMAGE_SIZE_PARAMETER=size
```

Keep the endpoint, API key, proxy, `APIMART_REFERENCE_IMAGES_PARAMETER`, quality behavior, download behavior, and task polling settings unchanged.

- [ ] **Step 6: Verify runtime configuration and regression coverage**

Run:

```powershell
npm run verify:config
npm run verify:providers
git diff --check
```

Expected: both verification scripts pass and `git diff --check` prints no errors. Do not run `npm run smoke:provider-live`, because it can create a billed image-generation request.

- [ ] **Step 7: Review the surgical diff**

Run:

```powershell
git diff -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git status --short
```

Expected: the tracked implementation diff contains only the model passthrough change and its contract assertions. `.env` remains ignored and does not appear in Git status; unrelated pre-existing changes remain untouched.

- [ ] **Step 8: Commit the tracked implementation**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: pass apimart image models through unchanged"
```
