# HTTP Verifier Split-Environment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run identity planning and legacy image-generation HTTP verification in separate valid FRAME child environments while remaining fully offline, deterministic, and non-billable.

**Architecture:** `verifyHttpApi.js` will start two FRAME children sequentially with separate temporary databases and storage roots. The identity child uses the strict APIMart startup contract but performs no image generation; the legacy child disables identity creative and retains mock image generation plus mock fidelity. No production validator or Provider-selection code changes.

**Tech Stack:** Node.js CommonJS, child processes, PostgreSQL test databases, existing script-based verifiers.

## Global Constraints

- Do not relax `server/config/validateRuntimeConfig.js` or any production identity rollout gate.
- Do not change `server/providers/generationProvider.js` or Provider precedence.
- Do not make an external Provider request or use a real APIMart credential.
- Configure the identity child's APIMart base URL as `http://127.0.0.1:9/v1` and finish that phase with zero image-generation Jobs.
- Keep legacy image generation and fidelity verification on mock providers with identity creative disabled.
- Give each child its own temporary PostgreSQL database, storage directory, port, process, and cleanup boundary.
- Preserve all existing unstaged and untracked files in the main workspace.
- Change only the verifier, its regression fixture, the FRAME error catalog, and planning documentation.

---

### Task 1: Split identity and legacy HTTP verification environments

**Files:**
- Modify: `server/scripts/verifyHttpApi.js:1-680`
- Test: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: existing `findFreePort`, `waitForHealth`, `request`, `createTemporaryPostgresDatabase`, and the identity HTTP block currently inside `main`.
- Produces: verifier-local lifecycle helpers and `runIdentityHttpPhase(): Promise<void>`; `main()` remains the legacy phase entry point.

- [ ] **Step 1: Re-run the existing RED reproduction**

Run after loading the repository `.env` into the current process:

```powershell
npm.cmd run verify:http
```

Expected initial RED: FAIL before health readiness with both `AI_PROVIDER=apimart is required when identity_creative_v1 is enabled` and `APIMART_IMAGE_SIZE_PARAMETER must equal aspect_ratio when identity_creative_v1 is enabled`.

The discarded single-child APIMart experiment is additional RED evidence: after satisfying startup, the legacy prompt Job fails in APIMart request preparation because global `AI_PROVIDER=apimart` overrides `modelConfig.provider="mock"`.

- [ ] **Step 2: Replace the discarded fidelity-fake attempt with child lifecycle helpers**

Remove the uncommitted `node:http`, `startFakeFidelityServer`, `closeServer`, `fakeFidelity`, and openai-compatible fidelity changes. Extract only the repeated FRAME lifecycle into helpers with these contracts:

```js
async function stopFrameChild(child, stderr) {
  child.kill();
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(resolve, 2000);
  });
  if (stderr.trim()) process.stderr.write(stderr);
}

async function startFrameFixture(databaseName, storagePrefix, envOverrides) {
  const port = await findFreePort();
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), storagePrefix));
  let testDatabase;
  try {
    testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, databaseName);
  } catch (error) {
    await fs.rm(storageDir, { recursive: true, force: true });
    throw error;
  }
  let stderr = "";
  const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "development",
      STORAGE_DRIVER: "postgres",
      DATABASE_URL: testDatabase.connectionString,
      STORAGE_DIR: storageDir,
      AUTH_REQUIRED: "true",
      SESSION_SECRET: "http-contract-session-secret",
      DEFAULT_ADMIN_EMAIL: "contract-admin@example.com",
      DEFAULT_ADMIN_PASSWORD: "ContractPassword-2026!",
      DEFAULT_ADMIN_NAME: "Contract Admin",
      ...envOverrides
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      await stopFrameChild(child, stderr);
    } finally {
      try {
        await testDatabase.cleanup();
      } finally {
        await fs.rm(storageDir, { recursive: true, force: true });
      }
    }
  };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, child);
    return { baseUrl, storageDir, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
```

`stop()` must be idempotent and clean its child, database, and storage directory in `finally` order. Keep the existing error output behavior so an assertion failure retains server diagnostics.

- [ ] **Step 3: Run the identity HTTP block in its own valid child**

Add `runIdentityHttpPhase()` before `main()`. Start its fixture with these exact overrides:

```js
AI_PROVIDER: "apimart",
APIMART_API_KEY: "test-key",
APIMART_BASE_URL: "http://127.0.0.1:9/v1",
APIMART_IMAGE_MODEL: "nano-banana-pro",
APIMART_IMAGE_GENERATION_PATH: "/images/generations",
APIMART_IMAGE_SIZE_PARAMETER: "aspect_ratio",
APIMART_REFERENCE_IMAGES_PARAMETER: "image_urls",
VISUAL_ANALYZER_PROVIDER: "mock",
CREATIVE_PLANNER_PROVIDER: "mock",
CREATIVE_CONCEPT_PLANNER_PROVIDER: "mock",
LAYOUT_PLANNER_PROVIDER: "mock",
COPY_AGENT_PROVIDER: "mock",
PROMPT_PIPELINE_DEFAULT: "legacy_v5",
PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "true",
FIDELITY_VERIFICATION_ENABLED: "false",
FIDELITY_PROVIDER: "mock"
```

Within this fixture:

1. Log in as the configured admin.
2. Create one suite Task and the `product_standard` plus `reference_layout` assets needed by the identity flow.
3. Move the existing block from `identityCreated` through `identityTaskAfterReplan` into this phase without weakening its assertions.
4. Keep both existing zero-Job assertions before and after replanning.
5. Stop the identity child in `finally` before the legacy phase begins.

- [ ] **Step 4: Restore the existing child as a legacy-only mock phase**

Call `await runIdentityHttpPhase()` at the start of `main()`. Start the existing HTTP fixture afterward with:

```js
AI_PROVIDER: "mock",
PROMPT_PIPELINE_DEFAULT: "legacy_v5",
PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false",
FIDELITY_VERIFICATION_ENABLED: "true",
FIDELITY_PROVIDER: "mock"
```

Retain all current prompt-role mock values. Remove the identity-specific HTTP block from this legacy phase; all other authentication, static resource, prompt, generation, fidelity, revision, adoption, and workspace assertions remain unchanged.

Report both completed phases without changing the established case count:

```js
console.log(JSON.stringify({
  ok: true,
  cases: 49,
  phases: ["identity", "legacy"],
  storageDir
}, null, 2));
```

- [ ] **Step 5: Run the focused verifier to confirm GREEN**

Run after loading the repository `.env`:

```powershell
npm.cmd run verify:http
```

Expected: PASS with 49 cases and `phases: ["identity", "legacy"]`. The identity child ends with zero image-generation Jobs; the legacy child completes mock generation and mock fidelity without a Provider request.

- [ ] **Step 6: Check the verifier diff**

Run:

```powershell
git diff --check -- server/scripts/verifyHttpApi.js
git diff -- server/scripts/verifyHttpApi.js
```

Expected: no whitespace errors, no `node:http` fidelity fake remains, and no production file changes.

- [ ] **Step 7: Commit Task 1**

```powershell
git add -- server/scripts/verifyHttpApi.js
git commit -m "test: split identity and legacy HTTP verification"
```

Expected: the commit contains only `server/scripts/verifyHttpApi.js`; the Task 2 catalog and prompt-visual verifier edits remain unstaged.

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

Record both startup signatures, the global Provider-precedence failure discovered by the discarded single-child attempt, the split identity/legacy fixture repair, the 49-case two-phase regression, and the exact commands executed. Do not merge it with the Qwen proxy-isolation entry because the producers differ.

- [ ] **Step 5: Run focused documentation and encoding checks**

Run:

```powershell
npm.cmd run encoding:check
git diff --check
```

Expected: both exit zero.

- [ ] **Step 6: Commit the test isolation repairs**

```powershell
git add -- server/scripts/verifyPromptVisualAnalyzerProvider.js
git add -f -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "test: keep provider verifiers offline"
```

Expected: the commit contains exactly the prompt-visual verifier and the catalog; Task 1's HTTP verifier remains in its preceding commit.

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

Expected: Provider 102, async generation 97, precision UI 140, precision HTTP 34, multi-task HTTP 190, prompt visual provider 51, and HTTP API 49 cases with both identity and legacy phases all pass.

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
