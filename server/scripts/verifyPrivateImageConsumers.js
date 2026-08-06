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

  let decodeCalls = 0;
  const boundedDataUrls = createImageContentService({
    uploadsDir,
    maxBytes: 1,
    objectStorage: fakeObjectStorage,
    decodeBase64(value) {
      decodeCalls += 1;
      return Buffer.from(value, "base64");
    }
  });
  const whitespaceFlood = await captureError(() => boundedDataUrls.readImageAsset({
    id: "data_whitespace_flood",
    url: `data:image/png;base64,${" ".repeat(100_000)}YQ==`,
    mimeType: "image/png"
  }));
  assert.equal(whitespaceFlood.code, "IMAGE_ASSET_TOO_LARGE");
  assert.equal(decodeCalls, 0);
  for (const encoded of ["Y===", "YQ=", "Y Q==", "YR==", "YWJ="]) {
    const malformed = await captureError(() => boundedDataUrls.readImageAsset({
      id: "data_malformed",
      url: `data:image/png;base64,${encoded}`,
      mimeType: "image/png"
    }));
    assert.equal(malformed.code, "VALIDATION_ERROR");
  }
  assert.equal(decodeCalls, 0);

  const safeIdentityStats = (stats, dev, ino) => ({
    dev,
    ino,
    size: stats.size,
    isFile: () => stats.isFile(),
    isSymbolicLink: () => stats.isSymbolicLink()
  });
  const legacyFileService = createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: {
      lstat: async (target) => safeIdentityStats(await fs.lstat(target), 11, 12),
      open: async (target, flags) => {
        const handle = await fs.open(target, flags);
        return {
          stat: async () => safeIdentityStats(await handle.stat(), 11, 12),
          readFile: (...args) => handle.readFile(...args),
          close: () => handle.close()
        };
      }
    }
  });
  assert.equal(
    await fakeService.assetToDataUrl({ id: "legacy_ntfs", url: "/uploads/legacy.png", mimeType: "image/png" }),
    "data:image/png;base64,bGVnYWN5"
  );
  assert.equal(
    await legacyFileService.assetToDataUrl({ id: "legacy", url: "/uploads/legacy.png", mimeType: "image/png" }),
    "data:image/png;base64,bGVnYWN5"
  );
  for (const url of ["/uploads/../secret.png", "/uploads/nested/secret.png", "/uploads/"]) {
    const error = await captureError(() => fakeService.readImageAsset({ id: "legacy_bad", url, mimeType: "image/png" }));
    assert.equal(error.code, "VALIDATION_ERROR");
  }

  const outsideSecret = path.join(storageDir, "outside-secret.png");
  const linkedUpload = path.join(uploadsDir, "linked.png");
  const outsideDirectory = path.join(storageDir, "outside-directory");
  await fs.writeFile(outsideSecret, Buffer.from("outside-secret"));
  await fs.mkdir(outsideDirectory);
  await fs.symlink(outsideDirectory, linkedUpload, "junction");
  const linkedError = await captureError(() => fakeService.readImageAsset({
    id: "legacy_link",
    url: "/uploads/linked.png",
    mimeType: "image/png"
  }));
  assert(["VALIDATION_ERROR", "IMAGE_ASSET_UNAVAILABLE"].includes(linkedError.code));

  const raceUpload = path.join(uploadsDir, "race.png");
  const originalUpload = path.join(uploadsDir, "race-original.png");
  await fs.writeFile(raceUpload, Buffer.from("inside"));
  let swapped = false;
  let raceReadCalls = 0;
  const raceFs = {
    async lstat(target) {
      const stats = await fs.lstat(target);
      return safeIdentityStats(stats, swapped ? 21 : 11, swapped ? 22 : 12);
    },
    async open(target, flags) {
      if (!swapped && target === raceUpload) {
        swapped = true;
        await fs.rename(raceUpload, originalUpload);
        await fs.link(outsideSecret, raceUpload);
      }
      const handle = await fs.open(target, flags);
      return {
        stat: async () => safeIdentityStats(await handle.stat(), 21, 22),
        readFile: (...args) => {
          raceReadCalls += 1;
          return handle.readFile(...args);
        },
        close: () => handle.close()
      };
    }
  };
  const raceService = createImageContentService({ objectStorage: fakeObjectStorage, uploadsDir, fsOps: raceFs });
  const raceError = await captureError(() => raceService.readImageAsset({
    id: "legacy_race",
    url: "/uploads/race.png",
    mimeType: "image/png"
  }));
  assert.equal(raceError.code, "VALIDATION_ERROR");
  assert.equal(raceReadCalls, 0);

  const injectedStats = (dev, ino, size = 6) => ({
    dev,
    ino,
    size,
    isFile: () => true,
    isSymbolicLink: () => false
  });
  let zeroIdentityReadCalls = 0;
  const zeroIdentityService = createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: {
      lstat: async () => injectedStats(0n, 0n),
      open: async () => ({
        stat: async () => injectedStats(0n, 0n),
        readFile: async () => { zeroIdentityReadCalls += 1; return Buffer.from("secret"); },
        close: async () => {}
      })
    }
  });
  const zeroIdentityError = await captureError(() => zeroIdentityService.readImageAsset({
    id: "legacy_zero_identity",
    url: "/uploads/zero.png",
    mimeType: "image/png"
  }));
  assert.equal(zeroIdentityError.code, "IMAGE_STORAGE_UNAVAILABLE");
  assert.equal(zeroIdentityError.status, 503);
  assert.equal(zeroIdentityReadCalls, 0);

  const largeIdentity = 9_007_199_254_740_993n;
  const largeIdentityService = createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: {
      lstat: async () => injectedStats(largeIdentity, largeIdentity + 1n, 6n),
      open: async () => ({
        stat: async () => injectedStats(largeIdentity, largeIdentity + 1n, 6n),
        readFile: async () => Buffer.from("legacy"),
        close: async () => {}
      })
    }
  });
  assert.equal(
    await largeIdentityService.assetToDataUrl({ id: "legacy_bigint", url: "/uploads/bigint.png", mimeType: "image/png" }),
    "data:image/png;base64,bGVnYWN5"
  );

  let unsafeIdentityReadCalls = 0;
  const unsafeIdentityService = createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: {
      lstat: async () => injectedStats(Number.MAX_SAFE_INTEGER + 1, 52),
      open: async () => ({
        stat: async () => injectedStats(Number.MAX_SAFE_INTEGER + 1, 52),
        readFile: async () => { unsafeIdentityReadCalls += 1; return Buffer.from("secret"); },
        close: async () => {}
      })
    }
  });
  const unsafeIdentityError = await captureError(() => unsafeIdentityService.readImageAsset({
    id: "legacy_unsafe_identity",
    url: "/uploads/unsafe.png",
    mimeType: "image/png"
  }));
  assert.equal(unsafeIdentityError.code, "IMAGE_STORAGE_UNAVAILABLE");
  assert.equal(unsafeIdentityError.status, 503);
  assert.equal(unsafeIdentityReadCalls, 0);

  const closeFailureService = (mismatch = false) => createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: {
      lstat: async () => injectedStats(41, 42),
      open: async () => ({
        stat: async () => injectedStats(mismatch ? 43 : 41, mismatch ? 44 : 42),
        readFile: async () => Buffer.from("legacy"),
        close: async () => { throw Object.assign(new Error("close EIO sentinel"), { code: "EIO" }); }
      })
    }
  });
  const closeError = await captureError(() => closeFailureService().readImageAsset({
    id: "legacy_close_failure",
    url: "/uploads/close.png",
    mimeType: "image/png"
  }));
  assert.equal(closeError.code, "IMAGE_STORAGE_UNAVAILABLE");
  assert.equal(closeError.status, 503);
  assert(!JSON.stringify({ message: closeError.message, details: closeError.details, stack: closeError.stack }).includes("sentinel"));
  const primaryError = await captureError(() => closeFailureService(true).readImageAsset({
    id: "legacy_primary_failure",
    url: "/uploads/primary.png",
    mimeType: "image/png"
  }));
  assert.equal(primaryError.code, "VALIDATION_ERROR");
  assert(!JSON.stringify({ message: primaryError.message, details: primaryError.details, stack: primaryError.stack }).includes("sentinel"));

  const legacyFailure = (error) => createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    fsOps: { lstat: async () => { throw error; } }
  });
  const legacyMissing = await captureError(() => legacyFailure(Object.assign(new Error("missing sentinel"), { code: "ENOENT" }))
    .readImageAsset({ id: "legacy_missing", url: "/uploads/missing.png", mimeType: "image/png" }));
  assert.equal(legacyMissing.code, "IMAGE_ASSET_UNAVAILABLE");
  assert.equal(legacyMissing.status, 404);
  const legacyIo = await captureError(() => legacyFailure(Object.assign(new Error("EIO sdk sentinel"), { code: "EIO" }))
    .readImageAsset({ id: "legacy_io", url: "/uploads/io.png", mimeType: "image/png" }));
  assert.equal(legacyIo.code, "IMAGE_STORAGE_UNAVAILABLE");
  assert.equal(legacyIo.status, 503);
  assert(!JSON.stringify({ message: legacyIo.message, details: legacyIo.details, stack: legacyIo.stack }).includes("sentinel"));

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

  const externalFailure = (error) => createImageContentService({
    objectStorage: fakeObjectStorage,
    uploadsDir,
    downloadExternalImage: async () => { throw error; }
  });
  const externalErrorAsset = {
    id: "external_failure",
    storageType: "external",
    url: "https://cdn.example.test/signed-secret.png",
    mimeType: "image/png"
  };
  const externalFailures = [
    [Object.assign(new Error("404 url sentinel"), { statusCode: 404 }), "IMAGE_ASSET_UNAVAILABLE", 404],
    [Object.assign(new Error("validation url sentinel"), { code: "VALIDATION_ERROR" }), "VALIDATION_ERROR", 400],
    [Object.assign(new Error("large url sentinel"), { code: "IMAGE_ASSET_TOO_LARGE" }), "IMAGE_ASSET_TOO_LARGE", 413],
    [Object.assign(new Error("dns url sentinel"), { code: "ENOTFOUND" }), "IMAGE_STORAGE_UNAVAILABLE", 503],
    [Object.assign(new Error("filesystem url sentinel"), { code: "ENOENT" }), "IMAGE_STORAGE_UNAVAILABLE", 503],
    [Object.assign(new Error("upstream url sentinel"), { statusCode: 500 }), "IMAGE_STORAGE_UNAVAILABLE", 503]
  ];
  for (const [sourceError, expectedCode, expectedStatus] of externalFailures) {
    const safeError = await captureError(() => externalFailure(sourceError).readImageAsset(externalErrorAsset));
    assert.equal(safeError.code, expectedCode);
    assert.equal(safeError.status, expectedStatus);
    const exposed = JSON.stringify({ message: safeError.message, details: safeError.details, stack: safeError.stack });
    assert(!exposed.includes("sentinel"));
    assert(!exposed.includes("signed-secret.png"));
    assert.equal(safeError.cause, undefined);
  }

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
  console.log(JSON.stringify({ ok: true, cases: 38, storageDir }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
