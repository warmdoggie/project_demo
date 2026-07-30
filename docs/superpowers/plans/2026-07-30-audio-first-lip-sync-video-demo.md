# Audio-First Lip-Sync Video Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a three-shot, audio-first workflow that turns user-authored 5–6 second scripts into reviewed lip-sync/product clips and concatenates them into an approximately 15-second MP4.

**Architecture:** Add a video-specific domain and service layer alongside the existing image generation services. Persist projects, shots, jobs, versions, and voice profiles through the existing repository record model; isolate TTS, talking-video, product-video, and FFmpeg composition behind Provider interfaces; expose asynchronous HTTP endpoints and a focused browser workspace implemented outside the existing large `app.js`.

**Tech Stack:** Node.js 24, CommonJS, Express 5, PostgreSQL record repository, existing JSON repository for isolated verification, native `fetch`, FFmpeg/ffprobe command-line tools, vanilla HTML/CSS/JavaScript.

## Global Constraints

- A project contains exactly three shots in V1.
- Each shot targets 5–6 seconds; the final output may be 14–18 seconds.
- Supported shot types are `talking_portrait` and `product_voiceover`.
- Users author all three scripts; the application must not write, split, shorten, or otherwise alter dialogue with AI.
- TTS completes before video generation, and audio longer than 6 seconds blocks video generation.
- All shots share one project-level voice profile, aspect ratio, and frame rate.
- Only platform-provided, commercially authorized voices are allowed in V1; no voice cloning.
- A composition job may start only when all three shots are `approved`.
- Provider calls persist internal jobs before paid submission and never resubmit a job that already has an `upstreamTaskId`.
- Intermediate audio, video, subtitle, and final MP4 assets remain independently addressable.
- V1 connects one real Provider after manual validation; mock Providers cover the complete offline contract.

## File Structure

**Create**

- `server/services/videoProjectDomain.js` — normalization, validation, state machines, summaries.
- `server/services/videoProjectService.js` — transactional project/shot/job/version persistence.
- `server/services/videoJobRunner.js` — asynchronous stage execution, recovery, and retry.
- `server/providers/speechProvider.js` — TTS Provider resolution and contract validation.
- `server/providers/talkingVideoProvider.js` — lip-sync/talking-video Provider resolution.
- `server/providers/productVideoProvider.js` — product clip Provider resolution.
- `server/providers/mockSpeechProvider.js` — deterministic audio fixture Provider.
- `server/providers/mockTalkingVideoProvider.js` — deterministic talking-video fixture Provider.
- `server/providers/mockProductVideoProvider.js` — deterministic product-video fixture Provider.
- `server/services/mediaComposer.js` — ffprobe/FFmpeg normalization, subtitles, concatenation, export.
- `server/routes/videoProjects.js` — project, shot, generation, review, composition endpoints.
- `videoWorkspace.js` — browser-side view-model and orchestration.
- `server/scripts/verifyVideoProjectDomain.js`
- `server/scripts/verifyVideoProjectService.js`
- `server/scripts/verifyVideoProviderContracts.js`
- `server/scripts/verifyVideoJobRunner.js`
- `server/scripts/verifyMediaComposer.js`
- `server/scripts/verifyVideoProjectHttp.js`
- `server/scripts/verifyVideoWorkspace.js`

**Modify**

- `server/repositories/jsonRepository.js` — add video record collections to isolated storage.
- `server/config/env.js` — video Provider and FFmpeg settings.
- `server/config/validateRuntimeConfig.js` — validate video configuration without requiring it when disabled.
- `server/index.js` — mount video routes and recover unfinished video jobs.
- `server/services/assetService.js` — register generated audio/video/subtitle assets through one safe path.
- `index.html` — add the video workspace shell and load `videoWorkspace.js`.
- `styles.css` — add scoped `.video-workspace-*` styles.
- `package.json` — add focused verification commands to the full verification chain.
- `.env.example` — document feature flag and Provider settings.
- `README.md` — document scope, local requirements, endpoints, and limitations.

---

### Task 1: Video Domain, Validation, and State Machines

**Files:**
- Create: `server/services/videoProjectDomain.js`
- Create: `server/scripts/verifyVideoProjectDomain.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `createId(prefix)` from `server/utils/ids.js`.
- Produces: `createVideoProject(input, actorId)`, `replaceShot(project, sequence, input)`, `transitionShot(shot, nextStatus, patch)`, `transitionProject(project, nextStatus, patch)`, `assertVideoGenerationReady(project, shot, assets)`, `assertCompositionReady(project)`.

- [ ] **Step 1: Write the failing domain verification**

```js
const {
  createVideoProject,
  replaceShot,
  transitionShot,
  assertVideoGenerationReady,
  assertCompositionReady
} = require("../services/videoProjectDomain");

function expect(value, message) {
  if (!value) throw new Error(message);
}

let project = createVideoProject({
  title: "Demo",
  aspectRatio: "9:16",
  voiceProfileId: "voice_demo",
  characterAssetId: "asset_character",
  productAssetId: "asset_product",
  subtitlesEnabled: true
}, "user_1");

expect(project.shots.length === 3, "V1 projects must create exactly three shots");
project = replaceShot(project, 1, {
  shotType: "talking_portrait",
  dialogue: "你好，这是第一段。",
  targetDurationSeconds: 5
});
project = replaceShot(project, 2, {
  shotType: "product_voiceover",
  dialogue: "接下来看看商品细节。",
  targetDurationSeconds: 5
});
project = replaceShot(project, 3, {
  shotType: "talking_portrait",
  dialogue: "感谢观看，我们下次见。",
  targetDurationSeconds: 5
});

expect(
  assertVideoGenerationReady(project, project.shots[0], {
    characterAsset: { id: "asset_character" },
    productAsset: { id: "asset_product" }
  }) === true,
  "Valid talking shots should be ready"
);

let current = transitionShot(project.shots[0], "generating_audio");
current = transitionShot(current, "audio_ready", {
  actualAudioDurationSeconds: 5.4,
  audioAssetId: "asset_audio"
});
current = transitionShot(current, "generating_video");
current = transitionShot(current, "lip_syncing");
current = transitionShot(current, "awaiting_review");
current = transitionShot(current, "approved", { approvedVersionId: "version_1" });
expect(current.status === "approved", "Talking shot should complete the review path");

let tooLongRejected = false;
try {
  assertVideoGenerationReady(project, {
    ...project.shots[0],
    status: "audio_ready",
    actualAudioDurationSeconds: 6.1
  }, { characterAsset: { id: "asset_character" } });
} catch (error) {
  tooLongRejected = error.code === "VIDEO_AUDIO_TOO_LONG";
}
expect(tooLongRejected, "Audio longer than six seconds must be rejected");

let compositionRejected = false;
try {
  assertCompositionReady(project);
} catch (error) {
  compositionRejected = error.code === "VIDEO_SHOTS_NOT_APPROVED";
}
expect(compositionRejected, "Unapproved shots must block composition");

console.log(JSON.stringify({ ok: true, cases: 8 }, null, 2));
```

- [ ] **Step 2: Run the domain verification and confirm failure**

Run: `npm.cmd run verify:video-domain`

Expected: FAIL with `Cannot find module '../services/videoProjectDomain'`.

- [ ] **Step 3: Implement the domain module**

Implement immutable constructors and state transitions with these exact constants:

```js
const SHOT_TYPES = new Set(["talking_portrait", "product_voiceover"]);
const SHOT_TRANSITIONS = {
  draft: new Set(["generating_audio"]),
  generating_audio: new Set(["audio_ready", "failed"]),
  audio_ready: new Set(["generating_audio", "generating_video"]),
  generating_video: new Set(["lip_syncing", "awaiting_review", "failed"]),
  lip_syncing: new Set(["awaiting_review", "failed"]),
  awaiting_review: new Set(["approved", "generating_audio", "generating_video"]),
  approved: new Set(["generating_audio", "generating_video"]),
  failed: new Set(["generating_audio", "generating_video"])
};
const PROJECT_TRANSITIONS = {
  draft: new Set(["generating_shots"]),
  generating_shots: new Set(["awaiting_shot_review", "failed"]),
  awaiting_shot_review: new Set(["generating_shots", "composing"]),
  composing: new Set(["awaiting_final_review", "failed"]),
  awaiting_final_review: new Set(["completed", "awaiting_shot_review", "composing"]),
  completed: new Set(["awaiting_shot_review"]),
  failed: new Set(["generating_shots", "composing"])
};
```

Validation must emit `createHttpError(400, code, message)` with stable codes:

```text
VIDEO_INVALID_SHOT_TYPE
VIDEO_INVALID_SEQUENCE
VIDEO_DIALOGUE_REQUIRED
VIDEO_CHARACTER_REQUIRED
VIDEO_PRODUCT_REQUIRED
VIDEO_AUDIO_REQUIRED
VIDEO_AUDIO_TOO_LONG
VIDEO_SHOTS_NOT_APPROVED
VIDEO_INVALID_TRANSITION
```

- [ ] **Step 4: Run verification**

Run: `npm.cmd run verify:video-domain`

Expected: PASS with `{ "ok": true, "cases": 8 }`.

- [ ] **Step 5: Commit**

```powershell
git add server/services/videoProjectDomain.js server/scripts/verifyVideoProjectDomain.js package.json
git commit -m "feat: add video project domain"
```

---

### Task 2: Video Project Persistence Service

**Files:**
- Create: `server/services/videoProjectService.js`
- Create: `server/scripts/verifyVideoProjectService.js`
- Modify: `server/repositories/jsonRepository.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1 domain functions and `storageRepository.updateDatabase`.
- Produces: `createProject(input, actorId)`, `getProject(projectId, actor)`, `updateProject(projectId, patch, actor)`, `putShot(projectId, sequence, input, actor)`, `createMediaJob(projectId, shotId, jobType, inputSnapshot, actor)`, `patchMediaJob(jobId, patch)`, `createVideoVersion(input)`, `reviewShot(projectId, sequence, input, actor)`, `reviewFinal(projectId, input, actor)`.

- [ ] **Step 1: Add a failing service verification**

Use an isolated temporary JSON store and verify one atomic lifecycle:

```js
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), "frame-video-service-")),
  "database.json"
);

const service = require("../services/videoProjectService");

async function main() {
  const project = await service.createProject({
    title: "Three shots",
    aspectRatio: "9:16",
    voiceProfileId: "voice_demo",
    characterAssetId: "asset_character",
    productAssetId: "asset_product"
  }, "user_1");

  await service.putShot(project.id, 1, {
    shotType: "talking_portrait",
    dialogue: "第一段台词。",
    targetDurationSeconds: 5
  }, "user_1");

  const job = await service.createMediaJob(
    project.id,
    project.shots[0].id,
    "tts",
    { text: "第一段台词。", voiceProfileId: "voice_demo" },
    "user_1"
  );

  if (job.status !== "queued" || job.attempt !== 1) {
    throw new Error("New media jobs must be queued as attempt one");
  }

  const loaded = await service.getProject(project.id, { id: "user_1", role: "designer" });
  if (loaded.shots.length !== 3 || loaded.mediaJobs.length !== 1) {
    throw new Error("Project detail must include shots and jobs");
  }

  console.log(JSON.stringify({ ok: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

- [ ] **Step 2: Run it and confirm failure**

Run: `npm.cmd run verify:video-service`

Expected: FAIL because `videoProjectService` does not exist.

- [ ] **Step 3: Extend the JSON database shape**

Add these arrays to both `EMPTY_DATABASE` and `normalizeDatabase()`:

```js
videoProjects: [],
videoShots: [],
voiceProfiles: [],
mediaGenerationJobs: [],
videoVersions: []
```

- [ ] **Step 4: Implement transactional service writes**

Every mutation must use one `updateDatabase((database) => nextDatabase)` call. `createMediaJob()` must snapshot exact submitted fields and create:

```js
{
  id: createId("mediajob"),
  projectId,
  shotId: shotId || null,
  jobType,
  provider: inputSnapshot.provider || null,
  upstreamTaskId: null,
  inputSnapshot: structuredClone(inputSnapshot),
  status: "queued",
  attempt: 1,
  cost: null,
  errorCode: null,
  errorMessage: null,
  outputAssetId: null,
  createdBy: actorId,
  createdAt: now,
  updatedAt: now
}
```

Access rules:

- owner, `admin`, and `reviewer` may read;
- owner, `admin`, and `designer` may edit;
- only `admin` and `reviewer` may approve when `AUTH_REQUIRED=true`;
- offline verification with `AUTH_REQUIRED=false` remains compatible.

- [ ] **Step 5: Run focused verification**

Run: `npm.cmd run verify:video-domain && npm.cmd run verify:video-service`

Expected: both PASS.

- [ ] **Step 6: Commit**

```powershell
git add server/repositories/jsonRepository.js server/services/videoProjectService.js server/scripts/verifyVideoProjectService.js package.json
git commit -m "feat: persist video projects and jobs"
```

---

### Task 3: Provider Contracts and Deterministic Mocks

**Files:**
- Create: `server/providers/speechProvider.js`
- Create: `server/providers/talkingVideoProvider.js`
- Create: `server/providers/productVideoProvider.js`
- Create: `server/providers/mockSpeechProvider.js`
- Create: `server/providers/mockTalkingVideoProvider.js`
- Create: `server/providers/mockProductVideoProvider.js`
- Create: `server/scripts/verifyVideoProviderContracts.js`
- Modify: `server/config/env.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `package.json`

**Interfaces:**
- Consumes: normalized job input snapshots from Task 2.
- Produces: `speechProvider.submit/get`, `talkingVideoProvider.submit/get/cancel`, `productVideoProvider.submit/get/cancel`; all return normalized async results.

- [ ] **Step 1: Write a failing Provider contract verification**

```js
process.env.VIDEO_PROVIDER = "mock";
process.env.SPEECH_PROVIDER = "mock";

const speech = require("../providers/speechProvider");
const talking = require("../providers/talkingVideoProvider");
const product = require("../providers/productVideoProvider");

async function verify(provider, input, expectedKind) {
  const submitted = await provider.submit(input);
  if (!submitted.upstreamTaskId) throw new Error(`${expectedKind} submission needs an upstreamTaskId`);
  const result = await provider.get(submitted.upstreamTaskId);
  if (result.status !== "succeeded" || result.output.kind !== expectedKind) {
    throw new Error(`${expectedKind} must normalize a successful result`);
  }
}

async function main() {
  await verify(speech, {
    text: "测试配音",
    voiceId: "mock_zh_female",
    speed: 1
  }, "audio");
  await verify(talking, {
    characterAsset: { id: "character", url: "/fixtures/character.png" },
    audioAsset: { id: "audio", url: "/fixtures/audio.wav" },
    aspectRatio: "9:16"
  }, "video");
  await verify(product, {
    productAsset: { id: "product", url: "/fixtures/product.png" },
    duration: 5,
    aspectRatio: "9:16"
  }, "video");
  console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npm.cmd run verify:video-providers`

Expected: FAIL because Provider modules do not exist.

- [ ] **Step 3: Define the normalized Provider result**

All adapters must return one of:

```js
{ status: "submitted", upstreamTaskId: "..." }
{ status: "polling", upstreamTaskId: "...", retryAfterMs: 2000 }
{
  status: "succeeded",
  upstreamTaskId: "...",
  output: {
    kind: "audio" | "video",
    sourceUrl: "https://..." | "data:...",
    mimeType: "audio/wav" | "video/mp4",
    durationSeconds: 5.2,
    timing: []
  },
  cost: null
}
{
  status: "failed",
  upstreamTaskId: "...",
  errorCode: "PROVIDER_REJECTED" | "PROVIDER_TIMEOUT" | "PROVIDER_FAILED",
  errorMessage: "..."
}
```

- [ ] **Step 4: Implement mock adapters and resolvers**

Mocks must generate deterministic in-memory task IDs, complete on the first `get()`, return 5-second fixture metadata, and support `forceFailure` in input for failure tests. Resolver modules reject unsupported names with `VIDEO_PROVIDER_UNSUPPORTED`.

Add optional configuration:

```text
VIDEO_WORKFLOW_ENABLED=false
SPEECH_PROVIDER=mock
VIDEO_PROVIDER=mock
SPEECH_API_BASE_URL=
SPEECH_API_KEY=
VIDEO_API_BASE_URL=
VIDEO_API_KEY=
VIDEO_POLL_INTERVAL_MS=2000
VIDEO_JOB_TIMEOUT_MS=180000
FFMPEG_PATH=ffmpeg
FFPROBE_PATH=ffprobe
```

Runtime validation must require real API keys only when `VIDEO_WORKFLOW_ENABLED=true` and the corresponding Provider is not `mock`.

- [ ] **Step 5: Run focused verification**

Run: `npm.cmd run verify:config && npm.cmd run verify:video-providers`

Expected: both PASS.

- [ ] **Step 6: Commit**

```powershell
git add server/providers server/config/env.js server/config/validateRuntimeConfig.js server/scripts/verifyVideoProviderContracts.js .env.example package.json
git commit -m "feat: define video provider contracts"
```

---

### Task 4: Recoverable Video Job Runner

**Files:**
- Create: `server/services/videoJobRunner.js`
- Create: `server/scripts/verifyVideoJobRunner.js`
- Modify: `server/services/assetService.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 2 service, Task 3 Provider contracts, existing Asset service.
- Produces: `enqueue(jobId)`, `run(jobId)`, `recoverPendingJobs()`, `retry(jobId, actor)`, `stop()`.

- [ ] **Step 1: Write the failing runner verification**

Create a temporary JSON database, a project, one talking shot, and a queued TTS job. The test must assert:

```js
const completed = await runner.run(ttsJob.id);
if (completed.status !== "succeeded") throw new Error("TTS job must succeed");
if (!completed.upstreamTaskId) throw new Error("Accepted Provider task ID must persist");
if (!completed.outputAssetId) throw new Error("Successful output must become an Asset");

const beforeRecovery = await service.patchMediaJob(ttsJob.id, {
  status: "polling",
  upstreamTaskId: "mock_existing_task"
});
await runner.recoverPendingJobs();
const afterRecovery = await service.getMediaJob(ttsJob.id);
if (afterRecovery.attempt !== beforeRecovery.attempt) {
  throw new Error("Recovery must poll the existing task instead of resubmitting");
}
```

- [ ] **Step 2: Run and confirm failure**

Run: `npm.cmd run verify:video-runner`

Expected: FAIL because `videoJobRunner` does not exist.

- [ ] **Step 3: Add generated media registration**

Add one focused Asset service interface:

```js
async function registerGeneratedMedia({
  ownerId,
  taskId,
  kind,
  mimeType,
  sourceUrl,
  durationSeconds,
  metadata
}) {
  // Download or decode into the configured upload directory,
  // validate the final file exists and is non-empty,
  // then atomically create the Asset record.
}
```

Allowed generated media MIME types in V1:

```text
audio/wav
audio/mpeg
video/mp4
text/vtt
application/x-subrip
```

- [ ] **Step 4: Implement the stage runner**

The runner must:

1. load the internal job;
2. skip terminal jobs;
3. select Provider by `jobType`;
4. persist `submitting` before calling `submit()`;
5. persist `upstreamTaskId` immediately after acceptance;
6. poll existing `upstreamTaskId` without resubmitting;
7. register output as an Asset;
8. persist cost, duration, output Asset, and terminal state;
9. patch the related shot state and actual audio duration;
10. map timeouts and rejections to stable error codes.

Do not use an unbounded loop. Use `VIDEO_JOB_TIMEOUT_MS` and schedule subsequent polling with `setTimeout`.

- [ ] **Step 5: Recover jobs at server startup**

After `ensureDatabase()` succeeds in `server/index.js`, call:

```js
if (process.env.VIDEO_WORKFLOW_ENABLED === "true") {
  await videoJobRunner.recoverPendingJobs();
}
```

Recovery includes `queued`, `submitting`, and `polling` jobs. A `submitting` job without `upstreamTaskId` becomes `failed` with `VIDEO_SUBMISSION_STATE_UNKNOWN`; it is not automatically resubmitted.

- [ ] **Step 6: Run focused verification**

Run: `npm.cmd run verify:video-service && npm.cmd run verify:video-providers && npm.cmd run verify:video-runner`

Expected: all PASS.

- [ ] **Step 7: Commit**

```powershell
git add server/services/videoJobRunner.js server/services/assetService.js server/scripts/verifyVideoJobRunner.js server/index.js package.json
git commit -m "feat: run recoverable video jobs"
```

---

### Task 5: FFmpeg Composition Pipeline

**Files:**
- Create: `server/services/mediaComposer.js`
- Create: `server/scripts/verifyMediaComposer.js`
- Modify: `server/services/videoJobRunner.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: three approved shot video Assets and optional word timing.
- Produces: `probe(filePath)`, `normalizeClip(inputPath, outputPath, options)`, `createVtt(shots)`, `composeProject(input)`.

- [ ] **Step 1: Write a failing composer verification**

Use generated color/sine fixtures rather than committed binaries:

```js
const result = await composer.composeProject({
  projectId: "video_demo",
  aspectRatio: "9:16",
  frameRate: 30,
  subtitlesEnabled: true,
  shots: [
    { sequence: 1, videoPath: fixtures[0], dialogue: "第一段", durationSeconds: 5 },
    { sequence: 2, videoPath: fixtures[1], dialogue: "第二段", durationSeconds: 5 },
    { sequence: 3, videoPath: fixtures[2], dialogue: "第三段", durationSeconds: 5 }
  ],
  outputDir
});

if (!fs.existsSync(result.videoPath)) throw new Error("Final MP4 must exist");
if (!fs.existsSync(result.subtitlePath)) throw new Error("Subtitle file must exist");
if (result.durationSeconds < 14 || result.durationSeconds > 18) {
  throw new Error("Final duration must remain in the accepted range");
}
```

If FFmpeg is unavailable, the verification must print `{ "ok": true, "skipped": "ffmpeg unavailable" }` and exit zero; CI/deployment acceptance must separately require a non-skipped result.

- [ ] **Step 2: Run and confirm failure**

Run: `npm.cmd run verify:video-composer`

Expected: FAIL because `mediaComposer` does not exist.

- [ ] **Step 3: Implement safe process invocation**

Use `spawnFile`/`execFile`, never string-built shell commands. Normalize clips to:

```text
H.264 video
AAC audio
yuv420p
30 fps
1080x1920 for 9:16
1920x1080 for 16:9
48 kHz stereo audio
-16 LUFS integrated target
```

Generate WebVTT timestamps cumulatively from probed shot durations. Escape subtitle content and file paths without passing user text through a shell.

- [ ] **Step 4: Connect composition jobs**

For `jobType === "composition"`, `videoJobRunner` loads the three approved versions in sequence, calls `composeProject()`, registers both subtitle and final MP4 Assets, creates a final `VideoVersion`, and transitions the project to `awaiting_final_review`.

- [ ] **Step 5: Run verification**

Run: `npm.cmd run verify:video-composer && npm.cmd run verify:video-runner`

Expected: PASS; on a workstation with FFmpeg, composer verification must report a duration in the 14–18 second range.

- [ ] **Step 6: Commit**

```powershell
git add server/services/mediaComposer.js server/services/videoJobRunner.js server/scripts/verifyMediaComposer.js package.json
git commit -m "feat: compose reviewed video shots"
```

---

### Task 6: Video HTTP API and Authorization

**Files:**
- Create: `server/routes/videoProjects.js`
- Create: `server/scripts/verifyVideoProjectHttp.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 2 service, Task 4 runner.
- Produces: the API routes defined in the approved design.

- [ ] **Step 1: Write the failing HTTP verification**

Start the app with isolated storage and mock Providers, then verify:

```js
const created = await api("POST", "/api/video-projects", {
  title: "HTTP demo",
  aspectRatio: "9:16",
  voiceProfileId: "voice_demo",
  characterAssetId: "asset_character",
  productAssetId: "asset_product",
  subtitlesEnabled: true
});
expect(created.status === 201, "Project creation should return 201");

for (const sequence of [1, 2, 3]) {
  const shot = await api("PUT", `/api/video-projects/${created.body.data.id}/shots/${sequence}`, {
    shotType: sequence === 2 ? "product_voiceover" : "talking_portrait",
    dialogue: `第${sequence}段台词`,
    targetDurationSeconds: 5
  });
  expect(shot.status === 200, "Shot updates should succeed");
}

const premature = await api(
  "POST",
  `/api/video-projects/${created.body.data.id}/composition-jobs`,
  {}
);
expect(
  premature.status === 409
    && premature.body.error.code === "VIDEO_SHOTS_NOT_APPROVED",
  "Composition must reject unapproved shots"
);
```

Add cases for anonymous mutation rejection when auth is enabled, reviewer approval, owner read access, cross-user rejection, duplicate submission, audio-too-long rejection, and internal job polling.

- [ ] **Step 2: Run and confirm failure**

Run: `npm.cmd run verify:video-http`

Expected: FAIL with route `404`.

- [ ] **Step 3: Implement routes**

Mount under `/api`:

```js
router.post("/video-projects", requireRole(["admin", "operator", "designer"]), createProject);
router.get("/video-projects/:projectId", requireAuth, getProject);
router.patch("/video-projects/:projectId", requireRole(["admin", "operator", "designer"]), updateProject);
router.put("/video-projects/:projectId/shots/:sequence", requireRole(["admin", "operator", "designer"]), putShot);
router.post("/video-projects/:projectId/shots/:sequence/audio-jobs", requireRole(["admin", "operator", "designer"]), createAudioJob);
router.post("/video-projects/:projectId/shots/:sequence/video-jobs", requireRole(["admin", "operator", "designer"]), createVideoJob);
router.post("/video-projects/:projectId/shots/:sequence/reviews", requireRole(["admin", "reviewer"]), reviewShot);
router.post("/video-projects/:projectId/composition-jobs", requireRole(["admin", "operator", "designer"]), createCompositionJob);
router.post("/video-projects/:projectId/final-reviews", requireRole(["admin", "reviewer"]), reviewFinal);
router.get("/media-jobs/:jobId", requireAuth, getMediaJob);
```

Use `sendSuccess()`. Asynchronous job creation returns `202`; project creation returns `201`.

- [ ] **Step 4: Add duplicate submission protection**

Before creating a job, reject an existing nonterminal job with the same:

```text
projectId
shotId
jobType
inputSnapshot hash
```

Return HTTP `409` and `VIDEO_DUPLICATE_JOB`.

- [ ] **Step 5: Run HTTP verification**

Run: `npm.cmd run verify:video-http`

Expected: PASS with all auth, lifecycle, duplicate, and composition-gate cases.

- [ ] **Step 6: Commit**

```powershell
git add server/routes/videoProjects.js server/scripts/verifyVideoProjectHttp.js server/index.js package.json
git commit -m "feat: expose video project API"
```

---

### Task 7: Three-Shot Browser Workspace

**Files:**
- Create: `videoWorkspace.js`
- Create: `server/scripts/verifyVideoWorkspace.js`
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 6 HTTP API.
- Produces: `window.FrameVideoWorkspace` with pure adapters plus `mountVideoWorkspace(root, apiClient)`.

- [ ] **Step 1: Write failing UI adapter verification**

```js
const {
  estimateSpeechDuration,
  validateShotDraft,
  buildVideoProjectViewModel
} = require("../../videoWorkspace.js");

function expect(value, message) {
  if (!value) throw new Error(message);
}

expect(estimateSpeechDuration("一二三四五六七八九十", 1) > 0, "Duration estimate is required");
expect(
  validateShotDraft({
    shotType: "talking_portrait",
    dialogue: "",
    characterAssetId: null
  }).map((item) => item.code).join(",") === "VIDEO_DIALOGUE_REQUIRED,VIDEO_CHARACTER_REQUIRED",
  "Shot validation must expose stable codes"
);

const view = buildVideoProjectViewModel({
  shots: [
    { sequence: 1, status: "approved" },
    { sequence: 2, status: "awaiting_review" },
    { sequence: 3, status: "approved" }
  ]
});
expect(view.canCompose === false, "All three shots must be approved");

console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
```

- [ ] **Step 2: Run and confirm failure**

Run: `npm.cmd run verify:video-ui`

Expected: FAIL because `videoWorkspace.js` does not exist.

- [ ] **Step 3: Implement pure UI adapters**

Export for Node verification and attach to `window` in browsers:

```js
const api = {
  estimateSpeechDuration,
  validateShotDraft,
  buildVideoProjectViewModel,
  mountVideoWorkspace
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.FrameVideoWorkspace = api;
```

The duration estimate is advisory only. The true Provider audio duration remains the generation gate.

- [ ] **Step 4: Add the workspace shell**

Add one `section` with:

```html
<section id="videoWorkspace" class="video-workspace" aria-labelledby="videoWorkspaceTitle">
  <header class="video-workspace-header">
    <div>
      <small>音频优先视频 Demo</small>
      <h2 id="videoWorkspaceTitle">三镜头口型视频</h2>
    </div>
    <button id="videoCreateProjectButton" type="button">创建项目</button>
  </header>
  <div id="videoProjectSettings"></div>
  <div id="videoShotList" aria-live="polite"></div>
  <section id="videoCompositionPanel" aria-label="最终合成"></section>
</section>
<script src="videoWorkspace.js"></script>
```

Render exactly three shot cards. Each card includes type, dialogue, estimated duration, audio generation, audio preview, video generation, video preview, retry, and review controls.

- [ ] **Step 5: Implement accessible async behavior**

- Disable video generation until audio is ready.
- Disable composition until all three shots are approved.
- Preserve committed data when refresh GET fails.
- Announce status changes with `aria-live`.
- Return focus to the triggering button after dialogs close.
- Do not autoplay audio or video.
- Use `<video controls playsinline>` and `<audio controls>`.

- [ ] **Step 6: Add scoped responsive styles**

All new selectors start with `.video-workspace`. At widths below `900px`, settings, shot cards, and final preview stack into one column. Do not alter existing global typography or button rules.

- [ ] **Step 7: Run verification**

Run: `npm.cmd run verify:video-ui && npm.cmd run verify:ui-v2 && npm.cmd run encoding:check`

Expected: all PASS.

- [ ] **Step 8: Commit**

```powershell
git add videoWorkspace.js server/scripts/verifyVideoWorkspace.js index.html styles.css package.json
git commit -m "feat: add three-shot video workspace"
```

---

### Task 8: Integrated Verification, Documentation, and Release Gate

**Files:**
- Modify: `package.json`
- Modify: `README.md`
- Create: `docs/verification/audio-first-video-demo-acceptance.md`

**Interfaces:**
- Consumes: all prior tasks.
- Produces: repeatable offline verification and an explicit real-Provider acceptance record.

- [ ] **Step 1: Add a video verification aggregate**

Add:

```json
"verify:video": "npm run verify:video-domain && npm run verify:video-service && npm run verify:video-providers && npm run verify:video-runner && npm run verify:video-composer && npm run verify:video-http && npm run verify:video-ui"
```

Append `npm run verify:video` to the main `verify` chain after existing domain/UI checks and before live smoke tests.

- [ ] **Step 2: Run the complete offline video suite**

Run: `npm.cmd run verify:video`

Expected: PASS. `verify:video-composer` may report a documented skip only on developer machines without FFmpeg; deployment acceptance may not skip it.

- [ ] **Step 3: Run existing regressions**

Run:

```powershell
npm.cmd run verify:providers
npm.cmd run verify:generation-state
npm.cmd run verify:product-card-http
npm.cmd run verify:ui-v2
npm.cmd run verify:generation-ui
npm.cmd run encoding:check
```

Expected: all PASS. If PostgreSQL-dependent scripts require the local database, start the documented PostgreSQL service and rerun; do not record an environment failure as a pass.

- [ ] **Step 4: Document operation and limits**

Update README with:

- `VIDEO_WORKFLOW_ENABLED` and Provider variables;
- FFmpeg/ffprobe runtime requirement;
- three-shot user flow;
- API endpoint summary;
- recovery behavior;
- explicit V1 limitations: single visible speaker, 5–6 seconds per shot, no voice clone, no AI script generation.

- [ ] **Step 5: Create the acceptance record**

The record must separate:

```text
Offline automation: PASS / FAIL
FFmpeg integration: PASS / SKIPPED / FAIL
PostgreSQL HTTP: PASS / NOT RUN / FAIL
Real Provider: PASS / NOT RUN / FAIL
Browser manual review: PASS / NOT RUN / FAIL
```

For real Provider acceptance, record three upstream task IDs, latency, cost, exact input duration, output duration, dialogue accuracy, lip-sync score, face-stability score, and final deliverability decision. Never put API keys or signed asset URLs in the document.

- [ ] **Step 6: Run the full repository gate**

Run: `npm.cmd run verify`

Expected: exit code `0`. If environment-only prerequisites block it, record the exact failing command and error in the acceptance document and do not claim the repository gate passed.

- [ ] **Step 7: Commit**

```powershell
git add package.json README.md docs/verification/audio-first-video-demo-acceptance.md
git commit -m "docs: add video demo release gate"
```

## Execution Notes

- Before Task 1, use `using-git-worktrees` to create an isolated worktree unless already operating in one.
- Implement each task with `test-driven-development`: observe the focused test fail before writing production code.
- After each task, run its focused verification and request a code review before proceeding.
- Before claiming V1 complete, use `verification-before-completion` and run Task 8's full gate with fresh output.
- Real paid Provider smoke tests require explicit user authorization, one non-sensitive character image, and the minimum three 5–6 second requests needed for acceptance.
