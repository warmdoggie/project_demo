const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const ExcelJS = require("exceljs");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");
const { createVisualAnnotationImportService, listingAssignments, parseMetadataWorkbook } = require("../services/visualAnnotationImportService");

const REQUIRED_COLUMNS = [
  "sampleId", "imageFileName", "listingId", "productFamilyId", "category", "slot",
  "suiteId", "sourceType", "source", "capturedAt", "rightsStatus", "rightsReviewedBy",
  "rightsReviewedAt", "evidenceLevel", "perceptualHash"
];

const admin = { id: "admin_1", role: "admin" };
const annotatorA = { id: "annotator_a", role: "operator" };
const annotatorB = { id: "annotator_b", role: "designer" };
const adjudicator = { id: "adjudicator_1", role: "reviewer" };
const BEAUTY_AREAS = ["face", "brow", "eye", "lip", "skincare"];
function rows(count = 30, listingCount = 15, categoryCount = 5) {
  return Array.from({ length: count }, (_, index) => ({
    sampleId: `sample_${String(index + 1).padStart(3, "0")}`,
    imageFileName: `sample_${String(index + 1).padStart(3, "0")}.png`,
    listingId: `listing_${String((index % listingCount) + 1).padStart(3, "0")}`,
    productFamilyId: `family_${String((index % listingCount) + 1).padStart(3, "0")}`,
    category: BEAUTY_AREAS[index % categoryCount],
    slot: index % 2 ? "detail" : "hero",
    suiteId: index === 0 ? "" : `suite_${String(Math.floor(index / 2) + 1).padStart(3, "0")}`,
    sourceType: "internal_catalog",
    source: `catalog://sample/${index + 1}`,
    capturedAt: "2026-08-07T00:00:00.000Z",
    rightsStatus: "owned",
    rightsReviewedBy: "rights_reviewer_1",
    rightsReviewedAt: "2026-08-07T00:00:00.000Z",
    evidenceLevel: "own_product",
    perceptualHash: crypto.createHash("sha256").update(`perceptual-${index + 1}`).digest("hex").slice(0, 16)
  }));
}

function csvBuffer(input) {
  return Buffer.from([REQUIRED_COLUMNS.join(","), ...input.map((row) => REQUIRED_COLUMNS.map((column) => row[column]).join(","))].join("\n"));
}

async function xlsxBuffer(input) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("metadata");
  sheet.addRow(REQUIRED_COLUMNS);
  input.forEach((row) => sheet.addRow(REQUIRED_COLUMNS.map((column) => row[column])));
  return workbook.xlsx.writeBuffer();
}

function databaseFor(input) {
  return {
    users: [
      { ...admin, status: "active" },
      { ...annotatorA, status: "active" },
      { ...annotatorB, status: "active" },
      { ...adjudicator, status: "active" }
    ],
    visualAnnotationProjects: [{
      id: "project_1",
      name: "TEMU pilot",
      status: "draft",
      roles: { annotatorAId: annotatorA.id, annotatorBId: annotatorB.id, adjudicatorId: adjudicator.id }
    }],
    referenceAssets: input.map((row) => ({
      id: `reference_${row.sampleId}`,
      fileName: row.imageFileName,
      sha256: crypto.createHash("sha256").update(`asset-${row.sampleId}`).digest("hex"),
      width: 1200,
      height: 1200,
      objectKey: `private/reference/${row.imageFileName}`,
      ownerUserId: admin.id
    })),
    visualAnnotationSamples: [],
    auditLogs: []
  };
}

function expectError(action, code) {
  return assert.rejects(action, (error) => error.code === code);
}

async function verify() {
  const input = rows();
  const assignmentSamples = rows().map((row, index) => ({
    listingId: ["z", "ä", "a"][index % 3], productFamilyId: `family_${index}`, sha256: crypto.createHash("sha256").update(`assignment-${index}`).digest("hex"),
    perceptualHash: crypto.createHash("sha256").update(`assignment-hash-${index}`).digest("hex").slice(0, 16)
  }));
  const permutedAssignments = listingAssignments([...assignmentSamples].reverse());
  assert.deepEqual(listingAssignments(assignmentSamples), permutedAssignments, "split assignments must ignore input order");
  assert.deepEqual(permutedAssignments, { a: "discovery", z: "validation", ä: "golden" }, "split assignments must use code-point order");
  const connected = assignmentSamples.map((sample) => ({ ...sample }));
  connected[0].productFamilyId = connected[1].productFamilyId = "shared";
  connected[2].perceptualHash = connected[3].perceptualHash;
  const connectedAssignments = listingAssignments(connected);
  assert.equal(connectedAssignments.z, connectedAssignments.ä, "shared families stay in one split");
  assert.equal(connectedAssignments.a, connectedAssignments.z, "near duplicates stay in one split");
  const csvRows = await parseMetadataWorkbook(csvBuffer(input), "metadata.csv");
  const xlsxRows = await parseMetadataWorkbook(await xlsxBuffer(input), "metadata.xlsx");
  assert.deepEqual(csvRows, xlsxRows, "CSV and XLSX normalization must be identical");
  const missingRights = rows();
  missingRights[0].rightsStatus = "";
  await expectError(() => parseMetadataWorkbook(csvBuffer(missingRights), "metadata.csv"), "VISUAL_ANNOTATION_METADATA_REQUIRED");
  const legacy = rows();
  legacy[0].category = "cosmetics";
  await assert.rejects(
    () => parseMetadataWorkbook(csvBuffer(legacy), "metadata.csv"),
    (error) => error.code === "VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID"
      && error.details.row === 2
      && error.details.column === "category"
      && error.details.value === "cosmetics"
  );
  const unknown = rows();
  unknown[1].category = "hair";
  await assert.rejects(
    () => parseMetadataWorkbook(csvBuffer(unknown), "metadata.csv"),
    (error) => error.code === "VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID"
      && error.details.row === 3
      && error.details.column === "category"
      && error.details.value === "hair"
  );

  let db = databaseFor(input);
  const readDatabase = async () => db;
  const updateDatabase = async (update) => { db = await update(db); return db; };
  let nextId = 0;
  const projectService = createVisualAnnotationProjectService({ readDatabase, updateDatabase, clock: () => new Date("2026-08-07T01:00:00.000Z") });
  const authority = createHmacArtifactAuthority({ keyId: "visual-import-test-key", secret: "visual-import-test-secret" });
  const service = createVisualAnnotationImportService({
    readDatabase,
    updateDatabase,
    projectService,
    authority,
    claimVisualAnnotationProject: async (projectId, claim) => {
      const project = db.visualAnnotationProjects.find((item) => item.id === projectId);
      if (!project || project.status !== "draft") return null;
      const claimed = { ...project, status: "activating", activationClaimId: claim.claimId, activationClaimedAt: claim.now, activationLeaseExpiresAt: claim.leaseExpiresAt };
      db = { ...db, visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === projectId ? claimed : item) };
      return claimed;
    },
    finalizeVisualAnnotationProject: async (projectId, claim, prepare) => {
      const project = db.visualAnnotationProjects.find((item) => item.id === projectId && item.status === "activating" && item.activationClaimId === claim.claimId);
      if (!project) return null;
      const finalization = await prepare(db, project);
      db = {
        ...db,
        visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === projectId ? finalization.project : item),
        visualAnnotationSamples: [...finalization.samples, ...db.visualAnnotationSamples],
        auditLogs: finalization.auditLog ? [finalization.auditLog, ...db.auditLogs] : db.auditLogs
      };
      return finalization;
    },
    releaseVisualAnnotationProject: async (projectId, claim) => {
      db = { ...db, visualAnnotationProjects: db.visualAnnotationProjects.map((item) => {
        if (item.id !== projectId || item.activationClaimId !== claim.claimId) return item;
        const { activationClaimId, activationClaimedAt, activationLeaseExpiresAt, ...released } = item;
        return { ...released, status: "draft" };
      }) };
    },
    createId: (prefix) => `${prefix}_${++nextId}`,
    clock: () => new Date("2026-08-07T01:00:00.000Z")
  });

  await expectError(() => service.previewImport({ projectId: "project_1", metadataFile: { buffer: csvBuffer(input), originalname: "metadata.csv" }, actor: annotatorA }), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  db = {
    ...db,
    referenceAssets: db.referenceAssets.map((asset) => ({ ...asset, ownerUserId: "admin_2" }))
  };
  await expectError(() => service.activateSamples({
    projectId: "project_1",
    rows: csvRows.map((row) => ({ row, referenceAssetId: `reference_${row.sampleId}` })),
    actor: admin
  }), "READ_ONLY_ADMIN_ACCESS");
  assert.equal(db.visualAnnotationProjects[0].status, "draft", "a foreign-workspace activation must release its claim");
  assert.equal(db.visualAnnotationSamples.length, 0, "foreign-workspace assets must not become retained annotation samples");
  db = {
    ...db,
    referenceAssets: db.referenceAssets.map((asset) => ({ ...asset, ownerUserId: admin.id }))
  };
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: [{ row: input[0], referenceAssetId: "missing_asset" }], actor: admin }), "NOT_FOUND");
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: [{ row: { ...input[0], imageFileName: "unknown.png" }, referenceAssetId: `reference_${input[0].sampleId}` }], actor: admin }), "VISUAL_ANNOTATION_REFERENCE_ASSET_INVALID");
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: [{ row: input[0], referenceAssetId: `reference_${input[0].sampleId}` }, { row: input[0], referenceAssetId: `reference_${input[0].sampleId}` }], actor: admin }), "SAMPLE_ID_DUPLICATE");
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: rows(29).map((row) => ({ row, referenceAssetId: `reference_${row.sampleId}` })), actor: admin }), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: rows(30, 21).map((row) => ({ row, referenceAssetId: `reference_${row.sampleId}` })), actor: admin }), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
  await expectError(() => service.activateSamples({ projectId: "project_1", rows: rows(30, 15, 3).map((row) => ({ row, referenceAssetId: `reference_${row.sampleId}` })), actor: admin }), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");

  const activated = await service.activateSamples({
    projectId: "project_1",
    rows: csvRows.map((row) => ({ row, referenceAssetId: `reference_${row.sampleId}`, contextFlags: { imported: true } })),
    actor: admin
  });
  assert.equal(activated.samples.length, 30);
  assert.equal(activated.project.preparedManifest.payload.assignments.listing_001, "discovery");
  assert.equal(activated.project.preparedManifest.payload.assignments.listing_002, "validation");
  assert.equal(activated.project.preparedManifest.payload.assignments.listing_003, "golden");
  assert.equal(Object.hasOwn(activated.project, "activationClaimId"), false);
  assert.equal(Object.hasOwn(activated.project, "activationClaimedAt"), false);
  assert.equal(Object.hasOwn(activated.project, "activationLeaseExpiresAt"), false);
  assert.equal(Object.hasOwn(activated.project.preparedManifest.payload.samples[0], "suiteId"), false, "blank suite IDs must not enter the signed payload");
  assert.deepEqual(await service.resolveSampleObject({ projectId: "project_1", sampleId: activated.samples[0].id, actor: annotatorA }), { objectKey: "private/reference/sample_001.png" });

  console.log(JSON.stringify({ ok: true, csvRows: csvRows.length, xlsxRows: xlsxRows.length, samples: activated.samples.length }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
