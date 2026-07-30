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

  const { updateDatabase } = require("../repositories/storageRepository");
  const historyDownloadService = require("../services/historyDownloadService");

  const task = { id: "task_download", title: "Product: Summer/Set?", workflowType: "suite" };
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
      { ...baseAsset, id: "asset_oss", storageType: "oss", url: "https://assets.example.test/result.png" }
    ],
    generatedVersions: [
      baseVersion,
      { ...baseVersion, id: "version_deleted", status: "deleted" },
      { ...baseVersion, id: "version_unsaved", isSaved: false },
      { ...baseVersion, id: "version_traversal", assetId: "asset_traversal" },
      { ...baseVersion, id: "version_mock", assetId: "asset_mock", candidateIndex: 2 },
      { ...baseVersion, id: "version_external", assetId: "asset_external" },
      { ...baseVersion, id: "version_oss", assetId: "asset_oss" }
    ]
  }));

  const download = await historyDownloadService.getDownload("version_downloadable");
  expect(download.bytes.toString() === "image-bytes", "Local image bytes are returned");
  expect(download.mimeType === "image/png", "Persisted MIME type is retained");
  expect(
    download.fileName.endsWith(".png") && !/[\\/:*?"<>|]/.test(download.fileName),
    "Attachment name is safe"
  );
  const mockDownload = await historyDownloadService.getDownload("version_mock");
  expect(mockDownload.bytes.toString().includes("Mock 2"), "Mock history image can be downloaded in local demos");
  expect(mockDownload.mimeType === "image/svg+xml", "Mock history download retains its SVG MIME type");
  const ossDownload = await historyDownloadService.getDownload("version_oss", {
    allowedExternalHosts: new Set(["assets.example.test"]),
    fetchImpl: async () => new Response("oss-image", {
      status: 200,
      headers: { "content-type": "image/png", "content-length": "9" }
    })
  });
  expect(ossDownload.bytes.toString() === "oss-image", "Allowlisted OSS history image is proxied as a remote asset");

  await expectError(() => historyDownloadService.getDownload("version_missing"), 404, "Missing version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_deleted"), 404, "Deleted version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_unsaved"), 404, "Unsaved version is rejected");
  await expectError(() => historyDownloadService.getDownload("version_traversal"), 400, "Local traversal is rejected");
  await expectError(
    () => historyDownloadService.getDownload("version_external", { allowedExternalHosts: new Set() }),
    422,
    "Unapproved external host is rejected"
  );

  console.log(JSON.stringify({ ok: true, cases: 11 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
