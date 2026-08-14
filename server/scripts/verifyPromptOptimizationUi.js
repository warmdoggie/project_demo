const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");
const vm = require("vm");
const {
  createPromptOptimizationWorkspaceState,
  routePromptWorkspaceWheel
} = require("../../promptOptimizationWorkspace");
const suiteWorkspaceState = require("../../suiteWorkspaceState");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function wheelEvent({ deltaX = 0, deltaY, insideColumn = false }) {
  return {
    deltaX,
    deltaY,
    defaultPrevented: false,
    target: { insideColumn },
    preventDefault() { this.defaultPrevented = true; }
  };
}

const scrollColumn = {
  scrollTop: 120,
  scrollHeight: 1000,
  clientHeight: 400,
  contains(target) { return target.insideColumn; }
};

const rightPaneUp = wheelEvent({ deltaY: -80 });
assert.equal(routePromptWorkspaceWheel(rightPaneUp, scrollColumn), true);
assert.equal(scrollColumn.scrollTop, 40);
assert.equal(rightPaneUp.defaultPrevented, true);

const rightPaneDown = wheelEvent({ deltaY: 90 });
assert.equal(routePromptWorkspaceWheel(rightPaneDown, scrollColumn), true);
assert.equal(scrollColumn.scrollTop, 130);
assert.equal(rightPaneDown.defaultPrevented, true);

const insideColumn = wheelEvent({ deltaY: 80, insideColumn: true });
assert.equal(routePromptWorkspaceWheel(insideColumn, scrollColumn), false);
assert.equal(scrollColumn.scrollTop, 130);
assert.equal(insideColumn.defaultPrevented, false);

const horizontalWheel = wheelEvent({ deltaX: 80, deltaY: 0 });
assert.equal(routePromptWorkspaceWheel(horizontalWheel, scrollColumn), false);
assert.equal(horizontalWheel.defaultPrevented, false);

scrollColumn.scrollTop = 0;
const atTop = wheelEvent({ deltaY: -80 });
assert.equal(routePromptWorkspaceWheel(atTop, scrollColumn), false);
assert.equal(atTop.defaultPrevented, false);

scrollColumn.scrollTop = 600;
const atBottom = wheelEvent({ deltaY: 80 });
assert.equal(routePromptWorkspaceWheel(atBottom, scrollColumn), false);
assert.equal(atBottom.defaultPrevented, false);

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const workspace = fs.readFileSync(path.join(root, "promptOptimizationWorkspace.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const workspaceA = createPromptOptimizationWorkspaceState();
const workspaceB = createPromptOptimizationWorkspaceState();
workspaceA.restore({ productName: "A", suiteSlotDrafts: [{ slotType: "hero" }] });
workspaceB.restore({ productName: "B", suiteSlotDrafts: [{ slotType: "comparison" }] });
expect(workspaceA.capture().productName === "A", "Suite workspace A retains its own product name");
expect(workspaceB.capture().productName === "B", "Suite workspace B retains its own product name");
expect(workspaceA.capture().suiteSlotDrafts[0].slotType === "hero", "Suite workspace A retains its own slots");
expect(workspaceB.capture().suiteSlotDrafts[0].slotType === "comparison", "Suite workspace B retains its own slots");
expect(html.includes('id="promptOptimizationView"'), "Prompt optimization workspace exists");
expect(html.includes('data-view="promptOptimization"'), "Sidebar exposes prompt optimization workspace");
expect(html.includes('id="temuWorkspaceStages"'), "Unified workspace exposes three stages");
for (const stage of ["facts", "prompts", "results"]) {
  expect(html.includes(`data-temu-stage="${stage}"`), `Unified workspace exposes ${stage} stage`);
  expect(html.includes(`data-temu-stage-panel="${stage}"`), `Unified workspace exposes ${stage} panel`);
}
expect(html.includes('id="temuSuiteResults"'), "Unified workspace keeps a persistent suite result pane");
expect((html.match(/class="suite-artboard generation-slot/g) || []).length === 6, "Unified workspace contains six result slots");
expect(html.includes('id="temuSuitePositions"'), "Prompt workspace exposes ordered suite positions");
expect(html.includes('id="temuAddSuiteSlot"'), "Prompt workspace can add a suite slot");
expect(workspace.includes("TEMU_SLOT_OPTIONS"), "Workspace retains the complete replaceable slot catalog");
expect(workspace.includes("DEFAULT_SUITE_TYPES"), "Workspace defines the approved six defaults");
expect(workspace.includes("collectSuiteSlots"), "Workspace submits ordered slot instances");
expect(workspace.includes("function setWorkspaceStage"), "Workspace owns explicit stage state");
expect(workspace.includes('setWorkspaceStage("prompts")'), "Generated Prompt plan advances to Prompt stage");
expect(workspace.includes('setWorkspaceStage("results")'), "Suite generation advances immediately to result stage");
expect(workspace.includes("function focusPromptItem"), "Result selection can focus its Prompt card");
expect(workspace.includes("function openFidelityReview"), "Unified workspace loads a selected fidelity report");
expect(workspace.includes("captureDraft"), "Unified workspace captures the active local draft");
expect(workspace.includes("restoreDraft"), "Unified workspace restores an isolated local draft");
expect(workspace.includes("openServerTask"), "Unified workspace opens persisted tasks in coordinator context");
expect(workspace.includes("disposeActiveTask"), "Unified workspace disposes only its active task poller");
expect(workspace.includes("onApproved"), "Manual approval refreshes the task projection");
expect(!workspace.includes('class="temu-generation-result"'), "Prompt cards no longer embed generated images");
expect(workspace.includes("data-suite-slot-direction"), "Each suite slot accepts a user direction");
expect(workspace.includes("data-suite-slot-remove"), "Each suite slot can be removed");
expect(workspace.includes("MAX_SUITE_SLOTS = 6"), "Suite slot count is capped at six");
expect(workspace.includes("MIN_SUITE_SLOTS = 1"), "Suite retains at least one slot");
expect(workspace.includes("userDirection:"), "Collected suite slots preserve user directions");
expect(workspace.includes("generate-suite"), "Workspace starts a confirmed suite in one action");
expect(workspace.includes("正在规划套图差异"), "Prompt planning explains that suite differentiation is being checked");
expect(workspace.includes("formatSuiteDiversityError"), "Remaining suite conflicts should be translated into actionable slot labels");
expect(workspace.includes("系统已自动调整一次但仍未通过"), "Terminal diversity copy should explain the automatic repair attempt");
const analysisApprovalSection = workspace.slice(workspace.indexOf("async function approvePromptAnalysis"), workspace.indexOf("async function createPromptOptimizationPlan"));
expect(analysisApprovalSection.includes("button.disabled = false") && analysisApprovalSection.includes("button.textContent = originalLabel"), "Prompt planning always restores the action button after failure");
expect(analysisApprovalSection.includes('document.querySelector("#temuGenerateBar").hidden = false'), "Planned Prompts immediately expose suite generation");
expect(analysisApprovalSection.includes("待生成"), "Planned Prompts use a generation-ready state");
expect(workspace.includes("window.FrameSuiteWorkspace.openTask"), "A successful Prompt suite opens the existing suite canvas through the shared bridge");
const generateSuiteSection = workspace.slice(workspace.indexOf("async function generatePromptSuite"), workspace.indexOf("function renderVerificationReport"));
const savePosition = generateSuiteSection.indexOf("await savePromptCard(card)");
const confirmPosition = generateSuiteSection.indexOf("/confirm");
const generatePosition = generateSuiteSection.indexOf("/generate-suite");
expect(savePosition >= 0 && savePosition < confirmPosition, "Suite generation saves dirty Prompt cards before confirmation");
expect(confirmPosition >= 0 && confirmPosition < generatePosition, "Suite generation confirms the plan before starting jobs");
expect(generateSuiteSection.includes("window.FrameSuiteWorkspace.openTask"), "Prompt suite should open the shared result pane after jobs are created");
expect(!generateSuiteSection.includes("Promise.allSettled"), "Prompt suite result updates use one task-level poller");
expect(!generateSuiteSection.includes("successfulCount > 0"), "Prompt suite navigation must not wait for the first successful image");
expect(workspace.includes('class="temu-standard-evidence"'), "Product standards should be collapsed into fidelity evidence");
expect(workspace.includes("verificationCheckLabels"), "Fidelity check names should be readable Chinese labels");
const verificationRenderStart = workspace.indexOf("function renderVerificationReport");
const verificationRenderSection = workspace.slice(
  verificationRenderStart,
  workspace.indexOf("renderSuitePositions();", verificationRenderStart)
);
expect(
  verificationRenderSection.includes('<div class="temu-verification-images">${generatedImage}</div>'),
  "Generated output should be the only image in the default result view"
);
const singleGenerationSection = workspace.slice(workspace.indexOf("async function generatePromptItem"), workspace.indexOf("async function generatePromptSuite"));
expect(singleGenerationSection.includes("status.textContent = error.message"), "Single Prompt generation exposes the Provider error beside its action");
expect(html.includes('id="temuGenerateSuite"'), "Workspace exposes a generate-all action");
expect(!html.includes('id="temuConfirmPlan"'), "Workspace removes the standalone plan confirmation action");
expect(!html.includes('id="temuConfirmBar"'), "Workspace removes the standalone plan confirmation bar");
expect(html.includes('id="temuProductName"') && html.includes('id="temuStandardFiles"'), "Product identity fields exist");
expect(html.includes('id="temuStyleReferenceFiles"') && html.includes('id="temuVisualStyle"'), "Style inputs exist");
for (const previewId of ["temuStandardFilePreviews", "temuStyleFilePreviews"]) {
  expect(html.includes(`id="${previewId}"`), `Local preview region exists: ${previewId}`);
}
expect((html.match(/class="temu-upload-card-control"/g) || []).length === 2, "Both TEMU file inputs use card controls");
expect((html.match(/class="file-upload-native-input"/g) || []).length >= 3, "Native file inputs are visually hidden");
expect(html.includes('src="fileUploadUi.js"'), "Shared thumbnail helper loads before workspaces");
expect(workspace.includes("renderLocalFilePreviews"), "Workspace renders local file thumbnails");
expect(workspace.includes("removeLocalFile"), "Workspace removes one selected local file");
expect(workspace.includes("localFilesByInput"), "Workspace owns removable local file collections");
expect(workspace.includes("replaceInputFiles(input, nextFiles)"), "TEMU deletion keeps the native FileList synchronized");
expect(workspace.includes('["temuStandardFiles", "temuStyleReferenceFiles"].forEach((inputId) => setLocalFiles(inputId, []))'), "Workspace disposal clears local files and rendered previews");
expect(styles.includes(".temu-upload-card-control"), "TEMU card controls have explicit styles");
expect(html.includes('id="temuStandardLibrarySummary"'), "Prompt product library selection has a visible summary");
expect(html.includes('id="temuStyleLibrarySummary"'), "Prompt style library selection has a visible summary");
expect(app.includes('inputId === "temuStandardFiles"'), "Shared summary renderer handles Prompt product assets");
expect(app.includes('inputId === "temuStyleReferenceFiles"'), "Shared summary renderer handles Prompt style assets");
expect(app.includes('class="temu-library-selection-item"'), "Prompt library summary renders selected asset rows");
expect(app.includes("escapeHtml(asset.thumbnailUrl || asset.url)"), "Prompt library summary escapes selected asset URLs");
expect(app.includes("escapeHtml(asset.fileName)"), "Prompt library summary escapes selected asset names");
expect(html.includes('id="temuPlanItems"'), "Per-image prompt review region exists");
expect(workspace.includes("data-temu-english-copy") && !workspace.includes('data-temu-english-copy readonly'), "English ad copy is editable");
expect(workspace.includes("body: { chinesePrompt, englishAdCopy }"), "Prompt save persists English ad copy");
expect(workspace.includes('state.plan?.status === "confirmed" ? "" : "disabled"'), "Per-item generation keeps its confirmation gate");
expect(workspace.includes('quality: "high"'), "Prompt suite generation requests high quality output");
expect(app.includes('className = "generated-delete-action"'), "Generated suite images expose a delete action");
const renderSuiteJobSection = app.slice(app.indexOf("function renderSuiteJob(detail)"), app.indexOf("function renderPromptSuite"));
expect(renderSuiteJobSection.includes('selector.disabled = readOnly || slot.status !== "succeeded" || !fidelityAccepted'), "Suite slots require write access, success, and the current fidelity policy");
expect(renderSuiteJobSection.includes('GenerationLifecycle.fidelityAcceptedForVersion(version, detail.fidelityVerificationEnabled)'), "Suite selection receives the current backend fidelity policy");
expect(renderSuiteJobSection.includes('if (slot.status === "manual_review_required")'), "Manual-review controls are limited to the manual-review status");
expect(html.includes('id="temuAgentRun"'), "Planner provenance region exists");
expect(html.includes('id="temuPromptRunLog"'), "Workspace contains prompt run log");
expect(html.includes('id="temuAnalysisReview"'), "Analysis review region exists");
expect(html.includes('id="temuAnalysisActionStatus"'), "Analysis action exposes local progress feedback");
expect(html.includes('id="temuProductObservations"'), "Product observations are visible");
expect(html.includes('id="temuStyleObservations"'), "Style observations are visible");
expect(workspace.includes("renderPromptAnalysisReview"), "Workspace renders analysis review");
expect(workspace.includes("collectClaimReview"), "Workspace collects explicit claim approval");
expect(workspace.includes("技术详情"), "Machine creative fields are hidden in a technical details disclosure");
expect(workspace.includes('button.textContent = "正在规划套图差异…"'), "Approval button exposes its working state");
expect(workspace.includes("temuAnalysisActionStatus"), "Approval failures render beside the action");
expect(workspace.includes("FrameProductCardUiAdapters.runPromptOptimizationPlanCreation"), "Workspace delegates task, asset, plan, and analysis creation to the tested orchestration seam");
expect(workspace.includes("clientSubmissionId"), "Suite task reservation reuses the local draft submission ID");
expect(generateSuiteSection.includes("FrameGenerationWorkspace?.markQueued"), "Suite draft is handed off only after generation jobs are queued");
expect(workspace.includes('FrameAssetLibrary?.get("temuStandardFiles")'), "TEMU standard products can come from the library");
expect(workspace.includes('FrameAssetLibrary?.get("temuStyleReferenceFiles")'), "TEMU style references can come from the library");
expect(workspace.includes("/assets/from-reference-library"), "TEMU library images become task assets without re-uploading");
expect(workspace.includes("/review"), "Workspace calls review endpoint");
for (const functionName of [
  "collectPromptOptimizationInput", "createPromptOptimizationPlan",
  "renderPromptOptimizationItems", "renderVerificationReport"
]) {
  expect(workspace.includes(`function ${functionName}`) || workspace.includes(`async function ${functionName}`), `Workspace implements ${functionName}`);
}
expect(app.includes("promptOptimizationView"), "Root navigation registers the workspace view");
expect(styles.includes(".temu-slot-card.is-selected"), "Selected slot card has a visual state");
expect(styles.includes(".temu-unified-workspace"), "Unified workspace has an explicit desktop layout");
expect(styles.includes("grid-template-columns: minmax(360px, 41%) minmax(500px, 59%)"), "Desktop workspace reserves the larger pane for final results");
expect(styles.includes(".temu-workspace-stages"), "Three-stage navigation has explicit styling");
expect(styles.includes("@media (max-width: 1100px)"), "Unified workspace collapses cleanly on narrow screens");
expect(styles.includes("@media (max-width: 1320px)") && styles.includes("minmax(320px, 41%) minmax(440px, 59%)"), "Unified workspace avoids clipping beside the desktop sidebar");
expect(styles.includes(".temu-suite-results .suite-artboards"), "Final results use a dedicated responsive grid");
expect(styles.includes(".temu-verification-status"), "Verification states have explicit styling");
expect(!styles.includes('[data-slot-status="manual_review_required"]::before'), "Manual review never covers the generated image");
expect(styles.includes(".suite-fidelity-badge"), "Manual review uses a compact badge");
expect(html.includes('<script src="promptOptimizationWorkspace.js"></script>'), "Workspace script is loaded");
expect(
  !["temuIngredients", "temuAccessories", "temuCraft", "temuAfterSales"]
    .some((id) => html.includes(`id="${id}"`) || app.includes(`"${id}"`) || workspace.includes(`"${id}"`)),
  "TEMU workspace removes the four retired product fact fields and references"
);
expect(
  !['["accessories",', '["craft",', '["ingredients",', '["after_sales",']
    .some((option) => workspace.includes(option)),
  "TEMU workspace removes slot choices that require retired product facts"
);
expect(html.includes('id="temuUsageAdvice"') && html.includes('id="temuModelProfile"'), "TEMU workspace retains usage advice and model requirements");
expect(workspace.includes("if (!saved) throw new Error"), "Plan confirmation stops when a prompt revision cannot be saved");
expect(!workspace.includes('provider: "mock"'), "Workspace must not force paid deployments back to the mock image provider");
expect(workspace.includes("report.standardAssets"), "Verification UI renders standard product references");
expect(styles.includes(".temu-verification-images"), "Standard and generated images have comparison styling");
expect(styles.includes(".temu-suite-position"), "Ordered suite positions have explicit styling");
expect(workspace.includes("function renderAgentRun"), "Workspace formats planner provenance");
expect(workspace.includes("resolvedModel"), "Workspace displays the resolved model");
expect(workspace.includes("providerLatencyMs"), "Workspace displays planner latency");
expect(workspace.includes("usage.available"), "Workspace distinguishes unavailable usage from zero tokens");
expect(workspace.includes("planningRuns"), "Workspace exposes the latest planning run state");
expect(workspace.includes("function renderPromptExecutionLog"), "Workspace renders execution timeline");
expect(workspace.includes("responsePreview"), "Workspace exposes sanitized response previews");
expect(workspace.includes("validationIssues"), "Workspace exposes schema differences");
expect(workspace.includes("stageRunId"), "Failed API responses can focus the matching stage");
expect(app.includes("error.details = payload?.error?.details"), "API client preserves safe trace details");
expect(styles.includes(".temu-prompt-run-log"), "Prompt audit timeline has explicit styling");
expect(!styles.includes("background: rgba(21, 29, 53, .72)"), "Analysis review does not retain a hard-coded dark surface");
expect(!styles.includes("background: rgba(7, 12, 20, 0.5)"), "Prompt run log does not retain a hard-coded dark surface");
expect(styles.includes(".temu-analysis-review") && styles.includes("background: var(--surface-raised)"), "Prompt review uses the shared light surface");
expect(
  singleGenerationSection.indexOf('button.dataset.generated = "true"') < singleGenerationSection.indexOf("window.FrameSuiteWorkspace?.openTask"),
  "A started job switches to explicit regeneration before opening the result pane"
);

function createFakeElement() {
  return {
    classList: { add() {}, remove() {}, toggle() {} },
    dataset: {},
    disabled: false,
    files: [],
    hidden: false,
    innerHTML: "",
    textContent: "",
    value: "",
    addEventListener() {},
    append() {},
    closest() { return this; },
    querySelector() { return createFakeElement(); },
    querySelectorAll() { return []; },
    scrollIntoView() {}
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createWorkspaceBehaviorHarness() {
  const elements = new Map();
  const rootElement = createFakeElement();
  const openedDetails = [];
  const selectedAssets = new Map();
  const elementFor = (selector) => {
    if (selector === "#promptOptimizationView") return rootElement;
    if (!elements.has(selector)) elements.set(selector, createFakeElement());
    return elements.get(selector);
  };
  const document = {
    querySelector: elementFor,
    querySelectorAll() { return []; }
  };
  const window = {
    FrameAssetLibrary: {
      get(inputId) { return selectedAssets.get(inputId) || []; },
      replace(inputId, assets) { selectedAssets.set(inputId, [...assets]); }
    },
    FrameFileUploadUi: { renderThumbnailPreviews() {}, replaceInputFiles() {} },
    FrameProductCardChooser: {},
    FrameProductCardUiAdapters: {
      async runPromptOptimizationPlanCreation(options) {
        window.capturedRequest = options.apiRequest;
        throw new Error("behavior harness stop");
      }
    },
    FrameSuiteWorkspace: {
      async openTask(taskId, context) {
        openedDetails.push({ taskId, context, detail: context.detail });
      },
      disposeActiveTask() {}
    },
    FrameSuiteWorkspaceState: suiteWorkspaceState,
    FrameWorkspaceAccess: { canMutate: () => true },
    location: { origin: "https://example.test", protocol: "https:" }
  };
  window.window = window;
  const context = {
    FormData,
    Map,
    Promise,
    Set,
    URL,
    document,
    localStorage: { getItem() { return null; } },
    window
  };
  vm.runInNewContext(workspace, context, { filename: "promptOptimizationWorkspace.js" });
  return {
    byId: (id) => elementFor(`#${id}`),
    mount: (options) => window.FramePromptOptimizationWorkspace.mount(options),
    openedDetails,
    rootElement,
    selectedAssets,
    window
  };
}

async function verifyBlankRestoreAndCompleteServerTask() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const formIds = suiteWorkspaceState.workspaceFieldIds;
  formIds.forEach((id) => { harness.byId(id).value = `task A ${id}`; });
  harness.byId("temuPlanItems").innerHTML = "<article>task A prompt</article>";
  harness.byId("temuAnalysisReview").hidden = false;
  harness.byId("temuEmptyState").hidden = true;
  harness.byId("temuGenerateBar").hidden = false;
  harness.byId("temuPlanState").textContent = "task A ready";
  harness.rootElement.dataset.temuStage = "results";

  await workspaceApi.restoreDraft({
    id: "draft_b",
    workflowType: "suite",
    formState: { formValues: {}, suiteSlotDrafts: [], stage: "facts" },
    selectedAssets: [],
    attachments: []
  }, { workspaceRef: { source: "local-draft", id: "draft_b" } });

  formIds.forEach((id) => assert.equal(harness.byId(id).value, "", `${id} must be blank for draft B`));
  assert.equal(harness.byId("temuPlanItems").innerHTML, "");
  assert.equal(harness.byId("temuAnalysisReview").hidden, true);
  assert.equal(harness.byId("temuEmptyState").hidden, false);
  assert.equal(harness.byId("temuGenerateBar").hidden, true);
  assert.equal(harness.byId("temuPlanState").textContent, "等待创建");
  assert.equal(harness.rootElement.dataset.temuStage, "facts");

  harness.byId("temuProductName").value = "unsaved Task B edit";
  await workspaceApi.setWorkspaceLoadError(
    { source: "local-draft", id: "draft_b" },
    new Error("草稿未保存：quota full")
  );
  assert.equal(harness.byId("temuProductName").value, "unsaved Task B edit", "A save failure must retain unsaved DOM state");
  assert.equal(harness.byId("temuFormStatus").textContent, "草稿未保存：quota full");

  const detail = {
    task: {
      id: "task_b", workflowType: "suite", productName: "Stale task product", ownerUserId: "user_a",
      brief: {
        visualStyle: "Stale task style",
        productFacts: { brand: "Stale task brand", modelProfile: "Stale task model" }
      }
    },
    assets: [
      { id: "task_b_standard", type: "product_standard" },
      { id: "task_b_primary", type: "product_white_bg" },
      { id: "task_b_angle", type: "product_angle" },
      { id: "task_b_style", type: "reference_layout" },
      { id: "task_b_generated", type: "generated_output" }
    ],
    promptOptimization: {
      plan: {
        id: "task_b_plan", status: "confirmed", visualStyle: "Task B style",
        factsSnapshot: {
          productName: "Task B serum", brand: "Task B brand", dimensions: "Task B dimensions",
          packageText: ["Task B package"], skus: [{ id: "task_b_sku", label: "Task B rose" }],
          claims: ["Task B claim"], usageAdvice: ["Task B usage"], modelProfile: "Task B model"
        },
        suiteSlots: [{ slotType: "hero", userDirection: "Task B direction" }]
      },
      items: [{
        id: "task_b_item", slotInstanceId: "task_b_slot", slotIndex: 1, slotType: "hero",
        objective: "Task B objective", promptVersion: 3, lockedFacts: ["Task B fact"],
        chinesePrompt: "Task B Prompt text", englishAdCopy: "Task B copy", creativePlan: {}
      }]
    },
    jobs: [{ id: "task_b_job", requestedCount: 1, status: "succeeded" }],
    versions: [{ id: "task_b_version", jobId: "task_b_job", assetId: "task_b_generated" }]
  };
  const activationController = new AbortController();
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: "task_b", workflowType: "suite" },
    signal: activationController.signal
  });

  assert.equal(harness.byId("temuProductName").value, "Task B serum");
  assert.equal(harness.byId("temuClaims").value, "Task B claim");
  assert.equal(harness.byId("temuDimensions").value, "Task B dimensions");
  assert.equal(harness.byId("temuPackageText").value, "Task B package");
  assert.equal(harness.byId("temuSkus").value, "task_b_sku | Task B rose");
  assert.equal(harness.byId("temuUsageAdvice").value, "Task B usage");
  assert.equal(harness.byId("temuModelProfile").value, "Task B model");
  assert.equal(harness.byId("temuVisualStyle").value, "Task B style");
  assert.match(harness.byId("temuPlanItems").innerHTML, /Task B Prompt text/);
  assert.equal(harness.rootElement.dataset.temuStage, "results");
  assert.equal(harness.openedDetails.length, 1);
  assert.equal(harness.openedDetails[0].taskId, "task_b");
  assert.equal(harness.openedDetails[0].detail.task.id, "task_b");
  assert.equal(harness.openedDetails[0].detail.versions[0].id, "task_b_version");
  assert.strictEqual(harness.openedDetails[0].context.signal, activationController.signal);
  assert.deepEqual(
    harness.selectedAssets.get("temuStandardFiles").map((asset) => asset.id),
    ["task_b_standard", "task_b_primary", "task_b_angle"]
  );
  assert.deepEqual(harness.selectedAssets.get("temuStyleReferenceFiles").map((asset) => asset.id), ["task_b_style"]);

  activationController.abort();
  const reopenedController = new AbortController();
  await workspaceApi.prepareWorkspace(
    { source: "server-task", id: "task_b", workflowType: "suite" },
    { signal: reopenedController.signal }
  );
  assert.equal(harness.openedDetails.length, 2);
  assert.strictEqual(
    harness.openedDetails[1].context.signal,
    reopenedController.signal,
    "Cached results must reopen with the new activation signal"
  );
}

async function verifySameKeyNewestRenderWins() {
  const firstAssets = deferred();
  const latestAssets = deferred();
  let requestCount = 0;
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async () => (++requestCount === 1 ? firstAssets.promise : latestAssets.promise)
  });
  const workspaceRef = { source: "local-draft", id: "draft_same" };
  const firstRestore = workspaceApi.restoreDraft({
    id: "draft_same", workflowType: "suite",
    formState: { formValues: { temuProductName: "First render" }, stage: "facts" },
    selectedAssets: [{ inputId: "temuStandardFiles", assetIds: ["asset_first"] }], attachments: []
  }, { workspaceRef });
  const latestRestore = workspaceApi.restoreDraft({
    id: "draft_same", workflowType: "suite",
    formState: { formValues: { temuProductName: "Latest render" }, stage: "facts" },
    selectedAssets: [{ inputId: "temuStandardFiles", assetIds: ["asset_latest"] }], attachments: []
  }, { workspaceRef });

  latestAssets.resolve({ assets: [{ id: "asset_latest" }] });
  await latestRestore;
  firstAssets.resolve({ assets: [{ id: "asset_first" }] });
  await firstRestore;

  assert.equal(harness.byId("temuProductName").value, "Latest render");
  assert.deepEqual(
    harness.selectedAssets.get("temuStandardFiles").map((asset) => asset.id),
    ["asset_latest"],
    "An older same-key render must not apply after the latest render"
  );
}

async function verifyInjectedRequestBehavior() {
  const harness = createWorkspaceBehaviorHarness();
  const injectedRequest = async () => ({ ok: true });
  assert.equal(typeof harness.window.FramePromptOptimizationWorkspace?.mount, "function", "Prompt workspace exposes an explicit mount API");
  harness.mount({ request: injectedRequest });
  await harness.window.TemuPromptOptimization.createPromptOptimizationPlan();
  assert.strictEqual(harness.window.capturedRequest, injectedRequest, "Prompt planning receives the injected authenticated request client");
}

Promise.all([verifyBlankRestoreAndCompleteServerTask(), verifySameKeyNewestRenderWins(), verifyInjectedRequestBehavior()])
  .then(() => console.log(JSON.stringify({ ok: true, cases: 118 }, null, 2)))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
