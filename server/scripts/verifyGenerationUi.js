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
expect(
  lifecycle.slotStatusCopy({ status: "waiting_recovery", upstreamTaskId: "task_1" }).includes("不会重复提交"),
  "Recovery copy should reassure the user about duplicate billing"
);
expect(
  lifecycle.slotStatusCopy({ status: "failed", failureCategory: "proxy_unavailable" }).includes("代理未启动"),
  "Proxy failures should be actionable"
);
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 2, failedCount: 4, terminalCount: 6, progress: 100 }).includes("仍缺少 4 张"),
  "Terminal partial failure should state the missing count"
);
expect(lifecycle.revisionSelectionCopy(3).includes("分别生成独立新版本"), "Batch copy should explain independent versions");
expect(!lifecycle.revisionSelectionCopy(1).includes("父版本"), "Public copy must not use forbidden terminology");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
expect(html.includes('id="suiteCandidateCount"'), "Suite inspector should offer a candidate-count selector");
expect(/id="suiteCandidateCount"[\s\S]*?<option value="6"[^>]*>6/.test(html), "Candidate-count selector should include a six-candidate option");
expect(app.includes("suiteCandidateCount"), "Suite submission should read the selected candidate count");
expect(!app.includes("requestedCount: 6,"), "Suite submission should not hard-code six candidates");
expect(styles.includes(".assistant-message"), "Assistant status card should have an explicit visual treatment");
expect(styles.includes("border-radius: var(--control-radius)"), "Assistant status card should use the rounded control language");
expect(!html.includes("<span>72%</span>"), "The hard-coded 72 percent must be removed");
expect(!/generated:\s*85/.test(app), "Generated tasks must not be fixed at 85 percent");
expect((html.match(/class="suite-artboard generation-slot/g) || []).length === 6, "Suite canvas should contain six pending generation slots");
expect(html.includes("data-slot-status=\"idle\""), "Generation slots should expose a truthful status state");
expect(html.includes("标记采用") || html.includes("\u6807\u8bb0\u91c7\u7528"), "Save semantics should be renamed to adopted version");
expect(app.includes("data-task-id"), "Workspace actions should carry a task ID");
expect(app.includes("async function openTask(taskId)"), "Workspace should open a specific persisted task");
expect(app.includes("GenerationLifecycle.pollJob"), "Generation should poll persisted job state");
expect(app.includes("suiteOpenToken"), "Suite polling should ignore stale task updates");
expect(app.includes("openToken !== suiteOpenToken"), "Suite polling should guard against cross-task rerenders");
expect(app.includes("suiteGenerated = detail.versions.length > 0;"), "Partially generated suite images should become previewable before the job finishes");
expect(app.includes("/api/revision-batches"), "AI repair should use persisted revision batches");
expect(app.includes("/selection"), "Adopted versions should be persisted through the API");
expect(app.includes("selectedSuiteImages"), "Suite repair should support selecting multiple images");
expect(app.includes("slot-select"), "Suite cards should expose a separate selection control");
expect(html.includes("slot-preview"), "Suite cards should keep preview separate from selection");
expect(app.includes("imageLightboxScale"), "Image preview should support zoom state");
expect(app.includes("currentSingleGeneration = { task, job: latestJob, versions, assets }"), "Reopened single tasks should restore their editable persisted version");
expect(!html.includes("前端交互演示 · 暂未调用真实模型"), "Suite page should not claim the real task flow is only a front-end demo");
expect(!html.includes("在线 · 前端模拟"), "AI assistant should not claim revisions are simulated");
expect(!app.includes('button.textContent = isSaved ? "已保存" : "保存"'), "Adoption control should not revert to save terminology");
expect(app.includes("data-task-description-toggle"), "Root workspace should expose a task-description toggle");
expect(app.includes("task-description"), "Root workspace should mark task descriptions");
expect(app.includes("is-expanded"), "Root workspace should toggle expanded task descriptions");
expect(styles.includes("-webkit-line-clamp: 3"), "Root styles should clamp task descriptions to three lines");
expect(styles.includes(".task-row.is-expanded .task-description"), "Root styles should release the description clamp when expanded");

console.log(JSON.stringify({ ok: true, cases: 29 }, null, 2));
