const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");

assert.match(html, /id="historyDeleteSelected"[^>]*disabled/);
assert.match(html, /永久删除选中图片/);
assert.match(app, /HistorySelection\.createBatchDeletionController/);
assert.match(app, /apiRequest\("\/api\/versions",\s*\{\s*method:\s*"DELETE"/);
assert.match(app, /OSS/);
assert.match(app, /数据库/);
assert.match(app, /historyDeletionController\.remove\(\)/);
assert.match(app, /await renderHistory\(\)/);
assert.match(styles, /#historyDeleteSelected/);

console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
