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
  prefillValues: [value(enumField.fieldId, "observed", "product"), ...fields.slice(1).map((field) => value(field.fieldId))]
};

function workbenchRoot() {
  const sections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({ dataset: { visualAnnotationSection: name }, hidden: false }));
  const elements = new Map([
    ["#visualAnnotationProjectHost", { innerHTML: "" }],
    ["#visualAnnotationImportHost", { innerHTML: "" }],
    ["#visualAnnotationPrefillHost", { innerHTML: "" }],
    ["#visualAnnotationAdjudicationHost", { innerHTML: "" }],
    [".visual-annotation-domain-accordion", { innerHTML: "" }],
    [".visual-annotation-evidence-overlay", { innerHTML: "" }],
    ["#visualAnnotationImage", { hidden: true }],
    ["#visualAnnotationAutosaveStatus", { textContent: "" }],
    [".visual-annotation-evidence-stage figcaption", { innerHTML: "" }],
    [".visual-annotation-progress", { innerHTML: "" }]
  ]);
  const scroll = { visibleAtScroll: false };
  return {
    elements,
    scroll,
    addEventListener() {},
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

  const requests = [];
  let draftPatches = 0;
  const controller = workspace.create({
    getCurrentUser: () => ({ id: "annotator-a", role: "operator" }),
    request: async (requestPath, options = {}) => {
      requests.push({ requestPath, options });
      if (requestPath.endsWith("/projects")) return { projects: [] };
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }, { id: "sample-2", status: "submitted" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return {
        sample: { id: "sample-1", sampleId: "source-1" },
        annotationInput: { imageUrl: "/image-1", applicableFields: fields },
        draft: initialDraft
      };
      if (requestPath.endsWith("/draft")) {
        draftPatches += 1;
        if (draftPatches === 1) throw staleError();
        return { draft: { ...initialDraft, revision: 6, values: options.body.values, openDescription: options.body.openDescription } };
      }
      if (requestPath.endsWith("/submit")) return { submission: { id: "submission-1" } };
      if (requestPath.endsWith("/adjudications")) return { adjudications: ["left", "right", "canonical"].map((id) => ({
        id,
        sampleId: "source-1",
        fieldId: enumField.fieldId,
        leftAnnotationDigest: "a".repeat(64),
        rightAnnotationDigest: "b".repeat(64),
        left: { ...value(enumField.fieldId, "observed", "product"), note: "A", confidence: 0.8 },
        right: { ...value(enumField.fieldId, "observed", "person"), note: "B", confidence: 0.6 }
      })) };
      if (/\/adjudications\/(left|right|canonical)$/.test(requestPath)) return { adjudication: { id: requestPath.split("/").pop(), resolution: { selection: options.body.selection } } };
      if (requestPath.endsWith("/resolve")) return { resolvedAnnotation: { id: "resolved-1" } };
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });

  await controller.loadAnnotationQueue("project-1");
  await controller.openAnnotationSample("sample-1");
  controller.setOpenDescription("Edited description");
  assert.equal(controller.getAnnotationState().openDescription, "Edited description", "annotators must be able to provide the required open description");
  controller.setExpandedDomain("D02");
  assert.equal(controller.getAnnotationState().expandedDomainId, "D02", "only the requested domain may be expanded");
  controller.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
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
  await controller.flushAutosave();
  assert.equal(controller.getAnnotationState().save.status, "saved");

  let completionBlocked = false;
  controller.markImageFailed();
  await assert.rejects(() => controller.completeAnnotation(), /image/i);
  completionBlocked = true;
  assert.equal(completionBlocked, true, "a failed image load must block completion");
  controller.markImageLoaded();
  await controller.completeAnnotation();
  const progress = controller.getAnnotationState().progress;
  assert.deepEqual(progress.batch, { confirmed: 2, total: 2 }, "batch progress may change only after explicit submission");
  assert.deepEqual(progress.image, { confirmed: 4, total: 4, errors: 0 }, "image progress must derive from confirmed field states");
  assert.deepEqual(progress.domains.D02, { confirmed: 1, total: 1, errors: 0 }, "domain progress must derive from confirmed field states");

  await controller.loadAdjudications("project-1");
  await controller.saveAdjudication("left", "left");
  await controller.saveAdjudication("right", "right");
  await controller.saveAdjudication("canonical", "canonical", { ...value(enumField.fieldId, "observed", "product") });
  assert.equal(controller.getAdjudicationState().canResolve, true, "every disagreement requires a saved resolution before final resolve");
  await controller.resolveAdjudications();
  assert.equal(requests.filter((entry) => entry.requestPath.endsWith("/resolve")).length, 1);
  assert.equal(draftPatches, 2, "autosave retry count must remain 0 after a stale conflict");

  const visibleRoot = workbenchRoot();
  let visiblePatchRevision = 0;
  const visibleController = workspace.create({
    root: visibleRoot,
    getCurrentUser: () => null,
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/queue")) return { samples: [{ id: "sample-1", status: "draft" }] };
      if (/\/samples\/sample-1$/.test(requestPath)) return { sample: { id: "sample-1" }, annotationInput: { imageUrl: "/image-1", applicableFields: fields }, draft: initialDraft };
      if (requestPath.endsWith("/draft")) return { draft: { ...initialDraft, revision: ++visiblePatchRevision, values: options.body.values, openDescription: options.body.openDescription } };
      if (requestPath.endsWith("/submit")) {
        assert.equal(options.body.expectedRevision, 1, "completion must wait for the pending draft save before submitting");
        return { submission: { id: "submission-2" } };
      }
      if (requestPath.endsWith("/adjudications")) return { adjudications: [{
        id: "canonical", sampleId: "source-1", fieldId: enumField.fieldId, leftAnnotationDigest: "a".repeat(64), rightAnnotationDigest: "b".repeat(64),
        left: { ...value(enumField.fieldId, "observed", "product") }, right: { ...value(enumField.fieldId, "observed", "person") }
      }] };
      if (requestPath.endsWith("/adjudications/canonical")) {
        assert.equal(options.body.canonicalValue.value, "person", "canonical save must use the user-entered value rather than silently copying A");
        return { adjudication: { id: "canonical", resolution: { selection: "canonical" } } };
      }
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await visibleController.loadAnnotationQueue("project-2");
  await visibleController.openAnnotationSample("sample-1");
  visibleController.setFieldValue(enumField.fieldId, { state: "observed", value: "person" });
  assert.match(visibleRoot.elements.get(".visual-annotation-domain-accordion").innerHTML, /product → person/, "the visible comparison must include the original and human values");
  visibleController.markImageLoaded();
  await visibleController.completeAnnotation();
  assert.equal(visiblePatchRevision, 1, "completion must flush exactly one pending autosave");
  await visibleController.loadAdjudications("project-2");
  assert.match(visibleRoot.elements.get("#visualAnnotationAdjudicationHost").innerHTML, /data-adjudication-canonical/, "adjudication must render a canonical-value editor");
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
      throw new Error(`Unexpected path: ${requestPath}`);
    }
  });
  await adjudicatorController.activate();
  assert.equal(adjudicatorController.getActiveSection(), "adjudication", "adjudicator activation must open the adjudication screen through the product UI");

  console.log(JSON.stringify({ ok: true, autosaveRetryCount: 0, evidenceWithinBounds: true, progressLevels: 3 }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
