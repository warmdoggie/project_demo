(function (root, factory) {
  const api = factory();
  root.FrameProductCardUiAdapters = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const ARRAY_FACT_FIELDS = [
    "packageText", "claims", "ingredients", "accessories",
    "craft", "usageAdvice", "afterSales"
  ];
  const TEXT_FACT_FIELDS = ["dimensions"];

  function text(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function lines(value) {
    return (Array.isArray(value) ? value : String(value || "").split(/\r?\n/))
      .map(text)
      .filter(Boolean);
  }

  function renderedFactValue(value) {
    return Array.isArray(value) ? value.map(text).filter(Boolean).join("; ") : text(value);
  }

  function buildProductCardMaterialFeedback(workflow, result) {
    const inputId = {
      promptOptimization: "temuProductIdentityFiles",
      single: "singleProductFile"
    }[workflow] || "";
    if (!inputId) return { inputId: "", items: [] };
    return {
      inputId,
      items: (Array.isArray(result?.images) ? result.images : []).map((image) => ({
        id: text(image?.id),
        fileName: text(image?.fileName) || "商品卡图片",
        thumbnailUrl: text(image?.thumbnailUrl || image?.url),
        sourceLabel: "来自商品卡",
        removable: false
      }))
    };
  }

  function mergeProductCardMaterialFeedback(libraryAssets = [], productCardItems = []) {
    return [
      ...(Array.isArray(libraryAssets) ? libraryAssets : []).map((asset) => ({
        id: text(asset?.id),
        fileName: text(asset?.fileName) || "素材图",
        thumbnailUrl: text(asset?.thumbnailUrl || asset?.url),
        sourceLabel: "来自素材库",
        removable: true,
        origin: "library"
      })),
      ...(Array.isArray(productCardItems) ? productCardItems : []).map((item) => ({
        ...item,
        origin: "productCard"
      }))
    ];
  }

  function differingEmptyFields(skuFacts) {
    return new Set([...TEXT_FACT_FIELDS, ...ARRAY_FACT_FIELDS].filter((field) => {
      const values = skuFacts.map((entry) => renderedFactValue(entry?.facts?.[field]));
      return values.some(Boolean) && values.some((value) => !value);
    }));
  }

  function serializeSkuFormEntries(entries = {}) {
    const result = {
      skuCode: text(entries.skuCode),
      label: text(entries.label),
      color: text(entries.color),
      specification: text(entries.specification)
    };
    const inheritFields = [];
    for (const field of [...TEXT_FACT_FIELDS, ...ARRAY_FACT_FIELDS]) {
      if (entries[`${field}__mode`] !== "override") {
        inheritFields.push(field);
        continue;
      }
      result[field] = ARRAY_FACT_FIELDS.includes(field) ? lines(entries[field]) : text(entries[field]);
    }
    result.inheritFields = inheritFields;
    return result;
  }

  function formatSkuFactGroups(skuFacts = []) {
    const labels = {
      dimensions: "dimensions",
      packageText: "package",
      claims: "claims",
      ingredients: "ingredients",
      accessories: "accessories",
      craft: "craft",
      usageAdvice: "usage",
      afterSales: "after-sales"
    };
    const entries = Array.isArray(skuFacts) ? skuFacts : [];
    const explicitEmptyFields = differingEmptyFields(entries);
    return entries.map((entry) => {
      const identity = [entry?.skuCode, entry?.label].map(text).filter(Boolean).join(" | ") || text(entry?.skuId);
      const values = [...TEXT_FACT_FIELDS, ...ARRAY_FACT_FIELDS].flatMap((field) => {
        const value = entry?.facts?.[field];
        const rendered = renderedFactValue(value);
        if (rendered) return [`${labels[field]}: ${rendered}`];
        return explicitEmptyFields.has(field) ? [`${labels[field]}: explicitly empty`] : [];
      });
      return values.length ? `SKU ${identity}: ${values.join("; ")}` : `SKU ${identity}: no additional facts`;
    });
  }

  function buildSkuReviewRows(skuGroups = []) {
    return (Array.isArray(skuGroups) ? skuGroups : []).map((group) => ({
      skuId: text(group?.skuId),
      identity: [group?.skuCode, group?.label].map(text).filter(Boolean).join(" | ") || text(group?.skuId),
      fields: Object.entries(group?.facts || {}).map(([field, value]) => {
        const normalizedValue = Array.isArray(value) ? value.map(text).filter(Boolean) : text(value);
        const displayValue = Array.isArray(normalizedValue) ? normalizedValue.join("\n") : normalizedValue;
        return {
          field,
          value: normalizedValue,
          displayValue: displayValue || "（显式空）"
        };
      })
    }));
  }

  function buildUploadFeedback(result = {}, fileNames = []) {
    const failures = Array.isArray(result.failures) ? result.failures : [];
    const failuresByName = new Map(failures.map((failure) => [text(failure?.fileName), failure]));
    const rows = (Array.isArray(fileNames) ? fileNames : []).map((fileName) => {
      const normalizedName = text(fileName);
      const failure = failuresByName.get(normalizedName);
      return failure
        ? { fileName: normalizedName, status: "failed", message: `上传失败：${failure.message}` }
        : { fileName: normalizedName, status: "succeeded", message: "上传成功，已加入图片库。" };
    });
    const imageCount = Array.isArray(result.images) ? result.images.length : 0;
    return {
      rows,
      summary: failures.length
        ? `${imageCount} 个成功，${failures.length} 个失败；成功图片已保留。`
        : `已上传 ${imageCount} 个图片。`,
      clearInput: failures.length === 0,
      disableSubmit: true
    };
  }

  function appendSkuFactsToPrompt(prompt, skuFacts) {
    const base = text(prompt);
    const groups = formatSkuFactGroups(skuFacts);
    return groups.length ? `${base}\n\nReviewed SKU-specific facts:\n${groups.join("\n")}` : base;
  }

  function buildPromptOptimizationFacts(input = {}, submission = {}, sourceAssetIds = []) {
    const reviewedFacts = submission?.productFacts || {};
    const value = (field) => Object.prototype.hasOwnProperty.call(reviewedFacts, field)
      ? reviewedFacts[field]
      : input[field];
    return {
      productName: value("productName"),
      brand: value("brand"),
      packageText: value("packageText"),
      skus: value("skus"),
      dimensions: value("dimensions"),
      claims: value("claims"),
      ingredients: value("ingredients"),
      accessories: value("accessories"),
      craft: value("craft"),
      usageAdvice: value("usageAdvice"),
      afterSales: value("afterSales"),
      modelProfile: input.modelProfile,
      skuFacts: reviewedFacts.skuFacts || [],
      sourceAssetIds
    };
  }

  function validatePromptOptimizationRequiredFacts(slotIds = [], facts = {}) {
    const requiredBySlot = {
      core_selling_point: "claims",
      comparison: "claims",
      dimensions: "dimensions",
      specification_table: "dimensions",
      ingredients: "ingredients",
      accessories: "accessories",
      craft: "craft",
      usage_advice: "usageAdvice",
      after_sales: "afterSales",
      sku_series: "skus",
      model: "modelProfile"
    };
    const hasValue = (value) => Array.isArray(value) ? value.length > 0 : Boolean(text(value));
    for (const slotId of slotIds) {
      const field = requiredBySlot[slotId];
      if (!field) continue;
      if (hasValue(facts[field])) continue;
      const skuFacts = Array.isArray(facts.skuFacts) ? facts.skuFacts : [];
      const selectedSkuIds = [...new Set((Array.isArray(facts.skus) ? facts.skus : []).map((sku) => text(sku?.id)).filter(Boolean))];
      const selectedSkuSet = new Set(selectedSkuIds);
      const groupedBySkuCode = new Map();
      for (const entry of skuFacts) {
        const skuCode = text(entry?.skuCode);
        if (!groupedBySkuCode.has(skuCode)) groupedBySkuCode.set(skuCode, []);
        groupedBySkuCode.get(skuCode).push(entry);
      }
      const invalidSkuIds = selectedSkuIds.length
        ? selectedSkuIds.filter((skuId) => {
          const groups = groupedBySkuCode.get(skuId) || [];
          return groups.length !== 1 || !hasValue(groups[0]?.facts?.[field]);
        })
        : [...groupedBySkuCode.entries()]
          .filter(([, groups]) => groups.length !== 1 || !hasValue(groups[0]?.facts?.[field]))
          .map(([skuCode, groups], index) => skuCode || text(groups[0]?.skuId) || text(groups[0]?.label) || String(index + 1));
      const unexpectedSkuIds = selectedSkuIds.length
        ? skuFacts
          .filter((entry) => !selectedSkuSet.has(text(entry?.skuCode)))
          .map((entry, index) => text(entry?.skuCode) || text(entry?.skuId) || text(entry?.label) || String(index + 1))
        : [];
      const issueSkuIds = [...new Set([...invalidSkuIds, ...unexpectedSkuIds])];
      if (!skuFacts.length || issueSkuIds.length) {
        const suffix = issueSkuIds.length ? ` for SKU ${issueSkuIds.join(", ")}` : "";
        throw new Error(`${slotId} requires ${field}${suffix}`);
      }
    }
  }

  function mergeCommittedProductCardDetail(current, committed = {}) {
    return {
      ...(current || {}),
      ...committed,
      skus: Array.isArray(committed.skus) ? committed.skus : (current?.skus || []),
      images: Array.isArray(committed.images) ? committed.images : (current?.images || [])
    };
  }

  function resetChooserOperationControls(controls = []) {
    for (const control of controls) control.disabled = false;
  }

  function buildReviewedSubmissionFacts(facts = {}, result = null) {
    const reviewed = Object.fromEntries(Object.entries(facts || {}).map(([field, value]) => [
      field,
      Array.isArray(value) ? [...value] : value
    ]));
    for (const field of result?.differingFields || []) {
      reviewed[field] = ARRAY_FACT_FIELDS.includes(field) ? [] : "";
    }
    if (result?.skuFacts) reviewed.skuFacts = result.skuFacts;
    return reviewed;
  }

  function withReviewedSkuFacts(facts = {}, result = null) {
    return buildReviewedSubmissionFacts(facts, result);
  }

  function chooserOwnerIsCurrent(owner, current) {
    return Boolean(owner && current && current.visible !== false
      && owner.token === current.token
      && owner.workflow === current.workflow
      && owner.controller === current.controller);
  }

  function selectedImageVersions(state) {
    const selectedIds = new Set(Array.isArray(state?.selectedImageIds) ? state.selectedImageIds : []);
    return (Array.isArray(state?.card?.images) ? state.card.images : [])
      .filter((image) => selectedIds.has(image.id))
      .map((image) => [
        image.id,
        image.updatedAt || "",
        image.role || "",
        image.thumbnailUrl || image.url || "",
        image.fileName || ""
      ].join("\u0000"))
      .sort();
  }

  function sameList(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  function reviewStepAfterRefresh(before = {}, after = {}) {
    if (!after.card || after.card.status !== "active") {
      return { step: "search", message: after.message || "The product card is no longer available. Select it again." };
    }
    const beforeSkuIds = Array.isArray(before.selectedSkuIds) ? before.selectedSkuIds : [];
    const afterSkuIds = Array.isArray(after.selectedSkuIds) ? after.selectedSkuIds : [];
    if (!afterSkuIds.length || !sameList(beforeSkuIds, afterSkuIds)) {
      return { step: "skus", message: after.message || "Select at least one active SKU before review." };
    }
    const beforeImageIds = Array.isArray(before.selectedImageIds) ? before.selectedImageIds : [];
    const afterImageIds = Array.isArray(after.selectedImageIds) ? after.selectedImageIds : [];
    if (!sameList(beforeImageIds, afterImageIds)
      || !sameList(selectedImageVersions(before), selectedImageVersions(after))) {
      return { step: "images", message: after.message || "Selected product images changed. Review the image selection again." };
    }
    return { step: "review", message: after.message || "" };
  }

  function freezeProductCardSubmission(value) {
    if (Array.isArray(value)) return Object.freeze(value.map(freezeProductCardSubmission));
    if (!value || typeof value !== "object") return value;
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, freezeProductCardSubmission(entry)])
    ));
  }

  async function prepareReviewedProductCardSubmission(options = {}) {
    const selection = options.selection;
    const collectCurrentFacts = () => typeof options.currentProductFacts === "function"
      ? options.currentProductFacts()
      : options.currentProductFacts;
    const requireReview = (message, step) => {
      if (selection) selection.needsReview = true;
      if (typeof options.onReviewRequired === "function") options.onReviewRequired(message, step);
      throw new Error("商品卡内容已变化，请重新审核后再创建任务。");
    };
    if (!selection?.result || !selection.controller) {
      return freezeProductCardSubmission({
        productFacts: collectCurrentFacts(),
        productCardSource: null,
        expectedSelection: null
      });
    }
    if (selection.needsReview) {
      return requireReview("商品卡内容已变化，请重新审核后再创建任务。");
    }
    const beforeRefresh = selection.controller.getState();
    let refreshed;
    try {
      refreshed = await selection.controller.refresh();
    } catch (error) {
      if (!["NOT_FOUND", "PRODUCT_CARD_ARCHIVED"].includes(error?.code)) throw error;
      return requireReview(error.message || "商品卡选择已失效，请重新选择。", "search");
    }
    const transition = reviewStepAfterRefresh(beforeRefresh, refreshed);
    if (refreshed.message || !refreshed.fillPlan || transition.step !== "review") {
      return requireReview(
        transition.message || refreshed.message || "商品卡选择已失效，请重新选择。",
        transition.step
      );
    }
    return freezeProductCardSubmission({
      productFacts: buildReviewedSubmissionFacts(collectCurrentFacts(), selection.result),
      productCardSource: selection.result.productCardSource,
      expectedSelection: {
        card: refreshed.resolved.card,
        skus: refreshed.resolved.skus,
        images: refreshed.resolved.images
      }
    });
  }

  async function runPromptOptimizationPlanCreation(options = {}) {
    let input = options.collectInput();
    if (input.existingTask?.id
      && input.existingTask.clientSubmissionId
      && input.clientSubmissionId !== input.existingTask.clientSubmissionId) {
      throw new Error("Existing task submission identity does not match this workspace");
    }
    const chooser = options.productCardChooser;
    const productCardSubmission = await chooser.prepareProductCardSubmission("promptOptimization", () => {
      input = options.collectInput();
      if (input.pipelineVersion === "identity_creative_v1") return {};
      return {
        productName: input.productName,
        brand: input.brand,
        dimensions: input.dimensions,
        packageText: input.packageText,
        skus: input.skus,
        claims: input.claims,
        ingredients: input.ingredients,
        accessories: input.accessories,
        craft: input.craft,
        usageAdvice: input.usageAdvice,
        afterSales: input.afterSales
      };
    });
    const identityMode = input.pipelineVersion === "identity_creative_v1";
    const taskProductName = identityMode ? "待识别产品" : input.productName || "待识别产品";
    const taskInput = {
      title: `${taskProductName} · TEMU Prompt 优化`,
      productName: taskProductName,
      clientSubmissionId: input.clientSubmissionId,
      imageTypes: input.suiteSlots.map((slot) => slot.slotType),
      visualStyle: identityMode ? "" : input.visualStyle,
      sellingPoints: identityMode ? "" : input.claims.join("；")
    };
    let task = input.existingTask?.id ? input.existingTask : null;
    let productCardAssets = [];
    if (task) {
      productCardAssets = Array.isArray(input.productCardAssets) ? input.productCardAssets : [];
    } else if (productCardSubmission.productCardSource) {
      const atomic = await chooser.createBackendProductCardTask("suite", taskInput, productCardSubmission);
      task = atomic.task;
      productCardAssets = atomic.assets;
    } else {
      task = await chooser.createBackendTask("suite", {
        ...taskInput,
        ...(identityMode ? {} : { productFacts: productCardSubmission.productFacts }),
        productCardSource: null
      });
    }
    const taskCreatedOutcome = typeof options.onTaskCreated === "function"
      ? await options.onTaskCreated(task)
      : null;
    if (taskCreatedOutcome?.sessionExpired) {
      return { task, standardAssets: [], styleAssets: [], plan: null, sessionExpired: true };
    }
    const isExistingTaskAsset = (asset) => asset.workspaceAssetSource === "task"
      || Boolean(task?.id && asset.taskId === task.id);
    const existingStandards = input.standardLibraryAssets.filter(isExistingTaskAsset);
    const reusableStandards = input.standardLibraryAssets.filter((asset) => !isExistingTaskAsset(asset));
    const existingStyles = input.styleLibraryAssets.filter(isExistingTaskAsset);
    const reusableStyles = input.styleLibraryAssets.filter((asset) => !isExistingTaskAsset(asset));
    const [uploadedStandards, reusedStandards, uploadedStyles, reusedStyles] = await Promise.all([
      options.uploadAssets(task.id, input.standardFiles, "product_standard"),
      options.reuseAssets(task.id, reusableStandards, "product_standard"),
      options.uploadAssets(task.id, input.styleFiles, "reference_layout"),
      options.reuseAssets(task.id, reusableStyles, "reference_layout")
    ]);
    const standardAssets = [...productCardAssets, ...existingStandards, ...uploadedStandards, ...reusedStandards];
    const styleAssets = [...existingStyles, ...uploadedStyles, ...reusedStyles];
    if (typeof options.onAssetsReady === "function") options.onAssetsReady({ standardAssets, styleAssets });
    const productFacts = buildPromptOptimizationFacts(
      input,
      productCardSubmission,
      standardAssets.map((asset) => asset.id)
    );
    if (!identityMode) {
      validatePromptOptimizationRequiredFacts(input.selectedSlotIds, productFacts);
    }
    const created = await options.apiRequest("/api/prompt-optimizations", {
      method: "POST",
      body: {
        taskId: task.id,
        preparationKey: input.clientSubmissionId || task.id,
        pipelineVersion: input.pipelineVersion,
        creativeInputMode: input.creativeInputMode,
        ...(identityMode ? {} : { productFacts }),
        suiteSlots: input.suiteSlots,
        styleReferenceAssetIds: styleAssets.map((asset) => asset.id),
        visualStyle: identityMode ? "" : input.visualStyle,
        productIdentityAssetIds: standardAssets.map((asset) => asset.id),
        creativeReferenceAssetIds: styleAssets.map((asset) => asset.id),
        userDirection: input.userDirection
      }
    });
    if (typeof options.onPlanCreated === "function") options.onPlanCreated(created.plan);
    const configuredExecutionLeaseMs = Number(created.plan?.executionLeaseMs);
    const executionLeaseMs = Number.isFinite(configuredExecutionLeaseMs) && configuredExecutionLeaseMs > 0
      ? configuredExecutionLeaseMs
      : 15 * 60 * 1000;
    const activeExecution = created.plan?.promptExecutions?.some((execution) => {
      if (execution?.status !== "started") return false;
      const startedAt = Date.parse(execution.startedAt || "");
      return Number.isFinite(startedAt) && Date.now() - startedAt < executionLeaseMs;
    });
    if (created.replayed && activeExecution) {
      return { productCardSubmission, task, standardAssets, styleAssets, productFacts, plan: created.plan, pending: true };
    }
    if ((created.replayed && created.plan?.status !== "draft") || created.plan?.status === "analyzed") {
      return { productCardSubmission, task, standardAssets, styleAssets, productFacts, plan: created.plan };
    }
    const analyzed = await options.apiRequest(`/api/prompt-optimizations/${created.plan.id}/analyze`, {
      method: "POST",
      body: {}
    });
    return { productCardSubmission, task, standardAssets, styleAssets, productFacts, plan: analyzed.plan };
  }

  async function runOwnedChooserReview(options = {}) {
    const before = options.controller.getState();
    let refreshed;
    try {
      refreshed = await options.controller.refresh();
    } catch (error) {
      if (!options.isCurrent(options.owner)) return { status: "stale" };
      if (!["NOT_FOUND", "PRODUCT_CARD_ARCHIVED"].includes(error?.code)) throw error;
      const outcome = {
        status: "fallback",
        step: "search",
        message: error.message || "The product card is no longer available. Select it again.",
        state: options.controller.getState()
      };
      if (typeof options.onFallback === "function") options.onFallback(outcome);
      return outcome;
    }
    if (!options.isCurrent(options.owner)) return { status: "stale" };
    const transition = reviewStepAfterRefresh(before, refreshed);
    if (transition.step !== "review") {
      const outcome = { status: "fallback", ...transition, state: refreshed };
      if (typeof options.onFallback === "function") options.onFallback(outcome);
      return outcome;
    }
    const plan = options.controller.buildFillPlan(options.currentFields || {});
    if (!options.isCurrent(options.owner)) return { status: "stale" };
    const outcome = {
      status: "review",
      step: "review",
      message: transition.message,
      plan,
      state: options.controller.getState()
    };
    if (typeof options.onReview === "function") options.onReview(outcome);
    return outcome;
  }

  async function runOwnedChooserConfirm(options = {}) {
    const before = options.controller.getState();
    const result = await options.controller.confirm(options.currentFields || {});
    if (!options.isCurrent(options.owner)) return { status: "stale" };
    if (!result) {
      const state = options.controller.getState();
      const transition = reviewStepAfterRefresh(before, state);
      if (transition.step !== "review") {
        const outcome = { status: "fallback", ...transition, state, result: null };
        if (typeof options.onFallback === "function") options.onFallback(outcome);
        return outcome;
      }
      const outcome = {
        status: "review",
        result: null,
        state,
        message: state.message || "Content changed. Review it again."
      };
      if (typeof options.onReview === "function") options.onReview(outcome);
      return outcome;
    }
    const outcome = { status: "confirmed", result, state: options.controller.getState() };
    if (typeof options.onConfirmed === "function") options.onConfirmed(result, outcome);
    return outcome;
  }

  async function runCommittedMutation(options = {}) {
    const value = await options.mutate();
    if (typeof options.onCommitted === "function") await options.onCommitted(value);
    const reload = () => options.refresh(value);
    try {
      const refreshValue = await reload();
      return {
        committed: true,
        refreshed: refreshValue !== false,
        refreshError: null,
        value,
        refreshValue,
        reload
      };
    } catch (refreshError) {
      return { committed: true, refreshed: false, refreshError, value, refreshValue: null, reload };
    }
  }

  return {
    ARRAY_FACT_FIELDS,
    TEXT_FACT_FIELDS,
    appendSkuFactsToPrompt,
    buildProductCardMaterialFeedback,
    buildPromptOptimizationFacts,
    buildReviewedSubmissionFacts,
    buildSkuReviewRows,
    buildUploadFeedback,
    chooserOwnerIsCurrent,
    formatSkuFactGroups,
    mergeCommittedProductCardDetail,
    mergeProductCardMaterialFeedback,
    prepareReviewedProductCardSubmission,
    resetChooserOperationControls,
    reviewStepAfterRefresh,
    runCommittedMutation,
    runOwnedChooserConfirm,
    runOwnedChooserReview,
    runPromptOptimizationPlanCreation,
    serializeSkuFormEntries,
    validatePromptOptimizationRequiredFacts,
    withReviewedSkuFacts
  };
}));
