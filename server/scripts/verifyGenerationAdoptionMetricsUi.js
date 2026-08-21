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
    adoptedImageCount: "8",
    adoptionRate: "88.9%",
    firstGenerationAdoptionRate: "77.8%",
    message: ""
  };
  const resetMetrics = () => {
    dom.generatedImageCount = "0";
    dom.adoptedImageCount = "0";
    dom.adoptionRate = "0.0%";
    dom.firstGenerationAdoptionRate = "--";
  };
  const renderMetrics = (metrics) => {
    dom.generatedImageCount = String(metrics.generatedImageCount);
    dom.adoptedImageCount = String(metrics.adoptedImageCount);
    dom.adoptionRate = `${(metrics.adoptionRate * 100).toFixed(1)}%`;
    dom.firstGenerationAdoptionRate = metrics.firstGenerationAdoptionRate == null
      ? "--" : `${(metrics.firstGenerationAdoptionRate * 100).toFixed(1)}%`;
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
assert.match(html, /id="workspaceAdoptedImageCount"/);
assert.match(html, /id="workspaceAdoptionRate"/);
assert.match(html, /id="workspaceFirstGenerationAdoptionRate"/);
assert.match(html, /<script src="workspaceRefreshCoordinator\.js"><\/script>/);
assert.match(app, /apiRequest\("\/api\/metrics\/generation-adoption"/);
assert.match(app, /metrics\.generatedImageCount/);
assert.match(app, /metrics\.adoptedImageCount/);
assert.match(app, /formatAdoptionRate\(metrics\.adoptionRate\)/);
assert.match(app, /formatOptionalRate\(metrics\.firstGenerationAdoptionRate\)/);
assert.doesNotMatch(app, /metrics\.currentAdoptedCount|metrics\.cumulativeAdoptionCount/);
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
      [fixture.dom.generatedImageCount, fixture.dom.adoptedImageCount, fixture.dom.adoptionRate, fixture.dom.firstGenerationAdoptionRate],
      ["0", "0", "0.0%", "--"]
    );
    fixture.changeIdentityWithoutInvalidation("user-b:operator");
    pending.resolve({ generatedImageCount: 10, adoptedImageCount: 4, adoptionRate: 0.4 });
    assert.equal((await refresh).status, "stale");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.adoptedImageCount, fixture.dom.adoptionRate, fixture.dom.firstGenerationAdoptionRate],
      ["0", "0", "0.0%", "--"]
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
    fixture.dom.adoptedImageCount = "8";
    fixture.dom.adoptionRate = "88.9%";
    fixture.dom.firstGenerationAdoptionRate = "77.8%";
    pending.reject(new Error("Unauthorized"));
    assert.equal((await refresh).status, "failed");
    assert.equal(fixture.dom.message, "Unauthorized");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.adoptedImageCount, fixture.dom.adoptionRate, fixture.dom.firstGenerationAdoptionRate],
      ["0", "0", "0.0%", "--"]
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
    newer.resolve({ generatedImageCount: 20, adoptedImageCount: 5, adoptionRate: 0.25, firstGenerationAdoptionRate: 0.4 });
    assert.equal((await newerRefresh).status, "applied");
    older.resolve({ generatedImageCount: 99, adoptedImageCount: 99, adoptionRate: 1 });
    assert.equal((await olderRefresh).status, "stale");
    assert.deepEqual(
      [fixture.dom.generatedImageCount, fixture.dom.adoptedImageCount, fixture.dom.adoptionRate, fixture.dom.firstGenerationAdoptionRate],
      ["20", "5", "25.0%", "40.0%"]
    );
  }

  console.log(JSON.stringify({ ok: true, cases: 17 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
