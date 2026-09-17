const express = require("express");
const suiteOntologyPipelineService = require("../services/suiteOntologyPipelineService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

/**
 * The HTTP entry point for the "新套图生成" wizard.
 *
 * ## Why this is its own route rather than a third version of the existing suite route
 *
 * `POST /api/prompt-optimizations/:id/generate-suite` dispatches on `plan.pipelineVersion` through
 * `promptPipelineRegistry`. Reaching the suite pipeline through that route would mean registering a new
 * version inside the registry, which is shared code — and Gelly's standing rule is that the existing
 * chains keep a working fallback, so nothing in them changes, not even additively. A registry entry is a
 * change to a file every pipeline reads.
 *
 * This route therefore adds a branch **beside** the existing chains instead of inside one of them. It
 * reaches the shared executor the same way they do — `generationService.createGenerationJob` through the
 * service, then `generationRunner.enqueueGenerationJob` here — so all six image paths still run through
 * one runner, and nothing existing had to move to make room.
 *
 * Deleting the single `app.use` line that mounts this router removes the module entirely. That is the
 * point: the wizard can break without taking a working chain with it.
 *
 * ## Auth
 *
 * The role set is copied from the existing write routes (`admin` / `operator` / `designer`) rather than
 * invented, and ownership of the target task is checked inside the service, so a designer cannot generate
 * into a task they do not own.
 */
const writeRoles = ["admin", "operator", "designer"];

/**
 * 输入侧的提取端点。**目前没有前端调用它。**
 *
 * ## 它现在是什么
 *
 * 之前输入侧是一个大自由框 + 一次「解析」：用户随便写，这里把它整理成七个字段回显确认。那套方案已经放弃——
 * 提炼读错时用户拿到的字段跟他写的对不上，而可编辑回显只是把「静默失效」换成了「静默读错」。输入侧回到多个
 * 各自独立、各自写清楚的字段，前端不再调用这个端点。
 *
 * ## 为什么留着而不是删掉
 *
 * `extractSuiteInputs` 与这个端点本身是无害的：它不读任务、不建任务、不写任何 collection，只做「一段文本 →
 * 七个字段」。它有一套自己的回归覆盖（`verifySuiteOntologyPipeline.js` 的输入侧提取块），删掉会连带删掉那些
 * 已经验证过的行为，而保留它对既有链路没有任何影响。所以这里保留，并且在文档里说清楚它不再被界面使用，避免
 * 后来的人以为点了生成会经过它。
 *
 * ## Auth
 *
 * `writeRoles` 与上面的 `generate` 同一个集合，复制而不是另造。这个端点不碰任何任务，所以除了角色之外没有
 * 别的归属检查：它读请求体，返回字段。
 */
router.post("/parse-input", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await suiteOntologyPipelineService.extractSuiteInputs({ input: req.body || {} });
    sendSuccess(res, result, 200);
  } catch (error) {
    next(error);
  }
});

router.post("/generate", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await suiteOntologyPipelineService.generateSuiteFromInput({
      input: req.body || {},
      actorInput: req.currentUser
    });

    // Enqueued here rather than in the service, because enqueueing is what the route layer does for every
    // other chain (see the five existing `enqueueGenerationJob` call sites). Keeping that boundary means
    // the service stays testable without a running scheduler.
    result.jobs.filter((entry) => entry.jobId).forEach((entry) => generationRunner.enqueueGenerationJob(entry.jobId));

    sendSuccess(res, result, 200);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
