# APIMart Image Model Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let each user choose an APIMart image-model default and override it from every image-generation workspace between Gemini and `gpt-image-2`.

**Architecture:** A server-owned catalog validates the only two public model IDs and stores authenticated defaults on user records. A small browser controller loads that catalog, persists demo-mode defaults locally, mounts consistent selectors, and resolves a concrete model before each generation request. Every Generation Job persists the concrete `apimart` provider/model pair; identity creative remains server-locked to Gemini.

**Tech Stack:** Node.js, Express, CommonJS browser modules, existing JSON/PostgreSQL repository abstraction, project verification scripts.

## Global Constraints

- The only selectable models are `gemini-3-pro-image-preview-official` and `gpt-image-2`.
- Both selectable models use Provider `apimart`; clients cannot select or override another Provider.
- The initial system default remains `gemini-3-pro-image-preview-official`.
- `identity_creative_v1` remains locked to `gemini-3-pro-image-preview-official`.
- Do not call a real paid Provider during automated verification.
- Preserve unrelated dirty-worktree changes.

> Completion deviation (2026-08-21): Precision exposes the selectable-model control only for `guided_edit`. Strict
> `exact_edit` continues to use the deployment's separately verified `APIMART_IMAGE_MODEL` capability allowlist;
> Gemini and GPT must not be advertised as region-exact until live verification evidence exists.

---

### Task 1: Server-owned model catalog and user preference

**Files:**
- Create: `server/config/imageModelCatalog.js`
- Create: `server/services/imageModelPreferenceService.js`
- Create: `server/routes/imageModels.js`
- Modify: `server/index.js`
- Modify: `server/services/authService.js`
- Create: `server/scripts/verifyImageModelSelection.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `DEFAULT_IMAGE_MODEL_ID`, `listPublicImageModels()`, `assertSelectableImageModel({ provider, model, pipelineVersion })`, `getImageModelPreferences(actor)`, and `updateImageModelPreferences(actor, input)`.
- HTTP: `GET /api/image-models` returns `{ models, defaultModelId }`; `PUT /api/image-model-preferences` accepts `{ defaultModelId }` for authenticated users.

- [ ] **Step 1: Write failing catalog and preference tests**

Add behavioral cases to `verifyImageModelSelection.js` that assert the public catalog contains exactly the two literal IDs, exposes only public fields, rejects an unknown model/provider, rejects GPT for `identity_creative_v1`, persists an authenticated user's default, and refuses preference writes for the local-demo actor.

- [ ] **Step 2: Run the new test and verify RED**

Run: `node server/scripts/verifyImageModelSelection.js`

Expected: FAIL because `server/config/imageModelCatalog.js` and the preference service do not exist.

- [ ] **Step 3: Implement the minimal catalog and preference service**

Use frozen catalog records with `id`, `label`, and `provider`. Keep private APIMart configuration out of returned records. Store the authenticated selection as `user.preferences.imageModelId`, preserving existing preference keys. Reuse `normalizeActor`, `readDatabase`, `updateDatabase`, and `createHttpError` so authorization and error shapes match existing services.

- [ ] **Step 4: Add and verify HTTP routes**

Extend the same verification script with an Express test app that exercises GET as local demo and PUT as an authenticated user. Register the router in `server/index.js`. Verify invalid IDs return `400 VALIDATION_ERROR` and unauthenticated preference writes return `401 AUTH_REQUIRED`.

- [ ] **Step 5: Preserve preference data across storage backends**

Ensure public user serialization does not expose unrelated private fields but includes `preferences.imageModelId`. Confirm the existing JSON and PostgreSQL repositories both preserve that nested field through their generic user-record JSON storage; no schema change is required.

- [ ] **Step 6: Run Task 1 verification GREEN**

Run: `node server/scripts/verifyImageModelSelection.js && npm run verify:http && npm run verify:workspace-isolation`

Expected: all commands exit 0 with no real Provider calls.

### Task 2: Validate and persist concrete models on every generation path

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/providers/generationProvider.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/skuImageService.js`
- Modify: `server/services/precisionWorkflowService.js`
- Modify: existing relevant verification scripts under `server/scripts/`

**Interfaces:**
- Consumes: `assertSelectableImageModel({ provider, model, pipelineVersion })`.
- Produces: every newly created Generation Job stores `modelConfig.provider === "apimart"` and one concrete allowed `modelConfig.model`; retries continue reading the persisted Job.

- [ ] **Step 1: Write failing generation boundary tests**

Add cases proving ordinary Generation Job creation accepts both exact model IDs, rejects arbitrary models and forged Providers before the Provider boundary, and persists the chosen model. Add explicit service cases for Prompt Optimization, SKU generation, and Precision showing their supplied `modelConfig.model` reaches the resulting Job.

- [ ] **Step 2: Verify RED**

Run the narrow existing scripts for the changed boundaries, including `verify:providers`, `verify:prompt-optimization`, `verify:sku-image-service`, and `verify:precision-http`.

Expected: new assertions fail because current paths default, omit, or overwrite the selected model and the common allowlist is absent.

- [ ] **Step 3: Add common validation in Generation Job normalization**

Resolve missing model IDs to `DEFAULT_IMAGE_MODEL_ID` for new ordinary jobs, force Provider `apimart`, and call the catalog compatibility assertion before persisting the Job. Keep the legacy read fallback for already-persisted jobs without a model. Do not change Provider request compilation beyond passing the persisted model through unchanged.

- [ ] **Step 4: Thread `modelConfig` through server-owned generation services**

Pass the request's selected model through Prompt Optimization regeneration, SKU generation, and Precision edit creation. For identity creative, normalize to the locked Gemini ID and reject a supplied GPT override before compiling or dispatching the Provider request.

- [ ] **Step 5: Verify GREEN**

Run: `npm run verify:providers && npm run verify:prompt-optimization && npm run verify:prompt-suite-generation && npm run verify:sku-image-service && npm run verify:sku-image-http && npm run verify:precision-http && npm run verify:async-generation`

Expected: all commands exit 0, new model assertions pass, and no live Provider is called.

### Task 3: Shared browser selection controller and all image-generation workspaces

**Files:**
- Create: `imageModelSelection.js`
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `skuImageWorkspace.js`
- Modify: `precisionWorkspace.js`
- Create: `server/scripts/verifyImageModelSelectionUi.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `window.FrameImageModelSelection.create({ request, getCurrentUser, storage })` with `load()`, `getDefaultModelId()`, `setDefaultModelId(id)`, `mountSelector(select, options)`, and `resolveModelId(select, pipelineVersion)`.
- Consumers submit `{ modelConfig: { provider: "apimart", model: resolvedModelId, ...existingFields } }`.

- [ ] **Step 1: Write failing controller tests**

Create DOM-light tests that execute the real controller and assert: catalog loading chooses the server default, authenticated updates call the preference endpoint, demo updates use a user-keyed local-storage key, an override does not mutate the default, and identity resolution returns only locked Gemini.

- [ ] **Step 2: Verify RED**

Run: `node server/scripts/verifyImageModelSelectionUi.js`

Expected: FAIL because `imageModelSelection.js` does not exist.

- [ ] **Step 3: Implement the shared controller and global default control**

Load the controller before `app.js`, initialize it after current-user discovery, and add a compact default-model select in the existing account/header area. On save failure restore the prior value and surface the existing UI feedback pattern. If catalog loading fails, keep the fixed Gemini fallback and disable unknown submissions.

- [ ] **Step 4: Mount per-generation selectors**

Add a consistent “本次模型” select beside the active generation action in Prompt Optimization, manual single-image creation, SKU image creation, and Precision. Options are follow-default, Gemini, and GPT Image 2. Identity Prompt Optimization renders the select disabled with the compatibility explanation.

- [ ] **Step 5: Thread resolved models into every browser request**

Replace the hard-coded `mock` in `createBackendGeneration`; add the resolved model to Prompt Optimization generation/regeneration bodies, SKU `modelConfig`, and Precision exact-edit input. Do not modify text-only model calls.

- [ ] **Step 6: Verify frontend GREEN**

Run: `node server/scripts/verifyImageModelSelectionUi.js && npm run verify:generation-ui && npm run verify:prompt-optimization-ui && npm run verify:sku-image-ui && npm run verify:precision-ui && npm run verify:ui-v2`

Expected: all commands exit 0 and exercise the real selection behavior without a live Provider.

### Task 4: Integrated verification and documentation

**Files:**
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `package.json`

**Interfaces:**
- Documents the two allowed APIMart model IDs and makes the new server/UI checks part of `npm run verify`.

- [ ] **Step 1: Document runtime behavior**

State that `APIMART_IMAGE_MODEL` remains the server fallback for legacy jobs, while new UI jobs persist one of the two allowlisted IDs. Keep all example credentials empty and do not edit the ignored local `.env`.

- [ ] **Step 2: Run focused verification**

Run: `npm run verify:image-model-selection && npm run verify:image-model-selection-ui`

Expected: both scripts exit 0.

- [ ] **Step 3: Run the complete offline verification suite**

Run: `npm run verify`

Expected: exit 0 with no failures and no live paid Provider requests.

- [ ] **Step 4: Review the final diff**

Run: `git diff --check` and `git status --short`.

Confirm every changed production line maps to model catalog, preference persistence, request validation, selector UI, or documentation; leave all unrelated pre-existing changes untouched.
