# HTTP Verifier Offline Fidelity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the merged FRAME HTTP verifier satisfy the identity/APIMart startup contract while remaining fully offline, deterministic, and non-billable.

**Architecture:** `verifyHttpApi.js` will own a loopback-only OpenAI-compatible fidelity fake and pass its ephemeral URL to the FRAME child. The child keeps the strict APIMart identity configuration, while every image-generation request remains explicitly mock-backed; no production validator or provider implementation changes.

**Tech Stack:** Node.js CommonJS, built-in `http` server, child processes, PostgreSQL test database, existing script-based verifiers.

## Global Constraints

- Do not relax `server/config/validateRuntimeConfig.js` or any production identity rollout gate.
- Do not make an external Provider request or use a real APIMart credential.
- Bind the fake fidelity endpoint only to `127.0.0.1` on an ephemeral port.
- Keep every HTTP image-generation request explicitly configured with `modelConfig.provider="mock"`.
- Preserve all existing unstaged and untracked files in the main workspace.
- Change only the verifier, its regression fixture, the FRAME error catalog, and planning documentation.

---

### Task 1: Add a loopback fidelity fake to the HTTP verifier

**Files:**
- Modify: `server/scripts/verifyHttpApi.js:1-90`
- Test: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: `REQUIRED_CHECK_KEYS` from `server/providers/fidelityProvider.js`.
- Produces: `startFakeFidelityServer(): Promise<{ server, baseUrl, callCount: () => number }>` and `closeServer(server): Promise<void>` for this verifier only.

- [ ] **Step 1: Re-run the existing RED reproduction**

Run after loading the repository `.env` into the current process:

```powershell
npm.cmd run verify:http
```

Expected: FAIL before health readiness with both `AI_PROVIDER=apimart is required when identity_creative_v1 is enabled` and `APIMART_IMAGE_SIZE_PARAMETER must equal aspect_ratio when identity_creative_v1 is enabled`.

- [ ] **Step 2: Add the loopback fake fidelity server**

Import `node:http` and add verifier-local helpers with this behavior:

```js
const http = require("http");

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

function startFakeFidelityServer() {
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/chat/completions") {
      response.writeHead(404, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ error: { message: "Not found" } }));
    }
    try {
      let rawBody = "";
      for await (const chunk of request) rawBody += chunk;
      const body = JSON.parse(rawBody);
      if (!Array.isArray(body.messages)) throw new Error("messages are required");
      calls += 1;
      const checks = REQUIRED_CHECK_KEYS.map((key) => ({
        key, required: true, state: "unknown", score: 0,
        reason: "Offline HTTP verifier cannot inspect image pixels"
      }));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        model: "offline-fidelity-test",
        choices: [{ message: { content: JSON.stringify({ checks }) } }]
      }));
    } catch (_) {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Invalid test request" } }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        callCount: () => calls
      });
    });
  });
}
```

- [ ] **Step 3: Give the FRAME child a valid offline identity configuration**

Start the fake before spawning FRAME. Replace the child environment values with these exact test values while retaining all current mock prompt roles:

```js
AI_PROVIDER: "apimart",
APIMART_API_KEY: "test-key",
APIMART_BASE_URL: "https://apimart.invalid/v1",
APIMART_IMAGE_MODEL: "nano-banana-pro",
APIMART_IMAGE_GENERATION_PATH: "/images/generations",
APIMART_IMAGE_SIZE_PARAMETER: "aspect_ratio",
APIMART_REFERENCE_IMAGES_PARAMETER: "image_urls",
FIDELITY_VERIFICATION_ENABLED: "true",
FIDELITY_PROVIDER: "openai-compatible",
FIDELITY_BASE_URL: fakeFidelity.baseUrl,
FIDELITY_API_KEY: "test-key",
FIDELITY_MODEL: "offline-fidelity-test"
```

Before the success JSON, assert `fakeFidelity.callCount() >= 1`, update the reported case count from 49 to 50, and close `fakeFidelity.server` in the outer `finally` after stopping FRAME.

- [ ] **Step 4: Run the focused verifier to confirm GREEN**

Run after loading the repository `.env`:

```powershell
npm.cmd run verify:http
```

Expected: PASS with `{ "ok": true, "cases": 50 }`, at least one loopback fidelity request, and no Provider request.

- [ ] **Step 5: Check the verifier diff**

Run:

```powershell
git diff --check -- server/scripts/verifyHttpApi.js
git diff -- server/scripts/verifyHttpApi.js
```

Expected: no whitespace errors; no production file changes.

---

### Task 2: Preserve provider-test environment isolation and catalog both diagnoses

**Files:**
- Modify: `server/scripts/verifyPromptVisualAnalyzerProvider.js:137-170`
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Test: `server/scripts/verifyPromptVisualAnalyzerProvider.js`

**Interfaces:**
- Consumes: inherited `PROMPT_PROVIDER_QWEN_PROXY_URL` and `globalThis.fetch`.
- Produces: a wrapper fixture that clears the proxy only during its deterministic fetch call and restores the caller's environment afterward.

- [ ] **Step 1: Preserve the observed RED evidence**

The regression fixture must set `PROMPT_PROVIDER_QWEN_PROXY_URL=http://127.0.0.1:9` before `analyzeThroughWrapper`. Without the isolation repair, run:

```powershell
npm.cmd run verify:prompt-visual-provider
```

Expected: FAIL with `failureCategory: proxy_unavailable` because proxy mode bypasses `globalThis.fetch`.

- [ ] **Step 2: Keep the minimal proxy isolation repair**

Ensure `analyzeThroughWrapper` saves `PROMPT_PROVIDER_QWEN_PROXY_URL`, deletes it before calling the wrapper, and restores it in `finally`. Keep the explicit inherited-proxy fixture so deleting the repair reproduces RED.

- [ ] **Step 3: Verify both clean and repository environments**

Run once without `.env` and once after loading `.env`:

```powershell
npm.cmd run verify:prompt-visual-provider
```

Expected for both: PASS with 51 cases.

- [ ] **Step 4: Add the HTTP startup failure to the error catalog**

Add a separate entry headed:

```markdown
## `verify:http` exits before health when identity creative is enabled with mock providers
```

Record the startup signature, the conflict between the strict identity gate and the old HTTP child fixture, the loopback fidelity repair, the 50-case regression, and the exact commands executed. Do not merge it with the Qwen proxy-isolation entry because the producers differ.

- [ ] **Step 5: Run focused documentation and encoding checks**

Run:

```powershell
npm.cmd run encoding:check
git diff --check
```

Expected: both exit zero.

- [ ] **Step 6: Commit the test isolation repairs**

```powershell
git add -- server/scripts/verifyHttpApi.js server/scripts/verifyPromptVisualAnalyzerProvider.js
git add -f -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "test: keep provider verifiers offline"
```

Expected: the commit contains exactly the two verifier files and the catalog.

---

### Task 3: Verify and integrate the exact merged result

**Files:**
- Verify only: all files in the repository
- Preserve: unstaged and untracked files in `C:\Users\EDY\Desktop\project_demo-main`

**Interfaces:**
- Consumes: branch `codex/apimart-merge-test-isolation`, local `main`, and worktree `C:\Users\EDY\Desktop\project_demo-main\.worktrees\apimart-terminal-reconciliation`.
- Produces: local `main` pointing to the fully verified commit, with temporary branches/worktree removed.

- [ ] **Step 1: Run focused concurrency and verifier checks**

Run after loading the repository `.env`:

```powershell
npm.cmd run verify:providers
npm.cmd run verify:async-generation
npm.cmd run verify:precision-ui
npm.cmd run verify:precision-http
npm.cmd run verify:multi-task-workspace-http
npm.cmd run verify:prompt-visual-provider
npm.cmd run verify:http
```

Expected: Provider 102, async generation 97, precision UI 140, precision HTTP 34, multi-task HTTP 190, prompt visual provider 51, and HTTP API 50 cases all pass.

- [ ] **Step 2: Run the complete verification suite**

Run after loading the repository `.env`:

```powershell
npm.cmd run verify
```

Expected: exit zero. If any test fails, stop; keep both branches and the worktree.

- [ ] **Step 3: Confirm the branch is clean and contains the merge result**

```powershell
git status --short --branch
git diff --check
git log -6 --oneline
```

Expected: no tracked changes and `cc59056` is an ancestor of `HEAD`.

- [ ] **Step 4: Fast-forward local main without touching user changes**

From `C:\Users\EDY\Desktop\project_demo-main`, first confirm none of the branch-changed paths overlap dirty paths, then run:

```powershell
git merge --ff-only codex/apimart-merge-test-isolation
```

Expected: `main` advances to the exact commit already verified; existing unstaged and untracked paths remain present and unstaged.

- [ ] **Step 5: Remove only the owned worktree and merged branches**

From the main repository root:

```powershell
git worktree remove "C:\Users\EDY\Desktop\project_demo-main\.worktrees\apimart-terminal-reconciliation"
git worktree prune
git branch -d codex/apimart-merge-test-isolation
git branch -d codex/apimart-terminal-reconciliation
```

Expected: both branches report deleted, the owned worktree path is absent, and every other listed worktree remains registered.

- [ ] **Step 6: Record final evidence**

```powershell
git status --short --branch
git log -4 --oneline
git worktree list
```

Expected: `main` contains the verifier repair and the precision concurrency merge; only the user's pre-existing unstaged and untracked files remain.
