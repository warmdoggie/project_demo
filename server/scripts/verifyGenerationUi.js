const fs = require("fs");
const path = require("path");
const lifecycle = require("../../generationLifecycle");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 3, failedCount: 0, progress: 50 }) === "已完成 3/6 · 50%",
  "Progress copy should use exact completed count"
);
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 5, failedCount: 1, progress: 100 }) === "成功 5/6 · 1 张失败",
  "Partial failure copy should not imply full success"
);
expect(lifecycle.revisionSelectionCopy(3).includes("分别生成独立新版本"), "Batch copy should explain independent versions");
expect(!lifecycle.revisionSelectionCopy(1).includes("父版本"), "Public copy must not use forbidden terminology");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
expect(!html.includes("<span>72%</span>"), "The hard-coded 72 percent must be removed");
expect(!/generated:\s*85/.test(app), "Generated tasks must not be fixed at 85 percent");

console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
