const assert = require("node:assert/strict");
const { createVisualAnnotationMetricsService } = require("../services/visualAnnotationMetricsService");
const visualAnnotationWorkspace = require("../../visualAnnotationWorkspace");

const project = {
  id: "metrics_project",
  roles: { annotatorAId: "annotator_a_user", annotatorBId: "annotator_b_user", adjudicatorId: "adjudicator_user" }
};

function value(fieldId, state, current, evidenceRegions = []) {
  return { fieldId, state, value: current, confidence: 1, evidenceRegions, note: "" };
}

const aFirstValues = [
  value("D01.F001", "observed", "product", [{ x: 0, y: 0, width: 0.5, height: 0.5 }]),
  value("D02.F010", "observed", "detail", [{ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }])
];
const bFirstValues = [
  value("D01.F001", "observed", "changed"),
  value("D02.F010", "observed", "overview")
];
const bSecondValues = [
  value("D01.F001", "observed", "product", [{ x: 0, y: 0, width: 1, height: 1 }]),
  value("D02.F010", "not_observable", null)
];

const database = {
  visualAnnotationProjects: [project],
  visualAnnotationSamples: [
    { id: "sample_1", projectId: project.id, sampleId: "source_1", manifestSample: { normalizedCategory: "apparel", slot: "hero" }, contextFlags: {} },
    { id: "sample_2", projectId: project.id, sampleId: "source_2", manifestSample: { normalizedCategory: "electronics", slot: "hero" }, contextFlags: {} },
    { id: "sample_3", projectId: project.id, sampleId: "source_3", manifestSample: { normalizedCategory: "apparel", slot: "hero" }, contextFlags: {} }
  ],
  visualAnnotationDrafts: [
    { id: "a_1", projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", annotatorId: "annotator_a_user", version: 1, status: "submitted", submissionId: "submission_a_1", values: aFirstValues, confirmedFieldIds: ["D01.F001", "D02.F010"] },
    { id: "a_2", projectId: project.id, sampleId: "sample_2", annotationSide: "annotator_a", annotatorId: "annotator_a_user", version: 1, status: "draft", values: [value("D01.F001", "observed", "product"), value("D02.F010", "unknown", null)], confirmedFieldIds: ["D01.F001"] },
    { id: "b_1", projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_b", annotatorId: "annotator_b_user", version: 1, status: "submitted", submissionId: "submission_b_1", values: bFirstValues, confirmedFieldIds: ["D01.F001", "D02.F010"] },
    { id: "b_2", projectId: project.id, sampleId: "sample_2", annotationSide: "annotator_b", annotatorId: "annotator_b_user", version: 1, status: "submitted", submissionId: "submission_b_2", values: bSecondValues, confirmedFieldIds: ["D01.F001", "D02.F010"] }
  ],
  visualAnnotationSubmissions: [
    {
      id: "submission_a_1", projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", annotatorId: "annotator_a_user",
      startedAt: "2026-08-07T00:00:00.000Z", completedAt: "2026-08-07T00:05:00.000Z", values: aFirstValues,
      prefillValues: [value("D01.F001", "observed", "product"), value("D02.F010", "observed", "overview")]
    },
    {
      id: "submission_b_1", projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_b", annotatorId: "annotator_b_user",
      startedAt: "2026-08-07T00:00:00.000Z", completedAt: "2026-08-07T00:07:00.000Z", values: bFirstValues,
      prefillValues: [value("D01.F001", "observed", "product"), value("D02.F010", "observed", "overview")]
    },
    {
      id: "submission_b_2", projectId: project.id, sampleId: "sample_2", annotationSide: "annotator_b", annotatorId: "annotator_b_user",
      startedAt: "2026-08-07T00:00:00.000Z", completedAt: "2026-08-07T00:09:00.000Z", values: bSecondValues, prefillValues: null
    }
  ],
  visualAnnotationAdjudications: [
    { id: "adjudication_1", projectId: project.id, sampleId: "source_1", fieldId: "D01.F001", reason: "value_mismatch", resolution: null },
    { id: "adjudication_2", projectId: project.id, sampleId: "source_1", fieldId: "D02.F010", reason: "state_mismatch", resolution: { selection: "left" } }
  ],
  auditLogs: [
    { id: "a-save-1", actorId: "annotator_a_user", action: "visual_annotation_draft.saved", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", changedFieldIds: ["D01.F001"] }, createdAt: "2026-08-07T00:01:00.000Z" },
    { id: "a-save-2", actorId: "annotator_a_user", action: "visual_annotation_draft.saved", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", changedFieldIds: ["D02.F010"] }, createdAt: "2026-08-07T00:02:00.000Z" },
    { id: "a-save-3", actorId: "annotator_a_user", action: "visual_annotation_draft.saved", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", changedFieldIds: ["D01.F001"] }, createdAt: "2026-08-07T00:03:00.000Z" },
    { id: "b-save-1", actorId: "annotator_b_user", action: "visual_annotation_draft.saved", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_b", changedFieldIds: ["D01.F001"] }, createdAt: "2026-08-07T00:01:00.000Z" },
    { id: "b-save-2", actorId: "annotator_b_user", action: "visual_annotation_draft.saved", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_b", changedFieldIds: ["D02.F010"] }, createdAt: "2026-08-07T00:02:00.000Z" },
    { id: "block-1", actorId: "annotator_a_user", action: "visual_annotation_submission.blocked", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_a", reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED" }, createdAt: "2026-08-07T00:03:30.000Z" },
    { id: "block-2", actorId: "annotator_a_user", action: "visual_annotation_submission.blocked", metadata: { projectId: project.id, sampleId: "sample_2", annotationSide: "annotator_a", reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED" }, createdAt: "2026-08-07T00:04:00.000Z" },
    { id: "block-3", actorId: "annotator_a_user", action: "visual_annotation_submission.blocked", metadata: { projectId: project.id, sampleId: "sample_2", annotationSide: "annotator_a", reason: "VISUAL_ANNOTATION_OPEN_DESCRIPTION_REQUIRED" }, createdAt: "2026-08-07T00:04:30.000Z" },
    { id: "block-4", actorId: "annotator_b_user", action: "visual_annotation_submission.blocked", metadata: { projectId: project.id, sampleId: "sample_1", annotationSide: "annotator_b", reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED" }, createdAt: "2026-08-07T00:05:00.000Z" }
  ]
};

const projectService = {
  async getProjectInternal(projectId) {
    assert.equal(projectId, project.id);
    return project;
  },
  assertProjectRole(storedProject, actor, allowed) {
    assert.equal(storedProject, project);
    if (actor.role === "admin") return "admin";
    const side = actor.id === project.roles.annotatorAId ? "annotator_a"
      : actor.id === project.roles.annotatorBId ? "annotator_b"
        : actor.id === project.roles.adjudicatorId ? "adjudicator" : "";
    if (!allowed.includes(side)) {
      const error = new Error("Project access is not allowed");
      error.status = 403;
      error.code = "VISUAL_ANNOTATION_PROJECT_FORBIDDEN";
      throw error;
    }
    return side;
  }
};

async function main() {
  const service = createVisualAnnotationMetricsService({
    readDatabase: async () => JSON.parse(JSON.stringify(database)),
    updateDatabase: async (updater) => {
      const next = await updater(database);
      Object.assign(database, next);
    },
    appendAuditLog: (db, event) => ({ ...db, auditLogs: [event, ...db.auditLogs] }),
    projectService,
    clock: () => new Date("2026-08-07T00:06:00.000Z")
  });
  const own = await service.getProjectMetrics(project.id, { id: "annotator_a_user", role: "user" });
  assert.deepEqual(
    own.progress.images.find((image) => image.sampleId === "sample_3"),
    { annotationSide: "annotator_a", sampleId: "sample_3", confirmed: 0, total: 66, submitted: false },
    "an activated but unopened sample keeps its validated applicability denominator"
  );
  assert.deepEqual(own.progress.batch, [{ annotationSide: "annotator_a", submitted: 1, total: 3 }]);
  assert.deepEqual(own.progress.images.map(({ sampleId, confirmed, total, submitted }) => ({ sampleId, confirmed, total, submitted })), [
    { sampleId: "sample_1", confirmed: 2, total: 66, submitted: true },
    { sampleId: "sample_2", confirmed: 1, total: 66, submitted: false },
    { sampleId: "sample_3", confirmed: 0, total: 66, submitted: false }
  ]);
  assert.deepEqual(own.progress.domains, [
    { domainId: "D01", confirmed: 2, total: 18 },
    { domainId: "D02", confirmed: 1, total: 18 },
    { domainId: "D03", confirmed: 0, total: 33 },
    { domainId: "D04", confirmed: 0, total: 15 },
    { domainId: "D05", confirmed: 0, total: 21 },
    { domainId: "D06", confirmed: 0, total: 15 },
    { domainId: "D07", confirmed: 0, total: 21 },
    { domainId: "D08", confirmed: 0, total: 12 },
    { domainId: "D09", confirmed: 0, total: 6 },
    { domainId: "D12", confirmed: 0, total: 18 },
    { domainId: "D14", confirmed: 0, total: 21 }
  ]);
  assert.equal(own.medianImageTimeMs, 300000);
  assert.deepEqual(own.prefillModificationRates, [
    { fieldId: "D01.F001", modified: 0, total: 1, rate: 0 },
    { fieldId: "D02.F010", modified: 1, total: 1, rate: 1 }
  ]);
  assert.deepEqual(own.evidenceCompletionRate, { completed: 2, required: 2, rate: 1 });
  assert.equal(own.domainReturnCount, 1);
  assert.deepEqual(own.submitBlockReasons, [
    { reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED", count: 2 },
    { reason: "VISUAL_ANNOTATION_OPEN_DESCRIPTION_REQUIRED", count: 1 }
  ]);
  assert.equal(Object.hasOwn(own, "abDisagreementRate"), false, "annotators cannot read aggregate agreement metrics");
  assert.equal(Object.hasOwn(own, "adjudicationReasons"), false, "annotators cannot read adjudication reasons");

  const aggregate = await service.getProjectMetrics(project.id, { id: "adjudicator_user", role: "user" });
  assert.deepEqual(aggregate.progress.batch, [
    { annotationSide: "annotator_a", submitted: 1, total: 3 },
    { annotationSide: "annotator_b", submitted: 2, total: 3 }
  ]);
  assert.equal(aggregate.medianImageTimeMs, 420000);
  assert.deepEqual(aggregate.prefillModificationRates, [
    { fieldId: "D01.F001", modified: 1, total: 2, rate: 0.5 },
    { fieldId: "D02.F010", modified: 1, total: 2, rate: 0.5 }
  ]);
  assert.deepEqual(aggregate.evidenceCompletionRate, { completed: 3, required: 4, rate: 0.75 });
  assert.equal(aggregate.domainReturnCount, 1);
  assert.deepEqual(aggregate.submitBlockReasons, [
    { reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED", count: 3 },
    { reason: "VISUAL_ANNOTATION_OPEN_DESCRIPTION_REQUIRED", count: 1 }
  ]);
  assert.deepEqual(aggregate.abDisagreementRate, { disagreements: 2, comparedFields: 2, rate: 1 });
  assert.deepEqual(aggregate.adjudicationReasons, [
    { reason: "state_mismatch", count: 1 },
    { reason: "value_mismatch", count: 1 }
  ]);
  const administratorMetrics = await service.getProjectMetrics(project.id, { id: "administrator", role: "admin" });
  assert.deepEqual(administratorMetrics, aggregate, "administrators receive the same aggregate view as adjudicators");
  assert.equal(JSON.stringify(own).includes("annotator_b"), false, "annotator metrics contain only the caller's side");
  assert.equal(/assignmentMode|assignments|manual|assisted/.test(JSON.stringify(own)), false, "metrics never expose assignment mode or restricted mapping");
  assert.equal(/score|rank/i.test(JSON.stringify(aggregate)), false, "metrics contain no composite performance score or ranking");

  await assert.rejects(
    () => service.getProjectMetrics(project.id, { id: "outsider", role: "user" }),
    (error) => error.status === 403 && error.code === "VISUAL_ANNOTATION_PROJECT_FORBIDDEN"
  );

  await service.recordSubmissionBlock({
    projectId: project.id,
    sampleId: "sample_2",
    reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED"
  }, { id: "annotator_a_user", role: "user" });
  assert.deepEqual(database.auditLogs[0], {
    actorId: "annotator_a_user",
    action: "visual_annotation_submission.blocked",
    entityType: "visualAnnotationDraft",
    entityId: "sample_2",
    metadata: {
      projectId: project.id,
      sampleId: "sample_2",
      annotationSide: "annotator_a",
      reason: "VISUAL_ANNOTATION_EVIDENCE_REQUIRED"
    },
    createdAt: "2026-08-07T00:06:00.000Z"
  });

  const projectHost = { innerHTML: "" };
  const metricRequests = [];
  const workspace = visualAnnotationWorkspace.create({
    root: {
      querySelectorAll: () => [],
      querySelector: (selector) => selector === "#visualAnnotationProjectHost" ? projectHost : null
    },
    getCurrentUser: () => ({ id: "adjudicator_user", role: "user" }),
    request: async (requestPath) => {
      if (requestPath === "/api/visual-annotations/projects") {
        return { projects: [
          { id: "project_one", name: "One", projectRole: "adjudicator" },
          { id: "project_two", name: "Two", projectRole: "adjudicator" }
        ] };
      }
      metricRequests.push(requestPath);
      return { metrics: { progress: { batch: [
        { annotationSide: "annotator_a", submitted: 1, total: 2 },
        { annotationSide: "annotator_b", submitted: 2, total: 2 }
      ] }, abDisagreementRate: { disagreements: 2, comparedFields: 40, rate: 0.05 } } };
    }
  });
  await workspace.activate();
  assert.deepEqual(metricRequests, [
    "/api/visual-annotations/projects/project_one/metrics",
    "/api/visual-annotations/projects/project_two/metrics"
  ]);
  assert.match(projectHost.innerHTML, /data-visual-project-metrics="project_one"/);
  assert.match(projectHost.innerHTML, /Annotator A: 1 \/ 2/);
  assert.match(projectHost.innerHTML, /Disagreements: 2 \/ 40/);

  function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  }
  let activeUser = { id: "annotator_a_user", role: "user" };
  const staleHost = { innerHTML: "" };
  const staleMetricRequests = [];
  const staleWorkspace = visualAnnotationWorkspace.create({
    root: {
      querySelectorAll: () => [],
      querySelector: (selector) => selector === "#visualAnnotationProjectHost" ? staleHost : null
    },
    getCurrentUser: () => activeUser,
    request: async (requestPath) => {
      if (requestPath === "/api/visual-annotations/projects") {
        return { projects: [
          { id: "shared_one", name: "Shared one", projectRole: "annotator_a" },
          { id: "shared_two", name: "Shared two", projectRole: "annotator_a" }
        ] };
      }
      if (activeUser.id === "annotator_a_user") {
        const pending = deferred();
        staleMetricRequests.push(pending);
        return pending.promise;
      }
      return { metrics: { progress: { batch: [{ annotationSide: "annotator_b", submitted: 2, total: 3 }] } } };
    }
  });
  const staleActivation = staleWorkspace.activate();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(staleMetricRequests.length, 2);
  activeUser = { id: "annotator_b_user", role: "user" };
  await staleWorkspace.onCurrentUserChanged(activeUser);
  await staleWorkspace.activate();
  staleMetricRequests.forEach((pending) => pending.resolve({
    metrics: { progress: { batch: [{ annotationSide: "annotator_a", submitted: 1, total: 3 }] } }
  }));
  await staleActivation;
  assert.match(staleHost.innerHTML, /Annotator B: 2 \/ 3/);
  assert.doesNotMatch(staleHost.innerHTML, /Annotator A: 1 \/ 3/);

  const adminHost = { innerHTML: "" };
  const adminWorkspace = visualAnnotationWorkspace.create({
    root: {
      querySelectorAll: () => [],
      querySelector: (selector) => selector === "#visualAnnotationProjectHost" ? adminHost : null
    },
    getCurrentUser: () => ({ id: "administrator", role: "admin" }),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") {
        return { projects: [{ id: "admin_project", name: "Admin project", projectRole: "admin" }] };
      }
      if (requestPath === "/api/visual-annotations/projects/admin_project/metrics") {
        return { metrics: { progress: { batch: [
          { annotationSide: "annotator_a", submitted: 1, total: 2 },
          { annotationSide: "annotator_b", submitted: 2, total: 2 }
        ] }, abDisagreementRate: { disagreements: 2, comparedFields: 40, rate: 0.05 } } };
      }
      throw new Error(`Unexpected admin request: ${requestPath}`);
    }
  });
  await adminWorkspace.activate();
  assert.match(adminHost.innerHTML, /data-visual-project-metrics="admin_project"/);
  assert.match(adminHost.innerHTML, /Annotator A: 1 \/ 2/);

  console.log(JSON.stringify({ ok: true, cases: 35 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
