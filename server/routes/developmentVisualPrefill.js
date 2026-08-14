const express = require("express");
const { requireRoleAlways } = require("../middleware/auth");
const { createDevelopmentVisualPrefillService } = require("../services/developmentVisualPrefillService");
const { developmentVisualPrefillRunner } = require("../services/developmentVisualPrefillRunner");
const { assertDevelopmentAdmin } = require("../services/developmentVisualPrefillPolicy");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

function publicScalars(value, keys) {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(keys.flatMap((key) => {
    const child = value[key];
    return child === null || ["string", "number", "boolean"].includes(typeof child) ? [[key, child]] : [];
  }));
}

function publicStrings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function publicAnnotationValue(value) {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (Array.isArray(value)) return value.flatMap((item) => {
    const projected = publicAnnotationValue(item);
    return projected === undefined ? [] : [projected];
  });
  return undefined;
}

function publicAnnotationEntry(entry) {
  const projection = publicScalars(entry, ["fieldId", "state", "confidence", "note"]);
  const value = publicAnnotationValue(entry?.value);
  if (value !== undefined) projection.value = value;
  projection.evidenceRegions = Array.isArray(entry?.evidenceRegions)
    ? entry.evidenceRegions.map((region) => publicScalars(region, ["x", "y", "width", "height"]))
    : [];
  return projection;
}

function publicUsage(usage) {
  return publicScalars(usage, ["available", "promptTokens", "completionTokens", "totalTokens"]);
}

function publicValidationIssue(issue) {
  return publicScalars(issue, ["field", "issueType", "expected", "actual"]);
}

function publicAttempt(attempt) {
  const projection = publicScalars(attempt, [
    "attemptId", "recordedAt", "attemptNumber", "repairAttempt", "status", "contractVersion",
    "responseHash", "providerRequestId", "providerLatencyMs"
  ]);
  projection.responseKeys = publicStrings(attempt?.responseKeys);
  projection.validationIssues = Array.isArray(attempt?.validationIssues)
    ? attempt.validationIssues.map(publicValidationIssue).filter((issue) => issue.field && issue.issueType)
    : [];
  return projection;
}

function publicProvenance(provenance) {
  const projection = publicScalars(provenance, [
    "provider", "requestedModel", "resolvedModel", "finishReason", "providerRequestId",
    "contractVersion", "providerLatencyMs", "providerCallCount"
  ]);
  projection.usage = publicUsage(provenance?.usage);
  projection.providerRequestIds = publicStrings(provenance?.providerRequestIds);
  projection.attempts = Array.isArray(provenance?.attempts) ? provenance.attempts.map(publicAttempt) : [];
  return projection;
}

function publicModelResult(modelResult) {
  const projection = publicScalars(modelResult, ["repaired"]);
  projection.values = Array.isArray(modelResult?.values) ? modelResult.values.map(publicAnnotationEntry) : [];
  projection.provenance = publicProvenance(modelResult?.provenance);
  return projection;
}

function publicFailure(failure) {
  return publicScalars(failure, ["category", "retryable"]);
}

function publicApplicableField(field) {
  return {
    ...publicScalars(field, ["fieldId", "domainId", "nameZh", "dataType", "evidenceType", "errorSeverity"]),
    allowedValues: publicStrings(field?.allowedValues)
  };
}

function publicSample(sample) {
  const projection = publicScalars(sample, [
    "sampleId", "state", "attemptCount", "confirmedBy", "confirmedAt"
  ]);
  projection.applicableFields = Array.isArray(sample?.applicableFields)
    ? sample.applicableFields.map(publicApplicableField)
    : [];
  if (sample?.modelResult) projection.modelResult = publicModelResult(sample.modelResult);
  if (Array.isArray(sample?.finalValues)) projection.finalValues = sample.finalValues.map(publicAnnotationEntry);
  if (Array.isArray(sample?.reviewFlags)) projection.reviewFlags = sample.reviewFlags.map((flag) => ({
    ...publicScalars(flag, ["fieldId"]),
    reasons: publicStrings(flag?.reasons)
  }));
  if (Array.isArray(sample?.changedFieldIds)) projection.changedFieldIds = publicStrings(sample.changedFieldIds);
  if (sample?.failure) projection.failure = publicFailure(sample.failure);
  return projection;
}

function publicReport(report) {
  if (!report || typeof report !== "object") return null;
  const projection = publicScalars(report, [
    "id", "batchId", "projectId", "totalImageCount", "successfulImageCount", "failedImageCount",
    "humanConfirmedImageCount", "totalFieldCount", "reviewedFieldCount", "acceptedFieldCount",
    "changedFieldCount", "reviewRatio", "modificationRate", "provider", "requestedModel",
    "resolvedModel", "totalLatencyMs", "averageLatencyMs", "totalProviderCallCount", "createdBy", "createdAt"
  ]);
  projection.labels = publicStrings(report.labels);
  projection.usage = publicUsage(report.usage);
  projection.perImageMetrics = Array.isArray(report.perImageMetrics) ? report.perImageMetrics.map((metric) => ({
    ...publicScalars(metric, ["sampleId", "providerCallCount", "latencyMs"]),
    usage: publicUsage(metric?.usage)
  })) : [];
  projection.reviewReasonCounts = Object.fromEntries(Object.entries(report.reviewReasonCounts || {})
    .filter(([, count]) => Number.isFinite(count)));
  projection.failures = Array.isArray(report.failures) ? report.failures.map((failure) => ({
    ...publicScalars(failure, ["sampleId", "attemptCount"]),
    ...publicFailure(failure)
  })) : [];
  return projection;
}

function publicBatch(batch) {
  if (!batch || typeof batch !== "object") return null;
  const projection = publicScalars(batch, [
    "id", "projectId", "ontologyVersion", "smokeSampleId", "smokeApprovedBy", "smokeApprovedAt",
    "totalImageCount", "maxProviderCallsPerImage", "smokeMaxProviderCallCount", "projectedRemainingImageCount",
    "projectedRemainingProviderCallCount", "projectedRemainingCallCount", "createdAt", "updatedAt", "remainingApprovedBy",
    "remainingApprovedAt", "provider", "requestedModel", "resolvedModel", "reportId"
  ]);
  projection.samples = Array.isArray(batch.samples) ? batch.samples.map(publicSample) : [];
  if (batch.report) projection.report = publicReport(batch.report);
  return projection;
}

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function requireExactConfirmation(value, code, message) {
  if (value !== true) throw createHttpError(400, code, message);
}

function createDevelopmentVisualPrefillRouter({
  service = createDevelopmentVisualPrefillService(),
  runner = developmentVisualPrefillRunner,
  env = process.env
} = {}) {
  const router = express.Router({ mergeParams: true });

  function requireDevelopmentAdmin(req, res, next) {
    try {
      assertDevelopmentAdmin(req.currentUser, env);
      next();
    } catch (error) {
      next(error);
    }
  }

  router.use(requireRoleAlways("admin"), requireDevelopmentAdmin);

  router.post("/smoke", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirmPaidCall,
      "DEVELOPMENT_VISUAL_PAID_CALL_CONFIRMATION_REQUIRED",
      "Starting the development smoke call requires explicit confirmation"
    );
    const projectId = req.params.projectId;
    const batch = await service.startSmoke({ projectId, actor: req.currentUser });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicBatch(batch) }, 202);
  }));

  router.post("/approve-remaining", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirmRemainingCalls,
      "DEVELOPMENT_VISUAL_REMAINING_CONFIRMATION_REQUIRED",
      "Approving the remaining development calls requires explicit confirmation"
    );
    const projectId = req.params.projectId;
    const batch = await service.approveRemaining({ projectId, actor: req.currentUser });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicBatch(batch) }, 202);
  }));

  router.get("/", route(async (req, res) => {
    const batch = await service.getBatch({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { batch: publicBatch(batch) });
  }));

  router.post("/samples/:sampleId/retry", route(async (req, res) => {
    const projectId = req.params.projectId;
    const batch = await service.retrySample({
      projectId,
      sampleId: req.params.sampleId,
      actor: req.currentUser
    });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicBatch(batch) });
  }));

  router.patch("/samples/:sampleId/confirm", route(async (req, res) => {
    const batch = await service.confirmSample({
      projectId: req.params.projectId,
      sampleId: req.params.sampleId,
      actor: req.currentUser,
      values: req.body?.values,
      resolvedFieldIds: req.body?.resolvedFieldIds
    });
    sendSuccess(res, { batch: publicBatch(batch) });
  }));

  router.post("/bulk-confirm", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirm,
      "DEVELOPMENT_VISUAL_BULK_CONFIRMATION_REQUIRED",
      "Bulk confirmation requires explicit confirmation"
    );
    const batch = await service.bulkConfirmZeroException({
      projectId: req.params.projectId,
      actor: req.currentUser,
      confirm: req.body.confirm,
      sampleIds: req.body?.sampleIds
    });
    sendSuccess(res, { batch: publicBatch(batch) });
  }));

  router.post("/report", route(async (req, res) => {
    const report = await service.createReport({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { report: publicReport(report) });
  }));

  router.get("/report", route(async (req, res) => {
    const batch = await service.getBatch({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { report: publicReport(batch?.report || null) });
  }));

  return router;
}

const developmentVisualPrefillRouter = createDevelopmentVisualPrefillRouter();

module.exports = developmentVisualPrefillRouter;
module.exports.createDevelopmentVisualPrefillRouter = createDevelopmentVisualPrefillRouter;
