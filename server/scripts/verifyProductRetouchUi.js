const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let cases = 0;

function expect(condition, message) {
  cases += 1;
  if (!condition) throw new Error(message);
}

function verifyScriptIndexes(script, names) {
  const commands = script.split("&&").map((command) => command.trim());
  return names.map((name) => commands.indexOf(`npm run ${name}`));
}

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

expect(
  verifyScriptIndexes("npm run verify:product-retouch-compiler", [
    "verify:product-retouch-policy",
    "verify:product-retouch-compiler"
  ]).includes(-1),
  "Verify ordering detects a missing required script"
);
expect(
  verifyScriptIndexes(
    "npm run verify:product-retouch-policy-extra && npm run verify:product-retouch-compiler",
    ["verify:product-retouch-policy", "verify:product-retouch-compiler"]
  ).includes(-1),
  "Verify ordering rejects a suffixed required script"
);

for (const id of [
  "singleAssistSkill",
  "singleRetouchOptions",
  "singleRetouchTaskType",
  "singleAllowRecompose",
  "singleOrdinaryMaterial"
]) {
  expect(html.includes(`id="${id}"`), `Single retouch UI exposes #${id}`);
}

for (const value of [
  "white_background_single",
  "preserve_background_single",
  "white_background_batch",
  "commercial_retouch_general"
]) {
  expect(html.includes(`value="${value}"`), `Single retouch task selector exposes ${value}`);
}

const contractStart = "/* product-retouch-ui:start */";
const contractEnd = "/* product-retouch-ui:end */";
const start = app.indexOf(contractStart);
const end = app.indexOf(contractEnd);
expect(start >= 0 && end > start, "Single retouch behavior has an executable pure contract");
const contractSource = app.slice(start + contractStart.length, end);
const singleRetouchUi = vm.runInNewContext(`${contractSource}\nsingleRetouchUi;`);

expect(singleRetouchUi.collectRequest({ assistSkill: "" }) === null, "Ordinary mode contributes no retouch request fields");
const ordinaryBody = { productFacts: { productName: "Lip Balm" }, ...(singleRetouchUi.collectRequest({ assistSkill: "" }) || {}) };
expect(!("assistSkill" in ordinaryBody) && !("retouch" in ordinaryBody), "Ordinary request body does not send assistSkill or retouch");

const single = singleRetouchUi.collectRequest({
  assistSkill: "product-image-retouching",
  taskType: "white_background_single",
  allowRecompose: true,
  ordinaryMaterial: true,
  savedAssetIds: ["asset_saved_1", "asset_saved_1", ""]
});
expect(single.outputMode === "prompt_only", "Retouch defaults to prompt-only output");
expect(single.retouch.inputAssets.length === 1, "Retouch de-duplicates saved asset IDs");
expect(single.retouch.inputAssets[0].assetId === "asset_saved_1", "Retouch uses the explicit saved asset ID");
expect(single.retouch.inputAssets[0].role === "product_identity", "Saved product assets carry the identity role");
expect(!JSON.stringify(single).includes("fileName"), "Retouch payload never derives identity from a file name");

const blocked = singleRetouchUi.batchGate({
  assistSkill: "product-image-retouching",
  taskType: "white_background_batch",
  savedAssetIds: ["asset_saved_1"]
});
expect(blocked.blocked === true, "Batch retouch blocks fewer than two saved assets");
expect(blocked.message === "请先将多张产品图保存到素材库并逐一选择", "Batch retouch explains how to establish explicit bindings");

const batch = singleRetouchUi.collectRequest({
  assistSkill: "product-image-retouching",
  taskType: "white_background_batch",
  savedAssetIds: ["asset_saved_1", "asset_saved_2"]
});
expect(batch.retouch.assetBindings.length === 2, "Batch retouch binds every saved input asset");
expect(
  batch.retouch.assetBindings.map((binding) => binding.assetId).join(",") === "asset_saved_1,asset_saved_2",
  "Batch bindings preserve explicit asset identity"
);
expect(singleRetouchUi.batchGate({
  assistSkill: "product-image-retouching",
  taskType: "white_background_batch",
  savedAssetIds: ["asset_saved_1", "asset_saved_2"]
}).blocked === false, "Batch retouch enables prompt generation once every saved input can be bound");

const generationBlocked = singleRetouchUi.generationGate({
  assistSkill: "product-image-retouching",
  taskType: "white_background_batch"
});
expect(generationBlocked.blocked === true, "Batch retouch cannot enter the single-image generation path");
expect(
  generationBlocked.message === "批量精修暂不支持直接生图，请仅生成并导出提示词。",
  "Batch retouch explains that only prompt generation is currently supported"
);

const reviewMessage = singleRetouchUi.reviewMessage(["missing_product_identity_asset", "uncertain_packaging_text"]);
expect(reviewMessage.includes("缺少已保存的产品身份素材"), "Review reasons are translated into readable Chinese");
expect(reviewMessage.includes("需人工核对"), "Review reason feedback explicitly requires human checking");

expect(app.includes("function collectSingleRetouchRequest()"), "DOM collection exposes the requested collectSingleRetouchRequest function");
expect(app.includes("...(assist || {})"), "Prompt draft request conditionally merges the retouch payload");
expect(app.includes("const body = {"), "Prompt draft request builds the conditional body before submission");
expect(app.includes('librarySelectionForInput("singleProductFile").map((asset) => asset.id)'), "Retouch collection reads saved library asset IDs directly");
expect(app.includes("updateSingleRetouchUi"), "Retouch controls synchronize visibility and batch gating");
expect(app.includes('options.querySelectorAll("input, select").forEach'), "Retouch mode enables and disables every internal control");
expect(app.includes("singlePromptDraftPending || gate.blocked"), "Retouch state changes cannot re-enable an in-flight draft action");
const draftHandler = app.slice(app.indexOf('document.querySelector("#generateSinglePromptDraft").addEventListener'), app.indexOf('document.querySelector("#singlePrompt").addEventListener'));
expect(draftHandler.includes("resetSinglePromptReview();"), "AI retouch drafts reset the manual review gate");
expect(!draftHandler.includes('singlePromptReviewed").checked = true'), "AI retouch drafts never auto-approve the manual review checkbox");
expect(draftHandler.includes("data.reviewReasons"), "AI retouch drafts display returned review reasons");
const singleGenerationHandler = app.slice(app.indexOf("async function generateSingle()"), app.indexOf('document.querySelector("#generateSingle").addEventListener'));
expect(singleGenerationHandler.includes("singleRetouchUi.generationGate"), "Final single-image generation enforces the batch task gate");
expect(styles.includes(".single-retouch-options"), "Retouch controls have a focused visual treatment");
expect(styles.includes(".single-retouch-grid"), "Retouch controls include a responsive layout hook");

for (const text of [
  "项目内 Skill ID `product-image-retouching`，不是 Codex 全局 Skill",
  "单品白底、保留背景、多图逐张白底、通用商业精修",
  "通用商业精修的背景遵循用户要求或原图，默认保持身份锁定，并允许商业光影和质感优化",
  "RGB 255,255,255",
  "形状、结构、比例、颜色、材质、Logo、包装文字、SKU",
  "重新构图只解除位置、角度、尺寸占比",
  "多图必须使用已保存素材资产 ID 建立显式绑定",
  "缺身份图、模糊包装文字、未验证结构修复进入人工审核",
  "`prompt.md` 是业务来源材料，不是运行时配置或依赖",
  "在“AI 单张制作”中，将“生成辅助”选为“产品图精修”",
  "API 可选字段为 `assistSkill`、`outputMode` 和 `retouch`"
]) {
  expect(readme.includes(text), `README documents ${text}`);
}

const retouchScripts = {
  "verify:product-retouch-policy": "node server/scripts/verifyProductRetouchPolicy.js",
  "verify:product-retouch-compiler": "node server/scripts/verifyProductRetouchPromptCompiler.js",
  "verify:product-retouch-skill": "node server/scripts/verifyProductRetouchSkill.js",
  "verify:product-retouch-http": "node server/scripts/verifyProductRetouchHttp.js",
  "verify:product-retouch-ui": "node server/scripts/verifyProductRetouchUi.js"
};
for (const [name, command] of Object.entries(retouchScripts)) {
  expect(packageJson.scripts[name] === command, `${name} points to its exact verifier`);
}
const verifyScript = packageJson.scripts.verify;
const verifyOrder = [
  "verify:product-retouch-policy",
  "verify:product-retouch-compiler",
  "verify:product-retouch-skill",
  "verify:product-retouch-http",
  "verify:single-prompt-draft",
  "verify:product-retouch-ui"
];
const verifyIndexes = verifyScriptIndexes(verifyScript, verifyOrder);
for (const name of Object.keys(retouchScripts)) {
  expect(verifyOrder.includes(name), `verify order includes ${name}`);
}
for (let index = 0; index < verifyOrder.length; index += 1) {
  expect(verifyIndexes[index] >= 0, `verify includes ${verifyOrder[index]}`);
}
for (let index = 1; index < verifyIndexes.length; index += 1) {
  expect(
    verifyIndexes[index - 1] < verifyIndexes[index],
    `verify runs ${verifyOrder[index - 1]} before ${verifyOrder[index]}`
  );
}

console.log(JSON.stringify({ ok: true, cases }, null, 2));
