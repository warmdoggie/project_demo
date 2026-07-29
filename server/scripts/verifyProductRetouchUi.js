const fs = require("node:fs");
const path = require("node:path");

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
  expect(!html.includes(`id="${id}"`), `Single-image UI does not expose #${id}`);
}

expect(!app.includes("singleRetouchUi"), "Single-image behavior has no retouch helper contract");
expect(!app.includes("collectSingleRetouchRequest"), "Single-image prompt drafts do not collect retouch fields");
expect(!app.includes("updateSingleRetouchUi"), "Single-image controls have no retouch state synchronization");
const draftHandler = app.slice(app.indexOf('document.querySelector("#generateSinglePromptDraft").addEventListener'), app.indexOf('document.querySelector("#singlePrompt").addEventListener'));
expect(!draftHandler.includes("singlePromptReviewed"), "AI prompt optimization does not recreate the removed manual review gate");
expect(!draftHandler.includes("assistSkill"), "AI prompt draft requests do not send a retouch skill");
expect(!draftHandler.includes("retouch"), "AI prompt draft requests do not send retouch options");
const singleGenerationHandler = app.slice(app.indexOf("async function generateSingle()"), app.indexOf('document.querySelector("#generateSingle").addEventListener'));
expect(!singleGenerationHandler.includes("retouch"), "Final single-image generation has no retouch gate");
expect(!styles.includes(".single-retouch-options"), "Removed retouch controls leave no dedicated styles");
expect(!styles.includes(".single-retouch-grid"), "Removed retouch layout leaves no responsive hook");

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
