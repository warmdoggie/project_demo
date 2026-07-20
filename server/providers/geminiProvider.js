const fs = require("fs/promises");
const path = require("path");
const { ProxyAgent, setGlobalDispatcher } = require("undici");
const { uploadsDir } = require("../config/storagePaths");
const { createId } = require("../utils/ids");

let proxyConfigured = false;

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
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

async function writeImageFile(base64Image, mimeType, index) {
  await fs.mkdir(uploadsDir, { recursive: true });

  const extension = mimeType === "image/jpeg" ? "jpg" : "png";
  const fileName = `${createId("gemini")}-${index + 1}.${extension}`;
  const filePath = path.join(uploadsDir, fileName);
  const buffer = Buffer.from(base64Image, "base64");

  await fs.writeFile(filePath, buffer);

  return {
    fileName,
    size: buffer.length,
    url: `/uploads/${fileName}`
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
  const model = resolveGeminiImageModel(input);
  const response = await callGemini(model, buildPrompt(input));
  const imageParts = imagePartsFromResponse(response);

  if (!imageParts.length) {
    throw new Error("Gemini returned no generated images");
  }

  const requestedCount = Math.max(1, Number(input.requestedCount) || 1);
  const outputs = await Promise.all(imageParts.slice(0, requestedCount).map(async (part, index) => {
    const mimeType = part.mimeType || part.mime_type || "image/png";
    const saved = await writeImageFile(part.data, mimeType, index);

    return {
      fileName: saved.fileName,
      mimeType,
      size: saved.size,
      storageType: "local",
      url: saved.url,
      thumbnailUrl: saved.url,
      metadata: {
        provider: "gemini",
        model,
        imageType: input.imageType
      }
    };
  }));

  return { outputs };
}

module.exports = {
  generate,
  resolveGeminiImageModel
};
