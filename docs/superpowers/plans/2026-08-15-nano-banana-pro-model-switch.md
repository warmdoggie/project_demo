# Nano Banana Pro Image Model Switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Switch the current local APIMart default image model from `gpt-image-2` to Nano Banana Pro model ID `gemini-3-pro-image`.

**Architecture:** Preserve the existing APIMart Provider and OpenAI-compatible transport. Change only the ignored local `.env` model setting; the Provider continues to pass that value through as the request `model`, while job-level `modelConfig.model` overrides remain unchanged.

**Tech Stack:** Node.js 22, dotenv configuration, existing script-based runtime and Provider contract verification.

## Global Constraints

- Keep APIMart as the image Provider.
- Modify only the local `.env` implementation setting.
- Do not modify `.env.example`, deployment templates, Provider code, user interface, historical jobs, or historical image metadata.
- Do not run a live image-generation smoke test or any other billed request.
- Preserve all unrelated working-tree changes.

---

### Task 1: Switch and verify the local default image model

**Files:**
- Modify: `.env:16`
- Verify: `server/config/validateRuntimeConfig.js`
- Verify: `server/scripts/verifyRuntimeConfig.js`
- Verify: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: dotenv key `APIMART_IMAGE_MODEL` read by `server/providers/apimartProvider.js`.
- Produces: APIMart generation requests whose default `model` field is `gemini-3-pro-image` when a task does not provide `modelConfig.model`.

- [ ] **Step 1: Record the current scoped configuration**

Run:

```powershell
Select-String -Path .env -Pattern '^APIMART_IMAGE_MODEL='
```

Expected: exactly one line containing `APIMART_IMAGE_MODEL=gpt-image-2`.

- [ ] **Step 2: Change the local model setting**

Change this exact line in `.env`:

```dotenv
APIMART_IMAGE_MODEL=gpt-image-2
```

to:

```dotenv
APIMART_IMAGE_MODEL=gemini-3-pro-image
```

Do not change any endpoint, API key, proxy, image path, size parameter, reference-image parameter, quality, download, retry, or polling setting.

- [ ] **Step 3: Verify the resulting local value**

Run:

```powershell
Select-String -Path .env -Pattern '^APIMART_IMAGE_MODEL='
```

Expected: exactly one line containing `APIMART_IMAGE_MODEL=gemini-3-pro-image`.

- [ ] **Step 4: Validate runtime configuration**

Run:

```powershell
npm run verify:config
```

Expected: exit code `0` and JSON output containing `"ok": true`.

- [ ] **Step 5: Verify Provider contracts**

Run:

```powershell
npm run verify:providers
```

Expected: exit code `0` and JSON output containing `"ok": true`; the existing APIMart assertions confirm configured model names pass through unchanged.

- [ ] **Step 6: Review the scoped result**

Run:

```powershell
Select-String -Path .env -Pattern '^APIMART_IMAGE_MODEL='
git status --short
```

Expected: `.env` reports `gemini-3-pro-image`; `.env` remains ignored and does not appear in Git status; all pre-existing unrelated working-tree entries remain untouched. Do not commit `.env`, because it is an ignored local environment file that may contain secrets.
