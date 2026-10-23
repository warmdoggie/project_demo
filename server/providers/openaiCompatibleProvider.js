const dns = require("dns").promises;
const net = require("net");
const { Blob } = require("buffer");
const OpenAI = require("openai");
const sharp = require("sharp");
const { Agent, FormData, ProxyAgent, fetch: undiciFetch, setGlobalDispatcher } = require("undici");
const { createHttpError } = require("../utils/errors");
const { assetToDataUrl, readImageAsset } = require("../services/imageContentService");
const {
  compileGptImageRequest,
  normalizeAspectRatio,
  normalizeImageModel
} = require("./gptImageRequestCompiler");
const {
  assertLocalProxyAvailable,
  classifyTransportError,
  providerFailureCategory,
  withTransientRetry
} = require("./providerTransport");

let proxyConfigured = false;
const blockedDownloadAddresses = new net.BlockList();

for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]
]) {
  blockedDownloadAddresses.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b:1::", 48],
  ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fec0::", 10], ["fe80::", 10], ["ff00::", 8]
]) {
  blockedDownloadAddresses.addSubnet(address, prefix, "ipv6");
}

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function validatedRequestedCount(value, maxOutputCount) {
  const requestedCount = value === undefined ? 1 : value;
  if (typeof requestedCount !== "number"
    || !Number.isInteger(requestedCount)
    || requestedCount < 1
    || requestedCount > maxOutputCount) {
    throw createHttpError(400, "VALIDATION_ERROR", `requestedCount must be an integer from 1 to ${maxOutputCount}`);
  }
  return requestedCount;
}

function failureCategoryFromStatus(statusCode) {
  if (statusCode === 400 || statusCode === 422) return "validation";
  if (statusCode === 401 || statusCode === 402 || statusCode === 403) return "authentication";
  if (statusCode === 429) return "rate_limit";
  if (statusCode >= 500) return "upstream";
  return "unknown";
}

function providerError(message, details = {}) {
  const error = new Error(message);
  for (const key of ["provider", "model", "statusCode", "upstreamTaskId", "providerStatus", "failureCategory", "recoveryPending", "retryAfterMs", "requestStage", "transportCode"]) {
    if (details[key] !== undefined && details[key] !== "") error[key] = details[key];
  }
  return error;
}

function classifiedDownloadError(message, details = {}) {
  const error = new Error(message);
  if (details.code) error.code = details.code;
  if (details.statusCode) error.statusCode = details.statusCode;
  return error;
}

function safeTransportCode(error) {
  const code = String(error?.cause?.code || error?.code || "").toUpperCase();
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
}

function configureProxy(proxyUrl) {
  const normalizedProxyUrl = String(proxyUrl || "").trim();

  if (!normalizedProxyUrl || proxyConfigured) return;

  setGlobalDispatcher(new ProxyAgent(normalizedProxyUrl));
  proxyConfigured = true;
}

function getClient(options = {}) {
  if (!options.apiKey) {
    throw new Error(`${options.apiKeyName || "OPENAI_API_KEY"} is required when AI_PROVIDER=${options.providerLabel || "openai"}`);
  }

  configureProxy(options.proxyUrl);
  return new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseURL || undefined,
    timeout: options.timeoutMs || 300000,
    maxRetries: options.maxRetries ?? 1
  });
}

function sourceAssetOrder(left, right, sourceImageId) {
  if (!sourceImageId || left.id === right.id) return 0;
  if (left.id === sourceImageId) return -1;
  if (right.id === sourceImageId) return 1;
  return 0;
}

function sortedInputAssets(input) {
  const assets = Array.isArray(input.assets) ? [...input.assets] : [];
  if (input.operationMode === "exact_edit") {
    const sourceId = input.assetRoles?.sourceImageId;
    const replacementIds = input.assetRoles?.replacementReferenceIds || [];
    const referenceIds = input.assetRoles?.referenceIds || [];
    const orderedIds = [sourceId, ...replacementIds, ...referenceIds].filter(Boolean);
    return assets.sort((a, b) => {
      const aIndex = orderedIds.indexOf(a.id);
      const bIndex = orderedIds.indexOf(b.id);
      return (aIndex < 0 ? Number.MAX_SAFE_INTEGER : aIndex) - (bIndex < 0 ? Number.MAX_SAFE_INTEGER : bIndex);
    });
  }

  const sourceImageId = input.assetRoles?.sourceImageId;
  const manifestOrder = new Map((input.prompt?.assetManifest || []).map((item, index) => (
    [item.assetId, Number.isInteger(item.order) ? item.order : index]
  )));
  if (manifestOrder.size) {
    return assets.sort((a, b) => (
      sourceAssetOrder(a, b, sourceImageId)
      || (manifestOrder.has(a.id) ? manifestOrder.get(a.id) : referenceAssetPriority(a) + 1000)
        - (manifestOrder.has(b.id) ? manifestOrder.get(b.id) : referenceAssetPriority(b) + 1000)
      || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)
    ));
  }
  return assets.sort((a, b) => (
    sourceAssetOrder(a, b, sourceImageId)
    || referenceAssetPriority(a) - referenceAssetPriority(b)
    || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)
  ));
}

function buildPrompt(input) {
  const task = input.task || {};
  const prompt = input.prompt || {};
  const compiledText = String(prompt.renderedPromptText || "").trim();
  if (compiledText) {
    const negative = Array.isArray(prompt.negativeInstructions)
      ? prompt.negativeInstructions.map((item) => String(item?.text || item || "").trim()).filter(Boolean)
      : [];
    return negative.length ? `${compiledText}\n\n【必须避免】\n${negative.join("\n")}` : compiledText;
  }
  const assets = sortedInputAssets(input);
  const assetSummary = assets.length
    ? assets.map((asset, index) => `${index + 1}. ${asset.type || "asset"}: ${asset.fileName || asset.id}`).join("\n")
    : "";
  const lines = [
    prompt.systemInstruction || "Create a polished ecommerce product image. Follow the user's product name and request strictly. Do not invent a different product category.",
    "",
    `Product: ${task.productName || task.title || "unknown product"}`,
    `Platform: ${task.platform || "general ecommerce"}`,
    `Workflow: ${task.workflowType || "image generation"}`,
    `Image type: ${input.imageType || "main"}`,
    "",
    "User request:",
    prompt.userPrompt
  ];

  if (input.operationMode === "exact_edit") {
    lines.push(
      "",
      "Operation: exact_edit",
      "Image 1 role: source_image; this is the only image to edit.",
      ...((input.assetRoles?.replacementReferenceIds || []).map((_, index) => `Image ${index + 2} role: replacement_reference; match object identity and details, but do not copy its background.`)),
      "Change only the declared region. Preserve every locked element outside it pixel-close to Image 1.",
      `Locked: ${(input.lockedElements || []).join(", ")}`,
      `Allowed changes: ${(input.allowedChanges || []).join(", ")}`,
      input.editRegion ? `Normalized edit region: ${JSON.stringify(input.editRegion)}` : "Edit region: described by the user instruction."
    );
  }

  if (input.operationMode === "guided_edit") {
    lines.push(
      "",
      "Operation: guided_edit; the region is semantic guidance only, not a pixel-locked mask.",
      "Image 1 role: source_image; preserve its background, frame, scale, and composition as closely as possible.",
      ...((input.assetRoles?.replacementReferenceIds || []).map((_, index) => `Image ${index + 2} role: replacement_reference; use only its object identity and appearance.`)),
      "Concentrate changes inside the described normalized region, but do not claim strict region fidelity.",
      `Locked: ${(input.lockedElements || []).join(", ")}`,
      `Allowed changes: ${(input.allowedChanges || []).join(", ")}`,
      input.editRegion ? `Semantic target region: ${JSON.stringify(input.editRegion)}` : "Semantic target region: described by the user instruction."
    );
  }

  if (assetSummary) {
    lines.push(
      "",
      "Uploaded image_urls are mandatory visual references.",
      "The primary product reference must appear clearly in every generated image. Do not create background-only images.",
      "Keep the product category, appearance, logo, packaging text, color, and shape aligned with the references:",
      assetSummary
    );
  }

  if (Array.isArray(prompt.preservedElements) && prompt.preservedElements.length) {
    lines.push("", `Preserve: ${prompt.preservedElements.join(", ")}`);
  }

  if (Array.isArray(prompt.assistScopes) && prompt.assistScopes.length) {
    lines.push(`AI assist scope: ${prompt.assistScopes.join(", ")}`);
  }

  if (prompt.negativePrompt) {
    lines.push("", `Avoid: ${prompt.negativePrompt}`);
  }

  return lines.filter((line) => line !== undefined && line !== null).join("\n");
}

function mimeExtension(mimeType) {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

function parseDataUrl(value) {
  const match = String(value || "").match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (!match) return null;

  return {
    mimeType: match[1],
    base64: match[2]
  };
}

function looksLikeBase64Image(value) {
  const normalized = String(value || "").trim();
  return normalized.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(normalized);
}

function extractHttpImageUrls(value) {
  if (typeof value !== "string") return [];

  const normalized = value.trim();
  if (!normalized) return [];

  return normalized.match(/https?:\/\/[^,\s]+/gi) || [];
}

function imagePayloadFromItem(item) {
  if (typeof item === "string") {
    const dataUrl = parseDataUrl(item);
    if (dataUrl) {
      return { type: "base64", base64: dataUrl.base64, mimeType: dataUrl.mimeType };
    }
    const urls = extractHttpImageUrls(item);
    if (urls.length) {
      return { type: "url", url: urls[0] };
    }
    if (looksLikeBase64Image(item)) {
      return { type: "base64", base64: item, mimeType: "image/png" };
    }
  }

  const directBase64 = item?.b64_json || item?.b64Json || item?.base64 || item?.image_base64;
  if (directBase64) {
    return { type: "base64", base64: directBase64, mimeType: item.mime_type || item.mimeType || "image/png" };
  }

  const directDataUrl = parseDataUrl(item?.data || item?.image || item?.content);
  if (directDataUrl) {
    return { type: "base64", base64: directDataUrl.base64, mimeType: directDataUrl.mimeType };
  }

  if (looksLikeBase64Image(item?.data)) {
    return { type: "base64", base64: item.data, mimeType: item.mime_type || item.mimeType || "image/png" };
  }

  const inlineData = item?.inlineData || item?.inline_data || item?.output_image || item?.outputImage;
  if (inlineData?.data) {
    return {
      type: "base64",
      base64: inlineData.data,
      mimeType: inlineData.mime_type || inlineData.mimeType || "image/png"
    };
  }

  const arrayUrl = [item?.url, item?.image_url, item?.imageUrl]
    .find((value) => Array.isArray(value) && typeof value[0] === "string")?.[0];
  if (arrayUrl) {
    return imagePayloadFromItem(arrayUrl);
  }

  const imageUrl = item?.url || item?.image_url?.url || item?.imageUrl?.url || item?.image_url || item?.imageUrl;
  if (typeof imageUrl === "string" && imageUrl) {
    return { type: "url", url: imageUrl };
  }

  if (Array.isArray(item?.content)) {
    for (const part of item.content) {
      const payload = imagePayloadFromItem(part);
      if (payload) return payload;
    }
  }

  if (Array.isArray(item?.parts)) {
    for (const part of item.parts) {
      const payload = imagePayloadFromItem(part);
      if (payload) return payload;
    }
  }

  return null;
}

function flattenImageItems(items) {
  const flattened = [];

  const add = (item) => {
    if (Array.isArray(item)) {
      item.forEach(add);
      return;
    }

    if (typeof item === "string") {
      const urls = extractHttpImageUrls(item);
      if (urls.length > 1) {
        urls.forEach((url) => flattened.push(url));
        return;
      }
    }

    if (item && typeof item === "object") {
      const urlValues = [
        item.url,
        item.image_url,
        item.imageUrl,
        item.image_url?.url,
        item.imageUrl?.url
      ];

      for (const value of urlValues) {
        if (Array.isArray(value)) {
          value.forEach(add);
          return;
        }

        const urls = extractHttpImageUrls(value);
        if (urls.length > 1) {
          urls.forEach((url) => flattened.push(url));
          return;
        }
      }
    }

    flattened.push(item);
  };

  items.forEach(add);
  return flattened;
}

function imageItemsFromResponse(response) {
  const self = imagePayloadFromItem(response) ? [response] : [];
  const directData = Array.isArray(response?.data) ? response.data : [];
  const directDataObject = response?.data && !Array.isArray(response.data) ? [response.data] : [];
  const output = Array.isArray(response?.output) ? response.output : [];
  const images = Array.isArray(response?.images) ? response.images : [];
  const imagesObject = response?.images && !Array.isArray(response.images) ? Object.values(response.images) : [];
  const resultImages = Array.isArray(response?.result?.images) ? response.result.images : [];
  const resultImagesObject = response?.result?.images && !Array.isArray(response.result.images)
    ? Object.values(response.result.images)
    : [];
  const resultData = Array.isArray(response?.result?.data) ? response.result.data : [];
  const dataResultImages = Array.isArray(response?.data?.result?.images) ? response.data.result.images : [];
  const dataResultImagesObject = response?.data?.result?.images && !Array.isArray(response.data.result.images)
    ? Object.values(response.data.result.images)
    : [];

  return flattenImageItems([
    ...self,
    ...directData,
    ...directDataObject,
    ...output,
    ...images,
    ...imagesObject,
    ...resultImages,
    ...resultImagesObject,
    ...dataResultImages,
    ...dataResultImagesObject,
    ...resultData
  ]);
}

function responseShape(value, depth = 0) {
  if (depth > 2) return typeof value;
  if (Array.isArray(value)) return value.slice(0, 2).map((item) => responseShape(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value;

  return Object.fromEntries(Object.entries(value).slice(0, 12).map(([key, child]) => {
    if (typeof child === "string") {
      return [key, child.length > 60 ? `string(${child.length})` : "string"];
    }
    return [key, responseShape(child, depth + 1)];
  }));
}

function sleep(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

function requestTimeoutSignal(timeoutMs, signal) {
  const normalized = Math.max(1, Number(timeoutMs) || 300000);
  const timeoutSignal = AbortSignal.timeout(normalized);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function taskIdFromResponse(response) {
  return response?.task_id || response?.taskId || response?.id;
}

function itemLooksLikeTask(item) {
  return Boolean(taskIdFromResponse(item)) && !imagePayloadFromItem(item);
}

function taskIsFailed(status) {
  return ["failed", "error", "cancelled", "canceled"].includes(String(status || "").toLowerCase());
}

function taskIsTerminal(status) {
  return ["completed", "succeeded", "success", "failed", "error", "cancelled", "canceled"].includes(
    String(status || "").toLowerCase()
  );
}

function taskStatusFromResponse(response) {
  return response?.status
    || response?.state
    || response?.result?.status
    || response?.data?.status
    || response?.data?.state
    || response?.data?.result?.status
    || response?.data?.result?.state;
}

function normalizedTaskProgress(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value)
    : undefined;
}

function taskProgressFromResponse(response) {
  const containers = [response, response?.data, response?.result, response?.data?.result];
  for (const key of ["progress", "percentage", "percent"]) {
    for (const container of containers) {
      const progress = normalizedTaskProgress(container?.[key]);
      if (progress !== undefined) return progress;
    }
  }
  return undefined;
}

function taskErrorFromResponse(response) {
  return response?.error?.message
    || response?.result?.error?.message
    || response?.data?.error?.message
    || response?.data?.last_error?.message
    || "";
}

function taskMessageFromResponse(response) {
  return response?.message
    || response?.result?.message
    || response?.data?.message
    || response?.data?.result?.message
    || "";
}

function taskStatusPath(baseURL, template, taskId) {
  const normalizedBase = String(baseURL || "").trim();
  const normalizedTemplate = String(template || "").trim().replace("{task_id}", encodeURIComponent(taskId));

  if (/^https?:\/\//i.test(normalizedTemplate)) return normalizedTemplate;
  if (!/^https?:\/\//i.test(normalizedBase)) {
    throw new Error("APIMART_BASE_URL must be a full URL, for example https://api.apimart.ai/v1");
  }

  const base = normalizedBase.endsWith("/") ? normalizedBase : `${normalizedBase}/`;
  const relative = normalizedTemplate.replace(/^\/+/, "");
  const baseUrl = new URL(base);
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  const relativeWithoutDuplicateVersion = (
    basePath.endsWith("/v1") && relative.startsWith("v1/")
      ? relative.slice(3)
      : relative
  );

  return new URL(relativeWithoutDuplicateVersion, base).toString();
}

function endpointPath(baseURL, template) {
  const normalizedBase = String(baseURL || "").trim();
  const normalizedTemplate = String(template || "").trim();

  if (/^https?:\/\//i.test(normalizedTemplate)) return normalizedTemplate;
  if (!/^https?:\/\//i.test(normalizedBase)) {
    throw new Error("baseURL must be a full URL");
  }

  const base = normalizedBase.endsWith("/") ? normalizedBase : `${normalizedBase}/`;
  const relative = normalizedTemplate.replace(/^\/+/, "");
  const baseUrl = new URL(base);
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  const relativeWithoutDuplicateVersion = (
    basePath.endsWith("/v1") && relative.startsWith("v1/")
      ? relative.slice(3)
      : relative
  );

  return new URL(relativeWithoutDuplicateVersion, base).toString();
}

function parseRetryAfterMs(response, now = Date.now()) {
  const value = String(response.headers?.get?.("retry-after") || "").trim();
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const retryAt = Date.parse(value);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - now) : undefined;
}

async function fetchImageGeneration(config, body, signal) {
  const endpoint = endpointPath(config.baseURL, config.imageGenerationPath || "/images/generations");
  configureProxy(config.proxyUrl);
  await assertLocalProxyAvailable(config.proxyUrl);

  return withTransientRetry(async () => {
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body),
        signal: requestTimeoutSignal(config.timeoutMs, signal)
      });
    } catch (error) {
      const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
      throw providerError(`image generation request failed: ${diagnostic.userMessage}`, {
        provider: config.providerLabel,
        failureCategory: diagnostic.failureCategory,
        requestStage: "generation_submit", transportCode: safeTransportCode(error)
      });
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw providerError(payload?.error?.message || `image generation request failed: ${response.status}`, {
        provider: config.providerLabel,
        statusCode: response.status,
        failureCategory: failureCategoryFromStatus(response.status),
        retryAfterMs: parseRetryAfterMs(response)
      });
    }
    return payload;
  }, {
    maxAttempts: config.submitMaxAttempts,
    delaysMs: config.submitRetryDelaysMs || [1000, 2000],
    sleep: config.retrySleep,
    proxyUrl: config.proxyUrl,
    shouldRetry: (_error, diagnostic) => ["rate_limit", "pre_tls_network"].includes(diagnostic.failureCategory)
  });
}

async function fetchTaskStatus(config, taskId, signal) {
  const endpoint = taskStatusPath(
    config.baseURL,
    config.taskStatusPath || "/images/generations/{task_id}",
    taskId
  );
  configureProxy(config.proxyUrl);
  try {
    return await withTransientRetry(async () => {
      let response;
      try {
        response = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${config.apiKey}` },
          signal: requestTimeoutSignal(config.timeoutMs, signal)
        });
      } catch (error) {
        const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
        throw providerError(`task status request failed: ${diagnostic.userMessage}`, {
          provider: config.providerLabel,
          upstreamTaskId: taskId,
          failureCategory: diagnostic.failureCategory,
          requestStage: "task_status", transportCode: safeTransportCode(error)
        });
      }

      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw providerError(payload?.error?.message || `task status request failed: ${response.status}`, {
          provider: config.providerLabel,
          statusCode: response.status,
          upstreamTaskId: taskId,
          failureCategory: failureCategoryFromStatus(response.status),
          retryAfterMs: parseRetryAfterMs(response)
        });
      }
      return payload;
    }, {
      maxAttempts: config.pollErrorRetries,
      delaysMs: config.pollRetryDelaysMs || [1000, 2000, 4000, 8000, 15000],
      sleep: config.retrySleep,
      proxyUrl: config.proxyUrl
    });
  } catch (error) {
    const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
    if (!diagnostic.retryable) throw error;
    throw providerError(error.message, {
      provider: config.providerLabel,
      statusCode: error.statusCode,
      upstreamTaskId: taskId,
      failureCategory: diagnostic.failureCategory,
      recoveryPending: true,
      requestStage: error.requestStage, transportCode: error.transportCode
    });
  }
}

async function resolveAsyncImageTask(response, config, input = {}) {
  const directImages = imageItemsFromResponse(response);
  const payloadImages = directImages.filter((item) => imagePayloadFromItem(item));

  if (payloadImages.length) return payloadImages;

  const nestedTasks = directImages.filter(itemLooksLikeTask);
  if (nestedTasks.length && config.pollTask) {
    const resolved = [];

    for (const task of nestedTasks) {
      resolved.push(...(await resolveAsyncImageTask(task, config, input)));
    }

    return resolved;
  }

  const taskId = taskIdFromResponse(response);
  if (!taskId || !config.pollTask) return directImages;

  if (String(input.upstreamTaskId || "") !== String(taskId)) {
    await input.onTaskAccepted?.({
      upstreamTaskId: String(taskId),
      providerStatus: taskStatusFromResponse(response) || "submitted"
    });
  }

  const maxAttempts = Math.max(1, Number(config.taskPollAttempts) || 60);
  const intervalMs = Math.max(500, Number(config.taskPollIntervalMs) || 3000);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const statusResponse = await fetchTaskStatus(config, taskId, input.signal);
    const directImages = imageItemsFromResponse(statusResponse);
    const images = directImages.filter((item) => imagePayloadFromItem(item));

    if (images.length) return images;

    const status = taskStatusFromResponse(statusResponse);
    const taskError = taskErrorFromResponse(statusResponse)
      || (taskIsTerminal(status) ? taskMessageFromResponse(statusResponse) : "");
    const providerProgress = taskProgressFromResponse(statusResponse);

    if (providerProgress !== undefined) {
      await input.onTaskProgress?.({
        upstreamTaskId: String(taskId),
        providerStatus: status || "processing",
        providerProgress
      });
    }

    if (taskIsFailed(status) || taskError) {
      const failureCategory = providerFailureCategory(taskError, "upstream");
      const failureMessage = failureCategory === "content_policy"
        ? "输入图片或描述可能触发供应商内容审核，请调整后重试"
        : `task ${taskId} failed${status ? ` with status ${status}` : ""}${taskError ? `: ${taskError}` : ""}`;
      throw providerError(failureMessage, {
        provider: config.providerLabel,
        upstreamTaskId: taskId,
        providerStatus: status || "failed",
        failureCategory
      });
    }

    await sleep(intervalMs, input.signal);
  }

  throw providerError(`task ${taskId} did not finish before timeout`, {
    provider: config.providerLabel,
    upstreamTaskId: taskId,
    providerStatus: "timeout",
    failureCategory: "timeout"
  });
}

function imageOutputFromBase64(base64Image, index, prefix = "openai", mimeType = "image/png") {
  const maxBytes = numberFromEnv("GENERATED_IMAGE_MAX_BYTES", 30 * 1024 * 1024);
  const normalizedBase64 = String(base64Image || "").replace(/\s/g, "");
  const padding = normalizedBase64.endsWith("==") ? 2 : normalizedBase64.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.max(0, Math.floor(normalizedBase64.length * 3 / 4) - padding);
  if (estimatedBytes > maxBytes) throw new Error("generated image exceeds the size limit");
  const buffer = Buffer.from(normalizedBase64, "base64");
  if (buffer.length > maxBytes) throw new Error("generated image exceeds the size limit");

  return {
    body: buffer,
    fileName: `${prefix}-generated-${index + 1}.${mimeExtension(mimeType)}`,
    mimeType,
    size: buffer.length,
  };
}

function transparentBackgroundRequested(input) {
  return String(input?.modelConfig?.background || "").trim().toLowerCase() === "transparent";
}

function transparentOutputError(message) {
  const error = new Error(message);
  error.code = "TRANSPARENT_OUTPUT_UNAVAILABLE";
  error.failureCategory = "validation";
  return error;
}

async function ensureTransparentImage(image, input, providerLabel, model) {
  if (!transparentBackgroundRequested(input)) return image;

  let decoded;
  try {
    decoded = await sharp(image.body).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (error) {
    throw transparentOutputError(`${providerLabel} transparent output could not be decoded: ${error.message}`);
  }

  const { data, info } = decoded;
  const { width, height } = info;
  const pixelCount = width * height;
  const channelOffset = (index) => index * 4;
  let transparentPixelCount = 0;
  for (let index = 0; index < pixelCount; index += 1) {
    if (data[channelOffset(index) + 3] < 255) transparentPixelCount += 1;
  }
  if (transparentPixelCount > 0) return image;

  const isBackgroundCandidate = (index) => {
    const offset = channelOffset(index);
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const minimum = Math.min(red, green, blue);
    const maximum = Math.max(red, green, blue);
    return maximum - minimum <= 10 && minimum >= 180;
  };

  const borderValues = [];
  const borderIndexes = [];
  const addBorderPixel = (x, y) => {
    const index = y * width + x;
    borderIndexes.push(index);
    if (isBackgroundCandidate(index)) {
      borderValues.push(data[channelOffset(index)]);
    }
  };
  for (let x = 0; x < width; x += 1) {
    addBorderPixel(x, 0);
    if (height > 1) addBorderPixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    addBorderPixel(0, y);
    if (width > 1) addBorderPixel(width - 1, y);
  }
  const borderMinimum = borderValues.length ? Math.min(...borderValues) : 0;
  const borderMaximum = borderValues.length ? Math.max(...borderValues) : 0;
  let borderTransitions = 0;
  for (let index = 1; index < borderIndexes.length; index += 1) {
    const previous = borderIndexes[index - 1];
    const current = borderIndexes[index];
    if (isBackgroundCandidate(previous) && isBackgroundCandidate(current)
      && Math.abs(data[channelOffset(previous)] - data[channelOffset(current)]) >= 8) {
      borderTransitions += 1;
    }
  }
  const checkerboardDetected = borderValues.length >= Math.floor(borderIndexes.length * 0.85)
    && borderMaximum - borderMinimum >= 8
    && borderTransitions >= Math.max(4, Math.floor(borderIndexes.length * 0.03));
  if (!checkerboardDetected) {
    throw transparentOutputError(
      `${providerLabel} returned an opaque image for transparent background mode (${model}); refusing to save a false-transparent PNG`
    );
  }

  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let queueHead = 0;
  let queueTail = 0;
  const enqueue = (index) => {
    if (visited[index] || !isBackgroundCandidate(index)) return;
    visited[index] = 1;
    queue[queueTail] = index;
    queueTail += 1;
  };
  for (const index of borderIndexes) enqueue(index);
  while (queueHead < queueTail) {
    const index = queue[queueHead];
    queueHead += 1;
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) enqueue(index - 1);
    if (x + 1 < width) enqueue(index + 1);
    if (y > 0) enqueue(index - width);
    if (y + 1 < height) enqueue(index + width);
  }
  if (queueTail < Math.floor(pixelCount * 0.1)) {
    throw transparentOutputError(
      `${providerLabel} transparent output background could not be validated (${model}); refusing to save the image`
    );
  }
  for (let index = 0; index < queueTail; index += 1) {
    data[channelOffset(queue[index]) + 3] = 0;
  }
  const body = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return {
    ...image,
    body,
    fileName: String(image.fileName || "generated.png").replace(/\.[^.]+$/, ".png"),
    mimeType: "image/png",
    size: body.length
  };
}

async function responseBodyWithinLimit(response, maxBytes, diagnostic = {}) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw classifiedDownloadError("generated image download exceeds the size limit", { code: "IMAGE_ASSET_TOO_LARGE" });
  }
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    diagnostic.bytes = buffer.length;
    if (buffer.length > maxBytes) {
      throw classifiedDownloadError("generated image download exceeds the size limit", { code: "IMAGE_ASSET_TOO_LARGE" });
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    diagnostic.bytes = total;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw classifiedDownloadError("generated image download exceeds the size limit", { code: "IMAGE_ASSET_TOO_LARGE" });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function mappedIpv4Address(address) {
  const normalized = String(address || "").toLowerCase();
  const dotted = normalized.match(/^(?:::ffff:|(?:0:){5}ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted && net.isIP(dotted[1]) === 4) return dotted[1];
  const hexadecimal = normalized.match(/^(?:::ffff:|(?:0:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hexadecimal) return null;
  const high = Number.parseInt(hexadecimal[1], 16);
  const low = Number.parseInt(hexadecimal[2], 16);
  return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (!family) return false;
  if (family === 6) {
    const mapped = mappedIpv4Address(address);
    if (mapped) return isPublicAddress(mapped);
  }
  return !blockedDownloadAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

async function validatePublicDownloadTarget(value, lookup = dns.lookup, diagnostic = {}) {
  let target;
  try {
    target = new URL(value);
  } catch {
    throw classifiedDownloadError("generated image download URL is invalid", { code: "VALIDATION_ERROR" });
  }
  if (target.protocol !== "https:") {
    throw classifiedDownloadError("generated image download URL must use HTTPS", { code: "VALIDATION_ERROR" });
  }
  if (target.username || target.password) {
    throw classifiedDownloadError("generated image download URL must not contain credentials", { code: "VALIDATION_ERROR" });
  }

  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = net.isIP(hostname);
  diagnostic.hostname = literalFamily ? undefined : hostname;
  const dnsStartedAt = Date.now();
  let resolved;
  try {
    resolved = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await lookup(hostname, { all: true, verbatim: true });
  } finally {
    diagnostic.dnsMs = (diagnostic.dnsMs || 0) + Date.now() - dnsStartedAt;
  }
  const addresses = (Array.isArray(resolved) ? resolved : [resolved]).map((item) => ({
    address: String(item?.address || ""),
    family: net.isIP(String(item?.address || ""))
  }));
  if (!addresses.length || addresses.some((item) => !isPublicAddress(item.address))) {
    throw classifiedDownloadError("generated image download target must resolve only to public IP addresses", { code: "VALIDATION_ERROR" });
  }
  return { target, hostname, addresses };
}

function pinnedLookupFor(hostname, addresses) {
  return (requestedHostname, options, callback) => {
    if (String(requestedHostname).toLowerCase() !== hostname.toLowerCase()) {
      const error = new Error("Pinned generated image dispatcher rejected an unexpected hostname");
      error.code = "ENOTFOUND";
      callback(error);
      return;
    }
    const requestedFamily = Number(options?.family) || 0;
    const candidates = requestedFamily
      ? addresses.filter((item) => item.family === requestedFamily)
      : addresses;
    if (!candidates.length) {
      const error = new Error("Pinned generated image dispatcher has no validated address for the requested family");
      error.code = "ENETUNREACH";
      callback(error);
      return;
    }
    if (options?.all) callback(null, candidates.map((item) => ({ ...item })));
    else callback(null, candidates[0].address, candidates[0].family);
  };
}

function createPinnedDispatcher({ lookup }) {
  return new Agent({ connect: { lookup } });
}

async function closeDispatcher(dispatcher) {
  if (dispatcher?.close) await dispatcher.close();
}

async function fetchGeneratedImage(target, options) {
  const maxRedirectsValue = Number(options.maxRedirects ?? process.env.GENERATED_IMAGE_MAX_REDIRECTS ?? 3);
  const maxRedirects = Number.isInteger(maxRedirectsValue) && maxRedirectsValue >= 0
    ? Math.min(maxRedirectsValue, 10)
    : 3;
  let current = target;
  for (let hop = 0; ; hop += 1) {
    options.signal.throwIfAborted();
    options.diagnostic.phase = "dns";
    const validated = await validatePublicDownloadTarget(current, options.lookup || dns.lookup, options.diagnostic);
    options.signal.throwIfAborted();
    const pinnedLookup = pinnedLookupFor(validated.hostname, validated.addresses);
    const dispatcher = (options.dispatcherFactory || createPinnedDispatcher)({
      hostname: validated.hostname,
      addresses: validated.addresses,
      lookup: pinnedLookup
    });
    let response;
    try {
      options.diagnostic.phase = "headers";
      response = await options.fetchImpl(validated.target.href, {
        dispatcher,
        redirect: "manual",
        signal: options.signal,
        headers: options.headers
      });
      options.diagnostic.headersMs = Date.now() - options.startedAt;
      options.diagnostic.statusCode = response.status;
    } catch (error) {
      await closeDispatcher(dispatcher);
      throw new Error(`generated image download connection failed for host ${validated.hostname}`, { cause: error });
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, dispatcher };
    try {
      if (hop >= maxRedirects) throw new Error("generated image download exceeded the redirect limit");
      const location = response.headers.get("location");
      if (!location) throw new Error("generated image download redirect is missing Location");
      current = new URL(location, validated.target);
    } finally {
      await response.body?.cancel?.().catch(() => undefined);
      await closeDispatcher(dispatcher);
    }
  }
}

async function downloadGeneratedImageAttempt(url, options, diagnostic) {
  const fetchImpl = options.fetchImpl || undiciFetch;
  const maxBytes = Math.max(1, Number(options.maxBytes ?? process.env.GENERATED_IMAGE_MAX_BYTES) || 30 * 1024 * 1024);
  const timeoutMs = Math.max(1, Number(options.timeoutMs ?? process.env.GENERATED_IMAGE_DOWNLOAD_TIMEOUT_MS) || 120_000);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let dispatcher;
  try {
    const fetched = await fetchGeneratedImage(url, {
      fetchImpl,
      dispatcherFactory: options.dispatcherFactory,
      lookup: options.lookup,
      maxRedirects: options.maxRedirects,
      signal,
      diagnostic,
      startedAt: Date.now(),
      headers: {
        Accept: "image/jpeg,image/png,image/webp,image/gif",
        "User-Agent": "FrameAIImageDownloader/1.0"
      }
    });
    response = fetched.response;
    dispatcher = fetched.dispatcher;
    if (!response.ok) {
      throw classifiedDownloadError(`failed to download generated image: ${response.status}`, { statusCode: response.status });
    }

    const mimeType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]).has(mimeType)) {
      throw classifiedDownloadError("generated image download returned an unsupported MIME type", { code: "VALIDATION_ERROR" });
    }
    diagnostic.phase = "body";
    const bodyStartedAt = Date.now();
    let body;
    try {
      body = await responseBodyWithinLimit(response, maxBytes, diagnostic);
    } finally {
      diagnostic.bodyMs = Date.now() - bodyStartedAt;
    }
    return {
      body,
      fileName: `${options.prefix || "generated"}-generated-${Number(options.index || 0) + 1}.${mimeExtension(mimeType)}`,
      mimeType,
      size: body.length
    };
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (controller.signal.aborted) {
      throw classifiedDownloadError("generated image download timed out", { code: "IMAGE_DOWNLOAD_TIMEOUT" });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    await response?.body?.cancel?.().catch(() => undefined);
    await closeDispatcher(dispatcher);
  }
}

function retryableImageDownload(error) {
  if (error.statusCode) return [408, 429, 500, 502, 503, 504].includes(error.statusCode);
  let cause = error;
  while (cause) {
    if (cause.code) return [
      "IMAGE_DOWNLOAD_TIMEOUT", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND",
      "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"
    ].includes(cause.code);
    cause = cause.cause;
  }
  return ["network", "timeout", "pre_tls_network"].includes(classifyTransportError(error).failureCategory);
}

async function downloadGeneratedImage(url, options = {}) {
  return withTransientRetry(async (attempt) => {
    options.signal?.throwIfAborted();
    const startedAt = Date.now();
    const diagnostic = { attempt, phase: "dns", dnsMs: 0, bytes: 0, transport: "pinned_dispatcher" };
    try {
      const result = await downloadGeneratedImageAttempt(url, options, diagnostic);
      diagnostic.result = "succeeded";
      return result;
    } catch (error) {
      diagnostic.result = options.signal?.aborted ? "cancelled" : "failed";
      diagnostic.retryable = !options.signal?.aborted && retryableImageDownload(error);
      throw error;
    } finally {
      // Never log signed URLs, paths, query strings, addresses, or raw transport errors.
      console.info("[generated-image-download]", JSON.stringify({ ...diagnostic, elapsedMs: Date.now() - startedAt }));
    }
  }, {
    maxAttempts: 3,
    delaysMs: [1000, 2000],
    sleep: async (ms) => {
      options.signal?.throwIfAborted();
      await (options.retrySleep || sleep)(ms, options.signal);
    },
    shouldRetry: (error) => !options.signal?.aborted && retryableImageDownload(error)
  });
}

function isSupportedImageAsset(asset) {
  const mimeType = String(asset?.mimeType || "").toLowerCase();
  const fileName = String(asset?.fileName || asset?.url || "").toLowerCase();

  return mimeType.startsWith("image/")
    || /\.(jpe?g|png|webp)$/i.test(fileName);
}

function referenceAssetPriority(asset) {
  const type = String(asset?.type || "").toLowerCase();

  if (type.includes("product")) return 0;
  if (type.includes("reference")) return 1;
  return 2;
}

async function uploadReferenceImage(asset, config) {
  const image = await readImageAsset(asset, { maxBytes: config.maxReferenceImageBytes });
  const endpoint = endpointPath(config.baseURL, config.referenceImageUploadPath || "/uploads/images");
  configureProxy(config.proxyUrl);
  const uploadFetch = config.uploadFetchImpl || undiciFetch;
  return withTransientRetry(async () => {
    config.signal?.throwIfAborted();
    await assertLocalProxyAvailable(config.proxyUrl);
    const form = new FormData();
    form.append(
      "file",
      new Blob([image.body], { type: image.mimeType }),
      String(asset.fileName || "reference-image.png").replace(/[^a-zA-Z0-9._-]/g, "_")
    );

    let response;
    let payload;
    try {
      response = await uploadFetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}` },
        body: form,
        signal: requestTimeoutSignal(config.timeoutMs, config.signal)
      });
      payload = await response.json();
    } catch (error) {
      if (config.signal?.aborted) throw error;
      const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
      throw providerError(`reference image upload failed: ${diagnostic.userMessage}`, {
        provider: config.providerLabel,
        statusCode: response?.status,
        failureCategory: response && !response.ok
          ? (response.status === 408 ? "timeout" : failureCategoryFromStatus(response.status)) : diagnostic.failureCategory,
        requestStage: "reference_upload", transportCode: safeTransportCode(error)
      });
    }
    if (!response.ok) {
      throw providerError(payload?.error?.message || `reference image upload failed: ${response.status}`, {
        provider: config.providerLabel,
        statusCode: response.status,
        failureCategory: response.status === 408 ? "timeout" : failureCategoryFromStatus(response.status),
        requestStage: "reference_upload", retryAfterMs: parseRetryAfterMs(response)
      });
    }
    const url = String(payload?.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      throw providerError("reference image upload returned an invalid public URL", {
        provider: config.providerLabel,
        failureCategory: "invalid_response"
      });
    }
    return url;
  }, {
    maxAttempts: 3, delaysMs: [1000, 2000], proxyUrl: config.proxyUrl,
    sleep: config.retrySleep || ((ms) => sleep(ms, config.signal)),
    shouldRetry: (_error, diagnostic) => !config.signal?.aborted && diagnostic.retryable
  });
}

async function assetToReferenceImageUrl(asset, config) {
  if (!isSupportedImageAsset(asset)) return null;
  const maxBytes = Number(config.maxReferenceImageBytes) || 30 * 1024 * 1024;
  if (config.referenceImageTransport === "upload") return uploadReferenceImage(asset, config);
  return assetToDataUrl(asset, { maxBytes });
}

async function buildReferenceImageUrls(input, config) {
  if (!config.referenceImagesParameter) return [];

  const assets = sortedInputAssets(input);
  const maxReferenceImages = Math.max(1, Number(config.maxReferenceImages) || assets.length || 1);
  const referenceImageUrls = [];

  for (const asset of assets) {
    if (referenceImageUrls.length >= maxReferenceImages) break;

    const referenceImageUrl = await assetToReferenceImageUrl(asset, config);
    if (referenceImageUrl) referenceImageUrls.push(referenceImageUrl);
  }

  return referenceImageUrls;
}

async function buildImageRequestBody(input, model, count, config) {
  if (config.precompiledRequest) {
    const body = config.precompiledRequest.body;
    if (!body || Number(body.n) !== count || String(body.model || "") !== model) {
      const error = new Error("Precompiled image request does not match the Provider execution batch");
      error.code = "PROVIDER_CONTRACT_INVALID";
      error.failureCategory = "validation";
      throw error;
    }
    return JSON.parse(JSON.stringify(body));
  }
  const referenceAssets = sortedInputAssets(input).slice(0, Math.max(1, Number(config.maxReferenceImages) || 1));
  const referenceImageUrls = await buildReferenceImageUrls(input, { ...config, signal: input.signal });
  return (await compileGptImageRequest(input, {
    model,
    count,
    config,
    promptText: buildPrompt(input),
    referenceAssets,
    referenceImageUrls
  })).body;
}

async function generateWithConfig(input, config = {}) {
  const providerLabel = config.providerLabel || "openai";
  const model = normalizeImageModel(input.modelConfig?.model || config.imageModel);
  const configuredOutputLimit = Number(config.maxOutputCount ?? process.env.GENERATED_IMAGE_MAX_OUTPUTS);
  const maxOutputCount = Number.isInteger(configuredOutputLimit) && configuredOutputLimit > 0
    ? Math.min(configuredOutputLimit, 6)
    : 6;
  const requestedCount = validatedRequestedCount(input.requestedCount, maxOutputCount);
  const batchSize = Math.min(requestedCount, Math.max(1, Number(config.maxImagesPerRequest) || requestedCount));
  const requests = [];

  for (let remaining = requestedCount; remaining > 0; remaining -= batchSize) {
    requests.push(Math.min(batchSize, remaining));
  }

  const images = [];
  let response;
  let referenceImageCount = 0;

  try {
    const client = config.useFetch ? null : getClient(config);

    const resumeTaskId = String(input.upstreamTaskId || "").trim();
    if (resumeTaskId) {
      response = { task_id: resumeTaskId, status: "submitted" };
      images.push(...(await resolveAsyncImageTask(response, config, input)).slice(0, requestedCount));
    } else {
      for (const count of requests) {
        const body = await buildImageRequestBody(input, model, count, config);
        if (config.referenceImagesParameter && Array.isArray(body[config.referenceImagesParameter])) {
          referenceImageCount = Math.max(referenceImageCount, body[config.referenceImagesParameter].length);
        }
        response = config.useFetch
          ? await fetchImageGeneration(config, body, input.signal)
          : await client.images.generate(body);
        const remaining = requestedCount - images.length;
        images.push(...(await resolveAsyncImageTask(response, config, input)).slice(0, remaining));
        if (images.length >= requestedCount) break;
      }
    }
  } catch (error) {
    throw providerError(`${providerLabel} image generation failed with ${model}: ${error.message}`, {
      provider: error.provider || providerLabel,
      model,
      statusCode: error.statusCode,
      upstreamTaskId: error.upstreamTaskId,
      providerStatus: error.providerStatus,
      failureCategory: error.failureCategory || "unknown",
      recoveryPending: error.recoveryPending,
      retryAfterMs: error.retryAfterMs,
      requestStage: error.requestStage,
      transportCode: error.transportCode
    });
  }

  if (!images.length) {
    throw providerError(`${providerLabel} returned no generated images`, {
      provider: providerLabel,
      failureCategory: "invalid_response"
    });
  }

  const outputs = await Promise.all(images.slice(0, requestedCount).map(async (image, index) => {
    const payload = imagePayloadFromItem(image);

    if (payload?.type === "base64") {
      const decodedImage = imageOutputFromBase64(
        payload.base64,
        index,
        config.filePrefix || providerLabel,
        payload.mimeType || "image/png"
      );
      const normalizedImage = await ensureTransparentImage(decodedImage, input, providerLabel, model);
      return {
        ...normalizedImage,
        metadata: {
          provider: providerLabel,
          sourceProvider: providerLabel,
          model,
          imageType: input.imageType,
          referenceImageCount
        }
      };
    }

    if (payload?.type === "url") {
      if (transparentBackgroundRequested(input) && !config.downloadExternalImages) {
        throw transparentOutputError(
          `${providerLabel} transparent background mode requires downloading the generated image for alpha validation`
        );
      }
      if (config.downloadExternalImages) {
        const downloadedImage = await downloadGeneratedImage(payload.url, {
          index,
          prefix: config.filePrefix || providerLabel,
          fetchImpl: config.downloadFetchImpl,
          signal: input.signal
        });
        const normalizedImage = await ensureTransparentImage(downloadedImage, input, providerLabel, model);
        return {
          ...normalizedImage,
          metadata: {
            provider: providerLabel,
            sourceProvider: providerLabel,
            model,
            imageType: input.imageType,
            referenceImageCount
          }
        };
      }

      return {
        fileName: `${providerLabel}-generated-${index + 1}.png`,
        mimeType: "image/png",
        downloadUrl: payload.url,
        metadata: {
          provider: providerLabel,
          sourceProvider: providerLabel,
          model,
          imageType: input.imageType,
          referenceImageCount
        }
      };
    }

    throw providerError(`${providerLabel} image response did not include a supported image payload. Shape: ${JSON.stringify(responseShape(image))}`, {
      provider: providerLabel,
      failureCategory: "invalid_response"
    });
  }));

  return { outputs };
}

module.exports = {
  downloadGeneratedImage,
  generateWithConfig,
  normalizeAspectRatio,
  validatedRequestedCount
};
