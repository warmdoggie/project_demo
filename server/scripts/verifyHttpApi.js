const fs = require("fs/promises");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
require("../config/env");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");
const { REQUIRED_CHECK_KEYS } = require("../providers/fidelityProvider");

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited before becoming ready (${child.exitCode})`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return response.json();
    } catch (_) {
      // The child may still be binding its port.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not become healthy in time");
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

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

async function runIdentityHttpPhase() {
  const fixture = await startFrameFixture("frame_http_identity", "frame-http-identity-", {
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
  });
  try {
    const email = "contract-admin@example.com";
    const password = "ContractPassword-2026!";
    const login = await request(fixture.baseUrl, "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password })
    });
    expect(login.response.ok, `Identity login should succeed: ${JSON.stringify(login.payload)}`);
    const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
    const createdTask = await request(fixture.baseUrl, "/api/tasks", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ title: "HTTP identity lifecycle", workflowType: "suite", imageTypes: ["main"] })
    });
    expect(createdTask.response.status === 201, "Identity fixture should create a suite task");
    const taskId = createdTask.payload.data.task.id;
    const createAsset = (type, fileName, url) => request(fixture.baseUrl, `/api/tasks/${taskId}/assets`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ type, fileName, mimeType: "image/png", url })
    });
    const [standardAssetResponse, styleAssetResponse] = await Promise.all([
      createAsset("product_standard", "standard.png", "/mock/standard.png"),
      createAsset("reference_layout", "style.png", "/mock/style.png")
    ]);
    expect(standardAssetResponse.response.status === 201 && styleAssetResponse.response.status === 201, "Identity prompt assets should be created");
    const identityCreated = await request(fixture.baseUrl, "/api/prompt-optimizations", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ taskId, pipelineVersion: "identity_creative_v1", productIdentityAssetIds: [standardAssetResponse.payload.data.asset.id], creativeReferenceAssetIds: [styleAssetResponse.payload.data.asset.id], userDirection: "整体更年轻大胆", visualStyle: "UNVERIFIED HIDDEN STYLE", suiteSlots: [{ slotInstanceId: "identity_http_hero", slotIndex: 1, slotType: "hero" }, { slotInstanceId: "identity_http_detail", slotIndex: 2, slotType: "product_detail" }] })
    });
    expect(identityCreated.response.status === 201 && identityCreated.payload.data.plan.factsSnapshot.productName === "" && identityCreated.payload.data.plan.visualStyle === "" && identityCreated.payload.data.plan.brief.styleText === "", "Identity HTTP creation accepts the two-upload designer contract while ignoring hidden classic style");
    const identityPlanId = identityCreated.payload.data.plan.id;
    const identityAnalyzed = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/analyze`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    expect(identityAnalyzed.response.ok && identityAnalyzed.payload.data.plan.productIdentityIr && !JSON.stringify(identityAnalyzed.payload.data.plan.styleIr).includes("UNVERIFIED HIDDEN STYLE"), "Identity HTTP analysis builds ProductIdentityIR without hidden classic style");
    await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/review`, { method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    const identityPlanned = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    const identitySummary = identityPlanned.payload.data.plan.confirmationSummary;
    expect(identityPlanned.response.ok && identitySummary.identityAssetCount === 1 && identitySummary.creativeReferenceCount === 1 && identitySummary.plannedImageCount === 2 && !JSON.stringify(identityPlanned.payload.data).includes("UNVERIFIED HIDDEN STYLE"), "Identity HTTP planning and confirmation remain free of hidden classic style");
    const preConfirmationStart = await request(fixture.baseUrl, `/api/prompt-optimization-items/${identityPlanned.payload.data.items[0].id}/generation-jobs`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    expect(preConfirmationStart.response.status === 409 && preConfirmationStart.payload.error.code === "PLAN_NOT_CONFIRMED", "Identity HTTP generation performs no work before explicit confirmation");
    const identityDirectionUpdate = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/direction`, { method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ userDirection: "改成更克制的结构感" }) });
    expect(identityDirectionUpdate.response.ok && identityDirectionUpdate.payload.data.plan.status === "reviewed" && identityDirectionUpdate.payload.data.plan.confirmationSummary === null && identityDirectionUpdate.payload.data.plan.creativeRevision === 2 && identityDirectionUpdate.payload.data.items.length === 0, "Identity direction edits invalidate the old confirmation without starting generation");
    const identityInterruptedReplan = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}`, { headers: { Cookie: cookie } });
    expect(identityInterruptedReplan.response.ok && identityInterruptedReplan.payload.data.plan.status === "reviewed" && identityInterruptedReplan.payload.data.plan.confirmationSummary === null && identityInterruptedReplan.payload.data.items.length === 0, "Reloading between direction PATCH and planning returns a recoverable state without stale current items");
    const identityTaskBeforeReplan = await request(fixture.baseUrl, `/api/tasks/${taskId}`, { headers: { Cookie: cookie } });
    expect(identityTaskBeforeReplan.response.ok && identityTaskBeforeReplan.payload.data.jobs.length === 0, "Direction revision and interrupted reload create zero image-generation jobs");
    const identityReplanned = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    expect(identityReplanned.response.ok && identityReplanned.payload.data.plan.userDirection === "改成更克制的结构感" && identityReplanned.payload.data.plan.confirmationSummary.plannedImageCount === 2, "Identity HTTP replanning returns a fresh confirmation without a paid generation request");
    const identityReplannedAgain = await request(fixture.baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    expect(identityReplannedAgain.response.ok && identityReplannedAgain.payload.data.plan.creativeRevision === 2 && JSON.stringify(identityReplannedAgain.payload.data.items.map((item) => item.id)) === JSON.stringify(identityReplanned.payload.data.items.map((item) => item.id)), "Repeated same-revision identity planning returns the cached current items");
    const identityTaskAfterReplan = await request(fixture.baseUrl, `/api/tasks/${taskId}`, { headers: { Cookie: cookie } });
    expect(identityTaskAfterReplan.response.ok && identityTaskAfterReplan.payload.data.jobs.length === 0 && identityTaskAfterReplan.payload.data.promptOptimization.items.length === 2 && identityTaskAfterReplan.payload.data.promptOptimization.items.every((item) => item.creativeRevision === 2 && item.status !== "stale"), "Successful identity replanning returns only current-revision Prompt Items and zero image-generation jobs");
  } finally {
    await fixture.stop();
  }
}

async function main() {
  await runIdentityHttpPhase();
  const fixture = await startFrameFixture("frame_http_api", "frame-http-api-", {
    AI_PROVIDER: "mock",
    VISUAL_ANALYZER_PROVIDER: "mock",
    CREATIVE_PLANNER_PROVIDER: "mock",
    CREATIVE_CONCEPT_PLANNER_PROVIDER: "mock",
    LAYOUT_PLANNER_PROVIDER: "mock",
    COPY_AGENT_PROVIDER: "mock",
    PROMPT_PIPELINE_DEFAULT: "legacy_v5",
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false",
    FIDELITY_VERIFICATION_ENABLED: "true",
    FIDELITY_PROVIDER: "mock"
  });
  const { baseUrl, storageDir } = fixture;
  const email = "contract-admin@example.com";
  const password = "ContractPassword-2026!";
  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    expect(health?.success === true && health?.data?.status === "ok", "Health endpoint should report ok");
    expect(health.data.providers.promptModelRoles.visual_analyzer === "MOCK" && health.data.providers.promptModelRoles.creative_planner === "MOCK", "Health reports prompt capability-role statuses");
    expect(!JSON.stringify(health.data.providers.promptModelRoles).includes("API_KEY"), "Prompt role health never exposes credential fields");

    const currentUi = await fetch(`${baseUrl}/`);
    const currentUiHtml = await currentUi.text();
    expect(currentUi.ok && currentUiHtml.includes('data-theme="day"'), "Root entry should serve the fixed day theme UI");

    const uploadHelper = await fetch(`${baseUrl}/uploadFileCollection.js`);
    const uploadHelperSource = await uploadHelper.text();
    expect(
      uploadHelper.ok && uploadHelperSource.includes("mergeImageFiles"),
      "Root entry should serve the multi-image upload helper"
    );
    const librarySelectionHelper = await fetch(`${baseUrl}/assetLibrarySelection.js`);
    const librarySelectionSource = await librarySelectionHelper.text();
    expect(
      librarySelectionHelper.ok && librarySelectionSource.includes("createSelectionStore"),
      "Root entry should serve the asset library selection helper"
    );
    const promptWorkspaceScript = await fetch(`${baseUrl}/promptOptimizationWorkspace.js`);
    const promptWorkspaceSource = await promptWorkspaceScript.text();
    expect(
      promptWorkspaceScript.ok && promptWorkspaceSource.includes("createPromptOptimizationPlan"),
      "Root entry should serve the prompt optimization workspace"
    );
    const suiteWorkspaceStateScript = await fetch(`${baseUrl}/suiteWorkspaceState.js`);
    const suiteWorkspaceStateSource = await suiteWorkspaceStateScript.text();
    expect(
      suiteWorkspaceStateScript.ok
        && suiteWorkspaceStateScript.headers.get("content-type")?.includes("text/javascript")
        && suiteWorkspaceStateSource.includes("FrameSuiteWorkspaceState"),
      "Root entry should serve the suite workspace state runtime"
    );
    const workspaceRefreshCoordinator = await fetch(`${baseUrl}/workspaceRefreshCoordinator.js`);
    const workspaceRefreshCoordinatorSource = await workspaceRefreshCoordinator.text();
    expect(
      workspaceRefreshCoordinator.ok && workspaceRefreshCoordinatorSource.includes("createWorkspaceRefreshCoordinator"),
      "Root entry should serve the workspace refresh coordinator"
    );
    const workspaceRuntimeDependencies = [
      { file: "singleOutputState.js", marker: "FrameSingleOutputState" },
      { file: "workspaceResultReadStore.js", marker: "FrameWorkspaceResultReadStore" }
    ];
    for (const dependency of workspaceRuntimeDependencies) {
      const response = await fetch(`${baseUrl}/${dependency.file}`);
      const source = await response.text();
      expect(
        response.ok
          && response.headers.get("content-type")?.includes("text/javascript")
          && source.includes(dependency.marker),
        `${dependency.file} should be served as its browser runtime`
      );
    }

    const removedUiV2 = await fetch(`${baseUrl}/ui-v2/`);
    expect(!removedUiV2.ok, "Removed UI V2 mirror entry should not be served");

    const removedLegacyUi = await fetch(`${baseUrl}/ui-legacy/`);
    expect(!removedLegacyUi.ok, "Removed legacy UI entry should not be served");

    const unauthorized = await request(baseUrl, "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Anonymous task", workflowType: "single" })
    });
    expect(unauthorized.response.status === 401, "Protected write API should reject an anonymous request");

    const login = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    expect(login.response.ok, `Login should succeed: ${JSON.stringify(login.payload)}`);
    const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
    expect(cookie?.startsWith("frame.sid="), "Login should issue the frame.sid cookie");

    const me = await request(baseUrl, "/api/auth/me", { headers: { Cookie: cookie } });
    expect(me.response.ok && me.payload?.data?.user?.email === email, "Authenticated session should resolve the current user");

    const designerEmail = "contract-designer@example.com";
    const designerPassword = "DesignerPassword-2026!";
    const createdDesigner = await request(baseUrl, "/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ email: designerEmail, password: designerPassword, name: "Contract Designer", role: "designer" })
    });
    expect(createdDesigner.response.status === 201, "Admin should create a designer for permission verification");
    const designerLogin = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: designerEmail, password: designerPassword })
    });
    const designerCookie = designerLogin.response.headers.get("set-cookie")?.split(";")[0];
    const designerTask = await request(baseUrl, "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: designerCookie },
      body: JSON.stringify({ title: "Designer prompt workspace", workflowType: "suite", platform: "Amazon" })
    });
    expect(designerTask.response.status === 201, "Designer should create the task required by the prompt workspace");

    const tasks = await request(baseUrl, "/api/tasks", { headers: { Cookie: cookie } });
    expect(tasks.response.ok && Array.isArray(tasks.payload?.data?.tasks), "Authenticated user should be able to list tasks");

    const createdTask = await request(baseUrl, "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        title: "HTTP suite lifecycle",
        workflowType: "suite",
        imageTypes: ["main"]
      })
    });
    expect(createdTask.response.status === 201, "Authenticated user should create a suite task");
    const taskId = createdTask.payload.data.task.id;
    expect(createdTask.payload.data.task.platform === "TEMU", "New task platform must be canonicalized to TEMU");
    const libraryForm = new FormData();
    libraryForm.append("files", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "library-reference.png");
    const libraryUpload = await request(baseUrl, "/api/reference-assets/upload", {
      method: "POST",
      headers: { Cookie: cookie },
      body: libraryForm
    });
    expect(libraryUpload.response.status === 201, "Authenticated user should upload a reusable library asset");
    const libraryAsset = libraryUpload.payload.data.assets[0];
    const reusedLibrary = await request(baseUrl, `/api/tasks/${taskId}/assets/from-reference-library`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        referenceAssetIds: [libraryAsset.id],
        type: "product_white_bg",
        selectionMode: "single"
      })
    });
    expect(reusedLibrary.response.status === 201, "A library record should be reusable as a task asset");
    const reusedAsset = reusedLibrary.payload.data.assets[0];
    expect(reusedAsset.url === `/api/stored-objects/assets/${reusedAsset.id}`, "Reused stored assets should use their task-owned URL");
    expect(reusedAsset.objectKey === libraryAsset.objectKey, "Reused stored assets should retain their library object identity");
    expect(reusedAsset.metadata.referenceAssetId === libraryAsset.id, "Reused assets should retain their library source ID");
    const missingLibrary = await request(baseUrl, `/api/tasks/${taskId}/assets/from-reference-library`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        referenceAssetIds: ["missing-reference"],
        type: "reference_layout",
        selectionMode: "multiple"
      })
    });
    expect(missingLibrary.response.status === 404 && missingLibrary.payload.error.code === "NOT_FOUND", "Missing library records should be rejected explicitly");
    const standardAssetResponse = await request(baseUrl, `/api/tasks/${taskId}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        type: "product_standard",
        fileName: "standard.png",
        mimeType: "image/png",
        url: "/mock/standard.png"
      })
    });
    const styleAssetResponse = await request(baseUrl, `/api/tasks/${taskId}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        type: "reference_layout",
        fileName: "style.png",
        mimeType: "image/png",
        url: "/mock/style.png"
      })
    });
    expect(standardAssetResponse.response.status === 201 && styleAssetResponse.response.status === 201, "Prompt assets should be created");
    const standardAssetId = standardAssetResponse.payload.data.asset.id;
    const styleAssetId = styleAssetResponse.payload.data.asset.id;
    if (false) {
    const identityCreated = await request(baseUrl, "/api/prompt-optimizations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        taskId,
        pipelineVersion: "identity_creative_v1",
        productIdentityAssetIds: [standardAssetId],
        creativeReferenceAssetIds: [styleAssetId],
        userDirection: "整体更年轻大胆",
        visualStyle: "UNVERIFIED HIDDEN STYLE",
        suiteSlots: [
          { slotInstanceId: "identity_http_hero", slotIndex: 1, slotType: "hero" },
          { slotInstanceId: "identity_http_detail", slotIndex: 2, slotType: "product_detail" }
        ]
      })
    });
    expect(identityCreated.response.status === 201
      && identityCreated.payload.data.plan.factsSnapshot.productName === ""
      && identityCreated.payload.data.plan.visualStyle === ""
      && identityCreated.payload.data.plan.brief.styleText === "",
    "Identity HTTP creation accepts the two-upload designer contract while ignoring hidden classic style");
    const identityPlanId = identityCreated.payload.data.plan.id;
    const identityAnalyzed = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/analyze`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    expect(identityAnalyzed.response.ok && identityAnalyzed.payload.data.plan.productIdentityIr,
      "Identity HTTP analysis builds ProductIdentityIR from the product upload role");
    expect(!JSON.stringify(identityAnalyzed.payload.data.plan.styleIr).includes("UNVERIFIED HIDDEN STYLE"),
      "Identity HTTP analysis never promotes hidden classic style into Style IR");
    await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/review`, {
      method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    const identityPlanned = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    const identitySummary = identityPlanned.payload.data.plan.confirmationSummary;
    expect(identityPlanned.response.ok
      && identitySummary.identityAssetCount === 1
      && identitySummary.creativeReferenceCount === 1
      && identitySummary.plannedImageCount === 2
      && !JSON.stringify(identityPlanned.payload.data).includes("UNVERIFIED HIDDEN STYLE"),
    "Identity HTTP planning and confirmation remain free of hidden classic style");
    const preConfirmationStart = await request(baseUrl, `/api/prompt-optimization-items/${identityPlanned.payload.data.items[0].id}/generation-jobs`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    expect(preConfirmationStart.response.status === 409 && preConfirmationStart.payload.error.code === "PLAN_NOT_CONFIRMED",
      "Identity HTTP generation performs no work before explicit confirmation");
    const identityDirectionUpdate = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/direction`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ userDirection: "改成更克制的结构感" })
    });
    expect(identityDirectionUpdate.response.ok
      && identityDirectionUpdate.payload.data.plan.status === "reviewed"
      && identityDirectionUpdate.payload.data.plan.confirmationSummary === null
      && identityDirectionUpdate.payload.data.plan.creativeRevision === 2
      && identityDirectionUpdate.payload.data.items.length === 0,
    "Identity direction edits invalidate the old confirmation without starting generation");
    const identityInterruptedReplan = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}`, {
      headers: { Cookie: cookie }
    });
    expect(identityInterruptedReplan.response.ok
      && identityInterruptedReplan.payload.data.plan.status === "reviewed"
      && identityInterruptedReplan.payload.data.plan.confirmationSummary === null
      && identityInterruptedReplan.payload.data.items.length === 0,
    "Reloading between direction PATCH and planning returns a recoverable state without stale current items");
    const identityTaskBeforeReplan = await request(baseUrl, `/api/tasks/${taskId}`, { headers: { Cookie: cookie } });
    expect(identityTaskBeforeReplan.response.ok && identityTaskBeforeReplan.payload.data.jobs.length === 0,
      "Direction revision and interrupted reload create zero image-generation jobs");
    const identityReplanned = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    expect(identityReplanned.response.ok
      && identityReplanned.payload.data.plan.userDirection === "改成更克制的结构感"
      && identityReplanned.payload.data.plan.confirmationSummary.plannedImageCount === 2,
    "Identity HTTP replanning returns a fresh confirmation without a paid generation request");
    const identityReplannedAgain = await request(baseUrl, `/api/prompt-optimizations/${identityPlanId}/generate`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
    });
    expect(identityReplannedAgain.response.ok
      && identityReplannedAgain.payload.data.plan.creativeRevision === 2
      && JSON.stringify(identityReplannedAgain.payload.data.items.map((item) => item.id))
        === JSON.stringify(identityReplanned.payload.data.items.map((item) => item.id)),
    "Repeated same-revision identity planning returns the cached current items");
    const identityTaskAfterReplan = await request(baseUrl, `/api/tasks/${taskId}`, { headers: { Cookie: cookie } });
    expect(identityTaskAfterReplan.response.ok && identityTaskAfterReplan.payload.data.jobs.length === 0,
      "Successful identity replanning still creates zero image-generation jobs");
    expect(identityTaskAfterReplan.payload.data.promptOptimization.items.length === 2
      && identityTaskAfterReplan.payload.data.promptOptimization.items.every((item) => (
        item.creativeRevision === 2 && item.status !== "stale"
      )),
    "Reopening a replanned task returns only current-revision Prompt Items, not auditable stale history");
    }
    const compileDeterministicStyle = async (visualStyle) => {
      const created = await request(baseUrl, "/api/prompt-optimizations", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          taskId,
          productFacts: {
            productName: "Velvet Lip Gloss",
            brand: "FRAME",
            dimensions: "120 × 20 mm",
            sourceAssetIds: [standardAssetId]
          },
          selectedSlotIds: ["dimensions"],
          visualStyle
        })
      });
      const planId = created.payload.data.plan.id;
      await request(baseUrl, `/api/prompt-optimizations/${planId}/analyze`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
      });
      await request(baseUrl, `/api/prompt-optimizations/${planId}/review`, {
        method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ verifiedClaimIds: [], approvedCopies: [] })
      });
      return request(baseUrl, `/api/prompt-optimizations/${planId}/generate`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}"
      });
    };
    for (const visualStyle of ["industrial", "高级 clean luxury"]) {
      const rejectedStyle = await compileDeterministicStyle(visualStyle);
      expect(
        rejectedStyle.response.status === 400
          && rejectedStyle.payload.error.code === "PROMPT_MANUAL_STYLE_CHINESE_REQUIRED"
          && rejectedStyle.payload.error.details?.field === "visualStyle"
          && rejectedStyle.payload.error.details?.action === "edit_style",
        "HTTP deterministic style rejection tells the user which field to correct"
      );
    }
    const chineseStyle = await compileDeterministicStyle("工业金属质感");
    expect(chineseStyle.response.status === 200 && chineseStyle.payload.data.items[0].renderedPromptText.includes("视觉风格：工业金属质感"), "HTTP deterministic planning preserves valid Chinese manual style semantics");
    const createdPromptPlan = await request(baseUrl, "/api/prompt-optimizations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        taskId,
        productFacts: {
          productName: "Velvet Lip Gloss",
          brand: "FRAME",
          packageText: ["FRAME", "03"],
          skus: [{ id: "03", label: "03 Rose" }],
          claims: ["High shine finish"],
          sourceAssetIds: [standardAssetId]
        },
        selectedSlotIds: ["hero", "core_selling_point"],
        styleReferenceAssetIds: [styleAssetId],
        visualStyle: "clean premium beauty"
      })
    });
    expect(createdPromptPlan.response.status === 201, "Prompt optimization plan should be created");
    const promptPlanId = createdPromptPlan.payload.data.plan.id;
    const earlySuiteStart = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/generate-suite`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    expect(
      earlySuiteStart.response.status === 409 && earlySuiteStart.payload.error.code === "PLAN_NOT_CONFIRMED",
      "Suite generation is blocked before plan confirmation"
    );
    const unauthenticatedPromptDetail = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}`);
    expect(unauthenticatedPromptDetail.response.status === 401, "Prompt execution diagnostics require authentication when auth is enabled");
    const earlyGenerate = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}"
    });
    expect(earlyGenerate.response.status === 409 && earlyGenerate.payload.error.code === "PLAN_NOT_REVIEWED", "Prompt generation is blocked before analysis review");
    const analyzedPromptPlan = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}"
    });
    expect(analyzedPromptPlan.response.status === 200 && analyzedPromptPlan.payload.data.plan.status === "analyzed", "Prompt assets should be analyzed before planning");
    expect(analyzedPromptPlan.payload.data.plan.productVisualIr && analyzedPromptPlan.payload.data.plan.styleIr, "HTTP analysis returns both visual IRs");
    expect(analyzedPromptPlan.payload.data.plan.promptExecutions[0].kind === "analysis", "HTTP analysis returns its execution audit");
    const analyzedClaim = analyzedPromptPlan.payload.data.plan.claimRegistry[0];
    const expectedMeaning = /[\u3400-\u9fff]/u.test(analyzedClaim.value)
      ? analyzedClaim.value
      : "该英文文案对应已核验卖点，暂无中文释义，请人工复核。";
    const reviewedPromptPlan = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/review`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        verifiedClaimIds: [analyzedClaim.claimId],
        approvedCopies: [{ claimId: analyzedClaim.claimId, copyId: "copy_http_001", text: "HIGH SHINE FINISH" }]
      })
    });
    expect(reviewedPromptPlan.response.status === 200 && reviewedPromptPlan.payload.data.plan.status === "reviewed", "HTTP review unlocks planning");
    const earlyStart = await request(baseUrl, "/api/prompt-optimization-items/missing/generation-jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    expect([404, 409].includes(earlyStart.response.status), "Unconfirmed prompt item cannot start generation");
    const generatedPromptPlan = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}"
    });
    expect(generatedPromptPlan.response.status === 200 && generatedPromptPlan.payload.data.items.length === 2, "Selected slots should produce two prompt items");
    const approvedCopyItem = generatedPromptPlan.payload.data.items.find((item) => item.englishAdCopy === "HIGH SHINE FINISH");
    expect(approvedCopyItem, "Approved HTTP copy remains available as separate execution metadata");
    expect(!approvedCopyItem.renderedPromptText.includes("HIGH SHINE FINISH"), "Approved HTTP copy stays out of the Chinese review prompt");
    expect(approvedCopyItem.englishAdCopyChineseMeaning === expectedMeaning, "Approved HTTP copy retains its verified Chinese meaning or fallback");
    expect(
      generatedPromptPlan.payload.data.items.every((item) => item.versions?.compilerVersion === "prompt-compiler-v5"
        && item.versions?.creativeSchemaVersion === "creative-ir-v3"),
      "HTTP planning exposes the current compiler and Creative IR semantic versions"
    );
    expect(generatedPromptPlan.payload.data.plan.promptExecutions[0].kind === "planning", "HTTP planning returns planning, compiler, and gate stages");
    const confirmedPromptPlan = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}"
    });
    expect(confirmedPromptPlan.response.status === 200, "Prompt plan should be confirmed");
    const promptSuiteJobs = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/generate-suite`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    expect(promptSuiteJobs.response.status === 202, "Confirmed suite should start asynchronously");
    expect(promptSuiteJobs.payload.data.jobs.length === 2, "Suite endpoint should return one job per prompt item");
    expect(promptSuiteJobs.payload.data.jobs.every((entry) => entry.job.requestedCount === 1), "Suite endpoint must request one output per job");
    expect(new Set(promptSuiteJobs.payload.data.jobs.map((entry) => entry.job.canvasSlotId)).size === 2, "Suite endpoint must bind distinct slot instances");
    expect(promptSuiteJobs.payload.data.jobs.some((entry) => entry.job.prompt.userPrompt.includes("HIGH SHINE FINISH")), "Suite jobs append the exact approved English copy at runtime");
    const promptItemId = generatedPromptPlan.payload.data.items[0].id;
    const promptJob = await request(baseUrl, `/api/prompt-optimization-items/${promptItemId}/generation-jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    const repeatedPromptJob = await request(baseUrl, `/api/prompt-optimization-items/${promptItemId}/generation-jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    expect(promptJob.response.status === 202, "Confirmed prompt item should start one image job");
    expect(repeatedPromptJob.payload.data.job.id === promptJob.payload.data.job.id, "Prompt item generation should be idempotent");
    const regeneratedPromptJob = await request(baseUrl, `/api/prompt-optimization-items/${promptItemId}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ modelConfig: { provider: "mock" } })
    });
    expect(
      regeneratedPromptJob.response.status === 202 && regeneratedPromptJob.payload.data.job.id !== promptJob.payload.data.job.id,
      "Explicit regeneration should create a new generation attempt"
    );
    const promptPlanDetail = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}`, { headers: { Cookie: cookie } });
    expect(promptPlanDetail.response.ok && promptPlanDetail.payload.data.items.length === 2, "Prompt plan should be reloadable");
    expect(promptPlanDetail.payload.data.plan.agentRun.requestedModel === "mock", "Prompt detail should return planner model provenance");
    expect(promptPlanDetail.payload.data.plan.planningRuns[0].status === "ready", "Prompt detail should return planning run state");
    expect(promptPlanDetail.payload.data.plan.promptExecutions.length >= 2, "Prompt detail returns historical prompt executions");
    let verifiedPromptVersion;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const detail = await request(baseUrl, `/api/generation-jobs/${promptJob.payload.data.job.id}`, { headers: { Cookie: cookie } });
      if (detail.payload?.data?.job?.status === "manual_review_required") {
        verifiedPromptVersion = detail.payload.data.versions[0];
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(verifiedPromptVersion?.verificationStatus === "manual_review_required", "Mock images should require manual fidelity review");
    const verificationReport = await request(baseUrl, `/api/versions/${verifiedPromptVersion.id}/verification-report`, { headers: { Cookie: cookie } });
    const fidelityChecks = verificationReport.payload.data.report.checks;
    expect(verificationReport.response.ok && fidelityChecks.length === REQUIRED_CHECK_KEYS.length, "Version should expose every required fidelity check");
    expect(fidelityChecks.some((check) => check.key === "unapproved_text" && check.required === true), "Version should expose unapproved text as a required fidelity check");
    expect(
      verificationReport.payload.data.report.standardAssets.length === 1
        && verificationReport.payload.data.report.generatedAsset.id,
      "Fidelity report should expose standard and generated images for comparison"
    );
    const emptyManualApproval = await request(baseUrl, `/api/versions/${verifiedPromptVersion.id}/verification-report/manual-approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ reason: "" })
    });
    expect(emptyManualApproval.response.status === 400, "Manual fidelity approval should require a reason");
    const manualApproval = await request(baseUrl, `/api/versions/${verifiedPromptVersion.id}/verification-report/manual-approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ reason: "Compared with physical product sample" })
    });
    expect(manualApproval.response.ok && manualApproval.payload.data.report.status === "passed", "Designer should be able to record a manual approval");
    const createdJob = await request(baseUrl, `/api/tasks/${taskId}/generation-jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        requestedCount: 6,
        imageType: "main",
        prompt: { userPrompt: "Generate six HTTP candidates" },
        modelConfig: { provider: "mock" },
        idempotencyKey: "http-suite-lifecycle"
      })
    });
    expect(createdJob.response.status === 202, "Generation creation should return 202");
    expect(createdJob.payload?.data?.job?.slots?.length === 6, "Suite creation should return six slots immediately");
    expect(createdJob.payload.data.job.progress === 0, "New job should start at truthful zero progress");

    let completedJob;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const detail = await request(baseUrl, `/api/generation-jobs/${createdJob.payload.data.job.id}`, {
        headers: { Cookie: cookie }
      });
      if (detail.payload?.data?.job?.status === "succeeded") {
        completedJob = detail.payload.data;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(completedJob?.versions?.length === 6, "Polling should return six completed versions");

    const reopened = await request(baseUrl, `/api/tasks/${taskId}`, { headers: { Cookie: cookie } });
    expect(reopened.response.ok, "A generated task should be reopenable by ID");
    expect(reopened.payload.data.jobs[0].slots.length === 6, "Reopened task should retain generation slots");
    const workspaceTasks = await request(baseUrl, "/api/tasks?limit=20", { headers: { Cookie: cookie } });
    const workspaceTask = workspaceTasks.payload.data.tasks.find((item) => item.id === taskId);
    expect(workspaceTask.latestJob?.progress === 100, "Workspace task should expose its latest real job progress");

    const revisionBatch = await request(baseUrl, "/api/revision-batches", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        versionIds: [completedJob.versions[0].id],
        instruction: "Reduce the background highlight",
        targetScopes: ["background"]
      })
    });
    expect(revisionBatch.response.status === 202, "Revision batch creation should return 202");
    const revisionJobId = revisionBatch.payload.data.jobs[0].id;
    let revisedVersion;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const detail = await request(baseUrl, `/api/generation-jobs/${revisionJobId}`, { headers: { Cookie: cookie } });
      if (detail.payload?.data?.job?.status === "succeeded") {
        revisedVersion = detail.payload.data.versions[0];
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(revisedVersion?.versionNumber === 2, "Revision should create an independent V2");
    const adopted = await request(baseUrl, `/api/versions/${revisedVersion.id}/selection`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ isSelected: true })
    });
    expect(adopted.response.ok && adopted.payload.data.version.isSelected, "A version should be markable as adopted");

    console.log(JSON.stringify({ ok: true, cases: 49, phases: ["identity", "legacy"], storageDir }, null, 2));
  } finally {
    await fixture.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
