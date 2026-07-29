const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function captureError(action) {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("Expected action to reject");
}

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => payload
  };
}

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-private-image-consumers-"));
  process.env.STORAGE_DIR = storageDir;
  process.env.OBJECT_STORAGE_DRIVER = "local";

  const uploadsDir = path.join(storageDir, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.writeFile(path.join(uploadsDir, "legacy.png"), Buffer.from("legacy"));

  const { createImageContentService, assetToDataUrl } = require("../services/imageContentService");

  const getCalls = [];
  const fakeObjectStorage = {
    async getObject(input) {
      getCalls.push(input);
      return { body: Buffer.from("image"), contentType: "image/png", etag: "etag-1" };
    }
  };
  const fakeService = createImageContentService({ objectStorage: fakeObjectStorage, uploadsDir, maxBytes: 8 });
  const objectAsset = {
    id: "asset_1",
    storageType: "oss",
    bucket: "heci-002",
    objectKey: "frame/tasks/task_1/sources/asset_1.png",
    mimeType: "image/png",
    url: "/uploads/must-not-win.png"
  };
  assert.equal(await fakeService.assetToDataUrl(objectAsset), "data:image/png;base64,aW1hZ2U=");
  assert.deepEqual(getCalls, [{ key: "frame/tasks/task_1/sources/asset_1.png" }]);

  const unsupported = await captureError(() => fakeService.assetToDataUrl({
    ...objectAsset,
    mimeType: "image/svg+xml"
  }));
  assert.equal(unsupported.code, "VALIDATION_ERROR");

  const mismatched = createImageContentService({
    uploadsDir,
    objectStorage: { getObject: async () => ({ body: Buffer.from("html"), contentType: "text/html", etag: "etag-2" }) }
  });
  const mismatchError = await captureError(() => mismatched.readImageAsset(objectAsset));
  assert.equal(mismatchError.code, "VALIDATION_ERROR");

  const oversized = createImageContentService({
    uploadsDir,
    maxBytes: 4,
    objectStorage: { getObject: async () => ({ body: Buffer.from("large"), contentType: "image/png", etag: "etag-3" }) }
  });
  const sizeError = await captureError(() => oversized.readImageAsset(objectAsset));
  assert.equal(sizeError.code, "IMAGE_ASSET_TOO_LARGE");

  const missing = createImageContentService({
    uploadsDir,
    objectStorage: {
      async getObject() {
        const error = new Error("NoSuchKey frame/private/secret.png AccessKeyId=credential");
        error.code = "NoSuchKey";
        error.stack = "AliOssSdk secret stack frame/private/secret.png";
        throw error;
      }
    }
  });
  const missingError = await captureError(() => missing.readImageAsset(objectAsset));
  assert.equal(missingError.code, "IMAGE_ASSET_UNAVAILABLE");
  assert.equal(missingError.status, 404);
  assert(!JSON.stringify({ message: missingError.message, details: missingError.details, stack: missingError.stack })
    .includes("frame/private/secret.png"));
  assert(!JSON.stringify({ message: missingError.message, details: missingError.details, stack: missingError.stack })
    .includes("credential"));

  const unavailableStorage = createImageContentService({
    uploadsDir,
    objectStorage: {
      async getObject() {
        const error = new Error("InvalidAccessKeyId credential-value frame/private/secret.png");
        error.status = 500;
        throw error;
      }
    }
  });
  const storageError = await captureError(() => unavailableStorage.readImageAsset(objectAsset));
  assert.equal(storageError.code, "IMAGE_STORAGE_UNAVAILABLE");
  assert.equal(storageError.status, 503);
  assert(!JSON.stringify({ message: storageError.message, details: storageError.details, stack: storageError.stack })
    .includes("credential-value"));

  const empty = createImageContentService({
    uploadsDir,
    objectStorage: { getObject: async () => ({ body: Buffer.alloc(0), contentType: "image/png", etag: "etag-empty" }) }
  });
  const emptyError = await captureError(() => empty.readImageAsset(objectAsset));
  assert.equal(emptyError.code, "VALIDATION_ERROR");

  assert.equal(
    await fakeService.assetToDataUrl({ id: "legacy", url: "/uploads/legacy.png", mimeType: "image/png" }),
    "data:image/png;base64,bGVnYWN5"
  );
  for (const url of ["/uploads/../secret.png", "/uploads/nested/secret.png", "/uploads/"]) {
    const error = await captureError(() => fakeService.readImageAsset({ id: "legacy_bad", url, mimeType: "image/png" }));
    assert.equal(error.code, "VALIDATION_ERROR");
  }

  const externalCalls = [];
  const externalService = createImageContentService({
    uploadsDir,
    maxBytes: 8,
    objectStorage: fakeObjectStorage,
    async downloadExternalImage(url, options) {
      externalCalls.push({ url, maxBytes: options.maxBytes });
      return { body: Buffer.from("https"), mimeType: "image/png", size: 5 };
    }
  });
  assert.equal(
    await externalService.assetToDataUrl({ id: "external", storageType: "external", url: "https://cdn.example.test/image.png", mimeType: "image/png" }),
    "data:image/png;base64,aHR0cHM="
  );
  assert.deepEqual(externalCalls, [{ url: "https://cdn.example.test/image.png", maxBytes: 8 }]);
  const insecureError = await captureError(() => externalService.readImageAsset({
    id: "insecure",
    url: "http://cdn.example.test/image.png",
    mimeType: "image/png"
  }));
  assert.equal(insecureError.code, "VALIDATION_ERROR");
  const internalUrlError = await captureError(() => externalService.readImageAsset({
    id: "internal_signed_url",
    storageType: "oss",
    url: "https://bucket.example.test/signed-object.png",
    mimeType: "image/png"
  }));
  assert.equal(internalUrlError.code, "VALIDATION_ERROR");
  assert.equal(externalCalls.length, 1);

  const realStorage = require("../storage/objectStorage").createObjectStorage();
  const records = [
    ["frame/tasks/task_1/sources/prompt.png", "prompt"],
    ["frame/tasks/task_1/sources/reference.png", "reference"],
    ["frame/tasks/task_1/sources/standard.png", "standard"],
    ["frame/tasks/task_1/generated/generated.png", "generated"]
  ];
  for (const [key, body] of records) {
    await realStorage.putObject({ key, body: Buffer.from(body), contentType: "image/png" });
  }
  const asset = (id, objectKey) => ({ id, storageType: "local", objectKey, mimeType: "image/png" });

  const { assetImageBlock } = require("../services/promptAssetContent");
  const promptBlock = await assetImageBlock(asset("prompt", records[0][0]));
  assert.equal(promptBlock.image_url.url, "data:image/png;base64,cHJvbXB0");

  let fidelityRequest;
  const { verifyWithConfig } = require("../providers/fidelityProvider");
  await verifyWithConfig({
    standardAssets: [asset("standard", records[2][0])],
    generatedAsset: asset("generated", records[3][0]),
    lockedFacts: [],
    englishAdCopy: ""
  }, {
    baseUrl: "https://provider.example/v1",
    apiKey: "secret",
    model: "vision-model",
    fetchImpl: async (url, options) => {
      fidelityRequest = JSON.parse(options.body);
      return jsonResponse({ choices: [{ message: { content: JSON.stringify({ checks: [] }) } }] });
    }
  });
  assert.deepEqual(
    fidelityRequest.messages[1].content.filter((part) => part.type === "image_url").map((part) => part.image_url.url),
    ["data:image/png;base64,c3RhbmRhcmQ=", "data:image/png;base64,Z2VuZXJhdGVk"]
  );

  let generationRequest;
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    generationRequest = JSON.parse(options.body);
    return jsonResponse({ data: [{ b64_json: Buffer.from("output").toString("base64"), mime_type: "image/png" }] });
  };
  try {
    const { generateWithConfig } = require("../providers/openaiCompatibleProvider");
    await generateWithConfig({
      assets: [asset("reference", records[1][0])],
      prompt: { userPrompt: "Use reference" },
      modelConfig: {},
      requestedCount: 1
    }, {
      apiKey: "secret",
      baseURL: "https://provider.example/v1",
      imageModel: "image-model",
      useFetch: true,
      downloadExternalImages: false,
      referenceImagesParameter: "image_urls",
      maxReferenceImages: 1,
      includeQuality: false,
      providerLabel: "test"
    });
  } finally {
    global.fetch = originalFetch;
  }
  assert.deepEqual(generationRequest.image_urls, ["data:image/png;base64,cmVmZXJlbmNl"]);

  assert.equal(await assetToDataUrl(asset("reference", records[1][0])), "data:image/png;base64,cmVmZXJlbmNl");
  console.log(JSON.stringify({ ok: true, cases: 20, storageDir }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
