const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-http-"));
  process.env.AUTH_REQUIRED = "false";
  process.env.SESSION_SECRET = "precision-http-session-secret";
  delete process.env.AI_PROVIDER;

  const { app, ready } = require("../index");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  async function request(route, method = "GET", body) {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    const createdTask = await request("/api/tasks", "POST", {
      title: "Precision HTTP task", workflowType: "precision", imageTypes: ["main"],
      brief: { layoutRequirement: "exact", outputSize: "1500x1500" }
    });
    assert.equal(createdTask.status, 201);
    const taskId = createdTask.body.data.task.id;

    const createdItem = await request(`/api/tasks/${taskId}/precision-items`, "POST", {
      title: "Apple replacement", imageType: "main", outputSize: "1500x1500",
      productionGoal: "Replace only the apple", operationType: "object_replacement"
    });
    assert.equal(createdItem.status, 201);
    const itemId = createdItem.body.data.item.id;

    const sourceForm = new FormData();
    sourceForm.append("files", new Blob(["precision-source"], { type: "image/png" }), "source.png");
    sourceForm.append("type", "source_image");
    sourceForm.append("metadata", JSON.stringify({ precisionItemId: itemId }));
    const sourceResponse = await fetch(`${baseUrl}/api/tasks/${taskId}/assets/upload`, { method: "POST", body: sourceForm });
    const source = { status: sourceResponse.status, body: await sourceResponse.json() };
    assert.equal(source.status, 201);
    assert.equal(source.body.data.asset.metadata.precisionItemId, itemId);
    const sourceAssetId = source.body.data.asset.id;
    const sourceVersion = await request(`/api/precision-items/${itemId}/source-versions`, "POST", {
      assetId: sourceAssetId, title: "External V1"
    });
    assert.equal(sourceVersion.status, 201);

    const unsupported = await request(`/api/precision-items/${itemId}/exact-edits`, "POST", {
      sourceImageId: sourceAssetId, instruction: "只修改苹果",
      lockedElements: ["模特", "背景"], allowedChanges: ["苹果"],
      modelConfig: { provider: "gemini" }
    });
    assert.equal(unsupported.status, 409);
    assert.equal(unsupported.body.error.code, "PROVIDER_CAPABILITY_UNSUPPORTED");

    const feedback = await request(`/api/precision-items/${itemId}/performance-feedback`, "POST", {
      versionId: sourceVersion.body.data.version.id,
      clickRate: 0.021,
      conversionRate: 0.004,
      conclusion: "点击率偏低，换排版表达",
      action: "change_expression"
    });
    assert.equal(feedback.status, 201);
    assert.equal(feedback.body.data.branch.sourceItemId, itemId);

    const workspace = await request(`/api/tasks/${taskId}/precision-workspace`);
    assert.equal(workspace.status, 200);
    assert.equal(workspace.body.data.items.length, 2);
    assert.equal(workspace.body.data.feedback.length, 1);

    console.log(JSON.stringify({ ok: true, cases: 14, storageDir: process.env.STORAGE_DIR }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
