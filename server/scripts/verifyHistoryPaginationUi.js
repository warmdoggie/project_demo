const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const pagination = require("../../historyPagination");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const serverIndex = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");

assert.deepEqual(
  pagination.normalize({ page: 3, pageSize: 50, totalItems: 126, totalPages: 3 }),
  { page: 3, pageSize: 50, totalItems: 126, totalPages: 3 }
);
assert.deepEqual(
  pagination.normalize({ page: -2, pageSize: 0, totalItems: -1, totalPages: -4 }),
  { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 }
);
assert.deepEqual(pagination.pageTokens(1, 10), [1, 2, 3, "ellipsis", 10]);
assert.deepEqual(pagination.pageTokens(5, 10), [1, "ellipsis", 4, 5, 6, "ellipsis", 10]);
assert.deepEqual(pagination.pageTokens(10, 10), [1, "ellipsis", 8, 9, 10]);
assert.deepEqual(pagination.pageTokens(1, 1), [1]);
assert.deepEqual(pagination.pageTokens(1, 0), []);
assert.deepEqual(pagination.controlState({ page: 1, totalPages: 3 }), {
  previousDisabled: true,
  nextDisabled: false,
  pageDisabled: false
});
assert.deepEqual(pagination.controlState({ page: 3, totalPages: 3 }), {
  previousDisabled: false,
  nextDisabled: true,
  pageDisabled: false
});
assert.deepEqual(pagination.controlState({ page: 2, totalPages: 3 }, true), {
  previousDisabled: true,
  nextDisabled: true,
  pageDisabled: true
});
assert.equal(
  pagination.buildSearchParams({ page: 3, pageSize: 50, workflow: "suite", adoption: "adopted" }).toString(),
  "page=3&pageSize=50&workflowType=suite&adoption=adopted"
);
assert.equal(
  pagination.buildSearchParams({ page: 1, pageSize: 50, workflow: "all", adoption: "all" }).toString(),
  "page=1&pageSize=50&adoption=all"
);

assert.match(html, /id="historyPagination"[^>]*aria-label="保存历史分页"/);
assert.equal(html.indexOf("historyPagination.js") < html.indexOf("historySelection.js"), true);
assert.match(serverIndex, /"\/historyPagination\.js"/);
assert.match(app, /HistoryPagination\.buildSearchParams/);
assert.match(app, /HistoryPagination\.pageTokens/);
assert.match(app, /aria-current="page"/);
assert.match(app, /historySelectionState\.clear\(\)/);
assert.match(app, /renderHistory\(\{ page: 1 \}\)/);
assert.match(styles, /\.history-pagination\s*\{/);

console.log(JSON.stringify({ ok: true, cases: 21 }, null, 2));
