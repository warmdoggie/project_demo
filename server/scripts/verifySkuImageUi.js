const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const skuWorkspace = require("../../skuImageWorkspace.js");
const { createController, mount, openServerTask, skuProgressCopy, skuSlotProgress } = skuWorkspace;
const { dispatchGenerationWorkspace } = require("../../app.js");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const skuSource = fs.readFileSync(path.join(root, "skuImageWorkspace.js"), "utf8");
assert.ok(html.includes('id="skuImageCancelGeneration"') && html.includes("取消生成"), "SKU workspace exposes cancellation");
assert.ok(skuSource.includes("generation-cancellation") && skuSource.includes("async function cancelGeneration"), "SKU cancellation invalidates polling and calls the task endpoint");

global.DataTransfer = class TestDataTransfer {
  constructor() {
    const values = [];
    this.items = { add(file) { values.push(file); } };
    Object.defineProperty(this, "files", { get: () => values });
  }
};

class TestFormData {
  constructor() {
    this.entries = [];
  }

  append(name, value) {
    this.entries.push([name, value]);
  }
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function completedDetail(jobId, prefix = jobId) {
  return {
    job: { id: jobId, status: "succeeded" },
    versions: [1, 2].map((index) => ({ id: `${prefix}_v${index}`, assetId: `${prefix}_asset_${index}` })),
    assets: [1, 2].map((index) => ({ id: `${prefix}_asset_${index}`, url: `/${prefix}-${index}.png` }))
  };
}

function verifySkuTaskUsesSkuWorkspace() {
  assert.equal(typeof dispatchGenerationWorkspace, "function", "Generation workspace dispatch must support workflow-specific routing");
  const opened = [];
  const result = dispatchGenerationWorkspace(
    { task: { id: "task_sku", workflowType: "sku_image" } },
    { workspaceRef: { source: "server-task", id: "task_sku" } },
    {
      suite: () => opened.push("suite"),
      single: () => opened.push("single"),
      sku_image: (workspace) => {
        opened.push(`sku:${workspace.task.id}`);
        return "sku-opened";
      }
    }
  );
  assert.equal(result, "sku-opened");
  assert.deepEqual(opened, ["sku:task_sku"]);
  assert.throws(
    () => dispatchGenerationWorkspace({ task: { workflowType: "precision" } }, {}, {}),
    /Unsupported generation workflow type: precision/
  );
}

function verifyProgressCopy() {
  assert.equal(skuProgressCopy({ phase: "uploading" }), "正在上传商品参考图");
  assert.equal(skuProgressCopy({ phase: "submitting" }), "正在创建生成任务");
  assert.equal(
    skuProgressCopy({
      phase: "generating",
      groups: { texture: { job: { requestedCount: 2, completedCount: 1, failedCount: 0 } } }
    }),
    "已返回并保存 1/2 · APIMart 仍在生成"
  );
  assert.equal(
    skuProgressCopy({
      phase: "ready",
      groups: {
        texture: {
          job: { status: "succeeded", requestedCount: 2, completedCount: 2, failedCount: 0 },
          error: "不应覆盖终态汇总"
        }
      }
    }),
    "2 张均已返回并保存到历史"
  );
  assert.equal(
    skuProgressCopy({
      phase: "ready",
      groups: {
        texture: {
          job: { status: "partial_failed", requestedCount: 2, completedCount: 1, failedCount: 1 },
          error: "APIMart 拒绝了第 2 张图片"
        }
      }
    }),
    "已返回并保存 1/2 · 1 张失败"
  );
  assert.equal(
    skuProgressCopy({
      phase: "ready",
      groups: {
        texture: {
          job: { status: "failed", requestedCount: 2, completedCount: 0, failedCount: 2 },
          error: "APIMart 拒绝了两张图片"
        }
      }
    }),
    "已返回并保存 0/2 · 2 张失败"
  );
  assert.equal(
    skuProgressCopy({
      phase: "generating",
      groups: { texture: { phase: "generating", job: { id: "accepted_job" }, error: "" } }
    }),
    "已返回并保存 0/2 · 正在等待 APIMart 接受任务"
  );
  assert.equal(
    skuProgressCopy({
      phase: "generating",
      groups: {
        texture: {
          job: { requestedCount: 2, completedCount: 0, slots: [{ index: 1, status: "submitting" }] },
          error: ""
        }
      }
    }),
    "已返回并保存 0/2 · 正在向 APIMart 提交图片"
  );
  assert.equal(
    skuProgressCopy({
      phase: "generating",
      groups: {
        texture: {
          job: { requestedCount: 2, completedCount: 1, slots: [{ index: 2, status: "saving" }] },
          error: ""
        }
      }
    }),
    "已返回并保存 1/2 · 正在保存 APIMart 返回图片"
  );
  assert.equal(
    skuProgressCopy({
      phase: "generating",
      groups: {
        texture: {
          job: { requestedCount: 2, completedCount: 0, slots: [{ index: 1, status: "waiting_recovery" }] },
          error: ""
        }
      }
    }),
    "已返回并保存 0/2 · APIMart 查询中断，正在恢复"
  );
  assert.equal(
    skuProgressCopy({
      phase: "ready",
      groups: {
        texture: {
          phase: "failed",
          job: { id: "poll_error_job", requestedCount: 2, completedCount: 0, status: "running" },
          error: "查询 APIMart 结果失败，请重试"
        }
      }
    }),
    "查询 APIMart 结果失败，请重试"
  );
  assert.equal(
    skuProgressCopy({
      phase: "ready",
      groups: { texture: { phase: "failed", job: null, error: "创建生成任务失败，请重试" } }
    }),
    "创建生成任务失败，请重试"
  );

  assert.deepEqual(
    skuSlotProgress({ index: 2, status: "polling", upstreamTaskId: "task_apimart_2" }),
    { label: "结果 2", status: "任务已提交，正在等待 APIMart 生成结果", taskId: "task_apimart_2", tone: "active" }
  );
  assert.deepEqual(
    skuSlotProgress({ index: 1, status: "polling", upstreamTaskId: "task_apimart_1", providerProgress: 62 }),
    { label: "结果 1", status: "已生成 62% · 剩余 38%", taskId: "task_apimart_1", tone: "active" }
  );
  assert.deepEqual(
    [
      skuSlotProgress({ index: 1, status: "polling", upstreamTaskId: "task_apimart_1", providerProgress: 62 }).status,
      skuSlotProgress({ index: 2, status: "polling", upstreamTaskId: "task_apimart_2", providerProgress: 29 }).status
    ],
    ["已生成 62% · 剩余 38%", "已生成 29% · 剩余 71%"]
  );
  assert.deepEqual(
    [
      skuSlotProgress({ index: 1, status: "polling", upstreamTaskId: "task_valid", providerProgress: 62 }).status,
      skuSlotProgress({ index: 2, status: "polling", upstreamTaskId: "task_missing" }).status,
      skuSlotProgress({ index: 3, status: "polling", upstreamTaskId: "task_invalid", providerProgress: "29" }).status
    ],
    [
      "已生成 62% · 剩余 38%",
      "任务已提交，正在等待 APIMart 生成结果",
      "任务已提交，正在等待 APIMart 生成结果"
    ]
  );
  assert.equal(
    skuSlotProgress({ index: 1, status: "waiting_recovery", upstreamTaskId: "task_recovery_progress", providerProgress: 62 }).status,
    "APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交"
  );
  assert.equal(
    skuSlotProgress({ index: 1, status: "saving", upstreamTaskId: "task_saving_progress", providerProgress: 100 }).status,
    "正在保存图片"
  );
  assert.deepEqual(
    skuSlotProgress({ index: 1, status: "waiting_recovery", upstreamTaskId: "task_recovery_1" }),
    {
      label: "结果 1",
      status: "APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交",
      taskId: "task_recovery_1",
      tone: "active"
    }
  );
  assert.deepEqual(
    skuSlotProgress({
      index: 1,
      status: "failed",
      failureCategory: "timeout",
      errorMessage: "包含 secret-without-task-id 的上游超时"
    }),
    {
      label: "结果 1",
      status: "连接图片生成服务超时，请稍后重试",
      taskId: "",
      tone: "failed"
    }
  );
  assert.deepEqual(
    skuSlotProgress({
      index: 2,
      status: "failed",
      failureCategory: "timeout",
      providerStatus: "timeout",
      upstreamTaskId: "task_timeout_accepted",
      errorMessage: "包含 secret-after-acceptance 的查询超时"
    }),
    {
      label: "结果 2",
      status: "生成超过 6 分钟，请重试",
      taskId: "task_timeout_accepted",
      tone: "failed"
    }
  );
  const contentPolicyProgress = skuSlotProgress({
    index: 1,
    status: "failed",
    failureCategory: "content_policy",
    errorMessage: "Please try a new call. Your current call may be flagged as containing prohibited words or images."
  });
  assert.equal(contentPolicyProgress.status, "输入图片或描述可能触发供应商内容审核，请调整后重试");
  assert.doesNotMatch(contentPolicyProgress.status, /prohibited words or images|flagged as containing/i);
  assert.equal(
    skuSlotProgress({
      index: 1,
      status: "failed",
      lastErrorMessage: "旧的暂时性网络错误",
      errorMessage: "APIMart 最终拒绝了图片"
    }).status,
    "图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。"
  );
  assert.equal(skuSlotProgress({ index: 1, status: "submitting" }).taskId, "");
}

function createScenario(pollJobOverride) {
  const requests = [];
  const failures = { task: 0, upload: 0, generation: 0 };
  let taskCount = 0;
  let generationCount = 0;
  const request = async (url, options = {}) => {
    requests.push({ url, method: options.method, body: options.body });
    if (url === "/api/tasks") {
      if (failures.task > 0) {
        failures.task -= 1;
        throw new Error("task creation failed");
      }
      taskCount += 1;
      return { task: { id: `task_${taskCount}` } };
    }
    const upload = url.match(/^\/api\/tasks\/(task_\d+)\/assets\/upload$/);
    if (upload) {
      if (failures.upload > 0) {
        failures.upload -= 1;
        throw new Error("upload failed");
      }
      return { assets: [{ id: `${upload[1]}_asset` }] };
    }
    const generation = url.match(/^\/api\/sku-images\/(task_\d+)\/generations$/);
    if (generation) {
      if (failures.generation > 0) {
        failures.generation -= 1;
        throw new Error("generation creation failed");
      }
      generationCount += 1;
      return { jobs: [{ kind: "texture", job: { id: `${generation[1]}_generation_${generationCount}` } }] };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = pollJobOverride || (async ({ jobId, fetchJob, onUpdate }) => {
    await fetchJob(jobId);
    const detail = completedDetail(jobId);
    onUpdate(detail);
    return detail;
  });
  return {
    controller: createController({ request, pollJob, createFormData: () => new TestFormData() }),
    failures,
    requests
  };
}

async function verifyServerTaskRestorationAndRetry() {
  const requests = [];
  const controller = createController({
    request: async (url, options = {}) => {
      requests.push({ url, body: options.body });
      if (url === "/api/sku-images/task_sku/generations") {
        return { jobs: [{ kind: "texture", job: { id: "job_retry", imageType: "sku", status: "queued" } }] };
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    pollJob: async ({ jobId, onUpdate }) => {
      const detail = completedDetail(jobId, "retry");
      onUpdate(detail);
      return detail;
    },
    createFormData: () => new TestFormData()
  });
  assert.equal(typeof controller.restoreServerTask, "function", "SKU controller must restore an existing server task");

  await controller.restoreServerTask({
    task: {
      id: "task_sku",
      workflowType: "sku_image",
      brief: {
        skuImagePrompt: "Keep the package exact and add a coral texture swatch.",
        skuImageOptions: { repairProductDefects: true },
        skuImageFacts: {
          productType: "lip gloss",
          skuName: "03 Coral",
          colorDescription: "warm coral",
          colorValue: "#ef725d",
          textureType: "glossy",
          notes: "white background"
        }
      }
    },
    jobs: [{
      id: "job_failed",
      taskId: "task_sku",
      imageType: "sku",
      status: "failed",
      requestedCount: 2,
      completedCount: 1,
      failedCount: 1,
      slots: [{ index: 2, status: "failed", errorMessage: "provider rejected result" }]
    }],
    versions: [{ id: "version_1", jobId: "job_failed", assetId: "result_1", imageType: "sku" }],
    assets: [
      { id: "product_1", type: "product_white_bg", url: "/product.png" },
      { id: "result_1", type: "generated", url: "/result.png" }
    ]
  });

  const restored = controller.getState();
  assert.equal(restored.taskId, "task_sku");
  assert.equal(restored.userPrompt, "Keep the package exact and add a coral texture swatch.");
  assert.equal(restored.repairProductDefects, true);
  assert.deepEqual(restored.facts, {
    productType: "lip gloss",
    skuName: "03 Coral",
    colorDescription: "warm coral",
    colorValue: "#ef725d",
    textureType: "glossy",
    notes: "white background"
  });
  assert.deepEqual(restored.assets.map((asset) => asset.id), ["product_1"]);
  assert.equal(restored.groups.texture.job.id, "job_failed");
  assert.deepEqual(restored.groups.texture.versions.map((version) => version.id), ["version_1"]);
  assert.deepEqual(restored.groups.texture.assets.map((asset) => asset.id), ["result_1"]);
  assert.equal(restored.groups.texture.phase, "failed");

  await controller.regenerate();
  const retry = requests.find((request) => request.url === "/api/sku-images/task_sku/generations");
  assert.deepEqual(retry.body.assetIds, ["product_1"]);
  assert.equal(retry.body.userPrompt, "Keep the package exact and add a coral texture swatch.");
  assert.equal(retry.body.repairProductDefects, true);
  assert.equal(retry.body.modelConfig.quality, "high");
}

async function verifySafeSimplifiedRetryIsExplicit() {
  const requests = [];
  const controller = createController({
    request: async (url, options = {}) => {
      requests.push({ url, body: options.body });
      return { jobs: [{ kind: "texture", job: { id: `job_retry_${requests.length}`, status: "queued" } }] };
    },
    pollJob: async ({ jobId, onUpdate }) => {
      const detail = completedDetail(jobId, "safe-retry");
      onUpdate(detail);
      return detail;
    }
  });
  await controller.restoreServerTask({
    task: {
      id: "task_policy",
      workflowType: "sku_image",
      brief: {
        skuImagePrompt: "Artist free text that must be omitted by the safe compiler.",
        skuImageFacts: {
          productType: "lip gloss",
          skuName: "03 Coral",
          colorDescription: "warm coral",
          textureType: "glossy",
          notes: "artist notes"
        }
      }
    },
    jobs: [{
      id: "job_policy",
      imageType: "sku",
      status: "failed",
      requestedCount: 2,
      failedCount: 2,
      slots: [{ index: 1, status: "failed", failureCategory: "content_policy" }]
    }],
    versions: [],
    assets: [{ id: "product_policy", type: "product_white_bg", url: "/product-policy.png" }]
  });

  assert.equal(typeof controller.retryCurrentInput, "function");
  await controller.retryCurrentInput();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.userPrompt, "Artist free text that must be omitted by the safe compiler.");
  assert.deepEqual(requests[0].body.facts, {
    productType: "lip gloss",
    skuName: "03 Coral",
    colorDescription: "warm coral",
    colorValue: "",
    textureType: "glossy",
    notes: "artist notes"
  });
  assert.deepEqual(requests[0].body.assetIds, ["product_policy"]);
  assert.equal(Object.hasOwn(requests[0].body, "safeSimplified"), false);
  assert.equal(typeof requests[0].body.idempotencyKey, "string");
}

async function verifyRestoredLiveTaskPollIgnoresStaleCompletion() {
  const completion = createDeferred();
  let polledJobId = null;
  const controller = createController({
    request: async () => { throw new Error("The poll double owns external fetching"); },
    pollJob: async ({ jobId, onUpdate }) => {
      polledJobId = jobId;
      const detail = await completion.promise;
      onUpdate(detail);
      return detail;
    }
  });
  const openingTaskA = controller.restoreServerTask({
    task: {
      id: "task_A",
      workflowType: "sku_image",
      brief: { skuImagePrompt: "Task A", skuImageFacts: { skuName: "A" } }
    },
    jobs: [{ id: "job_A", imageType: "sku", status: "running", requestedCount: 2 }],
    versions: [],
    assets: [{ id: "product_A", type: "product_white_bg", url: "/a.png" }]
  });
  await Promise.resolve();
  assert.equal(polledJobId, "job_A", "Opening a live SKU task must continue its latest generation poll");

  await controller.restoreServerTask({
    task: {
      id: "task_B",
      workflowType: "sku_image",
      brief: { skuImagePrompt: "Task B", skuImageFacts: { skuName: "B" } }
    },
    jobs: [{ id: "job_B", imageType: "sku", status: "succeeded", requestedCount: 2, completedCount: 2 }],
    versions: [
      { id: "version_B_1", jobId: "job_B", assetId: "result_B_1", imageType: "sku" },
      { id: "version_B_2", jobId: "job_B", assetId: "result_B_2", imageType: "sku" }
    ],
    assets: [
      { id: "product_B", type: "product_white_bg", url: "/b.png" },
      { id: "result_B_1", type: "generated", url: "/b-1.png" },
      { id: "result_B_2", type: "generated", url: "/b-2.png" }
    ]
  });
  completion.resolve(completedDetail("job_A", "stale_A"));
  await openingTaskA;

  const current = controller.getState();
  assert.equal(current.taskId, "task_B");
  assert.equal(current.groups.texture.job.id, "job_B");
  assert.deepEqual(current.groups.texture.versions.map((version) => version.id), ["version_B_1", "version_B_2"]);
}

async function verifyResetClearsRestoredTask() {
  const controller = createController({
    request: async () => { throw new Error("No request expected for completed restoration"); },
    pollJob: async () => { throw new Error("No poll expected for completed restoration"); }
  });
  await controller.restoreServerTask({
    task: {
      id: "task_sku_old", workflowType: "sku_image",
      brief: {
        skuImagePrompt: "Glossy rose texture",
        skuImageFacts: { skuName: "03 Rose", colorDescription: "dusty rose" }
      }
    },
    jobs: [{ id: "job_old", imageType: "sku", status: "succeeded", requestedCount: 2, completedCount: 2 }],
    versions: [{ id: "version_old", jobId: "job_old", assetId: "result_old", imageType: "sku" }],
    assets: [
      { id: "asset_product", type: "product_white_bg", url: "/old.png" },
      { id: "result_old", type: "generated", url: "/result-old.png" }
    ]
  });

  const blank = controller.reset();
  assert.equal(blank.taskId, null);
  assert.equal(blank.userPrompt, "");
  assert.deepEqual(blank.assets, []);
  assert.deepEqual(blank.facts, {
    productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: ""
  });
  assert.equal(blank.phase, "idle");
  assert.equal(blank.groups.texture.job, null);
  assert.deepEqual(blank.groups.texture.versions, []);
}

async function verifyResetIgnoresLateOldPoll() {
  const pollStarted = createDeferred();
  const oldPoll = createDeferred();
  const controller = createController({
    request: async () => { throw new Error("The poll double owns external fetching"); },
    pollJob: async ({ onUpdate }) => {
      pollStarted.resolve();
      const detail = await oldPoll.promise;
      onUpdate(detail);
      return detail;
    }
  });
  const restoring = controller.restoreServerTask({
    task: {
      id: "task_sku_old", workflowType: "sku_image",
      brief: { skuImagePrompt: "Old task", skuImageFacts: { skuName: "Old" } }
    },
    jobs: [{ id: "job_old", imageType: "sku", status: "running", requestedCount: 2 }],
    versions: [],
    assets: [{ id: "product_old", type: "product_white_bg", url: "/old.png" }]
  });
  await pollStarted.promise;
  controller.reset();
  oldPoll.resolve(completedDetail("job_old", "late_old"));
  await restoring;

  const latest = controller.getState();
  assert.equal(latest.taskId, null);
  assert.deepEqual(latest.groups.texture.versions, []);
}

async function verifySubmittingGenerationTransition() {
  const generationAcceptance = createDeferred();
  const generationRequested = createDeferred();
  const pollCompletion = createDeferred();
  const pollStarted = createDeferred();
  const request = async (url) => {
    if (url === "/api/tasks") return { task: { id: "task_transition" } };
    if (url === "/api/tasks/task_transition/assets/upload") return { assets: [{ id: "transition_asset" }] };
    if (url === "/api/sku-images/task_transition/generations") {
      generationRequested.resolve();
      return generationAcceptance.promise;
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async () => {
      pollStarted.resolve();
      return pollCompletion.promise;
    },
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "transition.png" }]);
  controller.setPrompt("Show honest generation progress.");
  const pending = controller.generate();
  await generationRequested.promise;
  assert.equal(controller.getState().phase, "submitting");
  assert.equal(controller.getState().message, "正在提交生成任务…");
  assert.equal(skuProgressCopy(controller.getState()), "正在创建生成任务");

  generationAcceptance.resolve({ jobs: [{ kind: "texture", job: { id: "transition_job" } }] });
  await pollStarted.promise;
  assert.equal(controller.getState().phase, "generating");
  assert.equal(controller.getState().message, "正在生成 2 张 SKU 图…");
  assert.equal(controller.getState().groups.texture.job.id, "transition_job");
  assert.equal(
    skuProgressCopy(controller.getState()),
    "已返回并保存 0/2 · 正在等待 APIMart 接受任务"
  );

  pollCompletion.resolve(completedDetail("transition_job"));
  await pending;
  assert.equal(controller.getState().phase, "ready");
  assert.equal(controller.getState().message, "");
}

async function verifyOneClickTextureLifecycle() {
  const { controller, requests } = createScenario();
  const primaryFile = { name: "primary.png" };
  controller.setFiles([primaryFile]);
  controller.setPrompt("Create a clean translucent texture swatch.");
  await controller.generate();

  assert.ok(requests.some((item) => item.url === "/api/tasks"));
  assert.ok(requests.some((item) => item.url.endsWith("/assets/upload")));
  assert.equal(requests.filter((item) => item.url.endsWith("/prefill")).length, 0);
  assert.deepEqual(requests.find((item) => item.url === "/api/tasks").body.imageTypes, ["sku"]);
  const upload = requests.find((item) => item.url.endsWith("/assets/upload"));
  assert.equal(upload.body.entries.filter(([name]) => name === "files").length, 1);
  const generation = requests.find((item) => item.url.endsWith("/generations"));
  assert.deepEqual(generation.body.kinds, ["texture"]);
  assert.equal(generation.body.userPrompt, "Create a clean translucent texture swatch.");
  assert.equal(generation.body.repairProductDefects, false,
    "The original strong-constraint path must remain the default");
  assert.equal(generation.body.modelConfig.quality, "draft",
    "Default SKU generation must retain its original draft quality");
  const firstIdempotencyKey = generation.body.idempotencyKey;
  assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), [
    "task_1_generation_1_v1",
    "task_1_generation_1_v2"
  ]);

  requests.length = 0;
  await controller.regenerate();
  assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 0);
  assert.equal(requests.filter((item) => item.url.endsWith("/assets/upload")).length, 0);
  assert.equal(requests.filter((item) => item.url.endsWith("/generations")).length, 1);
  const regeneration = requests.find((item) => item.url.endsWith("/generations"));
  assert.deepEqual(regeneration.body.kinds, ["texture"]);
  assert.notEqual(regeneration.body.idempotencyKey, firstIdempotencyKey);

  for (const legacyMethod of ["prepare", "setIncludeModel", "select", "save"]) {
    assert.equal(controller[legacyMethod], undefined, `Legacy controller API remains: ${legacyMethod}`);
  }
  assert.equal(controller.getState().groups.model, undefined);
  assert.equal(controller.getState().selected, undefined);
}

async function verifyOptionalDefectRepairModule() {
  const { controller, requests } = createScenario();
  controller.setFiles([{ name: "defect-repair.png" }]);
  controller.setPrompt("Remove surface defects and add a texture swatch.");
  assert.equal(controller.getState().repairProductDefects, false);
  controller.setRepairProductDefects(true);
  assert.equal(controller.getState().repairProductDefects, true);

  await controller.generate();

  const generation = requests.find((item) => item.url.endsWith("/generations"));
  assert.equal(generation.body.repairProductDefects, true);
  assert.equal(generation.body.modelConfig.quality, "high",
    "The optional defect-repair module must use high quality for fine surface details");
}

async function verifyUploadFailureRetainsInputsForRetry() {
  for (const failurePoint of ["task", "upload"]) {
    const { controller, failures, requests } = createScenario();
    controller.setFiles([{ name: `${failurePoint}.png` }]);
    controller.setPrompt("Retry this exact prompt.");
    failures[failurePoint] = 1;

    await assert.rejects(controller.generate(), new RegExp(failurePoint === "task" ? "task creation failed" : "upload failed"));
    assert.equal(controller.getState().userPrompt, "Retry this exact prompt.");
    assert.equal(controller.getState().taskId, null);
    assert.deepEqual(controller.getState().assets, []);

    await controller.generate();
    assert.equal(controller.getState().groups.texture.phase, "ready");
    assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 2);
    assert.equal(requests.filter((item) => item.url.endsWith("/generations")).length, 1);
  }
}

async function verifyResetDuringUploadStillSubmitsOwningTask() {
  const upload = createDeferred();
  const requests = [];
  const accepted = [];
  const controller = createController({
    createFormData: () => new TestFormData(),
    onSubmissionAccepted: (result) => accepted.push(result.jobs[0].job.id),
    request: async (url, options = {}) => {
      requests.push({ url, body: options.body });
      if (url === "/api/tasks") return { task: { id: "task_background" } };
      if (url === "/api/tasks/task_background/assets/upload") return upload.promise;
      if (url === "/api/sku-images/task_background/generations") {
        return { jobs: [{ kind: "texture", job: { id: "job_background" } }] };
      }
      throw new Error(`Unexpected background SKU request: ${url}`);
    },
    pollJob: async () => { throw new Error("A detached SKU submission must not poll through the new workspace"); }
  });
  controller.setFiles([{ name: "background.png" }]);
  controller.setPrompt("Generate two background-safe SKU images.");

  const generation = controller.generate();
  await new Promise((resolve) => setImmediate(resolve));
  controller.reset();
  upload.resolve({ assets: [{ id: "asset_background" }] });
  await generation;

  assert.deepEqual(requests.map(({ url }) => url), [
    "/api/tasks",
    "/api/tasks/task_background/assets/upload",
    "/api/sku-images/task_background/generations"
  ]);
  assert.equal(controller.getState().phase, "idle", "Detached submission cannot replace the new workspace projection");
  assert.equal(controller.getState().taskId, null);
  assert.deepEqual(accepted, ["job_background"]);
}

async function verifyTaskCreationNotifiesSidebarBeforeUploadFinishes() {
  const upload = createDeferred();
  const created = [];
  const controller = createController({
    createFormData: () => new TestFormData(),
    onTaskCreated: (task) => created.push(task.id),
    request: async (url) => {
      if (url === "/api/tasks") return { task: { id: "task_visible_while_uploading" } };
      if (url === "/api/tasks/task_visible_while_uploading/assets/upload") return upload.promise;
      throw new Error(`Unexpected early-sidebar request: ${url}`);
    },
    pollJob: async () => { throw new Error("No poll expected while upload is pending"); }
  });
  controller.setFiles([{ name: "visible.png" }]);
  controller.setPrompt("Show this task in the sidebar as soon as it exists.");

  const generation = controller.generate();
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.deepEqual(created, ["task_visible_while_uploading"]);
  } finally {
    controller.reset();
    upload.resolve({ assets: [{ id: "asset_visible" }] });
    await generation;
  }
}

async function verifyAcceptedSidebarRefreshDoesNotDelayGeneratingProjection() {
  const sidebarRefresh = createDeferred();
  const pollCompletion = createDeferred();
  let acceptedNotifications = 0;
  let pollStarted = false;
  const controller = createController({
    createFormData: () => new TestFormData(),
    onSubmissionAccepted: () => {
      acceptedNotifications += 1;
      return sidebarRefresh.promise;
    },
    request: async (url) => {
      if (url === "/api/tasks") return { task: { id: "task_nonblocking_sidebar" } };
      if (url === "/api/tasks/task_nonblocking_sidebar/assets/upload") return { assets: [{ id: "asset_nonblocking_sidebar" }] };
      if (url === "/api/sku-images/task_nonblocking_sidebar/generations") {
        return { jobs: [{ kind: "texture", job: { id: "job_nonblocking_sidebar" } }] };
      }
      throw new Error(`Unexpected nonblocking-sidebar request: ${url}`);
    },
    pollJob: async () => {
      pollStarted = true;
      return pollCompletion.promise;
    }
  });
  controller.setFiles([{ name: "nonblocking.png" }]);
  controller.setPrompt("Keep generating while the sidebar refreshes.");

  const generation = controller.generate();
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(acceptedNotifications, 1);
    assert.equal(controller.getState().phase, "generating");
    assert.equal(pollStarted, true);
  } finally {
    sidebarRefresh.resolve();
    pollCompletion.resolve(completedDetail("job_nonblocking_sidebar", "task_nonblocking_sidebar"));
    await generation;
  }
}

async function verifyGenerationCreationRetryReusesUpload() {
  const { controller, failures, requests } = createScenario();
  controller.setFiles([{ name: "generation.png" }]);
  controller.setPrompt("Retry generation without another upload.");
  failures.generation = 1;

  await assert.rejects(controller.generate(), /generation creation failed/);
  assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 1);
  assert.equal(requests.filter((item) => item.url.endsWith("/assets/upload")).length, 1);
  assert.ok(controller.getState().taskId);
  assert.equal(controller.getState().assets.length, 1);

  await controller.generate();
  assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 1);
  assert.equal(requests.filter((item) => item.url.endsWith("/assets/upload")).length, 1);
  assert.equal(requests.filter((item) => item.url.endsWith("/generations")).length, 2);
  assert.equal(controller.getState().groups.texture.phase, "ready");
}

async function verifyFileReplacementInvalidatesUpload() {
  const staleUpload = createDeferred();
  const staleUploadStarted = createDeferred();
  let taskCount = 0;
  const request = async (url, options = {}) => {
    if (url === "/api/tasks") {
      taskCount += 1;
      return { task: { id: taskCount === 1 ? "task_A" : "task_B" } };
    }
    if (url === "/api/tasks/task_A/assets/upload") {
      staleUploadStarted.resolve();
      return staleUpload.promise;
    }
    if (url === "/api/tasks/task_B/assets/upload") return { assets: [{ id: "task_B_asset" }] };
    if (url === "/api/sku-images/task_B/generations") {
      assert.deepEqual(options.body.assetIds, ["task_B_asset"]);
      return { jobs: [{ kind: "texture", job: { id: "task_B_job" } }] };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async ({ jobId }) => completedDetail(jobId, "task_B"),
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "task-a.png" }]);
  controller.setPrompt("Preserve my prompt.");
  const staleGeneration = controller.generate();
  await staleUploadStarted.promise;

  controller.setFiles([{ name: "task-b.png" }]);
  await controller.generate();
  staleUpload.resolve({ assets: [{ id: "task_A_asset" }] });
  await staleGeneration;

  const state = controller.getState();
  assert.equal(state.taskId, "task_B");
  assert.equal(state.userPrompt, "Preserve my prompt.");
  assert.deepEqual(state.assets, [{ id: "task_B_asset" }]);
  assert.deepEqual(state.groups.texture.versions.map((version) => version.id), ["task_B_v1", "task_B_v2"]);
}

async function verifyFileReplacementInvalidatesGeneration() {
  const staleRequest = createDeferred();
  const staleRequestStarted = createDeferred();
  let taskCount = 0;
  const request = async (url, options = {}) => {
    if (url === "/api/tasks") {
      taskCount += 1;
      return { task: { id: taskCount === 1 ? "task_A" : "task_B" } };
    }
    const upload = url.match(/^\/api\/tasks\/(task_[AB])\/assets\/upload$/);
    if (upload) return { assets: [{ id: `${upload[1]}_asset` }] };
    if (url === "/api/sku-images/task_A/generations") {
      staleRequestStarted.resolve();
      return staleRequest.promise;
    }
    if (url === "/api/sku-images/task_B/generations") {
      assert.deepEqual(options.body.assetIds, ["task_B_asset"]);
      return { jobs: [{ kind: "texture", job: { id: "task_B_job" } }] };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async ({ jobId }) => completedDetail(jobId, jobId.startsWith("task_A") ? "task_A" : "task_B"),
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "task-a.png" }]);
  controller.setPrompt("Current prompt.");
  const staleGeneration = controller.generate();
  await staleRequestStarted.promise;

  controller.setFiles([{ name: "task-b.png" }]);
  await controller.generate();
  staleRequest.resolve({ jobs: [{ kind: "texture", job: { id: "task_A_job" } }] });
  await staleGeneration;

  const state = controller.getState();
  assert.equal(state.taskId, "task_B");
  assert.deepEqual(state.groups.texture.versions.map((version) => version.id), ["task_B_v1", "task_B_v2"]);
}

async function verifyStaleGenerationRequestRejectionIsIgnored() {
  const staleRequest = createDeferred();
  const staleRequestStarted = createDeferred();
  let taskCount = 0;
  const request = async (url) => {
    if (url === "/api/tasks") {
      taskCount += 1;
      return { task: { id: taskCount === 1 ? "task_A" : "task_B" } };
    }
    const upload = url.match(/^\/api\/tasks\/(task_[AB])\/assets\/upload$/);
    if (upload) return { assets: [{ id: `${upload[1]}_asset` }] };
    if (url === "/api/sku-images/task_A/generations") {
      staleRequestStarted.resolve();
      return staleRequest.promise;
    }
    if (url === "/api/sku-images/task_B/generations") return { jobs: [{ kind: "texture", job: { id: "task_B_job" } }] };
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async ({ jobId }) => completedDetail(jobId, "task_B"),
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "task-a.png" }]);
  controller.setPrompt("Ignore stale request failures.");
  const staleGeneration = controller.generate();
  await staleRequestStarted.promise;

  controller.setFiles([{ name: "task-b.png" }]);
  await controller.generate();
  staleRequest.reject(new Error("stale generation request failed"));
  await staleGeneration;

  assert.equal(controller.getState().taskId, "task_B");
  assert.equal(controller.getState().groups.texture.phase, "ready");
  assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), ["task_B_v1", "task_B_v2"]);
}

async function verifyStalePollRejectionsAreIgnored() {
  {
    const stalePoll = createDeferred();
    const stalePollStarted = createDeferred();
    let taskCount = 0;
    const request = async (url) => {
      if (url === "/api/tasks") {
        taskCount += 1;
        return { task: { id: taskCount === 1 ? "task_A" : "task_B" } };
      }
      const upload = url.match(/^\/api\/tasks\/(task_[AB])\/assets\/upload$/);
      if (upload) return { assets: [{ id: `${upload[1]}_asset` }] };
      const generation = url.match(/^\/api\/sku-images\/(task_[AB])\/generations$/);
      if (generation) return { jobs: [{ kind: "texture", job: { id: `${generation[1]}_job` } }] };
      if (url.startsWith("/api/generation-jobs/")) return {};
      throw new Error(`Unexpected request: ${url}`);
    };
    const controller = createController({
      request,
      pollJob: async ({ jobId }) => {
        if (jobId === "task_A_job") {
          stalePollStarted.resolve();
          return stalePoll.promise;
        }
        return completedDetail(jobId, "task_B");
      },
      createFormData: () => new TestFormData()
    });
    controller.setFiles([{ name: "task-a.png" }]);
    controller.setPrompt("Ignore a replaced file poll.");
    const staleGeneration = controller.generate();
    await stalePollStarted.promise;

    controller.setFiles([{ name: "task-b.png" }]);
    await controller.generate();
    stalePoll.reject(new Error("stale poll failed"));
    await staleGeneration;

    assert.equal(controller.getState().taskId, "task_B");
    assert.equal(controller.getState().groups.texture.phase, "ready");
    assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), ["task_B_v1", "task_B_v2"]);
  }

  {
    const olderPoll = createDeferred();
    const olderPollStarted = createDeferred();
    let generationCount = 0;
    const request = async (url) => {
      if (url === "/api/tasks") return { task: { id: "task_regen" } };
      if (url === "/api/tasks/task_regen/assets/upload") return { assets: [{ id: "task_regen_asset" }] };
      if (url === "/api/sku-images/task_regen/generations") {
        generationCount += 1;
        return { jobs: [{ kind: "texture", job: { id: `generation_${generationCount}` } }] };
      }
      if (url.startsWith("/api/generation-jobs/")) return {};
      throw new Error(`Unexpected request: ${url}`);
    };
    const controller = createController({
      request,
      pollJob: async ({ jobId }) => {
        if (jobId === "generation_2") {
          olderPollStarted.resolve();
          return olderPoll.promise;
        }
        return completedDetail(jobId);
      },
      createFormData: () => new TestFormData()
    });
    controller.setFiles([{ name: "regen.png" }]);
    controller.setPrompt("Ignore an older regeneration poll.");
    await controller.generate();
    const older = controller.regenerate();
    await olderPollStarted.promise;
    await controller.regenerate();
    olderPoll.reject(new Error("older poll failed"));
    await older;

    assert.equal(controller.getState().groups.texture.phase, "ready");
    assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), ["generation_3_v1", "generation_3_v2"]);
  }
}

async function verifyCurrentPollFailureCanRetryWithoutUpload() {
  const requests = [];
  let generationCount = 0;
  const request = async (url, options = {}) => {
    requests.push({ url, method: options.method, body: options.body });
    if (url === "/api/tasks") return { task: { id: "task_poll_retry" } };
    if (url === "/api/tasks/task_poll_retry/assets/upload") return { assets: [{ id: "poll_retry_asset" }] };
    if (url === "/api/sku-images/task_poll_retry/generations") {
      generationCount += 1;
      return { jobs: [{ kind: "texture", job: { id: `poll_job_${generationCount}` } }] };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async ({ jobId }) => {
      if (jobId === "poll_job_1") throw new Error("current poll failed");
      return completedDetail(jobId);
    },
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "poll-retry.png" }]);
  controller.setPrompt("Retry after a current poll failure.");
  await controller.generate();
  assert.equal(controller.getState().groups.texture.phase, "failed");
  assert.equal(controller.getState().groups.texture.error, "current poll failed");

  await controller.regenerate();
  assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 1);
  assert.equal(requests.filter((item) => item.url.endsWith("/assets/upload")).length, 1);
  assert.equal(requests.filter((item) => item.url.endsWith("/generations")).length, 2);
  assert.equal(controller.getState().groups.texture.phase, "ready");
  assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), ["poll_job_2_v1", "poll_job_2_v2"]);
}

async function verifyNewestRegenerationWins() {
  const olderRequest = createDeferred();
  const newerRequest = createDeferred();
  let generationCount = 0;
  const request = async (url) => {
    if (url === "/api/tasks") return { task: { id: "task_regen" } };
    if (url === "/api/tasks/task_regen/assets/upload") return { assets: [{ id: "task_regen_asset" }] };
    if (url === "/api/sku-images/task_regen/generations") {
      generationCount += 1;
      if (generationCount === 1) return { jobs: [{ kind: "texture", job: { id: "initial_job" } }] };
      if (generationCount === 2) return olderRequest.promise;
      return newerRequest.promise;
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async ({ jobId }) => completedDetail(jobId),
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "regen.png" }]);
  controller.setPrompt("Regenerate texture only.");
  await controller.generate();

  const older = controller.regenerate();
  const newer = controller.regenerate();
  newerRequest.resolve({ jobs: [{ kind: "texture", job: { id: "newer_job" } }] });
  await newer;
  olderRequest.resolve({ jobs: [{ kind: "texture", job: { id: "older_job" } }] });
  await older;

  assert.deepEqual(controller.getState().groups.texture.versions.map((version) => version.id), ["newer_job_v1", "newer_job_v2"]);
}

async function verifyPartialGenerationReportsCount() {
  const request = async (url) => {
    if (url === "/api/tasks") return { task: { id: "task_partial" } };
    if (url === "/api/tasks/task_partial/assets/upload") return { assets: [{ id: "partial_asset" }] };
    if (url === "/api/sku-images/task_partial/generations") return { jobs: [{ kind: "texture", job: { id: "partial_job" } }] };
    if (url.startsWith("/api/generation-jobs/")) return {};
    throw new Error(`Unexpected request: ${url}`);
  };
  const controller = createController({
    request,
    pollJob: async () => ({
      job: { id: "partial_job", status: "succeeded" },
      versions: [{ id: "partial_v1", assetId: "partial_asset_1" }],
      assets: [{ id: "partial_asset_1", url: "/partial-1.png" }]
    }),
    createFormData: () => new TestFormData()
  });
  controller.setFiles([{ name: "partial.png" }]);
  controller.setPrompt("Generate two results.");
  await controller.generate();

  const group = controller.getState().groups.texture;
  assert.equal(group.phase, "failed");
  assert.equal(group.versions.length, 1);
  assert.match(group.error, /1\/2/);
}

async function verifyLiveGenerationDetailIsRetained() {
  const pollCompletion = createDeferred();
  const liveUpdateApplied = createDeferred();
  const liveDetail = {
    job: {
      id: "job_live",
      status: "running",
      requestedCount: 2,
      completedCount: 1,
      failedCount: 0,
      slots: [
        { index: 1, status: "succeeded", upstreamTaskId: "task_live_1" },
        { index: 2, status: "polling", upstreamTaskId: "task_live_2" }
      ]
    },
    versions: [{ id: "version_live_1", assetId: "asset_live_1" }],
    assets: [{ id: "asset_live_1", url: "/live-1.png" }]
  };
  const { controller } = createScenario(async ({ onUpdate }) => {
    onUpdate(liveDetail);
    liveUpdateApplied.resolve();
    return pollCompletion.promise;
  });
  controller.setFiles([{ name: "live.png" }]);
  controller.setPrompt("Retain current generation detail.");
  const generation = controller.generate();
  await liveUpdateApplied.promise;

  const group = controller.getState().groups.texture;
  assert.equal(group.job.completedCount, 1);
  assert.equal(group.versions[0].id, "version_live_1");
  assert.equal(group.assets[0].id, "asset_live_1");

  pollCompletion.resolve(completedDetail("job_live"));
  await generation;
}

async function verifyTerminalPartialFailurePreservesCountsAndFinalError() {
  const secretValue = "super-secret-token-must-not-render";
  const failedDetail = {
    job: {
      id: "job_partial_failure",
      status: "partial_failed",
      requestedCount: 2,
      completedCount: 1,
      failedCount: 1,
      slots: [{
        index: 1,
        status: "succeeded",
        upstreamTaskId: "task_partial_success"
      }, {
        index: 2,
        status: "failed",
        lastErrorMessage: "旧的暂时性网络错误",
        errorMessage: "APIMart 最终拒绝了第 2 张图片",
        apiKey: secretValue,
        headers: { authorization: secretValue },
        stack: `Error: final rejection ${secretValue}`
      }]
    },
    versions: [{ id: "version_partial_success", assetId: "asset_partial_success" }],
    assets: [{ id: "asset_partial_success", url: "/partial-success.png" }]
  };
  const { controller } = createScenario(async ({ onUpdate }) => {
    onUpdate(failedDetail);
    return failedDetail;
  });
  const { byId, destroy } = createMountedAdapterHarness(controller);
  controller.setFiles([{ name: "partial-failure.png" }]);
  controller.setPrompt("Preserve the terminal count and final error.");
  await controller.generate();

  assert.equal(controller.getState().groups.texture.error, "图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。");
  assert.equal(byId("skuImageProgressSummary").textContent, "已返回并保存 1/2 · 1 张失败");
  assert.equal(byId("skuImageTextureStatus").textContent, "图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。");
  const failedRow = byId("skuImageSlotProgress").children[1];
  assert.equal(failedRow.children[0].textContent, "结果 2 · 图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。");
  const renderedSlotText = failedRow.children.map((child) => child.textContent).join(" ");
  assert.ok(!renderedSlotText.includes("旧的暂时性网络错误"));
  assert.ok(!renderedSlotText.includes("apiKey"));
  assert.ok(!renderedSlotText.includes("headers"));
  assert.ok(!renderedSlotText.includes("stack"));
  assert.ok(!renderedSlotText.includes(secretValue));
  destroy();
}

async function verifyTerminalTimeoutHeadlinesUseSafeSlotCopy() {
  const cases = [{
    name: "unaccepted timeout",
    upstreamTaskId: "",
    providerStatus: null,
    expected: "连接图片生成服务超时，请稍后重试"
  }, {
    name: "accepted timeout",
    upstreamTaskId: "task_timeout_accepted",
    providerStatus: "timeout",
    expected: "生成超过 6 分钟，请重试"
  }];

  for (const scenario of cases) {
    const secretValue = `${scenario.name}-secret-must-not-render`;
    const rawError = `${scenario.name} raw upstream error ${secretValue}`;
    const oldRawError = `${scenario.name} old raw upstream error ${secretValue}`;
    const failedDetail = {
      job: {
        id: `job_${scenario.name.replaceAll(" ", "_")}`,
        status: "failed",
        requestedCount: 2,
        completedCount: 0,
        failedCount: 2,
        slots: [1, 2].map((index) => ({
          index,
          status: "failed",
          failureCategory: "timeout",
          providerStatus: scenario.providerStatus,
          upstreamTaskId: scenario.upstreamTaskId,
          errorMessage: rawError,
          lastErrorMessage: oldRawError,
          headers: { authorization: secretValue },
          stack: `Error: ${rawError}`
        }))
      },
      versions: [],
      assets: []
    };
    const { controller } = createScenario(async ({ onUpdate }) => {
      onUpdate(failedDetail);
      return failedDetail;
    });
    const { byId, destroy } = createMountedAdapterHarness(controller);
    controller.setFiles([{ name: `${scenario.name}.png` }]);
    controller.setPrompt(`Verify ${scenario.name}.`);
    await controller.generate();

    assert.equal(controller.getState().groups.texture.error, scenario.expected);
    assert.equal(byId("skuImageProgressSummary").textContent, "已返回并保存 0/2 · 2 张失败");
    assert.equal(byId("skuImageTextureStatus").textContent, scenario.expected);
    const failedRow = byId("skuImageSlotProgress").children[0];
    assert.equal(failedRow.children[0].textContent, `结果 1 · ${scenario.expected}`);
    if (scenario.upstreamTaskId) {
      assert.equal(failedRow.children[1].textContent, "APIMart 任务：task_timeout_accepted");
    }
    const renderedText = [
      byId("skuImageProgressSummary").textContent,
      byId("skuImageTextureStatus").textContent,
      ...byId("skuImageSlotProgress").children.flatMap((row) => row.children.map((child) => child.textContent))
    ].join(" ");
    assert.ok(!renderedText.includes(rawError));
    assert.ok(!renderedText.includes(oldRawError));
    assert.ok(!renderedText.includes(secretValue));
    destroy();
  }
}

function createMountedAdapterHarness(controller) {
  const elements = new Map();
  const createElement = (tagName = "div", id = "") => {
    const listeners = new Map();
    return {
      id,
      tagName: tagName.toUpperCase(),
      checked: false,
      children: [],
      dataset: {},
      disabled: false,
      files: [],
      hidden: false,
      type: "",
      textContent: "",
      value: "",
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
      },
      append(...children) {
        this.children.push(...children);
      },
      dispatchEvent(event) {
        const dispatched = { preventDefault() {}, stopPropagation() {}, ...event, target: event.target || this };
        (listeners.get(dispatched.type) || []).forEach((listener) => listener(dispatched));
      },
      listenerCount(type) {
        return (listeners.get(type) || []).length;
      },
      replaceChildren(...children) {
        this.children = children;
      },
      setAttribute() {}
    };
  };
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, createElement("div", id));
    return elements.get(id);
  };
  const view = { hidden: false, querySelector: (selector) => byId(selector.slice(1)) };
  const document = {
    activeElement: null,
    createElement: (tagName) => createElement(tagName),
    querySelector: (selector) => (selector === "#skuImageView" ? view : null)
  };
  const mounted = mount({ controller, document });
  return { byId, destroy: mounted.destroy };
}

async function verifyMountedPolicyRecoveryActions() {
  const controller = createController({
    request: async () => { throw new Error("No request expected while rendering policy recovery"); },
    pollJob: async () => { throw new Error("No poll expected for terminal policy recovery"); }
  });
  const detail = (failureCategory) => ({
    task: {
      id: "task_policy_actions",
      workflowType: "sku_image",
      brief: { skuImagePrompt: "Editable artist prompt", skuImageFacts: {} }
    },
    jobs: [{
      id: `job_${failureCategory}`,
      imageType: "sku",
      status: "failed",
      requestedCount: 2,
      failedCount: 2,
      slots: [{ index: 1, status: "failed", failureCategory }]
    }],
    versions: [],
    assets: [{ id: "product_policy_actions", type: "product_white_bg", url: "/policy.png" }]
  });
  await controller.restoreServerTask(detail("content_policy"));
  const { byId, destroy } = createMountedAdapterHarness(controller);
  assert.equal(byId("skuImageRetryTexture").hidden, false);
  assert.equal(byId("skuImageRetryTexture").textContent, "编辑后重新生成");
  assert.equal(byId("skuImagePolicyRecovery").hidden, false);
  assert.equal(byId("skuImageRetryCurrentInput").hidden, false);
  assert.equal(byId("skuImageRetryCurrentInput").textContent, "按当前描述重试");
  assert.match(byId("skuImagePolicyHelp").textContent, /重新生成 2 张/);
  assert.match(byId("skuImagePolicyHelp").textContent, /可能产生费用/);
  assert.match(byId("skuImagePolicyHelp").textContent, /参考图未变.*仍可能失败/);

  await controller.restoreServerTask(detail("timeout"));
  assert.equal(byId("skuImagePolicyRecovery").hidden, true,
    "Current-input retry should stay hidden for non-policy failures");
  destroy();
}

function verifyMountedPendingPreviewsCanBeRemoved() {
  const { controller } = createScenario();
  const { byId, destroy } = createMountedAdapterHarness(controller);
  const prompt = byId("skuImageUserPrompt");
  prompt.value = "Create a clean SKU image.";
  prompt.dispatchEvent({ type: "input" });
  const first = Object.assign(new Blob(["first"], { type: "image/png" }), { name: "first.png" });
  const second = Object.assign(new Blob(["second"], { type: "image/png" }), { name: "second.png" });
  const files = byId("skuImageFiles");
  files.files = [first, second];
  files.dispatchEvent({ type: "change" });

  const previews = byId("skuImageFilePreviews");
  assert.equal(previews.children.length, 2);
  assert.ok(previews.children.every((item) => item.className === "file-upload-preview-item"));
  assert.ok(previews.children.every((item) => item.children[1].className === "file-upload-preview-remove"));

  previews.children[0].children[1].dispatchEvent({ type: "click" });
  assert.equal(previews.children.length, 1);
  assert.deepEqual(files.files, [second]);
  assert.equal(byId("skuImageGenerate").disabled, false);

  previews.children[0].children[1].dispatchEvent({ type: "click" });
  assert.equal(previews.children.length, 0);
  assert.equal(byId("skuImageGenerate").disabled, true);
  destroy();
}

function verifyMountedSelectionsAppendUntilTwo() {
  const { controller } = createScenario();
  const { byId, destroy } = createMountedAdapterHarness(controller);
  const files = byId("skuImageFiles");
  const first = Object.assign(new Blob(["first"], { type: "image/png" }), { name: "first.png" });
  const second = Object.assign(new Blob(["second"], { type: "image/png" }), { name: "second.png" });
  const third = Object.assign(new Blob(["third"], { type: "image/png" }), { name: "third.png" });

  files.files = [first];
  files.dispatchEvent({ type: "change" });
  files.files = [second];
  files.dispatchEvent({ type: "change" });

  assert.deepEqual(files.files, [first, second]);
  assert.equal(byId("skuImageFilePreviews").children.length, 2);

  files.files = [third];
  files.dispatchEvent({ type: "change" });
  assert.deepEqual(files.files, [first, second], "a third selection does not replace retained files");
  assert.equal(byId("skuImageFilePreviews").children.length, 2);
  destroy();
}

async function verifyMountedServerTaskRestoresStoredPreview() {
  const controller = createController({
    request: async () => { throw new Error("No request expected for a completed task"); },
    pollJob: async () => { throw new Error("No poll expected for a completed task"); }
  });
  const { byId, destroy } = createMountedAdapterHarness(controller);
  assert.equal(typeof openServerTask, "function", "Mounted SKU workspace must expose server-task restoration");
  await openServerTask({
    task: {
      id: "task_mounted",
      workflowType: "sku_image",
      brief: { skuImagePrompt: "Restore this task", skuImageFacts: { skuName: "Mounted SKU" } }
    },
    jobs: [{ id: "job_mounted", imageType: "sku", status: "succeeded", requestedCount: 2, completedCount: 2 }],
    versions: [
      { id: "version_mounted_1", jobId: "job_mounted", assetId: "result_mounted_1", imageType: "sku" },
      { id: "version_mounted_2", jobId: "job_mounted", assetId: "result_mounted_2", imageType: "sku" }
    ],
    assets: [
      { id: "product_mounted", type: "product_white_bg", thumbnailUrl: "/product-thumb.png", url: "/product.png" },
      { id: "result_mounted_1", type: "generated", url: "/result-1.png" },
      { id: "result_mounted_2", type: "generated", url: "/result-2.png" }
    ]
  });

  const previews = byId("skuImageFilePreviews").children;
  assert.equal(previews.length, 1);
  assert.equal(previews[0].children[0].src, "/product-thumb.png");
  assert.equal(previews[0].children.length, 1, "Stored product previews are display-only");
  assert.equal(byId("skuImageUserPrompt").value, "Restore this task");
  assert.equal(controller.getState().facts.skuName, "Mounted SKU",
    "Removing the SKU-name input must not discard historical task facts");
  assert.equal(byId("skuImageGenerate").disabled, false);
  assert.equal(byId("skuImageInputStatus").textContent, "");
  assert.equal(byId("skuImageTextureResults").children.length, 2);
  destroy();
}

async function verifyMountedLiveProgressAndPartialResults() {
  const pollCompletion = createDeferred();
  const liveUpdateApplied = createDeferred();
  const liveDetail = {
    job: {
      id: "job_live_dom",
      status: "running",
      requestedCount: 2,
      completedCount: 1,
      failedCount: 0,
      slots: [
        { index: 1, status: "succeeded", upstreamTaskId: "task_live_1" },
        { index: 2, status: "polling", upstreamTaskId: "task_live_2", providerProgress: 29, apiKey: "must-not-render" }
      ]
    },
    versions: [{ id: "version_live_dom_1", assetId: "asset_live_dom_1" }],
    assets: [{ id: "asset_live_dom_1", url: "/live-dom-1.png" }]
  };
  const { controller } = createScenario(async ({ onUpdate }) => {
    onUpdate(liveDetail);
    liveUpdateApplied.resolve();
    return pollCompletion.promise;
  });
  const { byId, destroy } = createMountedAdapterHarness(controller);
  controller.setFiles([{ name: "live-dom.png" }]);
  controller.setPrompt("Render partial SKU progress.");
  const generation = controller.generate();
  await liveUpdateApplied.promise;

  assert.equal(byId("skuImageProgressSummary").textContent, "已返回并保存 1/2 · APIMart 仍在生成");
  const rows = byId("skuImageSlotProgress").children;
  assert.equal(rows.length, 2);
  assert.equal(rows[1].children.length, 2);
  assert.equal(rows[1].children[0].textContent, "结果 2 · 已生成 29% · 剩余 71%");
  assert.equal(rows[1].children[1].className, "sku-image-slot-task-id");
  assert.equal(rows[1].children[1].textContent, "APIMart 任务：task_live_2");
  const renderedRowText = rows[1].children.map((child) => child.textContent).join(" ");
  assert.ok(!renderedRowText.includes("apiKey"));
  assert.ok(!renderedRowText.includes("must-not-render"));
  assert.ok(!byId("skuImageProgressSummary").textContent.includes("%"));

  const candidates = byId("skuImageTextureResults").children;
  assert.equal(candidates.length, 2);
  assert.equal(candidates.filter((candidate) => candidate.tagName === "ARTICLE").length, 1);
  assert.equal(candidates.filter((candidate) => candidate.className === "sku-image-skeleton").length, 1);

  pollCompletion.resolve(completedDetail("job_live_dom"));
  await generation;
  destroy();
}

function verifyMountedResultBounds() {
  const state = {
    phase: "generating",
    taskId: "task_result_bound",
    assets: [],
    userPrompt: "Keep exactly two outputs.",
    facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
    groups: {
      texture: {
        phase: "generating",
        job: { id: "job_result_bound", requestedCount: 2, completedCount: 3, status: "running", slots: [] },
        versions: [1, 2, 3].map((index) => ({ id: `bound_v${index}`, assetId: `bound_a${index}` })),
        assets: [1, 2, 3].map((index) => ({ id: `bound_a${index}`, url: `/bound-${index}.png` })),
        error: ""
      }
    },
    message: ""
  };
  const controller = {
    subscribe(listener) {
      listener(structuredClone(state));
      return () => {};
    }
  };
  const { byId, destroy } = createMountedAdapterHarness(controller);
  const candidates = byId("skuImageTextureResults").children;
  assert.equal(candidates.length, 2);
  assert.equal(candidates.filter((candidate) => candidate.tagName === "ARTICLE").length, 2);
  assert.equal(candidates.filter((candidate) => candidate.className === "sku-image-skeleton").length, 0);
  destroy();

  state.groups.texture.job.completedCount = 0;
  state.groups.texture.versions = [];
  state.groups.texture.assets = [];
  const emptyMount = createMountedAdapterHarness(controller);
  const skeletons = emptyMount.byId("skuImageTextureResults").children;
  assert.equal(skeletons.length, 2);
  assert.equal(skeletons.filter((candidate) => candidate.tagName === "ARTICLE").length, 0);
  assert.equal(skeletons.filter((candidate) => candidate.className === "sku-image-skeleton").length, 2);
  emptyMount.destroy();
}

async function verifyMountedOneClickReadinessAndResults() {
  const { controller } = createScenario();
  const { byId, destroy } = createMountedAdapterHarness(controller);
  const generate = byId("skuImageGenerate");
  const status = byId("skuImageInputStatus");
  assert.equal(status.textContent, "请选择 1–2 张商品参考图");
  assert.equal(generate.disabled, true);

  const prompt = byId("skuImageUserPrompt");
  prompt.value = "Create two clean texture results.";
  prompt.dispatchEvent({ type: "input" });
  assert.equal(status.textContent, "请选择 1–2 张商品参考图");

  const file = new Blob(["image"], { type: "image/png" });
  Object.defineProperty(file, "name", { value: "mounted.png" });
  const files = byId("skuImageFiles");
  files.files = [file];
  files.dispatchEvent({ type: "change" });
  assert.equal(status.textContent, "");
  assert.equal(generate.disabled, false);

  await controller.generate();
  assert.equal(byId("skuImageTextureStatus").textContent, "2 张结果已保存到历史");
  const candidates = byId("skuImageTextureResults").children;
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((candidate) => candidate.tagName === "ARTICLE"));
  assert.ok(candidates.every((candidate) => candidate.listenerCount("click") === 0));
  destroy();
}

function verifyStaticUiContracts() {
  const root = path.join(__dirname, "../..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const workspaceSource = fs.readFileSync(path.join(root, "skuImageWorkspace.js"), "utf8");
  const serverSource = fs.readFileSync(path.join(root, "server/index.js"), "utf8");

  const homepageMarkup = html.match(/<section class="method-home-layout"[\s\S]*?<\/section>/)?.[0] || "";
  assert.ok(homepageMarkup.includes("<strong>单张制图</strong>"), "Homepage method 02 uses the shortened title");
  assert.ok(!homepageMarkup.includes("<strong>精确修图</strong>"), "Homepage no longer exposes the retired precision method");
  assert.ok(!homepageMarkup.includes("method-status"), "Homepage method cards do not show availability badges");
  for (const required of [
    'class="method-home-layout"', 'class="method-creation-zone"', 'class="method-tool-zone"',
    'data-method="productLibrary"', 'data-method="skuImage"', 'id="skuImageView"',
    'class="sku-image-upload-control"', 'class="sku-image-upload-trigger"',
    'class="file-upload-native-input"', 'src="fileUploadUi.js"',
    'id="skuImageFiles"',
    'id="skuImageColorDescription"', 'id="skuImageColorValue"', 'id="skuImageTextureType"',
    'id="skuImageRepairProductDefects"', 'id="skuImageGenerate"', 'id="skuImageProgressSummary"',
    'id="skuImageSlotProgress"', 'id="skuImageTextureResults"',
    'id="skuImagePolicyRecovery"', 'id="skuImagePolicyHelp"',
    'id="skuImageRetryCurrentInput"',
    'aria-live="polite"', 'src="skuImageWorkspace.js"'
  ]) assert.ok(html.includes(required), `Missing SKU image UI contract: ${required}`);
  for (const removed of ["skuImageProductType", "skuImageSkuName", "skuImageNotes"]) {
    assert.ok(!html.includes(`id="${removed}"`), `Removed optional SKU input is still rendered: ${removed}`);
  }
  assert.ok(html.includes("编辑后重新生成"));
  assert.ok(html.includes("按当前描述重试"));
  assert.ok(!html.includes("安全精简描述重试"));
  assert.match(html, /<textarea id="skuImageUserPrompt" required\b/, "SKU workspace requires the prompt textarea");
  assert.ok(!html.includes('id="skuImagePrepare"'), "SKU workspace has no analysis control");
  assert.ok(!html.includes('id="skuImageIncludeModel"'), "SKU workspace has no model toggle");
  assert.ok(!html.includes('id="skuImageModelResults"'), "SKU workspace has no model result region");
  assert.ok(!html.includes('id="skuImageSave"'), "SKU workspace has no manual save control");
  assert.ok(styles.includes(".method-home-layout"));
  assert.ok(styles.includes(".tool-method > p"));
  assert.ok(styles.includes(".sku-image-layout"));
  assert.ok(styles.includes(".sku-image-policy-recovery"));
  assert.ok(styles.includes(".sku-image-policy-recovery[hidden]"));
  assert.ok(styles.includes(".file-upload-preview-remove"));
  assert.ok(styles.includes(":focus-within"), "Hidden file inputs expose a visible focus state");
  assert.ok(workspaceSource.includes('bind("skuImageUserPrompt", "input"'), "Workspace binds prompt input changes");
  assert.ok(workspaceSource.includes(
    'bind("skuImageRetryCurrentInput", "click", () => run(() => controller.retryCurrentInput()'
  ), "Workspace binds direct current-input retry action");
  assert.ok(!workspaceSource.includes('bind("skuImageSafeRetryButton", "click"'));
  assert.ok(!workspaceSource.includes("safeSimplifiedRetry"));
  assert.ok(!workspaceSource.includes("confirm("));
  assert.ok(workspaceSource.includes('documentRef.createElement("article")'), "Generated cards are display-only articles");
  assert.ok(!workspaceSource.includes("controller.select("), "Workspace has no candidate selection binding");
  assert.ok(!workspaceSource.includes('bind("skuImagePrepare"'), "Workspace has no manual prepare binding");
  assert.ok(!workspaceSource.includes('request(`/api/sku-images/${created.task.id}/prefill`'), "Workspace has no prefill request");
  assert.ok(!workspaceSource.includes("setIncludeModel"), "Workspace has no model toggle controller call");
  assert.ok(!workspaceSource.includes('bind("skuImageSave"'), "Workspace has no manual save binding");
  assert.ok(!workspaceSource.includes('bind("skuImageIncludeModel"'), "Workspace has no model binding");
  assert.ok(appSource.includes("skuImage:"));
  assert.ok(appSource.includes('method === "productLibrary" || method === "skuImage"'));
  assert.ok(serverSource.includes('"/skuImageWorkspace.js"'));
}

async function main() {
  verifySkuTaskUsesSkuWorkspace();
  verifyProgressCopy();
  await verifyServerTaskRestorationAndRetry();
  await verifySafeSimplifiedRetryIsExplicit();
  await verifyRestoredLiveTaskPollIgnoresStaleCompletion();
  await verifyResetClearsRestoredTask();
  await verifyResetIgnoresLateOldPoll();
  await verifySubmittingGenerationTransition();
  await verifyOneClickTextureLifecycle();
  await verifyOptionalDefectRepairModule();
  await verifyUploadFailureRetainsInputsForRetry();
  await verifyResetDuringUploadStillSubmitsOwningTask();
  await verifyTaskCreationNotifiesSidebarBeforeUploadFinishes();
  await verifyAcceptedSidebarRefreshDoesNotDelayGeneratingProjection();
  await verifyGenerationCreationRetryReusesUpload();
  await verifyFileReplacementInvalidatesUpload();
  await verifyFileReplacementInvalidatesGeneration();
  await verifyStaleGenerationRequestRejectionIsIgnored();
  await verifyStalePollRejectionsAreIgnored();
  await verifyCurrentPollFailureCanRetryWithoutUpload();
  await verifyNewestRegenerationWins();
  await verifyPartialGenerationReportsCount();
  await verifyLiveGenerationDetailIsRetained();
  await verifyTerminalPartialFailurePreservesCountsAndFinalError();
  await verifyTerminalTimeoutHeadlinesUseSafeSlotCopy();
  await verifyMountedPolicyRecoveryActions();
  await verifyMountedServerTaskRestoresStoredPreview();
  await verifyMountedLiveProgressAndPartialResults();
  verifyMountedResultBounds();
  verifyMountedPendingPreviewsCanBeRemoved();
  verifyMountedSelectionsAppendUntilTwo();
  await verifyMountedOneClickReadinessAndResults();
  verifyStaticUiContracts();

  console.log(JSON.stringify({ ok: true, cases: 166 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
