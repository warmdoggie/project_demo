const express = require("express");
const { requireAuthAlways } = require("../middleware/auth");
const { createVisualResearchService } = require("../services/visualResearchService");
const defaultRunner = require("../services/visualResearchRunner");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function wakeRunner(runner, runId) {
  Promise.resolve(runner.wake(runId)).catch(() => undefined);
}

function publicSnapshot(artifact) {
  return { payloadDigest: artifact.payloadDigest };
}

function createVisualResearchRouter({
  service = createVisualResearchService(),
  runner = defaultRunner
} = {}) {
  const router = express.Router();
  router.use(requireAuthAlways);

  router.post("/runs", route(async (req, res) => {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "modelConfig")
      || Object.prototype.hasOwnProperty.call(req.body || {}, "modelContract")) {
      throw createHttpError(400, "VISUAL_RESEARCH_MODEL_CONFIG_FORBIDDEN", "Visual research provider configuration is server-owned");
    }
    const run = await service.createRun({
      projectId: req.body?.projectId,
      researchQuestion: req.body?.researchQuestion,
      actor: req.currentUser
    });
    sendSuccess(res, { run }, 201);
  }));

  router.get("/runs/:runId", route(async (req, res) => {
    sendSuccess(res, { run: await service.getRunPublic(req.params.runId, req.currentUser) });
  }));

  router.post("/runs/:runId/quotes", route(async (req, res) => {
    const quote = await service.getOperationQuote({
      runId: req.params.runId,
      phase: req.body?.phase,
      sampleId: req.body?.sampleId,
      actor: req.currentUser
    });
    sendSuccess(res, { quote });
  }));

  router.post("/runs/:runId/smoke", route(async (req, res) => {
    const run = await service.approveSmoke({
      runId: req.params.runId,
      confirm: req.body?.confirm,
      quoteDigest: req.body?.quoteDigest,
      actor: req.currentUser
    });
    wakeRunner(runner, run.id);
    sendSuccess(res, { run }, 202);
  }));

  router.post("/runs/:runId/approve-remaining", route(async (req, res) => {
    const run = await service.approveRemaining({
      runId: req.params.runId,
      confirm: req.body?.confirm,
      quoteDigest: req.body?.quoteDigest,
      actor: req.currentUser
    });
    wakeRunner(runner, run.id);
    sendSuccess(res, { run }, 202);
  }));

  router.post("/runs/:runId/samples/:sampleId/retry", route(async (req, res) => {
    const run = await service.retryObservation({
      runId: req.params.runId,
      sampleId: req.params.sampleId,
      confirm: req.body?.confirm,
      quoteDigest: req.body?.quoteDigest,
      actor: req.currentUser
    });
    wakeRunner(runner, run.id);
    sendSuccess(res, { run }, 202);
  }));

  router.post("/runs/:runId/samples/:sampleId/exclude", route(async (req, res) => {
    const run = await service.excludeObservation({
      runId: req.params.runId,
      sampleId: req.params.sampleId,
      reason: req.body?.reason,
      actor: req.currentUser
    });
    sendSuccess(res, { run });
  }));

  router.post("/runs/:runId/synthesis/retry", route(async (req, res) => {
    const run = await service.retrySynthesis({
      runId: req.params.runId,
      confirm: req.body?.confirm,
      quoteDigest: req.body?.quoteDigest,
      actor: req.currentUser
    });
    wakeRunner(runner, run.id);
    sendSuccess(res, { run }, 202);
  }));

  router.put("/runs/:runId/rules/:ruleId/decision", route(async (req, res) => {
    const run = await service.recordRuleDecision({
      runId: req.params.runId,
      ruleId: req.params.ruleId,
      decision: req.body?.decision,
      editedStatement: req.body?.editedStatement,
      rationale: req.body?.rationale,
      actor: req.currentUser
    });
    sendSuccess(res, { run });
  }));

  router.post("/runs/:runId/publish", route(async (req, res) => {
    const knowledgeSnapshot = await service.publishKnowledge({ runId: req.params.runId, actor: req.currentUser });
    sendSuccess(res, { knowledgeSnapshot: publicSnapshot(knowledgeSnapshot) });
  }));

  router.post("/runs/:runId/compile-preview", route(async (req, res) => {
    const { generationApprovalRequired, ...constraintPreview } = await service.compileConstraintPreview({
      runId: req.params.runId,
      task: req.body?.task,
      actor: req.currentUser
    });
    sendSuccess(res, { constraintPreview, generationApprovalRequired });
  }));

  return router;
}

module.exports = createVisualResearchRouter();
module.exports.createVisualResearchRouter = createVisualResearchRouter;
