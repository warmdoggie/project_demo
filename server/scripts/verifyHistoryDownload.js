const fs = require("fs/promises");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectError(operation, status, message) {
  try {
    await operation();
  } catch (error) {
    expect(error.status === status, `${message}: expected ${status}, received ${error.status}`);
    return;
  }
  throw new Error(`${message}: expected an error`);
}

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-history-download-"));
  process.env.STORAGE_DIR = storageDir;

  const uploadsDir = path.join(storageDir, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.writeFile(path.join(uploadsDir, "generated.png"), "image-bytes");

  const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const historyDownloadService = require("../services/historyDownloadService");
  const historyService = require("../services/historyService");
  const { createObjectStorage } = require("../storage/objectStorage");

  const privateObjectKey = "frame/tasks/task_download/generations/version_private.png";
  await createObjectStorage().putObject({
    key: privateObjectKey,
    body: Buffer.from("private-oss-image"),
    contentType: "image/png"
  });

  const actor = { id: "history-owner", role: "designer" };
  const otherActor = { id: "history-other", role: "designer" };
  const task = { id: "task_download", title: "Product: Summer/Set?", workflowType: "suite", ownerUserId: actor.id };
  const baseAsset = {
    id: "asset_downloadable",
    taskId: task.id,
    type: "generated_output",
    fileName: "generated.png",
    mimeType: "image/png",
    storageType: "local",
    url: "/uploads/generated.png",
    thumbnailUrl: "/uploads/generated.png"
  };
  const baseVersion = {
    id: "version_downloadable",
    taskId: task.id,
    assetId: baseAsset.id,
    status: "generated",
    isSaved: true,
    versionNumber: 1,
    candidateIndex: 1,
    downloadCount: 0,
    createdAt: new Date().toISOString()
  };

  await updateDatabase((db) => ({
    ...db,
    tasks: [task],
    assets: [
      baseAsset,
      { ...baseAsset, id: "asset_traversal", url: "/uploads/../secret.png" },
      { ...baseAsset, id: "asset_mock", fileName: "mock-generated-2.svg", mimeType: "image/svg+xml", url: "/mock/generated-2.svg?size=1%3A1" },
      { ...baseAsset, id: "asset_external", storageType: "external", url: "https://cdn.example.test/result.png" },
      { ...baseAsset, id: "asset_precision_source", type: "source_image" },
      { ...baseAsset, id: "asset_oss", storageType: "oss", url: "https://assets.example.test/result.png" },
      {
        ...baseAsset,
        id: "asset_private_oss",
        storageType: "oss",
        objectKey: privateObjectKey,
        url: "/api/stored-objects/assets/asset_private_oss"
      }
    ],
    generatedVersions: [
      baseVersion,
      { ...baseVersion, id: "version_deleted", status: "deleted" },
      { ...baseVersion, id: "version_unsaved", isSaved: false },
      { ...baseVersion, id: "version_traversal", assetId: "asset_traversal" },
      { ...baseVersion, id: "version_mock", assetId: "asset_mock", candidateIndex: 2 },
      { ...baseVersion, id: "version_external", assetId: "asset_external" },
      { ...baseVersion, id: "version_precision_source", assetId: "asset_precision_source", sourceType: "external" },
      { ...baseVersion, id: "version_oss", assetId: "asset_oss" },
      { ...baseVersion, id: "version_private_oss", assetId: "asset_private_oss" }
    ]
  }));

  await expectError(
    () => historyDownloadService.getDownload("version_downloadable", { actor: otherActor }),
    404,
    "Another workspace cannot download saved history"
  );
  const download = await historyDownloadService.getDownload("version_downloadable", { actor });
  expect(download.bytes.toString() === "image-bytes", "Local image bytes are returned");
  const afterFirstDownload = await readDatabase();
  expect(afterFirstDownload.generatedVersions.find((version) => version.id === "version_downloadable").downloadCount === 1,
    "A successful history download increments the generated version download count");
  expect(afterFirstDownload.auditLogs.some((entry) => entry.action === "generation_version.downloaded"
    && entry.entityId === "version_downloadable" && entry.actorId === actor.id),
  "A successful history download writes an audit log");
  await Promise.all([
    historyDownloadService.getDownload("version_downloadable", { actor }),
    historyDownloadService.getDownload("version_downloadable", { actor })
  ]);
  const afterConcurrentDownloads = await readDatabase();
  expect(afterConcurrentDownloads.generatedVersions.find((version) => version.id === "version_downloadable").downloadCount === 3,
    "Concurrent history downloads increment the count atomically");
  expect(afterConcurrentDownloads.auditLogs.filter((entry) => entry.action === "generation_version.downloaded"
    && entry.entityId === "version_downloadable").length === 3,
  "Each successful history download writes one audit log");
  expect(download.mimeType === "image/png", "Persisted MIME type is retained");
  expect(
    download.fileName.endsWith(".png") && !/[\\/:*?"<>|]/.test(download.fileName),
    "Attachment name is safe"
  );
  const mockDownload = await historyDownloadService.getDownload("version_mock", { actor });
  expect(mockDownload.bytes.toString().includes("Mock 2"), "Mock history image can be downloaded in local demos");
  expect(mockDownload.mimeType === "image/svg+xml", "Mock history download retains its SVG MIME type");
  const ossDownload = await historyDownloadService.getDownload("version_oss", {
    actor,
    allowedExternalHosts: new Set(["assets.example.test"]),
    fetchImpl: async () => new Response("oss-image", {
      status: 200,
      headers: { "content-type": "image/png", "content-length": "9" }
    })
  });
  expect(ossDownload.bytes.toString() === "oss-image", "Allowlisted OSS history image is proxied as a remote asset");
  const privateDownload = await historyDownloadService.getDownload("version_private_oss", { actor });
  expect(privateDownload.bytes.toString() === "private-oss-image", "Private OSS history bytes are returned");
  expect(privateDownload.mimeType === "image/png", "Private OSS history MIME type is returned");

  const publicHistory = await historyService.listHistory({}, actor);
  expect(publicHistory.find((item) => item.versionId === "version_downloadable").downloadCount === 3,
    "History records expose the persisted download count");
  expect(publicHistory.every((item) => !Object.hasOwn(item, "objectKey")), "History list does not expose object keys");
  expect(!publicHistory.some((item) => item.versionId === "version_precision_source"), "Precision input sources are excluded from saved history");

  await expectError(() => historyDownloadService.getDownload("version_missing", { actor }), 404, "Missing version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_deleted", { actor }), 404, "Deleted version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_unsaved", { actor }), 404, "Unsaved version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_precision_source", { actor }), 404, "Precision input source download is rejected");
  await expectError(() => historyDownloadService.getDownload("version_traversal", { actor }), 400, "Local traversal is rejected");
  await expectError(
    () => historyDownloadService.getDownload("version_external", { actor, allowedExternalHosts: new Set() }),
    422,
    "Unapproved external host is rejected"
  );
  expect((await readDatabase()).generatedVersions.find((version) => version.id === "version_external").downloadCount === 0,
    "Failed history downloads do not increment the download count");

  console.log(JSON.stringify({ ok: true, cases: 16 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
