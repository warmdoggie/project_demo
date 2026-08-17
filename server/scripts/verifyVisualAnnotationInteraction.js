const assert = require("node:assert/strict");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const state = require(path.join(projectRoot, "visualAnnotationState.js"));
const workspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));

function staleError() {
  return Object.assign(new Error("The visual annotation draft has a newer revision"), {
    status: 409,
    code: "VISUAL_ANNOTATION_DRAFT_STALE",
    details: { currentRevision: 5 }
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function cloneBody(value) {
  return JSON.parse(JSON.stringify(value));
}

const enumField = {
  fieldId: "D01.F001", domainId: "D01", nameZh: "主体类型", dataType: "enum", allowedValues: ["product", "person"], constraintStrength: "hard", errorSeverity: "major"
};
const numberField = {
  fieldId: "D02.F002", domainId: "D02", nameZh: "占比", dataType: "number", allowedValues: ["0_to_1"], constraintStrength: "soft", errorSeverity: "minor"
};
const arrayField = {
  fieldId: "D03.F003", domainId: "D03", nameZh: "元素", dataType: "array", allowedValues: ["copy", "prop"], constraintStrength: "soft", errorSeverity: "minor"
};
const stringField = {
  fieldId: "D04.F004", domainId: "D04", nameZh: "描述", dataType: "string", allowedValues: ["free_text"], constraintStrength: "soft", errorSeverity: "minor"
};
const fields = [enumField, numberField, arrayField, stringField];
const value = (fieldId, stateValue = "unknown", observedValue = null) => ({
  fieldId, state: stateValue, value: observedValue, confidence: 0.7, evidenceRegions: [], note: ""
});
const initialDraft = {
  revision: 0,
  status: "draft",
  openDescription: "Initial description",
  values: fields.map((field) => value(field.fieldId)),
  confirmedFieldIds: [],
  prefillValues: [value(enumField.fieldId, "observed", "product"), ...fields.slice(1).map((field) => value(field.fieldId))]
};

function workbenchRoot() {
  const sections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({ dataset: { visualAnnotationSection: name }, hidden: false }));
  const annotationImage = {
    hidden: true,
    srcWriteCount: 0,
    _src: "",
    get src() { return this._src; },
    set src(value) { this._src = value; this.srcWriteCount += 1; }
  };
  const importStatus = { innerHTML: "" };
  let importMarkup = "";
  const importHost = {
    writeCount: 0,
    get innerHTML() { return importMarkup; },
    set innerHTML(value) { importMarkup = value; this.writeCount += 1; },
    querySelector(selector) { return selector === "[data-visual-import-status]" ? importStatus : null; }
  };
  const elements = new Map([
    ["#visualAnnotationProjectHost", { innerHTML: "" }],
    ["#visualAnnotationImportHost", importHost],
    ["#visualAnnotationPrefillHost", { innerHTML: "" }],
    ["#visualAnnotationAdjudicationHost", { innerHTML: "" }],
    [".visual-annotation-domain-accordion", { innerHTML: "" }],
    [".visual-annotation-evidence-overlay", { innerHTML: "" }],
    ["#visualAnnotationImage", annotationImage],
    [".visual-annotation-image-placeholder", { hidden: false, textContent: "" }],
    ["#visualAnnotationAutosaveStatus", { textContent: "" }],
    [".visual-annotation-evidence-stage figcaption", { innerHTML: "" }],
    [".visual-annotation-progress", { innerHTML: "" }]
  ]);
  const scroll = { visibleAtScroll: false };
  const listeners = new Map();
  return {
    elements,
    importStatus,
    scroll,
    addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) || []), listener]); },
    dispatch(type, target) { (listeners.get(type) || []).forEach((listener) => listener({ target })); },
    querySelector(selector) {
      if (selector === '[data-annotation-field="D02.F002"]') return {
        scrollIntoView() { scroll.visibleAtScroll = elements.get(".visual-annotation-domain-accordion").innerHTML.includes('data-annotation-domain="D02" aria-expanded="true"'); }
      };
      return elements.get(selector) || null;
    },
    querySelectorAll(selector) { return selector === "[data-visual-annotation-section]" ? sections : []; }
  };
}

async function verify() {
  assert.deepEqual(
    state.normalizeEvidenceRectangle({ x: -20, y: 10 }, { x: 140, y: 130 }, { left: 0, top: 0, width: 100, height: 100 }),
    { x: 0, y: 0.1, width: 1, height: 0.9 },
    "evidence drags must be clamped and normalized to the displayed image"
  );
  assert.equal(state.fieldControlType(enumField), "select");
  assert.equal(state.fieldControlType(numberField), "number");
  assert.equal(state.fieldControlType(stringField), "text");
  assert.equal(state.fieldControlType(arrayField), "checkboxes");

  const importRoot = workbenchRoot();
  const importPreview = deferred();
  const importController = workspace.create({
    root: importRoot,
    getCurrentUser: () => ({ id: "admin-import", role: "admin" }),
    request: async () => ({}),
    upload: async (requestPath, files, fieldName) => {
      assert.equal(requestPath, "/api/visual-annotations/projects/project-import/import-preview");
      assert.deepEqual(files.map((file) => file.name), ["pilot-import-ready.xlsx"]);
      assert.equal(fieldName, "metadata");
      return importPreview.promise;
    }
  });
  importController.selectProject("project-import");
  const importHost = importRoot.elements.get("#visualAnnotationImportHost");
  const importWritesBeforeSelection = importHost.writeCount;
  const pendingImportPreview = importController.previewImport({ name: "pilot-import-ready.xlsx" });
  assert.equal(importHost.writeCount, importWritesBeforeSelection, "starting metadata preview must not replace the selected native file input");
  assert.match(importRoot.importStatus.innerHTML, /pilot-import-ready\.xlsx/, "metadata preview must retain the selected filename");
  assert.match(importRoot.importStatus.innerHTML, /Reading metadata/, "metadata preview must expose an in-progress state");
  importPreview.resolve({ rows: [{ sampleId: "sample_001", imageFileName: "sample_001.jpg" }] });
  await pendingImportPreview;
  assert.match(importRoot.importStatus.innerHTML, /Preview rows: 1/, "metadata preview must render the parsed row count without replacing file inputs");

  const approvedAdminRoot = workbenchRoot();
  const approvedProject = {
    id: "approved-project",
    name: "Approved pilot",
    status: "prepared",
    activePrefillBatchId: "prefill-batch-1",
    roles: { annotatorAId: "annotator-a", annotatorBId: "annotator-b", adjudicatorId: "adjudicator-1" }
  };
  const approvedAdminController = workspace.create({
    root: approvedAdminRoot,
    getCurrentUser: () => ({ id: "admin-1", role: "admin" }),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [
        { id: "annotator-a", name: "Annotator A", email: "annotator-a@frame.local", status: "active" },
        { id: "annotator-b", name: "Annotator B", email: "annotator-b@frame.local", status: "active" },
        { id: "adjudicator-1", name: "Adjudicator", email: "adjudicator@frame.local", status: "active" }
      ] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [approvedProject] };
      if (requestPath.endsWith("/metrics")) return { metrics: null };
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await approvedAdminController.activate();
  await approvedAdminController.openAdminProject(approvedProject.id);
  const approvedProjectMarkup = approvedAdminRoot.elements.get("#visualAnnotationProjectHost").innerHTML;
  assert.match(approvedProjectMarkup, /Simulation approved/, "approved project management must explain why it remains on the progress screen");
  assert.match(approvedProjectMarkup, /annotator-a@frame\.local/, "approved project management must identify the assigned Annotator A account");
  assert.match(approvedProjectMarkup, /annotator-b@frame\.local/, "approved project management must identify the assigned Annotator B account");

  const requests = [];
  let draftPatches = 0;
  const controller = workspace.create({
    getCurrentUser: () => ({ id: "annotator-a", role: "operator" }),
    request: async (requestPath, options = {}) => {
      requests.push({ requestPath, options });
      if (requestPath.endsWith("/projects")) return { projects: [] };
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }, { id: "sample-2", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return {
        sample: { id: "sample-1", sampleId: "source-1" },
        annotationInput: { imageUrl: "/image-1", applicableFields: fields },
        draft: initialDraft
      };
      if (/\/samples\/sample-2$/.test(requestPath)) return {
        sample: { id: "sample-2", sampleId: "source-2" },
        annotationInput: { imageUrl: "/image-2", applicableFields: fields },
        draft: { ...initialDraft, openDescription: "Second description" }
      };
      if (requestPath.endsWith("/draft")) {
        draftPatches += 1;
        if (draftPatches === 1) throw staleError();
        return { draft: { ...initialDraft, revision: 6, values: options.body.values, openDescription: options.body.openDescription, confirmedFieldIds: options.body.confirmedFieldIds } };
      }
      if (requestPath.endsWith("/submit")) return { submission: { id: "submission-1" } };
      if (requestPath.endsWith("/adjudications")) return { adjudications: ["left", "right", "canonical"].map((id) => ({
        id,
        revision: 0,
        imageUrl: "/adjudication-image",
        sampleId: "source-1",
        fieldId: enumField.fieldId,
        leftAnnotationDigest: "a".repeat(64),
        rightAnnotationDigest: "b".repeat(64),
        left: { ...value(enumField.fieldId, "observed", "product"), note: "A", confidence: 0.8 },
        right: { ...value(enumField.fieldId, "observed", "person"), note: "B", confidence: 0.6 }
      })) };
      if (/\/adjudications\/(left|right|canonical)$/.test(requestPath)) {
        assert.equal(options.body.expectedRevision, 0);
        return { adjudication: { id: requestPath.split("/").pop(), revision: 1, resolution: { selection: options.body.selection } } };
      }
      if (requestPath.endsWith("/resolve")) return { resolvedAnnotation: { id: "resolved-1" } };
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });

  await controller.loadAnnotationQueue("project-1");
  await controller.openAnnotationSample("sample-1");
  assert.deepEqual(controller.getAnnotationState().progress.image, { confirmed: 0, total: 4, errors: 0 }, "opening default or prefilled values must not count as human confirmation");
  controller.setOpenDescription("Edited description");
  assert.equal(controller.getAnnotationState().openDescription, "Edited description", "annotators must be able to provide the required open description");
  controller.setExpandedDomain("D02");
  assert.equal(controller.getAnnotationState().expandedDomainId, "D02", "only the requested domain may be expanded");
  controller.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  assert.deepEqual(controller.getAnnotationState().confirmedFieldIds, [enumField.fieldId], "editing a field must record an explicit human decision");
  assert.equal(controller.getAnnotationState().values.find((entry) => entry.fieldId === enumField.fieldId).value, "person");
  assert.deepEqual(controller.getAnnotationState().diffs, [enumField.fieldId], "an edited prefill must retain its model-original-to-human diff");
  controller.addEvidence(enumField.fieldId, { x: 20, y: 10 }, { x: 80, y: 70 }, { left: 0, top: 0, width: 100, height: 100 });
  const rectangle = controller.getAnnotationState().values.find((entry) => entry.fieldId === enumField.fieldId).evidenceRegions[0];
  assert.ok(Object.values(rectangle).every((coordinate) => coordinate >= 0 && coordinate <= 1), "evidence coordinates must remain within [0,1]");
  await controller.flushAutosave();
  assert.equal(controller.getAnnotationState().save.status, "failed");
  assert.equal(controller.getAnnotationState().save.stale, true);
  await controller.flushAutosave();
  assert.equal(draftPatches, 1, "a stale conflict must never automatically retry a mutation");
  await controller.reloadServerDraft();
  controller.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  controller.setFieldValue(numberField.fieldId, { state: "observed", value: 0.5 });
  controller.setFieldValue(arrayField.fieldId, { state: "unknown" });
  controller.setFieldValue(stringField.fieldId, { state: "unknown" });
  await controller.flushAutosave();
  assert.equal(controller.getAnnotationState().save.status, "saved");

  let completionBlocked = false;
  controller.markImageFailed();
  await assert.rejects(() => controller.completeAnnotation(), /image/i);
  completionBlocked = true;
  assert.equal(completionBlocked, true, "a failed image load must block completion");
  controller.markImageLoaded();
  await controller.completeAnnotation();
  assert.equal(controller.getAnnotationState().sample.id, "sample-2", "completing one queue item must open the next unfinished sample");
  const progress = controller.getAnnotationState().progress;
  assert.deepEqual(progress.batch, { confirmed: 1, total: 2 }, "batch progress may change only after explicit submission");

  await controller.loadAdjudications("project-1");
  await controller.saveAdjudication("left", "left");
  await controller.saveAdjudication("right", "right");
  await controller.saveAdjudication("canonical", "canonical", { ...value(enumField.fieldId, "observed", "product") });
  assert.equal(controller.getAdjudicationState().canResolve, true, "every disagreement requires a saved resolution before final resolve");
  await controller.resolveAdjudications();
  assert.equal(requests.filter((entry) => entry.requestPath.endsWith("/resolve")).length, 1);
  assert.equal(draftPatches, 2, "autosave retry count must remain 0 after a stale conflict");

  const delayedSave = deferred();
  const raceBodies = [];
  const raceController = workspace.create({
    getCurrentUser: () => ({ id: "annotator-race", role: "operator" }),
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }, { id: "sample-2", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      if (/\/samples\/sample-2$/.test(requestPath)) return { sample: { id: "sample-2" }, annotationInput: { imageUrl: "/image-2", applicableFields: fields }, draft: { ...initialDraft, openDescription: "Second sample" } };
      if (requestPath.endsWith("/draft")) {
        raceBodies.push(cloneBody(options.body));
        if (raceBodies.length === 1) return delayedSave.promise;
        return { draft: { ...initialDraft, revision: 2, values: options.body.values, openDescription: options.body.openDescription, confirmedFieldIds: options.body.confirmedFieldIds } };
      }
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await raceController.loadAnnotationQueue("race-project");
  await raceController.openAnnotationSample("sample-1");
  raceController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  const firstRaceSave = raceController.flushAutosave();
  await new Promise((resolve) => setImmediate(resolve));
  raceController.setFieldValue(numberField.fieldId, { state: "observed", value: 0.5 });
  delayedSave.resolve({ draft: { ...initialDraft, revision: 1, values: raceBodies[0].values, openDescription: raceBodies[0].openDescription, confirmedFieldIds: raceBodies[0].confirmedFieldIds } });
  await firstRaceSave;
  assert.equal(raceController.getAnnotationState().values.find((entry) => entry.fieldId === numberField.fieldId).value, 0.5, "an older save response must preserve edits made while it was pending");
  assert.deepEqual(raceController.getAnnotationState().confirmedFieldIds.sort(), [enumField.fieldId, numberField.fieldId].sort());
  await raceController.flushAutosave();
  assert.equal(raceBodies.length, 2, "a newer edit must be serialized after the in-flight save");
  assert.equal(raceBodies[1].expectedRevision, 1, "the follow-up save must use the committed server revision");
  assert.equal(raceBodies[1].values.find((entry) => entry.fieldId === numberField.fieldId).value, 0.5);

  const inFlightDraft = deferred();
  let inFlightBody;
  let inFlightSubmits = 0;
  const inFlightController = workspace.create({
    getCurrentUser: () => ({ id: "annotator-in-flight", role: "operator" }),
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      if (requestPath.endsWith("/draft")) { inFlightBody = cloneBody(options.body); return inFlightDraft.promise; }
      if (requestPath.endsWith("/submit")) {
        inFlightSubmits += 1;
        assert.equal(options.body.expectedRevision, 1);
        return { submission: { id: "in-flight-submission" } };
      }
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await inFlightController.loadAnnotationQueue("in-flight-project");
  await inFlightController.openAnnotationSample("sample-1");
  inFlightController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  const activeSave = inFlightController.flushAutosave();
  await new Promise((resolve) => setImmediate(resolve));
  inFlightController.markImageLoaded();
  const completionDuringSave = inFlightController.completeAnnotation();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(inFlightSubmits, 0, "completion must wait while an autosave request is in flight");
  inFlightDraft.resolve({ draft: { ...initialDraft, revision: 1, values: inFlightBody.values, openDescription: inFlightBody.openDescription, confirmedFieldIds: inFlightBody.confirmedFieldIds } });
  await activeSave;
  await completionDuringSave;
  assert.equal(inFlightSubmits, 1);

  const visibleRoot = workbenchRoot();
  let visiblePatchRevision = 0;
  const visibleController = workspace.create({
    root: visibleRoot,
    getCurrentUser: () => null,
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      if (requestPath.endsWith("/draft")) return { draft: { ...initialDraft, revision: ++visiblePatchRevision, values: options.body.values, openDescription: options.body.openDescription, confirmedFieldIds: options.body.confirmedFieldIds } };
      if (requestPath.endsWith("/submit")) {
        assert.equal(options.body.expectedRevision, 1, "completion must wait for the pending draft save before submitting");
        return { submission: { id: "submission-2" } };
      }
      if (requestPath.endsWith("/adjudications")) return { adjudications: [{
        id: "canonical", revision: 0, imageUrl: "/adjudication-image", sampleId: "source-1", fieldId: enumField.fieldId, leftAnnotationDigest: "a".repeat(64), rightAnnotationDigest: "b".repeat(64),
        left: { ...value(enumField.fieldId, "observed", "product") }, right: { ...value(enumField.fieldId, "observed", "person") }
      }] };
      if (requestPath.endsWith("/adjudications/canonical")) {
        assert.equal(options.body.expectedRevision, 0);
        assert.equal(options.body.canonicalValue.value, "person", "canonical save must use the user-entered value rather than silently copying A");
        return { adjudication: { id: "canonical", revision: 1, resolution: { selection: "canonical" } } };
      }
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await visibleController.loadAnnotationQueue("project-2");
  await visibleController.openAnnotationSample("sample-1");
  const annotationMarkup = visibleRoot.elements.get(".visual-annotation-domain-accordion").innerHTML;
  assert.match(annotationMarkup, /class="visual-annotation-field-state"/, "field state controls must expose the layout hook that keeps them in the value column");
  assert.match(annotationMarkup, /class="visual-annotation-field-value"/, "field value controls must expose the layout hook that keeps them in the value column");
  const visibleImage = visibleRoot.elements.get("#visualAnnotationImage");
  const visibleImagePlaceholder = visibleRoot.elements.get(".visual-annotation-image-placeholder");
  assert.equal(visibleImage.hidden, true, "an image must remain hidden while it is loading");
  assert.match(visibleImagePlaceholder.textContent, /加载中/, "the evidence stage must expose an image-loading state");
  const imageWritesBeforeFailure = visibleImage.srcWriteCount;
  visibleController.markImageFailed();
  assert.equal(visibleImage.hidden, true, "a failed image must remain hidden");
  assert.match(visibleImagePlaceholder.textContent, /加载失败/, "the evidence stage must expose an image-load failure");
  assert.equal(visibleImage.srcWriteCount, imageWritesBeforeFailure, "failure rendering must not retry the same image URL implicitly");
  visibleController.markImageLoaded();
  assert.equal(visibleImage.hidden, false, "a loaded image must become visible");
  assert.equal(visibleImagePlaceholder.hidden, true, "a loaded image must hide the placeholder");
  assert.match(visibleRoot.elements.get(".visual-annotation-progress").innerHTML, /data-annotation-queue-sample/, "the workbench must render a queue selector");
  assert.match(visibleRoot.elements.get(".visual-annotation-domain-accordion").innerHTML, /<option value="" disabled selected>请选择状态<\/option>/, "an untouched unknown value must still require an explicit state choice");
  visibleRoot.dispatch("change", { dataset: { annotationFieldState: enumField.fieldId }, value: "unknown", matches: () => false });
  assert.equal(visibleController.getAnnotationState().confirmedFieldIds.includes(enumField.fieldId), true, "choosing the unchanged unknown state through the rendered control must confirm it");
  visibleController.setFieldValue(numberField.fieldId, { state: "observed", value: 0.5 });
  visibleRoot.dispatch("change", { dataset: { annotationFieldValue: numberField.fieldId }, value: "", matches: () => false });
  assert.equal(visibleController.getAnnotationState().values.find((entry) => entry.fieldId === numberField.fieldId).value, null, "clearing a numeric control must not coerce the blank to zero");
  assert.equal(visibleController.getAnnotationState().confirmedFieldIds.includes(numberField.fieldId), false, "a cleared numeric value must remain incomplete until the annotator decides again");
  visibleRoot.dispatch("change", { dataset: { annotationFieldValue: numberField.fieldId }, value: "0", matches: () => false });
  assert.equal(visibleController.getAnnotationState().values.find((entry) => entry.fieldId === numberField.fieldId).value, 0, "an explicitly entered zero must remain valid numeric input");
  visibleController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  assert.match(visibleRoot.elements.get(".visual-annotation-domain-accordion").innerHTML, /product → person/, "the visible comparison must include the original and human values");
  visibleController.markImageLoaded();
  await visibleController.completeAnnotation();
  assert.equal(visiblePatchRevision, 1, "completion must flush exactly one pending autosave");
  await visibleController.loadAdjudications("project-2");
  assert.match(visibleRoot.elements.get("#visualAnnotationAdjudicationHost").innerHTML, /data-adjudication-canonical/, "adjudication must render a canonical-value editor");
  assert.match(visibleRoot.elements.get("#visualAnnotationAdjudicationHost").innerHTML, /<img[^>]+src="\/adjudication-image"/, "adjudication evidence must render over its source image");
  visibleController.setCanonicalValue("canonical", { ...value(enumField.fieldId, "observed", "person") });
  await visibleController.saveAdjudication("canonical", "canonical");

  const staleRoot = workbenchRoot();
  const staleController = workspace.create({
    root: staleRoot,
    getCurrentUser: () => null,
    request: async (requestPath) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      if (requestPath.endsWith("/draft")) throw staleError();
      if (requestPath.endsWith("/submit")) throw Object.assign(new Error("Evidence required"), { details: { fieldIds: [numberField.fieldId] } });
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await staleController.loadAnnotationQueue("project-3");
  await staleController.openAnnotationSample("sample-1");
  staleController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  await staleController.flushAutosave();
  assert.match(staleRoot.elements.get(".visual-annotation-progress").innerHTML, /data-annotation-reload/, "a stale save must render a reload control");
  await staleController.reloadServerDraft();
  staleController.markImageLoaded();
  await assert.rejects(() => staleController.completeAnnotation(), /evidence/i);
  assert.equal(staleRoot.scroll.visibleAtScroll, true, "validation must render the failing domain before scrolling it into view");

  const identityRoot = workbenchRoot();
  const lateIdentitySave = deferred();
  let identityUser = { id: "identity-a", role: "operator" };
  const identityController = workspace.create({
    root: identityRoot,
    getCurrentUser: () => identityUser,
    request: async (requestPath) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/private-a", applicableFields: fields }, draft: initialDraft };
      if (requestPath.endsWith("/draft")) return lateIdentitySave.promise;
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await identityController.loadAnnotationQueue("identity-project");
  await identityController.openAnnotationSample("sample-1");
  identityController.showSection("workbench");
  identityController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  const pendingIdentitySave = identityController.flushAutosave();
  await new Promise((resolve) => setImmediate(resolve));
  identityUser = { id: "identity-b", role: "operator" };
  await identityController.onCurrentUserChanged(identityUser);
  assert.equal(identityController.getActiveSection(), null, "an account change must leave the sensitive workbench inactive");
  assert.equal(identityController.getAnnotationState().sample, null);
  assert.equal(identityRoot.elements.get(".visual-annotation-domain-accordion").innerHTML, "", "prior-user annotation controls must be removed from the DOM");
  assert.equal(identityRoot.elements.get("#visualAnnotationAdjudicationHost").innerHTML, "", "prior-user adjudication content must be removed from the DOM");
  assert.equal(identityRoot.elements.get("#visualAnnotationImage").hidden, true, "prior-user image content must be hidden");
  lateIdentitySave.resolve({ draft: { ...initialDraft, revision: 1 } });
  await pendingIdentitySave;
  assert.equal(identityController.getAnnotationState().sample, null, "a late prior-user response must remain fenced after account change");

  const lateSubmitSuccess = deferred();
  let submitSuccessUser = { id: "submit-success-a", role: "operator" };
  const submitSuccessController = workspace.create({
    getCurrentUser: () => submitSuccessUser,
    request: async (requestPath) => {
      if (requestPath.endsWith("/queue")) {
        return { samples: [{ id: requestPath.includes("submit-success-project-b") ? "sample-b" : "sample-a", status: "draft" }] };
      }
      if (/\/samples\/sample-a$/.test(requestPath)) return { sample: { id: "sample-a" }, annotationInput: { imageUrl: "/private-a", applicableFields: fields }, draft: initialDraft };
      if (/\/samples\/sample-b$/.test(requestPath)) return { sample: { id: "sample-b" }, annotationInput: { imageUrl: "/private-b", applicableFields: fields }, draft: { ...initialDraft, openDescription: "User B draft" } };
      if (requestPath.endsWith("/submit")) return lateSubmitSuccess.promise;
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await submitSuccessController.onCurrentUserChanged(submitSuccessUser);
  await submitSuccessController.loadAnnotationQueue("submit-success-project-a");
  await submitSuccessController.openAnnotationSample("sample-a");
  submitSuccessController.markImageLoaded();
  const pendingSubmitSuccess = submitSuccessController.completeAnnotation();
  await new Promise((resolve) => setImmediate(resolve));
  submitSuccessUser = { id: "submit-success-b", role: "operator" };
  await submitSuccessController.onCurrentUserChanged(submitSuccessUser);
  await submitSuccessController.loadAnnotationQueue("submit-success-project-b");
  await submitSuccessController.openAnnotationSample("sample-b");
  lateSubmitSuccess.resolve({ submission: { id: "submission-a" } });
  assert.deepEqual(await pendingSubmitSuccess, { id: "submission-a" }, "a stale success may still return the original server submission");
  assert.equal(submitSuccessController.getAnnotationState().sample.id, "sample-b");
  assert.equal(submitSuccessController.getAnnotationState().queue[0].status, "draft", "a late prior-user submit success must not mark the new account's sample submitted");
  assert.equal(submitSuccessController.getAnnotationState().openDescription, "User B draft");

  const lateSubmitFailure = deferred();
  let submitFailureUser = { id: "submit-failure-a", role: "operator" };
  const submitFailureRoot = workbenchRoot();
  const submitFailureController = workspace.create({
    root: submitFailureRoot,
    getCurrentUser: () => submitFailureUser,
    request: async (requestPath) => {
      if (requestPath.endsWith("/queue")) {
        return { samples: [{ id: requestPath.includes("submit-failure-project-b") ? "sample-b" : "sample-a", status: "draft" }] };
      }
      if (/\/samples\/sample-a$/.test(requestPath)) return { sample: { id: "sample-a" }, annotationInput: { imageUrl: "/private-a", applicableFields: fields }, draft: initialDraft };
      if (/\/samples\/sample-b$/.test(requestPath)) return { sample: { id: "sample-b" }, annotationInput: { imageUrl: "/private-b", applicableFields: fields }, draft: { ...initialDraft, openDescription: "User B failure draft" } };
      if (requestPath.endsWith("/submit")) return lateSubmitFailure.promise;
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await submitFailureController.onCurrentUserChanged(submitFailureUser);
  await submitFailureController.loadAnnotationQueue("submit-failure-project-a");
  await submitFailureController.openAnnotationSample("sample-a");
  submitFailureController.markImageLoaded();
  const pendingSubmitFailure = submitFailureController.completeAnnotation();
  await new Promise((resolve) => setImmediate(resolve));
  submitFailureUser = { id: "submit-failure-b", role: "operator" };
  await submitFailureController.onCurrentUserChanged(submitFailureUser);
  await submitFailureController.loadAnnotationQueue("submit-failure-project-b");
  await submitFailureController.openAnnotationSample("sample-b");
  const delayedSubmitError = Object.assign(new Error("Prior-user evidence required"), { details: { fieldIds: [numberField.fieldId] } });
  lateSubmitFailure.reject(delayedSubmitError);
  await assert.rejects(() => pendingSubmitFailure, (error) => error === delayedSubmitError, "a stale failure must still reject the original caller");
  assert.equal(submitFailureController.getAnnotationState().sample.id, "sample-b");
  assert.equal(submitFailureController.getAnnotationState().expandedDomainId, "D01", "a late prior-user submit failure must not expand the new account's validation domain");
  assert.equal(submitFailureRoot.scroll.visibleAtScroll, false, "a late prior-user submit failure must not scroll the new account's form");
  assert.equal(submitFailureController.getAnnotationState().openDescription, "User B failure draft");

  const lateQueue = deferred();
  let queueUser = { id: "queue-a", role: "operator" };
  const queueFenceController = workspace.create({
    getCurrentUser: () => queueUser,
    request: async (requestPath) => requestPath.endsWith("/queue") ? lateQueue.promise : { projects: [] }
  });
  const pendingQueue = queueFenceController.loadAnnotationQueue("prior-project");
  queueUser = { id: "queue-b", role: "operator" };
  await queueFenceController.onCurrentUserChanged(queueUser);
  lateQueue.resolve({ samples: [{ id: "prior-user-sample", status: "draft" }] });
  await pendingQueue;
  assert.deepEqual(queueFenceController.getAnnotationState().queue, [], "a late prior-user queue response must remain fenced after account change");

  const lateAdjudications = deferred();
  let adjudicationUser = { id: "adjudication-a", role: "reviewer" };
  const adjudicationFenceController = workspace.create({
    getCurrentUser: () => adjudicationUser,
    request: async (requestPath) => requestPath.endsWith("/adjudications") ? lateAdjudications.promise : { projects: [] }
  });
  const pendingAdjudications = adjudicationFenceController.loadAdjudications("prior-project");
  adjudicationUser = { id: "adjudication-b", role: "reviewer" };
  await adjudicationFenceController.onCurrentUserChanged(adjudicationUser);
  lateAdjudications.resolve({ adjudications: [{ id: "prior-user-adjudication", resolution: null }] });
  await pendingAdjudications;
  assert.deepEqual(adjudicationFenceController.getAdjudicationState().items, [], "a late prior-user adjudication response must remain fenced after account change");

  const lateResolution = deferred();
  let resolutionUser = { id: "resolution-a", role: "reviewer" };
  const resolutionRoot = workbenchRoot();
  const resolutionFenceController = workspace.create({
    root: resolutionRoot,
    getCurrentUser: () => resolutionUser,
    request: async (requestPath) => requestPath.endsWith("/adjudications")
      ? { adjudications: [] }
      : requestPath.endsWith("/resolve") ? lateResolution.promise : { projects: [] }
  });
  await resolutionFenceController.loadAdjudications("prior-project");
  const pendingResolution = resolutionFenceController.resolveAdjudications();
  resolutionUser = { id: "resolution-b", role: "reviewer" };
  await resolutionFenceController.onCurrentUserChanged(resolutionUser);
  lateResolution.resolve({ resolvedAnnotation: { id: "prior-user-resolution" } });
  await pendingResolution;
  assert.equal(resolutionFenceController.getAdjudicationState().resolved, false, "a late prior-user resolve response must not activate the new account's state");
  assert.equal(resolutionRoot.elements.get("#visualAnnotationAdjudicationHost").innerHTML, "");

  let participantUser = null;
  const participantController = workspace.create({
    root: workbenchRoot(),
    getCurrentUser: () => participantUser,
    request: async (requestPath) => {
      if (requestPath.endsWith("/projects")) return { projects: [{ id: "project-4", projectRole: "annotator_a" }] };
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  participantUser = { id: "annotator-a", role: "operator" };
  await participantController.activate();
  assert.equal(participantController.getActiveSection(), "workbench", "annotator activation must open a queued sample through the product UI");
  assert.equal(participantController.getAnnotationState().sample.id, "sample-1");

  const adjudicatorController = workspace.create({
    root: workbenchRoot(),
    getCurrentUser: () => ({ id: "adjudicator-1", role: "reviewer" }),
    request: async (requestPath) => {
      if (requestPath.endsWith("/projects")) return { projects: [{ id: "project-5", projectRole: "adjudicator" }] };
      if (requestPath.endsWith("/adjudications")) return { adjudications: [] };
      if (requestPath.endsWith("/resolve")) return { resolvedAnnotation: { id: "resolved-empty" } };
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await adjudicatorController.activate();
  assert.equal(adjudicatorController.getActiveSection(), "adjudication", "adjudicator activation must open the adjudication screen through the product UI");
  assert.equal(adjudicatorController.getAdjudicationState().canResolve, true, "two complete matching batches must allow zero-disagreement finalization");
  assert.equal((await adjudicatorController.resolveAdjudications()).id, "resolved-empty");

  console.log(JSON.stringify({ ok: true, autosaveRetryCount: 0, evidenceWithinBounds: true, progressLevels: 3 }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
