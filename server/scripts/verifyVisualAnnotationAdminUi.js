const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const state = require(path.join(projectRoot, "visualAnnotationState.js"));
const workspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));

function fakeRoot() {
  const sections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({
    dataset: { visualAnnotationSection: name },
    hidden: false
  }));
  const hosts = Object.fromEntries([
    "visualAnnotationProjectHost",
    "visualAnnotationImportHost",
    "visualAnnotationPrefillHost",
    "visualAnnotationAdjudicationHost"
  ].map((id) => [id, { id, innerHTML: "" }]));
  return {
    hosts,
    querySelector(selector) {
      return selector.startsWith("#") ? hosts[selector.slice(1)] || null : null;
    },
    querySelectorAll(selector) {
      return selector === "[data-visual-annotation-section]" ? sections : [];
    }
  };
}

function image(name) {
  return { name, type: "image/png" };
}

function row(name, index) {
  return { sampleId: `sample_${index}`, imageFileName: name };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

async function verify() {
  assert.deepEqual(
    state.validateDistinctParticipants({ annotatorAId: "user-a", annotatorBId: "user-a", adjudicatorId: "user-c" }),
    { valid: false, duplicateFields: ["annotatorAId", "annotatorBId"] },
    "duplicate project participants should be identified beside every affected selector"
  );

  const matching = state.matchImageFiles(
    [row("alpha.png", 1), row("beta.png", 2), row("missing.png", 3)],
    [image("alpha.png"), image("beta.png"), image("extra.png"), image("beta.png")]
  );
  assert.deepEqual(matching.missing, ["missing.png"]);
  assert.deepEqual(matching.extra, ["extra.png"]);
  assert.deepEqual(matching.duplicates, ["beta.png"]);
  assert.equal(matching.valid, false);

  const root = fakeRoot();
  const requests = [];
  const uploads = [];
  let estimateIndex = 0;
  const users = [
    { id: "user-a", name: "A", status: "active" },
    { id: "user-b", name: "B", status: "disabled" },
    { id: "user-c", name: "C", status: "active" },
    { id: "user-d", name: "D", status: "active" }
  ];
  const controller = workspace.create({
    root,
    getCurrentUser: () => ({ id: "admin-1", role: "admin" }),
    request: async (requestPath, options = {}) => {
      requests.push({ path: requestPath, options });
      if (requestPath === "/api/auth/users") return { users };
      if (requestPath === "/api/visual-annotations/projects") {
        if (options.body.name === "Rejected") throw new Error("Participant is not active");
        return { project: { id: "project-1", name: options.body.name } };
      }
      if (requestPath.endsWith("/import-preview")) return {
        rows: Array.from({ length: 17 }, (_, index) => row(`image-${index + 1}.png`, index + 1))
      };
      if (requestPath.endsWith("/samples/activate")) return { sampleCount: 17 };
      if (requestPath.endsWith("/prefill/estimate")) return {
        estimate: {
          id: `estimate-${++estimateIndex}`, projectId: "project-1", mode: "simulation",
          model: "visual-analyzer-simulated", imageCount: 17, estimatedCalls: 14,
          assistedCount: 14, manualCount: 3, estimatedCostCny: 0
        }
      };
      if (requestPath.endsWith("/prefill/approve")) return { estimate: { id: options.body.estimateId } };
      if (requestPath.endsWith("/return")) return { draft: { status: "returned" } };
      if (/\/samples\/sample-1$/.test(requestPath)) throw new Error("refresh failed");
      return {};
    },
    upload: async (requestPath, files, fieldName) => {
      uploads.push({ path: requestPath, names: files.map((file) => file.name), fieldName });
      if (requestPath.endsWith("/import-preview")) return {
        rows: Array.from({ length: 17 }, (_, index) => row(`image-${index + 1}.png`, index + 1)),
        ...(requestPath.includes("project-errors") ? { errors: [{ message: "Bad metadata row" }] } : {})
      };
      if (files[0].name === "image-9.png" && uploads.filter((entry) => entry.names[0] === "image-9.png").length === 1) {
        throw new Error("chunk failed");
      }
      return { assets: [...files].reverse().map((file) => ({ id: `asset-${file.name}`, fileName: file.name })) };
    }
  });

  await controller.initializeAdmin();
  assert.match(root.hosts.visualAnnotationProjectHost.innerHTML, /user-a/);
  assert.doesNotMatch(root.hosts.visualAnnotationProjectHost.innerHTML, /user-b/);
  controller.setParticipant("annotatorAId", "user-a");
  controller.setParticipant("annotatorBId", "user-a");
  assert.match(root.hosts.visualAnnotationProjectHost.innerHTML, /duplicate/i);
  await assert.rejects(() => controller.createProject({ name: "Duplicate" }), /duplicate/i);
  assert.equal(requests.filter((entry) => entry.path === "/api/visual-annotations/projects").length, 0, "duplicate participants must be blocked before the server request");
  controller.setParticipant("annotatorBId", "user-c");
  controller.setParticipant("adjudicatorId", "user-d");
  await assert.rejects(() => controller.createProject({ name: "Rejected" }), /not active/i);
  assert.match(root.hosts.visualAnnotationProjectHost.innerHTML, /Participant is not active/, "server validation should render next to participant selectors");
  await controller.createProject({ name: "Pilot" });

  await controller.previewImport({ name: "samples.csv", type: "text/csv" });
  controller.selectImages(Array.from({ length: 17 }, (_, index) => image(`image-${index + 1}.png`)));
  await assert.rejects(() => controller.uploadAndActivate(), /chunk failed/);
  assert.deepEqual(uploads.slice(1).map((entry) => entry.names.length), [8, 8], "each upload request must contain at most eight images");
  assert.equal(controller.getAdminState().uploadedAssets.length, 8, "successful chunks must remain in retry state");
  await controller.uploadAndActivate();
  assert.deepEqual(uploads.slice(3).map((entry) => entry.names.length), [8, 1], "retry must send only failed and unattempted files");
  assert.equal(uploads.filter((entry) => entry.names.includes("image-1.png")).length, 1, "retry must not resend a successful chunk");
  const activation = requests.find((entry) => entry.path.endsWith("/samples/activate"));
  assert.equal(activation.options.body.rows.length, 17);
  activation.options.body.rows.forEach((binding) => {
    assert.equal(binding.referenceAssetId, `asset-${binding.row.imageFileName}`, "assets must align by filename, not response order");
  });

  controller.selectProject("project-errors");
  await controller.previewImport({ name: "errors.csv" });
  controller.selectImages(Array.from({ length: 17 }, (_, index) => image(`image-${index + 1}.png`)));
  await assert.rejects(() => controller.uploadAndActivate(), /preview has errors/i);
  assert.equal(requests.filter((entry) => entry.path.endsWith("/samples/activate")).length, 1, "matching errors must block activation");

  controller.selectProject("project-1");
  const estimate = await controller.estimatePrefill("sample-set-v1");
  assert.equal(estimate.id, "estimate-1");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /Simulation/);
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /¥0\.00/);
  assert.doesNotMatch(root.hosts.visualAnnotationPrefillHost.innerHTML, /<select/i, "live mode must not be selectable");
  controller.setSampleSet("sample-set-v2");
  await assert.rejects(() => controller.approvePrefill("estimate-1"), /latest estimate/i);
  await controller.estimatePrefill("sample-set-v2");
  await assert.rejects(() => controller.approvePrefill("estimate-1"), /latest estimate/i, "a replacement estimate must invalidate the prior ID");
  await controller.approvePrefill("estimate-2");
  await assert.rejects(() => controller.approvePrefill("estimate-2"), /already approved/i);
  assert.equal(requests.filter((entry) => entry.path.endsWith("/prefill/approve")).length, 1, "approval must post the latest estimate once");
  await controller.estimatePrefill("sample-set-v2");
  controller.selectProject("project-2");
  await assert.rejects(() => controller.approvePrefill("estimate-3"), /latest estimate/i, "a project change must invalidate its estimate ID");

  await assert.rejects(
    () => controller.returnForRework({ projectId: "project-1", sampleId: "sample-1", submissionId: "submission-1", reason: " " }),
    /reason is required/i
  );
  await assert.rejects(
    () => controller.returnForRework({
      projectId: "project-1", sampleId: "sample-1", submissionId: "submission-1", reason: "Fix evidence",
      refresh: async () => { throw new Error("refresh failed"); }
    }),
    /refresh failed/
  );
  await assert.rejects(
    () => controller.returnForRework({
      projectId: "project-1", sampleId: "sample-1", submissionId: "submission-1", reason: "Fix evidence",
      refresh: async () => { throw new Error("refresh failed"); }
    }),
    /refresh failed/
  );
  assert.equal(requests.filter((entry) => entry.path.endsWith("/return")).length, 1, "refresh retry must not repeat a committed return mutation");

  const stalePreviewA = deferred();
  const stalePreviewB = deferred();
  const staleChunk = deferred();
  const raceRequests = [];
  let referenceUploads = 0;
  const raceController = workspace.create({
    root: fakeRoot(),
    getCurrentUser: () => ({ id: "operator-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      raceRequests.push({ path: requestPath, options });
      if (requestPath.endsWith("/samples/activate")) return { sampleCount: 1 };
      return {};
    },
    upload: async (requestPath) => {
      if (requestPath.endsWith("/import-preview")) {
        return requestPath.includes("project-a") ? stalePreviewA.promise : stalePreviewB.promise;
      }
      referenceUploads += 1;
      return staleChunk.promise;
    }
  });
  raceController.selectProject("project-a");
  const previewA = raceController.previewImport({ name: "a.csv" });
  raceController.selectProject("project-b");
  const previewB = raceController.previewImport({ name: "b.csv" });
  stalePreviewB.resolve({ rows: [row("b.png", 1)] });
  await previewB;
  stalePreviewA.resolve({ rows: [row("a.png", 1)] });
  await assert.rejects(() => previewA, /context changed/i);
  assert.equal(raceController.getAdminState().previewRows[0].imageFileName, "b.png", "a stale preview must not replace the current project's rows");

  raceController.selectImages([image("b.png")]);
  const firstUpload = raceController.uploadAndActivate();
  const secondUpload = raceController.uploadAndActivate();
  assert.equal(referenceUploads, 1, "concurrent activation attempts must share one upload operation");
  raceController.selectProject("project-c");
  staleChunk.resolve({ assets: [{ id: "asset-b", fileName: "b.png" }] });
  await assert.rejects(() => firstUpload, /context changed/i);
  await assert.rejects(() => secondUpload, /context changed/i);
  assert.equal(raceRequests.filter((entry) => entry.path.endsWith("/samples/activate")).length, 0, "a project switch during upload must block stale activation");

  const approval = deferred();
  const approvalController = workspace.create({
    root: fakeRoot(),
    getCurrentUser: () => ({ id: "operator-1", role: "operator" }),
    request: async (requestPath) => {
      if (requestPath.endsWith("/prefill/estimate")) return {
        estimate: { id: "race-estimate", mode: "simulation", imageCount: 1, estimatedCalls: 1, assistedCount: 1, manualCount: 0, model: "simulation" }
      };
      if (requestPath.endsWith("/prefill/approve")) return approval.promise;
      return {};
    }
  });
  approvalController.selectProject("project-a");
  await approvalController.estimatePrefill("sample-set-a");
  const pendingApproval = approvalController.approvePrefill("race-estimate");
  approvalController.selectProject("project-b");
  approval.resolve({ estimate: { id: "race-estimate" } });
  await pendingApproval;
  assert.equal(approvalController.getAdminState().approvalAccepted, false, "a stale approval response must not mark the new project context approved");

  assert.equal(
    packageJson.scripts["verify:visual-annotation-admin-ui"],
    "node server/scripts/verifyVisualAnnotationAdminUi.js",
    "package.json should register the focused administrator verifier"
  );

  console.log(JSON.stringify({ ok: true, providerCalls: 0, uploadChunks: uploads.length - 1 }, null, 2));
}

verify().catch((error) => {
  console.error(error);
  process.exit(1);
});
