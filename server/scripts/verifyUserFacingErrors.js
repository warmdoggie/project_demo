const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const express = require("express");
const responseHelpers = require("../utils/response");
const { createHttpError } = require("../utils/errors");
const lifecycle = require("../../generationLifecycle");
const { skuSlotProgress } = require("../../skuImageWorkspace");
const { terminalFailureMessage } = require("../../singleOutputState");
const { createLatestOperationEpoch } = require("../../app");

async function main() {
  process.env.UPLOAD_MAX_SIZE = "10485760";
  process.env.UPLOAD_MAX_FILES = "8";
  const { uploadImages } = require("../middleware/upload");
  const app = express();
  let accepted = 0;
  app.post("/upload", uploadImages.array("files", 8), (_req, res) => {
    accepted += 1;
    res.json({ success: true });
  });
  const source = fs.readFileSync(require.resolve("../index"), "utf8");
  const start = source.indexOf("app.use(async (err, req, res, next) => {");
  const end = source.indexOf("\nconst ready =", start);
  assert.ok(start >= 0 && end > start);
  const logs = [];
  vm.runInNewContext(source.slice(start, end), {
    app: { use: (handler) => app.use((err, req, res, next) => Promise.resolve(handler(err, req, res, next)).catch(next)) },
    ...responseHelpers, isProduction: true,
    console: { error: (...args) => logs.push(args) },
    requestErrorCorrelation: () => ({}),
    sanitizeResponsePreview: (message) => message,
    recordErrorEventWithTimeout: async () => {}
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    for (const [bytes, status] of [[10485759, 200], [10485760, 413], [10485761, 413]]) {
      const form = new FormData();
      form.append("files", new Blob([Buffer.alloc(bytes)], { type: "image/png" }), "image.png");
      const result = await fetch(`${url}/upload`, { method: "POST", body: form });
      const payload = await result.json();
      assert.equal(result.status, status, "oversized uploads must be a clear client error, not a server crash");
      if (status === 413) {
        assert.equal(payload.error.code, "LIMIT_FILE_SIZE");
        assert.match(payload.error.message, /图片太大.*10 MB.*压缩.*重新上传/);
      }
    }
    assert.equal(accepted, 1, "rejected files must not reach storage or generation");
    assert.ok(logs.some((entry) => entry[1]?.message === "File too large"), "operator logs retain the original cause");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  const cases = [
    [Object.assign(new Error("Too many files"), { code: "LIMIT_FILE_COUNT" }), 400, /图片数量太多.*8/],
    [Object.assign(new Error("Unexpected field"), { code: "LIMIT_UNEXPECTED_FILE" }), 400, /上传.*不符合要求/],
    [createHttpError(400, "VALIDATION_ERROR", "Uploaded images exceed the total size limit", { limit: 26214400 }), 400, /总大小.*25 MB/],
    [createHttpError(400, "VALIDATION_ERROR", "Image file extension is not supported"), 400, /格式不支持.*JPG/],
    [createHttpError(400, "VALIDATION_ERROR", "Image metadata could not be read"), 400, /损坏.*重新导出/],
    [createHttpError(400, "VALIDATION_ERROR", "Image exceeds the maximum pixel count"), 400, /像素.*降低分辨率/],
    [createHttpError(401, "UNAUTHORIZED", "Login is required"), 401, /登录.*重新登录/],
    [createHttpError(401, "UNAUTHORIZED", "Invalid email or password"), 401, /邮箱或密码不正确.*重新输入/],
    [createHttpError(409, "CONFLICT", "email is already registered"), 409, /邮箱已被注册.*其他邮箱/],
    [createHttpError(403, "FORBIDDEN", "You do not have permission for this action"), 403, /权限.*管理员/],
    [createHttpError(503, "PRIVATE_OBJECT_UNAVAILABLE", "Private object is temporarily unavailable"), 503, /暂时无法读取.*稍后/],
    [createHttpError(409, "IMAGE_ASSET_UNAVAILABLE", "产品图文件已失效，请重新上传后再生成"), 409, /失效.*重新上传/],
    [createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation"), 409, /尚未确认.*确认.*生成/],
    [createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning"), 409, /分析和审核.*完成/],
    [createHttpError(400, "VALIDATION_ERROR", "internal field foo required"), 400, /输入.*检查/],
    [new Error("sensitive storage path /etc/private secret"), 500, /服务器.*暂时无法.*管理员/]
  ];
  for (const [error, expectedStatus, copy] of cases) {
    const response = responseHelpers.requestErrorResponse(error);
    assert.equal(response.status, expectedStatus);
    assert.match(response.message, copy);
    assert.doesNotMatch(response.message, /secret|\/etc\/|internal field/);
  }

  const categories = [
    ["network", /连接.*中断.*重试/], ["pre_tls_network", /连接.*中断.*重试/],
    ["rate_limit", /繁忙.*稍后/], ["authentication", /账号.*管理员/],
    ["validation", /图片或生成设置.*调整/], ["invalid_response", /未返回.*图片.*重试/],
    ["upstream", /生成服务.*异常.*重试/], ["unknown", /无法确认原因.*管理员/],
    ["product_fidelity", /图片已生成.*外观.*参考图.*保真/]
  ];
  for (const [failureCategory, copy] of categories) {
    const slot = { status: "failed", failureCategory, errorMessage: "secret raw provider response" };
    for (const text of [lifecycle.slotStatusCopy(slot), skuSlotProgress(slot).status,
      terminalFailureMessage({ job: { status: "failed", slots: [slot] } })]) {
      assert.match(text, copy);
      assert.doesNotMatch(text, /secret|raw provider/);
    }
  }
  assert.match(lifecycle.slotStatusCopy({ status: "failed", errorCode: "SUBMISSION_OUTCOME_UNKNOWN" }), /无法确认.*重复提交/);
  assert.match(lifecycle.slotStatusCopy({ status: "failed", failureCategory: "timeout", errorMessage: "generated image download timed out" }), /取回图片.*重试/);
  assert.match(lifecycle.slotStatusCopy({ status: "failed", failureCategory: "unknown", errorMessage: "apimart image generation failed with gpt-image-2: generated image download timed out" }), /取回图片.*重试/);
  assert.match(lifecycle.slotStatusCopy({ status: "failed", failureCategory: "proxy_unavailable" }), /连接.*管理员/);
  const appSource = fs.readFileSync(require.resolve("../../app"), "utf8");
  const requestSource = appSource.slice(appSource.indexOf("async function apiRequest(path, options = {}) {"),
    appSource.indexOf("\nconst errorEventConsole ="));
  for (const [fetch, copy] of [
    [async () => { throw new TypeError("Failed to fetch"); }, /网络连接.*检查网络/],
    [async () => ({ ok: false, status: 413, json: async () => { throw new Error("HTML response"); } }), /上传内容太大.*压缩/],
    [async () => ({ ok: false, status: 502, json: async () => { throw new Error("HTML response"); } }), /服务暂时无法连接.*稍后/]
  ]) {
    const request = vm.runInNewContext(`${requestSource}\napiRequest;`, {
      fetch, API_BASE_URL: "", unauthorizedSessionTransition() {},
      generationWorkspaceSessionEpoch: createLatestOperationEpoch()
    });
    await assert.rejects(request("/probe"), copy);
  }
  const apiRequest = vm.runInNewContext(`${requestSource}\napiRequest;`, {
    generationWorkspaceSessionEpoch: createLatestOperationEpoch(),
    fetch: async () => ({ ok: false, status: 413, json: async () => ({ error: {
      code: "LIMIT_FILE_SIZE", message: "图片太大，单张需小于 10 MB。请压缩图片后重新上传。"
    } }) }), API_BASE_URL: "", unauthorizedSessionTransition() {}
  });
  await assert.rejects(apiRequest("/upload"), (error) => error.status === 413
    && error.code === "LIMIT_FILE_SIZE" && error.message.includes("10 MB"));
  const suiteSource = fs.readFileSync(require.resolve("../../suiteStudio"), "utf8");
  const readableSuiteError = vm.runInNewContext(suiteSource.slice(suiteSource.indexOf("  function readableGenerationError(error) {"),
    suiteSource.indexOf("  function planningStepIndex(task) {")) + "\nreadableGenerationError;");
  assert.match(readableSuiteError({ status: 413, message: "图片太大，单张需小于 10 MB。请压缩图片后重新上传。" }), /图片太大.*10 MB.*压缩/);
  assert.match(readableSuiteError({ status: 403 }), /权限.*管理员/);
  assert.doesNotMatch(readableSuiteError({ status: 500, message: "Final provider request failed validation: secret" }), /secret|Final provider/);
  const mergeSuiteJob = vm.runInNewContext(suiteSource.slice(suiteSource.indexOf("    function assetForSlot(slot, assets) {"),
    suiteSource.indexOf("    function initialPollEntries(result) {")) + "\nmergeJobDetail;", {
    lifecycle, isTerminalJob: require("../../suiteStudio").isTerminalJob
  });
  assert.match(mergeSuiteJob({}, { status: "failed", slots: [{ status: "failed", failureCategory: "rate_limit", errorMessage: "secret" }] }, [], []).errorMessage, /繁忙.*稍后/);
  const revisionAsset = vm.runInNewContext(suiteSource.slice(suiteSource.indexOf("    function suiteRevisionAsset(detail) {"),
    suiteSource.indexOf("    async function submitSuiteRevision() {")) + "\nsuiteRevisionAsset;", {
    lifecycle, isTerminalJob: require("../../suiteStudio").isTerminalJob
  });
  assert.match(revisionAsset({ job: { status: "failed", slots: [{ status: "failed", failureCategory: "network", errorMessage: "secret" }] } }).errorMessage, /连接.*中断.*重试/);
  const conversationSource = fs.readFileSync(require.resolve("../../singleConversationWorkspace"), "utf8");
  const conversationError = vm.runInNewContext(conversationSource.slice(conversationSource.indexOf("  function generationFailureMessage(detail) {"),
    conversationSource.indexOf("  function cloneTurnSnapshot(turn) {")) + "\ngenerationFailureMessage;", { lifecycle });
  assert.match(conversationError({ job: { slots: [{ status: "failed", failureCategory: "rate_limit", errorMessage: "secret" }] } }), /繁忙.*稍后/);
  assert.doesNotMatch(lifecycle.summarizeRevisionResults([{ status: "rejected", reason: new Error("secret") }]).message, /secret/);
  assert.match(lifecycle.summarizeRevisionResults([{ status: "rejected", reason: Object.assign(
    new Error("图片太大，单张需小于 10 MB。请压缩图片后重新上传。"), { status: 413, code: "LIMIT_FILE_SIZE" }
  ) }]).message, /图片太大.*10 MB.*压缩/);
  assert.match(lifecycle.summarizeRevisionResults([{ status: "rejected", reason: Object.assign(
    new Error("上传内容太大，请压缩图片或减少图片数量后重新上传。"), { status: 413 }
  ) }]).message, /上传内容太大.*压缩/);
  await assert.rejects(require("../../templateApply").runTemplateLayerGeneration({
    layer: { id: "layer", prompt: "Edit image", assetUrl: "/image.png" }, randomUUID: () => "copy-probe",
    fetchImage: async () => ({ ok: true, blob: async () => new Blob(["image"]) }), prepareFile: async (blob) => blob,
    generationApi: {
      createTask: async () => ({ id: "task" }), createAssets: async () => [],
      createGeneration: async () => ({ job: { id: "job" } }),
      pollJob: async () => ({ job: { status: "failed", slots: [{ status: "failed", failureCategory: "rate_limit", lastErrorMessage: "secret" }] } })
    }
  }), /繁忙.*稍后/);
  console.log(JSON.stringify({ ok: true, uploadBoundaries: 3, requestErrorCategories: cases.length, generationErrorCategories: categories.length }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
