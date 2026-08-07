const { isDeepStrictEqual } = require("node:util");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { getFieldDefinition } = require("../visualOntology/ontologyCatalog");
const { appendAuditLog } = require("./auditService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");

const ANNOTATOR_SIDES = ["annotator_a", "annotator_b"];
const CONFIRMED_STATES = new Set(["observed", "unknown", "not_observable", "not_applicable"]);

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function rate(numerator, denominator) {
  return denominator ? numerator / denominator : 0;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function latestDrafts(drafts) {
  const latest = new Map();
  for (const draft of drafts) {
    const key = `${draft.annotationSide}\u0000${draft.sampleId}`;
    const current = latest.get(key);
    if (!current || Number(draft.version) > Number(current.version)) latest.set(key, draft);
  }
  return [...latest.values()];
}

function annotationContext(sample) {
  const manifest = sample.manifestSample || {};
  const flags = sample.contextFlags || {};
  return {
    category: manifest.normalizedCategory,
    slotId: manifest.slot,
    hasCopy: Boolean(flags.hasCopy),
    hasPerson: Boolean(flags.hasPerson),
    hasProps: Boolean(flags.hasProps),
    isSuite: Boolean(manifest.suiteId),
    isComparison: Boolean(flags.isComparison),
    isSkuSeries: Boolean(flags.isSkuSeries)
  };
}

function progress(samples, drafts, sides) {
  const visibleDrafts = latestDrafts(drafts.filter((draft) => sides.includes(draft.annotationSide)));
  const bySideAndSample = new Map(visibleDrafts.map((draft) => [`${draft.annotationSide}\u0000${draft.sampleId}`, draft]));
  const fieldsBySample = new Map(samples.map((sample) => [sample.id, selectApplicableFields(annotationContext(sample))]));
  const batch = sides.map((annotationSide) => ({
    annotationSide,
    submitted: samples.filter((sample) => bySideAndSample.get(`${annotationSide}\u0000${sample.id}`)?.status === "submitted").length,
    total: samples.length
  }));
  const images = sides.flatMap((annotationSide) => samples.map((sample) => {
    const draft = bySideAndSample.get(`${annotationSide}\u0000${sample.id}`);
    const valuesByField = new Map((draft?.values || []).map((entry) => [entry.fieldId, entry]));
    const fields = fieldsBySample.get(sample.id);
    return {
      annotationSide,
      sampleId: sample.id,
      confirmed: fields.filter((field) => CONFIRMED_STATES.has(valuesByField.get(field.fieldId)?.state)).length,
      total: fields.length,
      submitted: draft?.status === "submitted"
    };
  }));
  const domainTotals = new Map();
  for (const image of images) {
    const draft = bySideAndSample.get(`${image.annotationSide}\u0000${image.sampleId}`);
    const valuesByField = new Map((draft?.values || []).map((entry) => [entry.fieldId, entry]));
    for (const field of fieldsBySample.get(image.sampleId)) {
      const domainId = field.domainId;
      const current = domainTotals.get(domainId) || { domainId, confirmed: 0, total: 0 };
      current.total += 1;
      if (CONFIRMED_STATES.has(valuesByField.get(field.fieldId)?.state)) current.confirmed += 1;
      domainTotals.set(domainId, current);
    }
  }
  return {
    batch,
    images,
    domains: [...domainTotals.values()].sort((left, right) => left.domainId.localeCompare(right.domainId))
  };
}

function fieldModificationRates(submissions) {
  const totals = new Map();
  for (const submission of submissions) {
    const prefillByField = new Map((submission.prefillValues || []).map((entry) => [entry.fieldId, entry]));
    for (const entry of submission.values || []) {
      const original = prefillByField.get(entry.fieldId);
      if (!original) continue;
      const current = totals.get(entry.fieldId) || { fieldId: entry.fieldId, modified: 0, total: 0 };
      current.total += 1;
      if (!isDeepStrictEqual({ state: entry.state, value: entry.value }, { state: original.state, value: original.value })) current.modified += 1;
      totals.set(entry.fieldId, current);
    }
  }
  return [...totals.values()]
    .sort((left, right) => left.fieldId.localeCompare(right.fieldId))
    .map((item) => ({ ...item, rate: rate(item.modified, item.total) }));
}

function evidenceCompletion(submissions) {
  let completed = 0;
  let required = 0;
  for (const submission of submissions) {
    const prefillByField = new Map((submission.prefillValues || []).map((entry) => [entry.fieldId, entry]));
    for (const entry of submission.values || []) {
      if (entry.state !== "observed") continue;
      const field = getFieldDefinition(entry.fieldId);
      const original = prefillByField.get(entry.fieldId);
      const changed = original && !isDeepStrictEqual(
        { state: entry.state, value: entry.value },
        { state: original.state, value: original.value }
      );
      if (field.constraintStrength !== "hard" && field.errorSeverity !== "critical" && !changed) continue;
      required += 1;
      if (Array.isArray(entry.evidenceRegions) && entry.evidenceRegions.length) completed += 1;
    }
  }
  return { completed, required, rate: rate(completed, required) };
}

function domainReturns(auditLogs, sides) {
  const byWorkItem = new Map();
  const saved = auditLogs
    .filter((event) => event.action === "visual_annotation_draft.saved"
      && sides.includes(event.metadata?.annotationSide))
    .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || String(left.id).localeCompare(String(right.id)));
  let count = 0;
  for (const event of saved) {
    const metadata = event.metadata || {};
    const key = `${metadata.annotationSide}\u0000${metadata.sampleId}`;
    const state = byWorkItem.get(key) || { last: "", seen: new Set() };
    const domains = [...new Set((metadata.changedFieldIds || []).map((fieldId) => getFieldDefinition(fieldId).domainId))];
    for (const domainId of domains) {
      if (state.last && state.last !== domainId && state.seen.has(domainId)) count += 1;
      state.seen.add(domainId);
      state.last = domainId;
    }
    byWorkItem.set(key, state);
  }
  return count;
}

function groupedReasons(items, reasonFor) {
  const counts = new Map();
  for (const item of items) {
    const reason = String(reasonFor(item) || "unknown");
    counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  return [...counts].map(([reason, count]) => ({ reason, count }))
    .sort((left, right) => left.reason.localeCompare(right.reason));
}

function currentSubmissions(submissions, drafts, sides) {
  const ids = new Set(latestDrafts(drafts.filter((draft) => sides.includes(draft.annotationSide)))
    .filter((draft) => draft.status === "submitted" && draft.submissionId)
    .map((draft) => draft.submissionId));
  return submissions.filter((submission) => ids.has(submission.id));
}

function agreementRate(submissions, adjudications) {
  const bySampleAndSide = new Map(submissions.map((submission) => [
    `${submission.sampleId}\u0000${submission.annotationSide}`,
    submission
  ]));
  let comparedFields = 0;
  for (const submission of submissions.filter((item) => item.annotationSide === "annotator_a")) {
    const other = bySampleAndSide.get(`${submission.sampleId}\u0000annotator_b`);
    if (!other) continue;
    const otherFields = new Set((other.values || []).map((entry) => entry.fieldId));
    comparedFields += (submission.values || []).filter((entry) => otherFields.has(entry.fieldId)).length;
  }
  return { disagreements: adjudications.length, comparedFields, rate: rate(adjudications.length, comparedFields) };
}

function createVisualAnnotationMetricsService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  projectService = createVisualAnnotationProjectService({ readDatabase: read }),
  clock = () => new Date()
} = {}) {
  async function recordSubmissionBlock(input, actor) {
    const project = await projectService.getProjectInternal(input?.projectId);
    const annotationSide = projectService.assertProjectRole(project, actor, ANNOTATOR_SIDES);
    const now = clockDate(clock).toISOString();
    await update((db) => append(db, {
      actorId: actor.id,
      action: "visual_annotation_submission.blocked",
      entityType: "visualAnnotationDraft",
      entityId: input.sampleId,
      metadata: {
        projectId: project.id,
        sampleId: input.sampleId,
        annotationSide,
        reason: input.reason
      },
      createdAt: now
    }));
  }

  async function getProjectMetrics(projectId, actor) {
    const project = await projectService.getProjectInternal(projectId);
    const projectRole = projectService.assertProjectRole(project, actor, ["annotator_a", "annotator_b", "adjudicator"]);
    const sides = ANNOTATOR_SIDES.includes(projectRole) ? [projectRole] : ANNOTATOR_SIDES;
    const db = await read();
    const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
    const drafts = (db.visualAnnotationDrafts || []).filter((draft) => draft.projectId === project.id);
    const submissions = currentSubmissions(
      (db.visualAnnotationSubmissions || []).filter((submission) => submission.projectId === project.id),
      drafts,
      sides
    );
    const auditLogs = (db.auditLogs || []).filter((event) => event.metadata?.projectId === project.id
      && sides.includes(event.metadata?.annotationSide));
    const result = {
      projectId: project.id,
      scope: ANNOTATOR_SIDES.includes(projectRole) ? "own" : "aggregate",
      progress: progress(samples, drafts, sides),
      medianImageTimeMs: median(submissions.map((submission) => Date.parse(submission.completedAt) - Date.parse(submission.startedAt))
        .filter((duration) => Number.isFinite(duration) && duration >= 0)),
      prefillModificationRates: fieldModificationRates(submissions),
      evidenceCompletionRate: evidenceCompletion(submissions),
      domainReturnCount: domainReturns(auditLogs, sides),
      submitBlockReasons: groupedReasons(
        auditLogs.filter((event) => event.action === "visual_annotation_submission.blocked"),
        (event) => event.metadata?.reason
      )
    };
    if (!ANNOTATOR_SIDES.includes(projectRole)) {
      const adjudications = (db.visualAnnotationAdjudications || []).filter((item) => item.projectId === project.id);
      result.abDisagreementRate = agreementRate(submissions, adjudications);
      result.adjudicationReasons = groupedReasons(adjudications, (item) => item.reason);
    }
    return clone(result);
  }

  return { getProjectMetrics, recordSubmissionBlock };
}

module.exports = { createVisualAnnotationMetricsService };
