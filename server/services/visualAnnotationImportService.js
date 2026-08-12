const { Readable } = require("node:stream");
const ExcelJS = require("exceljs");
const { claimVisualAnnotationProject, finalizeVisualAnnotationProject, readDatabase, releaseVisualAnnotationProject, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { findReferenceForAccess } = require("./workspaceAccessService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");
const { createArtifactAuthorityFromEnv } = require("../visualOntology/artifactAuthority");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const { createPreparedManifestArtifact, validateRealPilotManifest } = require("../visualOntology/sampleManifest");

const REQUIRED_COLUMNS = [
  "sampleId", "imageFileName", "listingId", "productFamilyId", "category", "slot",
  "suiteId", "sourceType", "source", "capturedAt", "rightsStatus", "rightsReviewedBy",
  "rightsReviewedAt", "evidenceLevel", "perceptualHash"
];
const SPLITS = ["discovery", "validation", "golden"];
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const BEAUTY_AREA_CATEGORIES = new Set(getOntologyCatalog().supportedCategories);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function metadataError(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function headerName(value) {
  return String(value ?? "").replace(/^\uFEFF/, "").trim().toLowerCase();
}

function cellText(cell) {
  return cell?.text === undefined || cell?.text === null ? "" : String(cell.text);
}

function normalizeRow(raw, index) {
  const row = {};
  for (const column of REQUIRED_COLUMNS) {
    const value = raw?.[column];
    row[column] = column === "source" && typeof value === "string" ? value : text(value);
  }
  const missing = REQUIRED_COLUMNS.find((column) => column !== "suiteId" && !text(row[column]));
  if (missing) metadataError("VISUAL_ANNOTATION_METADATA_REQUIRED", "Metadata contains a required empty value", { row: index + 2, column: missing });
  if (!BEAUTY_AREA_CATEGORIES.has(row.category)) {
    metadataError("VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID", "Metadata category must be a supported beauty area", {
      row: index + 2,
      column: "category",
      value: row.category,
      allowedValues: [...BEAUTY_AREA_CATEGORIES]
    });
  }
  return row;
}

function normalizeWorksheet(worksheet) {
  if (!worksheet || worksheet.rowCount < 1) {
    metadataError("VISUAL_ANNOTATION_METADATA_HEADERS_INVALID", "Metadata must include the required columns");
  }
  const header = worksheet.getRow(1);
  const headers = Array.from({ length: header.cellCount }, (_, index) => headerName(cellText(header.getCell(index + 1))));
  const expected = new Set(REQUIRED_COLUMNS.map(headerName));
  if (headers.length !== REQUIRED_COLUMNS.length || headers.some((name) => !expected.has(name)) || new Set(headers).size !== headers.length
    || REQUIRED_COLUMNS.some((column) => !headers.includes(headerName(column)))) {
    metadataError("VISUAL_ANNOTATION_METADATA_HEADERS_INVALID", "Metadata columns must match the required schema exactly");
  }
  const positions = Object.fromEntries(headers.map((name, index) => [name, index + 1]));
  const rows = [];
  for (let index = 2; index <= worksheet.rowCount; index += 1) {
    const worksheetRow = worksheet.getRow(index);
    const raw = Object.fromEntries(REQUIRED_COLUMNS.map((column) => [column, cellText(worksheetRow.getCell(positions[headerName(column)]))]));
    if (Object.values(raw).every((value) => value === "")) continue;
    rows.push(normalizeRow(raw, index - 2));
  }
  if (!rows.length) metadataError("VISUAL_ANNOTATION_METADATA_ROWS_INVALID", "Metadata must include at least one row");
  return rows;
}

async function parseMetadataWorkbook(buffer, fileName) {
  const workbook = new ExcelJS.Workbook();
  if (String(fileName).toLowerCase().endsWith(".csv")) {
    await workbook.csv.read(Readable.from(buffer));
  } else if (String(fileName).toLowerCase().endsWith(".xlsx")) {
    await workbook.xlsx.load(buffer);
  } else {
    throw createHttpError(400, "VISUAL_ANNOTATION_METADATA_TYPE_INVALID", "Metadata must be CSV or XLSX");
  }
  return normalizeWorksheet(workbook.worksheets[0]);
}

function metadataFileParts(metadataFile) {
  if (Buffer.isBuffer(metadataFile)) return { buffer: metadataFile, fileName: "metadata.csv" };
  return {
    buffer: metadataFile?.buffer,
    fileName: metadataFile?.originalname || metadataFile?.fileName || metadataFile?.name
  };
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function compareStrings(left, right) {
  return left === right ? 0 : left < right ? -1 : 1;
}

function perceptualHashDistance(left, right) {
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    let difference = Number.parseInt(left[index], 16) ^ Number.parseInt(right[index], 16);
    while (difference) { distance += 1; difference &= difference - 1; }
  }
  return distance;
}

function listingAssignments(samples) {
  const listingIds = [...new Set(samples.map((sample) => sample.listingId))];
  const parents = listingIds.map((_, index) => index);
  const indexByListing = new Map(listingIds.map((listingId, index) => [listingId, index]));
  const find = (index) => { while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; } return index; };
  const join = (left, right) => { left = find(left); right = find(right); if (left !== right) parents[right] = left; };
  for (let left = 0; left < samples.length; left += 1) for (let right = left + 1; right < samples.length; right += 1) {
    const a = samples[left]; const b = samples[right];
    if (a.productFamilyId === b.productFamilyId || a.sha256 === b.sha256 || perceptualHashDistance(a.perceptualHash, b.perceptualHash) <= 8) {
      join(indexByListing.get(a.listingId), indexByListing.get(b.listingId));
    }
  }
  const components = new Map();
  listingIds.forEach((listingId, index) => { const root = find(index); components.set(root, [...(components.get(root) || []), listingId]); });
  return Object.fromEntries([...components.values()]
    .map((component) => component.sort(compareStrings))
    .sort((left, right) => compareStrings(left[0], right[0]))
    .flatMap((component, index) => component.map((listingId) => [listingId, SPLITS[index % SPLITS.length]])));
}

function validReferenceAsset(asset, row) {
  if (asset.deletionPending === true || asset.fileName !== row.imageFileName || !SHA256_PATTERN.test(String(asset.sha256 || ""))
    || !Number.isInteger(asset.width) || asset.width < 1 || !Number.isInteger(asset.height) || asset.height < 1) {
    metadataError("VISUAL_ANNOTATION_REFERENCE_ASSET_INVALID", "Reference asset does not match required image metadata", { referenceAssetId: asset.id, imageFileName: row.imageFileName });
  }
}

function materializeSample(row, asset) {
  const sample = {
    sampleId: row.sampleId,
    listingId: row.listingId,
    normalizedCategory: row.category,
    sourceType: row.sourceType,
    assetRef: `reference-asset:${asset.id}`,
    slot: row.slot,
    evidenceLevel: row.evidenceLevel,
    sha256: asset.sha256,
    perceptualHash: row.perceptualHash,
    productFamilyId: row.productFamilyId,
    sourceUrlOrInternalSource: row.source,
    capturedAt: row.capturedAt,
    width: asset.width,
    height: asset.height,
    reviewStatus: "approved",
    rightsStatus: row.rightsStatus,
    rightsReviewedBy: row.rightsReviewedBy,
    rightsReviewedAt: row.rightsReviewedAt
  };
  if (row.suiteId) sample.suiteId = row.suiteId;
  return sample;
}

function provenanceRecords(bindings) {
  const seen = new Set();
  return bindings.filter(({ asset }) => {
    if (seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  }).map(({ asset, row }) => ({
    refId: `reference-asset:${asset.id}`,
    source: row.source,
    rightsStatus: row.rightsStatus,
    reviewStatus: "approved",
    reviewedBy: row.rightsReviewedBy,
    reviewedAt: row.rightsReviewedAt
  }));
}

function createVisualAnnotationImportService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  findReferenceForAccess: findReference = findReferenceForAccess,
  claimVisualAnnotationProject: claimProject = claimVisualAnnotationProject,
  finalizeVisualAnnotationProject: finalizeProject = finalizeVisualAnnotationProject,
  releaseVisualAnnotationProject: releaseProject = releaseVisualAnnotationProject,
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  authority = createArtifactAuthorityFromEnv(process.env),
  clock = () => new Date()
} = {}) {
  async function requireAdministratorProject(projectId, actor) {
    const project = await projectService.getProjectInternal(projectId);
    projectService.assertProjectRole(project, actor, ["admin"]);
    return project;
  }

  async function previewImport({ projectId, metadataFile, actor } = {}) {
    await requireAdministratorProject(projectId, actor);
    const { buffer, fileName } = metadataFileParts(metadataFile);
    if (!Buffer.isBuffer(buffer)) metadataError("VISUAL_ANNOTATION_METADATA_FILE_INVALID", "Metadata file buffer is required");
    return parseMetadataWorkbook(buffer, fileName);
  }

  async function activateSamples({ projectId, rows, actor } = {}) {
    await requireAdministratorProject(projectId, actor);
    if (!Array.isArray(rows) || !rows.length) metadataError("VISUAL_ANNOTATION_METADATA_ROWS_INVALID", "Metadata rows are required");
    const claimNow = clockDate(clock);
    const claim = { claimId: id("visual_annotation_activation"), now: claimNow.toISOString(), leaseExpiresAt: new Date(claimNow.getTime() + 300000).toISOString() };
    if (!await claimProject(text(projectId), claim)) {
      throw createHttpError(409, "VISUAL_ANNOTATION_SAMPLES_ALREADY_ACTIVATED", "Visual annotation samples are already activated");
    }
    let result;
    try {
      result = await finalizeProject(text(projectId), claim, async (db, project) => {
        projectService.assertProjectRole(project, actor, ["admin"]);
        const bindings = rows.map((record, index) => {
          const row = normalizeRow(record?.row, index);
          const asset = findReference(db, text(record?.referenceAssetId), actor, "write");
          validReferenceAsset(asset, row);
          return { row, asset, contextFlags: record?.contextFlags && typeof record.contextFlags === "object" ? record.contextFlags : {} };
        });
        const manifest = validateRealPilotManifest({
          schemaVersion: "visual-pilot-manifest-v1",
          datasetVersion: `visual-annotation-project:${project.id}`,
          platform: "TEMU",
          provenanceRecords: provenanceRecords(bindings),
          samples: bindings.map(({ row, asset }) => materializeSample(row, asset))
        });
        const now = clockDate(clock).toISOString();
        const preparedManifest = createPreparedManifestArtifact(manifest, listingAssignments(manifest.samples), {
          reviewId: id("visual_annotation_manifest_review"),
          reviewerId: actor.id,
          reviewedAt: now
        }, authority);
        const samples = manifest.samples.map((manifestSample, index) => ({
          id: id("visual_annotation_sample"),
          projectId: project.id,
          sampleId: manifestSample.sampleId,
          referenceAssetId: bindings[index].asset.id,
          manifestSample,
          contextFlags: bindings[index].contextFlags,
          createdAt: now
        }));
        const {
          activationClaimId,
          activationClaimedAt,
          activationLeaseExpiresAt,
          ...projectWithoutClaim
        } = project;
        const persistedProject = {
          ...projectWithoutClaim,
          status: "prepared",
          preparedManifest,
          preparedManifestDigest: preparedManifest.payloadDigest,
          updatedAt: now
        };
        const audited = append(db, {
          actorId: actor.id,
          action: "visual_annotation_samples.activated",
          entityType: "visualAnnotationProject",
          entityId: project.id,
          metadata: { sampleCount: samples.length, preparedManifestDigest: preparedManifest.payloadDigest },
          createdAt: now
        });
        return {
          project: persistedProject,
          samples,
          auditLog: (audited.auditLogs || [])[0],
          preparedManifestDigest: preparedManifest.payloadDigest
        };
      });
      if (!result) {
        throw createHttpError(409, "VISUAL_ANNOTATION_SAMPLES_ALREADY_ACTIVATED", "Visual annotation samples are already activated");
      }
    } catch (error) {
      await releaseProject(text(projectId), { ...claim, now: clockDate(clock).toISOString() }).catch(() => undefined);
      throw error;
    }
    return { project: result.project, samples: result.samples, preparedManifestDigest: result.preparedManifestDigest };
  }

  async function resolveSampleObject({ projectId, sampleId, actor } = {}) {
    const project = await projectService.getProjectInternal(projectId);
    projectService.assertProjectRole(project, actor, ["annotator_a", "annotator_b", "adjudicator"]);
    const db = await read();
    const sample = (db.visualAnnotationSamples || []).find((item) => item.projectId === text(projectId) && item.id === text(sampleId));
    if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual annotation sample was not found");
    const asset = (db.referenceAssets || []).find((item) => item.id === sample.referenceAssetId);
    if (!asset) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
    if (!text(asset.objectKey)) throw createHttpError(404, "NOT_FOUND", "Reference asset object was not found");
    return { objectKey: asset.objectKey };
  }

  return { previewImport, activateSamples, resolveSampleObject };
}

module.exports = { REQUIRED_COLUMNS, createVisualAnnotationImportService, listingAssignments, parseMetadataWorkbook };
