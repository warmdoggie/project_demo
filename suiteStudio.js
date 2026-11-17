(function exposeSuiteStudio(root, factory) {
  const uploadFiles = root?.FrameUploadFiles
    || (typeof require === "function" ? require("./uploadFileCollection.js") : null);
  const lifecycle = root?.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle.js") : null);
  const api = factory(uploadFiles, lifecycle);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSuiteStudio = api;
}(typeof window !== "undefined" ? window : globalThis, (uploadFiles, lifecycle) => {
  const MODE_STEPS = Object.freeze({
    single: ["基础资料", "生成与交付"],
    multi: ["基础资料", "色号编排", "生成与交付"]
  });

  // 旧草稿可能仍带有 prompt 字段，因此保留状态兼容接口；基础资料页将它作为补充要求提交。
  const PROMPT_LIMIT = 1000;

  // Step · 视觉策划 is the highest-leverage step: the thickness of the style brief decides
  // the quality of the generated suite. It is a free-form brief, never a list of presets.
  const BRIEF_LIMIT = 1000;
  const BRIEF_MIN_CHARS = 1;
  const BRIEF_ROWS = 8;
  const BRIEF_PLACEHOLDER = "写清楚风格方向，也要写清楚强度：例如「要大胆、丰富，不要保守」。再点名具体元素：场景要不要真人、要不要道具、背景与配色倾向、必须出现的包装文字。建议写 4 到 8 行。";
  const CLAIM_LIMIT = 200;
  const IDENTITY_LIMIT = 120;
  const UPLOAD_CHUNK = 8;
  const IMAGE_RESOLUTIONS = Object.freeze(["1K", "2K", "4K"]);
  const DEFAULT_IMAGE_RESOLUTION = "2K";
  const IMAGE_RATIOS = Object.freeze(["auto", "1:1", "4:5", "3:4", "16:9", "9:16"]);
  const IMAGE_RATIO_LABELS = Object.freeze({ auto: "auto" });
  const DEFAULT_IMAGE_RATIO = "1:1";

  // Server-facing asset types. `product_white_bg` is the existing product-identity type for the
  // suite workflow (app.js uploadAssetContext) and `reference_layout` is the existing style type.
  const PRODUCT_ASSET_TYPE = "product_white_bg";
  const REFERENCE_ASSET_TYPE = "reference_layout";

  const DELIVERY_FIELDS = Object.freeze(["productName", "brand", "volume"]);
  const VISIBILITY_FIELDS = Object.freeze(["showProductName", "showBrand"]);

  // Friendly names for the six default suite slots, reused for every slot id the server returns.
  const SLOT_LABELS = Object.freeze({
    hero: "首屏主视觉",
    usage_scene: "使用场景图",
    multi_angle: "多角度图",
    ambient_scene: "场景氛围图",
    model: "模特图",
    core_selling_point: "核心卖点图",
    product_detail: "商品细节图",
    comparison: "对比图",
    dimensions: "尺寸规格图",
    specification_table: "详细规格参数表",
    accessories: "配件/赠品图",
    craft: "工艺制作图",
    sku_series: "系列展示图",
    ingredients: "商品成分图",
    usage_advice: "使用建议图",
    after_sales: "售后保障图",
    purchase_guide: "购买引导图"
  });

  // · 生成进度：轮询与状态 -------------------------------------------------------
  // 「终态」只有一处判定，取值直接取自服务端自己的定义
  // （server/services/generationState.js:3 `TERMINAL_STATUSES`），不在前端另造一套状态名。
  // 六个图位各自建一个任务，每个任务的 requestedCount 都是 1
  // （server/services/suiteOntologyPipelineService.js `createJobForSuiteItem`），因此单个任务的
  // status 只会在 queued/running 与这四个终态之间变化，落到这四个之一就代表「该图位不会再变了」。
  const TERMINAL_STATUSES = Object.freeze(["succeeded", "manual_review_required", "failed", "cancelled"]);
  const TERMINAL_STATUS_SET = new Set(TERMINAL_STATUSES);

  function isTerminalStatus(status) {
    return TERMINAL_STATUS_SET.has(String(status ?? "").trim());
  }

  // 一个任务算「结束」：服务端状态已是终态，或它名下所有图位都已终态
  // （terminalCount 由服务端 summarizeSlots 算出）。第二条规则让轮询在任务包含多张图时也能停，
  // 不需要再引入额外的状态名。
  function isTerminalJob(job) {
    if (!job) return false;
    if (isTerminalStatus(job.status)) return true;
    const requested = Number(job.requestedCount) || 0;
    return requested > 0 && Number(job.terminalCount) >= requested;
  }

  // 状态名只在这里翻译成人话，不参与「是否终态」的判断。
  const SLOT_STATUS_LABELS = Object.freeze({
    queued: "排队中",
    running: "生成中",
    submitting: "正在提交",
    polling: "正在生成",
    waiting_recovery: "网络波动，正在重试",
    saving: "正在保存",
    verifying: "正在核验",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已取消",
    manual_review_required: "需人工确认"
  });

  function slotStatusLabel(status) {
    const key = String(status ?? "").trim();
    return SLOT_STATUS_LABELS[key] || "排队中";
  }

  // 总百分比 = 六个图位各自 progress 的平均值（四舍五入）。每个图位是一个独立任务，服务端已经
  // 按「终态槽位数 / 槽位总数」把它的 0–100 算好，取平均就等于「完成的图位占比」，前端不必再自己
  // 数终态数量；将来若某个任务包含多张图，平均值依然成立，而「终态任务数 / 6」会算错。
  function suiteOverallProgress(entries = []) {
    if (!entries.length) return 0;
    const total = entries.reduce((sum, entry) => sum + (Number(entry.progress) || 0), 0);
    return Math.round(Math.min(100, Math.max(0, total / entries.length)));
  }

  function suiteFinishedCount(entries = []) {
    return entries.filter((entry) => entry.finished).length;
  }

  function suiteFailedCount(entries = []) {
    return entries.filter((entry) => entry.failed).length;
  }

  function formatDuration(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    const minutes = Math.floor(value / 60);
    const rest = value % 60;
    return minutes
      ? `已等待 ${minutes} 分 ${String(rest).padStart(2, "0")} 秒`
      : `已等待 ${value} 秒`;
  }

  // 轮询节奏：六个任务并行只发一次，2.5 秒一轮。对服务端只是读请求，压力很小，又足够让几分钟的
  // 出图过程持续有反馈。
  const SUITE_POLL_INTERVAL_MS = 2500;
  // 同一个任务连续几轮查不到就停止追问，避免网络或接口异常时无限轮询。
  const SUITE_POLL_ERROR_LIMIT = 3;

  // Step 01 · 基础资料 keeps exactly two paste windows plus one prompt. Images are never
  // classified by type; reference images can explicitly opt into operation-step evidence.
  const IMAGE_FIELDS = Object.freeze({
    product: {
      key: "product",
      label: "产品图",
      stateKey: "productImages",
      prefix: "P",
      limit: 8,
      required: true,
      emptyTitle: "把产品图粘贴到这里",
      action: "选择图片",
      hintEmpty: "必填。点进框内即可按 Ctrl+V 粘贴，也可以拖入或点「选择图片」；多角度 / 开合 / 内料 / 包材不用分类。",
      hintReady: (count) => `已添加 ${count} 张。`
    },
    reference: {
      key: "reference",
      label: "参考图",
      stateKey: "referenceImages",
      prefix: "R",
      limit: 4,
      required: false,
      emptyTitle: "把参考图粘贴到这里",
      action: "选择图片",
      hintEmpty: "选填。可粘贴、拖入或选择图片。风格 / 配色 / 构图均可；实际操作步骤图可添加后单独勾选。",
      hintReady: (count) => `已添加 ${count} 张参考图。`
    }
  });
  const IMAGE_FIELD_KEYS = Object.freeze(Object.keys(IMAGE_FIELDS));
  const IMAGE_LIMITS = Object.freeze(IMAGE_FIELD_KEYS.reduce((limits, key) => {
    limits[key] = IMAGE_FIELDS[key].limit;
    return limits;
  }, {}));

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function fileIdentity(file) {
    if (typeof uploadFiles?.fileIdentity === "function") return uploadFiles.fileIdentity(file);
    return `${file?.name || ""}::${Number(file?.size) || 0}::${Number(file?.lastModified) || 0}`;
  }

  function imageFiles(incoming = []) {
    return [...incoming].filter((file) => String(file?.type || "").startsWith("image/"));
  }

  function mergeImages(current = [], incoming = [], limit = 8) {
    if (typeof uploadFiles?.mergeImageFiles === "function") return uploadFiles.mergeImageFiles(current, incoming, limit);
    const files = [...current];
    const seen = new Set(files.map(fileIdentity));
    let duplicateCount = 0;
    let overflowCount = 0;
    for (const file of incoming) {
      const identity = fileIdentity(file);
      if (seen.has(identity)) {
        duplicateCount += 1;
        continue;
      }
      if (files.length >= limit) {
        overflowCount += 1;
        continue;
      }
      seen.add(identity);
      files.push(file);
    }
    return { files, duplicateCount, overflowCount };
  }

  function assertImageField(field) {
    const config = IMAGE_FIELDS[field];
    if (!config) throw new Error("图片字段无效");
    return config;
  }

  // One line, one entry: blank lines and trailing spaces never reach the request body.
  function parseLineList(value) {
    const source = Array.isArray(value) ? value : String(value ?? "").split(/\r?\n/);
    const seen = new Set();
    const result = [];
    for (const item of source) {
      const text = String(item ?? "").trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      result.push(text);
    }
    return result;
  }

  function normalizeImageResolution(value) {
    const normalized = String(value ?? "").trim().toUpperCase();
    return IMAGE_RESOLUTIONS.includes(normalized) ? normalized : DEFAULT_IMAGE_RESOLUTION;
  }

  function normalizeImageRatio(value) {
    const normalized = String(value ?? "").trim();
    return IMAGE_RATIOS.includes(normalized) ? normalized : DEFAULT_IMAGE_RATIO;
  }

  function formatStyleSummary(value) {
    if (typeof value === "string") return value.trim();
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    const parts = [];
    const mood = parseLineList(value.mood);
    const graphicLanguage = typeof value.graphicLanguage === "string" ? value.graphicLanguage.trim() : "";
    const negatives = parseLineList(value.negatives);
    if (mood.length) parts.push(`氛围：${mood.join("、")}`);
    if (graphicLanguage) parts.push(`图形语言：${graphicLanguage}`);
    if (negatives.length) parts.push(`避免：${negatives.join("、")}`);
    return parts.join("；");
  }

  function slotLabel(slotId) {
    const key = String(slotId ?? "").trim();
    return SLOT_LABELS[key] || key || "图位";
  }

  function countOf(value) {
    if (Array.isArray(value)) return value.length;
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  // Body for POST /api/tasks. workflowType must stay inside the server's WORKFLOW_TYPES;
  // the suite studio maps onto the existing "suite" workflow (the UI label is 新套图生成).
  function buildSuiteTaskPayload(input = {}) {
    const productName = String(input.productName ?? "").trim() || "未命名产品";
    const brief = String(input.brief ?? "").trim();
    const claims = parseLineList(input.claims);
    const forbid = parseLineList(input.forbid);
    const notes = forbid.map((item) => `禁止：${item}`).join("\n");
    return {
      workflowType: "suite",
      title: productName,
      productName,
      sku: String(input.volume ?? "").trim(),
      platform: "TEMU",
      imageTypes: ["main"],
      brief: {
        promptText: brief,
        visualStyle: brief,
        sellingPoints: claims.join("\n"),
        notes
      },
      constraints: ["product_shape", "product_color", "logo_text"]
    };
  }

  // Body for POST /api/suite-studio/generate. Validates client-side so the UI can show a
  // readable reason before spending a round-trip on a request that must fail.
  function buildSuiteGeneratePayload(input = {}) {
    const taskId = String(input.taskId ?? "").trim();
    const productName = String(input.productName ?? "").trim();
    const brand = String(input.brand ?? "").trim();
    const volume = String(input.volume ?? "").trim();
    const brief = String(input.brief ?? "").trim();
    const supplement = String(input.supplement ?? "").trim();
    const claims = parseLineList(input.claims);
    const forbid = parseLineList(input.forbid);
    const productAssetIds = parseLineList(input.productAssetIds);
    const referenceAssetIds = parseLineList(input.referenceAssetIds);
    const stepReferenceAssetIds = parseLineList(input.stepReferenceAssetIds);
    const slotIds = parseLineList(input.slotIds);
    const modelProvider = String(input.modelConfig?.provider ?? "").trim();
    const model = String(input.modelConfig?.model ?? "").trim();
    const resolution = normalizeImageResolution(input.modelConfig?.resolution);
    const size = normalizeImageRatio(input.modelConfig?.size);

    if (!taskId) throw new Error("缺少套图任务，请重新进入本页再试。");
    if (input.showProductName !== false && !productName) throw new Error("请先填写产品名称，或取消额外添加产品名称。");
    if (input.showBrand !== false && !brand) throw new Error("请先填写品牌，或取消额外添加品牌。");
    if (brief.length < BRIEF_MIN_CHARS) throw new Error("请先填写风格简报，可直接写主题名称。");
    if (!productAssetIds.length) throw new Error("请先添加至少 1 张产品图。");
    if (stepReferenceAssetIds.some((id) => !referenceAssetIds.includes(id))) throw new Error("步骤参考必须来自本次参考图。");

    const payload = {
      taskId,
      productName,
      brand,
      ...Object.fromEntries(VISIBILITY_FIELDS.filter((field) => input[field] !== undefined).map((field) => [field, input[field] !== false])),
      brief,
      ...(supplement ? { supplement } : {}),
      claims,
      forbid,
      productAssetIds,
      referenceAssetIds
    };
    if (volume) payload.volume = volume;
    if (stepReferenceAssetIds.length) payload.stepReferenceAssetIds = stepReferenceAssetIds;
    if (slotIds.length) payload.slotIds = slotIds;
    if (modelProvider && model) {
      const outputFormat = String(input.modelConfig?.outputFormat ?? "").trim().toLowerCase();
      const background = String(input.modelConfig?.background ?? "").trim().toLowerCase();
      payload.modelConfig = {
        provider: modelProvider,
        model,
        resolution,
        size,
        ...(new Set(["png", "jpeg", "webp"]).has(outputFormat) ? { outputFormat } : {}),
        ...(new Set(["transparent", "opaque", "auto"]).has(background) ? { background } : {})
      };
    }
    return payload;
  }

  function buildSuiteRevisionInstruction(input = {}) {
    const userPrompt = String(input.userPrompt ?? "").trim();
    if (!userPrompt) throw new Error("请输入具体的二次修改要求。");
    const productName = String(input.productName ?? "").trim();
    const brand = String(input.brand ?? "").trim();
    const volume = String(input.volume ?? "").trim();
    const brief = String(input.brief ?? "").trim();
    const claims = parseLineList(input.claims);
    const forbid = parseLineList(input.forbid);
    const context = [
      input.showProductName === false ? "不额外添加产品名称或品名标题；产品及包装上的原有品名印刷保持不变，卖点文案可保留。" : productName ? `产品名称：${productName}` : "",
      input.showBrand === false ? "不额外添加品牌名、Logo 或独立品牌标识；产品及包装上的原有品牌印刷保持不变。" : brand ? `品牌：${brand}` : "",
      volume ? `规格 / 容量：${volume}` : "",
      brief ? `原始风格简报：${brief}` : "",
      claims.length ? `原始卖点：${claims.join("；")}` : "",
      forbid.length ? `原始禁止项：${forbid.join("；")}` : ""
    ].filter(Boolean);
    return [
      `本次二次修改要求：${userPrompt}`,
      context.length ? `请继续遵守以下基础资料：\n${context.join("\n")}` : "",
      "保留产品及包装上的原有印刷、品牌标识和文字，不得因品牌 / 产品名称开关而擦除、遮盖或替换；开关只控制画面额外添加的文字。",
      "以当前选中的第一次生成图为唯一修改基准；未明确要求修改的产品、构图、文字、光影和画面细节保持不变。"
    ].filter(Boolean).join("\n\n");
  }

  function createSuiteStudioPersistence({ indexedDB, databaseName = "frame-suite-studio" } = {}) {
    if (!indexedDB?.open) throw new TypeError("indexedDB is required");
    const databasePromise = new Promise((resolve, reject) => {
      const opening = indexedDB.open(databaseName, 1);
      opening.onupgradeneeded = () => {
        if (!opening.result.objectStoreNames.contains("workspaces")) {
          opening.result.createObjectStore("workspaces", { keyPath: "ownerKey" });
        }
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error || new Error("套图草稿存储初始化失败"));
    });

    async function transact(mode, operation) {
      const database = await databasePromise;
      return new Promise((resolve, reject) => {
        const transaction = database.transaction("workspaces", mode);
        const request = operation(transaction.objectStore("workspaces"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("套图草稿存储失败"));
      });
    }

    return {
      async load(ownerKey) {
        const record = await transact("readonly", (store) => store.get(String(ownerKey || "guest")));
        return record?.workspace || null;
      },
      async save(ownerKey, workspace) {
        const key = String(ownerKey || "guest");
        await transact("readwrite", (store) => store.put({ ownerKey: key, workspace, updatedAt: new Date().toISOString() }));
        return workspace;
      }
    };
  }

  function createSuiteStudioState() {
    const tasks = new Map();
    const plans = new Map();
    const deliveries = new Map();

    function readTask(taskId) {
      const task = tasks.get(taskId);
      if (!task) return null;
      return {
        ...task,
        productImages: [...task.productImages],
        stepReferenceIdentities: [...task.stepReferenceIdentities],
        referenceImages: [...task.referenceImages]
      };
    }

    function createTask(taskId) {
      if (!taskId || tasks.has(taskId)) throw new Error("套图任务 ID 必须唯一");
      const task = {
        id: taskId,
        mode: null,
        currentStep: 0,
        totalSteps: 0,
        productImages: [],
        referenceImages: [],
        stepReferenceIdentities: [],
        prompt: ""
      };
      tasks.set(taskId, task);
      plans.set(taskId, { brief: "", claims: [], forbid: "" });
      deliveries.set(taskId, { productName: "", brand: "", volume: "", showProductName: true, showBrand: true });
      return readTask(taskId);
    }

    function removeTask(taskId) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      const snapshot = readTask(taskId);
      tasks.delete(taskId);
      plans.delete(taskId);
      deliveries.delete(taskId);
      return snapshot;
    }

    function restoreTask(taskId, snapshot = {}) {
      if (!taskId || tasks.has(taskId)) throw new Error("套图任务 ID 必须唯一");
      const sourceTask = snapshot.task || snapshot;
      const mode = sourceTask.mode === "multi" ? "multi" : sourceTask.mode === "single" ? "single" : null;
      const totalSteps = mode ? MODE_STEPS[mode].length : 0;
      tasks.set(taskId, {
        id: taskId,
        mode,
        currentStep: totalSteps ? Math.min(totalSteps, Math.max(1, Number(sourceTask.currentStep) || 1)) : 0,
        totalSteps,
        productImages: Array.isArray(sourceTask.productImages) ? [...sourceTask.productImages] : [],
        referenceImages: Array.isArray(sourceTask.referenceImages) ? [...sourceTask.referenceImages] : [],
        stepReferenceIdentities: (Array.isArray(sourceTask.stepReferenceIdentities) ? sourceTask.stepReferenceIdentities : [])
          .filter((id) => (sourceTask.referenceImages || []).some((file) => fileIdentity(file) === id)),
        prompt: String(sourceTask.prompt || "").slice(0, PROMPT_LIMIT)
      });
      const sourcePlan = snapshot.planning || {};
      plans.set(taskId, {
        brief: String(sourcePlan.brief || "").slice(0, BRIEF_LIMIT),
        claims: Array.isArray(sourcePlan.claims) ? sourcePlan.claims.map((claim) => String(claim).slice(0, CLAIM_LIMIT)) : [],
        forbid: String(sourcePlan.forbid || "").slice(0, BRIEF_LIMIT)
      });
      const sourceDelivery = snapshot.delivery || {};
      deliveries.set(taskId, { ...Object.fromEntries(DELIVERY_FIELDS.map((field) => [
        field, String(sourceDelivery[field] || "").slice(0, IDENTITY_LIMIT)
      ])), ...Object.fromEntries(VISIBILITY_FIELDS.map((field) => [field, sourceDelivery[field] !== false])) });
      return readTask(taskId);
    }

    function requireTask(taskId) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      return task;
    }

    function planRecord(taskId) {
      if (!plans.has(taskId)) plans.set(taskId, { brief: "", claims: [], forbid: "" });
      return plans.get(taskId);
    }

    function deliveryRecord(taskId) {
      if (!deliveries.has(taskId)) deliveries.set(taskId, { productName: "", brand: "", volume: "", showProductName: true, showBrand: true });
      return deliveries.get(taskId);
    }

    function selectMode(taskId, mode) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      if (task.mode) throw new Error("当前套图任务的模式已锁定，无法更改");
      if (!MODE_STEPS[mode]) throw new Error("套图模式无效");
      task.mode = mode;
      task.currentStep = 1;
      task.totalSteps = MODE_STEPS[mode].length;
      return readTask(taskId);
    }

    function blockingReason(task) {
      if (!task?.mode) return "请先选择套图模式";
      if (task.currentStep !== 1) return null;
      if (!task.productImages.length) return "请先添加至少 1 张产品图";
      const delivery = deliveryRecord(task.id);
      if (delivery.showProductName && !delivery.productName.trim()) return "请先填写产品名称，或取消额外添加产品名称";
      if (delivery.showBrand && !delivery.brand.trim()) return "请先填写品牌，或取消额外添加品牌";
      return null;
    }

    function isBasicInfoReady(task) {
      const delivery = task ? deliveryRecord(task.id) : null;
      return Boolean(task?.productImages?.length) && (!delivery.showProductName || Boolean(delivery.productName.trim())) && (!delivery.showBrand || Boolean(delivery.brand.trim()));
    }

    function addImages(taskId, field, incoming) {
      const config = assertImageField(field);
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      const before = task[config.stateKey].length;
      const merged = mergeImages(task[config.stateKey], imageFiles(incoming), config.limit);
      task[config.stateKey] = merged.files;
      return {
        addedCount: merged.files.length - before,
        duplicateCount: merged.duplicateCount,
        overflowCount: merged.overflowCount
      };
    }

    function removeImage(taskId, field, identity) {
      const config = assertImageField(field);
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      const removed = task[config.stateKey].filter((file) => fileIdentity(file) === identity);
      task[config.stateKey] = task[config.stateKey].filter((file) => fileIdentity(file) !== identity);
      if (field === "reference") task.stepReferenceIdentities = task.stepReferenceIdentities.filter((id) => id !== identity);
      return removed;
    }

    function setStepReference(taskId, identity, enabled) {
      const task = requireTask(taskId);
      if (!task.referenceImages.some((file) => fileIdentity(file) === identity)) throw new Error("步骤参考图片不存在");
      task.stepReferenceIdentities = task.stepReferenceIdentities.filter((id) => id !== identity);
      if (enabled === true) task.stepReferenceIdentities.push(identity);
    }

    function setPrompt(taskId, value) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      task.prompt = String(value ?? "").slice(0, PROMPT_LIMIT);
      return task.prompt;
    }

    function nextStep(taskId) {
      const task = tasks.get(taskId);
      const blocked = blockingReason(task);
      if (blocked) throw new Error(blocked);
      task.currentStep = Math.min(task.totalSteps, task.currentStep + 1);
      return readTask(taskId);
    }

    function previousStep(taskId) {
      const task = tasks.get(taskId);
      if (!task?.mode) throw new Error("请先选择套图模式");
      task.currentStep = Math.max(1, task.currentStep - 1);
      return readTask(taskId);
    }

    // · 视觉策划 state lives beside the task record, so readTask keeps its exact public shape.
    function readPlanning(taskId) {
      const plan = plans.get(taskId) || { brief: "", claims: [], forbid: "" };
      return {
        brief: plan.brief,
        claims: [...plan.claims],
        forbid: plan.forbid
      };
    }

    function setBrief(taskId, value) {
      requireTask(taskId);
      const plan = planRecord(taskId);
      plan.brief = String(value ?? "").slice(0, BRIEF_LIMIT);
      return plan.brief;
    }

    function setPlanningText(taskId, field, value) {
      if (field !== "forbid") throw new Error("视觉策划字段无效");
      requireTask(taskId);
      const plan = planRecord(taskId);
      plan[field] = String(value ?? "").slice(0, BRIEF_LIMIT);
      return plan[field];
    }

    function addClaim(taskId, value = "") {
      requireTask(taskId);
      const plan = planRecord(taskId);
      plan.claims.push(String(value ?? "").slice(0, CLAIM_LIMIT));
      return readPlanning(taskId);
    }

    function updateClaim(taskId, index, value) {
      requireTask(taskId);
      const plan = planRecord(taskId);
      if (!Number.isInteger(index) || index < 0 || index >= plan.claims.length) throw new Error("卖点序号无效");
      plan.claims[index] = String(value ?? "").slice(0, CLAIM_LIMIT);
      return readPlanning(taskId);
    }

    function removeClaim(taskId, index) {
      requireTask(taskId);
      const plan = planRecord(taskId);
      if (!Number.isInteger(index) || index < 0 || index >= plan.claims.length) throw new Error("卖点序号无效");
      return plan.claims.splice(index, 1);
    }

    function planningBlockingReason(task) {
      if (!task?.mode) return "请先选择套图模式";
      if (!tasks.has(task.id)) return null;
      if (planRecord(task.id).brief.trim().length < BRIEF_MIN_CHARS) {
        return "请先在“基础资料”里填写风格简报";
      }
      return null;
    }

    function isPlanningReady(task) {
      return !planningBlockingReason(task);
    }

    function readDelivery(taskId) {
      const record = deliveries.get(taskId) || { productName: "", brand: "", volume: "" };
      return { productName: record.productName, brand: record.brand, volume: record.volume,
        showProductName: record.showProductName !== false, showBrand: record.showBrand !== false };
    }

    function setDeliveryField(taskId, field, value) {
      if (!DELIVERY_FIELDS.includes(field) && !VISIBILITY_FIELDS.includes(field)) throw new Error("生成字段无效");
      requireTask(taskId);
      const record = deliveryRecord(taskId);
      record[field] = VISIBILITY_FIELDS.includes(field) ? value === true : String(value ?? "").slice(0, IDENTITY_LIMIT);
      return record[field];
    }

    function snapshotTask(taskId) {
      requireTask(taskId);
      return { task: readTask(taskId), planning: readPlanning(taskId), delivery: readDelivery(taskId) };
    }

    return {
      addClaim,
      addImages,
      blockingReason,
      createTask,
      isBasicInfoReady,
      isPlanningReady,
      nextStep,
      planningBlockingReason,
      previousStep,
      readDelivery,
      readPlanning,
      readTask,
      removeTask,
      restoreTask,
      removeClaim,
      removeImage,
      selectMode,
      setBrief,
      setDeliveryField,
      setPlanningText,
      setPrompt,
      setStepReference,
      snapshotTask,
      updateClaim
    };
  }

  // Mirrors app.js apiRequest: same envelope handling, same cookie/JSON conventions. Used when
  // the host does not inject its own request function (app.js mounts us without one).
  async function defaultRequest(path, options = {}) {
    if (typeof fetch !== "function") throw new Error("当前环境不支持网络请求");
    const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
    const response = await fetch(path, {
      credentials: "include",
      headers: isFormData
        ? { ...(options.headers || {}) }
        : { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
      body: isFormData
        ? options.body
        : options.body ? JSON.stringify(options.body) : undefined
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) {
      const error = new Error(payload?.error?.message || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = payload?.error?.code;
      throw error;
    }
    return payload.data;
  }

  function readableGenerationError(error) {
    const status = Number(error?.status) || 0;
    const serverMessage = typeof error?.message === "string" ? error.message.trim() : "";
    // "请求失败（500）" and raw fetch failures are not things a designer should have to read.
    const generic = !serverMessage
      || !/\p{Script=Han}/u.test(serverMessage)
      || /^请求失败（\d+）$/.test(serverMessage)
      || serverMessage === "Unexpected server error"
      || /failed to fetch|networkerror|load failed/i.test(serverMessage);
    if (status === 404) return "生成服务暂时不可用（接口还没上线）。请稍后重试，或联系管理员确认新接口是否已发布。";
    if (status === 409) return generic ? "当前任务状态不允许生成，请刷新页面后重试。" : serverMessage;
    if (status === 400) return generic ? "提交内容有误，请检查产品信息、风格简报和图片后重试。" : serverMessage;
    if (status === 413) return generic ? "上传图片太大，请压缩图片或减少图片数量后重新上传。" : serverMessage;
    if (status === 401) return "登录状态已失效，请重新登录后再生成。";
    if (status === 403) return "当前账号没有此操作的权限，请联系管理员。";
    if (status >= 500) return generic ? "生成服务出错了，请稍后重试。" : serverMessage;
    return generic ? "网络异常，请检查网络后重试。" : serverMessage;
  }

  function planningStepIndex(task) {
    return -1;
  }

  function isColorStep(task) {
    return task?.mode === "multi" && task.currentStep === 2;
  }

  function isPlanningStep(task) {
    return false;
  }

  function isDeliveryStep(task) {
    return Boolean(task?.mode) && task.currentStep === task.totalSteps;
  }

  function stageIntroCopy(task) {
    if (task.currentStep === 1) {
      return "先把产品信息、图片和需求一次填写完整；卖点、禁止项与风格简报会一起交给模型。";
    }
    if (isColorStep(task)) return "这一步只属于多色号流程，当前版本还没有接入编排能力。";
    if (isDeliveryStep(task)) return "确认产品信息后点「生成套图」，六个图位会一起排队生成。";
    return `正在推进“${MODE_STEPS[task.mode][task.currentStep - 1]}”，当前任务状态不会影响其他套图。`;
  }

  function mount({
    root,
    taskId = `suite-${Date.now()}`,
    request: injectedRequest,
    confirmDelete = (message) => typeof globalThis.confirm === "function" ? globalThis.confirm(message) : true,
    pollIntervalMs = SUITE_POLL_INTERVAL_MS,
    imageModelSelection,
    persistence: injectedPersistence,
    ownerKey = "guest"
  } = {}) {
    if (!root) throw new Error("套图工作区挂载节点不存在");
    const request = typeof injectedRequest === "function" ? injectedRequest : defaultRequest;
    const state = createSuiteStudioState();
    const taskIds = [];
    const previewUrls = new Map();
    const noteTimers = new Map();
    const generations = new Map();
    const selectedImageModels = new Map();
    const selectedImageResolutions = new Map();
    const selectedImageRatios = new Map();
    const selectedTransparentBackgrounds = new Map();
    const persistence = injectedPersistence || (globalThis.indexedDB?.open
      ? createSuiteStudioPersistence({ indexedDB: globalThis.indexedDB })
      : null);
    let persistenceReady = false;
    let persistenceTimer = null;
    // Polling/compile work is keyed by task id, exactly like the generation result itself:
    // 每一个任务自己的轮询计时器、自己的已用时计时器，互不干扰，也不会写到别的任务上。
    const pollRuns = new Map();
    const compileClocks = new Map();
    const generationControllers = new Map();
    const suiteRevisionStates = new Map();
    const suiteRevisionControllers = new Map();
    let activeTaskId = taskId;
    let activeImageField = IMAGE_FIELD_KEYS[0];
    let taskRailCollapsed = false;
    // The paste window behaves like an input: clicking inside focuses it, and Ctrl+V lands there.
    let focusedImageField = null;
    let taskSequence = 0;
    let dragDepth = 0;

    function readSuiteRevisionState(taskIdToRead = activeTaskId) {
      if (!suiteRevisionStates.has(taskIdToRead)) {
        suiteRevisionStates.set(taskIdToRead, {
          selectedSlotId: "",
          prompt: "",
          status: "idle",
          message: "",
          result: null,
          runId: ""
        });
      }
      return suiteRevisionStates.get(taskIdToRead);
    }

    function setSuiteRevisionState(taskIdToWrite, patch) {
      const next = { ...readSuiteRevisionState(taskIdToWrite), ...patch };
      suiteRevisionStates.set(taskIdToWrite, next);
      return next;
    }

    function workspaceSnapshot() {
      return {
        version: 1,
        activeTaskId,
        taskIds: [...taskIds],
        tasks: taskIds.map((id) => ({
          id,
          ...state.snapshotTask(id),
          generation: generations.get(id) || { status: "idle" },
          selectedImageModelId: selectedImageModels.get(id) || "",
          selectedImageResolution: selectedImageResolutions.get(id) || DEFAULT_IMAGE_RESOLUTION,
          selectedImageRatio: selectedImageRatios.get(id) || DEFAULT_IMAGE_RATIO,
          transparentBackground: selectedTransparentBackgrounds.get(id) === true
        }))
      };
    }

    function saveWorkspace() {
      if (!persistence || !persistenceReady) return Promise.resolve();
      return persistence.save(ownerKey, workspaceSnapshot()).catch((error) => {
        console.error("[suite-studio-persistence]", error);
      });
    }

    function scheduleWorkspaceSave() {
      if (!persistence || !persistenceReady) return;
      if (persistenceTimer) clearTimeout(persistenceTimer);
      persistenceTimer = setTimeout(() => {
        persistenceTimer = null;
        void saveWorkspace();
      }, 120);
    }

    function restoreWorkspace(workspace) {
      const records = Array.isArray(workspace?.tasks) ? workspace.tasks : [];
      if (!records.length) return false;
      records.forEach((record) => {
        const id = String(record?.id || "").trim();
        if (!id) return;
        state.restoreTask(id, record);
        taskIds.push(id);
        const generation = record.generation && typeof record.generation === "object"
          ? { ...record.generation }
          : { status: "idle" };
        if (generation.status === "running") {
          generation.status = "interrupted";
          generation.stage = "";
          generation.message = "上一次等待已中断。可以先取消后台任务，或取消后重新生成。";
        }
        generations.set(id, generation);
        selectedImageModels.set(id, String(record.selectedImageModelId || ""));
        selectedImageResolutions.set(id, normalizeImageResolution(record.selectedImageResolution));
        selectedImageRatios.set(id, normalizeImageRatio(record.selectedImageRatio));
        selectedTransparentBackgrounds.set(id, record.transparentBackground === true);
      });
      if (!taskIds.length) return false;
      const requestedActiveId = String(workspace.activeTaskId || "");
      activeTaskId = taskIds.includes(requestedActiveId) ? requestedActiveId : taskIds[0];
      return true;
    }

    // · 生成结果图的地址 ------------------------------------------------------------
    // 出图后的 asset 由服务端写成 `/api/stored-objects/assets/<assetId>`（server/storage/storedObjectUrls.js），
    // 也就是一个相对地址。把它变成 <img> 能加载的东西，用的就是本仓库既有的那套办法：
    // promptOptimizationWorkspace.js 里的 resolveAssetUrl、app.js 里的 backendAssetUrl 都是「相对地址前面补上
    // API base」。这里照抄同一个做法，不另造一种 URL 方案。
    //
    // 读配置放在函数里而不是模块作用域，因为本文件也要能在 Node 里被 require（verifySuiteStudio.js 就是这么
    // 用它做纯逻辑断言的），那里没有 window / localStorage。不透明来源（about:blank）读 localStorage 会抛异常，
    // 所以整段包在 try 里。
    function apiBaseUrl() {
      try {
        const configured = globalThis.FRAME_API_BASE_URL
          || globalThis.localStorage?.getItem?.("frame-api-base-url");
        if (configured) return String(configured).replace(/\/+$/, "");
      } catch { /* 不透明来源可以拒绝存储访问，落到下一档 */ }
      return globalThis.location?.protocol?.startsWith("http") ? globalThis.location.origin : "http://localhost:3000";
    }

    function resolveAssetUrl(url) {
      const value = String(url ?? "").trim();
      if (!value) return "";
      if (/^(https?:|data:|blob:)/i.test(value)) return value;
      return `${apiBaseUrl()}${value.startsWith("/") ? value : `/${value}`}`;
    }

    function addTask(id = `suite-${Date.now()}-${++taskSequence}`) {
      // Switching away from a task stops its polling; it resumes only if the user comes back.
      pauseSuitePoll(activeTaskId);
      suiteRevisionControllers.get(activeTaskId)?.abort();
      state.createTask(id);
      taskIds.unshift(id);
      activeTaskId = id;
      activeImageField = IMAGE_FIELD_KEYS[0];
      render();
      scheduleWorkspaceSave();
      return id;
    }

    function taskTitle(id) {
      return `套图 ${taskIds.indexOf(id) + 1}`;
    }

    async function deleteTask(taskIdToDelete) {
      const index = taskIds.indexOf(taskIdToDelete);
      if (index < 0) return false;
      const title = taskTitle(taskIdToDelete);
      if (!confirmDelete(`确定删除${title}？这个任务的本地内容将一并下线。`)) return false;

      const generation = readGeneration(taskIdToDelete);
      const serverTaskId = String(generation.serverTaskId || generation.result?.suite?.taskId || "").trim();
      if (serverTaskId) {
        try {
          await request(`/api/tasks/${encodeURIComponent(serverTaskId)}/sidebar-removal`, { method: "POST" });
        } catch (error) {
          globalThis.alert?.(`删除失败：${error?.message || error}`);
          return false;
        }
      }

      pauseSuitePoll(taskIdToDelete);
      stopCompileClock(taskIdToDelete);
      generationControllers.get(taskIdToDelete)?.abort();
      generationControllers.delete(taskIdToDelete);
      suiteRevisionControllers.get(taskIdToDelete)?.abort();
      suiteRevisionControllers.delete(taskIdToDelete);
      const task = state.readTask(taskIdToDelete);
      [...(task?.productImages || []), ...(task?.referenceImages || [])].forEach(revokePreview);
      state.removeTask(taskIdToDelete);
      taskIds.splice(index, 1);
      generations.delete(taskIdToDelete);
      selectedImageModels.delete(taskIdToDelete);
      selectedImageResolutions.delete(taskIdToDelete);
      selectedImageRatios.delete(taskIdToDelete);
      selectedTransparentBackgrounds.delete(taskIdToDelete);
      suiteRevisionStates.delete(taskIdToDelete);

      if (!taskIds.length) {
        const replacementId = `suite-${Date.now()}-${++taskSequence}`;
        state.createTask(replacementId);
        taskIds.push(replacementId);
        activeTaskId = replacementId;
      } else if (activeTaskId === taskIdToDelete) {
        activeTaskId = taskIds[0];
      }
      activeImageField = IMAGE_FIELD_KEYS[0];
      render();
      resumeSuitePoll(activeTaskId);
      scheduleWorkspaceSave();
      return true;
    }

    function readGeneration(id = activeTaskId) {
      return generations.get(id) || { status: "idle" };
    }

    // Keyed by task id, never by "whatever is active now": a generation that finishes after the
    // user switched to another task must land on the task it actually belongs to.
    function setGeneration(id, patch) {
      const next = { ...readGeneration(id), ...patch };
      generations.set(id, next);
      scheduleWorkspaceSave();
      return next;
    }

    // · 阶段一：编译计时 ----------------------------------------------------------
    // 编译在一次请求里完成，服务端没有可查询的进度。所以这里只给一个「已用时长」，一秒一跳，
    // 证明它没死；不画任何百分比进度条，避免报一个编出来的数字。
    function startCompileClock(taskIdToClock) {
      stopCompileClock(taskIdToClock);
      const record = { startedAt: Date.now(), timer: null };
      compileClocks.set(taskIdToClock, record);
      record.timer = setInterval(() => {
        if (readGeneration(taskIdToClock).status !== "running") {
          stopCompileClock(taskIdToClock);
          return;
        }
        syncCompileElapsed(taskIdToClock);
      }, 1000);
      syncCompileElapsed(taskIdToClock);
    }

    function stopCompileClock(taskIdToClock) {
      const record = compileClocks.get(taskIdToClock);
      if (record?.timer) clearInterval(record.timer);
      compileClocks.delete(taskIdToClock);
    }

    function syncCompileElapsed(taskIdToClock) {
      if (taskIdToClock !== activeTaskId) return;
      const node = root.querySelector("[data-suite-elapsed]");
      if (!node) return;
      const record = compileClocks.get(taskIdToClock);
      const seconds = record ? Math.floor((Date.now() - record.startedAt) / 1000) : 0;
      node.textContent = formatDuration(seconds);
    }

    // · 阶段二：逐图位轮询 --------------------------------------------------------
    function pollEntryFromJob(job, index) {
      const slotId = String(job?.slotId || `slot-${index + 1}`);
      const submitted = Boolean(String(job?.jobId || "").trim());
      const status = String(job?.status || "").trim() || "queued";
      const failed = status === "failed";
      return {
        slotId,
        label: slotLabel(slotId),
        jobId: String(job?.jobId || "").trim(),
        generationSlotId: "",
        versionId: String(job?.versionId || "").trim(),
        submitted,
        status,
        slotStatus: status,
        progress: failed ? 100 : 0,
        finished: failed,
        // 没有任务号的图位（服务端没提交成功）没有可查的东西，直接算结束，不参与轮询。
        done: !submitted,
        failed,
        errorMessage: failed ? readableGenerationError({ status: 500, message: job?.errorMessage }) : "",
        errorCount: 0,
        stalled: false,
        // 出图后服务端把 asset 记在 job.slots[].assetId 上，asset 本身随 job 详情一起返回。
        // 这里存的是它的 url，渲染时才补上 API base。
        imageUrl: ""
      };
    }

    function refreshEntryDone(entry) {
      return { ...entry, done: !entry.submitted || entry.stalled || entry.finished };
    }

    /**
     * The asset a slot produced, read off the job detail.
     *
     * Matched by `slot.assetId` in the first place, because a job's detail carries every version and asset
     * of that job and only the slot knows which one is its own. Position is the fallback: every suite slot
     * is requested as a single image (`suiteOntologyPipelineService createJobForSuiteItem` passes
     * `requestedCount: 1`), so a one-asset job can only have produced that asset.
     */
    function assetForSlot(slot, assets) {
      if (!Array.isArray(assets) || !assets.length) return null;
      const assetId = String(slot?.assetId || "").trim();
      if (assetId) {
        const match = assets.find((asset) => String(asset?.id || "").trim() === assetId);
        if (match) return match;
      }
      return assets.length === 1 ? assets[0] : null;
    }

    function versionForSlot(slot, versions) {
      if (!Array.isArray(versions)) return null;
      const slotId = String(slot?.id || "").trim();
      const assetId = String(slot?.assetId || "").trim();
      return versions.find((version) => (
        (slotId && String(version?.slotId || "").trim() === slotId)
        || (assetId && String(version?.assetId || "").trim() === assetId)
      )) || null;
    }

    function mergeJobDetail(entry, job, assets, versions) {
      const slot = Array.isArray(job?.slots) ? job.slots[0] : null;
      const status = String(job?.status || "").trim() || entry.status;
      const slotStatus = String(slot?.status || "").trim() || status;
      const asset = assetForSlot(slot, assets);
      const version = versionForSlot(slot, versions);
      return {
        ...entry,
        generationSlotId: String(slot?.id || entry.generationSlotId || "").trim(),
        versionId: String(slot?.versionId || version?.id || entry.versionId || "").trim(),
        status,
        slotStatus,
        progress: Math.min(100, Math.max(0, Number(job?.progress) || 0)),
        finished: isTerminalJob(job),
        failed: status === "failed" || slotStatus === "failed",
        errorMessage: status === "failed" || slotStatus === "failed"
          ? lifecycle.slotStatusCopy({ ...slot, status: "failed" }) : "",
        errorCount: 0,
        imageUrl: asset ? String(asset.thumbnailUrl || asset.url || "") : entry.imageUrl
      };
    }

    function initialPollEntries(result) {
      const jobs = Array.isArray(result?.jobs) ? result.jobs : [];
      return jobs.map(pollEntryFromJob);
    }

    function readPollEntries(taskIdToRead) {
      return readGeneration(taskIdToRead).poll?.entries || null;
    }

    // 轮询每 2.5 秒写一次，而写一次就会重画整个结果区。重画会连已经显示出来的 <img> 一起重建，而
    // `/api/stored-objects/assets/:id` 带 `Cache-Control: private, no-store`（server/routes/storedObjects.js），
    // 重建就等于重新下载一次——图会闪，请求也会重复。所以先把渲染真正用到的东西压成一个签名，签名没变就不重画。
    function pollSignature(entries) {
      return JSON.stringify(entries.map((entry) => [
        entry.slotId, entry.jobId, entry.versionId, entry.status, entry.slotStatus,
        entry.generationSlotId, entry.progress, entry.finished, entry.failed, entry.retrying,
        entry.stalled, entry.errorMessage, entry.imageUrl
      ]));
    }

    function writePollEntries(taskIdToWrite, entries) {
      const signature = pollSignature(entries);
      const unchanged = readGeneration(taskIdToWrite).poll?.signature === signature;
      setGeneration(taskIdToWrite, { poll: { entries, signature } });
      if (taskIdToWrite === activeTaskId && isDeliveryStage() && !unchanged) syncDelivery();
    }

    function startSuitePoll(taskIdToPoll, result) {
      clearSuitePollTimer(taskIdToPoll);
      const entries = initialPollEntries(result);
      writePollEntries(taskIdToPoll, entries);
      if (!entries.some((entry) => !entry.done)) return;
      pollRuns.set(taskIdToPoll, { timer: null });
      // 响应一回来就查一次，之后才按节流节奏轮询，用户立刻能看到六个图位的初始状态。
      void runSuitePoll(taskIdToPoll);
    }

    function scheduleSuitePoll(taskIdToPoll) {
      const run = pollRuns.get(taskIdToPoll);
      if (!run) return;
      if (run.timer) clearTimeout(run.timer);
      run.timer = setTimeout(() => {
        run.timer = null;
        void runSuitePoll(taskIdToPoll);
      }, pollIntervalMs);
    }

    async function runSuitePoll(taskIdToPoll) {
      const run = pollRuns.get(taskIdToPoll);
      if (!run) return;
      // 用户离开这个视图就不再打服务端，回到视图时会从当前快照继续。
      if (!isViewActive()) {
        pauseSuitePoll(taskIdToPoll);
        return;
      }
      const entries = readPollEntries(taskIdToPoll) || [];
      const pending = entries.filter((entry) => (
        entry.submitted && (!entry.done || (entry.finished && !entry.versionId))
      ));
      // 六个图位全部进入终态（或没有可查的任务）后必须停止，不再无限轮询。
      if (!pending.length) {
        clearSuitePollTimer(taskIdToPoll);
        return;
      }
      // 六个任务并行查一次。
      const results = await Promise.all(pending.map((entry) => fetchSuiteJob(entry.jobId)));
      // 查询期间任务被切走／停止时，丢弃这次结果，避免把进度写到错误的上下文里。
      if (pollRuns.get(taskIdToPoll) !== run) return;
      const byJobId = new Map(results.map((result) => [result.jobId, result]));
      const next = (readPollEntries(taskIdToPoll) || []).map((entry) => {
        const found = byJobId.get(entry.jobId);
        if (!found) return entry;
        if (found.detail) return refreshEntryDone(mergeJobDetail(entry, found.detail, found.assets, found.versions));
        const errorCount = entry.errorCount + 1;
        return refreshEntryDone({
          ...entry,
          errorCount,
          stalled: errorCount >= SUITE_POLL_ERROR_LIMIT,
          errorMessage: entry.errorMessage || "暂时查不到这张图的状态"
        });
      });
      writePollEntries(taskIdToPoll, next);
      if (next.every((entry) => entry.done)) {
        clearSuitePollTimer(taskIdToPoll);
        return;
      }
      scheduleSuitePoll(taskIdToPoll);
    }

    // 出图后的 asset 跟 job 一起返回（generationService.buildGenerationJobDetail 会一并给出 versions 与
    // assets），所以要把它读出来，否则出图了也拿不到能显示的地址。
    async function fetchSuiteJob(jobId) {
      try {
        const data = await request(`/api/generation-jobs/${encodeURIComponent(jobId)}`);
        return {
          jobId,
          detail: data?.job || null,
          versions: Array.isArray(data?.versions) ? data.versions : [],
          assets: Array.isArray(data?.assets) ? data.assets : []
        };
      } catch {
        return { jobId, detail: null, assets: [] };
      }
    }

    function clearSuitePollTimer(taskIdToClear) {
      const run = pollRuns.get(taskIdToClear);
      if (run?.timer) clearTimeout(run.timer);
      pollRuns.delete(taskIdToClear);
    }

    // 切换任务／离开视图：停表，但保留当前快照。
    function pauseSuitePoll(taskIdToPause) {
      clearSuitePollTimer(taskIdToPause);
    }

    // 回到某个任务／视图：如果它还有没结束的图位，从快照继续（已结束的不会再启动）。
    function resumeSuitePoll(taskIdToResume) {
      const entries = readPollEntries(taskIdToResume);
      if (!entries || pollRuns.has(taskIdToResume)) return;
      const needsVersionHydration = entries.some((entry) => (
        entry.submitted && entry.done && entry.finished && !entry.versionId
      ));
      if (entries.every((entry) => entry.done) && !needsVersionHydration) return;
      pollRuns.set(taskIdToResume, { timer: null });
      void runSuitePoll(taskIdToResume);
    }

    function previewUrlFor(file) {
      const identity = fileIdentity(file);
      let url = previewUrls.get(identity);
      if (!url) {
        url = globalThis.URL?.createObjectURL?.(file) || "";
        previewUrls.set(identity, url);
      }
      return url;
    }

    function revokePreview(file) {
      const identity = fileIdentity(file);
      const url = previewUrls.get(identity);
      if (url) globalThis.URL?.revokeObjectURL?.(url);
      previewUrls.delete(identity);
    }

    function renderTaskRail() {
      const visibleTaskIds = taskRailCollapsed ? taskIds.slice(0, 1) : taskIds;
      return `<aside class="suite-studio-task-rail" aria-label="新套图任务">
        <button type="button" class="suite-studio-task-peek" aria-label="展开套图任务侧栏"><span>›</span></button>
        <header class="context-task-heading">
          <span><small>SUITE TASKS</small><strong>套图任务</strong></span>
          <b class="generation-task-count">${taskIds.length}</b>
        </header>
        <button type="button" class="suite-studio-new-task generation-task-new" data-suite-new-task>＋ 新建套图</button>
        <div id="suite-task-list" class="suite-studio-task-list generation-task-list" data-suite-task-list>${visibleTaskIds.map((id) => {
          const task = state.readTask(id);
          const active = id === activeTaskId;
          const status = task.mode
            ? `${task.mode === "single" ? "单色号" : "多色号"} · 第 ${task.currentStep}/${task.totalSteps} 步${task.currentStep === 1 && !state.isBasicInfoReady(task) ? " · 待补基础资料" : ""}`
            : "待选择模式";
          return `<article class="generation-task-entry${active ? " is-active" : ""}"><button type="button" class="generation-task-entry-copy" data-suite-task="${escapeHtml(id)}"${active ? ' aria-current="true"' : ""}><strong>${taskTitle(id)}</strong><small>${status}</small></button><button type="button" class="generation-task-delete" data-suite-task-delete="${escapeHtml(id)}" aria-label="删除${taskTitle(id)}" title="删除任务"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"></path></svg></button></article>`;
        }).join("")}</div>
        <button type="button" class="suite-studio-task-toggle generation-task-all" data-suite-task-toggle aria-expanded="${String(!taskRailCollapsed)}" aria-controls="suite-task-list">${taskRailCollapsed ? `查看全部 ${taskIds.length} 个任务` : "收起，仅显示最近任务"}</button>
      </aside>`;
    }

    function renderModePicker() {
      return `<section class="suite-studio-mode-panel" data-suite-mode-picker>
        <div class="suite-studio-kicker">NEW SUITE WORKFLOW</div>
        <h2>这组套图包含几个色号？</h2>
        <p>模式决定后续生成链路。确认后将永久锁定在当前任务中，无法返回修改。</p>
        <div class="suite-studio-mode-grid">
          <article class="suite-studio-mode-card">
            <span class="suite-studio-mode-index">01</span><div class="suite-studio-mode-icon" aria-hidden="true">◉</div>
            <h3>单色号模式</h3><p>围绕一个色号完成一整套视觉内容，共 2 个步骤。</p>
            <ol><li>基础资料</li><li>生成与交付</li></ol>
            <button type="button" data-suite-mode="single" aria-label="选择单色号模式">选择单色号模式 <span>→</span></button>
          </article>
          <article class="suite-studio-mode-card is-multi">
            <span class="suite-studio-mode-index">02</span><div class="suite-studio-mode-icon" aria-hidden="true"><i></i><i></i><i></i></div>
            <h3>多色号模式</h3><p>先统一规划多个色号，再进入套图生成，共 3 个步骤。</p>
            <ol><li>基础资料</li><li>色号编排</li><li>生成与交付</li></ol>
            <button type="button" data-suite-mode="multi" aria-label="选择多色号模式">选择多色号模式 <span>→</span></button>
          </article>
        </div>
        <div class="suite-studio-warning"><b>!</b><span><strong>选择后不可更改</strong>每个任务独立锁定模式，新建其他任务不会影响当前任务。</span></div>
      </section>`;
    }

    function renderImageZone(task, field) {
      const config = IMAGE_FIELDS[field];
      const files = task[config.stateKey];
      if (!files.length) {
        return `<div class="suite-studio-dropzone-empty">
          <i aria-hidden="true"></i>
          <span class="suite-studio-dropzone-copy">
            <strong class="suite-studio-copy-idle">${config.emptyTitle}</strong>
            <strong class="suite-studio-copy-focused">按 Ctrl+V 粘贴到${config.label}</strong>
          </span>
          <button type="button" class="suite-studio-dropzone-cta" data-suite-image-add="${field}">${config.action}</button>
        </div>`;
      }
      const thumbs = files.map((file, index) => `<figure class="suite-studio-thumb" data-suite-image-thumb="${field}">
          <img src="${previewUrlFor(file)}" alt="${config.label} ${config.prefix}${index + 1}">
          <span>${config.prefix}${index + 1}</span>
          <button type="button" data-suite-image-remove="${field}" data-suite-image-identity="${escapeHtml(fileIdentity(file))}" aria-label="移除${config.label}${config.prefix}${index + 1}（${escapeHtml(file.name || "未命名")}）">×</button>
        </figure>`).join("");
      const addTile = files.length < config.limit
        ? `<button type="button" class="suite-studio-thumb-add" data-suite-image-add="${field}"><span aria-hidden="true">＋</span><small>添加</small></button>`
        : "";
      const purposes = field === "reference" ? `<div class="suite-studio-reference-purposes">${files.map((file, index) =>
        `<label><input type="checkbox" data-suite-step-reference="${escapeHtml(fileIdentity(file))}"${task.stepReferenceIdentities.includes(fileIdentity(file)) ? " checked" : ""}> R${index + 1} 用作步骤参考</label>`).join("")}</div>` : "";
      return `<div class="suite-studio-thumbs">${thumbs}${addTile}</div>${purposes}`;
    }

    function imageHintCopy(config, count, focused) {
      if (focused) return `已聚焦${config.label}：直接按 Ctrl+V 粘贴，或拖入图片。`;
      return count ? config.hintReady(count) : config.hintEmpty;
    }

    function renderImageField(task, field) {
      const config = IMAGE_FIELDS[field];
      const files = task[config.stateKey];
      return `<div class="suite-studio-field" data-suite-image-field="${field}">
          <div class="suite-studio-field-head">
            <h3>${config.label} <b class="suite-studio-badge${config.required ? " is-required" : ""}">${config.required ? "必填" : "选填"}</b></h3>
            <span class="suite-studio-field-count" data-suite-image-count="${field}">已添加 ${files.length} / ${config.limit} 张</span>
          </div>
          <div class="suite-studio-dropzone" data-suite-image-zone="${field}" tabindex="0" role="group" aria-label="${config.label}粘贴区域，点进框内后按 Ctrl+V 粘贴">
            <div class="suite-studio-dropzone-inner" data-suite-image-inner="${field}">${renderImageZone(task, field)}</div>
          </div>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint${files.length ? " is-ready" : ""}" data-suite-image-hint="${field}">${imageHintCopy(config, files.length, false)}</p>
            <span class="suite-studio-field-note" data-suite-image-note="${field}" role="status" aria-live="polite"></span>
          </div>
          <input type="file" accept="image/*" multiple hidden data-suite-image-input="${field}">
        </div>`;
    }

    function renderSupplementField(task) {
      const storedPlan = state.readPlanning(activeTaskId);
      const legacyPrompt = String(task?.prompt || "").trim();
      const value = storedPlan.brief || legacyPrompt;
      if (!storedPlan.brief && legacyPrompt) state.setBrief(activeTaskId, legacyPrompt);
      const plan = { ...storedPlan, brief: value };
      const ready = plan.brief.trim().length >= BRIEF_MIN_CHARS;
      return `<div class="suite-studio-field suite-studio-basic-supplement" data-suite-basic-supplement>
          <div class="suite-studio-field-head">
            <h3>风格简报 <b class="suite-studio-badge is-required">必填</b></h3>
            <span class="suite-studio-field-count" data-suite-brief-count>${value.length} / ${BRIEF_LIMIT}</span>
          </div>
          <textarea class="suite-studio-prompt suite-studio-brief" data-suite-brief aria-label="风格简报" rows="${BRIEF_ROWS}" maxlength="${BRIEF_LIMIT}" placeholder="填写风格方向，也可以补充模特、场景、构图、材质、色彩和其他需求。">${escapeHtml(value)}</textarea>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint${ready ? " is-ready" : " is-warn"}" data-suite-brief-hint>${briefHintCopy(plan)}</p>
          </div>
        </div>`;
    }

    function renderBasicInfo(task) {
      const delivery = state.readDelivery(activeTaskId);
      const plan = state.readPlanning(activeTaskId);
      return `<div class="suite-studio-basic-grid" data-suite-basic-layout>
          <div class="suite-studio-basic-column suite-studio-basic-main-fields" data-suite-basic-column="main">
            <div class="suite-studio-basic-identity-row" data-suite-basic-column="identity" data-suite-basic-identity-row>
              ${DELIVERY_FIELDS.map((key) => renderIdentityField(delivery, key)).join("")}
            </div>
            <div class="suite-studio-basic-media-row" data-suite-basic-column="media" data-suite-basic-media-row>
              ${IMAGE_FIELD_KEYS.map((field) => renderImageField(task, field)).join("")}
            </div>
            ${renderSupplementField(task)}
          </div>
          <div class="suite-studio-basic-planning-fields" data-suite-basic-planning-fields>
            ${renderClaimsField(plan)}
            ${renderLineField(plan, "forbid")}
            ${renderGenerateBar(readGeneration())}
          </div>
        </div>`;
    }


    // · 视觉策划 ------------------------------------------------------------------
    function briefHintCopy(plan) {
      return plan.brief.trim().length >= BRIEF_MIN_CHARS
        ? "已填写，可以进入下一步。"
        : "必填。可直接写主题名称（例如「万圣节」），也可补充场景、元素、字体和禁止项。";
    }

    function renderClaimRow(value, index) {
      return `<div class="suite-studio-claim" data-suite-claim-row="${index}">
          <input type="text" class="suite-studio-text-input" data-suite-claim="${index}" maxlength="${CLAIM_LIMIT}" value="${escapeHtml(value)}" placeholder="一条卖点，例如「12 小时持妆不脱色」" aria-label="卖点 ${index + 1}">
          <button type="button" class="suite-studio-claim-remove" data-suite-claim-remove="${index}" aria-label="删除卖点 ${index + 1}">×</button>
        </div>`;
    }

    function renderClaimList(plan) {
      return plan.claims.map((claim, index) => renderClaimRow(claim, index)).join("");
    }

    function renderClaimsField(plan) {
      return `<div class="suite-studio-field">
          <div class="suite-studio-field-head">
            <h3>卖点 <b class="suite-studio-badge">选填</b></h3>
            <span class="suite-studio-field-count" data-suite-claim-count>${plan.claims.length} 条</span>
          </div>
          <div class="suite-studio-claims" data-suite-claims>${renderClaimList(plan)}</div>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint">每行一条。写产品真正能证明的优势，AI 会把它放进对应的卖点图。</p>
            <button type="button" class="suite-studio-claim-add" data-suite-claim-add>＋ 添加一条</button>
          </div>
        </div>`;
    }

    const LINE_FIELDS = Object.freeze({
      forbid: {
        key: "forbid",
        label: "禁止",
        placeholder: "每行一条，例如：真人模特、促销角标、竞品元素。",
        hint: "选填，每行一条。不希望出现的元素，AI 会全程回避。"
      }
    });

    function renderLineField(plan, key) {
      const meta = LINE_FIELDS[key];
      const count = parseLineList(plan[key]).length;
      return `<div class="suite-studio-field">
          <div class="suite-studio-field-head">
            <h3>${meta.label} <b class="suite-studio-badge">选填</b></h3>
            <span class="suite-studio-field-count" data-suite-line-count="${key}">${count} 条</span>
          </div>
          <textarea class="suite-studio-prompt suite-studio-lines" data-suite-${key} aria-label="${meta.label}" rows="3" maxlength="${BRIEF_LIMIT}" placeholder="${escapeHtml(meta.placeholder)}">${escapeHtml(plan[key])}</textarea>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint">${meta.hint}</p>
          </div>
        </div>`;
    }

    function renderPlanning() {
      const plan = state.readPlanning(activeTaskId);
      return `<div class="suite-studio-basic-grid">
          <div class="suite-studio-basic-column" data-suite-planning-column="notes">
            ${renderClaimsField(plan)}
            ${renderLineField(plan, "forbid")}
          </div>
        </div>`;
    }

    function renderColorPlaceholder() {
      return `<div class="suite-studio-placeholder is-not-ready" data-suite-color-placeholder>
        <i aria-hidden="true"></i>
        <span>
          <strong>色号编排（尚未接入）</strong>
          <small>这一步只属于多色号流程：在进入视觉策划之前，把每个色号的差异统一规划好。当前版本还没有接上编排能力，所以这里暂时不能配置，也不会保存任何色号设置。你可以先按单色号把这一套做完，多色号编排会在后续版本补齐。</small>
        </span>
      </div>`;
    }

    // · 生成与交付 ----------------------------------------------------------------
    const IDENTITY_FIELDS = Object.freeze({
      productName: { key: "productName", label: "产品名称", required: true, placeholder: "例如：丝绒雾面唇釉" },
      brand: { key: "brand", label: "品牌", required: true, placeholder: "例如：YOUR BRAND" },
      volume: { key: "volume", label: "规格 / 容量", required: false, placeholder: "例如：3.5g" }
    });

    function renderIdentityField(delivery, key) {
      const meta = IDENTITY_FIELDS[key];
      const value = delivery[key];
      const visibilityKey = key === "brand" ? "showBrand" : key === "productName" ? "showProductName" : null;
      const enabled = !visibilityKey || delivery[visibilityKey];
      return `<div class="suite-studio-field">
          <div class="suite-studio-field-head">
            <h3>${meta.label} <b class="suite-studio-badge${meta.required && enabled ? " is-required" : ""}">${!enabled ? "不额外添加" : meta.required ? "必填" : "选填"}</b></h3>
            <span class="suite-studio-field-count" data-suite-identity-count="${key}">${value.length} / ${IDENTITY_LIMIT}</span>
          </div>
          ${visibilityKey ? `<div class="suite-studio-reference-purposes"><label><input type="checkbox" data-suite-visibility="${visibilityKey}"${enabled ? " checked" : ""}>额外添加${meta.label}</label></div>` : ""}
          <input type="text" class="suite-studio-text-input" data-suite-identity="${key}" maxlength="${IDENTITY_LIMIT}" value="${escapeHtml(value)}" placeholder="${escapeHtml(meta.placeholder)}" aria-label="${meta.label}"${enabled ? "" : " disabled"}>
          ${visibilityKey ? `<p class="suite-studio-field-hint">取消后不额外添加${meta.label}${key === "brand" ? "或 Logo" : ""}，可留空；产品包装原有印刷始终保留。</p>` : ""}
        </div>`;
    }

    function warningMessages(data) {
      const messages = [];
      const seen = new Set();
      for (const list of [data?.warnings, data?.suite?.warnings]) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          const message = typeof entry === "string" ? entry.trim() : String(entry?.message || "").trim();
          if (!message || seen.has(message)) continue;
          seen.add(message);
          messages.push(message);
        }
      }
      return messages;
    }

    /**
     * 出图结果本身 —— 「生成后不会显示出来，我只能在生成历史中看」的那一半。
     *
     * 轮询本来就拿得到每个图位的 job 详情，详情里带着这个 job 的 assets，所以图一直是可以显示的，只是之前没有
     * 任何地方把它画出来。这里按图位的状态给出三种样子，任何一种都不留空白：还在生成、出图了、图在但加载不出来。
     *
     * 加载失败不用内联 `onerror`：生产环境的 CSP（server/config/contentSecurityPolicy.js）只允许 'self' 的
     * 脚本，内联事件处理器会被拦掉。`error` 事件不冒泡，但在捕获阶段能被祖先听到，所以监听挂在 root 上。
     */
    function renderSlotImage(entry) {
      const url = resolveAssetUrl(entry.imageUrl);
      const state = entry.failed ? "is-failed"
        : entry.finished ? (url ? "is-ready" : "is-missing")
          : "is-pending";
      const placeholder = state === "is-failed"
        ? "这一张没有生成成功。"
        : state === "is-missing"
          ? "这一张暂时没有可显示的图片，可以稍后重试，或到生成历史里查看。"
          : state === "is-ready"
            ? "图片加载不出来，可以稍后重试，或到生成历史里查看。"
            : "还没出图。";
      const image = url
        ? `<img data-suite-slot-image src="${escapeHtml(url)}" alt="${escapeHtml(`${entry.label}生成结果`)}" loading="lazy">`
        : "";
      return `<figure class="suite-studio-slot-figure ${state}" data-suite-slot-figure="${escapeHtml(entry.slotId)}">
            ${image}
            <span class="suite-studio-slot-placeholder" data-suite-slot-placeholder>${placeholder}</span>
          </figure>`;
    }

    function renderSlotRow(entry, headline, imagePrompt = "") {
      const stateLabel = entry.failed ? "失败"
        : entry.stalled ? "状态未知"
          : slotStatusLabel(entry.slotStatus);
      const progress = Math.min(100, Math.max(0, Number(entry.progress) || 0));
      const stateClass = entry.failed ? " is-failed" : entry.finished ? " is-ok" : " is-running";
      const errorLine = entry.failed && entry.errorMessage
        ? `<span class="suite-studio-slot-error">${escapeHtml(entry.errorMessage)}</span>`
        : "";
      const promptPanel = imagePrompt
        ? `<details class="suite-studio-slot-prompt"><summary>查看 Prompt</summary><textarea rows="8" readonly aria-label="${escapeHtml(entry.label)}实际执行 Prompt">${escapeHtml(imagePrompt)}</textarea></details>`
        : "";
      const retryAction = entry.failed && entry.jobId && entry.generationSlotId
        ? `<button type="button" class="suite-studio-slot-retry" data-suite-slot-retry="${escapeHtml(entry.slotId)}"${entry.retrying ? " disabled" : ""}>${entry.retrying ? "正在重试…" : "重试此图"}</button>`
        : "";
      return `<li class="suite-studio-slot-row${entry.failed ? " is-failed" : ""}" data-suite-result-slot="${escapeHtml(entry.slotId)}" data-suite-slot-job="${escapeHtml(entry.jobId)}" data-suite-slot-version="${escapeHtml(entry.versionId || "")}" data-suite-slot-state="${escapeHtml(entry.status)}">
            <span class="suite-studio-slot-name">${escapeHtml(entry.label)}</span>
            ${renderSlotImage(entry)}
            <span class="suite-studio-slot-progress" data-suite-slot-progress="${progress}" aria-label="${escapeHtml(entry.label)}进度 ${progress}%"><span class="suite-studio-slot-bar"><i style="width:${progress}%"></i></span><em>${progress}%</em></span>
            <span class="suite-studio-slot-state${stateClass}">${stateLabel}</span>
            <span class="suite-studio-slot-headline">${escapeHtml(headline)}</span>
            ${promptPanel}
            ${errorLine}
            ${retryAction}
          </li>`;
    }

    function suiteRevisionEntries(gen) {
      return gen.poll?.entries?.length ? gen.poll.entries : initialPollEntries(gen.result || {});
    }

    function suiteRevisionDisplayEntry(entry, revision) {
      if (!entry || revision.selectedSlotId !== entry.slotId || !revision.result) return entry;
      return {
        ...entry,
        ...revision.result,
        slotId: entry.slotId,
        label: entry.label
      };
    }

    function renderSuiteRevisionPanel(gen) {
      const revision = readSuiteRevisionState();
      const selected = suiteRevisionEntries(gen).find((entry) => entry.slotId === revision.selectedSlotId);
      const entry = suiteRevisionDisplayEntry(selected, revision);
      const imageUrl = resolveAssetUrl(entry?.imageUrl);
      const canEdit = Boolean(entry?.finished && imageUrl);
      const submitting = revision.status === "running";
      const promptDisabled = !canEdit || submitting;
      const submitDisabled = promptDisabled || !entry?.versionId || !revision.prompt.trim();
      const preview = imageUrl
        ? `<img data-suite-revision-image src="${escapeHtml(imageUrl)}" alt="${escapeHtml(`${entry.label}预览图`)}">`
        : `<span class="suite-studio-revision-preview-empty">${selected ? "这张图还没有生成完成" : "点击左侧缩略图查看 1:1 预览"}</span>`;
      return `<div class="suite-studio-revision-panel" data-suite-revision-preview>
          <div class="suite-studio-revision-preview-frame">${preview}</div>
          <div class="suite-studio-revision-meta">
            <strong>${escapeHtml(entry?.label || "未选择图位")}</strong>
            <span>${canEdit ? "可进行二次修改" : "生成完成后可进行二次修改"}</span>
          </div>
          <label class="suite-studio-revision-input">
            <span>提示词</span>
            <textarea data-suite-revision-prompt rows="5" maxlength="1000"${promptDisabled ? " disabled" : ""} placeholder="描述你想修改的内容，例如：背景更浅，产品放大 10%。">${escapeHtml(revision.prompt)}</textarea>
          </label>
          <button type="button" class="suite-studio-revision-submit" data-suite-revision-submit${submitDisabled ? " disabled" : ""}>${submitting ? "正在生成新版本…" : "二次修改"}</button>
          <p class="suite-studio-revision-status${revision.status === "error" ? " is-error" : ""}" data-suite-revision-status role="status" aria-live="polite">${escapeHtml(revision.message)}</p>
        </div>`;
    }

    function syncSuiteRevisionPanel() {
      const preview = root.querySelector("[data-suite-result-preview]");
      if (preview) preview.innerHTML = renderSuiteRevisionPanel(readGeneration());
    }

    function renderProgressPanel(gen) {
      const data = gen.result || {};
      const entries = gen.poll?.entries?.length ? gen.poll.entries : initialPollEntries(data);
      const prompts = Array.isArray(data?.prompts) ? data.prompts : [];
      const promptBySlot = new Map(prompts.map((prompt) => [String(prompt?.slotId || ""), prompt]));
      const warnings = warningMessages(data);
      const styleSummary = formatStyleSummary(data?.suite?.styleSummary);
      const finished = suiteFinishedCount(entries);
      const failed = suiteFailedCount(entries);
      const progress = suiteOverallProgress(entries);
      const revision = readSuiteRevisionState();
      const rows = entries.length
        ? entries.map((entry) => {
          const prompt = promptBySlot.get(entry.slotId) || {};
          return renderSlotRow(
            suiteRevisionDisplayEntry(entry, revision),
            String(prompt.headline || "").trim(),
            String(prompt.imagePrompt || "").trim()
          );
        }).join("")
        : `<li class="suite-studio-slot-row"><span class="suite-studio-slot-name">服务端没有返回任何图位，请稍后重试。</span></li>`;
      return `<div class="suite-studio-result-body" data-suite-result-body>
          <div class="suite-studio-result-layout">
            <section class="suite-studio-result-left" data-suite-result-left>
              <h3 class="suite-studio-result-title">生成进度</h3>
              <div class="suite-studio-overall" data-suite-overall>
                <div class="suite-studio-overall-head">
                  <span>已完成 ${finished}/${entries.length}</span>
                  <b data-suite-overall-percent>${progress}%</b>
                </div>
                <div class="suite-studio-overall-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></div>
                ${failed ? `<p class="suite-studio-overall-failed" data-suite-poll-failed>有 ${failed} 张图生成失败，可稍后重试这些图位。</p>` : ""}
              </div>
              <ul class="suite-studio-slot-list" data-suite-result-jobs>${rows}</ul>
              ${renderGate(data.gate)}
              ${styleSummary ? `<p class="suite-studio-style-summary" data-suite-style-summary>风格摘要：${escapeHtml(styleSummary)}</p>` : ""}
              ${warnings.length ? `<ul class="suite-studio-warnings" data-suite-warnings>${warnings.map((message) => `<li>${escapeHtml(message)}</li>`).join("")}</ul>` : ""}
            </section>
            <aside class="suite-studio-result-preview" data-suite-result-preview aria-label="大图预览和二次修改">${renderSuiteRevisionPanel(gen)}</aside>
          </div>
        </div>`;
    }

    function renderGate(gate) {
      const failed = countOf(gate?.failed);
      const passed = countOf(gate?.passed);
      const text = failed
        ? `一致性检查：有 ${failed} 项需要关注${passed ? `，${passed} 项通过` : ""}`
        : "一致性检查：通过";
      return `<p class="suite-studio-gate${failed ? " is-warn" : " is-ok"}" data-suite-gate>${text}</p>`;
    }

    // 阶段一：编译中的诚实提示 —— 只报「已用时长」和正在做的事，不编造百分比。
    function renderCompileWait(gen) {
      const record = compileClocks.get(activeTaskId);
      const seconds = record ? Math.floor((Date.now() - record.startedAt) / 1000) : 0;
      return `<div class="suite-studio-progress" data-suite-progress>
          <i></i>
          <div class="suite-studio-progress-body">
            <strong data-suite-compile-stage>正在${escapeHtml(gen.stage || "生成")}…</strong>
            <span class="suite-studio-elapsed" data-suite-elapsed>${formatDuration(seconds)}</span>
            <ol class="suite-studio-compile-steps">
              <li>梳理整体风格方向</li>
              <li>规划每个图位要画什么</li>
              <li>撰写图位文案</li>
              <li>合成最终画面描述</li>
            </ol>
            <p class="suite-studio-compile-note">这一步在服务器上一次完成，中途没有可查询的进度。通常需要 2–4 分钟，请保持页面打开。</p>
          </div>
        </div>`;
    }

    function renderResult(gen) {
      if (gen.status === "idle") return "";
      if (gen.status === "running" || gen.status === "cancelling") return renderCompileWait(gen);
      if (gen.status === "interrupted") {
        return `<div class="suite-studio-error" data-suite-interrupted>${escapeHtml(gen.message || "上一次生成等待已中断，请先取消后台任务。")}</div>`;
      }
      if (gen.status === "error") {
        return `<div class="suite-studio-error" data-suite-error role="alert">${escapeHtml(gen.message || "生成失败，请稍后重试。")}</div>`;
      }
      if (gen.status === "cancelled" && !gen.result) {
        return `<div class="suite-studio-error" data-suite-cancelled>${escapeHtml(gen.message || "当前生成已取消。")}</div>`;
      }
      return renderProgressPanel(gen);
    }

    function generationIsCancellable(gen) {
      if (["running", "cancelling", "interrupted"].includes(gen.status)) return true;
      return gen.status === "success" && (gen.poll?.entries || []).some((entry) => entry.submitted && !entry.done);
    }

    function deliveryStatusCopy(gen) {
      if (gen.status === "running") return `正在${gen.stage || "生成"}…`;
      if (gen.status === "interrupted") return "上一次等待已中断，请先取消后台任务后再生成。";
      if (gen.status === "cancelling") return "正在停止当前生成…";
      if (gen.status === "cancelled") return gen.message || "当前生成已停止。";
      if (gen.status === "success") {
        const entries = gen.poll?.entries || [];
        const total = entries.length;
        const finished = suiteFinishedCount(entries);
        const failed = suiteFailedCount(entries);
        if (total && finished >= total) {
          return failed
            ? `生成结束：${total - failed}/${total} 张完成，${failed} 张失败。`
            : "六个图位都已完成，可以查看了。";
        }
        return `六个图位已提交生成，正在自动更新进度（已完成 ${finished}/${total || 6}）。`;
      }
      if (gen.status === "error") return "这次没有提交成功，修改后可以再试一次。";
      return "六个图位一次性排队生成，生成期间请保持页面打开。";
    }

    function renderGenerateBar(gen, task) {
      const running = ["running", "cancelling", "interrupted"].includes(gen.status);
      const resolution = normalizeImageResolution(selectedImageResolutions.get(activeTaskId));
      const ratio = normalizeImageRatio(selectedImageRatios.get(activeTaskId));
      const transparentOption = task?.mode === "single"
        ? `<label class="image-model-control suite-studio-transparent-control"><input type="checkbox" data-suite-transparent-background${selectedTransparentBackgrounds.get(activeTaskId) === true ? " checked" : ""}${running ? " disabled" : ""}><span>&#x900f;&#x660e;&#x80cc;&#x666f;</span></label>`
        : "";
      return `<div class="suite-studio-generate-bar">
          <label class="image-model-control suite-studio-image-provider-control">
            <span>生图渠道</span>
            <select data-suite-image-provider aria-label="本次套图生图服务商"></select>
          </label>
          <label class="image-model-control suite-studio-image-model-control">
            <span>图片模型</span>
            <select data-suite-image-model aria-label="本次套图生图模型"></select>
          </label>
          <label class="image-model-control suite-studio-image-resolution-control">
            <span>分辨率</span>
            <select data-suite-image-resolution aria-label="本次套图生成尺寸"${running ? " disabled" : ""}>
              ${IMAGE_RESOLUTIONS.map((item) => `<option value="${item}"${item === resolution ? " selected" : ""}>${item}</option>`).join("")}
            </select>
          </label>
          <label class="image-model-control suite-studio-image-ratio-control">
            <span>画面比例</span>
            <select data-suite-image-ratio aria-label="本次套图画面比例"${running ? " disabled" : ""}>
              ${IMAGE_RATIOS.map((item) => `<option value="${item}"${item === ratio ? " selected" : ""}>${IMAGE_RATIO_LABELS[item] || item}</option>`).join("")}
            </select>
          </label>
          <div class="suite-studio-generate-actions">
            ${transparentOption}
            <button type="button" class="suite-studio-next suite-studio-generate" data-suite-generate${running ? " disabled" : ""}>${running ? "生成中…" : "生成套图"}${running ? "" : " <span>→</span>"}</button>
            <button type="button" class="suite-studio-cancel" data-suite-cancel${generationIsCancellable(gen) ? "" : " hidden"}${gen.status === "cancelling" ? " disabled" : ""}>${gen.status === "cancelling" ? "正在停止…" : "取消生成"}</button>
            <p class="suite-studio-generate-status" data-suite-generate-status role="status" aria-live="polite">${escapeHtml(deliveryStatusCopy(gen))}</p>
          </div>
        </div>`;
    }

    function renderDelivery(task) {
      const gen = readGeneration();
      return `<div class="suite-studio-delivery" data-suite-delivery>
          ${renderGenerateBar(gen, task)}
          <div class="suite-studio-result" data-suite-result>${renderResult(gen)}</div>
        </div>`;
    }

    function renderStageBody(task) {
      if (task.currentStep === 1) return renderBasicInfo(task);
      if (isColorStep(task)) return renderColorPlaceholder();
      if (isPlanningStep(task)) return renderPlanning();
      if (isDeliveryStep(task)) return renderDelivery(task);
      const stepName = MODE_STEPS[task.mode][task.currentStep - 1];
      return `<div class="suite-studio-placeholder"><i></i><span><strong>${stepName}区域</strong><small>本阶段先完成链路 UI，具体表单与生成能力将在后续接入。</small></span></div>`;
    }

    function advanceBlockingReason(task) {
      if (!task?.mode) return "请先选择套图模式";
      if (task.currentStep === 1) {
        if (!state.isBasicInfoReady(task)) return "请先补全基础资料";
        if (!state.isPlanningReady(task)) return "请先在基础资料里填写风格简报";
        return null;
      }
      if (isPlanningStep(task)) return state.planningBlockingReason(task);
      return null;
    }

    function renderWorkflow(task) {
      const labels = MODE_STEPS[task.mode];
      const stepName = labels[task.currentStep - 1];
      const firstStep = task.currentStep === 1;
      const stageClass = firstStep ? " is-basic-info"
        : isPlanningStep(task) ? " is-planning"
          : isDeliveryStep(task) ? " is-delivery" : "";
      const blocked = Boolean(advanceBlockingReason(task));
      const nextButton = isDeliveryStep(task) ? "" : `<button type="button" class="suite-studio-next" data-suite-next${blocked ? " disabled" : ""}>保存并进入下一步 <span>→</span></button>`;
      return `<section class="suite-studio-workflow">
        <button type="button" class="suite-studio-back" data-suite-back${firstStep ? " disabled" : ""} aria-label="返回上一步"><span aria-hidden="true">←</span>返回上一步</button>
        <div class="suite-studio-mode-lock" data-suite-mode-lock><span>${task.mode === "single" ? "单色号模式" : "多色号模式"}</span><b>模式已锁定</b></div>
        <div class="suite-studio-stage-card${stageClass}">
          <span>STEP ${String(task.currentStep).padStart(2, "0")}</span>
          <h2>${stepName}</h2>
          <p>${stageIntroCopy(task)}</p>
          ${renderStageBody(task)}
          ${nextButton}
        </div>
      </section>`;
    }

    function render() {
      const task = state.readTask(activeTaskId);
      focusedImageField = null;
      root.innerHTML = `<div class="suite-studio-shell">${renderTaskRail()}<main class="suite-studio-main">${task.mode ? renderWorkflow(task) : renderModePicker()}</main></div>`;
      const providerSelect = root.querySelector("[data-suite-image-provider]");
      if (providerSelect && imageModelSelection?.mountProviderSelector) {
        imageModelSelection.mountProviderSelector(providerSelect);
      }
      const modelSelect = root.querySelector("[data-suite-image-model]");
      if (modelSelect && imageModelSelection?.mountSelector) {
        imageModelSelection.mountSelector(modelSelect, { pipelineVersion: "legacy_v5" });
        const savedModelId = selectedImageModels.get(activeTaskId);
        if (savedModelId && Array.from(modelSelect.options).some((option) => option.value === savedModelId)) {
          modelSelect.value = savedModelId;
        }
      }
      const outerMain = root.closest(".main");
      if (outerMain) outerMain.scrollTop = 0;
      const stageScroller = root.querySelector(".suite-studio-main");
      if (stageScroller) stageScroller.scrollTop = 0;
    }

    function isBasicInfoStage() {
      const task = state.readTask(activeTaskId);
      return Boolean(task?.mode) && task.currentStep === 1;
    }

    function isPlanningStage() {
      return isPlanningStep(state.readTask(activeTaskId));
    }

    function isDeliveryStage() {
      return isDeliveryStep(state.readTask(activeTaskId));
    }

    function syncNextButton(task) {
      const next = root.querySelector("[data-suite-next]");
      if (!next) return;
      next.disabled = Boolean(advanceBlockingReason(task));
    }

    function renderRailStatus() {
      const list = root.querySelector(".suite-studio-task-list");
      if (!list) return;
      const task = state.readTask(activeTaskId);
      const active = list.querySelector(`[data-suite-task="${activeTaskId}"] small`);
      if (!task || !active) return;
      active.textContent = `${task.mode === "single" ? "单色号" : "多色号"} · 第 ${task.currentStep}/${task.totalSteps} 步${task.currentStep === 1 && !state.isBasicInfoReady(task) ? " · 待补基础资料" : ""}`;
    }

    function syncBasicInfo() {
      if (!isBasicInfoStage()) return;
      const task = state.readTask(activeTaskId);
      IMAGE_FIELD_KEYS.forEach((field) => {
        const config = IMAGE_FIELDS[field];
        const files = task[config.stateKey];
        const inner = root.querySelector(`[data-suite-image-inner="${field}"]`);
        const count = root.querySelector(`[data-suite-image-count="${field}"]`);
        const hint = root.querySelector(`[data-suite-image-hint="${field}"]`);
        if (inner) inner.innerHTML = renderImageZone(task, field);
        if (count) count.textContent = `已添加 ${files.length} / ${config.limit} 张`;
        if (hint) {
          hint.textContent = imageHintCopy(config, files.length, focusedImageField === field);
          hint.classList.toggle("is-ready", Boolean(files.length));
        }
      });
      DELIVERY_FIELDS.forEach((field) => syncIdentityCount(field));
      syncNextButton(task);
      renderRailStatus();
    }

    function syncFieldHint(field) {
      const task = state.readTask(activeTaskId);
      if (!task) return;
      const config = IMAGE_FIELDS[field];
      const hint = root.querySelector(`[data-suite-image-hint="${field}"]`);
      if (!config || !hint) return;
      const count = task[config.stateKey].length;
      hint.textContent = imageHintCopy(config, count, focusedImageField === field);
      hint.classList.toggle("is-ready", Boolean(count));
    }

    function syncBrief() {
      const plan = state.readPlanning(activeTaskId);
      const count = root.querySelector("[data-suite-brief-count]");
      if (count) count.textContent = `${plan.brief.length} / ${BRIEF_LIMIT}`;
      const hint = root.querySelector("[data-suite-brief-hint]");
      if (hint) {
        hint.textContent = briefHintCopy(plan);
        hint.classList.toggle("is-ready", plan.brief.trim().length >= BRIEF_MIN_CHARS);
        hint.classList.toggle("is-warn", plan.brief.trim().length < BRIEF_MIN_CHARS);
      }
    }

    function syncBasicBrief() {
      if (!isBasicInfoStage()) return;
      syncBrief();
      syncNextButton(state.readTask(activeTaskId));
    }

    function syncPlanning() {
      if (!isPlanningStage()) return;
      syncBrief();
      syncNextButton(state.readTask(activeTaskId));
    }

    function syncClaims(options = {}) {
      if (!isPlanningStage() && !isBasicInfoStage()) return;
      const plan = state.readPlanning(activeTaskId);
      const list = root.querySelector("[data-suite-claims]");
      if (list) list.innerHTML = renderClaimList(plan);
      const count = root.querySelector("[data-suite-claim-count]");
      if (count) count.textContent = `${plan.claims.length} 条`;
      if (options.focusLast) {
        const input = root.querySelector(`[data-suite-claim="${plan.claims.length - 1}"]`);
        input?.focus?.();
      }
    }

    function syncPlanningLines(key) {
      if (!isPlanningStage() && !isBasicInfoStage()) return;
      const plan = state.readPlanning(activeTaskId);
      const count = root.querySelector(`[data-suite-line-count="${key}"]`);
      if (count) count.textContent = `${parseLineList(plan[key]).length} 条`;
    }

    function syncIdentityCount(key) {
      if (!isBasicInfoStage() && !isDeliveryStage()) return;
      const delivery = state.readDelivery(activeTaskId);
      const count = root.querySelector(`[data-suite-identity-count="${key}"]`);
      if (count) count.textContent = `${delivery[key].length} / ${IDENTITY_LIMIT}`;
    }

    function syncPrompt() {
      if (!isBasicInfoStage()) return;
      const task = state.readTask(activeTaskId);
      const count = root.querySelector("[data-suite-prompt-count]");
      if (count) count.textContent = `${task.prompt.length} / ${PROMPT_LIMIT}`;
    }

    function syncDelivery() {
      if (!isDeliveryStage()) return;
      const gen = readGeneration();
      const running = ["running", "cancelling", "interrupted"].includes(gen.status);
      const button = root.querySelector("[data-suite-generate]");
      if (button) {
        button.disabled = running;
        button.innerHTML = running ? "生成中…" : "生成套图 <span>→</span>";
      }
      const cancel = root.querySelector("[data-suite-cancel]");
      if (cancel) {
        cancel.hidden = !generationIsCancellable(gen);
        cancel.disabled = gen.status === "cancelling";
        cancel.textContent = gen.status === "cancelling" ? "正在停止…" : "取消生成";
      }
      const status = root.querySelector("[data-suite-generate-status]");
      if (status) status.textContent = deliveryStatusCopy(gen);
      const result = root.querySelector("[data-suite-result]");
      if (result) result.innerHTML = renderResult(gen);
    }

    function setFieldNote(field, message) {
      const note = root.querySelector(`[data-suite-image-note="${field}"]`);
      if (!note) return;
      const pending = noteTimers.get(field);
      if (pending) clearTimeout(pending);
      note.textContent = message;
      noteTimers.set(field, setTimeout(() => {
        noteTimers.delete(field);
        const current = root.querySelector(`[data-suite-image-note="${field}"]`);
        if (current) current.textContent = "";
      }, 3000));
    }

    function openFilePicker(field) {
      const input = root.querySelector(`[data-suite-image-input="${field}"]`);
      if (input) input.click();
    }

    function addImages(incoming, field = activeImageField) {
      if (!isBasicInfoStage()) return;
      const config = IMAGE_FIELDS[field];
      if (!config) return;
      const files = imageFiles(incoming);
      if (!files.length) return;
      activeImageField = field;
      const result = state.addImages(activeTaskId, field, files);
      scheduleWorkspaceSave();
      syncBasicInfo();
      if (result.duplicateCount) {
        setFieldNote(field, `已跳过 ${result.duplicateCount} 张重复图片`);
        return;
      }
      if (result.overflowCount) setFieldNote(field, `${config.label}最多 ${config.limit} 张，超出部分未加入`);
    }

    // 生成前的最后一次自检，全部是「这个字段还是空的」这一类，不发网络请求。
    //
    // 这里以前还有一道「必须先解析」的门。它随提炼一起移除了：没有提炼，就没有「字段是不是照着旧文本读出来的」
    // 这回事，字段就是用户此刻在这个框里写的东西——它是不是空、够不够长，直接看框里的值就行。
    function preflightError(task, delivery, plan) {
      if (!task?.mode) return "请先选择套图模式。";
      if (!task.productImages.length) return "请先回到「基础资料」添加至少 1 张产品图。";
      if (plan.brief.trim().length < BRIEF_MIN_CHARS) return "请先回到「基础资料」填写风格简报。";
      if (delivery.showProductName && !delivery.productName.trim()) return "请先填写产品名称，或取消额外添加产品名称。";
      if (delivery.showBrand && !delivery.brand.trim()) return "请先填写品牌，或取消额外添加品牌。";
      return null;
    }

    async function uploadAssets(serverTaskId, files, type, signal) {
      const assets = [];
      for (let index = 0; index < files.length; index += UPLOAD_CHUNK) {
        const chunk = files.slice(index, index + UPLOAD_CHUNK);
        const formData = new FormData();
        chunk.forEach((file) => formData.append("files", file));
        formData.append("type", type);
        const data = await request(`/api/tasks/${encodeURIComponent(serverTaskId)}/assets/upload`, {
          method: "POST",
          body: formData,
          signal
        });
        assets.push(...(Array.isArray(data?.assets) ? data.assets : []));
      }
      return assets;
    }

    async function runGeneration() {
      const genTaskId = activeTaskId;
      const currentTask = state.readTask(genTaskId);
      if (!isDeliveryStep(currentTask)) {
        if (currentTask.currentStep !== 1 || advanceBlockingReason(currentTask)) return;
        state.nextStep(genTaskId);
        render();
        scheduleWorkspaceSave();
      }
      if (readGeneration(genTaskId).status === "running") return;
      const task = state.readTask(genTaskId);
      const plan = state.readPlanning(genTaskId);
      const delivery = state.readDelivery(genTaskId);
      const blocked = preflightError(task, delivery, plan);
      if (blocked) {
        setGeneration(genTaskId, { status: "error", message: blocked, result: null, stage: "" });
        syncDelivery();
        return;
      }

      // 重新生成前先清掉上一次的轮询与计时，避免两个计时器同时写同一个任务。
      pauseSuitePoll(genTaskId);
      stopCompileClock(genTaskId);
      const controller = new AbortController();
      generationControllers.set(genTaskId, controller);
      setGeneration(genTaskId, { status: "running", stage: "创建任务", message: "", result: null, poll: null, serverTaskId: "" });
      startCompileClock(genTaskId);
      syncDelivery();
      try {
        const created = await request("/api/tasks", {
          method: "POST",
          body: buildSuiteTaskPayload({
            productName: delivery.productName,
            volume: delivery.volume,
            brief: plan.brief,
            claims: plan.claims,
            forbid: plan.forbid
          }),
          signal: controller.signal
        });
        const serverTaskId = String(created?.task?.id || "").trim();
        if (!serverTaskId) throw new Error("服务端没有返回任务号，请稍后重试。");

        setGeneration(genTaskId, { status: "running", stage: "上传产品图", serverTaskId });
        syncDelivery();
        const productAssets = await uploadAssets(serverTaskId, task.productImages, PRODUCT_ASSET_TYPE, controller.signal);
        const productAssetIds = productAssets.map((asset) => String(asset?.id || "").trim()).filter(Boolean);
        if (!productAssetIds.length) throw new Error("产品图上传失败，请检查网络后重试。");

        setGeneration(genTaskId, { status: "running", stage: "上传参考图" });
        syncDelivery();
        const referenceAssets = task.referenceImages.length
          ? await uploadAssets(serverTaskId, task.referenceImages, REFERENCE_ASSET_TYPE, controller.signal)
          : [];
        const referenceAssetIds = referenceAssets.map((asset) => String(asset?.id || "").trim()).filter(Boolean);
        if (referenceAssetIds.length !== task.referenceImages.length) throw new Error("参考图上传结果不完整，请重试。");
        const stepReferenceAssetIds = referenceAssets.filter((_asset, index) =>
          task.stepReferenceIdentities.includes(fileIdentity(task.referenceImages[index]))).map((asset) => asset.id);

        // 从这里开始，这次请求内部依次完成风格与图位的编译，耗时最长；界面切成「已用时长」等待态。
        setGeneration(genTaskId, { status: "running", stage: "生成中" });
        syncDelivery();
        const selectedModelConfig = imageModelSelection?.resolveModelConfig?.(
          root.querySelector("[data-suite-image-model]"),
          "legacy_v5"
        );
        const transparentBackground = selectedTransparentBackgrounds.get(genTaskId) === true;
        const payload = buildSuiteGeneratePayload({
          taskId: serverTaskId,
          showBrand: delivery.showBrand,
          showProductName: delivery.showProductName,
          productName: delivery.productName,
          brand: delivery.brand,
          volume: delivery.volume,
          brief: plan.brief,
          claims: plan.claims,
          forbid: plan.forbid,
          productAssetIds,
          referenceAssetIds,
          stepReferenceAssetIds,
          modelConfig: selectedModelConfig && {
            ...selectedModelConfig,
            resolution: normalizeImageResolution(root.querySelector("[data-suite-image-resolution]")?.value),
            size: normalizeImageRatio(root.querySelector("[data-suite-image-ratio]")?.value),
            ...(transparentBackground
              ? { outputFormat: "png", background: "transparent" }
              : {})
          }
        });
        const result = await request("/api/suite-studio/generate", { method: "POST", body: payload, signal: controller.signal });
        // 编译完成：停止计时，进入阶段二，开始逐图位轮询真实进度。
        stopCompileClock(genTaskId);
        setGeneration(genTaskId, { status: "success", stage: "", message: "", result });
        startSuitePoll(genTaskId, result);
      } catch (error) {
        stopCompileClock(genTaskId);
        if (!["cancelled", "cancelling"].includes(readGeneration(genTaskId).status)) {
          setGeneration(genTaskId, { status: "error", stage: "", result: null, message: readableGenerationError(error), poll: null });
        }
      } finally {
        if (generationControllers.get(genTaskId) === controller) generationControllers.delete(genTaskId);
      }
      syncDelivery();
    }

    async function retrySuiteSlot(slotId) {
      const taskIdToRetry = activeTaskId;
      const currentEntries = readPollEntries(taskIdToRetry) || [];
      const entry = currentEntries.find((candidate) => candidate.slotId === slotId);
      if (!entry?.jobId || !entry.generationSlotId || entry.retrying) return;

      const queuedEntry = {
        ...entry,
        status: "queued",
        slotStatus: "queued",
        progress: 0,
        finished: false,
        done: false,
        failed: false,
        stalled: false,
        retrying: true,
        errorMessage: ""
      };
      writePollEntries(taskIdToRetry, currentEntries.map((candidate) => (
        candidate.slotId === slotId ? queuedEntry : candidate
      )));
      try {
        await request(`/api/generation-jobs/${encodeURIComponent(entry.jobId)}/slots/${encodeURIComponent(entry.generationSlotId)}/retry`, {
          method: "POST"
        });
        const latest = readPollEntries(taskIdToRetry) || [];
        writePollEntries(taskIdToRetry, latest.map((candidate) => (
          candidate.slotId === slotId ? { ...candidate, retrying: false } : candidate
        )));
        resumeSuitePoll(taskIdToRetry);
      } catch (error) {
        const latest = readPollEntries(taskIdToRetry) || [];
        writePollEntries(taskIdToRetry, latest.map((candidate) => (
          candidate.slotId === slotId
            ? { ...candidate, status: "failed", slotStatus: "failed", finished: true, done: true, failed: true, retrying: false, errorMessage: readableGenerationError(error) }
            : candidate
        )));
      }
    }

    async function pollSuiteRevisionJob(jobId, signal, onUpdate) {
      for (let attempt = 0; attempt < 900; attempt += 1) {
        const detail = await request(`/api/generation-jobs/${encodeURIComponent(jobId)}`, { signal });
        onUpdate(detail);
        if (isTerminalJob(detail?.job)) return detail;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 700);
          signal?.addEventListener?.("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      }
      throw new Error("二次修改等待超时，请稍后查看生成历史。");
    }

    function suiteRevisionAsset(detail) {
      const slot = Array.isArray(detail?.job?.slots) ? detail.job.slots[0] : null;
      const assetId = String(slot?.assetId || "").trim();
      const asset = Array.isArray(detail?.assets)
        ? detail.assets.find((candidate) => String(candidate?.id || "").trim() === assetId) || detail.assets[0]
        : null;
      return {
        versionId: String(slot?.versionId || "").trim(),
        imageUrl: String(asset?.thumbnailUrl || asset?.url || "").trim(),
        status: String(detail?.job?.status || "").trim(),
        slotStatus: String(slot?.status || detail?.job?.status || "").trim(),
        progress: Math.min(100, Math.max(0, Number(detail?.job?.progress) || 0)),
        finished: isTerminalJob(detail?.job),
        failed: detail?.job?.status === "failed" || slot?.status === "failed",
        errorMessage: detail?.job?.status === "failed" || slot?.status === "failed"
          ? lifecycle.slotStatusCopy({ ...slot, status: "failed" }) : ""
      };
    }

    async function submitSuiteRevision() {
      const taskIdToRevise = activeTaskId;
      const revision = readSuiteRevisionState(taskIdToRevise);
      const generation = readGeneration(taskIdToRevise);
      const entry = suiteRevisionEntries(generation).find((candidate) => candidate.slotId === revision.selectedSlotId);
      const displayEntry = suiteRevisionDisplayEntry(entry, revision);
      const userPrompt = revision.prompt.trim();
      if (!displayEntry?.versionId || !displayEntry.finished || !userPrompt) {
        setSuiteRevisionState(taskIdToRevise, { status: "error", message: "请先选择已生成的图片，并填写具体修改要求。" });
        syncSuiteRevisionPanel();
        return;
      }

      const task = state.readTask(taskIdToRevise);
      const delivery = state.readDelivery(taskIdToRevise);
      const plan = state.readPlanning(taskIdToRevise);
      const runId = `suite-revision-${Date.now()}`;
      const controller = new AbortController();
      suiteRevisionControllers.set(taskIdToRevise, controller);
      setSuiteRevisionState(taskIdToRevise, { status: "running", message: "正在提交二次修改…", runId });
      syncSuiteRevisionPanel();
      try {
        const instruction = buildSuiteRevisionInstruction({
          showBrand: delivery.showBrand,
          showProductName: delivery.showProductName,
          userPrompt,
          productName: delivery.productName,
          brand: delivery.brand,
          volume: delivery.volume,
          brief: plan.brief,
          claims: plan.claims,
          forbid: plan.forbid
        });
        const batch = await request("/api/revision-batches", {
          method: "POST",
          body: {
            versionIds: [displayEntry.versionId],
            instruction,
            targetScopes: ["local_effect"]
          },
          signal: controller.signal
        });
        const item = Array.isArray(batch?.items) ? batch.items[0] : null;
        const jobId = String(item?.jobId || batch?.jobs?.[0]?.id || "").trim();
        if (!jobId) throw new Error("服务端没有返回二次修改任务号，请稍后重试。");
        setSuiteRevisionState(taskIdToRevise, { message: "正在生成修改后的图片…" });
        const detail = await pollSuiteRevisionJob(jobId, controller.signal, (jobDetail) => {
          if (readSuiteRevisionState(taskIdToRevise).runId !== runId) return;
          setSuiteRevisionState(taskIdToRevise, { message: `正在生成修改后的图片… ${suiteRevisionAsset(jobDetail).progress}%` });
          syncSuiteRevisionPanel();
        });
        if (readSuiteRevisionState(taskIdToRevise).runId !== runId) return;
        const result = suiteRevisionAsset(detail);
        if (result.failed) throw new Error(result.errorMessage || "二次修改生成失败，请稍后重试。");
        if (!result.versionId || !result.imageUrl) throw new Error("二次修改完成，但没有返回可预览的图片。");
        setSuiteRevisionState(taskIdToRevise, {
          status: "success",
          message: "新版本已生成，原始图片仍保留。",
          result,
          runId
        });
      } catch (error) {
        if (error.name === "AbortError") return;
        if (readSuiteRevisionState(taskIdToRevise).runId !== runId) return;
        setSuiteRevisionState(taskIdToRevise, { status: "error", message: `二次修改失败：${readableGenerationError(error)}` });
      } finally {
        if (suiteRevisionControllers.get(taskIdToRevise) === controller) suiteRevisionControllers.delete(taskIdToRevise);
        if (taskIdToRevise === activeTaskId) {
          syncDelivery();
          syncSuiteRevisionPanel();
        }
      }
    }

    async function cancelGeneration(taskIdToCancel = activeTaskId) {
      const current = readGeneration(taskIdToCancel);
      if (!generationIsCancellable(current) || current.status === "cancelling") return;
      setGeneration(taskIdToCancel, { status: "cancelling" });
      if (taskIdToCancel === activeTaskId) syncDelivery();
      const serverTaskId = String(current.serverTaskId || current.result?.suite?.taskId || "").trim();
      try {
        if (serverTaskId) {
          await request(`/api/tasks/${encodeURIComponent(serverTaskId)}/generation-cancellation`, { method: "POST" });
        }
        generationControllers.get(taskIdToCancel)?.abort();
        pauseSuitePoll(taskIdToCancel);
        stopCompileClock(taskIdToCancel);
        const entries = (current.poll?.entries || []).map((entry) => entry.done ? entry : {
          ...entry,
          status: "cancelled",
          slotStatus: "cancelled",
          finished: true,
          done: true
        });
        setGeneration(taskIdToCancel, {
          status: "cancelled",
          stage: "",
          message: "已停止当前生成；已完成的图片会保留。已提交给上游的图片仍可能完成并进入历史。",
          ...(current.poll ? { poll: { entries, signature: pollSignature(entries) } } : {})
        });
      } catch (error) {
        setGeneration(taskIdToCancel, {
          status: current.status,
          message: `停止失败：${readableGenerationError(error)}`
        });
        resumeSuitePoll(taskIdToCancel);
      }
      if (taskIdToCancel === activeTaskId) syncDelivery();
    }

    function isViewActive() {
      const view = root.closest(".view");
      if (!view) return true;
      return view.classList.contains("active");
    }

    function onDocumentPaste(event) {
      if (!isViewActive() || !isBasicInfoStage()) return;
      const files = imageFiles(event.clipboardData?.files || []);
      if (!files.length) return;
      const hasText = Boolean(event.clipboardData?.getData?.("text/plain"));
      if (hasText) event.preventDefault();
      const field = focusedImageField || activeImageField;
      addImages(files, field);
      setFieldNote(field, `${files.length} 张图片已加入${IMAGE_FIELDS[field].label}`);
    }

    document.addEventListener("paste", onDocumentPaste);

    // 离开这个视图时停下轮询（回到视图再继续）。app.js 只切换 .view 的 active 类，所以这里观察它。
    const viewElement = typeof root.closest === "function" ? root.closest(".view") : null;
    let viewObserver = null;
    if (viewElement && typeof MutationObserver === "function") {
      viewObserver = new MutationObserver(() => {
        if (viewElement.classList.contains("active")) resumeSuitePoll(activeTaskId);
        else pauseSuitePoll(activeTaskId);
      });
      viewObserver.observe(viewElement, { attributes: true, attributeFilter: ["class"] });
    }

    root.addEventListener("click", (event) => {
      const deleteButton = event.target.closest("[data-suite-task-delete]");
      if (deleteButton) {
        event.preventDefault();
        event.stopPropagation();
        void deleteTask(deleteButton.dataset.suiteTaskDelete);
        return;
      }
      const taskToggle = event.target.closest("[data-suite-task-toggle]");
      if (taskToggle) {
        taskRailCollapsed = !taskRailCollapsed;
        render();
        return;
      }
      const newTask = event.target.closest("[data-suite-new-task]");
      if (newTask) return void addTask();
      const taskButton = event.target.closest("[data-suite-task]");
      if (taskButton) {
        const nextTaskId = taskButton.dataset.suiteTask;
        // 切换任务先停掉当前任务的轮询，回到该任务时再继续；快照一直按任务 id 保存。
        if (nextTaskId !== activeTaskId) pauseSuitePoll(activeTaskId);
        if (nextTaskId !== activeTaskId) suiteRevisionControllers.get(activeTaskId)?.abort();
        activeTaskId = nextTaskId;
        activeImageField = IMAGE_FIELD_KEYS[0];
        render();
        resumeSuitePoll(activeTaskId);
        scheduleWorkspaceSave();
        return;
      }
      const modeButton = event.target.closest("[data-suite-mode]");
      if (modeButton) {
        state.selectMode(activeTaskId, modeButton.dataset.suiteMode);
        render();
        scheduleWorkspaceSave();
        return;
      }
      const removeButton = event.target.closest("[data-suite-image-remove]");
      if (removeButton) {
        const field = removeButton.dataset.suiteImageRemove;
        const removed = state.removeImage(activeTaskId, field, removeButton.dataset.suiteImageIdentity);
        removed.forEach(revokePreview);
        const config = IMAGE_FIELDS[field];
        if (config.required && state.readTask(activeTaskId)[config.stateKey].length === 0) {
          setFieldNote(field, `${config.label}为必填项，至少保留 1 张`);
        }
        syncBasicInfo();
        scheduleWorkspaceSave();
        return;
      }
      const addButton = event.target.closest("[data-suite-image-add]");
      if (addButton) {
        activeImageField = addButton.dataset.suiteImageAdd;
        openFilePicker(activeImageField);
        return;
      }
      const claimAdd = event.target.closest("[data-suite-claim-add]");
      if (claimAdd) {
        state.addClaim(activeTaskId, "");
        syncClaims({ focusLast: true });
        scheduleWorkspaceSave();
        return;
      }
      const claimRemove = event.target.closest("[data-suite-claim-remove]");
      if (claimRemove) {
        state.removeClaim(activeTaskId, Number(claimRemove.dataset.suiteClaimRemove));
        syncClaims();
        scheduleWorkspaceSave();
        return;
      }
      const retrySlot = event.target.closest("[data-suite-slot-retry]");
      if (retrySlot) {
        void retrySuiteSlot(retrySlot.dataset.suiteSlotRetry);
        return;
      }
      const resultSlot = event.target.closest("[data-suite-result-slot]");
      if (resultSlot) {
        const revision = readSuiteRevisionState(activeTaskId);
        const selectedSlotId = resultSlot.dataset.suiteResultSlot || "";
        setSuiteRevisionState(activeTaskId, {
          selectedSlotId,
          prompt: revision.selectedSlotId === selectedSlotId ? revision.prompt : "",
          status: revision.selectedSlotId === selectedSlotId ? revision.status : "idle",
          message: revision.selectedSlotId === selectedSlotId ? revision.message : "",
          result: revision.selectedSlotId === selectedSlotId ? revision.result : null
        });
        syncSuiteRevisionPanel();
        return;
      }
      const revisionSubmit = event.target.closest("[data-suite-revision-submit]");
      if (revisionSubmit) {
        void submitSuiteRevision();
        return;
      }
      const generate = event.target.closest("[data-suite-generate]");
      if (generate) {
        void runGeneration();
        return;
      }
      const cancel = event.target.closest("[data-suite-cancel]");
      if (cancel) {
        void cancelGeneration();
        return;
      }
      // Clicking anywhere else inside the frame only focuses it — like an input, paste is next.
      if (event.target.closest("[data-suite-image-zone]")) return;
      if (event.target.closest("[data-suite-back]")) {
        state.previousStep(activeTaskId);
        render();
        scheduleWorkspaceSave();
        return;
      }
      if (event.target.closest("[data-suite-next]")) {
        state.nextStep(activeTaskId);
        render();
        scheduleWorkspaceSave();
      }
    });

    // 出图的 <img> 加载不出来时不能留一块空白：把所在的那一格标成 is-broken，CSS 就会把占位文案露出来。
    // `error` 不冒泡，所以这里必须用捕获阶段。
    root.addEventListener("error", (event) => {
      if (!event.target?.matches?.("[data-suite-slot-image]")) return;
      event.target.closest("[data-suite-slot-figure]")?.classList.add("is-broken");
    }, true);

    root.addEventListener("focusin", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      const field = zone.dataset.suiteImageZone;
      if (focusedImageField === field) return;
      const previous = focusedImageField;
      focusedImageField = field;
      activeImageField = field;
      zone.classList.add("is-focused");
      if (previous) {
        const previousZone = root.querySelector(`[data-suite-image-zone="${previous}"]`);
        if (previousZone) previousZone.classList.remove("is-focused");
        syncFieldHint(previous);
      }
      syncFieldHint(field);
    });

    root.addEventListener("focusout", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      const field = zone.dataset.suiteImageZone;
      const next = event.relatedTarget;
      if (next && zone.contains(next)) return;
      zone.classList.remove("is-focused");
      if (focusedImageField === field) focusedImageField = null;
      syncFieldHint(field);
    });

    root.addEventListener("input", (event) => {
      const prompt = event.target.closest?.("[data-suite-prompt]");
      if (prompt) {
        const value = state.setPrompt(activeTaskId, prompt.value);
        if (prompt.value !== value) prompt.value = value;
        syncPrompt();
        return;
      }
      const brief = event.target.closest?.("[data-suite-brief]");
      if (brief) {
        const value = state.setBrief(activeTaskId, brief.value);
        if (brief.value !== value) brief.value = value;
        if (isBasicInfoStage()) syncBasicBrief();
        else syncPlanning();
        return;
      }
      const claim = event.target.closest?.("[data-suite-claim]");
      if (claim) {
        state.updateClaim(activeTaskId, Number(claim.dataset.suiteClaim), claim.value);
        return;
      }
      const forbid = event.target.closest?.("[data-suite-forbid]");
      if (forbid) {
        state.setPlanningText(activeTaskId, "forbid", forbid.value);
        syncPlanningLines("forbid");
        return;
      }
      const revisionPrompt = event.target.closest?.("[data-suite-revision-prompt]");
      if (revisionPrompt) {
        setSuiteRevisionState(activeTaskId, { prompt: revisionPrompt.value });
        const revision = readSuiteRevisionState(activeTaskId);
        const generation = readGeneration(activeTaskId);
        const entry = suiteRevisionEntries(generation).find((candidate) => candidate.slotId === revision.selectedSlotId);
        const displayEntry = suiteRevisionDisplayEntry(entry, revision);
        const submit = root.querySelector("[data-suite-revision-submit]");
        if (submit) submit.disabled = !displayEntry?.versionId || !displayEntry.finished || !displayEntry.imageUrl || !revisionPrompt.value.trim();
        return;
      }
      const identity = event.target.closest?.("[data-suite-identity]");
      if (identity) {
        const field = identity.dataset.suiteIdentity;
        const value = state.setDeliveryField(activeTaskId, field, identity.value);
        if (identity.value !== value) identity.value = value;
        syncIdentityCount(field);
        syncNextButton(state.readTask(activeTaskId));
        renderRailStatus();
      }
    });

    root.addEventListener("input", scheduleWorkspaceSave);

    root.addEventListener("change", (event) => {
      const visibility = event.target.closest?.("[data-suite-visibility]");
      if (visibility) {
        state.setDeliveryField(activeTaskId, visibility.dataset.suiteVisibility, visibility.checked);
        render();
        scheduleWorkspaceSave();
        return;
      }
      const stepReference = event.target.closest?.("[data-suite-step-reference]");
      if (stepReference) {
        state.setStepReference(activeTaskId, stepReference.dataset.suiteStepReference, stepReference.checked);
        scheduleWorkspaceSave();
        return;
      }
      const modelSelect = event.target.closest?.("[data-suite-image-model]");
      if (modelSelect) {
        selectedImageModels.set(activeTaskId, modelSelect.value);
        scheduleWorkspaceSave();
        return;
      }
      const resolutionSelect = event.target.closest?.("[data-suite-image-resolution]");
      if (resolutionSelect) {
        selectedImageResolutions.set(activeTaskId, normalizeImageResolution(resolutionSelect.value));
        scheduleWorkspaceSave();
        return;
      }
      const ratioSelect = event.target.closest?.("[data-suite-image-ratio]");
      if (ratioSelect) {
        selectedImageRatios.set(activeTaskId, normalizeImageRatio(ratioSelect.value));
        scheduleWorkspaceSave();
        return;
      }
      const transparentBackground = event.target.closest?.("[data-suite-transparent-background]");
      if (transparentBackground) {
        selectedTransparentBackgrounds.set(activeTaskId, transparentBackground.checked === true);
        scheduleWorkspaceSave();
        return;
      }
      const input = event.target.closest?.("[data-suite-image-input]");
      if (!input) return;
      addImages(input.files || [], input.dataset.suiteImageInput);
      input.value = "";
    });

    root.addEventListener("dragover", (event) => {
      if (!event.target.closest?.("[data-suite-image-zone]")) return;
      event.preventDefault();
    });

    root.addEventListener("dragenter", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      event.preventDefault();
      dragDepth += 1;
      activeImageField = zone.dataset.suiteImageZone;
      zone.classList.add("is-dragging");
    });

    root.addEventListener("dragleave", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) zone.classList.remove("is-dragging");
    });

    root.addEventListener("drop", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      event.preventDefault();
      dragDepth = 0;
      zone.classList.remove("is-dragging");
      const field = zone.dataset.suiteImageZone;
      const files = imageFiles(event.dataTransfer?.files || []);
      if (!files.length) return;
      addImages(files, field);
      setFieldNote(field, `${files.length} 张图片已加入${IMAGE_FIELDS[field].label}`);
    });

    const ready = (async () => {
      let restored = false;
      if (persistence) {
        try {
          restored = restoreWorkspace(await persistence.load(ownerKey));
        } catch (error) {
          console.error("[suite-studio-persistence]", error);
        }
      }
      if (!restored) {
        state.createTask(taskId);
        taskIds.push(taskId);
      }
      persistenceReady = true;
      render();
      resumeSuitePoll(activeTaskId);
      if (!restored) scheduleWorkspaceSave();
    })();
    return {
      addImages: (field, files) => state.addImages(taskId, field, files),
      destroy() {
        if (persistenceTimer) clearTimeout(persistenceTimer);
        persistenceTimer = null;
        void saveWorkspace();
        document.removeEventListener("paste", onDocumentPaste);
        viewObserver?.disconnect();
        // Every timer this workspace owns must die with it: polling, and the compile clock.
        pollRuns.forEach((run) => { if (run.timer) clearTimeout(run.timer); });
        pollRuns.clear();
        compileClocks.forEach((record) => clearInterval(record.timer));
        compileClocks.clear();
        generationControllers.forEach((controller) => controller.abort());
        generationControllers.clear();
        suiteRevisionControllers.forEach((controller) => controller.abort());
        suiteRevisionControllers.clear();
        noteTimers.forEach((timer) => clearTimeout(timer));
        noteTimers.clear();
        previewUrls.forEach((url) => globalThis.URL?.revokeObjectURL?.(url));
        previewUrls.clear();
      },
      ready,
      generate: () => runGeneration(),
      isBasicInfoReady: state.isBasicInfoReady,
      previousStep: state.previousStep,
      readDelivery: () => state.readDelivery(taskId),
      readPlanning: () => state.readPlanning(taskId),
      readTask: state.readTask,
      removeImage: (field, identity) => state.removeImage(taskId, field, identity),
      selectMode: state.selectMode,
      setBrief: (value) => state.setBrief(taskId, value),
      // 绑定到本工作区的任务 id，和上面几个读接口一致：调用方拿到的句柄不该还要自己记得那个 id。
      setPrompt: (value) => state.setPrompt(taskId, value)
    };
  }

  return {
    BRIEF_LIMIT,
    BRIEF_MIN_CHARS,
    BRIEF_ROWS,
    CLAIM_LIMIT,
    IMAGE_FIELDS,
    IMAGE_LIMITS,
    IMAGE_RESOLUTIONS,
    DEFAULT_IMAGE_RESOLUTION,
    IMAGE_RATIOS,
    DEFAULT_IMAGE_RATIO,
    PRODUCT_ASSET_TYPE,
    PROMPT_LIMIT,
    REFERENCE_ASSET_TYPE,
    SLOT_LABELS,
    SLOT_STATUS_LABELS,
    SUITE_POLL_INTERVAL_MS,
    TERMINAL_STATUSES,
    buildSuiteGeneratePayload,
    buildSuiteRevisionInstruction,
    buildSuiteTaskPayload,
    createSuiteStudioPersistence,
    createSuiteStudioState,
    formatStyleSummary,
    formatDuration,
    isTerminalJob,
    isTerminalStatus,
    mount,
    parseLineList,
    normalizeImageResolution,
    normalizeImageRatio,
    slotLabel,
    slotStatusLabel,
    suiteFailedCount,
    suiteFinishedCount,
    suiteOverallProgress
  };
}));
