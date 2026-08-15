const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");

assert.match(html, /id="workspaceGeneratedImageCount"/);
assert.match(html, /id="workspaceCurrentAdoptedCount"/);
assert.match(html, /id="workspaceCumulativeAdoptionCount"/);
assert.match(app, /apiRequest\("\/api\/metrics\/generation-adoption"/);
assert.match(app, /metrics\.generatedImageCount/);
assert.match(app, /metrics\.currentAdoptedCount/);
assert.match(app, /metrics\.cumulativeAdoptionCount/);
assert.doesNotMatch(app, /const generatedCount = history\.length/);
assert.match(css, /\.stats-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);

console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
