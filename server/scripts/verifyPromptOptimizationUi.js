const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const workspace = fs.readFileSync(path.join(root, "promptOptimizationWorkspace.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const slots = [
  "hero", "usage_scene", "multi_angle", "ambient_scene", "model",
  "core_selling_point", "product_detail", "comparison", "dimensions", "specification_table",
  "accessories", "craft", "sku_series", "ingredients", "usage_advice", "after_sales", "purchase_guide"
];

expect(html.includes('id="promptOptimizationView"'), "Prompt optimization workspace exists");
expect(html.includes('data-view="promptOptimization"'), "Sidebar exposes prompt optimization workspace");
for (const slot of slots) {
  expect(html.includes(`data-temu-slot-id="${slot}"`), `Slot card exists: ${slot}`);
}
expect(html.includes('id="temuMainSelectedCount"') && html.includes('id="temuDetailSelectedCount"'), "Each slot group has a selected count");
expect(html.includes('id="temuProductName"') && html.includes('id="temuStandardFiles"'), "Product identity fields exist");
expect(html.includes('id="temuStyleReferenceFiles"') && html.includes('id="temuVisualStyle"'), "Style inputs exist");
expect(html.includes('id="temuPlanItems"'), "Per-image prompt review region exists");
expect(html.includes('id="temuAgentRun"'), "Planner provenance region exists");
expect(html.includes('id="temuPromptRunLog"'), "Workspace contains prompt run log");
expect(html.includes('id="temuAnalysisReview"'), "Analysis review region exists");
expect(html.includes('id="temuProductObservations"'), "Product observations are visible");
expect(html.includes('id="temuStyleObservations"'), "Style observations are visible");
expect(workspace.includes("renderPromptAnalysisReview"), "Workspace renders analysis review");
expect(workspace.includes("collectClaimReview"), "Workspace collects explicit claim approval");
expect(workspace.includes("/analyze"), "Workspace calls analysis endpoint");
expect(workspace.includes("/review"), "Workspace calls review endpoint");
for (const functionName of [
  "collectPromptOptimizationInput", "createPromptOptimizationPlan",
  "renderPromptOptimizationItems", "renderVerificationReport"
]) {
  expect(workspace.includes(`function ${functionName}`) || workspace.includes(`async function ${functionName}`), `Workspace implements ${functionName}`);
}
expect(app.includes("promptOptimizationView"), "Root navigation registers the workspace view");
expect(styles.includes(".temu-slot-card.is-selected"), "Selected slot card has a visual state");
expect(styles.includes(".temu-verification-status"), "Verification states have explicit styling");
expect(html.includes('<script src="promptOptimizationWorkspace.js"></script>'), "Workspace script is loaded");
expect(workspace.includes("if (!saved) throw new Error"), "Plan confirmation stops when a prompt revision cannot be saved");
expect(!workspace.includes('provider: "mock"'), "Workspace must not force paid deployments back to the mock image provider");
expect(workspace.includes("report.standardAssets"), "Verification UI renders standard product references");
expect(styles.includes(".temu-verification-images"), "Standard and generated images have comparison styling");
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
expect(
  workspace.indexOf('button.dataset.generated = "true"') < workspace.indexOf("GenerationLifecycle.pollJob"),
  "A started job switches to explicit regeneration before polling can fail"
);

console.log(JSON.stringify({ ok: true, cases: 48 }, null, 2));
