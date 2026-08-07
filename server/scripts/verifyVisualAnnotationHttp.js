const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");

const REQUIRED_COLUMNS = [
  "sampleId", "imageFileName", "listingId", "productFamilyId", "category", "slot",
  "suiteId", "sourceType", "source", "capturedAt", "rightsStatus", "rightsReviewedBy",
  "rightsReviewedAt", "evidenceLevel", "perceptualHash"
];

function jsonOptions(method, body, cookie) {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {})
    },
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
  const categories = ["cosmetics", "home", "electronics", "apparel", "sports"];
  return Array.from({ length: 30 }, (_, index) => ({
    sampleId: `http_sample_${String(index + 1).padStart(3, "0")}`,
    imageFileName: `http_sample_${String(index + 1).padStart(3, "0")}.png`,
    listingId: `http_listing_${String((index % 15) + 1).padStart(3, "0")}`,
    productFamilyId: `http_family_${String((index % 15) + 1).padStart(3, "0")}`,
    category: categories[index % categories.length],
    slot: index % 2 ? "product_detail" : "hero",
    suiteId: index % 2 ? `http_suite_${String(Math.floor(index / 2) + 1).padStart(3, "0")}` : "",
    sourceType: "internal_catalog",
    source: `catalog://visual-http/${index + 1}`,
    capturedAt: "2026-08-07T00:00:00.000Z",
    rightsStatus: "owned",
    rightsReviewedBy: "visual_http_rights_reviewer",
    rightsReviewedAt: "2026-08-07T00:00:00.000Z",
    evidenceLevel: "own_product",
    perceptualHash: crypto.createHash("sha256").update(`visual-http-perceptual-${index + 1}`).digest("hex").slice(0, 16)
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
      background: {
        r: (index * 47) % 256,
        g: (index * 83) % 256,
        b: (index * 131) % 256,
        alpha: 1
      }
    }
  }).png().toBuffer();
}

function hasRestrictedAssignmentKey(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasRestrictedAssignmentKey);
  const restricted = new Set(["assignments", "assignmentMode", "prefillStatus", "mode"]);
  return Object.entries(value).some(([key, child]) => restricted.has(key) || hasRestrictedAssignmentKey(child));
}

function observedValue(field) {
  if (field.dataType === "number") {
    if (field.allowedValues.includes("positive_integer")) return 1;
    if (field.allowedValues.includes("nonnegative_integer")) return 0;
    return 0.5;
  }
  if (field.dataType === "array") return [field.allowedValues[0] || "observed"];
  return field.allowedValues[0] || "observed";
}

async function main() {
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-visual-annotation-http-"));
  process.env.OBJECT_STORAGE_DRIVER = "local";
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "visual-annotation-http-session-secret";
  process.env.DEFAULT_ADMIN_EMAIL = "visual-http-admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "VisualHttpAdmin-2026!";
  process.env.DEFAULT_ADMIN_NAME = "Visual HTTP Admin";
  process.env.VISUAL_PILOT_APPROVAL_KEY_ID = "visual-http-key";
  process.env.VISUAL_PILOT_APPROVAL_SECRET = "visual-http-signing-secret";
  process.env.AI_PROVIDER = "mock";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  process.env.COPY_AGENT_PROVIDER = "mock";
  process.env.FIDELITY_PROVIDER = "mock";

  let providerCalls = 0;
  const originalFetch = global.fetch;
  const providerRestorers = [];
  global.fetch = (input, options) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (["127.0.0.1", "localhost", "::1"].includes(target.hostname)) {
      return originalFetch(input, options);
    }
    providerCalls += 1;
    throw new Error(`Visual annotation HTTP verifier blocked outbound provider request: ${target.origin}`);
  };
  for (const [modulePath, methodNames] of [
    ["../providers/generationProvider", ["generate"]],
    ["../providers/fidelityProvider", ["verifyPrecisionFidelity", "verifyProductFidelity", "verifyWithConfig", "verifyWithOpenAICompatible"]],
    ["../providers/backgroundRemovalProvider", ["removeBackground"]],
    ["../agents/promptVisualAnalyzer", ["analyzeProduct", "analyzeStyle"]]
  ]) {
    const provider = require(modulePath);
    for (const methodName of methodNames) {
      const original = provider[methodName];
      if (typeof original !== "function") continue;
      provider[methodName] = () => {
        providerCalls += 1;
        throw new Error(`Visual annotation HTTP verifier blocked provider method: ${modulePath}.${methodName}`);
      };
      providerRestorers.push(() => { provider[methodName] = original; });
    }
  }

  require("../config/validateRuntimeConfig").assertRuntimeConfig = () => ({ warnings: [] });
  const { app, ready } = require("../index");
  const { readDatabase } = require("../repositories/storageRepository");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalConsoleError = console.error;
  console.error = (...args) => {
    if (args[0] === "API error" && Number(args[1]?.status) < 500) return;
    originalConsoleError(...args);
  };

  try {
    const anonymousRoutes = [
      ["GET", "/api/auth/users"],
      ["POST", "/api/visual-annotations/projects"],
      ["GET", "/api/visual-annotations/projects"],
      ["GET", "/api/visual-annotations/projects/project-id"],
      ["POST", "/api/visual-annotations/projects/project-id/import-preview"],
      ["POST", "/api/visual-annotations/projects/project-id/samples/activate"],
      ["POST", "/api/visual-annotations/projects/project-id/prefill/estimate"],
      ["POST", "/api/visual-annotations/projects/project-id/prefill/approve"],
      ["GET", "/api/visual-annotations/projects/project-id/queue"],
      ["GET", "/api/visual-annotations/projects/project-id/samples/sample-id"],
      ["GET", "/api/visual-annotations/projects/project-id/samples/sample-id/image"],
      ["PATCH", "/api/visual-annotations/projects/project-id/samples/sample-id/draft"],
      ["POST", "/api/visual-annotations/projects/project-id/samples/sample-id/submit"],
      ["POST", "/api/visual-annotations/projects/project-id/samples/sample-id/return"],
      ["GET", "/api/visual-annotations/projects/project-id/adjudications"],
      ["PATCH", "/api/visual-annotations/projects/project-id/adjudications/adjudication-id"],
      ["POST", "/api/visual-annotations/projects/project-id/resolve"]
    ];
    for (const [method, route] of anonymousRoutes) {
      const result = await request(baseUrl, route, jsonOptions(method, {}));
      assert.equal(result.response.status, 401, `${method} ${route} requires a login`);
    }

    const adminLogin = await request(baseUrl, "/api/auth/login", jsonOptions("POST", {
      email: process.env.DEFAULT_ADMIN_EMAIL,
      password: process.env.DEFAULT_ADMIN_PASSWORD
    }));
    assert.equal(adminLogin.response.status, 200, "default administrator logs in");
    const adminCookie = cookieFrom(adminLogin);

    async function createUserAndLogin(name, email, role) {
      const password = "VisualHttpUser-2026!";
      const created = await request(baseUrl, "/api/auth/users", jsonOptions("POST", {
        name, email, password, role
      }, adminCookie));
      assert.equal(created.response.status, 201, `administrator creates ${name}`);
      const login = await request(baseUrl, "/api/auth/login", jsonOptions("POST", { email, password }));
      assert.equal(login.response.status, 200, `${name} logs in`);
      return { user: created.payload.data.user, cookie: cookieFrom(login) };
    }

    const annotatorA = await createUserAndLogin("Annotator A", "visual-http-a@example.com", "operator");
    const annotatorB = await createUserAndLogin("Annotator B", "visual-http-b@example.com", "designer");
    const adjudicator = await createUserAndLogin("Adjudicator", "visual-http-adjudicator@example.com", "reviewer");
    const projectTwoA = await createUserAndLogin("Project Two A", "visual-http-2a@example.com", "operator");
    const projectTwoB = await createUserAndLogin("Project Two B", "visual-http-2b@example.com", "designer");
    const projectTwoAdjudicator = await createUserAndLogin("Project Two Adjudicator", "visual-http-2j@example.com", "reviewer");
    const outsider = await createUserAndLogin("Outsider", "visual-http-outsider@example.com", "operator");

    const wrongRoleUsers = await request(baseUrl, "/api/auth/users", {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(wrongRoleUsers.response.status, 403, "active-user listing is administrator-only");
    const users = await request(baseUrl, "/api/auth/users", { headers: { Cookie: adminCookie } });
    assert.equal(users.response.status, 200, "administrator lists active users");
    assert.ok(users.payload.data.users.length >= 8);
    users.payload.data.users.forEach((user) => {
      assert.deepEqual(Object.keys(user).sort(), ["email", "id", "name", "role", "status"]);
      assert.equal(user.status, "active");
    });

    async function createProject(name, participants) {
      return request(baseUrl, "/api/visual-annotations/projects", jsonOptions("POST", {
        name,
        annotatorAId: participants[0].user.id,
        annotatorBId: participants[1].user.id,
        adjudicatorId: participants[2].user.id
      }, adminCookie));
    }

    const forbiddenCreate = await request(baseUrl, "/api/visual-annotations/projects", jsonOptions("POST", {
      name: "Forbidden project",
      annotatorAId: annotatorA.user.id,
      annotatorBId: annotatorB.user.id,
      adjudicatorId: adjudicator.user.id
    }, annotatorA.cookie));
    assert.equal(forbiddenCreate.response.status, 403, "annotators cannot create projects");

    const firstProjectResult = await createProject("HTTP pilot one", [annotatorA, annotatorB, adjudicator]);
    const secondProjectResult = await createProject("HTTP pilot two", [projectTwoA, projectTwoB, projectTwoAdjudicator]);
    assert.equal(firstProjectResult.response.status, 201);
    assert.equal(secondProjectResult.response.status, 201);
    const project = firstProjectResult.payload.data.project;
    const secondProject = secondProjectResult.payload.data.project;

    const aProjects = await request(baseUrl, "/api/visual-annotations/projects", { headers: { Cookie: annotatorA.cookie } });
    assert.deepEqual(aProjects.payload.data.projects.map((item) => item.id), [project.id], "annotator lists only assigned projects");
    const crossProjectRead = await request(baseUrl, `/api/visual-annotations/projects/${secondProject.id}`, {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(crossProjectRead.response.status, 403, "project A participants cannot read project B");
    const projectRead = await request(baseUrl, `/api/visual-annotations/projects/${project.id}`, {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(projectRead.response.status, 200);
    assert.equal(Object.hasOwn(projectRead.payload.data.project, "preparedManifest"), false, "annotator project JSON excludes internal signed manifests");
    assert.equal(Object.hasOwn(projectRead.payload.data.project, "annotationBatchArtifacts"), false, "annotator project JSON excludes the other side's batch");

    const rows = metadataRows();
    const metadataForm = new FormData();
    metadataForm.append("metadata", new Blob([csvBuffer(rows)], { type: "text/csv" }), "metadata.csv");
    const forbiddenPreview = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/import-preview`, {
      method: "POST", headers: { Cookie: annotatorA.cookie }, body: metadataForm
    });
    assert.equal(forbiddenPreview.response.status, 403, "only administrators preview metadata");

    const imageMetadataForm = new FormData();
    imageMetadataForm.append("metadata", new Blob([await imageBuffer(0)], { type: "image/png" }), "metadata.png");
    const imageMetadata = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/import-preview`, {
      method: "POST", headers: { Cookie: adminCookie }, body: imageMetadataForm
    });
    assert.equal(imageMetadata.response.status, 400, "import-preview never accepts images");

    const duplicateMetadataForm = new FormData();
    duplicateMetadataForm.append("metadata", new Blob([csvBuffer(rows)], { type: "text/csv" }), "metadata.csv");
    duplicateMetadataForm.append("metadata", new Blob([csvBuffer(rows)], { type: "text/csv" }), "metadata-copy.csv");
    const duplicateMetadata = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/import-preview`, {
      method: "POST", headers: { Cookie: adminCookie }, body: duplicateMetadataForm
    });
    assert.equal(duplicateMetadata.response.status, 400, "import-preview accepts exactly one metadata file");

    const oversizedMetadataForm = new FormData();
    oversizedMetadataForm.append("metadata", new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: "text/csv" }), "metadata.csv");
    const oversizedMetadata = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/import-preview`, {
      method: "POST", headers: { Cookie: adminCookie }, body: oversizedMetadataForm
    });
    assert.equal(oversizedMetadata.response.status, 400, "import-preview enforces the 5 MB metadata limit");

    const previewForm = new FormData();
    previewForm.append("metadata", new Blob([csvBuffer(rows)], { type: "text/csv" }), "metadata.csv");
    const preview = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/import-preview`, {
      method: "POST", headers: { Cookie: adminCookie }, body: previewForm
    });
    assert.equal(preview.response.status, 200, "administrator previews CSV metadata");
    assert.deepEqual(preview.payload.data.rows, rows);

    const uploadedAssets = [];
    for (let start = 0; start < rows.length; start += 8) {
      const form = new FormData();
      for (let index = start; index < Math.min(start + 8, rows.length); index += 1) {
        form.append("files", new Blob([await imageBuffer(index + 1)], { type: "image/png" }), rows[index].imageFileName);
      }
      const uploaded = await request(baseUrl, "/api/reference-assets/upload", {
        method: "POST", headers: { Cookie: adminCookie }, body: form
      });
      assert.equal(uploaded.response.status, 201, "reference images upload through the existing endpoint in chunks of eight");
      uploadedAssets.push(...uploaded.payload.data.assets);
    }
    assert.equal(uploadedAssets.length, 30);
    assert.deepEqual(uploadedAssets.map((asset) => asset.fileName), rows.map((row) => row.imageFileName));

    const activationBody = {
      rows: rows.map((row, index) => ({
        row,
        referenceAssetId: uploadedAssets[index].id,
        contextFlags: { hasCopy: false, hasPerson: false, hasProps: false, isComparison: false, isSkuSeries: false }
      }))
    };
    const forbiddenActivation = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/activate`, jsonOptions("POST", activationBody, annotatorA.cookie));
    assert.equal(forbiddenActivation.response.status, 403, "only administrators activate samples");
    const activation = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/activate`, jsonOptions("POST", activationBody, adminCookie));
    assert.equal(activation.response.status, 200);
    assert.equal(activation.payload.data.sampleCount, 30);
    assert.equal(Object.hasOwn(activation.payload.data, "samples"), false, "activation response does not serialize internal sample records");

    const livePrefill = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/prefill/estimate`, jsonOptions("POST", { mode: "live" }, adminCookie));
    assert.equal(livePrefill.response.status, 400, "live prefill fails closed");
    assert.equal(livePrefill.payload.error.code, "VISUAL_ANNOTATION_LIVE_PREFILL_DISABLED");
    const forbiddenEstimate = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/prefill/estimate`, jsonOptions("POST", {}, annotatorA.cookie));
    assert.equal(forbiddenEstimate.response.status, 403, "annotators cannot estimate prefill");
    const estimate = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/prefill/estimate`, jsonOptions("POST", { mode: "simulation" }, adminCookie));
    assert.equal(estimate.response.status, 200);
    assert.deepEqual({
      imageCount: estimate.payload.data.estimate.imageCount,
      assistedCount: estimate.payload.data.estimate.assistedCount,
      manualCount: estimate.payload.data.estimate.manualCount,
      estimatedCostCny: estimate.payload.data.estimate.estimatedCostCny
    }, { imageCount: 30, assistedCount: 24, manualCount: 6, estimatedCostCny: 0 });
    const approval = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/prefill/approve`, jsonOptions("POST", {
      estimateId: estimate.payload.data.estimate.id
    }, adminCookie));
    assert.equal(approval.response.status, 200);

    const queue = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/queue`, {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.payload.data.samples.length, 30);
    assert.equal(hasRestrictedAssignmentKey(queue.payload), false, "annotator queue JSON excludes formal assignment mapping");
    const sampleId = queue.payload.data.samples[0].id;
    const outsiderQueue = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/queue`, {
      headers: { Cookie: outsider.cookie }
    });
    assert.equal(outsiderQueue.response.status, 403);

    const aSample = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}`, {
      headers: { Cookie: annotatorA.cookie }
    });
    const bSample = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}`, {
      headers: { Cookie: annotatorB.cookie }
    });
    assert.equal(aSample.response.status, 200);
    assert.equal(bSample.response.status, 200);
    assert.notEqual(aSample.payload.data.draft.id, bSample.payload.data.draft.id, "A and B receive independent draft records");
    assert.equal(hasRestrictedAssignmentKey(aSample.payload), false, "sample detail excludes formal assignment mapping");
    assert.equal(aSample.payload.data.annotationInput.imageUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/image`);
    const outsiderSample = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}`, {
      headers: { Cookie: outsider.cookie }
    });
    assert.equal(outsiderSample.response.status, 403);

    for (const cookie of [annotatorA.cookie, annotatorB.cookie, adjudicator.cookie]) {
      const image = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/image`, {
        headers: { Cookie: cookie }, redirect: "manual"
      });
      assert.equal(image.response.status, 302, "project participants receive a private image redirect");
      assert.equal(image.response.headers.get("cache-control"), "private, no-store");
      assert.equal(image.payload, null, "sample-image route never JSON-serializes storage identifiers");
      const signedImageUrl = new URL(image.response.headers.get("location"), baseUrl);
      const expiresAt = Number(signedImageUrl.searchParams.get("expires"));
      assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 300000, "local image URL expires within five minutes");
      assert.match(signedImageUrl.searchParams.get("signature") || "", /^[a-f0-9]{64}$/);
      const imageBytes = await fetch(signedImageUrl, {
        headers: { Cookie: cookie }
      });
      assert.equal(imageBytes.status, 200, "authorized participants can follow the redirect to image bytes");
      assert.equal(imageBytes.headers.get("cache-control"), "private, no-store");
      assert.equal(imageBytes.headers.get("content-type"), "image/png");
      const imageMetadata = await sharp(Buffer.from(await imageBytes.arrayBuffer())).metadata();
      assert.deepEqual({ width: imageMetadata.width, height: imageMetadata.height }, { width: 2, height: 2 });

      const tamperedImageUrl = new URL(signedImageUrl);
      tamperedImageUrl.searchParams.set("signature", "0".repeat(64));
      const tamperedImage = await fetch(tamperedImageUrl, { headers: { Cookie: cookie } });
      assert.equal(tamperedImage.status, 403, "tampered local image signatures are rejected");
    }
    const outsiderImage = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/image`, {
      headers: { Cookie: outsider.cookie }, redirect: "manual"
    });
    assert.equal(outsiderImage.response.status, 403, "outsiders cannot resolve project images");

    const changedValues = aSample.payload.data.draft.values.map((entry, index) => index === 0 ? {
      ...entry,
      state: "observed",
      value: observedValue(aSample.payload.data.annotationInput.applicableFields[0]),
      confidence: 1,
      evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }]
    } : entry);
    const saved = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/draft`, jsonOptions("PATCH", {
      expectedRevision: 0,
      openDescription: "A first immutable HTTP submission.",
      values: changedValues
    }, annotatorA.cookie));
    assert.equal(saved.response.status, 200);
    const stale = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/draft`, jsonOptions("PATCH", {
      expectedRevision: 0,
      openDescription: "Stale overwrite.",
      values: changedValues
    }, annotatorA.cookie));
    assert.equal(stale.response.status, 409, "stale draft writes are rejected");
    assert.equal(stale.payload.error.code, "VISUAL_ANNOTATION_DRAFT_STALE");

    const firstSubmission = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/submit`, jsonOptions("POST", {
      expectedRevision: saved.payload.data.draft.revision
    }, annotatorA.cookie));
    assert.equal(firstSubmission.response.status, 200);
    const forbiddenReturn = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/return`, jsonOptions("POST", {
      submissionId: firstSubmission.payload.data.submission.id,
      reason: "Forbidden annotator return"
    }, annotatorA.cookie));
    assert.equal(forbiddenReturn.response.status, 403, "only administrators return submissions for rework");
    const returned = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/return`, jsonOptions("POST", {
      submissionId: firstSubmission.payload.data.submission.id,
      reason: "Clarify the visible evidence."
    }, adminCookie));
    assert.equal(returned.response.status, 200);
    assert.equal(returned.payload.data.draft.version, 2);
    assert.equal(returned.payload.data.draft.returnedFromSubmissionId, firstSubmission.payload.data.submission.id);
    const afterReturnDb = await readDatabase();
    assert.ok(afterReturnDb.visualAnnotationSubmissions.some((item) => item.id === firstSubmission.payload.data.submission.id), "return-for-rework preserves immutable submission history");
    const resubmitted = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}/submit`, jsonOptions("POST", {
      expectedRevision: returned.payload.data.draft.revision
    }, annotatorA.cookie));
    assert.equal(resubmitted.response.status, 200);

    async function submitRemaining(cookie, side, skipFirst) {
      for (const [index, sample] of queue.payload.data.samples.entries()) {
        if (skipFirst && sample.id === sampleId) continue;
        const detail = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sample.id}`, {
          headers: { Cookie: cookie }
        });
        assert.equal(detail.response.status, 200, `${side} opens sample ${index + 1}`);
        const draft = detail.payload.data.draft;
        const save = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sample.id}/draft`, jsonOptions("PATCH", {
          expectedRevision: draft.revision,
          openDescription: `${side} completed sample ${index + 1}.`,
          values: draft.values
        }, cookie));
        assert.equal(save.response.status, 200, `${side} saves sample ${index + 1}`);
        const submit = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sample.id}/submit`, jsonOptions("POST", {
          expectedRevision: save.payload.data.draft.revision
        }, cookie));
        assert.equal(submit.response.status, 200, `${side} submits sample ${index + 1}`);
      }
    }

    await submitRemaining(annotatorA.cookie, "A", true);
    await submitRemaining(annotatorB.cookie, "B", false);
    const aAfterB = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/samples/${sampleId}`, {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(aAfterB.payload.data.draft.id, returned.payload.data.draft.id, "B submission cannot replace or expose A's current draft");

    const forbiddenAdjudications = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/adjudications`, {
      headers: { Cookie: annotatorA.cookie }
    });
    assert.equal(forbiddenAdjudications.response.status, 403);
    const adjudications = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/adjudications`, {
      headers: { Cookie: adjudicator.cookie }
    });
    assert.equal(adjudications.response.status, 200);
    assert.ok(adjudications.payload.data.adjudications.length >= 1, "different A/B values create an adjudication");
    for (const item of adjudications.payload.data.adjudications) {
      const resolution = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/adjudications/${item.id}`, jsonOptions("PATCH", {
        selection: "left",
        leftAnnotationDigest: item.leftAnnotationDigest,
        rightAnnotationDigest: item.rightAnnotationDigest
      }, adjudicator.cookie));
      assert.equal(resolution.response.status, 200, "adjudicator saves a digest-bound resolution");
    }
    const forbiddenResolve = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/resolve`, jsonOptions("POST", {}, annotatorA.cookie));
    assert.equal(forbiddenResolve.response.status, 403);
    const resolved = await request(baseUrl, `/api/visual-annotations/projects/${project.id}/resolve`, jsonOptions("POST", {}, adjudicator.cookie));
    assert.equal(resolved.response.status, 200);
    assert.ok(resolved.payload.data.resolvedAnnotation.payloadDigest);

    const disabledOutsider = await request(baseUrl, `/api/auth/users/${outsider.user.id}/status`, jsonOptions("PATCH", {
      status: "disabled"
    }, adminCookie));
    assert.equal(disabledOutsider.response.status, 200);
    const activeUsers = await request(baseUrl, "/api/auth/users", { headers: { Cookie: adminCookie } });
    assert.equal(activeUsers.response.status, 200);
    assert.equal(activeUsers.payload.data.users.some((user) => user.id === outsider.user.id), false, "active-user listing excludes disabled users");

    const indexSource = await fs.readFile(path.join(__dirname, "..", "index.js"), "utf8");
    assert.match(indexSource, /visualAnnotationState\.js/, "static allowlist registers visualAnnotationState.js before Task 7 creates it");
    assert.match(indexSource, /visualAnnotationWorkspace\.js/, "static allowlist registers visualAnnotationWorkspace.js before Task 7 creates it");

    assert.equal(providerCalls, 0, "visual annotation HTTP flow never invokes a provider or outbound provider transport");

    console.log(JSON.stringify({
      ok: true,
      roleMatrix: true,
      staleWrite: 409,
      providerCalls,
      samples: queue.payload.data.samples.length
    }, null, 2));
  } finally {
    console.error = originalConsoleError;
    global.fetch = originalFetch;
    providerRestorers.reverse().forEach((restore) => restore());
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
