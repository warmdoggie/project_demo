const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");
const vm = require("vm");
const {
  createPromptOptimizationWorkspaceState,
  routePromptWorkspaceWheel
} = require("../../promptOptimizationWorkspace");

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
expect(workspace.includes("let workspaceEpoch = 0"), "Suite workspace owns an async epoch");
expect(workspace.includes("const epoch = workspaceEpoch"), "Suite async actions capture their workspace epoch");
expect(workspace.includes("if (epoch !== workspaceEpoch) return"), "Suite late responses are ignored");
expect(/async function restoreDraft[\s\S]*?workspaceEpoch \+= 1/.test(workspace), "Draft restore invalidates prior suite responses");
expect(/openServerTask\(detail[\s\S]*?workspaceEpoch \+= 1/.test(workspace), "Server task open invalidates prior suite responses");
expect(/disposeActiveTask\(\)[\s\S]*?workspaceEpoch \+= 1/.test(workspace), "Suite disposal invalidates prior responses");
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
expect(singleGenerationSection.includes("markQueued?.(localDraftId, state.task.id)"), "Single suite slot hands off its originating draft");
expect(
  singleGenerationSection.indexOf("if (epoch !== workspaceEpoch) return")
    < singleGenerationSection.indexOf('button.dataset.generated = "true"'),
  "Single suite slot validates its epoch before DOM writes"
);
expect(
  generateSuiteSection.indexOf("markQueued?.(localDraftId, state.task.id)") > -1,
  "Suite generation hands off its originating draft"
);
expect(
  generateSuiteSection.indexOf("if (epoch !== workspaceEpoch) return")
    < generateSuiteSection.indexOf('setWorkspaceStage("results")'),
  "Suite generation validates its epoch before final rendering"
);
const planCreationSection = workspace.slice(
  workspace.indexOf("async function createPromptOptimizationPlan"),
  workspace.indexOf("function itemCardMarkup")
);
expect(planCreationSection.includes("if (epoch === workspaceEpoch) state.task = task"), "Task creation callback is epoch guarded");
expect(planCreationSection.includes("if (epoch !== workspaceEpoch) return"), "Plan creation validates its epoch before final module-state writes");
const auditRefreshSection = workspace.slice(
  workspace.indexOf("async function refreshPromptExecutionLog"),
  workspace.indexOf("function observationList")
);
expect(auditRefreshSection.includes("const epoch = workspaceEpoch"), "Audit refresh captures its suite epoch");
expect(auditRefreshSection.indexOf("if (epoch !== workspaceEpoch) return") < auditRefreshSection.indexOf("state.plan = detail.plan"), "Audit refresh guards state writes");
const approvalSection = workspace.slice(
  workspace.indexOf("async function approvePromptAnalysis"),
  workspace.indexOf("async function createPromptOptimizationPlan")
);
expect((approvalSection.match(/if \(epoch !== workspaceEpoch\) return/g) || []).length >= 3, "Analysis approval guards both responses and its failure path");
expect(approvalSection.includes("if (epoch === workspaceEpoch)"), "Analysis approval guards its final button write");
const savePromptSection = workspace.slice(
  workspace.indexOf("async function savePromptCard"),
  workspace.indexOf("async function generatePromptItem")
);
expect(savePromptSection.indexOf("if (epoch !== workspaceEpoch) return") < savePromptSection.indexOf("state.items ="), "Prompt save guards module-state writes");
expect(
  generateSuiteSection.indexOf("if (epoch !== workspaceEpoch) return", savePosition)
    < generateSuiteSection.indexOf("if (!saved) throw new Error"),
  "Suite generation rejects stale work after saving Prompt cards"
);
expect(
  generateSuiteSection.indexOf("if (epoch !== workspaceEpoch) return", confirmPosition)
    < generateSuiteSection.indexOf("state.plan = confirmed.plan"),
  "Suite generation rejects stale plan confirmation responses"
);
const fidelitySection = workspace.slice(
  workspace.indexOf("async function openFidelityReview"),
  workspace.indexOf("renderSuitePositions();", workspace.indexOf("async function openFidelityReview"))
);
expect((fidelitySection.match(/if \(epoch !== workspaceEpoch\) return/g) || []).length >= 6, "Fidelity load, retry, approval, and errors reject stale epochs");
expect(fidelitySection.includes("epoch,"), "Fidelity rendering carries the originating epoch into callbacks");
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
    listeners: {},
    textContent: "",
    value: "",
    addEventListener(name, handler) { this.listeners[name] = handler; },
    append() {},
    closest() { return this; },
    querySelector() { return createFakeElement(); },
    querySelectorAll() { return []; },
    scrollIntoView() {}
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function verifyInjectedRequestBehavior() {
  const elements = new Map();
  let promptCards = [];
  const rootElement = createFakeElement();
  const elementFor = (selector) => {
    if (selector === "#promptOptimizationView") return rootElement;
    if (!elements.has(selector)) elements.set(selector, createFakeElement());
    return elements.get(selector);
  };
  rootElement.querySelector = elementFor;
  const document = {
    querySelector: elementFor,
    querySelectorAll(selector) {
      if (selector === "[data-temu-item-id]") return promptCards;
      return [];
    }
  };
  const plan = {
    id: "plan_a",
    productVisualIr: null,
    styleIr: null,
    claimRegistry: [],
    planningRuns: [],
    promptExecutions: []
  };
  const creation = { task: { id: "task_a" }, standardAssets: [], styleAssets: [], plan };
  const reportResponse = deferred();
  const generatedPlanResponse = deferred();
  const auditResponse = deferred();
  const auditStarted = deferred();
  const promptSaveResponse = deferred();
  const promptSaveStarted = deferred();
  const confirmResponse = deferred();
  const confirmStarted = deferred();
  const retryResponse = deferred();
  const retryStarted = deferred();
  const manualResponse = deferred();
  const manualStarted = deferred();
  let failPlanCreation = false;
  const window = {
    FrameProductCardChooser: {},
    FrameProductCardUiAdapters: {
      async runPromptOptimizationPlanCreation(options) {
        window.capturedRequest = options.apiRequest;
        options.onTaskCreated(creation.task);
        options.onAssetsReady(creation);
        options.onPlanCreated(plan);
        if (failPlanCreation) {
          const error = new Error("plan failed");
          error.details = { stageRunId: "stage_a" };
          throw error;
        }
        return creation;
      }
    },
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

  const injectedRequest = async (url) => {
    if (url.includes("/verification-report/retry")) {
      retryStarted.resolve();
      return retryResponse.promise;
    }
    if (url.includes("/verification-report/manual-approve")) {
      manualStarted.resolve();
      return manualResponse.promise;
    }
    if (url.includes("/verification-report")) return reportResponse.promise;
    if (url.includes("/prompt-optimization-items/") && url.endsWith("/prompt")) {
      promptSaveStarted.resolve();
      return promptSaveResponse.promise;
    }
    if (url.endsWith("/confirm")) {
      confirmStarted.resolve();
      return confirmResponse.promise;
    }
    if (url.endsWith("/review")) return { plan: { id: "plan_a" } };
    if (url.endsWith("/generate")) return generatedPlanResponse.promise;
    if (url.endsWith("/prompt-optimizations/plan_a")) {
      auditStarted.resolve();
      return auditResponse.promise;
    }
    return { assets: [] };
  };
  assert.equal(typeof window.FramePromptOptimizationWorkspace?.mount, "function", "Prompt workspace exposes an explicit mount API");
  window.FramePromptOptimizationWorkspace.mount({ request: injectedRequest });
  await window.TemuPromptOptimization.createPromptOptimizationPlan();
  assert.strictEqual(window.capturedRequest, injectedRequest, "Prompt planning receives the injected authenticated request client");

  const fidelityContainer = elementFor("#temuSelectedFidelityReview");
  const staleFidelity = window.TemuPromptOptimization.openFidelityReview({ versionId: "version_a" });
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_b", workflowType: "suite" });
  fidelityContainer.innerHTML = "workspace-b-fidelity";
  reportResponse.resolve({ report: { checks: [], standardAssets: [], status: "passed", score: 1 } });
  await staleFidelity;
  assert.equal(fidelityContainer.innerHTML, "workspace-b-fidelity", "A late fidelity report cannot overwrite workspace B");

  await window.TemuPromptOptimization.createPromptOptimizationPlan();
  const staleApproval = elementFor("#temuApproveAnalysis").listeners.click();
  await Promise.resolve();
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_c", workflowType: "suite" });
  elementFor("#temuPlanState").textContent = "workspace-c-plan";
  generatedPlanResponse.resolve({ plan, items: [] });
  await staleApproval;
  assert.equal(elementFor("#temuPlanState").textContent, "workspace-c-plan", "A late analysis approval cannot overwrite workspace C");

  await window.TemuPromptOptimization.createPromptOptimizationPlan();
  failPlanCreation = true;
  const staleAudit = window.TemuPromptOptimization.createPromptOptimizationPlan();
  await auditStarted.promise;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_d", workflowType: "suite" });
  elementFor("#temuPromptRunSummary").textContent = "workspace-d-audit";
  elementFor("#temuPromptRunTimeline").innerHTML = "workspace-d-timeline";
  auditResponse.resolve({ plan: { ...plan, id: "plan_a", promptExecutions: [{ id: "late-a" }] } });
  await staleAudit;
  failPlanCreation = false;
  assert.equal(elementFor("#temuPromptRunSummary").textContent, "workspace-d-audit", "Late A audit cannot replace D summary");
  assert.equal(elementFor("#temuPromptRunTimeline").innerHTML, "workspace-d-timeline", "Late A audit cannot replace D timeline");

  const item = {
    id: "item_a",
    slotInstanceId: "slot_a",
    slotIndex: 1,
    slotType: "hero",
    objective: "Hero",
    promptVersion: 1,
    chinesePrompt: "prompt-a",
    englishAdCopy: "copy-a",
    creativePlan: {},
    lockedFacts: []
  };
  const cardElements = {
    "[data-temu-item-status]": createFakeElement(),
    "[data-temu-prompt]": { ...createFakeElement(), value: "prompt-a" },
    "[data-temu-english-copy]": { ...createFakeElement(), value: "copy-a" },
    "[data-temu-save]": createFakeElement(),
    "[data-temu-generate]": createFakeElement(),
    "header > span": createFakeElement()
  };
  const card = {
    dataset: { temuItemId: "item_a" },
    querySelector(selector) { return cardElements[selector]; }
  };
  promptCards = [card];
  elementFor("#temuPlanItems").querySelectorAll = () => promptCards;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_save_a", workflowType: "suite", plan, items: [item] });
  window.TemuPromptOptimization.renderPromptOptimizationItems({ items: [item] });
  const stalePromptSave = cardElements["[data-temu-save]"].listeners.click();
  await promptSaveStarted.promise;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_save_b", workflowType: "suite" });
  cardElements["[data-temu-item-status]"].textContent = "workspace-b-prompt-status";
  promptSaveResponse.resolve({ item: { ...item, promptVersion: 2 } });
  await stalePromptSave;
  assert.equal(cardElements["[data-temu-item-status]"].textContent, "workspace-b-prompt-status", "Late A prompt save cannot replace B card status");
  assert.equal(window.TemuPromptOptimization.captureDraft().items.length, 0, "Late A prompt save cannot enter B module state");

  await window.TemuPromptOptimization.restoreDraft({ id: "draft_confirm_a", workflowType: "suite", plan, items: [item] });
  const staleConfirm = elementFor("#temuGenerateSuite").listeners.click();
  await confirmStarted.promise;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_confirm_b", workflowType: "suite" });
  elementFor("#temuPlanState").textContent = "workspace-b-confirm";
  confirmResponse.resolve({ plan: { ...plan, status: "confirmed" } });
  await staleConfirm;
  assert.equal(elementFor("#temuPlanState").textContent, "workspace-b-confirm", "Late A inline confirmation cannot replace B plan status");
  assert.equal(window.TemuPromptOptimization.captureDraft().plan, null, "Late A inline confirmation cannot enter B plan state");

  const retryButton = createFakeElement();
  const manualButton = createFakeElement();
  const manualInput = { ...createFakeElement(), value: "checked" };
  const verificationContainer = createFakeElement();
  verificationContainer.querySelector = (selector) => ({
    ".fidelity-auto-retry": retryButton,
    ".fidelity-manual-approve": manualButton,
    ".temu-manual-review input": manualInput
  })[selector] || null;
  const manualReport = { checks: [], standardAssets: [], status: "manual_review_required", score: 0.5 };
  let approvedCallbacks = 0;
  window.TemuPromptOptimization.renderVerificationReport(verificationContainer, manualReport, {
    version: { id: "version_retry_a" },
    onApproved: async () => { approvedCallbacks += 1; }
  });
  const staleRetry = retryButton.listeners.click();
  await retryStarted.promise;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_retry_b", workflowType: "suite" });
  verificationContainer.innerHTML = "workspace-b-retry";
  retryResponse.resolve({ report: { checks: [], standardAssets: [], status: "passed", score: 1 } });
  await staleRetry;
  assert.equal(verificationContainer.innerHTML, "workspace-b-retry", "Late A retry cannot replace B fidelity DOM");
  assert.equal(approvedCallbacks, 0, "Late A retry cannot invoke B approval follow-up");

  window.TemuPromptOptimization.renderVerificationReport(verificationContainer, manualReport, {
    version: { id: "version_manual_b" },
    onApproved: async () => { approvedCallbacks += 1; }
  });
  const staleManualApproval = manualButton.listeners.click();
  await manualStarted.promise;
  await window.TemuPromptOptimization.restoreDraft({ id: "draft_manual_c", workflowType: "suite" });
  verificationContainer.innerHTML = "workspace-c-manual";
  manualResponse.resolve({ report: { checks: [], standardAssets: [], status: "passed", score: 1 } });
  await staleManualApproval;
  assert.equal(verificationContainer.innerHTML, "workspace-c-manual", "Late B manual approval cannot replace C fidelity DOM");
  assert.equal(approvedCallbacks, 0, "Late B manual approval cannot invoke C approval follow-up");
}

verifyInjectedRequestBehavior()
  .then(() => console.log(JSON.stringify({ ok: true, cases: 108 }, null, 2)))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
