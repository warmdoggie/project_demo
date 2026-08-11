# Local Proxy Generated Image Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow local generated-image downloads to use the existing pinned direct dispatcher while APIMart API traffic continues to use the configured local proxy.

**Architecture:** Keep the global `ProxyAgent` used by provider API calls unchanged. Remove only the environment-variable fail-closed guard from `downloadGeneratedImage`; its explicit per-request `Agent`, public-address validation, pinned lookup, redirect validation, and resource limits remain the download boundary.

**Tech Stack:** Node.js, CommonJS, `undici`, repository verification scripts

## Global Constraints

- Scope is the local project only; do not modify ECS, systemd, production Compose, or remote configuration.
- APIMart API calls must continue to use the configured local Mihomo proxy.
- Generated-image downloads must use an explicit direct dispatcher and retain all existing SSRF and resource-limit checks.
- Make only the test expectation and two-line production guard removal required by this fix.

---

### Task 1: Permit pinned direct downloads when a provider proxy is configured

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:223-235`
- Modify: `server/providers/openaiCompatibleProvider.js:865-869`

**Interfaces:**
- Consumes: `downloadGeneratedImage(url, options)` with injected `lookup`, `dispatcherFactory`, and `fetchImpl` test dependencies.
- Produces: unchanged `downloadGeneratedImage` return shape `{ body, mimeType, extension, filename }`; configured provider proxy variables no longer reject an explicitly dispatched direct download.

- [ ] **Step 1: Replace the obsolete proxy rejection assertion with a failing direct-download regression test**

Replace the proxy block in `server/scripts/verifyProviderContracts.js` with a test that sets `APIMART_PROXY_URL`, supplies a dedicated direct dispatcher, and expects the download to succeed:

```js
    const proxyBeforePinning = process.env.APIMART_PROXY_URL;
    let proxyFetchCalls = 0;
    let proxyDispatcherSeen;
    let proxyDispatcherCloseCalls = 0;
    const proxyDirectDispatcher = {
      close: async () => { proxyDispatcherCloseCalls += 1; }
    };
    process.env.APIMART_PROXY_URL = "http://127.0.0.1:7897";
    const proxyPinnedResult = await downloadGeneratedImage("https://proxy.example.test/result.png", {
      lookup: publicLookup,
      dispatcherFactory: () => proxyDirectDispatcher,
      fetchImpl: async (url, options) => {
        proxyFetchCalls += 1;
        proxyDispatcherSeen = options.dispatcher;
        return imageDownloadResponse();
      }
    }).then((value) => value, (error) => error);
    if (proxyBeforePinning === undefined) delete process.env.APIMART_PROXY_URL;
    else process.env.APIMART_PROXY_URL = proxyBeforePinning;
    if (proxyPinnedResult instanceof Error
      || proxyFetchCalls !== 1
      || proxyDispatcherSeen !== proxyDirectDispatcher
      || proxyDispatcherCloseCalls !== 1) {
      ssrfFailures.push("Configured provider proxy prevented a pinned direct generated-image download");
    }
```

- [ ] **Step 2: Run the provider contract test and verify RED**

Run:

```powershell
npm run verify:providers
```

Expected: FAIL with `Configured provider proxy prevented a pinned direct generated-image download`. This proves the existing proxy guard reproduces the local 0/3 failure.

- [ ] **Step 3: Remove the conflicting environment guard**

In `server/providers/openaiCompatibleProvider.js`, change the function opening from:

```js
async function downloadGeneratedImage(url, options = {}) {
  if (String(process.env.APIMART_PROXY_URL || process.env.OPENAI_PROXY_URL || "").trim()) {
    throw new Error("generated image download cannot guarantee DNS pinning while a proxy is configured");
  }
  const fetchImpl = options.fetchImpl || undiciFetch;
```

to:

```js
async function downloadGeneratedImage(url, options = {}) {
  const fetchImpl = options.fetchImpl || undiciFetch;
```

Do not change `configureProxy`, `fetchGeneratedImage`, `validatePublicDownloadTarget`, `pinnedLookupFor`, or `createPinnedDispatcher`.

- [ ] **Step 4: Run focused verification and verify GREEN**

Run:

```powershell
npm run verify:providers
npm run verify:generated-object-persistence
npm run encoding:check
```

Expected: all three commands exit 0. The provider suite must continue covering HTTPS-only targets, public-only DNS results, IPv4/IPv6 private ranges, pinned lookup dispatch, redirect validation, MIME type, size, timeout, and dispatcher cleanup.

- [ ] **Step 5: Inspect the surgical diff**

Run:

```powershell
git diff --check
git diff -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
```

Expected: no whitespace errors; production diff removes only the proxy guard, and the test diff changes only the obsolete proxy rejection case into the pinned direct-download regression case.

- [ ] **Step 6: Commit the fix**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: allow direct image downloads with local proxy"
```
