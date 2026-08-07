const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { createArtifactAuthorityFromEnv } = require("../visualOntology/artifactAuthority");
const {
  validateAnnotationAgreementArtifact,
  validateAnnotationBatchArtifact,
  validateResolvedAnnotationBatchArtifact
} = require("../visualOntology/annotationSchema");
const { validatePreparedManifestArtifact } = require("../visualOntology/sampleManifest");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

const commands = [
  "verify:visual-annotation-project",
  "verify:visual-annotation-import",
  "verify:visual-annotation-prefill",
  "verify:visual-annotation-drafts",
  "verify:visual-annotation-adjudication",
  "verify:visual-annotation-http",
  "verify:visual-annotation-ui",
  "verify:visual-annotation-admin-ui",
  "verify:visual-annotation-interaction",
  "verify:visual-annotation-metrics",
  "verify:visual-annotation-postgres-concurrency"
];

const REQUIRED_COLUMNS = [
  "sampleId", "imageFileName", "listingId", "productFamilyId", "category", "slot",
  "suiteId", "sourceType", "source", "capturedAt", "rightsStatus", "rightsReviewedBy",
  "rightsReviewedAt", "evidenceLevel", "perceptualHash"
];

function runFocusedVerifiers() {
  return commands.map((command) => {
    const executable = process.platform === "win32" ? (process.env.ComSpec || "cmd.exe") : "npm";
    const args = process.platform === "win32"
      ? ["/d", "/s", "/c", "npm.cmd", "run", "--silent", command]
      : ["run", "--silent", command];
    const result = spawnSync(executable, args, {
      cwd: path.join(__dirname, "..", ".."),
      encoding: "utf8",
      env: process.env
    });
    assert.equal(result.error, undefined, `${command} must start`);
    assert.equal(result.status, 0, `${command} failed:\n${result.stdout}\n${result.stderr}`);
    assert.equal(result.stderr, "", `${command} wrote stderr:\n${result.stderr}`);
    return command;
  });
}

function jsonOptions(method, body, cookie) {
  return {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body)
  };
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.clone().json().catch(() => null);
  return { response, payload };
}

function cookieFrom(result) {
  return result.response.headers.get("set-cookie")?.split(";")[0] || "";
}

function metadataRows() {
  const categories = ["cosmetics", "home", "electronics", "apparel"];
  return Array.from({ length: 30 }, (_, index) => ({
    sampleId: `workbench_sample_${String(index + 1).padStart(3, "0")}`,
    imageFileName: `workbench_sample_${String(index + 1).padStart(3, "0")}.png`,
    listingId: `workbench_listing_${String((index % 15) + 1).padStart(3, "0")}`,
    productFamilyId: `workbench_family_${String((index % 15) + 1).padStart(3, "0")}`,
    category: categories[index % categories.length],
    slot: index % 2 ? "product_detail" : "hero",
    suiteId: index % 2 ? `workbench_suite_${String(Math.floor(index / 2) + 1).padStart(3, "0")}` : "",
    sourceType: "internal_catalog",
    source: `catalog://visual-workbench/${index + 1}`,
    capturedAt: "2026-08-07T00:00:00.000Z",
    rightsStatus: "owned",
    rightsReviewedBy: "workbench_rights_reviewer",
    rightsReviewedAt: "2026-08-07T00:00:00.000Z",
    evidenceLevel: "own_product",
    perceptualHash: crypto.createHash("sha256").update(`workbench-perceptual-${index + 1}`).digest("hex").slice(0, 16)
  }));
}

function csvBuffer(rows) {
  return Buffer.from([
    REQUIRED_COLUMNS.join(","),
    ...rows.map((row) => REQUIRED_COLUMNS.map((column) => row[column]).join(","))
  ].join("\n"));
}

async function imageBuffer(index) {
  return sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: (index * 47) % 256, g: (index * 83) % 256, b: (index * 131) % 256, alpha: 1 }
    }
  }).png().toBuffer();
}

function differentValue(field, current) {
  if (field.dataType === "number") return Number(current || 0) + 1;
  if (field.dataType === "array") {
    const allowed = field.allowedValues || [];
    const existing = Array.isArray(current) ? current : [];
    const alternative = allowed.find((item) => !existing.includes(item));
    return alternative ? [alternative] : [allowed[0] || "observed"];
  }
  if (field.allowedValues?.length) return field.allowedValues.find((item) => item !== current) || field.allowedValues[0];
  return `${current || "observed"} changed`;
}

async function runHttpScenario() {
  require("../config/env");
  const testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_visual_annotation_workbench");
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "postgres";
  assert.equal(process.env.STORAGE_DRIVER, "postgres", "the readiness HTTP scenario must exercise PostgreSQL storage");
  process.env.DATABASE_URL = testDatabase.connectionString;
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-visual-annotation-workbench-"));
  process.env.OBJECT_STORAGE_DRIVER = "local";
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "visual-annotation-workbench-session";
  process.env.DEFAULT_ADMIN_EMAIL = "visual-workbench-admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "VisualWorkbenchAdmin-2026!";
  process.env.DEFAULT_ADMIN_NAME = "Visual Workbench Admin";
  assert.ok(process.env.VISUAL_PILOT_APPROVAL_KEY_ID, "VISUAL_PILOT_APPROVAL_KEY_ID is required");
  assert.ok(process.env.VISUAL_PILOT_APPROVAL_SECRET, "VISUAL_PILOT_APPROVAL_SECRET is required");
  process.env.AI_PROVIDER = "mock";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  process.env.COPY_AGENT_PROVIDER = "mock";
  process.env.FIDELITY_PROVIDER = "mock";

  let providerCalls = 0;
  let allowedAppOrigin = "";
  const originalFetch = global.fetch;
  const restorers = [];
  global.fetch = (input, options) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (allowedAppOrigin && target.origin === allowedAppOrigin) return originalFetch(input, options);
    providerCalls += 1;
    return Promise.reject(new Error(`Blocked outbound provider request: ${target.origin}`));
  };
  for (const [modulePath, methodNames] of [
    ["../providers/generationProvider", ["generate"]],
    ["../providers/fidelityProvider", ["verifyPrecisionFidelity", "verifyProductFidelity", "verifyWithConfig", "verifyWithOpenAICompatible"]],
    ["../providers/backgroundRemovalProvider", ["checkAvailability", "removeBackground"]],
    ["../agents/promptVisualAnalyzer", ["analyzeProduct", "analyzeStyle"]],
    ["../agents/temuPromptAgent", ["planSlots"]],
    ["../agents/promptCopyAgent", ["suggestCopies"]],
    ["../providers/openaiCompatibleProvider", ["downloadGeneratedImage", "generateWithConfig"]],
    ["../agents/openaiCompatibleTemuPromptAgent", ["planSlots", "planSlotsWithConfig", "selectPromptFetch"]],
    ["../providers/providerTransport", ["assertLocalProxyAvailable"]]
  ]) {
    const provider = require(modulePath);
    for (const methodName of methodNames) {
      const original = provider[methodName];
      if (typeof original !== "function") continue;
      provider[methodName] = () => {
        providerCalls += 1;
        throw new Error(`Blocked provider method: ${modulePath}.${methodName}`);
      };
      restorers.push(() => { provider[methodName] = original; });
    }
  }

  require("../config/validateRuntimeConfig").assertRuntimeConfig = () => ({ warnings: [] });
  const { app, ready } = require("../index");
  const { readDatabase } = require("../repositories/storageRepository");
  const postgresRepository = require("../repositories/postgresRepository");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  allowedAppOrigin = baseUrl;
  const originalConsoleError = console.error;
  console.error = (...args) => {
    if (args[0] === "API error" && Number(args[1]?.status) < 500) return;
    originalConsoleError(...args);
  };

  try {
    const adminLogin = await request(baseUrl, "/api/auth/login", jsonOptions("POST", {
      email: process.env.DEFAULT_ADMIN_EMAIL,
      password: process.env.DEFAULT_ADMIN_PASSWORD
    }));
    assert.equal(adminLogin.response.status, 200);
    const adminCookie = cookieFrom(adminLogin);

    async function createUser(name, email, role) {
      const password = "VisualWorkbenchUser-2026!";
      const created = await request(baseUrl, "/api/auth/users", jsonOptions("POST", { name, email, password, role }, adminCookie));
      assert.equal(created.response.status, 201);
      const login = await request(baseUrl, "/api/auth/login", jsonOptions("POST", { email, password }));
      assert.equal(login.response.status, 200);
      return { user: created.payload.data.user, cookie: cookieFrom(login) };
    }

    const annotatorA = await createUser("Workbench Annotator A", "visual-workbench-a@example.com", "operator");
    const annotatorB = await createUser("Workbench Annotator B", "visual-workbench-b@example.com", "designer");
    const adjudicator = await createUser("Workbench Adjudicator", "visual-workbench-j@example.com", "reviewer");
    const created = await request(baseUrl, "/api/visual-annotations/projects", jsonOptions("POST", {
      name: "Workbench readiness project",
      annotatorAId: annotatorA.user.id,
      annotatorBId: annotatorB.user.id,
      adjudicatorId: adjudicator.user.id
    }, adminCookie));
    assert.equal(created.response.status, 201);
    const projectId = created.payload.data.project.id;

    const rows = metadataRows();
    assert.equal(new Set(rows.map((row) => row.category)).size, 4);
    const metadataForm = new FormData();
    metadataForm.append("metadata", new Blob([csvBuffer(rows)], { type: "text/csv" }), "metadata.csv");
    const preview = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/import-preview`, {
      method: "POST", headers: { Cookie: adminCookie }, body: metadataForm
    });
    assert.equal(preview.response.status, 200);
    assert.equal(preview.payload.data.rows.length, 30);

    const assets = [];
    for (let start = 0; start < rows.length; start += 8) {
      const form = new FormData();
      for (let index = start; index < Math.min(start + 8, rows.length); index += 1) {
        form.append("files", new Blob([await imageBuffer(index + 1)], { type: "image/png" }), rows[index].imageFileName);
      }
      const uploaded = await request(baseUrl, "/api/reference-assets/upload", {
        method: "POST", headers: { Cookie: adminCookie }, body: form
      });
      assert.equal(uploaded.response.status, 201);
      assets.push(...uploaded.payload.data.assets);
    }

    const activation = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/samples/activate`, jsonOptions("POST", {
      rows: rows.map((row, index) => ({
        row,
        referenceAssetId: assets[index].id,
        contextFlags: { hasCopy: false, hasPerson: false, hasProps: false, isComparison: false, isSkuSeries: false }
      }))
    }, adminCookie));
    assert.equal(activation.response.status, 200);
    assert.equal(activation.payload.data.sampleCount, 30);

    const estimate = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/prefill/estimate`, jsonOptions("POST", { mode: "simulation" }, adminCookie));
    assert.equal(estimate.response.status, 200);
    assert.deepEqual({
      imageCount: estimate.payload.data.estimate.imageCount,
      assistedCount: estimate.payload.data.estimate.assistedCount,
      manualCount: estimate.payload.data.estimate.manualCount,
      estimatedCalls: estimate.payload.data.estimate.estimatedCalls,
      estimatedCostCny: estimate.payload.data.estimate.estimatedCostCny
    }, { imageCount: 30, assistedCount: 24, manualCount: 6, estimatedCalls: 24, estimatedCostCny: 0 });
    const approval = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/prefill/approve`, jsonOptions("POST", {
      estimateId: estimate.payload.data.estimate.id
    }, adminCookie));
    assert.equal(approval.response.status, 200);

    async function submitSide(participant, changeCount) {
      const queue = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/queue`, { headers: { Cookie: participant.cookie } });
      assert.equal(queue.response.status, 200);
      for (const [index, sample] of queue.payload.data.samples.entries()) {
        const detail = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/samples/${sample.id}`, { headers: { Cookie: participant.cookie } });
        assert.equal(detail.response.status, 200);
        const draft = detail.payload.data.draft;
        const values = draft.values.map((entry) => ({ ...entry }));
        if (index < changeCount) {
          const field = detail.payload.data.annotationInput.applicableFields.find((item) => item.fieldId === values[0].fieldId);
          values[0] = {
            ...values[0],
            state: "observed",
            value: differentValue(field, values[0].value),
            confidence: 1,
            evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }]
          };
        }
        const saved = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/samples/${sample.id}/draft`, jsonOptions("PATCH", {
          expectedRevision: draft.revision,
          openDescription: `Completed workbench sample ${index + 1}.`,
          values,
          confirmedFieldIds: values.map((entry) => entry.fieldId)
        }, participant.cookie));
        assert.equal(saved.response.status, 200);
        const submitted = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/samples/${sample.id}/submit`, jsonOptions("POST", {
          expectedRevision: saved.payload.data.draft.revision
        }, participant.cookie));
        assert.equal(submitted.response.status, 200);
      }
      return queue.payload.data.samples.length;
    }

    const samples = await submitSide(annotatorA, 0);
    assert.equal(await submitSide(annotatorB, 2), samples);
    const ownMetrics = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/metrics`, { headers: { Cookie: annotatorA.cookie } });
    assert.equal(ownMetrics.response.status, 200);
    assert.equal(Object.hasOwn(ownMetrics.payload.data.metrics, "abDisagreementRate"), false);

    const queue = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/adjudications`, { headers: { Cookie: adjudicator.cookie } });
    assert.equal(queue.response.status, 200);
    const disagreements = queue.payload.data.adjudications.length;
    assert.equal(disagreements, 2);
    const aggregateMetrics = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/metrics`, { headers: { Cookie: adjudicator.cookie } });
    assert.equal(aggregateMetrics.response.status, 200);
    assert.equal(aggregateMetrics.payload.data.metrics.abDisagreementRate.disagreements, disagreements);
    assert.equal(/assignmentMode|assignments/.test(JSON.stringify(aggregateMetrics.payload)), false);
    for (const item of queue.payload.data.adjudications) {
      const saved = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/adjudications/${item.id}`, jsonOptions("PATCH", {
        expectedRevision: item.revision,
        selection: "left",
        leftAnnotationDigest: item.leftAnnotationDigest,
        rightAnnotationDigest: item.rightAnnotationDigest
      }, adjudicator.cookie));
      assert.equal(saved.response.status, 200);
    }
    const resolution = await request(baseUrl, `/api/visual-annotations/projects/${projectId}/resolve`, jsonOptions("POST", {}, adjudicator.cookie));
    assert.equal(resolution.response.status, 200);

    const db = await readDatabase();
    const assignments = db.visualPrefillBatches.find((batch) => batch.projectId === projectId).assignments;
    const assisted = assignments.filter((assignment) => assignment.mode === "assisted").length;
    const manual = assignments.filter((assignment) => assignment.mode === "manual").length;
    const storedProject = db.visualAnnotationProjects.find((project) => project.id === projectId);
    const authority = createArtifactAuthorityFromEnv(process.env);
    validatePreparedManifestArtifact(storedProject.preparedManifest, authority);
    const leftArtifact = storedProject.annotationBatchArtifacts?.annotator_a;
    const rightArtifact = storedProject.annotationBatchArtifacts?.annotator_b;
    const leftBatch = validateAnnotationBatchArtifact(leftArtifact, storedProject.preparedManifest, authority);
    const rightBatch = validateAnnotationBatchArtifact(rightArtifact, storedProject.preparedManifest, authority);
    assert.notEqual(leftBatch.annotatorId, rightBatch.annotatorId, "the two authenticated batches must have distinct project annotators");
    assert.equal(leftBatch.records.length, samples);
    assert.equal(rightBatch.records.length, samples);
    const agreementInput = {
      preparedManifestArtifact: storedProject.preparedManifest,
      leftAnnotationArtifact: leftArtifact,
      rightAnnotationArtifact: rightArtifact
    };
    const verifiedAgreement = validateAnnotationAgreementArtifact(storedProject.annotationAgreementArtifact, agreementInput, authority);
    const expectedResolutionKeys = verifiedAgreement.comparison.summary.fieldDisagreements
      .map((item) => `${item.sampleId}\u0000${item.fieldId}`).sort();
    const actualResolutionKeys = verifiedAgreement.adjudication.resolutions
      .map((item) => `${item.sampleId}\u0000${item.fieldId}`).sort();
    assert.equal(verifiedAgreement.adjudication.status, "approved");
    assert.deepEqual(actualResolutionKeys, expectedResolutionKeys, "the signed agreement must resolve every authenticated disagreement exactly once");
    const resolvedInput = { ...agreementInput, agreementArtifact: storedProject.annotationAgreementArtifact };
    const verifiedResolved = validateResolvedAnnotationBatchArtifact(storedProject.resolvedAnnotationArtifact, resolvedInput, authority);
    const expectedParents = [
      storedProject.preparedManifest.payloadDigest,
      leftArtifact.payloadDigest,
      rightArtifact.payloadDigest,
      storedProject.annotationAgreementArtifact.payloadDigest
    ];
    assert.deepEqual(storedProject.resolvedAnnotationArtifact.parentDigests, expectedParents, "the resolved signature must authenticate the manifest, both batches, and agreement in order");
    assert.deepEqual(storedProject.resolvedAnnotationParentDigests, expectedParents);
    assert.deepEqual(verifiedResolved, storedProject.resolvedAnnotationArtifact.payload);
    const resolved = Boolean(resolution.payload.data.resolvedAnnotation.payloadDigest
      && storedProject.resolvedAnnotationArtifact.payloadDigest === resolution.payload.data.resolvedAnnotation.payloadDigest);
    const signaturesValid = true;
    const agreementComplete = actualResolutionKeys.length === expectedResolutionKeys.length;
    const lineageValid = true;
    assert.deepEqual({ samples, assisted, manual, providerCalls, disagreements, resolved, signedBatches: 2, agreementComplete, signaturesValid, lineageValid }, {
      samples: 30, assisted: 24, manual: 6, providerCalls: 0, disagreements: 2, resolved: true,
      signedBatches: 2, agreementComplete: true, signaturesValid: true, lineageValid: true
    });
    return { samples, assisted, manual, providerCalls, disagreements, resolved };
  } finally {
    console.error = originalConsoleError;
    global.fetch = originalFetch;
    restorers.reverse().forEach((restore) => restore());
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await postgresRepository.getPool().end();
    await testDatabase.cleanup();
    await fs.rm(process.env.STORAGE_DIR, { recursive: true, force: true });
  }
}

async function main() {
  assert.equal(commands.filter((command) => command === "verify:visual-annotation-postgres-concurrency").length, 1, "PostgreSQL annotation concurrency must run exactly once through the workbench aggregate");
  const executed = runFocusedVerifiers();
  assert.deepEqual(executed, commands, "each focused verifier executes exactly once in the declared order");
  const summary = await runHttpScenario();
  assert.deepEqual(Object.keys(summary).sort(), ["assisted", "disagreements", "manual", "providerCalls", "resolved", "samples"], "readiness output must preserve the exact six-key operator contract");
  console.log(JSON.stringify(summary));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
