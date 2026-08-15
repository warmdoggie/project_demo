const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const { createWorkspaceRefreshCoordinator } = require(path.join(root, "workspaceRefreshCoordinator"));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createFixture() {
  let identityKey = "user-a:designer";
  const dom = {
    generatedImageCount: "9",
    currentAdoptedCount: "8",
    cumulativeAdoptionCount: "7",
    message: ""
  };
  const resetMetrics = () => {
    dom.generatedImageCount = "0";
    dom.currentAdoptedCount = "0";
    dom.cumulativeAdoptionCount = "0";
  };
  const renderMetrics = (metrics) => {
    dom.generatedImageCount = String(metrics.generatedImageCount);
    dom.currentAdoptedCount = String(metrics.currentAdoptedCount);
    dom.cumulativeAdoptionCount = String(metrics.cumulativeAdoptionCount);
  };
  const coordinator = createWorkspaceRefreshCoordinator({
    getIdentityKey: () => identityKey,
    resetMetrics
  });
  return {
    coordinator,
    dom,
    renderMetrics,
    changeIdentityWithoutInvalidation(nextIdentityKey) {
      identityKey = nextIdentityKey;
    }
  };
}

assert.match(html, /id="workspaceGeneratedImageCount"/);
assert.match(html, /id="workspaceCurrentAdoptedCount"/);
assert.match(html, /id="workspaceCumulativeAdoptionCount"/);
assert.match(html, /<script src="workspaceRefreshCoordinator\.js"><\/script>/);
assert.match(app, /apiRequest\("\/api\/metrics\/generation-adoption"/);
assert.match(app, /metrics\.generatedImageCount/);
assert.match(app, /metrics\.currentAdoptedCount/);
assert.match(app, /metrics\.cumulativeAdoptionCount/);
assert.doesNotMatch(app, /const generatedCount = history\.length/);
const renderWorkspaceSource = app.match(/async function renderWorkspace\(\)\s*\{[\s\S]*?\n\}\n\nfunction latestVersionForWorkflow/)?.[0];
assert.ok(renderWorkspaceSource, "renderWorkspace function source is present");
assert.doesNotMatch(renderWorkspaceSource, /loadBackendHistoryRecords/);
assert.match(css, /\.stats-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);

async function main() {
  {
    const fixture = createFixture();
    const pending = deferred();
    const refresh = fixture.coordinator.run({
      load: () => pending.promise,
      onSuccess: fixture.renderMetrics,
      onFailure: (error) => { fixture.dom.message = error.message; }
    });
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.currentAdoptedCount, fixture.dom.cumulativeAdoptionCount],
      ["0", "0", "0"]
    );
    fixture.changeIdentityWithoutInvalidation("user-b:operator");
    pending.resolve({ generatedImageCount: 10, currentAdoptedCount: 4, cumulativeAdoptionCount: 6 });
    assert.equal((await refresh).status, "stale");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.currentAdoptedCount, fixture.dom.cumulativeAdoptionCount],
      ["0", "0", "0"]
    );
  }

  {
    const fixture = createFixture();
    const pending = deferred();
    const refresh = fixture.coordinator.run({
      load: () => pending.promise,
      onSuccess: fixture.renderMetrics,
      onFailure: (error) => { fixture.dom.message = error.message; }
    });
    fixture.dom.generatedImageCount = "9";
    fixture.dom.currentAdoptedCount = "8";
    fixture.dom.cumulativeAdoptionCount = "7";
    pending.reject(new Error("Unauthorized"));
    assert.equal((await refresh).status, "failed");
    assert.equal(fixture.dom.message, "Unauthorized");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.currentAdoptedCount, fixture.dom.cumulativeAdoptionCount],
      ["0", "0", "0"]
    );
  }

  {
    const fixture = createFixture();
    const older = deferred();
    const newer = deferred();
    const olderRefresh = fixture.coordinator.run({
      load: () => older.promise,
      onSuccess: fixture.renderMetrics,
      onFailure: () => {}
    });
    const newerRefresh = fixture.coordinator.run({
      load: () => newer.promise,
      onSuccess: fixture.renderMetrics,
      onFailure: () => {}
    });
    newer.resolve({ generatedImageCount: 20, currentAdoptedCount: 5, cumulativeAdoptionCount: 8 });
    assert.equal((await newerRefresh).status, "applied");
    older.resolve({ generatedImageCount: 99, currentAdoptedCount: 99, cumulativeAdoptionCount: 99 });
    assert.equal((await olderRefresh).status, "stale");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.currentAdoptedCount, fixture.dom.cumulativeAdoptionCount],
      ["20", "5", "8"]
    );
  }

  console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
