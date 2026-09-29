const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");
const vm = require("vm");
const {
  createPromptOptimizationWorkspaceState,
  routePromptWorkspaceWheel
} = require("../../promptOptimizationWorkspace");
const suiteWorkspaceState = require("../../suiteWorkspaceState");
const suiteBriefTemplates = require("../../suiteBriefTemplates");
const inputHistory = require("../../inputHistory");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

assert.equal(typeof inputHistory.createInputHistoryStore, "function", "Input history exposes a testable persistent store");
assert.equal(typeof inputHistory.mountInputHistories, "function", "Input history exposes the form-field interaction controller");
assert.equal(typeof inputHistory.safeBrowserStorage, "function", "Input history safely resolves browser storage");

function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

{
  const storage = createMemoryStorage();
  const history = inputHistory.createInputHistoryStore({ storage, storageKey: "test-history", limit: 3 });
  assert.deepEqual(history.list("temuProductName"), [], "A field without history starts empty");
  history.add("temuProductName", "  Rose Lip Oil  ");
  history.add("temuProductName", "Coral Lip Oil");
  history.add("temuProductName", "Rose Lip Oil");
  assert.deepEqual(history.list("temuProductName"), ["Rose Lip Oil", "Coral Lip Oil"],
    "Adding trims values, moves duplicates to the front, and does not duplicate them");
  history.add("temuProductName", "Clear Lip Oil");
  history.add("temuProductName", "Berry Lip Oil");
  assert.deepEqual(history.list("temuProductName"), ["Berry Lip Oil", "Clear Lip Oil", "Rose Lip Oil"],
    "History retains only the configured number of recent values");
  history.add("temuBrand", "FRAME");
  assert.deepEqual(history.list("temuBrand"), ["FRAME"], "Each form field keeps independent history");
  history.remove("temuProductName", "Clear Lip Oil");
  assert.deepEqual(history.list("temuProductName"), ["Berry Lip Oil", "Rose Lip Oil"],
    "Removing one value preserves the other field history entries");
  history.add("temuProductName", "   ");
  assert.deepEqual(history.list("temuProductName"), ["Berry Lip Oil", "Rose Lip Oil"], "Blank values are not recorded");
  const restored = inputHistory.createInputHistoryStore({ storage, storageKey: "test-history", limit: 3 });
  assert.deepEqual(restored.list("temuProductName"), ["Berry Lip Oil", "Rose Lip Oil"],
    "History is restored from browser storage");
}

{
  const broken = inputHistory.createInputHistoryStore({
    storage: createMemoryStorage({ "broken-history:guest": "not json" }),
    storageKey: "broken-history"
  });
  assert.deepEqual(broken.list("temuProductName"), [], "Malformed browser history falls back to an empty list");
}

{
  let identity = "user-a";
  const history = inputHistory.createInputHistoryStore({
    storage: createMemoryStorage(), storageKey: "identity-history", getIdentityKey: () => identity
  });
  history.add("temuBrand", "Brand A");
  identity = "user-b";
  assert.deepEqual(history.list("temuBrand"), [], "A different signed-in user cannot see another user's field history");
  history.add("temuBrand", "Brand B");
  identity = "user-a";
  assert.deepEqual(history.list("temuBrand"), ["Brand A"], "Returning users recover only their own history");
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, "localStorage", { get() { throw new Error("blocked"); } });
  assert.equal(inputHistory.safeBrowserStorage(blockedWindow), undefined,
    "A blocked localStorage property cannot prevent the suite workspace from mounting");
}

function createInputHistoryDom() {
  class Element {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.listeners = {};
      this.hidden = false;
      this.disabled = false;
      this.value = "";
    }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    dispatchEvent(event) {
      event.target ||= this;
      (this.listeners[event.type] || []).forEach((listener) => listener(event));
    }
    append(...children) {
      children.forEach((child) => {
        if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((item) => item !== child);
        child.parentNode = this;
        this.children.push(child);
      });
    }
    insertBefore(child, reference) {
      const index = this.children.indexOf(reference);
      child.parentNode = this;
      this.children.splice(index < 0 ? this.children.length : index, 0, child);
    }
    replaceChildren() { this.children = []; }
    setAttribute(name, value) { this[name] = String(value); }
    contains(target) { return target === this || this.children.some((child) => child.contains(target)); }
    focus() { this.dispatchEvent({ type: "focus", target: this }); }
  }
  const document = {
    defaultView: { Event: class { constructor(type) { this.type = type; } } },
    listeners: {},
    createElement() { return new Element(document); },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  };
  const root = new Element(document);
  const label = new Element(document);
  const field = new Element(document);
  field.id = "temuProductName";
  label.append(field);
  root.append(label);
  root.querySelector = (selector) => selector === "#temuProductName" ? field : null;
  return { root, field };
}

{
  const { root, field } = createInputHistoryDom();
  const storage = createMemoryStorage({ "ui-history:guest": JSON.stringify({ temuProductName: ["Rose", "Coral"] }) });
  const mounted = inputHistory.mountInputHistories(root, {
    fieldIds: ["temuProductName"], storage, storageKey: "ui-history"
  });
  assert.equal(field.autocomplete, "off", "System-managed history disables the browser's duplicate autocomplete dropdown");
  field.focus();
  const wrapper = field.parentNode;
  const panel = wrapper.children[2];
  field.value = "Abandoned draft";
  field.dispatchEvent({ type: "change" });
  assert.deepEqual(mounted.store.list("temuProductName"), ["Rose", "Coral"],
    "Changing a field alone does not save an abandoned or invalid draft value");
  assert.equal(panel.hidden, false, "Focusing a field opens its available history");
  assert.equal(panel.children.length, 2, "The dropdown renders every saved value for that field");
  panel.children[1].children[0].dispatchEvent({ type: "click" });
  assert.equal(field.value, "Coral", "Choosing a history entry fills the form field");
  assert.deepEqual(mounted.store.list("temuProductName"), ["Coral", "Rose"],
    "Choosing a history entry moves it to the most-recent position");
  assert.equal(panel.hidden, true, "Choosing a history entry closes the dropdown");
  assert.equal(wrapper.children[1]["aria-expanded"], "false", "Closing the dropdown updates its accessibility state");
  field.focus();
  wrapper.children[2].children[0].children[1].dispatchEvent({ type: "click", stopPropagation() {} });
  assert.deepEqual(mounted.store.list("temuProductName"), ["Rose"], "The delete action removes only its selected history entry");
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
expect(html.includes('data-local-file-picker="temuProductIdentityFiles"'), "Product image upload card explicitly targets its native file input");
expect(html.includes('data-local-file-picker="temuCreativeReferenceFiles"'), "Reference image upload card explicitly targets its native file input");
expect(workspace.includes('input.disabled = false;') && workspace.includes('input.click();'), "Visible upload cards re-enable and open their native file picker explicitly");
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
expect(html.includes('id="temuSuiteRatio"'), "Unified workspace exposes a suite aspect-ratio selector");
expect(html.includes('<span>生成流程</span>'), "Suite pipeline selector is distinguished from the image provider selector");
expect(html.includes('value="legacy_v5" selected>传统套图 · GPT Image 2</option>'), "Legacy suite pipeline has an explicit workflow label");
expect(html.includes('value="identity_creative_v1">身份创意 · Nano Banana Pro</option>'), "Identity suite pipeline has an explicit workflow label");
const factsStageMarkup = html.slice(html.indexOf('data-temu-stage-panel="facts"'), html.indexOf('data-temu-stage-panel="prompts"'));
expect(factsStageMarkup.includes('id="temuImageModelSelect"'), "Image provider selection is visible in the initial facts stage");
const generateBarMarkup = html.slice(html.indexOf('id="temuGenerateBar"'), html.indexOf('</div>', html.indexOf('id="temuGenerateBar"')));
expect(!generateBarMarkup.includes('id="temuImageModelSelect"'), "The image provider selector is not hidden inside the later generation bar");
expect(html.includes('id="temuImageModelCompatibility" hidden>Nano Banana Pro</small>'),
  "Identity compatibility copy shows only the concrete model name");
expect(!html.includes("经典保底"), "Suite UI must not restore the removed abstract legacy label");
expect(!html.includes("新版保真创意"), "Suite UI must not restore the removed abstract identity label");
expect((html.match(/class="suite-artboard generation-slot/g) || []).length === 6, "Unified workspace contains six result slots");
expect(html.includes('id="temuSuitePositions"'), "Prompt workspace exposes ordered suite positions");
expect(html.includes('id="temuAddSuiteSlot"'), "Prompt workspace can add a suite slot");
expect(html.includes('id="temuForeignTaskNotice"') && html.includes('id="temuCopyForeignTask"'), "Foreign suite tasks expose an explicit safe-copy action");
expect(html.includes('id="temuCopyForeignTaskStatus"'), "Foreign task copy progress has an accessible status region");
expect(styles.includes(".temu-foreign-task-notice"), "Foreign task notice has scoped styles");
expect(workspace.includes("TEMU_SLOT_OPTIONS"), "Workspace retains the complete replaceable slot catalog");
expect(workspace.includes("DEFAULT_SUITE_TYPES"), "Workspace defines the approved six defaults");
expect(workspace.includes("collectSuiteSlots"), "Workspace submits ordered slot instances");
expect(workspace.includes("function setWorkspaceStage"), "Workspace owns explicit stage state");
expect(workspace.includes('setWorkspaceStage("prompts")'), "Generated Prompt plan advances to Prompt stage");
expect(workspace.includes('stage: "results"'), "Suite generation advances immediately to result stage");
expect(workspace.includes("function focusPromptItem"), "Result selection can focus its Prompt card");
expect(workspace.includes("function openFidelityReview"), "Unified workspace loads a selected fidelity report");
expect(workspace.includes("captureDraft"), "Unified workspace captures the active local draft");
expect(workspace.includes("restoreDraft"), "Unified workspace restores an isolated local draft");
expect(workspace.includes("openServerTask"), "Unified workspace opens persisted tasks in coordinator context");
expect(workspace.includes("disposeActiveTask"), "Unified workspace disposes only its active task poller");
expect(workspace.includes("verificationReview"), "Manual approval refreshes the owning task projection");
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
expect(analysisApprovalSection.includes("updateSuiteOperation(operation"), "Prompt planning publishes completion through the owning partition");
expect(analysisApprovalSection.includes('stage: "prompts"'), "Planned Prompts immediately expose suite generation");
expect(workspace.includes("window.FrameSuiteWorkspace?.openTask"), "Active result snapshots open the existing suite canvas through the shared bridge");
const generateSuiteSection = workspace.slice(workspace.indexOf("async function generatePromptSuite"), workspace.indexOf("function renderVerificationReport"));
const savePosition = generateSuiteSection.indexOf("await savePromptCard(draft, operation)");
const confirmPosition = generateSuiteSection.indexOf("/confirm");
const generatePosition = generateSuiteSection.indexOf("/generate-suite");
expect(savePosition >= 0 && savePosition < confirmPosition, "Suite generation saves dirty Prompt cards before confirmation");
expect(confirmPosition >= 0 && confirmPosition < generatePosition, "Suite generation confirms the plan before starting jobs");
expect(generateSuiteSection.includes("openResults: true"), "Prompt suite asks the active snapshot renderer to open results after jobs are created");
expect(!generateSuiteSection.includes("Promise.allSettled"), "Prompt suite result updates use one task-level poller");
expect(!generateSuiteSection.includes("successfulCount > 0"), "Prompt suite navigation must not wait for the first successful image");
expect(workspace.includes('class="temu-standard-evidence"'), "Product standards should be collapsed into fidelity evidence");
expect(workspace.includes("verificationCheckLabels"), "Fidelity check names should be readable Chinese labels");
expect(workspace.includes('unapproved_text: "未授权画面文字"'), "Fidelity labels identify unapproved image text in Chinese");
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
expect(singleGenerationSection.includes("message: error.message") && singleGenerationSection.includes('tone: "error"'), "Single Prompt generation exposes the Provider error through its owning partition");
expect(html.includes('id="temuGenerateSuite"'), "Workspace exposes a generate-all action");
expect(!html.includes('id="temuConfirmPlan"'), "Workspace removes the standalone plan confirmation action");
expect(!html.includes('id="temuConfirmBar"'), "Workspace removes the standalone plan confirmation bar");
expect(html.includes('id="temuProductIdentityFiles"'), "Identity-first workspace exposes a dedicated product identity upload");
expect(html.includes('id="temuCreativeReferenceFiles"'), "Identity-first workspace exposes an optional creative reference upload");
expect(html.includes('id="temuCreativeDirection"'), "Identity-first workspace exposes one optional natural-language direction");
expect(html.includes('id="temuPromptPipelineVersion"'), "Workspace exposes an explicit identity/legacy fallback selector");
expect(workspace.includes("imageModelSelection?.mountSelector(modelSelector, { pipelineVersion: version })"),
  "Suite generation binds the selected model to the complete GPT/legacy or Nano/identity pipeline");
const identityStandardFlow = html.slice(html.indexOf('data-identity-standard-flow'), html.indexOf('data-identity-standard-flow-end'));
for (const advancedField of ["temuProductName", "temuDimensions", "temuPackageText", "temuClaims", "componentId", "evidenceRegion", "cameraElevation", "negativePrompt"]) {
  expect(!identityStandardFlow.includes(advancedField), `Identity standard flow does not require advanced field ${advancedField}`);
}
expect(html.includes('data-legacy-prompt-inputs') && html.includes('id="temuProductName"'), "Legacy fallback retains its existing fact inputs");
expect(html.includes('id="temuGenerationConfirmation"'), "Prompt review contains a paid-generation confirmation region");
expect(html.includes('id="temuReplanDirection"') && html.includes('id="temuReplanCreative"'), "Confirmation lets designers revise direction and replan without generation");
for (const previewId of ["temuProductIdentityFilePreviews", "temuCreativeReferenceFilePreviews"]) {
  expect(html.includes(`id="${previewId}"`), `Local preview region exists: ${previewId}`);
}
expect((html.match(/class="temu-upload-card-control"/g) || []).length === 2, "Both TEMU file inputs use card controls");
expect((html.match(/class="file-upload-native-input"/g) || []).length >= 3, "Native file inputs are visually hidden");
expect(html.includes('src="fileUploadUi.js"'), "Shared thumbnail helper loads before workspaces");
expect(workspace.includes("renderLocalFilePreviews"), "Workspace renders local file thumbnails");
expect(workspace.includes("removeLocalFile"), "Workspace removes one selected local file");
expect(workspace.includes("localFilesByInput"), "Workspace owns removable local file collections");
expect(workspace.includes("replaceInputFiles(input, nextFiles)"), "TEMU deletion keeps the native FileList synchronized");
expect(workspace.includes('["temuProductIdentityFiles", "temuCreativeReferenceFiles"].forEach((inputId) => setLocalFiles(inputId, []))'), "Workspace disposal clears local files and rendered previews");
expect(styles.includes(".temu-upload-card-control"), "TEMU card controls have explicit styles");
expect(html.includes('id="temuProductIdentityLibrarySummary"'), "Prompt product library selection has a visible summary");
expect(html.includes('id="temuCreativeReferenceLibrarySummary"'), "Prompt style library selection has a visible summary");
expect(app.includes('inputId === "temuProductIdentityFiles"'), "Shared summary renderer handles Prompt product assets");
expect(app.includes('inputId === "temuCreativeReferenceFiles"'), "Shared summary renderer handles Prompt style assets");
expect(app.includes('class="temu-library-selection-item"'), "Prompt library summary renders selected asset rows");
expect(app.includes('class="temu-library-selection-remove"'), "Prompt library summary exposes removal controls for selected assets");
expect(app.includes("FrameAssetLibrary.remove(inputId, asset.id)"), "Prompt library summary removal updates the selected asset store");
expect(app.includes('backendAssetUrl(asset.thumbnailUrl || asset.url)'), "Prompt library summary resolves asset URLs through the backend base URL");
expect(app.includes("escapeHtml(asset.thumbnailUrl || asset.url)"), "Prompt library summary escapes selected asset URLs");
expect(app.includes("escapeHtml(asset.fileName)"), "Prompt library summary escapes selected asset names");
expect(html.includes('id="temuPlanItems"'), "Per-image prompt review region exists");
expect(workspace.includes("data-temu-english-copy") && !workspace.includes('data-temu-english-copy readonly'), "English ad copy is editable");
expect(workspace.includes("temu-copy-meaning") && workspace.includes("中文释义"), "Prompt cards show the reviewed Chinese meaning of English copy");
expect(workspace.includes("中文释义仅供审核，不会传给生图模型"), "Prompt cards explain that the meaning is review-only metadata");
expect(workspace.includes("body: { chinesePrompt, englishAdCopy }"), "Prompt save persists English ad copy");
expect(!workspace.includes("body: { chinesePrompt, englishAdCopy, englishAdCopyChineseMeaning }"), "Prompt save never submits derived copy meaning metadata");
expect(workspace.includes('state.plan?.status === "confirmed" && !generating'), "Per-item generation keeps its confirmation gate while reflecting owned activity");
expect(workspace.includes('quality: "high"'), "Prompt suite generation requests high quality output");
expect(app.includes('className = "generated-delete-action"'), "Generated suite images expose a delete action");
const renderSuiteJobSection = app.slice(app.indexOf("function renderSuiteJob(detail)"), app.indexOf("function renderPromptSuite"));
expect(renderSuiteJobSection.includes('suiteRevisionSelectionState({ readOnly, slotStatus: slot.status })'), "Suite revision selection requires write access and a succeeded image");
expect(renderSuiteJobSection.includes('if (slot.status === "manual_review_required")'), "Manual-review controls are limited to the manual-review status");
expect(html.includes('id="temuAgentRun"'), "Planner provenance region exists");
expect(html.includes('id="temuPromptRunLog"'), "Workspace contains prompt run log");
expect(html.includes('id="temuAnalysisReview"'), "Analysis review region exists");
expect(html.includes('id="temuAnalysisActionStatus"'), "Analysis action exposes local progress feedback");
expect(html.includes('id="temuProductObservations"'), "Product observations are visible");
expect(html.includes('id="temuStyleObservations"'), "Style observations are visible");
expect(workspace.includes("renderPromptAnalysisReview"), "Workspace renders analysis review");
expect(workspace.includes("function renderGenerationConfirmation"), "Workspace renders the server-owned generation confirmation summary");
expect(workspace.includes("function replanIdentityCreativeDirection"), "Workspace can return to creative planning without starting generation");
expect(workspace.includes("collectClaimReview"), "Workspace collects explicit claim approval");
expect(workspace.includes("技术详情"), "Machine creative fields are hidden in a technical details disclosure");
expect(analysisApprovalSection.includes("updateOperationActivity(operation") && analysisApprovalSection.includes('tone: "working"'), "Approval publishes its working state through the owning partition");
expect(workspace.includes("temuAnalysisActionStatus"), "Approval failures render beside the action");
expect(workspace.includes("FrameProductCardUiAdapters.runPromptOptimizationPlanCreation"), "Workspace delegates task, asset, plan, and analysis creation to the tested orchestration seam");
expect(workspace.includes("clientSubmissionId"), "Suite task reservation reuses the local draft submission ID");
expect(workspace.includes("operation.promoteDraft(operation.workspaceRef, task.id, { task })"), "Suite planning promotes through the session-bound origin handle");
expect(!workspace.includes("FrameGenerationWorkspace?.markQueued"), "Suite operations no longer depend on the active-ref compatibility handoff");
expect(workspace.includes('FrameAssetLibrary?.get("temuProductIdentityFiles")'), "TEMU standard products can come from the library");
expect(workspace.includes('FrameAssetLibrary?.get("temuCreativeReferenceFiles")'), "TEMU style references can come from the library");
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
expect(html.includes('<script src="promptOptimizationWorkspace.js?v=prompt-recovery-v1"></script>'), "Workspace script cache version ships the prompt recovery behavior");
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
expect(/<label class="temu-field"><span>包装与标签原文<\/span><textarea id="temuPackageText" rows="2"/.test(html)
  && /<label class="temu-field"><span>SKU \/ 色号<\/span><textarea id="temuSkus" rows="2"/.test(html),
"Package text and SKU use the two compact half-width cells in the product fact grid");
expect(/<label class="temu-field temu-field-wide temu-selling-points-field"><span>已确认卖点<\/span><textarea id="temuClaims" rows="5"/.test(html),
  "Confirmed selling points keep a full-width field with a larger editing area");
expect(html.includes('<script src="inputHistory.js"></script>'), "Suite input history is loaded by the page");
expect(workspace.includes("mountInputHistories"), "Suite workspace mounts history on its editable product fact fields");
expect(workspace.includes("inputHistory?.recordAll()"), "Creating a suite records the current completed field values");
expect(styles.includes(".input-history-panel") && styles.includes(".input-history-delete"),
  "Suite history dropdown and delete controls have scoped styles");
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
expect(singleGenerationSection.includes("updateSuiteOperation(operation") && singleGenerationSection.includes("openResults: true"), "A started job publishes result navigation through its owning partition");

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
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createWorkspaceBehaviorHarness(behavior = {}) {
  const elements = new Map();
  let promptCards = [];
  const rootElement = createFakeElement();
  const suiteRow = createFakeElement();
  suiteRow.dataset = { suiteSlotInstance: "suite_slot_01", suiteSlotIndex: "1" };
  suiteRow.querySelector = (selector) => ({
    value: selector === "[data-suite-slot-type]" ? behavior.slotType || "hero" : behavior.slotDirection || ""
  });
  rootElement.querySelectorAll = (selector) => selector === "[data-suite-slot-instance]" ? [suiteRow] : [];
  const suitePositions = createFakeElement();
  let suitePositionsMarkup = "";
  Object.defineProperty(suitePositions, "innerHTML", {
    get: () => suitePositionsMarkup,
    set(value) {
      suitePositionsMarkup = String(value);
      behavior.slotType = suitePositionsMarkup.match(/<option value="([^"]+)" selected>/)?.[1] || "hero";
      behavior.slotDirection = suitePositionsMarkup.match(/data-suite-slot-direction value="([^"]*)"/)?.[1] || "";
    }
  });
  const openedDetails = [];
  const promotions = [];
  const activations = [];
  const selectedAssets = new Map();
  const scheduledCallbacks = [];
  const elementFor = (selector) => {
    if (selector === "#promptOptimizationView") return rootElement;
    if (selector === "#temuSuitePositions") return suitePositions;
    if (!elements.has(selector)) elements.set(selector, createFakeElement());
    return elements.get(selector);
  };
  rootElement.querySelector = elementFor;
  const document = {
    querySelector: elementFor,
    getElementById(id) { return elementFor(`#${id}`); },
    querySelectorAll(selector) {
      return selector === "[data-temu-item-id]" ? (behavior.promptCards || []) : [];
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
    FrameAssetLibrary: {
      get(inputId) {
        if (behavior.captureDraftError) {
          const error = behavior.captureDraftError;
          behavior.captureDraftError = null;
          throw error;
        }
        return selectedAssets.get(inputId) || [];
      },
      replace(inputId, assets) { selectedAssets.set(inputId, [...assets]); }
    },
    FrameFileUploadUi: { renderThumbnailPreviews() {}, replaceInputFiles() {} },
    FrameProductCardChooser: {
      productCardAssetsForWorkflow() { return behavior.productCardAssets || [{ id: "behavior_product_asset" }]; }
    },
    FrameProductCardUiAdapters: {
      async runPromptOptimizationPlanCreation(options) {
        if (behavior.runPromptOptimizationPlanCreation) {
          return behavior.runPromptOptimizationPlanCreation(options);
        }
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
    FrameGenerationWorkspace: {
      capturePromotionHandle() {
        return this.promoteDraft.bind(this);
      },
      async promoteDraft(originRef, taskId) {
        promotions.push({ originRef, taskId });
        if (behavior.promoteDraft) return behavior.promoteDraft(originRef, taskId);
        return { workspaceRef: { source: "server-task", id: taskId } };
      },
      async activateServerTask(taskId) {
        activations.push(taskId);
        if (behavior.activateServerTask) return behavior.activateServerTask(taskId);
        return { task: { id: taskId, ownerUserId: "user_admin" } };
      }
    },
    FrameSuiteWorkspace: {
      async openTask(taskId, context) {
        openedDetails.push({ taskId, context, detail: context.detail });
        if (behavior.openSuiteTask) return behavior.openSuiteTask(taskId, context);
      },
      disposeActiveTask() {}
    },
    FrameSuiteWorkspaceState: suiteWorkspaceState,
    FrameSuiteBriefTemplates: suiteBriefTemplates,
    FrameWorkspaceAccess: {
      canMutate: () => behavior.canMutate !== false,
      isForeignAdmin: () => behavior.foreignAdmin === true
    },
    crypto: { randomUUID: () => behavior.copyRequestId || "d446a16e-583e-438a-97e4-bd2518bf61b8" },
    location: { origin: "https://example.test", protocol: "https:" },
    setTimeout(callback) {
      scheduledCallbacks.push(callback);
      return scheduledCallbacks.length;
    },
    clearTimeout() {}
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
    activations,
    mount: (options) => window.FramePromptOptimizationWorkspace.mount(options),
    openedDetails,
    promotions,
    rootElement,
    async runNextScheduledCallback() {
      const callback = scheduledCallbacks.shift();
      if (callback) await callback();
    },
    takeNextScheduledCallback: () => scheduledCallbacks.shift(),
    scheduledCallbackCount: () => scheduledCallbacks.length,
    selectedAssets,
    window
  };
}

function planResultFor(taskId, promptLabel) {
  return {
    id: `plan_${taskId.slice("task_".length)}`,
    taskId,
    status: "analysis_review",
    suiteSlots: [{ slotInstanceId: `${taskId}_slot`, slotIndex: 1, slotType: "hero" }],
    claimRegistry: [],
    promptExecutions: [],
    productVisualIr: { productCount: 1, geometry: { containerShape: promptLabel, capShape: "cap", proportions: "balanced" }, materials: [], colors: [] },
    styleIr: null
  };
}

function promptItemFor(taskId, overrides = {}) {
  return {
    id: `${taskId}_item`,
    slotInstanceId: `${taskId}_slot`,
    slotIndex: 1,
    slotType: "hero",
    objective: `${taskId} objective`,
    promptVersion: 1,
    lockedFacts: [],
    chinesePrompt: `${taskId} prompt`,
    englishAdCopy: `${taskId} copy`,
    creativePlan: {},
    ...overrides
  };
}

function taskDetailFor(taskId, productName, { plan = null, items = [], jobs = [], versions = [] } = {}) {
  return {
    task: {
      id: taskId,
      workflowType: "suite",
      productName,
      ownerUserId: "user_a",
      brief: {},
      updatedAt: "2026-08-19T06:00:00.000Z"
    },
    assets: [],
    promptOptimization: { plan, items },
    jobs,
    versions
  };
}

function promptCardFor(item, generated = false) {
  const generateButton = createFakeElement();
  generateButton.dataset.generated = generated ? "true" : "false";
  const prompt = { value: item.chinesePrompt };
  const copy = { value: item.englishAdCopy };
  return {
    dataset: { temuItemId: item.id },
    querySelector(selector) {
      if (selector === "[data-temu-generate]") return generateButton;
      if (selector === "[data-temu-prompt]") return prompt;
      if (selector === "[data-temu-english-copy]") return copy;
      return createFakeElement();
    }
  };
}

async function activateDraft(workspaceApi, id, productName) {
  await workspaceApi.restoreDraft({
    id,
    workflowType: "suite",
    formState: { formValues: { temuProductName: productName }, suiteSlotDrafts: [], stage: "facts" },
    selectedAssets: [],
    attachments: []
  }, { workspaceRef: { source: "local-draft", id } });
}

async function verifyDraftCapturePreservesSubmissionIdentity() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  await workspaceApi.restoreDraft({
    id: "draft_submission",
    workflowType: "suite",
    clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48",
    formState: { formValues: { temuProductName: "Submission Product" }, suiteSlotDrafts: [], stage: "facts" },
    selectedAssets: [],
    attachments: []
  }, { workspaceRef: { source: "local-draft", id: "draft_submission" } });
  harness.byId("temuProductName").value = "Edited Submission Product";

  const captured = workspaceApi.captureDraft();

  assert.equal(captured.clientSubmissionId, "3d25f350-6c35-4f7f-9121-d8086909cc48");
  assert.equal(captured.formValues.temuProductName, "Edited Submission Product");
}

async function verifyCuratedTemplatePathStaysIsolatedFromFreeformPlanning() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  harness.byId("temuPromptPipelineVersion").value = "identity_creative_v1";
  harness.byId("temuCreativeInputMode").value = "freeform";
  harness.byId("temuCreativeDirection").value = "原流程自由描述";
  harness.byId("temuSuiteTemplateDraft").value = "模板内容不应混入";
  harness.byId("temuSuiteTemplateImageCount").value = "5";

  const freeformInput = workspaceApi.collectPromptOptimizationInput();
  assert.equal(freeformInput.userDirection, "原流程自由描述");
  assert.equal(freeformInput.suiteSlots.length, 6, "The original identity flow keeps its existing six image slots");

  harness.byId("temuCreativeInputMode").value = "curated_template";
  harness.byId("temuSuiteTemplateId").value = "charm_lip_oil";
  harness.byId("temuSuiteTemplateMarket").value = "欧美市场";
  harness.byId("temuSuiteTemplateShadeCount").value = "1";
  harness.byId("temuSuiteTemplateDraft").value = "";
  harness.byId("temuCreativeInputMode").listeners.change();
  assert.match(harness.byId("temuSuiteTemplateDraft").value, /马卡龙果冻感唇油/,
    "Opting into the template path starts from the selected approved template instead of a blank editor");
  harness.byId("temuSuiteTemplateDraft").value = "模板内容不应混入";
  const templateInput = workspaceApi.collectPromptOptimizationInput();
  assert.equal(templateInput.creativeInputMode, "curated_template",
    "The opted-in template execution mode reaches plan preparation");
  assert.equal(templateInput.userDirection, "模板内容不应混入");
  assert.equal(templateInput.suiteSlots.length, 5, "Only the opted-in template path changes the requested slot count");

  harness.byId("temuPromptPipelineVersion").value = "legacy_v5";
  harness.byId("temuPromptPipelineVersion").listeners.change();
  assert.equal(harness.rootElement.querySelector("[data-suite-template-input]").hidden, true,
    "The template editor cannot leak into the legacy model flow even when template mode was previously selected");
  harness.byId("temuProductName").value = "Legacy Product";
  harness.byId("temuSuiteTemplateImageCount").value = "99";
  assert.doesNotThrow(() => workspaceApi.collectPromptOptimizationInput(),
    "Hidden template values cannot validate or block the legacy request path");
}

async function verifyServerRetryBindsExistingTask() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const detail = taskDetailFor("task_existing_retry", "Existing Retry Product");
  detail.task.clientSubmissionId = "3d25f350-6c35-4f7f-9121-d8086909cc48";
  detail.assets = [{ id: "asset_existing_retry", type: "product_standard" }];
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  const input = workspaceApi.collectPromptOptimizationInput();

  assert.equal(input.clientSubmissionId, detail.task.clientSubmissionId);
  assert.equal(input.existingTask.id, detail.task.id);
}

async function verifyFailedDraftPlanRetriesAnalysisInPlace() {
  let creationCalls = 0;
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("A failed restored Plan must not be created again");
    }
  });
  const failedPlan = {
    ...planResultFor("task_failed_analysis_retry", "Failed Retry"),
    status: "draft",
    promptExecutions: [{
      id: "prompt_execution_failed_retry",
      kind: "analysis",
      status: "failed",
      stages: [{ stage: "copy_suggestions", status: "failed", errorCode: "INCOMPLETE_RESPONSE" }]
    }]
  };
  const detail = taskDetailFor("task_failed_analysis_retry", "Failed Retry Product", { plan: failedPlan });
  detail.assets = [{ id: "asset_failed_retry", type: "product_standard" }];
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      return {
        plan: {
          ...failedPlan,
          status: "analyzed",
          promptExecutions: [{ id: "prompt_execution_retry", kind: "analysis", status: "succeeded", stages: [] }]
        },
        items: []
      };
    }
  });
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  await workspaceApi.createPromptOptimizationPlan();

  assert.equal(creationCalls, 0, "Retrying a failed restored Plan skips task, asset, and Plan creation");
  assert.deepEqual(requests.map(({ apiPath }) => apiPath), [
    `/api/prompt-optimizations/${failedPlan.id}/analyze`
  ]);
  assert.equal(workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`).plan.status, "analyzed");
  assert.equal(workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`).standardAssets[0].id, "asset_failed_retry");
  assert.equal(workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`).activity.tone, "success");
}

async function verifyReloadedActiveAnalysisReconcilesWithoutReentry() {
  let creationCalls = 0;
  const requests = [];
  const startedAt = new Date().toISOString();
  const activePlan = {
    ...planResultFor("task_active_analysis_recovery", "Active Recovery"),
    status: "draft",
    promptExecutions: [{
      id: "prompt_execution_active_recovery",
      kind: "analysis",
      status: "started",
      startedAt,
      stages: [{ stage: "product_visual_analysis", status: "started" }]
    }]
  };
  const failedPlan = {
    ...activePlan,
    promptExecutions: [{
      ...activePlan.promptExecutions[0],
      status: "failed",
      completedAt: new Date().toISOString(),
      stages: [{ stage: "product_visual_analysis", status: "failed", errorCode: "NETWORK_ERROR" }]
    }]
  };
  const analyzedPlan = { ...failedPlan, status: "analyzed" };
  const activeDetail = taskDetailFor("task_active_analysis_recovery", "Keep My Product", { plan: activePlan });
  activeDetail.assets = [{ id: "asset_active_analysis_recovery", type: "product_standard" }];
  const failedDetail = taskDetailFor("task_active_analysis_recovery", "Keep My Product", { plan: failedPlan });
  failedDetail.assets = activeDetail.assets;
  let refreshCount = 0;
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("Recovery must reuse the existing task and Plan");
    }
  });
  const workspaceApi = harness.mount({ request: async (apiPath, options = {}) => {
    requests.push([apiPath, options.method || "GET"]);
    if (options.method === "GET") {
      refreshCount += 1;
      return refreshCount === 1 ? activeDetail : failedDetail;
    }
    return { plan: analyzedPlan, items: [] };
  } });

  await workspaceApi.openServerTask(activeDetail, {
    workspaceRef: { source: "server-task", id: activeDetail.task.id }
  });
  assert.equal(harness.byId("temuCreatePlan").disabled, true,
    "A live restored execution remains protected from duplicate submission while its state is checked");
  assert.equal(harness.scheduledCallbackCount(), 1,
    "Reopening a live analysis schedules reconciliation instead of leaving the task permanently locked");

  await harness.runNextScheduledCallback();

  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_active_analysis_recovery").task.id,
    "task_active_analysis_recovery", "A still-running refresh retains the task identity needed for another poll");
  assert.equal(harness.scheduledCallbackCount(), 1,
    "A still-running execution schedules another reconciliation check");
  await harness.runNextScheduledCallback();

  assert.equal(harness.byId("temuCreatePlan").disabled, false,
    "A reconciled failed execution unlocks the original preparation action");
  assert.equal(harness.byId("temuProductName").value, "Keep My Product",
    "Reconciliation preserves the original task input");
  await workspaceApi.createPromptOptimizationPlan();
  assert.equal(creationCalls, 0);
  assert.deepEqual(requests, [
    ["/api/tasks/task_active_analysis_recovery", "GET"],
    ["/api/tasks/task_active_analysis_recovery", "GET"],
    ["/api/prompt-optimizations/plan_active_analysis_recovery/analyze", "POST"]
  ], "The unlocked action retries only the failed analysis on the original Plan");
}

async function verifyStaleRecoveryResponseCannotRelockReopenedTask() {
  const oldRefresh = deferred();
  const startedPlan = {
    ...planResultFor("task_stale_recovery", "Stale Recovery"),
    status: "draft",
    promptExecutions: [{
      id: "prompt_execution_stale_recovery",
      kind: "analysis",
      status: "started",
      startedAt: new Date().toISOString(),
      stages: [{ stage: "product_visual_analysis", status: "started" }]
    }]
  };
  const failedPlan = {
    ...startedPlan,
    promptExecutions: [{
      ...startedPlan.promptExecutions[0],
      status: "failed",
      stages: [{ stage: "product_visual_analysis", status: "failed", errorCode: "NETWORK_ERROR" }]
    }]
  };
  const startedDetail = taskDetailFor("task_stale_recovery", "Stale Recovery Product", { plan: startedPlan });
  const failedDetail = taskDetailFor("task_stale_recovery", "Stale Recovery Product", { plan: failedPlan });
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => oldRefresh.promise });

  await workspaceApi.openServerTask(startedDetail, {
    workspaceRef: { source: "server-task", id: startedDetail.task.id }
  });
  const staleCallback = harness.takeNextScheduledCallback();
  const staleRequest = staleCallback();
  await workspaceApi.openServerTask(failedDetail, {
    workspaceRef: { source: "server-task", id: failedDetail.task.id }
  });
  oldRefresh.resolve(startedDetail);
  await staleRequest;

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_stale_recovery");
  assert.equal(snapshot.plan.promptExecutions[0].status, "failed",
    "An older in-flight refresh cannot replace a newer same-task checkpoint");
  assert.equal(snapshot.activity.planning, false,
    "An older in-flight refresh cannot relock a task that has already reached failure");
  assert.equal(harness.scheduledCallbackCount(), 0);
}

async function verifyConfirmedPlanResumeSkipsPlanCreation() {
  let creationCalls = 0;
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("A restored confirmed Plan must not be created again");
    }
  });
  const confirmedPlan = {
    ...planResultFor("task_confirmed_resume", "Confirmed Resume"),
    status: "confirmed",
    promptExecutions: [{
      id: "prompt_execution_confirmed_resume",
      kind: "planning",
      status: "succeeded",
      stages: []
    }]
  };
  const item = promptItemFor("task_confirmed_resume");
  const detail = taskDetailFor("task_confirmed_resume", "Confirmed Resume Product", {
    plan: confirmedPlan,
    items: [item]
  });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      throw new Error("A restored confirmed Plan must not call a preparation endpoint");
    }
  });
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  await workspaceApi.createPromptOptimizationPlan();

  const snapshot = workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`);
  assert.equal(creationCalls, 0, "Resuming a confirmed Plan skips task, asset, and Plan creation");
  assert.deepEqual(requests, [], "Resuming a confirmed Plan does not replay preparation or generation");
  assert.equal(snapshot.plan.id, confirmedPlan.id);
  assert.equal(snapshot.items[0].id, item.id);
  assert.equal(snapshot.stage, "prompts", "The existing confirmed checkpoint returns to its Prompt stage");
}

async function verifyNewTaskUploadRetryDoesNotFork() {
  const task = {
    id: "task_new_upload_retry",
    workflowType: "suite",
    productName: "New Upload Product",
    ownerUserId: "user_a",
    clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48",
    updatedAt: "2026-09-01T01:29:38.381Z"
  };
  const uploadedAsset = {
    id: "asset_new_upload_retry",
    taskId: task.id,
    type: "product_standard",
    createdAt: "2026-09-01T01:29:40.427Z",
    workspaceAssetSource: "task"
  };
  const plan = {
    ...planResultFor(task.id, "New Upload Product"),
    status: "confirmed"
  };
  const requests = [];
  let creationCalls = 0;
  const harness = createWorkspaceBehaviorHarness({
    productCardAssets: [],
    async runPromptOptimizationPlanCreation(options) {
      creationCalls += 1;
      assert.equal(options.collectInput().standardFiles.length, 1,
        "The first submission uploads the selected local product file");
      await options.onTaskCreated(task);
      options.onAssetsReady({ standardAssets: [uploadedAsset], styleAssets: [] });
      options.onPlanCreated(plan);
      return { task, standardAssets: [uploadedAsset], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      throw new Error(`An unchanged new task must not call ${apiPath}`);
    }
  });
  await workspaceApi.restoreDraft({
    id: "draft_new_upload_retry",
    workflowType: "suite",
    clientSubmissionId: task.clientSubmissionId,
    formState: {
      formValues: { temuProductName: task.productName },
      suiteSlotDrafts: [{ slotType: "hero", userDirection: "" }],
      stage: "facts"
    },
    selectedAssets: [],
    attachments: [{ inputId: "temuProductIdentityFiles", file: { name: "new-product.png" } }]
  }, { workspaceRef: { source: "local-draft", id: "draft_new_upload_retry" } });

  await workspaceApi.createPromptOptimizationPlan();
  await workspaceApi.createPromptOptimizationPlan();

  const snapshot = workspaceApi.getWorkspaceSnapshot(`server-task:${task.id}`);
  assert.equal(creationCalls, 1, "Retrying an unchanged newly-created task reuses its completed Plan");
  assert.deepEqual(requests, [], "Uploaded local files are not mistaken for a second edit that needs a task copy");
  assert.equal(snapshot.attachments.length, 0, "Successful upload clears the local-file preparation marker");
}

async function verifyEditedServerTaskForksNewAnalysis() {
  const copyRequestId = "9b6ecaf0-047f-4f0b-b6f8-9d306541d768";
  const sourcePlan = {
    ...planResultFor("task_fork_source", "Fork Source"),
    status: "confirmed"
  };
  const sourceItem = promptItemFor("task_fork_source");
  const copiedTask = {
    id: "task_fork_target",
    workflowType: "suite",
    productName: "Original Product",
    ownerUserId: "user_a",
    clientSubmissionId: copyRequestId,
    updatedAt: "2026-08-31T05:00:00.000Z"
  };
  const copiedAssets = [{
    id: "asset_fork_target",
    taskId: copiedTask.id,
    type: "product_standard",
    workspaceAssetSource: "task"
  }];
  const refreshedSourceTask = {
    id: "task_fork_source",
    workflowType: "suite",
    productName: "Original Product",
    ownerUserId: "user_a",
    updatedAt: "2026-08-31T05:30:00.000Z"
  };
  const forkPlan = {
    ...planResultFor(copiedTask.id, "Edited Product"),
    id: "plan_fork_target",
    taskId: copiedTask.id,
    status: "analyzed"
  };
  const requests = [];
  let creationInput = null;
  const harness = createWorkspaceBehaviorHarness({
    copyRequestId,
    productCardAssets: [],
    async runPromptOptimizationPlanCreation(options) {
      creationInput = options.collectInput();
      await options.onTaskCreated(copiedTask);
      options.onAssetsReady({ standardAssets: copiedAssets, styleAssets: [] });
      options.onPlanCreated(forkPlan);
      return { task: copiedTask, standardAssets: copiedAssets, styleAssets: [], plan: forkPlan };
    }
  });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      if (apiPath === "/api/tasks/task_fork_source") {
        return { task: refreshedSourceTask };
      }
      if (apiPath === "/api/tasks/task_fork_source/copies") {
        return { task: copiedTask, assets: copiedAssets, created: true };
      }
      throw new Error(`Unexpected request: ${apiPath}`);
    }
  });
  const detail = taskDetailFor("task_fork_source", "Original Product", {
    plan: sourcePlan,
    items: [sourceItem]
  });
  detail.task.clientSubmissionId = "162f70a5-9976-4a55-ae7d-99bc7db47b59";
  detail.assets = [{
    id: "asset_fork_source",
    taskId: detail.task.id,
    type: "product_standard",
    workspaceAssetSource: "task"
  }];
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });
  workspaceApi.setStage("facts");
  harness.byId("temuProductName").value = "Edited Product";

  await workspaceApi.createPromptOptimizationPlan();

  assert.deepEqual(requests.map(({ apiPath }) => apiPath).filter((apiPath) => apiPath.startsWith("/api/tasks/")), [
    "/api/tasks/task_fork_source",
    "/api/tasks/task_fork_source/copies"
  ], "Editing restored facts refreshes and then forks the source task before analysis");
  const copyRequest = requests.find(({ apiPath }) => apiPath.endsWith("/copies"));
  assert.equal(copyRequest.options.body.expectedUpdatedAt, refreshedSourceTask.updatedAt,
    "The fork uses the latest server task version after task-owned asset and generation writes");
  assert.equal(copyRequest.options.body.productName, "Edited Product",
    "The forked task is labeled from the edited facts");
  assert.equal(creationInput.productName, "Edited Product");
  assert.equal(creationInput.existingTask.id, copiedTask.id,
    "New analysis binds to the copied task instead of the source task");
  assert.equal(creationInput.clientSubmissionId, copyRequestId,
    "The copied task owns a fresh idempotency identity");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_fork_source").plan.id, sourcePlan.id,
    "Forking preserves the source task checkpoint");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_fork_source").forkRequestId, "",
    "A completed fork releases its idempotency key so a later edit can create another task");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_fork_target").plan.id, forkPlan.id,
    "The edited facts produce a separate task and Plan");
}

async function verifyUnchangedCuratedServerTaskResumesWithoutFork() {
  const requests = [];
  const plan = {
    ...planResultFor("task_curated_resume", "Curated Resume"),
    status: "confirmed",
    pipelineVersion: "identity_creative_v1",
    creativeInputMode: "curated_template",
    userDirection: "Saved curated suite direction"
  };
  const item = promptItemFor("task_curated_resume");
  const harness = createWorkspaceBehaviorHarness({ productCardAssets: [] });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      throw new Error(`Unexpected request: ${apiPath}`);
    }
  });
  const detail = taskDetailFor("task_curated_resume", "Curated Product", { plan, items: [item] });
  detail.assets = [{
    id: "asset_curated_resume",
    taskId: detail.task.id,
    type: "product_standard",
    workspaceAssetSource: "task"
  }];
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  assert.equal(harness.byId("temuCreativeInputMode").value, "curated_template");
  assert.equal(harness.byId("temuSuiteTemplateDraft").value, "Saved curated suite direction");
  await workspaceApi.createPromptOptimizationPlan();

  assert.equal(requests.some(({ apiPath }) => apiPath.includes("/copies")), false,
    "An unchanged curated task resumes its checkpoint instead of creating a duplicate task");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_curated_resume").plan.id, plan.id);
}

async function verifyReviewedPlanResumeRetriesPlanningInPlace() {
  let creationCalls = 0;
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("A restored reviewed Plan must not be created again");
    }
  });
  const reviewedPlan = {
    ...planResultFor("task_reviewed_resume", "Reviewed Resume"),
    status: "reviewed",
    promptExecutions: [{
      id: "prompt_execution_reviewed_resume",
      kind: "planning",
      status: "failed",
      stages: [{ stage: "creative_planning", status: "failed", errorCode: "VALIDATION_ERROR" }]
    }]
  };
  const plannedItem = promptItemFor("task_reviewed_resume");
  const detail = taskDetailFor("task_reviewed_resume", "Reviewed Resume Product", { plan: reviewedPlan });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      return { plan: { ...reviewedPlan, status: "planned" }, items: [plannedItem] };
    }
  });
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  await workspaceApi.createPromptOptimizationPlan();

  const snapshot = workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`);
  assert.equal(creationCalls, 0, "Retrying a reviewed checkpoint skips task, asset, and Plan creation");
  assert.deepEqual(requests.map(({ apiPath }) => apiPath), [
    `/api/prompt-optimizations/${reviewedPlan.id}/generate`
  ], "Retrying a reviewed checkpoint resumes only the unfinished planning stage");
  assert.equal(snapshot.plan.status, "planned");
  assert.equal(snapshot.items[0].id, plannedItem.id);
  assert.equal(snapshot.stage, "prompts");
}

async function verifyActiveReviewedPlanCannotSubmitAgain() {
  let creationCalls = 0;
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("An active restored Plan must not be created again");
    }
  });
  const activePlan = {
    ...planResultFor("task_active_resume", "Active Resume"),
    pipelineVersion: "identity_creative_v1",
    status: "reviewed",
    creativeRevision: 1,
    identityPlanning: {
      token: "identity_planning_active_resume",
      creativeRevision: 1,
      status: "started",
      startedAt: new Date().toISOString()
    },
    promptExecutions: []
  };
  const detail = taskDetailFor("task_active_resume", "Active Resume Product", { plan: activePlan });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      throw new Error("An active restored Plan must not call another endpoint");
    }
  });
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  assert.equal(harness.byId("temuCreatePlan").disabled, true,
    "An active restored planning checkpoint disables the preparation action");
  await workspaceApi.createPromptOptimizationPlan();

  assert.equal(creationCalls, 0);
  assert.deepEqual(requests, [], "An active restored planning checkpoint cannot submit twice");
}

async function verifyExpiredIdentityPlanningClaimResumesThroughDirection() {
  let creationCalls = 0;
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      creationCalls += 1;
      throw new Error("An expired identity claim must not create another Plan");
    }
  });
  const expiredPlan = {
    ...planResultFor("task_expired_identity_resume", "Expired Identity Resume"),
    pipelineVersion: "identity_creative_v1",
    status: "reviewed",
    creativeRevision: 1,
    userDirection: "保留原创意方向",
    identityPlanning: {
      token: "identity_planning_expired_resume",
      creativeRevision: 1,
      status: "started",
      startedAt: "2026-08-01T00:00:00.000Z"
    },
    promptExecutions: []
  };
  const replanned = {
    ...expiredPlan,
    creativeRevision: 2,
    identityPlanning: null
  };
  const plannedItem = promptItemFor("task_expired_identity_resume");
  const detail = taskDetailFor("task_expired_identity_resume", "Expired Identity Resume Product", { plan: expiredPlan });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      if (apiPath.endsWith("/direction")) return { plan: replanned, items: [] };
      return { plan: { ...replanned, status: "planned" }, items: [plannedItem] };
    }
  });
  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  await workspaceApi.createPromptOptimizationPlan();

  assert.equal(creationCalls, 0);
  assert.deepEqual(requests.map(({ apiPath, options }) => [apiPath, options.method]), [
    [`/api/prompt-optimizations/${expiredPlan.id}/direction`, "PATCH"],
    [`/api/prompt-optimizations/${expiredPlan.id}/generate`, "POST"]
  ], "An expired identity claim renews its revision before planning resumes");
  assert.equal(requests[0].options.body.userDirection, expiredPlan.userDirection);
  assert.equal(workspaceApi.getWorkspaceSnapshot(`server-task:${detail.task.id}`).items[0].id, plannedItem.id);
}

async function verifyReloadedPreparingTaskCannotCreateDuplicatePlan() {
  let planningCalls = 0;
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      planningCalls += 1;
      throw new Error("A restored pending task must not create another plan");
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const detail = taskDetailFor("task_preparing_reload", "Preparing Product");
  detail.task.status = "asset_uploaded";
  detail.task.submissionStatus = "preparing";
  detail.task.updatedAt = new Date().toISOString();

  await workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: detail.task.id }
  });

  assert.equal(harness.byId("temuCreatePlan").disabled, true,
    "Reopening a preparing task keeps the create action disabled");
  assert.ok(harness.byId("temuFormStatus").textContent,
    "Reopening a preparing task restores visible progress feedback");
  await workspaceApi.createPromptOptimizationPlan();
  assert.equal(planningCalls, 0,
    "A direct second action while preparation is pending cannot submit a duplicate plan");
}

async function verifyUncachedServerTaskLocksFormUntilDetailArrives() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const workspaceRef = { source: "server-task", id: "task_loading_form", workflowType: "suite" };

  await workspaceApi.prepareWorkspace(workspaceRef);
  assert.equal(harness.byId("temuCreativeDirection").disabled, true,
    "An uncached server task cannot accept edits before its authoritative detail arrives");

  await workspaceApi.openServerTask(taskDetailFor("task_loading_form", "Loaded Product", {
    plan: {
      ...planResultFor("task_loading_form", "Loaded"),
      pipelineVersion: "identity_creative_v1",
      userDirection: "服务端已保存的方向"
    }
  }), { workspaceRef });
  assert.equal(harness.byId("temuCreativeDirection").value, "服务端已保存的方向");
  assert.equal(harness.byId("temuCreativeDirection").disabled, false,
    "The form becomes editable after the authoritative task detail is rendered");
}

async function verifyReloadedCopyMeaningUsesUiOwnedLabel() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const item = promptItemFor("task_copy_meaning", {
    englishAdCopyChineseMeaning: "英文文案已修改，中文释义需重新确认。"
  });
  const plan = { ...planResultFor("task_copy_meaning", "Copy Meaning"), status: "planned" };

  await workspaceApi.openServerTask(taskDetailFor("task_copy_meaning", "Copy Meaning", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_copy_meaning" }
  });

  const markup = harness.byId("temuPlanItems").innerHTML;
  assert.match(markup, /<b>中文释义：<\/b>英文文案已修改，中文释义需重新确认。/);
  assert.doesNotMatch(markup, /<b>中文释义：<\/b>审核释义：/);
}

async function verifyDelayedPlanningStaysWithOrigin() {
  const planning = deferred();
  const taskCreated = deferred();
  const plan = planResultFor("task_a", "Prompt A");
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_a" };
      options.onTaskCreated(task);
      taskCreated.resolve();
      await planning.promise;
      options.onPlanCreated(plan);
      return { task, standardAssets: [], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_a", "Product A");
  const planA = workspaceApi.createPromptOptimizationPlan();
  await taskCreated.promise;
  await activateDraft(workspaceApi, "draft_b", "Product B");
  planning.resolve();
  await planA;

  assert.equal(harness.byId("temuProductName").value, "Product B");
  assert.equal(harness.byId("temuAnalysisReview").hidden, true, "A planning completion must not reveal A's review in B");
  assert.deepEqual(harness.promotions, [{ originRef: { source: "local-draft", id: "draft_a" }, taskId: "task_a" }]);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_a").plan.id, "plan_a");
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_b").plan, null);
}

async function verifyPendingPromotionStaysWithOrigin() {
  const promotionStarted = deferred();
  const promotion = deferred();
  const planning = deferred();
  const plan = planResultFor("task_pending_promotion", "Pending promotion A");
  const harness = createWorkspaceBehaviorHarness({
    async promoteDraft(originRef, taskId) {
      promotionStarted.resolve({ originRef, taskId });
      return promotion.promise;
    },
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_pending_promotion" };
      options.onTaskCreated(task);
      await planning.promise;
      options.onPlanCreated(plan);
      return { task, standardAssets: [], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_pending_promotion_a", "Pending Product A");
  const planA = workspaceApi.createPromptOptimizationPlan();
  const started = await promotionStarted.promise;
  assert.deepEqual(started, {
    originRef: { source: "local-draft", id: "draft_pending_promotion_a" },
    taskId: "task_pending_promotion"
  });
  await activateDraft(workspaceApi, "draft_pending_promotion_b", "Pending Product B");
  assert.equal(harness.byId("temuProductName").value, "Pending Product B");

  promotion.resolve({ workspaceRef: { source: "server-task", id: "task_pending_promotion" } });
  planning.resolve();
  await planA;

  assert.equal(harness.byId("temuProductName").value, "Pending Product B");
  assert.equal(harness.byId("temuAnalysisReview").hidden, true);
  assert.equal(harness.openedDetails.length, 0, "A promotion completion must not navigate away from B");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_pending_promotion").plan.id, "plan_pending_promotion");
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_pending_promotion_a"), null);
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_pending_promotion_b").plan, null);
}

async function verifyDelayedUploadStaysWithOrigin() {
  const upload = deferred();
  const taskCreated = deferred();
  const plan = planResultFor("task_upload", "Upload A");
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_upload" };
      options.onTaskCreated(task);
      taskCreated.resolve();
      const standardAssets = await options.uploadAssets(task.id, [new Blob(["asset-a"])], "product_standard");
      options.onAssetsReady({ standardAssets, styleAssets: [] });
      options.onPlanCreated(plan);
      return { task, standardAssets, styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/assets/upload") ? upload.promise : { assets: [] }
  });

  await activateDraft(workspaceApi, "draft_upload", "Upload Product A");
  const planA = workspaceApi.createPromptOptimizationPlan();
  await taskCreated.promise;
  await activateDraft(workspaceApi, "draft_upload_b", "Upload Product B");
  upload.resolve({ assets: [{ id: "asset_upload_a", type: "product_standard" }] });
  await planA;

  assert.equal(harness.byId("temuProductName").value, "Upload Product B");
  assert.deepEqual(
    workspaceApi.getWorkspaceSnapshot("server-task:task_upload").standardAssets.map((asset) => asset.id),
    ["asset_upload_a"]
  );
  assert.deepEqual(workspaceApi.getWorkspaceSnapshot("local-draft:draft_upload_b").standardAssets, []);
}

async function verifyRejectedPlanningStaysWithOrigin() {
  const planning = deferred();
  const taskCreated = deferred();
  const latePlan = planResultFor("task_error", "Late error plan");
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_error" };
      options.onTaskCreated(task);
      taskCreated.resolve();
      await planning.promise;
      options.onPlanCreated(latePlan);
      throw new Error("Plan A failed");
    }
  });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/api/prompt-optimizations/")
      ? { plan: latePlan }
      : { assets: [] }
  });

  await activateDraft(workspaceApi, "draft_error", "Error Product A");
  const planA = workspaceApi.createPromptOptimizationPlan();
  await taskCreated.promise;
  await activateDraft(workspaceApi, "draft_error_b", "Error Product B");
  planning.resolve();
  await planA;

  assert.equal(harness.byId("temuProductName").value, "Error Product B");
  assert.equal(harness.byId("temuFormStatus").textContent, "", "A rejection must not paint an error over B");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_error").activity.message, "Plan A failed");
  assert.equal(
    workspaceApi.getWorkspaceSnapshot("server-task:task_error").plan.id,
    "plan_error",
    "Async error mapping must not overwrite later task-local state"
  );
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_error_b").activity.message, undefined);
}

async function verifyInvalidPlanningInputStaysWithOrigin() {
  let planningCalls = 0;
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation() {
      planningCalls += 1;
      throw new Error("Plan creation must not run for invalid input");
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_invalid_a", "Original Product A");
  harness.byId("temuProductName").value = "";
  harness.byId("temuBrand").value = "Unsaved Brand";
  await assert.doesNotReject(() => workspaceApi.createPromptOptimizationPlan());

  const origin = workspaceApi.getWorkspaceSnapshot("local-draft:draft_invalid_a");
  assert.equal(planningCalls, 0, "Invalid input must stop before plan creation");
  assert.equal(origin.activity.planning, false, "Invalid input must not enter planning state");
  assert.equal(origin.activity.tone, "error");
  assert(origin.activity.message, "The originating draft must receive a visible validation error");
  assert.equal(origin.formValues.temuProductName, "", "Validation must retain the invalid value for correction");
  assert.equal(origin.formValues.temuBrand, "Unsaved Brand", "Validation must retain other unsaved edits");
  assert.equal(harness.byId("temuProductName").value, "", "Validation must not restore stale form values");
  assert.equal(harness.byId("temuBrand").value, "Unsaved Brand");
  assert.equal(harness.byId("temuFormStatus").textContent, origin.activity.message);

  await activateDraft(workspaceApi, "draft_invalid_b", "Valid Product B");
  const other = workspaceApi.getWorkspaceSnapshot("local-draft:draft_invalid_b");
  assert.equal(other.activity.message, undefined, "Validation failure must not touch another workspace");
  assert.equal(harness.byId("temuFormStatus").textContent, "");
}

async function verifyCaptureFailurePreservesUnsavedForm() {
  let planningCalls = 0;
  const behavior = {
    captureDraftError: new Error("asset selection unavailable"),
    async runPromptOptimizationPlanCreation() {
      planningCalls += 1;
      throw new Error("Plan creation must not run after capture failure");
    }
  };
  const harness = createWorkspaceBehaviorHarness(behavior);
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_capture_error", "Original Product");
  harness.byId("temuProductName").value = "Unsaved Product";
  harness.byId("temuBrand").value = "Unsaved Capture Brand";
  behavior.slotType = "comparison";
  behavior.slotDirection = "Unsaved comparison direction";
  await assert.doesNotReject(() => workspaceApi.createPromptOptimizationPlan());

  const snapshot = workspaceApi.getWorkspaceSnapshot("local-draft:draft_capture_error");
  assert.equal(planningCalls, 0);
  assert.equal(snapshot.activity.planning, false);
  assert.equal(snapshot.activity.tone, "error");
  assert.equal(snapshot.activity.message, "asset selection unavailable");
  assert.equal(snapshot.formValues.temuProductName, "Unsaved Product");
  assert.equal(snapshot.formValues.temuBrand, "Unsaved Capture Brand");
  assert.equal(snapshot.suiteSlotDrafts.length, 1);
  assert.equal(snapshot.suiteSlotDrafts[0].slotType, "comparison");
  assert.equal(snapshot.suiteSlotDrafts[0].userDirection, "Unsaved comparison direction");
  assert.equal(harness.byId("temuProductName").value, "Unsaved Product");
  assert.equal(harness.byId("temuBrand").value, "Unsaved Capture Brand");
  assert.equal(workspaceApi.collectSuiteSlots()[0].slotType, "comparison");
  assert.equal(workspaceApi.collectSuiteSlots()[0].userDirection, "Unsaved comparison direction");
}

async function verifyTerminalEvictionAndTransientRetention() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const ref = { source: "server-task", id: "task_load_error", workflowType: "suite" };
  const inactiveRef = { source: "server-task", id: "task_inactive_deleted", workflowType: "suite" };

  await workspaceApi.openServerTask(taskDetailFor(inactiveRef.id, "Inactive Product"), { workspaceRef: inactiveRef });
  await workspaceApi.openServerTask(taskDetailFor("task_load_error", "Cached Product"), { workspaceRef: ref });
  await workspaceApi.evictWorkspace(inactiveRef);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_inactive_deleted"), null,
    "Deleting an inactive suite must remove its cached partition");
  assert.equal(harness.byId("temuProductName").value, "Cached Product",
    "Deleting an inactive suite must preserve the active projection");
  await workspaceApi.setWorkspaceLoadError(ref, new Error("network unavailable"));
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_load_error").loadError, "network unavailable");
  assert.equal(harness.byId("temuProductName").value, "Cached Product", "Transient errors retain the cached projection");

  await workspaceApi.evictWorkspace(ref);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_load_error"), null, "Terminal errors evict the cached partition");
  assert.equal(harness.byId("temuProductName").value, "", "Evicting the active task clears its visible projection");
  assert.equal(harness.byId("temuCreatePlan").disabled, true,
    "Terminal eviction must leave no actionable orphan plan editor");
  assert.equal(workspaceApi.isReadOnly(), true, "The empty terminal projection must reject mutation actions");
}

async function verifySessionPurgeDropsEveryPartitionAndLateCompletion() {
  const planning = deferred();
  const taskCreated = deferred();
  const plan = planResultFor("task_old_session", "Old session plan");
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_old_session" };
      options.onTaskCreated(task);
      taskCreated.resolve();
      await planning.promise;
      options.onPlanCreated(plan);
      return { task, standardAssets: [], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_old_session", "Old Session A");
  const stalePlanning = workspaceApi.createPromptOptimizationPlan();
  await taskCreated.promise;
  await activateDraft(workspaceApi, "draft_old_session_inactive", "Old Session B");
  await workspaceApi.purgeWorkspaces();

  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_old_session"), null);
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_old_session_inactive"), null);
  assert.equal(harness.byId("temuProductName").value, "");
  assert.equal(harness.byId("temuCreatePlan").disabled, true);

  planning.resolve();
  await stalePlanning;
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_old_session"), null,
    "An old user's in-flight suite completion must not recreate a purged partition");
  assert.equal(harness.byId("temuProductName").value, "",
    "An old user's in-flight suite completion must not repaint the cleared session");
  assert.equal(harness.byId("temuCreatePlan").disabled, true);
}

async function verifyRapidSwitchesKeepLatestWorkspaceVisible() {
  const planning = deferred();
  const taskCreated = deferred();
  const plan = planResultFor("task_rapid", "Rapid Prompt A");
  const harness = createWorkspaceBehaviorHarness({
    async runPromptOptimizationPlanCreation(options) {
      const task = { id: "task_rapid" };
      options.onTaskCreated(task);
      taskCreated.resolve();
      await planning.promise;
      options.onPlanCreated(plan);
      return { task, standardAssets: [], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_rapid_a", "Rapid Product A");
  const planA = workspaceApi.createPromptOptimizationPlan();
  await taskCreated.promise;
  await activateDraft(workspaceApi, "draft_rapid_b", "Rapid Product B");
  await activateDraft(workspaceApi, "draft_rapid_a", "Rapid Product A");
  await activateDraft(workspaceApi, "draft_rapid_b", "Rapid Product B");
  planning.resolve();
  await planA;

  assert.equal(harness.byId("temuProductName").value, "Rapid Product B");
  assert.equal(harness.byId("temuAnalysisReview").hidden, true);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_rapid").plan.id, "plan_rapid");
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_rapid_b").plan, null);
}

async function verifyServerTaskPlanningRetrySkipsDraftPromotion() {
  const firstPlanning = deferred();
  const secondPlanning = deferred();
  let attempt = 0;
  const plan = planResultFor("task_retry", "Retry prompt");
  const harness = createWorkspaceBehaviorHarness({
    async promoteDraft(originRef, taskId) {
      if (originRef.source !== "local-draft") return null;
      return { workspaceRef: { source: "server-task", id: taskId } };
    },
    async runPromptOptimizationPlanCreation(options) {
      attempt += 1;
      const task = { id: "task_retry" };
      options.onTaskCreated(task);
      if (attempt === 1) {
        await firstPlanning.promise;
        throw new Error("analysis failed after task creation");
      }
      await secondPlanning.promise;
      options.onPlanCreated(plan);
      return { task, standardAssets: [], styleAssets: [], plan };
    }
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });

  await activateDraft(workspaceApi, "draft_retry", "Retry Product");
  const firstAttempt = workspaceApi.createPromptOptimizationPlan();
  firstPlanning.resolve();
  await firstAttempt;
  const retry = workspaceApi.createPromptOptimizationPlan();
  secondPlanning.resolve();
  await retry;

  assert.deepEqual(harness.promotions, [{ originRef: { source: "local-draft", id: "draft_retry" }, taskId: "task_retry" }]);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_retry").plan.id, "plan_retry");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_retry").activity.tone, "success");
}

async function verifyDelayedApprovalStaysWithOrigin() {
  const review = deferred();
  const plan = planResultFor("task_approval", "Approval A");
  const plannedItem = promptItemFor("task_approval");
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      if (apiPath.endsWith("/review")) return review.promise;
      if (apiPath.endsWith("/generate")) return { plan: { ...plan, status: "generated" }, items: [plannedItem] };
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_approval", "Approval Product A", { plan }), {
    workspaceRef: { source: "server-task", id: "task_approval" }
  });

  const approval = workspaceApi.approvePromptAnalysis();
  await activateDraft(workspaceApi, "draft_approval_b", "Approval Product B");
  review.resolve({ plan });
  await approval;

  assert.equal(harness.byId("temuProductName").value, "Approval Product B");
  assert.equal(harness.byId("temuPlanItems").innerHTML.includes("task_approval prompt"), false);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_approval").items[0].id, plannedItem.id);
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_approval_b").items.length, 0);
}

async function verifyUnchangedObservationsAreSubmittedForPlanning() {
  const plan = {
    ...planResultFor("task_observation_edit", "Original tall bottle"),
    productVisualIr: {
      ...planResultFor("task_observation_edit", "Original tall bottle").productVisualIr,
      identityAnchors: [
        { type: "package_text", value: "FRAME", confidence: 0.98 },
        { type: "brand_name", value: "FRAME", confidence: 0.98 }
      ]
    },
    visualStyle: "industrial",
    styleIr: {
      sourceType: "user_text",
      composition: { layoutFamily: "industrial", visualDensity: "low", negativeSpace: "top_left" },
      camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
      lighting: { key: "右上柔光", contrast: "medium", shadow: "柔和落地阴影" },
      palette: { dominant: ["白色"], accent: ["棕色"] },
      graphicMotifs: []
    }
  };
  let reviewBody = null;
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath, options = {}) => {
      if (apiPath.endsWith("/review")) {
        reviewBody = options.body;
        return { plan: { ...plan, status: "reviewed", reviewedObservations: reviewBody.reviewedObservations } };
      }
      if (apiPath.endsWith("/generate")) return { plan: { ...plan, status: "planned" }, items: [promptItemFor("task_observation_edit")] };
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_observation_edit", "Editable Product", { plan }));
  assert.match(harness.byId("temuProductObservations").innerHTML, /textarea[^>]+temuProductObservationsInput/,
    "Product observations render as an editable control");
  assert.match(harness.byId("temuProductObservations").innerHTML, /Original tall bottle/,
    "The editable control starts with the AI observation for correction");
  assert.doesNotMatch(harness.byId("temuProductObservations").innerHTML, /package_text|brand_name/,
    "Editable defaults localize identity-anchor types before unchanged submission");
  assert.match(harness.byId("temuProductObservations").innerHTML, /包装文字：FRAME.*品牌名称：FRAME/s,
    "Localized identity-anchor labels retain the analyzed product identity meaning");
  assert.doesNotMatch(harness.byId("temuStyleObservations").innerHTML, /front_three_quarter|top_left|\blow\b|\bmedium\b/,
    "Editable defaults localize controlled Style IR tokens before unchanged submission");
  assert.match(harness.byId("temuStyleObservations").innerHTML, /左上方.*正面四分之三角度.*中等/s,
    "Localized editable defaults retain the analyzed camera, whitespace, and contrast meaning");
  assert.match(harness.byId("temuStyleObservations").innerHTML, /构图：industrial/,
    "An unchanged user-entered English style remains available for human correction");
  harness.byId("temuProductObservationsInput").value = harness.byId("temuProductObservations").innerHTML.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)[1];
  harness.byId("temuStyleObservationsInput").value = harness.byId("temuStyleObservations").innerHTML.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)[1];

  await workspaceApi.approvePromptAnalysis();

  assert(reviewBody.reviewedObservations.product.includes("包装文字：FRAME")
    && reviewBody.reviewedObservations.product.includes("品牌名称：FRAME"),
  "Unchanged localized product observations are submitted for downstream planning");
  assert(reviewBody.reviewedObservations.style.includes("构图：industrial / 低 / 留白 左上方"),
    "Unchanged user-entered English style observations are submitted for downstream planning");
}

async function verifyEditedObservationsAreSubmittedForPlanning() {
  const plan = {
    ...planResultFor("task_observation_manual_edit", "Original tall bottle"),
    styleIr: {
      sourceType: "image_reference",
      composition: { layoutFamily: "居中构图", visualDensity: "low", negativeSpace: "top_left" },
      camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
      lighting: { key: "右上柔光", contrast: "medium", shadow: "柔和落地阴影" },
      palette: { dominant: ["白色"], accent: ["棕色"] },
      graphicMotifs: []
    }
  };
  let reviewBody = null;
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath, options = {}) => {
      if (apiPath.endsWith("/review")) {
        reviewBody = options.body;
        return { plan: { ...plan, status: "reviewed", reviewedObservations: reviewBody.reviewedObservations } };
      }
      if (apiPath.endsWith("/generate")) return { plan: { ...plan, status: "planned" }, items: [promptItemFor("task_observation_manual_edit")] };
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_observation_manual_edit", "Editable Product", { plan }));
  harness.byId("temuProductObservationsInput").value = "商品数量：2\n外形：短圆瓶身\n\n";
  harness.byId("temuStyleObservationsInput").value = "构图：居中留白\n灯光：右上方柔光";

  await workspaceApi.approvePromptAnalysis();

  assert.deepEqual([...reviewBody.reviewedObservations.product], ["商品数量：2", "外形：短圆瓶身"],
    "Manual product observation edits are submitted instead of the original AI summary");
  assert.deepEqual([...reviewBody.reviewedObservations.style], ["构图：居中留白", "灯光：右上方柔光"],
    "Manual style observation edits are submitted for downstream planning");
}

async function verifyManualStyleCorrectionErrorIsActionable() {
  const plan = planResultFor("task_manual_style", "Manual style");
  const error = Object.assign(new Error("确定性图位无法自动转换当前风格描述，请将风格要求改为简体中文后重新生成 Prompt。"), {
    code: "PROMPT_MANUAL_STYLE_CHINESE_REQUIRED",
    details: { field: "visualStyle", action: "edit_style" }
  });
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      if (apiPath.endsWith("/review")) return { plan: { ...plan, status: "reviewed" } };
      if (apiPath.endsWith("/generate")) throw error;
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_manual_style", "Manual Style", { plan }), {
    workspaceRef: { source: "server-task", id: "task_manual_style" }
  });

  await workspaceApi.approvePromptAnalysis();

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_manual_style");
  assert.equal(snapshot.activity.tone, "error");
  assert.equal(snapshot.activity.message, error.message);
  assert.equal(snapshot.items.length, 0);
}

async function verifyApprovalShowsLocalPendingFeedback() {
  const review = deferred();
  const plan = planResultFor("task_approval_feedback", "Approval feedback");
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      if (apiPath.endsWith("/review")) return review.promise;
      if (apiPath === `/api/prompt-optimizations/${plan.id}`) return { plan };
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_approval_feedback", "Approval Feedback Product", { plan }), {
    workspaceRef: { source: "server-task", id: "task_approval_feedback" }
  });

  const approval = workspaceApi.approvePromptAnalysis();

  assert.equal(harness.byId("temuApproveAnalysis").disabled, true);
  assert.equal(harness.byId("temuApproveAnalysis").textContent, "正在生成 Prompt…");
  assert.match(harness.byId("temuAnalysisActionStatus").textContent, /正在规划套图差异/);
  assert.equal(harness.byId("temuAnalysisActionStatus").dataset.tone, "working");

  review.reject(new Error("Prompt 规划失败"));
  await approval;

  assert.equal(harness.byId("temuApproveAnalysis").disabled, false);
  assert.equal(harness.byId("temuApproveAnalysis").textContent, "确认并生成 Prompt");
  assert.equal(harness.byId("temuAnalysisActionStatus").textContent, "Prompt 规划失败");
  assert.equal(harness.byId("temuAnalysisActionStatus").dataset.tone, "error");
}

async function verifySuiteGenerationShowsLocalPendingFeedback() {
  const generation = deferred();
  const item = promptItemFor("task_suite_feedback");
  const promptCard = promptCardFor(item);
  const plan = { ...planResultFor("task_suite_feedback", "Suite feedback"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness({ promptCards: [promptCard] });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.endsWith("/generate-suite") ? generation.promise : { assets: [] }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_suite_feedback", "Suite Feedback Product", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_suite_feedback" }
  });

  const generating = workspaceApi.generatePromptSuite();

  assert.equal(harness.byId("temuGenerateSuite").disabled, true);
  assert.equal(harness.byId("temuGenerateSuite").textContent, "正在启动整套生成…");
  assert.equal(harness.byId("temuSuiteProgress").textContent, "正在保存 Prompt 并启动整套生成…");
  assert.equal(harness.byId("temuSuiteProgress").dataset.tone, "working");

  generation.reject(new Error("整套生成启动失败"));
  await generating;

  assert.equal(harness.byId("temuGenerateSuite").disabled, false);
  assert.equal(harness.byId("temuGenerateSuite").textContent, "生成整套并进入成片");
  assert.equal(harness.byId("temuSuiteProgress").textContent, "整套生成启动失败");
  assert.equal(harness.byId("temuSuiteProgress").dataset.tone, "error");
}

async function verifySuiteGenerationUsesSelectedAspectRatio() {
  const requests = [];
  const item = promptItemFor("task_suite_ratio");
  const plan = { ...planResultFor("task_suite_ratio", "Suite ratio"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness({ promptCards: [promptCardFor(item)] });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      return apiPath.endsWith("/generate-suite")
        ? { jobs: [] }
        : { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_suite_ratio", "Suite Ratio Product", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_suite_ratio" }
  });

  harness.byId("temuSuiteRatio").value = "4:5";
  await workspaceApi.generatePromptSuite();

  const generationRequest = requests.find((request) => request.apiPath.endsWith("/generate-suite"));
  assert.equal(generationRequest.options.body.modelConfig.size, "4:5",
    "The selected suite aspect ratio reaches the suite generation request");
}

async function verifyCompletedSuiteClickRegeneratesEveryCurrentSlot() {
  const requests = [];
  const item = promptItemFor("task_completed_suite");
  const plan = { ...planResultFor("task_completed_suite", "Completed Suite"), status: "confirmed" };
  const completedJob = {
    id: "job_completed_suite_old", taskId: "task_completed_suite",
    promptOptimizationItemId: item.id, status: "succeeded", createdAt: "2026-08-26T01:00:00.000Z"
  };
  const harness = createWorkspaceBehaviorHarness({ promptCards: [promptCardFor(item, true)] });
  const workspaceApi = harness.mount({ request: async (apiPath, options) => {
    requests.push({ apiPath, options });
    if (apiPath.endsWith("/generate-suite")) {
      return { jobs: [{ slotInstanceId: item.slotInstanceId, job: { ...completedJob, id: "job_completed_suite_new", status: "queued" } }] };
    }
    return { assets: [] };
  } });
  await workspaceApi.openServerTask(taskDetailFor("task_completed_suite", "Completed Suite", {
    plan,
    items: [item],
    jobs: [completedJob],
    versions: [{
      id: "version_completed_suite_old", jobId: completedJob.id,
      promptOptimizationItemId: item.id, status: "generated"
    }]
  }), { workspaceRef: { source: "server-task", id: "task_completed_suite" } });

  assert.equal(harness.byId("temuGenerateSuite").textContent, "重新生成整套并进入成片",
    "A completed suite labels the action as regeneration before the user submits it");

  await workspaceApi.generatePromptSuite();

  const generationRequest = requests.find((request) => request.apiPath.endsWith("/generate-suite"));
  assert.deepEqual(generationRequest.options.body.regenerateSlotIds, [item.slotInstanceId],
    "Clicking generate on a completed suite explicitly regenerates every current slot instead of replaying old Jobs");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_completed_suite").jobs[0].id, "job_completed_suite_new",
    "The completed suite projects the newly started Job instead of the previous completed Job");
}

async function verifyGeneratedPromptsCanReturnToSavedAnalysis() {
  const requests = [];
  const item = promptItemFor("task_return_analysis");
  const plan = {
    ...planResultFor("task_return_analysis", "Return Analysis"),
    status: "reviewed",
    planningRuns: [{ status: "failed", validationErrors: [{ code: "VALIDATION_ERROR" }] }]
  };
  const harness = createWorkspaceBehaviorHarness({ promptCards: [promptCardFor(item)] });
  const workspaceApi = harness.mount({ request: async (apiPath, options) => {
    requests.push({ apiPath, options });
    if (apiPath.endsWith("/review")) {
      return { plan: { ...plan, status: "reviewed", reviewedObservations: options.body.reviewedObservations }, items: [] };
    }
    if (apiPath.endsWith("/generate")) {
      return { plan: { ...plan, status: "planned" }, items: [{ ...item, promptVersion: 2 }] };
    }
    return { assets: [] };
  } });
  await workspaceApi.openServerTask(taskDetailFor("task_return_analysis", "Return Analysis", {
    plan,
    items: [item]
  }), { workspaceRef: { source: "server-task", id: "task_return_analysis" } });

  const returnButton = harness.byId("temuReturnToAnalysis");
  assert.equal(returnButton.hidden, false,
    "A failed replan that preserves the previous Prompt keeps the return-to-analysis action visible");
  assert.equal(typeof returnButton.listeners.click, "function",
    "Generated legacy Prompts retain an action that returns to the saved analysis result");
  await returnButton.listeners.click();
  assert.equal(harness.byId("temuAnalysisReview").hidden, false,
    "Returning to analysis reveals the saved product, style, and claim editors");
  harness.byId("temuProductObservationsInput").value = "外形：人工修改后的细长圆柱形管身";

  await workspaceApi.approvePromptAnalysis();

  const workflowPaths = requests.map((request) => request.apiPath)
    .filter((apiPath) => apiPath.startsWith("/api/prompt-optimizations/"));
  assert.deepEqual(workflowPaths, [
    `/api/prompt-optimizations/${plan.id}/review`,
    `/api/prompt-optimizations/${plan.id}/generate`
  ], "Confirming edited saved analysis reviews and regenerates Prompts without calling analyze");
  assert.equal(JSON.stringify(requests.find((request) => request.apiPath.endsWith("/review")).options.body.reviewedObservations.product),
    JSON.stringify(["外形：人工修改后的细长圆柱形管身"]),
  "The edited saved observation reaches Prompt regeneration");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_return_analysis").items[0].promptVersion, 2);
}

async function verifyDelayedSaveStaysWithOrigin() {
  const saving = deferred();
  const item = promptItemFor("task_save");
  const plan = { ...planResultFor("task_save", "Save A"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async (apiPath) => apiPath.includes("/prompt") ? saving.promise : { assets: [] } });
  await workspaceApi.openServerTask(taskDetailFor("task_save", "Save Product A", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_save" }
  });

  assert.equal(typeof workspaceApi.savePromptCard, "function", "Prompt save exposes its behavior seam");
  const save = workspaceApi.savePromptCard(promptCardFor(item));
  await activateDraft(workspaceApi, "draft_save_b", "Save Product B");
  saving.resolve({ item: { ...item, promptVersion: 2, chinesePrompt: "Saved A prompt" } });
  await save;

  assert.equal(harness.byId("temuProductName").value, "Save Product B");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_save").items[0].promptVersion, 2);
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_save_b").items.length, 0);
}

async function verifyActivityCapturePreservesOtherPromptEdits() {
  const saving = deferred();
  const first = promptItemFor("task_activity_first");
  const second = promptItemFor("task_activity_second");
  const firstCard = promptCardFor(first);
  const secondCard = promptCardFor(second);
  secondCard.querySelector("[data-temu-prompt]").value = "Unsaved second prompt";
  secondCard.querySelector("[data-temu-english-copy]").value = "Unsaved second copy";
  const harness = createWorkspaceBehaviorHarness({ promptCards: [firstCard, secondCard] });
  const workspaceApi = harness.mount({ request: async (apiPath) => apiPath.includes("/prompt") ? saving.promise : { assets: [] } });
  const plan = { ...planResultFor("task_activity", "Activity A"), status: "confirmed" };
  await workspaceApi.openServerTask(taskDetailFor("task_activity", "Activity Product", { plan, items: [first, second] }), {
    workspaceRef: { source: "server-task", id: "task_activity" }
  });

  const save = workspaceApi.savePromptCard(firstCard);

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_activity");
  assert.equal(snapshot.items[1].chinesePrompt, "Unsaved second prompt");
  assert.equal(snapshot.items[1].englishAdCopy, "Unsaved second copy");
  saving.resolve({ item: { ...first, promptVersion: 2 } });
  await save;
}

async function verifyGenerationInvalidatesDetailAndPersistsRegenerationState() {
  const generation = deferred();
  const requestPaths = [];
  const item = promptItemFor("task_generate");
  const plan = { ...planResultFor("task_generate", "Generate A"), status: "confirmed" };
  const staleDetail = taskDetailFor("task_generate", "Generate Product A", { plan, items: [item] });
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      requestPaths.push(apiPath);
      if (apiPath.includes("/generation-jobs")) return generation.promise;
      if (apiPath.includes("/regenerate")) return { job: { id: "job_regenerated", promptOptimizationItemId: item.id } };
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(staleDetail, { workspaceRef: { source: "server-task", id: "task_generate" } });

  assert.equal(typeof workspaceApi.generatePromptItem, "function", "Single-item generation exposes its behavior seam");
  const generate = workspaceApi.generatePromptItem(promptCardFor(item));
  await activateDraft(workspaceApi, "draft_generate_b", "Generate Product B");
  generation.resolve({ job: { id: "job_generated", promptOptimizationItemId: item.id } });
  await generate;

  const generatedSnapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_generate");
  assert.equal(harness.byId("temuProductName").value, "Generate Product B");
  assert.equal(harness.openedDetails.length, 0, "Offscreen generation must not navigate away from B");
  assert.equal(generatedSnapshot.resultDetail, null, "Generation invalidates the pre-generation task detail");
  assert.equal(generatedSnapshot.jobs[0].id, "job_generated");

  await workspaceApi.prepareWorkspace({ source: "server-task", id: "task_generate" });
  assert.equal(harness.openedDetails.at(-1).detail, null, "Reactivating generated A requests an authoritative task detail");
  assert.match(harness.byId("temuPlanItems").innerHTML, /data-generated="true"/);
  await workspaceApi.generatePromptItem(promptCardFor(item, true));
  assert.equal(requestPaths.at(-1), `/api/prompt-optimization-items/${item.id}/regenerate`);
}

async function verifyContractUpgradeGenerationErrorIsActionable() {
  const item = promptItemFor("task_contract_upgrade");
  const plan = { ...planResultFor("task_contract_upgrade", "Contract upgrade"), status: "confirmed" };
  const error = Object.assign(new Error("Prompt 契约版本已更新，请重新生成并确认整套 Prompt 后再生图。"), {
    code: "PROMPT_CONTRACT_VERSION_INCOMPATIBLE",
    details: { action: "replan" }
  });
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      if (apiPath.includes("/generation-jobs")) throw error;
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_contract_upgrade", "Contract Upgrade", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_contract_upgrade" }
  });

  await workspaceApi.generatePromptItem(promptCardFor(item));

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_contract_upgrade");
  assert.equal(snapshot.activity.tone, "error");
  assert.equal(snapshot.activity.message, error.message);
  assert.equal(snapshot.jobs.length, 0);
}

async function verifyDelayedVerificationStaysWithOrigin() {
  const verification = deferred();
  const item = promptItemFor("task_verify");
  const plan = { ...planResultFor("task_verify", "Verify A"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async (apiPath) => apiPath.includes("verification-report") ? verification.promise : { assets: [] } });
  await workspaceApi.openServerTask(taskDetailFor("task_verify", "Verify Product A", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_verify" }
  });

  const verify = workspaceApi.openFidelityReview({ versionId: "version_a", slotInstanceId: item.slotInstanceId });
  await activateDraft(workspaceApi, "draft_verify_b", "Verify Product B");
  verification.resolve({ report: { status: "passed", score: 1, checks: [], standardAssets: [] } });
  await verify;

  assert.equal(harness.byId("temuProductName").value, "Verify Product B");
  assert.equal(harness.byId("temuSelectedFidelityReview").innerHTML, "");
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_verify").verificationReview.report.status, "passed");
  assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_verify_b").verificationReview, undefined);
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

  formIds.forEach((id) => assert.equal(
    harness.byId(id).value,
    id === "temuPromptPipelineVersion" ? "legacy_v5"
      : id === "temuCreativeInputMode" ? "freeform"
        : "",
    `${id} must restore its empty-draft default for draft B`
  ));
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
    harness.selectedAssets.get("temuProductIdentityFiles").map((asset) => asset.id),
    ["task_b_standard", "task_b_primary", "task_b_angle"]
  );
  assert.deepEqual(harness.selectedAssets.get("temuCreativeReferenceFiles").map((asset) => asset.id), ["task_b_style"]);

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
    selectedAssets: [{ inputId: "temuProductIdentityFiles", assetIds: ["asset_first"] }], attachments: []
  }, { workspaceRef });
  const latestRestore = workspaceApi.restoreDraft({
    id: "draft_same", workflowType: "suite",
    formState: { formValues: { temuProductName: "Latest render" }, stage: "facts" },
    selectedAssets: [{ inputId: "temuProductIdentityFiles", assetIds: ["asset_latest"] }], attachments: []
  }, { workspaceRef });

  latestAssets.resolve({ assets: [{ id: "asset_latest" }] });
  await latestRestore;
  firstAssets.resolve({ assets: [{ id: "asset_first" }] });
  await firstRestore;

  assert.equal(harness.byId("temuProductName").value, "Latest render");
  assert.deepEqual(
    harness.selectedAssets.get("temuProductIdentityFiles").map((asset) => asset.id),
    ["asset_latest"],
    "An older same-key render must not apply after the latest render"
  );
}

async function verifyDeferredAssetSwitchResetsSnapshotStateBeforeAwait() {
  const assets = deferred();
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/api/reference-assets") ? assets.promise : { assets: [] }
  });
  const plan = { ...planResultFor("task_asset_a", "Asset A"), status: "confirmed" };
  const item = promptItemFor("task_asset_a");
  await workspaceApi.openServerTask(taskDetailFor("task_asset_a", "Asset Product A", {
    plan,
    items: [item],
    jobs: [{ id: "job_asset_a", requestedCount: 1, status: "succeeded" }]
  }), { workspaceRef: { source: "server-task", id: "task_asset_a" } });

  const switching = workspaceApi.restoreDraft({
    id: "draft_asset_b",
    workflowType: "suite",
    formState: { formValues: { temuProductName: "Asset Product B" }, stage: "facts" },
    selectedAssets: [{ inputId: "temuProductIdentityFiles", assetIds: ["asset_b"] }],
    attachments: []
  }, { workspaceRef: { source: "local-draft", id: "draft_asset_b" } });
  const captured = workspaceApi.captureDraft();

  assert.equal(captured.plan, null, "B capture must not retain A's plan while B assets are loading");
  assert.deepEqual(captured.items, [], "B capture must not retain A's Prompt items while B assets are loading");
  assert.equal(captured.stage, "facts", "B capture must project B's stage before awaiting its assets");
  assert.equal(harness.byId("temuPlanItems").innerHTML, "");
  assert.equal(harness.rootElement.dataset.temuStage, "facts");

  assets.resolve({ assets: [{ id: "asset_b" }] });
  await switching;
}

async function verifyActiveResultOpenFailureStaysTaskLocal() {
  const resultOpen = deferred();
  const item = promptItemFor("task_result_error");
  const plan = { ...planResultFor("task_result_error", "Result error"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness({
    openSuiteTask: () => resultOpen.promise
  });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/generation-jobs")
      ? { job: { id: "job_result_error", promptOptimizationItemId: item.id } }
      : { assets: [] }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_result_error", "Result Error A", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_result_error" }
  });

  await workspaceApi.generatePromptItem(promptCardFor(item));
  resultOpen.reject(new Error("Result GET failed"));
  await new Promise((resolve) => setImmediate(resolve));

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_result_error");
  assert.equal(snapshot.activity.openResults, false);
  assert.equal(snapshot.activity.message, "打开成片失败：Result GET failed");
  assert.equal(snapshot.activity.tone, "error");
  assert.equal(harness.byId("temuFormStatus").textContent, "打开成片失败：Result GET failed");
}

async function verifyRestoredResultOpenFailureDoesNotRetry() {
  const resultOpen = deferred();
  let openCount = 0;
  const harness = createWorkspaceBehaviorHarness({
    openSuiteTask: () => (++openCount === 1 ? resultOpen.promise : undefined)
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const detail = taskDetailFor("task_restored_error", "Restored Result A", {
    jobs: [{ id: "job_restored_error", requestedCount: 1, status: "succeeded" }]
  });
  const opening = workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: "task_restored_error" }
  });

  resultOpen.reject(new Error("Restored result GET failed"));
  await opening;
  await new Promise((resolve) => setImmediate(resolve));

  const snapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_restored_error");
  assert.equal(harness.openedDetails.length, 1, "A restored result failure must not immediately retry");
  assert.equal(snapshot.resultDetail, null, "A failed restored result detail must be cleared");
  assert.equal(snapshot.activity.openResults, false);
  assert.match(snapshot.activity.message, /Restored result GET failed$/);
  assert.equal(snapshot.activity.tone, "error");
}

async function verifySwitchedRestoredResultFailureStaysWithOriginWithoutRetry() {
  const resultOpen = deferred();
  let openCount = 0;
  const harness = createWorkspaceBehaviorHarness({
    openSuiteTask: () => (++openCount === 1 ? resultOpen.promise : undefined)
  });
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const detail = taskDetailFor("task_restored_delayed", "Restored Delayed A", {
    jobs: [{ id: "job_restored_delayed", requestedCount: 1, status: "succeeded" }]
  });
  const opening = workspaceApi.openServerTask(detail, {
    workspaceRef: { source: "server-task", id: "task_restored_delayed" }
  });
  await activateDraft(workspaceApi, "draft_restored_delayed_b", "Restored Result B");

  resultOpen.reject(new Error("Restored delayed result GET failed"));
  await opening;
  await new Promise((resolve) => setImmediate(resolve));

  const origin = workspaceApi.getWorkspaceSnapshot("server-task:task_restored_delayed");
  const active = workspaceApi.getWorkspaceSnapshot("local-draft:draft_restored_delayed_b");
  assert.equal(origin.resultDetail, null, "A delayed restored result failure must clear only the origin detail");
  assert.match(origin.activity.message, /Restored delayed result GET failed$/);
  assert.equal(active.activity.message, undefined);
  assert.equal(harness.byId("temuProductName").value, "Restored Result B");
  assert.equal(harness.byId("temuFormStatus").textContent, "");

  await workspaceApi.prepareWorkspace({ source: "server-task", id: "task_restored_delayed" });
  assert.equal(harness.openedDetails.length, 1, "Reopening the owner must not retry a failed restored detail");
}

async function verifyDelayedResultOpenFailureStaysWithOrigin() {
  const resultOpen = deferred();
  const item = promptItemFor("task_result_delayed");
  const plan = { ...planResultFor("task_result_delayed", "Delayed result"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness({
    openSuiteTask: () => resultOpen.promise
  });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/generation-jobs")
      ? { job: { id: "job_result_delayed", promptOptimizationItemId: item.id } }
      : { assets: [] }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_result_delayed", "Delayed Result A", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_result_delayed" }
  });

  await workspaceApi.generatePromptItem(promptCardFor(item));
  await activateDraft(workspaceApi, "draft_result_b", "Result Product B");
  resultOpen.reject(new Error("Delayed result GET failed"));
  await new Promise((resolve) => setImmediate(resolve));

  const origin = workspaceApi.getWorkspaceSnapshot("server-task:task_result_delayed");
  const active = workspaceApi.getWorkspaceSnapshot("local-draft:draft_result_b");
  assert.equal(origin.activity.openResults, false);
  assert.equal(origin.activity.message, "打开成片失败：Delayed result GET failed");
  assert.equal(active.activity.message, undefined);
  assert.equal(harness.byId("temuProductName").value, "Result Product B");
  assert.equal(harness.byId("temuFormStatus").textContent, "");
}

async function verifyAbortedResultOpenRemainsSilent() {
  const resultOpen = deferred();
  const item = promptItemFor("task_result_abort");
  const plan = { ...planResultFor("task_result_abort", "Aborted result"), status: "confirmed" };
  const harness = createWorkspaceBehaviorHarness({
    openSuiteTask: () => resultOpen.promise
  });
  const workspaceApi = harness.mount({
    request: async (apiPath) => apiPath.includes("/generation-jobs")
      ? { job: { id: "job_result_abort", promptOptimizationItemId: item.id } }
      : { assets: [] }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_result_abort", "Abort Result A", { plan, items: [item] }), {
    workspaceRef: { source: "server-task", id: "task_result_abort" }
  });

  await workspaceApi.generatePromptItem(promptCardFor(item));
  await activateDraft(workspaceApi, "draft_result_abort_b", "Abort Result B");
  resultOpen.reject(Object.assign(new Error("activation aborted"), { name: "AbortError" }));
  await new Promise((resolve) => setImmediate(resolve));

  const origin = workspaceApi.getWorkspaceSnapshot("server-task:task_result_abort");
  assert.equal(origin.activity.openResults, true, "An activation abort must preserve result reopening on revisit");
  assert.equal(origin.activity.tone, "success");
  assert.equal(harness.byId("temuProductName").value, "Abort Result B");
  assert.equal(harness.byId("temuFormStatus").textContent, "");
}

async function verifyInjectedRequestBehavior() {
  const harness = createWorkspaceBehaviorHarness();
  const injectedRequest = async () => ({ ok: true });
  assert.equal(typeof harness.window.FramePromptOptimizationWorkspace?.mount, "function", "Prompt workspace exposes an explicit mount API");
  const workspaceApi = harness.mount({ request: injectedRequest });
  await activateDraft(workspaceApi, "draft_injected", "Injected request product");
  await harness.window.TemuPromptOptimization.createPromptOptimizationPlan();
  assert.strictEqual(harness.window.capturedRequest, injectedRequest, "Prompt planning receives the injected authenticated request client");
}

async function verifyForeignTaskIsTrulyReadOnlyAndCopiesSafely() {
  const requests = [];
  const harness = createWorkspaceBehaviorHarness({
    canMutate: false,
    foreignAdmin: true,
    copyRequestId: "d446a16e-583e-438a-97e4-bd2518bf61b8"
  });
  const workspaceApi = harness.mount({
    request: async (apiPath, options) => {
      requests.push({ apiPath, options });
      if (apiPath.includes("/copies")) {
        return { task: { id: "task_admin_copy", ownerUserId: "user_admin" }, assets: [], created: true };
      }
      return { assets: [] };
    }
  });
  const plan = {
    ...planResultFor("task_foreign_readonly", "Foreign"),
    suiteSlots: [{ slotType: "hero", userDirection: "front" }, { slotType: "product_detail", userDirection: "detail" }]
  };
  await workspaceApi.openServerTask(taskDetailFor("task_foreign_readonly", "Foreign Product", { plan }), {
    workspaceRef: { source: "server-task", id: "task_foreign_readonly" }
  });

  assert.equal(harness.byId("temuForeignTaskNotice").hidden, false, "foreign task explains why editing is unavailable");
  assert.equal(harness.byId("temuCopyForeignTask").hidden, false);
  assert.equal(harness.byId("temuCopyForeignTask").disabled, false);
  const markupBeforeClick = harness.byId("temuSuitePositions").innerHTML;
  assert.match(markupBeforeClick, /data-suite-slot-type[^>]* disabled/);
  assert.match(markupBeforeClick, /data-suite-slot-direction[^>]* disabled/);
  assert.match(markupBeforeClick, /data-suite-slot-remove[^>]* disabled/);
  assert.equal(harness.byId("temuSuiteSlotCount").textContent, "2 个图位");
  harness.byId("temuSuitePositions").listeners.click({
    target: { closest() { throw new Error("read-only click must stop before mutation lookup"); } }
  });
  assert.equal(harness.byId("temuSuitePositions").innerHTML, markupBeforeClick, "read-only remove click cannot change slots");

  await harness.byId("temuCopyForeignTask").listeners.click();
  const copyRequest = requests.find((entry) => entry.apiPath.includes("/copies"));
  assert.equal(copyRequest.apiPath, "/api/tasks/task_foreign_readonly/copies");
  assert.equal(copyRequest.options.method, "POST");
  assert.equal(copyRequest.options.body.expectedUpdatedAt, "2026-08-19T06:00:00.000Z");
  assert.equal(copyRequest.options.body.copyRequestId, "d446a16e-583e-438a-97e4-bd2518bf61b8");
  assert.deepEqual(harness.activations, ["task_admin_copy"], "successful copy activates only the new task");
}

async function verifyCopyFailureKeepsForeignTaskVisible() {
  const harness = createWorkspaceBehaviorHarness({ canMutate: false, foreignAdmin: true });
  const conflict = Object.assign(new Error("conflict"), { status: 409, code: "SUITE_TASK_COPY_CONFLICT" });
  const workspaceApi = harness.mount({
    request: async (apiPath) => {
      if (apiPath.includes("/copies")) throw conflict;
      return { assets: [] };
    }
  });
  await workspaceApi.openServerTask(taskDetailFor("task_foreign_conflict", "Conflict Product"), {
    workspaceRef: { source: "server-task", id: "task_foreign_conflict" }
  });

  await harness.byId("temuCopyForeignTask").listeners.click();

  assert.equal(harness.activations.length, 0);
  assert.equal(harness.byId("temuForeignTaskNotice").hidden, false);
  assert.match(harness.byId("temuCopyForeignTaskStatus").textContent, /重新打开/);
  assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_foreign_conflict").task.id, "task_foreign_conflict");
}

async function verifyOwnedTaskAndDraftHideForeignNotice() {
  const behavior = { canMutate: true, foreignAdmin: false };
  const harness = createWorkspaceBehaviorHarness(behavior);
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  await workspaceApi.openServerTask(taskDetailFor("task_owned", "Owned Product"), {
    workspaceRef: { source: "server-task", id: "task_owned" }
  });
  assert.equal(harness.byId("temuForeignTaskNotice").hidden, true);

  await activateDraft(workspaceApi, "draft_owned", "Draft Product");
  assert.equal(harness.byId("temuForeignTaskNotice").hidden, true);

  behavior.canMutate = false;
  behavior.foreignAdmin = true;
  workspaceApi.openTask(taskDetailFor("task_foreign_compat", "Foreign Compatibility Product"));
  assert.equal(harness.byId("temuForeignTaskNotice").hidden, false, "compatibility task opening projects foreign read-only state");
}

async function verifyIdentityStandardInputAndConfirmation() {
  const behavior = { productCardAssets: [] };
  const harness = createWorkspaceBehaviorHarness(behavior);
  const replanRequests = [];
  const workspaceApi = harness.mount({ request: async (apiPath, options) => {
    replanRequests.push({ apiPath, options });
    if (apiPath.endsWith("/direction")) {
      return { plan: { id: "plan_history_identity", pipelineVersion: "identity_creative_v1", status: "reviewed" }, items: [] };
    }
    if (apiPath.endsWith("/generate")) {
      return {
        plan: {
          id: "plan_history_identity", pipelineVersion: "identity_creative_v1", status: "planned",
          confirmationSummary: {
            recognizedProduct: "Restored Product", identityAssetCount: 1, creativeReferenceCount: 0, plannedImageCount: 1,
            creativeDirections: ["第 1 张·主图：新方向"], lockedIdentitySummary: ["产品主体结构与比例"]
          }
        },
        items: [promptItemFor("task_history_identity", { pipelineVersion: "identity_creative_v1" })]
      };
    }
    return {};
  } });
  await activateDraft(workspaceApi, "draft_identity_standard", "");
  assert.match(harness.byId("temuPipelineModeHint").textContent, /GPT Image 2/,
    "Legacy suite mode describes the concrete GPT Image 2 model");
  harness.byId("temuPromptPipelineVersion").value = "identity_creative_v1";
  harness.byId("temuPromptPipelineVersion").listeners.change();
  assert.match(harness.byId("temuPipelineModeHint").textContent, /Nano Banana Pro/,
    "Identity suite mode describes the concrete Nano Banana Pro model");
  harness.byId("temuCreativeDirection").value = "整体更年轻大胆";
  harness.selectedAssets.set("temuProductIdentityFiles", [{ id: "asset_front" }]);
  harness.selectedAssets.set("temuCreativeReferenceFiles", [{ id: "asset_style" }]);
  const input = harness.window.TemuPromptOptimization.collectPromptOptimizationInput();
  assert.equal(JSON.stringify(input.productIdentityAssetIds), JSON.stringify(["asset_front"]));
  assert.equal(JSON.stringify(input.creativeReferenceAssetIds), JSON.stringify(["asset_style"]));
  assert.equal(input.userDirection, "整体更年轻大胆");
  assert.equal(input.pipelineVersion, "identity_creative_v1");
  assert.equal(input.productName, "", "Identity standard input does not require a typed product name");
  assert.equal(input.claims.length, 0, "Identity standard input does not require commercial claims");

  harness.window.TemuPromptOptimization.renderGenerationConfirmation({
    recognizedProduct: "FRAME <Bottle>",
    identityAssetCount: 1,
    creativeReferenceCount: 1,
    plannedImageCount: 2,
    creativeDirections: ["主图：结构留白", "细节图：材质近景"],
    lockedIdentitySummary: ["瓶身结构与比例", "Logo 外观与位置"]
  });
  const markup = harness.byId("temuGenerationConfirmationSummary").innerHTML;
  assert.match(markup, /生成前确认/);
  assert.match(markup, /识别了什么/);
  assert.match(markup, /锁定什么/);
  assert.match(markup, /将生成哪些不同创意/);
  assert.match(markup, /FRAME &lt;Bottle&gt;/, "Confirmation summary escapes model-provided text");
  assert.doesNotMatch(markup, /componentId|evidenceRegion|cameraElevation|negativePrompt/);

  await workspaceApi.openServerTask(taskDetailFor("task_history_legacy", "Historical Product", {
    plan: { id: "plan_history_legacy", status: "planned", suiteSlots: [{ slotInstanceId: "history_slot", slotIndex: 1, slotType: "hero" }] },
    items: [promptItemFor("task_history_legacy")]
  }));
  assert.equal(harness.byId("temuPromptPipelineVersion").value, "legacy_v5",
    "A refreshed historical plan with no pipeline version stays on the classic fallback UI");
  assert.equal(harness.byId("temuGenerationConfirmation").hidden, true,
    "Historical legacy records do not receive a fabricated identity confirmation");

  const restoredSummary = {
    recognizedProduct: "Restored Product", identityAssetCount: 1, creativeReferenceCount: 0, plannedImageCount: 1,
    creativeDirections: ["第 1 张·主图：产品结构主视觉"], lockedIdentitySummary: ["产品主体结构与比例"]
  };
  await workspaceApi.openServerTask(taskDetailFor("task_history_identity", "Identity Product", {
    plan: {
      id: "plan_history_identity", pipelineVersion: "identity_creative_v1", status: "planned",
      userDirection: "恢复时保留的创意方向", confirmationSummary: restoredSummary,
      suiteSlots: [{ slotInstanceId: "task_history_identity_slot", slotIndex: 1, slotType: "hero" }]
    },
    items: [promptItemFor("task_history_identity", { pipelineVersion: "identity_creative_v1" })]
  }));
  assert.equal(harness.byId("temuPromptPipelineVersion").value, "identity_creative_v1",
    "Refreshing an existing identity plan restores the identity standard mode");
  assert.equal(harness.byId("temuCreativeDirection").value, "恢复时保留的创意方向",
    "Refreshing an existing identity plan restores its persisted natural-language direction");
  assert.equal(harness.byId("temuGenerationConfirmation").hidden, false,
    "Refreshing a planned identity record restores its server-owned confirmation card");
  assert.equal(harness.byId("temuGenerateSuite").textContent, "确认以上内容并生成整套",
    "The fully rendered identity confirmation keeps an explicit confirmation-aware generation label");
  harness.byId("temuReplanDirection").value = "换成更克制的结构感";
  await harness.window.TemuPromptOptimization.replanIdentityCreativeDirection();
  assert.deepEqual(replanRequests.slice(-2).map((request) => request.apiPath), [
    "/api/prompt-optimizations/plan_history_identity/direction",
    "/api/prompt-optimizations/plan_history_identity/generate"
  ], "Direction revision updates and replans without calling an image-generation endpoint");
  assert.equal(replanRequests.some((request) => /generate-suite|generation-jobs|regenerate/.test(request.apiPath)), false,
    "Direction revision performs zero paid generation requests");
}

async function verifyHistoricalDraftUploadIdsMigrate() {
  const harness = createWorkspaceBehaviorHarness({ productCardAssets: [] });
  const workspaceApi = harness.mount({ request: async (apiPath) => apiPath.startsWith("/api/reference-assets") ? {
    assets: [
      { id: "legacy_product_front", type: "product_standard" },
      { id: "legacy_style", type: "reference_layout" }
    ]
  } : {} });
  await workspaceApi.restoreDraft({
    id: "draft_pre_task_8_behavior",
    workflowType: "suite",
    formState: { formValues: { temuProductName: "Historical classic" }, stage: "facts" },
    selectedAssets: [
      { inputId: "temuStandardFiles", assetIds: ["legacy_product_front"] },
      { inputId: "temuStyleReferenceFiles", assetIds: ["legacy_style"] }
    ],
    attachments: [
      { inputId: "temuStandardFiles", file: { name: "legacy-front.png" } },
      { inputId: "temuStyleReferenceFiles", file: { name: "legacy-style.png" } }
    ]
  }, { workspaceRef: { source: "local-draft", id: "draft_pre_task_8_behavior" } });
  assert.deepEqual(harness.selectedAssets.get("temuProductIdentityFiles").map((asset) => asset.id), ["legacy_product_front"]);
  assert.deepEqual(harness.selectedAssets.get("temuCreativeReferenceFiles").map((asset) => asset.id), ["legacy_style"]);
  assert.equal(JSON.stringify(workspaceApi.captureDraft().attachments.map((entry) => [entry.inputId, entry.file.name])), JSON.stringify([
    ["temuProductIdentityFiles", "legacy-front.png"],
    ["temuCreativeReferenceFiles", "legacy-style.png"]
  ]), "Historical local files remain attached to the migrated upload roles after a real workspace restore");
}

async function verifyIdentityReplanFailureRemainsRecoverable() {
  const generate = deferred();
  const generateStarted = deferred();
  const requests = [];
  const summary = {
    recognizedProduct: "Product", identityAssetCount: 1, creativeReferenceCount: 0, plannedImageCount: 1,
    creativeDirections: ["第 1 张·主图：旧方向"], lockedIdentitySummary: ["产品主体结构与比例"]
  };
  const plan = {
    id: "plan_replan_failure", taskId: "task_replan_failure", pipelineVersion: "identity_creative_v1",
    creativeRevision: 1, status: "planned", userDirection: "旧方向", confirmationSummary: summary,
    suiteSlots: [{ slotInstanceId: "task_replan_failure_slot", slotIndex: 1, slotType: "hero" }]
  };
  const item = promptItemFor("task_replan_failure", { pipelineVersion: "identity_creative_v1", creativeRevision: 1 });
  const harness = createWorkspaceBehaviorHarness({ productCardAssets: [] });
  const workspaceApi = harness.mount({ request: async (apiPath, options) => {
    requests.push({ apiPath, options });
    if (apiPath.endsWith("/direction")) {
      return {
        plan: { ...plan, creativeRevision: 2, status: "reviewed", userDirection: options.body.userDirection, confirmationSummary: null },
        items: []
      };
    }
    if (apiPath.endsWith("/generate")) {
      generateStarted.resolve();
      return generate.promise;
    }
    if (apiPath === `/api/prompt-optimizations/${plan.id}`) {
      return {
        plan: {
          ...plan,
          creativeRevision: 2,
          status: "reviewed",
          userDirection: "失败后仍可重试的新方向",
          confirmationSummary: null,
          planningFailure: { message: "创意规划暂时失败" }
        },
        items: []
      };
    }
    return {};
  } });
  await workspaceApi.openServerTask(taskDetailFor("task_replan_failure", "Identity Product", { plan, items: [item] }));
  harness.byId("temuReplanDirection").value = "失败后仍可重试的新方向";
  const first = harness.window.TemuPromptOptimization.replanIdentityCreativeDirection();
  const second = harness.window.TemuPromptOptimization.replanIdentityCreativeDirection();
  await generateStarted.promise;
  assert.equal(requests.filter((request) => request.apiPath.endsWith("/direction")).length, 1,
    "A rapid second click cannot issue a duplicate direction revision");
  assert.equal(requests.filter((request) => request.apiPath.endsWith("/generate")).length, 1,
    "A rapid second click cannot issue duplicate concept/Layout planning");
  const pendingSnapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_replan_failure");
  assert.equal(pendingSnapshot.plan.status, "reviewed");
  assert.equal(pendingSnapshot.items.length, 0, "The PATCH response removes old Prompt Items from local current state before planning completes");
  assert.equal(harness.byId("temuGenerationConfirmation").hidden, false,
    "The recoverable replan card remains visible between PATCH and planning completion");
  assert.equal(harness.byId("temuReplanDirection").disabled, true);
  assert.equal(harness.byId("temuReplanCreative").disabled, true);
  assert.equal(harness.byId("temuGenerateBar").hidden, true);

  generate.reject(new Error("创意规划暂时失败"));
  await Promise.all([first, second]);
  const failedSnapshot = workspaceApi.getWorkspaceSnapshot("server-task:task_replan_failure");
  assert.equal(failedSnapshot.items.length, 0);
  assert.equal(failedSnapshot.activity.tone, "error");
  assert.equal(harness.byId("temuGenerationConfirmation").hidden, false,
    "A planning failure leaves the direction retry controls visible instead of restoring stale prompts");
  assert.match(harness.byId("temuGenerationConfirmationSummary").innerHTML, /重新规划|尚未完成|重试/);
  assert.equal(harness.byId("temuReplanDirection").disabled, false);
  assert.equal(harness.byId("temuReplanCreative").disabled, false);
  assert.equal(harness.byId("temuPlanItems").innerHTML.includes(item.chinesePrompt), false);
  assert.equal(requests.some((request) => /generate-suite|generation-jobs|regenerate/.test(request.apiPath)), false,
    "Failed replanning still performs zero image-generation requests");

  workspaceApi.setReadOnly(true);
  assert.equal(harness.byId("temuReplanDirection").disabled, true,
    "Read-only users cannot edit a replan direction that the handler would ignore");
  assert.equal(harness.byId("temuReplanCreative").disabled, true,
    "Read-only users see the replan action disabled");
}

async function verifyIdentityReloadedReplanPreservesDirection() {
  const requests = [];
  const reviewedPlan = {
    id: "plan_replan_reload", taskId: "task_replan_reload", pipelineVersion: "identity_creative_v1",
    creativeRevision: 2, status: "reviewed", userDirection: "已保存的克制结构方向", confirmationSummary: null,
    planningFailure: { creativeRevision: 2, code: "TEMPORARY_PROMPT_FAILURE", message: "详细提示词暂时生成失败" },
    suiteSlots: [{ slotInstanceId: "task_replan_reload_slot", slotIndex: 1, slotType: "hero" }]
  };
  const harness = createWorkspaceBehaviorHarness({ productCardAssets: [] });
  const workspaceApi = harness.mount({ request: async (apiPath, options) => {
    requests.push({ apiPath, options });
    if (apiPath.endsWith("/direction")) return { plan: reviewedPlan, items: [] };
    if (apiPath.endsWith("/generate")) {
      return {
        plan: { ...reviewedPlan, status: "planned", confirmationSummary: {
          recognizedProduct: "Product", identityAssetCount: 1, creativeReferenceCount: 0,
          plannedImageCount: 1, creativeDirections: ["保留方向"], lockedIdentitySummary: ["产品主体"]
        } },
        items: [promptItemFor("task_replan_reload", { pipelineVersion: "identity_creative_v1", creativeRevision: 2 })]
      };
    }
    return { assets: [] };
  } });
  await workspaceApi.openServerTask(taskDetailFor("task_replan_reload", "Identity Product", {
    plan: reviewedPlan, items: []
  }));
  assert.equal(harness.byId("temuReplanDirection").value, "已保存的克制结构方向",
    "Reloading a recoverable identity Plan prefills the retry input from the persisted direction");
  assert.equal(harness.byId("temuReplanCreative").textContent, "重新生成详细 Prompt（不重新分析）",
    "A detailed Prompt failure exposes an explicit stage-local retry action");
  await harness.window.TemuPromptOptimization.replanIdentityCreativeDirection();
  assert.deepEqual(requests.map((request) => request.apiPath), [
    "/api/prompt-optimizations/plan_replan_reload/generate"
  ], "Retrying an unchanged failed detailed Prompt skips direction updates and product analysis");
  assert.equal(requests.some((request) => /generate-suite|generation-jobs|regenerate/.test(request.apiPath)), false);
}

async function verifyReviewedClaimsRemainSelectedWhenAnalysisIsReopened() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const plan = {
    ...planResultFor("task_reviewed_claim", "Reviewed claim"),
    claimRegistry: [{
      claimId: "claim_reviewed",
      value: "\u5df2\u6838\u9a8c\u5356\u70b9",
      status: "approved",
      copyCandidates: [{ copyId: "copy_reviewed", text: "Verified Benefit", status: "approved" }]
    }]
  };

  workspaceApi.renderPromptAnalysisReview(plan);

  const markup = harness.byId("temuClaimReview").innerHTML;
  assert.match(markup, /data-claim-verified checked/,
    "Returning to saved analysis keeps an approved claim visibly selected");
  assert.match(markup, /data-copy-id="copy_reviewed"[^>]+value="Verified Benefit"/,
    "Returning to saved analysis restores the approved English copy");
}

async function verifyPromptExecutionLogSeparatesLatestFromHistory() {
  const harness = createWorkspaceBehaviorHarness();
  const workspaceApi = harness.mount({ request: async () => ({ assets: [] }) });
  const failedStage = (id) => ({
    id, stage: "creative_planning", status: "failed", requestedModel: "planner",
    elapsedMs: 10, attempts: [], validationIssues: []
  });
  const plan = {
    promptExecutions: [
      { id: "execution_latest", kind: "planning", status: "failed", startedAt: "2026-08-26T08:00:00.000Z", stages: [failedStage("stage_latest")] },
      { id: "execution_history", kind: "analysis", status: "failed", startedAt: "2026-08-26T07:00:00.000Z", stages: [failedStage("stage_history")] }
    ]
  };

  workspaceApi.renderPromptExecutionLog(plan);

  const markup = harness.byId("temuPromptRunTimeline").innerHTML;
  assert.match(markup, /class="temu-run-current"[\s\S]*execution_latest/,
    "The newest execution is presented in a dedicated current section");
  assert.match(markup, /<details class="temu-run-history">[\s\S]*execution_history/,
    "Older executions are grouped inside one collapsed history disclosure");
  assert.doesNotMatch(markup, /data-stage-run-id="stage_history" open/,
    "A failed historical stage does not expand automatically and compete with the latest failure");
}

(async () => {
  const tests = [
    verifyDraftCapturePreservesSubmissionIdentity,
    verifyCuratedTemplatePathStaysIsolatedFromFreeformPlanning,
    verifyServerRetryBindsExistingTask,
    verifyFailedDraftPlanRetriesAnalysisInPlace,
    verifyReloadedActiveAnalysisReconcilesWithoutReentry,
    verifyStaleRecoveryResponseCannotRelockReopenedTask,
    verifyConfirmedPlanResumeSkipsPlanCreation,
    verifyNewTaskUploadRetryDoesNotFork,
    verifyEditedServerTaskForksNewAnalysis,
    verifyUnchangedCuratedServerTaskResumesWithoutFork,
    verifyReviewedPlanResumeRetriesPlanningInPlace,
    verifyActiveReviewedPlanCannotSubmitAgain,
    verifyExpiredIdentityPlanningClaimResumesThroughDirection,
    verifyReloadedPreparingTaskCannotCreateDuplicatePlan,
    verifyUncachedServerTaskLocksFormUntilDetailArrives,
    verifyReloadedCopyMeaningUsesUiOwnedLabel,
    verifyBlankRestoreAndCompleteServerTask,
    verifySameKeyNewestRenderWins,
    verifyDeferredAssetSwitchResetsSnapshotStateBeforeAwait,
    verifyActiveResultOpenFailureStaysTaskLocal,
    verifyRestoredResultOpenFailureDoesNotRetry,
    verifySwitchedRestoredResultFailureStaysWithOriginWithoutRetry,
    verifyDelayedResultOpenFailureStaysWithOrigin,
    verifyAbortedResultOpenRemainsSilent,
    verifyInjectedRequestBehavior,
    verifyForeignTaskIsTrulyReadOnlyAndCopiesSafely,
    verifyCopyFailureKeepsForeignTaskVisible,
    verifyOwnedTaskAndDraftHideForeignNotice,
    verifyIdentityStandardInputAndConfirmation,
    verifyHistoricalDraftUploadIdsMigrate,
    verifyIdentityReplanFailureRemainsRecoverable,
    verifyIdentityReloadedReplanPreservesDirection,
    verifyReviewedClaimsRemainSelectedWhenAnalysisIsReopened,
    verifyPromptExecutionLogSeparatesLatestFromHistory,
    verifyInvalidPlanningInputStaysWithOrigin,
    verifyCaptureFailurePreservesUnsavedForm,
    verifyTerminalEvictionAndTransientRetention,
    verifySessionPurgeDropsEveryPartitionAndLateCompletion,
    verifyDelayedPlanningStaysWithOrigin,
    verifyPendingPromotionStaysWithOrigin,
    verifyDelayedUploadStaysWithOrigin,
    verifyRejectedPlanningStaysWithOrigin,
    verifyRapidSwitchesKeepLatestWorkspaceVisible,
    verifyServerTaskPlanningRetrySkipsDraftPromotion,
    verifyDelayedApprovalStaysWithOrigin,
    verifyUnchangedObservationsAreSubmittedForPlanning,
    verifyEditedObservationsAreSubmittedForPlanning,
    verifyManualStyleCorrectionErrorIsActionable,
    verifyApprovalShowsLocalPendingFeedback,
    verifySuiteGenerationShowsLocalPendingFeedback,
    verifySuiteGenerationUsesSelectedAspectRatio,
    verifyCompletedSuiteClickRegeneratesEveryCurrentSlot,
    verifyGeneratedPromptsCanReturnToSavedAnalysis,
    verifyDelayedSaveStaysWithOrigin,
    verifyActivityCapturePreservesOtherPromptEdits,
    verifyGenerationInvalidatesDetailAndPersistsRegenerationState,
    verifyContractUpgradeGenerationErrorIsActionable,
    verifyDelayedVerificationStaysWithOrigin
  ];
  const failures = [];
  for (const test of tests) {
    try {
      await test();
    } catch (error) {
      failures.push(error);
      console.error(`${test.name}: ${error.stack || error.message}`);
    }
  }
  if (failures.length) throw new AggregateError(failures, `${failures.length} prompt workspace behavior cases failed`);
})()
  .then(() => console.log(JSON.stringify({ ok: true, cases: 218 }, null, 2)))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
expect(html.includes('id="temuCancelGeneration"') && html.includes("取消生成"), "Suite workspace exposes cancellation");
expect(workspace.includes("generation-cancellation") && workspace.includes("async function cancelGeneration"), "Suite cancellation calls the task endpoint");
