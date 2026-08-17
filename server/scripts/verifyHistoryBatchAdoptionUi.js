const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");

assert.match(html, /data-history-filter="all"/);
assert.match(html, /data-history-filter="suite"/);
assert.match(html, /data-history-filter="single"/);
assert.match(html, /data-history-filter="sku_image"/);
assert.doesNotMatch(html, /data-history-filter="revision"/);
assert.match(html, /data-history-adoption-filter="all"/);
assert.match(html, /data-history-adoption-filter="unadopted"/);
assert.match(html, /data-history-adoption-filter="adopted"/);
assert.match(html, /id="historyGeneratedImageCount"/);
assert.match(html, /id="historyAdoptedImageCount"/);
assert.match(html, /id="historyAdoptionRate"/);
assert.match(html, /id="historyAdoptableCount"/);
assert.match(html, /id="historyAdoptSelected"/);

const renderHistorySection = app.match(/function renderHistoryRecords\([\s\S]*?\n\}\n\nwindow\.FrameWorkspaceUi/)?.[0];
assert.ok(renderHistorySection, "History renderer source is present");
assert.match(renderHistorySection, /HistorySelection\.filterRecords/);
assert.match(renderHistorySection, /history-adoption-status is-adopted/);
assert.match(renderHistorySection, /history-adoption-status is-blocked/);
assert.match(renderHistorySection, /record\.hasEverBeenAdopted/);
assert.match(renderHistorySection, /adoptionBlockedReason/);

const adoptionHandler = app.match(/historyAdoptSelected[\s\S]*?function setSuiteFeedback/)?.[0];
assert.ok(adoptionHandler, "History adoption handler is present");
assert.match(app, /HistorySelection\.createBatchAdoptionController/);
assert.match(app, /apiRequest\("\/api\/versions\/selection"/);
assert.match(adoptionHandler, /成功采纳/);
assert.match(adoptionHandler, /renderHistory\(\)/);

assert.match(styles, /\.history-adoption-filters\s*\{[^}]*\}/);
assert.match(styles, /\.history-adoption-status\s*\{[^}]*\}/);
assert.match(styles, /#historyAdoptSelected\s*\{[^}]*\}/);

console.log(JSON.stringify({ ok: true, cases: 24 }, null, 2));
