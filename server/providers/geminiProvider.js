const { ProxyAgent, setGlobalDispatcher } = require("undici");
const { createHttpError } = require("../utils/errors");

let proxyConfigured = false;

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

function resolveGeminiImageModel(input = {}, env = process.env) {
  const explicit = String(input.modelConfig?.model || "").trim();
  if (explicit) return explicit;
  const quality = String(input.modelConfig?.quality || input.quality || "preview").trim().toLowerCase();
  if (["final", "high", "production"].includes(quality)) {
    return String(env.FINAL_IMAGE_MODEL || env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image").trim();
  }
  return String(env.PREVIEW_IMAGE_MODEL || env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image").trim();
}

function configureProxy() {
  const proxyUrl = String(process.env.GEMINI_PROXY_URL || process.env.OPENAI_PROXY_URL || "").trim();

  if (!proxyUrl || proxyConfigured) return;

  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  proxyConfigured = true;
}

function buildPrompt(input) {
  const task = input.task || {};
  const prompt = input.prompt || {};
  const lines = [
    prompt.systemInstruction || "Create a polished ecommerce product image.",
    "",
    `Product: ${task.productName || task.title || "unknown product"}`,
    `Platform: ${task.platform || "general ecommerce"}`,
    `Workflow: ${task.workflowType || "image generation"}`,
    `Image type: ${input.imageType || "main"}`,
    "",
    "User request:",
    prompt.userPrompt
  ];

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

function imagePartsFromResponse(response) {
  const candidates = Array.isArray(response?.candidates) ? response.candidates : [];

  return candidates.flatMap((candidate) => {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) return [];

    return parts
      .map((part) => part.inlineData || part.inline_data)
      .filter((inlineData) => inlineData?.data);
  });
}

function imageOutputFromBase64(base64Image, mimeType, index) {
  const extension = mimeType === "image/jpeg" ? "jpg" : "png";
  const maxBytes = numberFromEnv("GENERATED_IMAGE_MAX_BYTES", 30 * 1024 * 1024);
  const normalizedBase64 = String(base64Image || "").replace(/\s/g, "");
  const padding = normalizedBase64.endsWith("==") ? 2 : normalizedBase64.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.max(0, Math.floor(normalizedBase64.length * 3 / 4) - padding);
  if (estimatedBytes > maxBytes) throw new Error("Gemini generated image exceeds the size limit");
  const buffer = Buffer.from(normalizedBase64, "base64");
  if (buffer.length > maxBytes) throw new Error("Gemini generated image exceeds the size limit");

  return {
    body: buffer,
    fileName: `gemini-generated-${index + 1}.${extension}`,
    mimeType,
    size: buffer.length
  };
}

async function callGemini(model, prompt) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required when AI_PROVIDER=gemini");
  }

  configureProxy();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), numberFromEnv("GEMINI_TIMEOUT_MS", 300000));
  const endpoint = `${process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta"}/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"]
        }
      })
    });

    const payload = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error(payload?.error?.message || `Gemini request failed: ${response.status}`);
    }

    return payload;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Gemini request timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function generate(input) {
  const maxOutputCount = Math.min(6, numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6));
  const requestedCount = validatedRequestedCount(input.requestedCount, maxOutputCount);
  const model = resolveGeminiImageModel(input);
  const response = await callGemini(model, buildPrompt(input));
  const imageParts = imagePartsFromResponse(response);

  if (!imageParts.length) {
    throw new Error("Gemini returned no generated images");
  }

  const outputs = imageParts.slice(0, requestedCount).map((part, index) => {
    const mimeType = part.mimeType || part.mime_type || "image/png";
    const image = imageOutputFromBase64(part.data, mimeType, index);

    return {
      ...image,
      metadata: {
        provider: "gemini",
        model,
        imageType: input.imageType
      }
    };
  });

  return { outputs };
}

module.exports = {
  generate,
  resolveGeminiImageModel
};
