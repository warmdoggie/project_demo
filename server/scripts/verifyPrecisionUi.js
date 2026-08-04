const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const workspace = fs.readFileSync(path.join(root, "precisionWorkspace.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");

expect(html.includes('id="precisionView"'), "Precision production workspace exists");
expect(html.includes('class="creator-shell precision-creator-shell"'), "Precision workspace reuses the creator shell");
expect(!html.includes("precision-process-strip"), "Precision workspace omits the redundant numbered process strip");
expect(html.includes('data-method="precision"'), "Method 03 remains available from the method picker");
expect(html.includes('data-view="precision"'), "Sidebar exposes method 03 directly");
const precisionInspector = html.slice(
  html.indexOf('<aside class="brief-inspector">', html.indexOf('id="precisionView"')),
  html.indexOf('<section class="canvas-workspace precision-workspace">')
);
const precisionWorkspaceHtml = html.slice(
  html.indexOf('<section class="canvas-workspace precision-workspace">'),
  html.indexOf('<aside class="ai-assistant precision-assistant">')
);
const precisionInputs = [
  ["precisionSourceFile", "source_image", false],
  ["precisionReplacementFile", "replacement_reference", true],
  ["precisionAngleFile", "product_angle", true],
  ["precisionLayoutFile", "layout_reference", true]
];
expect(!precisionInspector.includes("precision-upload"), "Precision inspector should not retain direct material uploads");
expect(!precisionInspector.includes('class="precision-more-assets"'), "Precision inspector should not retain the more-assets disclosure");
expect(precisionWorkspaceHtml.includes('class="precision-material-pickers"'), "Precision workspace should expose the compact material row");
expect(
  precisionWorkspaceHtml.includes('id="precisionReplacementList"') &&
    precisionWorkspaceHtml.includes('aria-live="polite"'),
  "Replacement references expose a live per-item list"
);
expect(styles.includes(".precision-replacement-list") && styles.includes(".precision-replacement-remove"), "Replacement references have scoped list and remove styles");
expect(workspace.includes("function renderReplacementReferences(assets)"), "Precision workspace renders selected replacement references");
expect(workspace.includes("function syncReplacementLibrarySelection(assets)"), "Library replacement changes synchronize resolved task assets");
expect(workspace.includes('window.FrameAssetLibrary?.remove("precisionReplacementFile", referenceAssetId)'), "Removing a replacement updates the shared selection");
expect(
  workspace.includes("state.replacementAssets = state.replacementAssets.filter") &&
    workspace.includes("state.libraryTaskAssets.delete(cacheKey)"),
  "Removing a replacement clears submission and task-asset state"
);
expect(
  workspace.includes("const selectedReferenceIds = new Set(selected.map((asset) => asset.id));") &&
    workspace.includes("!selectedReferenceIds.has(candidate.metadata?.referenceAssetId)"),
  "Remaining persisted replacement references stay visible after selection is cleared"
);
expect(
  workspace.includes('const isSharedSelection = sharedSelection.some((candidate) => candidate.id === referenceAssetId);') &&
    workspace.includes('if (isSharedSelection) window.FrameAssetLibrary?.remove("precisionReplacementFile", referenceAssetId);'),
  "Removing a persisted replacement does not clear other references from an empty shared selection"
);
for (const [inputId, role, multiple] of precisionInputs) {
  expect(!precisionInspector.includes(`id="${inputId}"`), `${inputId} should leave the precision inspector`);
  expect(precisionWorkspaceHtml.includes(`id="${inputId}"`), `${inputId} should remain in the precision workspace`);
  expect(precisionWorkspaceHtml.includes(`data-precision-role="${role}"`), `${inputId} should preserve ${role}`);
  expect(precisionWorkspaceHtml.includes(`data-reference-library-target="${inputId}"`), `${inputId} should open the asset library`);
  expect(new RegExp(`id="${inputId}"[^>]*${multiple ? "multiple[^>]*hidden" : "hidden"}`).test(precisionWorkspaceHtml), `${inputId} should preserve its selection cardinality and remain hidden`);
}
expect(html.includes('id="precisionLockedElements"') && html.includes('id="precisionAllowedChanges"'), "Exact edit constraints are visible");
expect(html.includes('id="precisionManualFile"'), "Manual delivery is supported");
for (const inputId of ["precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
  expect(html.includes(`data-reference-library-target="${inputId}"`), `${inputId} can reuse a library image`);
}
expect(!html.includes('data-reference-library-target="precisionManualFile"'), "Manual delivery remains upload-only");
expect(html.includes('<script src="precisionWorkspace.js"></script>'), "Precision workspace script is loaded");
expect(app.includes("precisionView"), "Root navigation registers method 03");
expect(app.includes('name === "precision"'), "Method 03 receives canvas mode");
expect(app.includes("PrecisionWorkspace.open"), "Opening method 03 initializes its workspace");
expect(workspace.includes("window.PrecisionWorkspace"), "Precision workspace exposes a narrow public API");
expect(workspace.includes("function precisionErrorMessage"), "Precision UI centralizes safe provider error copy");
expect(workspace.includes("区域仅为语义约束"), "Precision UI discloses guided edit limits");
expect(workspace.includes("PROVIDER_CAPABILITY_UNSUPPORTED"), "Precision UI explains unsupported model capabilities");
expect(workspace.includes("authentication") && workspace.includes("余额"), "Precision UI distinguishes authentication or credit failures");
expect(workspace.includes("validation") && workspace.includes("参数"), "Precision UI distinguishes provider validation failures");
expect(workspace.includes("refresh: refreshWorkspace") && workspace.includes("reset,"), "Precision workspace supports refresh and reset");
expect(workspace.includes("createExactEdit"), "Precision workspace submits exact edit operations");
expect(workspace.includes("precisionLibraryRoles"), "Precision library inputs map to explicit asset roles");
expect(workspace.includes("/assets/from-reference-library"), "Precision library images become task assets without re-uploading");
expect(!workspace.includes('FrameAssetLibrary.get("precisionManualFile")'), "Manual precision delivery is never read from the library");
expect(workspace.includes("registerManualVersion"), "Precision workspace registers manual delivery versions");
expect(styles.includes(".precision-creator-shell"), "Precision workspace has scoped layout styling");
expect(styles.includes(".precision-compare-stage"), "Source and current versions have comparison styling");
expect(
  styles.includes("--creator-left-column: clamp(270px, 15vw, 300px)") &&
    styles.includes("--creator-right-column: clamp(310px, 18vw, 340px)"),
  "Single and precision creators share desktop column tokens"
);
expect(
  styles.includes("grid-template-columns: var(--creator-left-column) minmax(0, 1fr) var(--creator-right-column)"),
  "Creator workspaces consume the shared three-column scale"
);
expect(
  styles.includes("grid-template-rows:auto auto auto auto") &&
    styles.includes("height:clamp(420px,58vh,620px)") &&
    !styles.includes("grid-template-rows:auto auto minmax(390px,1fr) auto"),
  "Precision comparison height is content-driven and the version rail follows it"
);
expect(/\.precision-material-pickers\s*\{[\s\S]*?grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/.test(styles), "Precision material row should use four desktop columns");
expect(/@media \(max-width:1180px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(styles), "Precision material row should collapse to two columns");
expect(/@media \(max-width:640px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:1fr/.test(styles), "Precision material row should collapse to one column");
expect(
  styles.includes("width:min(100%,520px)") && styles.includes("justify-self:center"),
  "Precision source and result frames remain equal and centered"
);
expect(!styles.includes("--precision-accent"), "Method 03 does not introduce a separate visual theme");
expect(html.includes('<option value="custom">自定义框选</option>'), "Precision region supports custom selection");
expect(html.includes('id="precisionSelectionHint"'), "Current-result canvas explains drag selection");
expect(
  html.indexOf('<script src="precisionRegionSelection.js"></script>') < html.indexOf('<script src="precisionWorkspace.js"></script>'),
  "Precision region geometry loads before the workspace"
);
expect(workspace.includes('addEventListener("pointerdown"'), "Current-result canvas starts pointer selection");
expect(workspace.includes("setPointerCapture"), "Pointer selection remains active outside the initial point");
expect(workspace.includes("editRegion: state.editRegion"), "Rendered and submitted regions share state");
expect(styles.includes(".precision-selection-hint"), "Custom selection hint has scoped styling");
expect(!html.includes('id="precisionTitle"'), "Precision item name is generated internally");
expect(!html.includes('id="precisionImageType"'), "Precision image type is not a user-facing choice");
expect(!html.includes('id="precisionOutputSize"'), "Precision delivery size is not user editable");
expect(html.includes('id="precisionDeliverySize">随原稿</strong>'), "Precision delivery defaults to the source image");
expect(
  html.indexOf('<script src="precisionSourceMetadata.js"></script>') < html.indexOf('<script src="precisionWorkspace.js"></script>'),
  "Precision source metadata loads before the workspace"
);
const briefSection = workspace.slice(workspace.indexOf("function brief()"), workspace.indexOf("async function ensureWorkspace()"));
expect(briefSection.includes("PrecisionSourceMetadata.automaticBrief"), "Precision brief derives internal fields from source metadata");
const registerSourceSection = workspace.slice(workspace.indexOf("async function registerSource"), workspace.indexOf("async function registerReferences"));
const localPreviewCall = registerSourceSection.indexOf("showLocalSourcePreview(file)");
const firstRegistrationAwait = registerSourceSection.indexOf("await ");
expect(
  localPreviewCall >= 0 && firstRegistrationAwait >= 0 && localPreviewCall < firstRegistrationAwait,
  "Local source preview is visible before registration performs network work"
);
expect(
  workspace.includes("let localSourcePreviewUrl = null") &&
    workspace.includes("URL.revokeObjectURL(localSourcePreviewUrl)"),
  "Precision source preview owns and revokes one local object URL"
);
expect(
  registerSourceSection.includes('precisionCanvasStatus").textContent = "本地预览 · 正在登记"') &&
    registerSourceSection.includes('precisionCanvasStatus").textContent = "登记失败 · 尚未保存"'),
  "Source registration exposes pending and failed states"
);
expect(
  registerSourceSection.includes('precisionRunEdit").disabled = true') &&
    registerSourceSection.includes('precisionRunEdit").disabled = false'),
  "Strict editing remains gated until source registration succeeds"
);
expect(
  !workspace.includes("precisionItemStrip") && !workspace.includes("precisionAddItem"),
  "Removed precision item navigation has no JavaScript references"
);
expect(
  registerSourceSection.indexOf("updateSourceDimensions(file)") < registerSourceSection.indexOf("uploadRoleFiles(input)"),
  "Local source dimensions are read before workspace creation"
);
expect(workspace.includes("updateSourceDimensions(assets[0])"), "Library source selection updates the delivery summary");
const openSection = workspace.slice(workspace.indexOf("async function open("), workspace.indexOf("function reset()"));
expect(!openSection.includes("await ensureWorkspace()"), "Opening precision waits for a source before creating the workspace");

expect(
  !html.includes("Prompt 使用中文，图片广告文案使用英文。包装、Logo、色号与标签文字进入不可改写的保真检查。"),
  "TEMU workspace removes the redundant Prompt and fidelity explanation"
);
expect(
  !html.includes("严格执行需求 · 指定素材替换 · 人工审美把关"),
  "Precision workspace removes the redundant subtitle"
);
expect(
  !html.includes('id="precisionItemStrip"') && !html.includes('id="precisionAddItem"'),
  "Precision workspace removes the item strip and add-item capability"
);
expect(!styles.includes(".precision-item-strip"), "Deleted precision item strip leaves no dead CSS");
expect(styles.includes(".precision-version-rail button"), "Precision version rail styling remains available");

const librarySubscription = workspace.slice(
  workspace.indexOf("window.FrameAssetLibrary?.subscribe"),
  workspace.indexOf("renderRegion();", workspace.indexOf("window.FrameAssetLibrary?.subscribe"))
);
for (const [inputId, labelId] of [
  ["precisionSourceFile", "precisionSourceLabel"],
  ["precisionReplacementFile", "precisionReplacementLabel"],
  ["precisionAngleFile", "precisionAngleLabel"],
  ["precisionLayoutFile", "precisionLayoutLabel"]
]) {
  expect(librarySubscription.includes(`inputId === "${inputId}"`), `${inputId} should have a summary branch`);
  expect(librarySubscription.includes(`"${labelId}"`), `${inputId} should update ${labelId}`);
}

console.log(JSON.stringify({ ok: true, cases: 82 }, null, 2));
