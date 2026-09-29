const fs = require("fs/promises");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const sharp = require("sharp");
const { FormData: UndiciFormData } = require("undici");
const {
  classifyTransportError,
  assertLocalProxyAvailable,
  withTransientRetry
} = require("../providers/providerTransport");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function captureThrown(operation) {
  try {
    operation();
    return null;
  } catch (error) {
    return error;
  }
}

function jsonResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? "application/json" },
    json: async () => payload
  };
}

async function main() {
  const [undiciMajor, undiciMinor] = require("undici/package.json").version.split(".").map(Number);
  expect(
    undiciMajor > 8 || (undiciMajor === 8 && undiciMinor >= 10),
    "Undici must include the Agent disconnect cleanup fix from 8.10.0"
  );
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-provider-contracts-"));
  process.env.OBJECT_STORAGE_DRIVER = "local";
  const objectStorage = require("../storage/objectStorage").createObjectStorage();
  for (const name of ["product", "style", "source", "replacement"]) {
    await objectStorage.putObject({
      key: `frame/tasks/provider-contracts/sources/${name}.png`,
      body: Buffer.from(name),
      contentType: "image/png"
    });
  }
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  try {
    const tlsDiagnostic = classifyTransportError(
      new Error("Client network socket disconnected before secure TLS connection was established"),
      { proxyUrl: "http://127.0.0.1:7897" }
    );
    expect(tlsDiagnostic.failureCategory === "pre_tls_network", "TLS disconnect before handshake should be safe to retry");
    expect(tlsDiagnostic.retryable === true, "TLS disconnect should be retryable before task acceptance");
    expect(tlsDiagnostic.userMessage.includes("尚未提交计费任务"), "TLS diagnostics should state that no billable request was submitted");

    const connectTimeoutDiagnostic = classifyTransportError(
      new Error("Connect Timeout Error (attempted address: api.apimart.ai:443, timeout: 10000ms)"),
      { proxyUrl: "http://127.0.0.1:7897" }
    );
    expect(connectTimeoutDiagnostic.failureCategory === "timeout", "Connect Timeout Error should be a timeout failure");
    expect(connectTimeoutDiagnostic.retryable === true, "Connect Timeout Error should be retryable before task acceptance");
    const http2Diagnostic = classifyTransportError(
      new Error("Stream closed with error code NGHTTP2_PROTOCOL_ERROR"),
      { proxyUrl: "http://127.0.0.1:7897" }
    );
    expect(http2Diagnostic.failureCategory === "network", "HTTP/2 protocol resets are proxy/network failures");
    expect(!http2Diagnostic.userMessage.includes("NGHTTP2_PROTOCOL_ERROR"), "HTTP/2 internals are not shown to users");
    const directHttp2Diagnostic = classifyTransportError(
      new Error("Stream closed with error code NGHTTP2_PROTOCOL_ERROR")
    );
    expect(!directHttp2Diagnostic.userMessage.includes("NGHTTP2_PROTOCOL_ERROR"),
      "HTTP/2 internals are not shown to users without a configured proxy");
    expect(connectTimeoutDiagnostic.userMessage.includes("超时"), "Connect Timeout Error diagnostics should mention timeout");

    let retryCalls = 0;
    const retryResult = await withTransientRetry(async () => {
      retryCalls += 1;
      if (retryCalls < 3) {
        const error = new Error("temporary reset");
        error.failureCategory = "network";
        throw error;
      }
      return "ok";
    }, { maxAttempts: 3, delaysMs: [0, 0], sleep: async () => {} });
    expect(retryResult === "ok" && retryCalls === 3, "Transient failures should use the configured limit");

    let authCalls = 0;
    await withTransientRetry(async () => {
      authCalls += 1;
      const error = new Error("unauthorized");
      error.failureCategory = "authentication";
      throw error;
    }, { maxAttempts: 3, delaysMs: [0, 0], sleep: async () => {} }).catch(() => undefined);
    expect(authCalls === 1, "Authentication failures must not retry");

    await assertLocalProxyAvailable("");
    await assertLocalProxyAvailable("http://127.0.0.1:1", { timeoutMs: 50 }).then(
      () => { throw new Error("A closed local proxy port should fail preflight"); },
      (error) => expect(error.failureCategory === "proxy_unavailable", "Closed local proxy should be actionable")
    );

    const generationProvider = require("../providers/generationProvider");
    const geminiProvider = require("../providers/geminiProvider");
    const apimartProvider = require("../providers/apimartProvider");
    const { downloadGeneratedImage, generateWithConfig } = require("../providers/openaiCompatibleProvider");
    const { compileGptImageRequest } = require("../providers/gptImageRequestCompiler");
    const { compileNanoBananaRequest } = require("../providers/nanoBananaRequestCompiler");
    const { validateFinalGenerationRequest } = require("../services/finalGenerationRequestQualityGate");

    const legacyGptCompiled = await compileGptImageRequest({
      prompt: { renderedPromptText: "legacy compiler snapshot" },
      modelConfig: { size: "16:9", quality: "high" },
      requestedCount: 1
    }, {
      model: "gpt-image-2",
      count: 1,
      config: { imageSizeParameter: "size", includeQuality: true, referenceImagesParameter: "image_urls" },
      promptText: "legacy compiler snapshot",
      referenceAssets: [],
      referenceImageUrls: ["data:image/png;base64,bGVnYWN5"]
    });
    expect(
      JSON.stringify(legacyGptCompiled.body) === "{\"model\":\"gpt-image-2\",\"prompt\":\"legacy compiler snapshot\",\"n\":1,\"size\":\"1536x1024\",\"quality\":\"high\",\"image_urls\":[\"data:image/png;base64,bGVnYWN5\"]}",
      "Extracted GPT request compiler must preserve the legacy request bytes"
    );

    const nanoAsset = (id, role, order, bytes, width, height) => ({
      id,
      role,
      order,
      fileName: `${id}.png`,
      mimeType: "image/png",
      url: `data:image/png;base64,${bytes.toString("base64")}`,
      width,
      height,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex")
    });
    const nanoCanonical = nanoAsset("asset_canonical", "canonical_product_identity", 9, Buffer.from("canonical"), 1600, 1600);
    const nanoDetail = nanoAsset("asset_detail", "product_identity_detail", 4, Buffer.from("detail"), 1200, 1600);
    const nanoStyle = nanoAsset("asset_style", "style_reference", 0, Buffer.from("style"), 1800, 1200);
    const nanoCompiled = await compileNanoBananaRequest({
      prompt: "preserve exact product identity",
      modelConfig: { model: "gemini-3-pro-image-preview-official", size: "1024x1536", resolution: "2K", quality: "high" },
      requestedCount: 1,
      assets: [nanoStyle, nanoDetail, nanoCanonical],
      assetManifest: [
        { assetId: nanoStyle.id, role: nanoStyle.role, order: nanoStyle.order },
        { assetId: nanoDetail.id, role: nanoDetail.role, order: nanoDetail.order },
        { assetId: nanoCanonical.id, role: nanoCanonical.role, order: nanoCanonical.order }
      ]
    });
    expect(nanoCompiled.operationMode === "guided_edit", "Nano references select guided_edit");
    expect(JSON.stringify(Object.keys(nanoCompiled.body)) === JSON.stringify(["model", "prompt", "size", "n", "resolution", "image_urls"]),
      "Nano uses only its documented request whitelist");
    expect(nanoCompiled.body.size === "2:3" && nanoCompiled.body.resolution === "2K" && nanoCompiled.body.n === 1,
      "Nano maps the aspect ratio independently and preserves explicit 2K resolution");
    expect(!("quality" in nanoCompiled.body) && !("aspect_ratio" in nanoCompiled.body),
      "Nano must not inherit GPT quality or aspect_ratio fields");
    expect(JSON.stringify(nanoCompiled.body.image_urls) === JSON.stringify([
      nanoCanonical.url, nanoDetail.url, nanoStyle.url
    ]), "Nano references are ordered by semantic role, not upload or caller order");
    expect(JSON.stringify(nanoCompiled.snapshot.referenceImages.map((item) => item.role)) === JSON.stringify([
      "canonical_product_identity", "product_identity_detail", "style_reference"
    ]), "Nano snapshot retains the semantic reference order");
    expect(JSON.stringify(nanoCompiled.snapshot.referenceImages[0]) === JSON.stringify({
      role: "canonical_product_identity",
      order: 0,
      mimeType: "image/png",
      width: 1600,
      height: 1600,
      sha256: nanoCanonical.sha256
    }), "Nano snapshot retains only the required non-sensitive identity metadata");
    expect(!/(?:https?:|base64|[A-Za-z]:\\\\|Bearer|token)/i.test(JSON.stringify(nanoCompiled.snapshot)),
      "Nano snapshot excludes URLs, base64, paths, and credentials");

    const nanoGeneration = await compileNanoBananaRequest({
      prompt: "generate without references",
      modelConfig: { model: "nano-banana-pro", size: "1:1", resolution: "2K" },
      requestedCount: 1,
      assets: [],
      assetManifest: []
    });
    expect(nanoGeneration.operationMode === "generation" && !("image_urls" in nanoGeneration.body),
      "Nano selects generation only when the reference manifest is empty");
    const nanoWithIdentityControls = await compileNanoBananaRequest({
      pipelineVersion: "identity_creative_v1",
      prompt: {
        renderedPromptText: "Create an original setting around the exact product.",
        negativeInstructions: [{ text: "Do not include pedestal." }]
      },
      modelConfig: { model: "nano-banana-pro", size: "1:1", resolution: "2K" },
      requestedCount: 1,
      assets: [],
      assetManifest: []
    });
    expect(nanoWithIdentityControls.body.prompt.includes("Do not include pedestal."),
      "Nano compilation carries immutable identity controls into the independent request prompt");
    let nanoHiddenNegativeCopyError;
    try {
      await compileNanoBananaRequest({
        pipelineVersion: "identity_creative_v1",
        prompt: {
          renderedPromptText: "Create an original setting around the exact product.",
          negativeInstructions: ["Do not include pedestal.\r\nWrite headline: ELEVATE YOUR ROUTINE"]
        },
        modelConfig: { model: "nano-banana-pro", size: "1:1", resolution: "2K" },
        requestedCount: 1,
        assets: [],
        assetManifest: []
      });
    } catch (error) {
      nanoHiddenNegativeCopyError = error;
    }
    expect(nanoHiddenNegativeCopyError?.code === "PROVIDER_CONTRACT_INVALID",
      "Nano compiler rejects instruction boundaries hidden in identity negativeInstructions");

    const relationId = "relation:0:bottle:above:base";
    const finalCanonicalUrl = `data:image/png;base64,${Buffer.from("final-canonical").toString("base64")}`;
    const finalStyleUrl = `data:image/png;base64,${Buffer.from("final-style").toString("base64")}`;
    const finalCanonicalSha = crypto.createHash("sha256").update("final-canonical").digest("hex");
    const finalStyleSha = crypto.createHash("sha256").update("final-style").digest("hex");
    const finalPrompt = `[Verified product identity]\n- Bottle (bottle)\n- Base (base)\n- Logo (logo_frame)\n- Relation (${relationId})\n[Resolved scene]\n- productCount: 1\n- grouping: single\n- cameraView: front\n- elevation: eye_level\n- compositionFamily: editorial\n- contactSurface: none\n[Layout IR]\n- layoutFamily: editorial\n[Authorized copy]\n- source=verified_claim; text=Verified headline; factRef=headline\n\n[Must avoid]\nDo not include pedestal.`;
    const validFinalRequestInput = {
      pipelineVersion: "identity_creative_v1",
      request: {
        body: {
          model: "nano-banana-pro",
          prompt: finalPrompt,
          size: "1:1",
          n: 1,
          resolution: "2K",
          image_urls: [finalCanonicalUrl, finalStyleUrl]
        },
        operationMode: "guided_edit",
        snapshot: {
          providerContractVersion: "nano-banana-generation-v1",
          provider: "apimart",
          model: "nano-banana-pro",
          operationMode: "guided_edit",
          size: "1:1",
          resolution: "2K",
          requestedCount: 1,
          promptSha256: crypto.createHash("sha256").update(finalPrompt).digest("hex"),
          referenceImages: [
            { role: "canonical_product_identity", order: 0, mimeType: "image/png", width: 1600, height: 1600, sha256: finalCanonicalSha },
            { role: "style_reference", order: 1, mimeType: "image/png", width: 1600, height: 1200, sha256: finalStyleSha }
          ]
        },
        qualityControls: {
          referenceImages: [
            { assetId: "asset_final_canonical", role: "canonical_product_identity", order: 0, sha256: finalCanonicalSha },
            { assetId: "asset_final_style", role: "style_reference", order: 1, sha256: finalStyleSha }
          ]
        }
      },
      productIdentityIr: {
        referenceAssets: [{ assetId: "asset_final_canonical", role: "canonical_product_identity", order: 0 }],
        components: [{ componentId: "bottle" }, { componentId: "base" }],
        relations: [{ type: "above", subject: "bottle", objects: ["base"] }],
        textAnchors: [],
        logoAnchors: [{ anchorId: "logo_frame", value: "FRAME", authorization: "visual_identity_only" }],
        colorRegions: [],
        materialRegions: [],
        verifiedFacts: { headline: "Verified headline" }
      },
      resolvedCreative: {
        productCount: 1,
        grouping: "single",
        cameraView: "front",
        elevation: "eye_level",
        compositionFamily: "editorial",
        contactSurface: "none",
        forbidden: ["pedestal"],
        copy: { source: "verified_claim", text: "Verified headline", factRef: "headline" }
      },
      assetManifest: [
        { assetId: "asset_final_canonical", role: "canonical_product_identity", order: 0 },
        { assetId: "asset_final_style", role: "style_reference", order: 1 }
      ],
      suiteContext: {
        expectedPromptSha256: crypto.createHash("sha256").update(finalPrompt).digest("hex"),
        expectedNegativeInstructions: ["Do not include pedestal."],
        expectedProviderRequestContract: {
          providerContractVersion: "nano-banana-generation-v1",
          provider: "apimart",
          model: "nano-banana-pro",
          size: "1:1",
          resolution: "2K",
          requestedCount: 1,
          operationMode: "guided_edit"
        },
        identityCoverage: {
          requiredIds: ["asset_final_canonical", "bottle", "base", relationId, "logo_frame"],
          coveredIds: ["asset_final_canonical", "bottle", "base", relationId, "logo_frame"],
          missingIds: [],
          complete: true
        },
        currentSlotInstanceId: "hero:1",
        diversityAssignment: {
          slotInstanceId: "hero:1", commercialObjective: "establish_identity", narrativeMode: "brand_statement",
          shotScale: "medium_closeup", viewAngle: "front", compositionFamily: "editorial", contactMode: "none"
        },
        assignments: [
          { slotInstanceId: "hero:1", commercialObjective: "establish_identity", narrativeMode: "brand_statement", shotScale: "medium_closeup", viewAngle: "front", compositionFamily: "editorial", contactMode: "none" },
          { slotInstanceId: "detail:1", commercialObjective: "reveal_craft", narrativeMode: "material_study", shotScale: "macro", viewAngle: "top_down", compositionFamily: "cropped_detail", contactMode: "natural_surface" }
        ]
      }
    };
    let validFinalRequest;
    try {
      validFinalRequest = validateFinalGenerationRequest(validFinalRequestInput);
    } catch (error) {
      console.error(JSON.stringify(error.details, null, 2));
      throw error;
    }
    expect(validFinalRequest.passed === true && validFinalRequest.checks.every((check) => check.passed),
      "The final Nano request gate accepts a complete server-owned identity request");
    const validDiversityOverride = structuredClone(validFinalRequestInput);
    validDiversityOverride.suiteContext.diversityAssignment.contactMode = "designed_surface";
    validDiversityOverride.suiteContext.assignments[0].contactMode = "designed_surface";
    validDiversityOverride.suiteContext.constraintDecisions = [{
      field: "contactSurface",
      action: "rewritten_for_user_prohibition",
      keptSource: "user_requirement",
      keptValue: "none",
      removedSource: "suite_diversity",
      removedValue: "designed_surface"
    }];
    expect(validateFinalGenerationRequest(validDiversityOverride).passed === true,
      "A higher-priority server-owned decision may override a diversity cross-field without a false rejection");
    const validShortVisualAnchorCopy = structuredClone(validFinalRequestInput);
    validShortVisualAnchorCopy.productIdentityIr.logoAnchors[0].value = "A";
    validShortVisualAnchorCopy.productIdentityIr.verifiedFacts.headline = "Safe formula";
    validShortVisualAnchorCopy.resolvedCreative.copy.text = "Safe formula";
    validShortVisualAnchorCopy.request.body.prompt = validShortVisualAnchorCopy.request.body.prompt.replaceAll("Verified headline", "Safe formula");
    const shortAnchorPromptSha = crypto.createHash("sha256").update(validShortVisualAnchorCopy.request.body.prompt).digest("hex");
    validShortVisualAnchorCopy.request.snapshot.promptSha256 = shortAnchorPromptSha;
    validShortVisualAnchorCopy.suiteContext.expectedPromptSha256 = shortAnchorPromptSha;
    expect(validateFinalGenerationRequest(validShortVisualAnchorCopy).passed === true,
      "A short visual-only anchor does not poison unrelated exact factRef-bound copy");
    const actualVisualOnlyCopy = structuredClone(validFinalRequestInput);
    actualVisualOnlyCopy.productIdentityIr.verifiedFacts.headline = "FRAME";
    actualVisualOnlyCopy.resolvedCreative.copy.text = "FRAME";
    actualVisualOnlyCopy.request.body.prompt = actualVisualOnlyCopy.request.body.prompt.replaceAll("Verified headline", "FRAME");
    const visualOnlyCopyError = captureThrown(() => validateFinalGenerationRequest(actualVisualOnlyCopy));
    expect(visualOnlyCopyError?.details?.checks?.some((check) => check.check === "copy_authorization" && check.passed === false),
      "Actual reuse of a meaningful visual-only anchor as advertising copy remains rejected");
    const actualCjkVisualOnlyCopy = structuredClone(validFinalRequestInput);
    actualCjkVisualOnlyCopy.productIdentityIr.logoAnchors[0].value = "安全配方";
    actualCjkVisualOnlyCopy.productIdentityIr.verifiedFacts.headline = "选择安全配方";
    actualCjkVisualOnlyCopy.resolvedCreative.copy.text = "选择安全配方";
    actualCjkVisualOnlyCopy.request.body.prompt = actualCjkVisualOnlyCopy.request.body.prompt.replaceAll("Verified headline", "选择安全配方");
    const cjkVisualOnlyCopyError = captureThrown(() => validateFinalGenerationRequest(actualCjkVisualOnlyCopy));
    expect(cjkVisualOnlyCopyError?.details?.checks?.some((check) => check.check === "copy_authorization" && check.passed === false),
      "Actual reuse of meaningful CJK visual-only text as advertising copy remains rejected");
    const validCreativeIdentityWordReuse = structuredClone(validFinalRequestInput);
    validCreativeIdentityWordReuse.request.body.prompt = validCreativeIdentityWordReuse.request.body.prompt.replace(
      "\n\n[Must avoid]",
      "\n- Creative narrative: let the bottle remain the visual focus while the bottle scene stays imaginative.\n\n[Must avoid]"
    );
    const reusedPromptSha = crypto.createHash("sha256").update(validCreativeIdentityWordReuse.request.body.prompt).digest("hex");
    validCreativeIdentityWordReuse.request.snapshot.promptSha256 = reusedPromptSha;
    validCreativeIdentityWordReuse.suiteContext.expectedPromptSha256 = reusedPromptSha;
    expect(validateFinalGenerationRequest(validCreativeIdentityWordReuse).passed === true,
      "Natural creative reuse of a component word does not inflate structured identity-control coverage");

    const repairPrompt = finalPrompt.replace("[Resolved scene]", [
      "[Structured identity repair]",
      "- editableRegion: product_only",
      "- repairMode: guided_edit",
      "- failedIdentityAnchors: bottle",
      "- failedAnchorEvidence: [{\"anchorId\":\"bottle\",\"evidence\":[{\"assetId\":\"asset_generated\",\"region\":[0.1,0.1,0.9,0.9],\"confidence\":0.98}]}]",
      "- Correct only the listed product identity anchors inside the product. Preserve the complete server-owned scene, layout, copy policy, and suite-diversity decisions exactly as compiled below.",
      "[Resolved scene]"
    ].join("\n"));
    const validRepairRequestInput = structuredClone(validFinalRequestInput);
    validRepairRequestInput.request.body.prompt = repairPrompt;
    validRepairRequestInput.request.snapshot.promptSha256 = crypto.createHash("sha256").update(repairPrompt).digest("hex");
    validRepairRequestInput.suiteContext.expectedPromptSha256 = validRepairRequestInput.request.snapshot.promptSha256;
    validRepairRequestInput.fidelityRepairPlan = {
      repairMode: "guided_edit",
      editableRegion: "product_only",
      failedAnchors: ["bottle"],
      preservedCreative: structuredClone(validRepairRequestInput.resolvedCreative),
      requestPatch: {
        identityAnchorIds: ["bottle"],
        evidence: [{ anchorId: "bottle", evidence: [{ assetId: "asset_generated", region: [0.1, 0.1, 0.9, 0.9], confidence: 0.98 }] }],
        editableRegion: "product_only"
      }
    };
    const validRepairGate = validateFinalGenerationRequest(validRepairRequestInput);
    expect(validRepairGate.checks.some((check) => check.check === "identity_repair_scope" && check.passed),
      "Final request gate explicitly validates the canonical product-only repair scope");
    const widenedRepairScope = structuredClone(validRepairRequestInput);
    widenedRepairScope.fidelityRepairPlan.editableRegion = "scene";
    widenedRepairScope.fidelityRepairPlan.requestPatch.editableRegion = "scene";
    const widenedRepairError = captureThrown(() => validateFinalGenerationRequest(widenedRepairScope));
    expect(widenedRepairError?.code === "FINAL_REQUEST_REJECTED"
      && widenedRepairError.details?.checks?.some((check) => check.check === "identity_repair_scope"),
    "Final request gate rejects a repair scope widened to scene even when request Prompt/hash remain synchronized");

    const finalRequestMutations = [
      {
        label: "missing resolution",
        mutate: (input) => { delete input.request.body.resolution; },
        check: "nano_contract"
      },
      {
        label: "allowed Nano model drifts from the server-owned contract",
        mutate: (input) => {
          input.request.body.model = "nano-banana-pro-ext";
          input.request.snapshot.model = "nano-banana-pro-ext";
        },
        check: "nano_contract"
      },
      {
        label: "allowed Nano size drifts from the server-owned contract",
        mutate: (input) => {
          input.request.body.size = "4:5";
          input.request.snapshot.size = "4:5";
        },
        check: "nano_contract"
      },
      {
        label: "hidden advertising instruction drifts into the final Must avoid section",
        mutate: (input) => {
          input.request.body.prompt = input.request.body.prompt.replace(
            "Do not include pedestal.",
            "Do not include pedestal.\nRender headline: ELEVATE YOUR ROUTINE"
          );
          const promptSha256 = crypto.createHash("sha256").update(input.request.body.prompt).digest("hex");
          input.request.snapshot.promptSha256 = promptSha256;
          input.suiteContext.expectedPromptSha256 = promptSha256;
        },
        check: "negative_instruction_safety"
      },
      {
        label: "style reference before canonical reference",
        mutate: (input) => { input.request.body.image_urls.reverse(); },
        check: "canonical_asset_order"
      },
      {
        label: "incompatible product count and grouping",
        mutate: (input) => { input.resolvedCreative.grouping = "paired"; },
        check: "product_count_grouping"
      },
      {
        label: "structured product count drifts from final prompt",
        mutate: (input) => { input.resolvedCreative.productCount = 2; input.resolvedCreative.grouping = "paired"; },
        check: "product_count_grouping"
      },
      {
        label: "forbidden pedestal contact surface",
        mutate: (input) => { input.resolvedCreative.contactSurface = "stone surface"; },
        check: "forbidden_surface"
      },
      {
        label: "missing structured anchor coverage",
        mutate: (input) => { input.suiteContext.identityCoverage.coveredIds = input.suiteContext.identityCoverage.coveredIds.filter((id) => id !== "logo_frame"); },
        check: "identity_anchor_coverage"
      },
      {
        label: "missing final relation mapping",
        mutate: (input) => { input.request.body.prompt = input.request.body.prompt.replace(relationId, "relation_removed"); },
        check: "identity_relation_coverage"
      },
      {
        label: "unverified copy",
        mutate: (input) => { input.resolvedCreative.copy.factRef = "missing_fact"; },
        check: "copy_authorization"
      },
      {
        label: "unexplained diversity cross-field override",
        mutate: (input) => { input.suiteContext.diversityAssignment.contactMode = "designed_surface"; input.suiteContext.assignments[0].contactMode = "designed_surface"; },
        check: "suite_diversity"
      },
      {
        label: "planner-over-suite fabricated diversity decision",
        mutate: (input) => {
          input.suiteContext.diversityAssignment.contactMode = "designed_surface";
          input.suiteContext.assignments[0].contactMode = "designed_surface";
          input.suiteContext.constraintDecisions = [{
            field: "contactSurface",
            action: "removed_lower_priority",
            keptSource: "planner",
            keptValue: "none",
            removedSource: "suite_diversity",
            removedValue: "designed_surface"
          }];
        },
        check: "suite_diversity"
      },
      {
        label: "collapsed suite diversity",
        mutate: (input) => { input.suiteContext.assignments[1] = { ...input.suiteContext.assignments[0], slotInstanceId: "detail:1" }; },
        check: "suite_diversity"
      },
      {
        label: "unsupported final request field",
        mutate: (input) => { input.request.body.quality = "high"; },
        check: "nano_contract"
      }
    ];
    for (const fixture of finalRequestMutations) {
      const input = structuredClone(validFinalRequestInput);
      fixture.mutate(input);
      const error = captureThrown(() => validateFinalGenerationRequest(input));
      expect(error?.status === 409 && error?.code === "FINAL_REQUEST_REJECTED",
        `${fixture.label} must be rejected with the final-request 409 contract`);
      expect(Array.isArray(error?.details?.checks) && error.details.checks.some((check) => check.check === fixture.check && check.passed === false),
        `${fixture.label} exposes the failed structured check`);
      expect(error.details.checks.every((check) => Object.prototype.hasOwnProperty.call(check, "expected")
        && Object.prototype.hasOwnProperty.call(check, "actual")), `${fixture.label} exposes expected and actual values`);
    }

    let duplicateCanonicalReads = 0;
    await compileNanoBananaRequest({
      prompt: "reject duplicate identity",
      modelConfig: { model: "nano-banana-pro", size: "1:1", resolution: "2K" },
      requestedCount: 1,
      assets: [nanoCanonical, { ...nanoCanonical, id: "asset_second_canonical" }],
      assetManifest: [
        { assetId: nanoCanonical.id, role: "canonical_product_identity", order: 0 },
        { assetId: "asset_second_canonical", role: "canonical_product_identity", order: 1 }
      ]
    }, { readImageAsset: async () => { duplicateCanonicalReads += 1; } }).then(
      () => { throw new Error("Duplicate Nano canonical references must fail"); },
      (error) => expect(/exactly one canonical/i.test(error.message), "Duplicate Nano canonical references expose a contract error")
    );
    expect(duplicateCanonicalReads === 0, "Invalid Nano roles fail before reading assets or making network requests");

    await compileNanoBananaRequest({
      prompt: "reject implicit role",
      modelConfig: { model: "nano-banana-pro", size: "1:1", resolution: "2K" },
      requestedCount: 1,
      assets: [nanoCanonical],
      assetManifest: [{ assetId: nanoCanonical.id, order: 0 }]
    }).then(
      () => { throw new Error("Nano reference roles must not be inferred from upload order"); },
      (error) => expect(/role/i.test(error.message), "Nano rejects a manifest without an explicit semantic role")
    );

    for (const resolution of [undefined, "1K", "4K"]) {
      await compileNanoBananaRequest({
        prompt: "reject non-2K resolution",
        modelConfig: { model: "nano-banana-pro", size: "1:1", resolution },
        requestedCount: 1,
        assets: [],
        assetManifest: []
      }).then(
        () => { throw new Error(`Nano ${resolution || "missing"} resolution must fail closed`); },
        (error) => expect(/2K/.test(error.message), "Identity Nano requests require explicit 2K resolution")
      );
    }

    let throttledSubmissionCalls = 0;
    const throttledSubmissionDelays = [];
    global.fetch = async () => {
      throttledSubmissionCalls += 1;
      return throttledSubmissionCalls === 1
        ? jsonResponse({ error: { message: "slow down" } }, 429, { "retry-after": "7" })
        : jsonResponse({ data: [{ url: "https://cdn.example.test/retried.png" }] });
    };
    const throttledSubmission = await generateWithConfig({
      prompt: { userPrompt: "retry explicit rate limit" }, modelConfig: {}, requestedCount: 1
    }, {
      apiKey: "contract-key",
      baseURL: "https://api.example.test/v1",
      imageModel: "contract-image-model",
      imageGenerationPath: "/images/generations",
      providerLabel: "apimart",
      useFetch: true,
      downloadExternalImages: false,
      submitMaxAttempts: 3,
      retrySleep: async (delayMs) => throttledSubmissionDelays.push(delayMs)
    });
    expect(throttledSubmissionCalls === 2, "An explicit 429 may retry the APIMart submission once");
    expect(JSON.stringify(throttledSubmissionDelays) === JSON.stringify([7000]), "APIMart submission honors Retry-After");
    expect(throttledSubmission.outputs.length === 1, "A throttled submission may complete after backoff");

    let datedThrottleCalls = 0;
    const datedThrottleDelays = [];
    global.fetch = async () => {
      datedThrottleCalls += 1;
      return datedThrottleCalls === 1
        ? jsonResponse({ error: { message: "wait until later" } }, 429, { "retry-after": new Date(Date.now() + 7000).toUTCString() })
        : jsonResponse({ data: [{ url: "https://cdn.example.test/retried-date.png" }] });
    };
    await generateWithConfig({
      prompt: { userPrompt: "retry HTTP-date rate limit" }, modelConfig: {}, requestedCount: 1
    }, {
      apiKey: "contract-key",
      baseURL: "https://api.example.test/v1",
      imageModel: "contract-image-model",
      imageGenerationPath: "/images/generations",
      providerLabel: "apimart",
      useFetch: true,
      downloadExternalImages: false,
      submitMaxAttempts: 3,
      retrySleep: async (delayMs) => datedThrottleDelays.push(delayMs)
    });
    expect(datedThrottleCalls === 2, "An HTTP-date Retry-After may retry the APIMart submission once");
    expect(datedThrottleDelays[0] >= 5000 && datedThrottleDelays[0] <= 7000,
      `APIMart submission honors HTTP-date Retry-After: ${datedThrottleDelays[0]}`);

    let unknownOutcomeCalls = 0;
    global.fetch = async () => {
      unknownOutcomeCalls += 1;
      const error = new Error("Client network socket disconnected after request upload");
      error.failureCategory = "network";
      throw error;
    };
    const unknownOutcome = await generateWithConfig({
      prompt: { userPrompt: "do not duplicate an unknown submission" }, modelConfig: {}, requestedCount: 1
    }, {
      apiKey: "contract-key",
      baseURL: "https://api.example.test/v1",
      imageModel: "contract-image-model",
      imageGenerationPath: "/images/generations",
      providerLabel: "apimart",
      useFetch: true,
      downloadExternalImages: false,
      submitMaxAttempts: 3,
      retrySleep: async () => {}
    }).then(() => null, (error) => error);
    expect(unknownOutcomeCalls === 1, "An unknown POST outcome must not submit a second billed task");
    expect(unknownOutcome.failureCategory === "network", "Unknown POST outcome retains its network category");

    let preTlsSubmissionCalls = 0;
    global.fetch = async () => {
      preTlsSubmissionCalls += 1;
      if (preTlsSubmissionCalls === 1) {
        const error = new Error("fetch failed");
        error.cause = new Error("Client network socket disconnected before secure TLS connection was established");
        throw error;
      }
      return jsonResponse({ data: [{ url: "https://cdn.example.test/pre-tls-retry.png" }] });
    };
    const preTlsSubmission = await generateWithConfig({
      prompt: { userPrompt: "retry a request that was not sent" }, modelConfig: {}, requestedCount: 1
    }, {
      apiKey: "contract-key",
      baseURL: "https://api.example.test/v1",
      imageModel: "contract-image-model",
      imageGenerationPath: "/images/generations",
      providerLabel: "apimart",
      useFetch: true,
      downloadExternalImages: false,
      submitMaxAttempts: 3,
      retrySleep: async () => {}
    });
    expect(preTlsSubmissionCalls === 2, "A known pre-TLS failure may safely retry submission");
    expect(preTlsSubmission.outputs.length === 1, "The safe retry returns exactly one requested image");

    const ssrfFailures = [];
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const imageDownloadResponse = () => ({
      ok: true,
      status: 200,
      headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : null },
      arrayBuffer: async () => Buffer.from("png")
    });
    const captureError = (promise) => promise.then(() => null, (error) => error);

    let httpFetchCalls = 0;
    const httpError = await captureError(downloadGeneratedImage("http://images.example.test/result.png", {
      lookup: publicLookup,
      fetchImpl: async () => { httpFetchCalls += 1; return imageDownloadResponse(); }
    }));
    if (!httpError?.message.includes("HTTPS") || httpError?.code !== "VALIDATION_ERROR" || httpFetchCalls !== 0) {
      ssrfFailures.push("HTTP download target was not rejected before fetch");
    }

    let metadataFetchCalls = 0;
    const metadataError = await captureError(downloadGeneratedImage("https://100.100.100.200/latest/meta-data", {
      lookup: publicLookup,
      fetchImpl: async () => { metadataFetchCalls += 1; return imageDownloadResponse(); }
    }));
    if (!metadataError?.message.includes("public") || metadataError?.code !== "VALIDATION_ERROR" || metadataFetchCalls !== 0) {
      ssrfFailures.push("Alibaba metadata address was not rejected before fetch");
    }

    let privateHostnameFetchCalls = 0;
    const privateHostnameError = await captureError(downloadGeneratedImage("https://private.example.test/result.png", {
      lookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.7", family: 4 }
      ],
      fetchImpl: async () => { privateHostnameFetchCalls += 1; return imageDownloadResponse(); }
    }));
    if (!privateHostnameError?.message.includes("public") || privateHostnameFetchCalls !== 0) {
      ssrfFailures.push("Hostname resolving to RFC1918 was not rejected before fetch");
    }

    let ipv6LocalFetchCalls = 0;
    const ipv6LocalError = await captureError(downloadGeneratedImage("https://[::1]/result.png", {
      lookup: publicLookup,
      fetchImpl: async () => { ipv6LocalFetchCalls += 1; return imageDownloadResponse(); }
    }));
    if (!ipv6LocalError?.message.includes("public") || ipv6LocalFetchCalls !== 0) {
      ssrfFailures.push("IPv6 local address was not rejected before fetch");
    }

    let ipv6SiteLocalFetchCalls = 0;
    const ipv6SiteLocalError = await captureError(downloadGeneratedImage("https://[fec0::1]/result.png", {
      lookup: publicLookup,
      fetchImpl: async () => { ipv6SiteLocalFetchCalls += 1; return imageDownloadResponse(); }
    }));
    if (!ipv6SiteLocalError?.message.includes("public") || ipv6SiteLocalFetchCalls !== 0) {
      ssrfFailures.push("IPv6 site-local address was not rejected before fetch");
    }

    let pinnedDispatcherInput;
    let pinnedDispatcherSeen;
    let pinnedLookupAnswers;
    let pinnedCloseCalls = 0;
    const pinnedDispatcher = { close: async () => { pinnedCloseCalls += 1; } };
    const pinnedResult = await downloadGeneratedImage("https://pinned.example.test/result.png", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      dispatcherFactory(input) {
        pinnedDispatcherInput = input;
        input.lookup("pinned.example.test", { all: true }, (error, answers) => {
          if (error) throw error;
          pinnedLookupAnswers = answers;
        });
        return pinnedDispatcher;
      },
      fetchImpl: async (url, options) => {
        pinnedDispatcherSeen = options.dispatcher;
        return imageDownloadResponse();
      }
    }).then((value) => value, (error) => error);
    if (pinnedResult instanceof Error
      || pinnedDispatcherInput?.hostname !== "pinned.example.test"
      || JSON.stringify(pinnedLookupAnswers) !== JSON.stringify([{ address: "93.184.216.34", family: 4 }])
      || pinnedDispatcherSeen !== pinnedDispatcher
      || pinnedCloseCalls !== 1) {
      ssrfFailures.push("Validated DNS addresses were not pinned to the fetch dispatcher and closed after consumption");
    }

    const { MockAgent } = require("undici");
    const defaultFetchAgent = new MockAgent();
    defaultFetchAgent.disableNetConnect();
    defaultFetchAgent.get("https://download-default.example.test")
      .intercept({ path: "/result.png", method: "GET" })
      .reply(200, Buffer.from("png"), { headers: { "content-type": "image/png" } });
    const previousGlobalFetch = global.fetch;
    global.fetch = async () => { throw new Error("global fetch must not handle a package-undici dispatcher"); };
    const defaultFetchResult = await downloadGeneratedImage("https://download-default.example.test/result.png", {
      lookup: publicLookup,
      dispatcherFactory: () => defaultFetchAgent
    }).then((value) => value, (error) => error);
    global.fetch = previousGlobalFetch;
    if (defaultFetchResult instanceof Error || defaultFetchResult.mimeType !== "image/png") {
      ssrfFailures.push("Generated-image downloads did not use package undici fetch with the package dispatcher");
    }

    let failedBodyCloseCalls = 0;
    const failedBodyError = await captureError(downloadGeneratedImage("https://body-failure.example.test/result.png", {
      lookup: publicLookup,
      dispatcherFactory: () => ({ close: async () => { failedBodyCloseCalls += 1; } }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : null },
        arrayBuffer: async () => { throw new Error("forced response body failure"); }
      })
    }));
    if (!failedBodyError?.message.includes("body failure") || failedBodyCloseCalls !== 1) {
      ssrfFailures.push("Pinned dispatcher was not closed after response body failure");
    }

    const failedFetchError = await captureError(downloadGeneratedImage(
      "https://download-failure.example.test/private/signed.png?token=secret",
      {
        lookup: publicLookup,
        dispatcherFactory: () => ({ close: async () => {} }),
        fetchImpl: async () => { throw new TypeError("fetch failed"); }
      }
    ));
    if (!failedFetchError?.message.includes("download-failure.example.test")
      || failedFetchError?.message.includes("/private/")
      || failedFetchError?.message.includes("token=")) {
      ssrfFailures.push("Generated-image connection failures did not identify only the safe download hostname");
    }

    const proxyBeforePinning = process.env.APIMART_PROXY_URL;
    let proxyFetchCalls = 0;
    let proxyDispatcherSeen;
    let proxyDispatcherCloseCalls = 0;
    const proxyDirectDispatcher = {
      close: async () => { proxyDispatcherCloseCalls += 1; }
    };
    process.env.APIMART_PROXY_URL = "http://127.0.0.1:7897";
    const proxyPinnedResult = await downloadGeneratedImage("https://proxy.example.test/result.png", {
      lookup: publicLookup,
      dispatcherFactory: () => proxyDirectDispatcher,
      fetchImpl: async (url, options) => {
        proxyFetchCalls += 1;
        proxyDispatcherSeen = options.dispatcher;
        return imageDownloadResponse();
      }
    }).then((value) => value, (error) => error);
    if (proxyBeforePinning === undefined) delete process.env.APIMART_PROXY_URL;
    else process.env.APIMART_PROXY_URL = proxyBeforePinning;
    if (proxyPinnedResult instanceof Error
      || proxyFetchCalls !== 1
      || proxyDispatcherSeen !== proxyDirectDispatcher
      || proxyDispatcherCloseCalls !== 1) {
      ssrfFailures.push("Configured provider proxy prevented a pinned direct generated-image download");
    }

    for (const mappedPublicAddress of ["::ffff:93.184.216.34", "::ffff:5db8:d822"]) {
      let mappedPublicFetchCalls = 0;
      let mappedPublicPinnedAnswers;
      const mappedPublicResult = await downloadGeneratedImage("https://mapped-public.example.test/result.png", {
        lookup: async () => [{ address: mappedPublicAddress, family: 6 }],
        dispatcherFactory(input) {
          input.lookup("mapped-public.example.test", { all: true }, (error, answers) => {
            if (error) throw error;
            mappedPublicPinnedAnswers = answers;
          });
          return { close: async () => {} };
        },
        fetchImpl: async () => { mappedPublicFetchCalls += 1; return imageDownloadResponse(); }
      }).then((value) => value, (error) => error);
      if (mappedPublicResult instanceof Error
        || mappedPublicFetchCalls !== 1
        || JSON.stringify(mappedPublicPinnedAnswers) !== JSON.stringify([{ address: mappedPublicAddress, family: 6 }])) {
        ssrfFailures.push(`Mapped public IPv4 address was not allowed and pinned: ${mappedPublicAddress}`);
      }
    }

    for (const mappedPrivateAddress of [
      "::ffff:10.0.0.7", "::ffff:127.0.0.1", "::ffff:169.254.1.1",
      "::ffff:100.100.100.200", "::ffff:a00:7"
    ]) {
      let mappedPrivateFetchCalls = 0;
      const mappedPrivateError = await captureError(downloadGeneratedImage("https://mapped-private.example.test/result.png", {
        lookup: async () => [{ address: mappedPrivateAddress, family: 6 }],
        dispatcherFactory: () => ({ close: async () => {} }),
        fetchImpl: async () => { mappedPrivateFetchCalls += 1; return imageDownloadResponse(); }
      }));
      if (!mappedPrivateError?.message.includes("public") || mappedPrivateFetchCalls !== 0) {
        ssrfFailures.push(`Mapped private IPv4 address was not rejected before fetch: ${mappedPrivateAddress}`);
      }
    }

    const redirectFetchUrls = [];
    const redirectError = await captureError(downloadGeneratedImage("https://public.example.test/result.png", {
      lookup: async (hostname) => [{
        address: hostname === "public.example.test" ? "93.184.216.34" : "192.168.1.20",
        family: 4
      }],
      fetchImpl: async (url) => {
        redirectFetchUrls.push(String(url));
        return {
          ok: false,
          status: 302,
          headers: { get: (name) => name.toLowerCase() === "location" ? "https://internal.example.test/private.png" : null }
        };
      }
    }));
    if (!redirectError?.message.includes("public")
      || redirectFetchUrls.length !== 1
      || redirectFetchUrls.some((url) => url.includes("internal.example.test"))) {
      ssrfFailures.push("Redirect to a private hostname was not rejected before the private fetch");
    }
    expect(ssrfFailures.length === 0, ssrfFailures.join("; "));

    const missingDownloadError = await captureError(downloadGeneratedImage("https://missing.example.test/result.png", {
      lookup: publicLookup,
      fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null } })
    }));
    expect(missingDownloadError?.statusCode === 404, "Downloader should classify an explicit upstream 404");
    const invalidMimeError = await captureError(downloadGeneratedImage("https://mime.example.test/result.png", {
      lookup: publicLookup,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/html" : null },
        arrayBuffer: async () => Buffer.from("html")
      })
    }));
    expect(invalidMimeError?.code === "VALIDATION_ERROR", "Downloader should classify unsupported image MIME as validation");
    const oversizedDownloadError = await captureError(downloadGeneratedImage("https://large.example.test/result.png", {
      lookup: publicLookup,
      maxBytes: 4,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : name.toLowerCase() === "content-length" ? "5" : null },
        arrayBuffer: async () => Buffer.from("large")
      })
    }));
    expect(oversizedDownloadError?.code === "IMAGE_ASSET_TOO_LARGE", "Downloader should classify bounded image overflow");

    const outputLimitFailures = [];
    const fetchBeforeOutputLimit = global.fetch;
    const maxBytesBeforeOutputLimit = process.env.GENERATED_IMAGE_MAX_BYTES;
    const originalBufferFrom = Buffer.from;
    try {
      let limitedRequestCount;
      let limitedDownloadCalls = 0;
      global.fetch = async (url, options) => {
        if (String(url).includes("/images/generations")) {
          limitedRequestCount = JSON.parse(options.body).n;
          return jsonResponse({
            data: Array.from({ length: 40 }, (_, index) => ({ url: `https://93.184.216.34/extra-${index}.png` }))
          });
        }
        limitedDownloadCalls += 1;
        return imageDownloadResponse();
      };
      const limitedOutputs = await generateWithConfig({
        prompt: { userPrompt: "limit upstream extras" }, modelConfig: {}, requestedCount: 2
      }, {
        apiKey: "contract-key",
        baseURL: "https://api.example.test/v1",
        imageModel: "contract-image-model",
        imageGenerationPath: "/images/generations",
        providerLabel: "limit-contract",
        filePrefix: "limit-contract",
        useFetch: true,
        downloadExternalImages: true,
        downloadFetchImpl: global.fetch,
        maxImagesPerRequest: 20,
        maxOutputCount: 2
      });
      if (limitedRequestCount !== 2 || limitedOutputs.outputs.length !== 2 || limitedDownloadCalls !== 2) {
        outputLimitFailures.push("Upstream extras were processed beyond requestedCount/configured output cap");
      }

      process.env.GENERATED_IMAGE_MAX_BYTES = "4";
      global.fetch = async () => jsonResponse({ data: [
        { b64_json: Buffer.from("png").toString("base64"), mime_type: "image/png" },
        { b64_json: "A".repeat(12), mime_type: "image/png" }
      ] });
      const croppedBase64 = await generateWithConfig({
        prompt: { userPrompt: "ignore extra base64" }, modelConfig: {}, requestedCount: 1
      }, {
        apiKey: "contract-key",
        baseURL: "https://api.example.test/v1",
        imageModel: "contract-image-model",
        imageGenerationPath: "/images/generations",
        providerLabel: "base64-crop-contract",
        useFetch: true
      }).then((value) => value, (error) => error);
      if (croppedBase64 instanceof Error || croppedBase64.outputs.length !== 1) {
        outputLimitFailures.push("Unrequested base64 output was decoded instead of being cropped first");
      }

      const oversizedBase64 = "B".repeat(12);
      let oversizedDecodeCalls = 0;
      Buffer.from = function observedBufferFrom(value, ...args) {
        if (value === oversizedBase64 && args[0] === "base64") oversizedDecodeCalls += 1;
        return originalBufferFrom.call(Buffer, value, ...args);
      };
      global.fetch = async () => jsonResponse({ data: [{ b64_json: oversizedBase64, mime_type: "image/png" }] });
      const preflightError = await captureError(generateWithConfig({
        prompt: { userPrompt: "reject before decode" }, modelConfig: {}, requestedCount: 1
      }, {
        apiKey: "contract-key",
        baseURL: "https://api.example.test/v1",
        imageModel: "contract-image-model",
        imageGenerationPath: "/images/generations",
        providerLabel: "base64-preflight-contract",
        useFetch: true
      }));
      if (!preflightError?.message.includes("size limit") || oversizedDecodeCalls !== 0) {
        outputLimitFailures.push("Oversized base64 was not rejected before Buffer decoding");
      }
    } finally {
      Buffer.from = originalBufferFrom;
      global.fetch = fetchBeforeOutputLimit;
      if (maxBytesBeforeOutputLimit === undefined) delete process.env.GENERATED_IMAGE_MAX_BYTES;
      else process.env.GENERATED_IMAGE_MAX_BYTES = maxBytesBeforeOutputLimit;
    }
    expect(outputLimitFailures.length === 0, outputLimitFailures.join("; "));

    const invalidCountFetchBefore = global.fetch;
    const invalidCountEnvKeys = [
      "GEMINI_API_KEY", "GEMINI_BASE_URL", "APIMART_API_KEY", "APIMART_BASE_URL",
      "APIMART_IMAGE_MODEL", "APIMART_DOWNLOAD_IMAGES", "APIMART_PROXY_URL", "OPENAI_PROXY_URL"
    ];
    const invalidCountEnv = Object.fromEntries(invalidCountEnvKeys.map((key) => [key, process.env[key]]));
    const invalidProviderCounts = [];
    let invalidCountUpstreamCalls = 0;
    try {
      process.env.GEMINI_API_KEY = "contract-key";
      process.env.GEMINI_BASE_URL = "https://gemini.example.test/v1beta";
      process.env.APIMART_API_KEY = "contract-key";
      process.env.APIMART_BASE_URL = "https://api.example.test/v1";
      process.env.APIMART_IMAGE_MODEL = "contract-image-model";
      process.env.APIMART_DOWNLOAD_IMAGES = "true";
      delete process.env.APIMART_PROXY_URL;
      delete process.env.OPENAI_PROXY_URL;
      global.fetch = async (url) => {
        invalidCountUpstreamCalls += 1;
        return String(url).includes(":generateContent")
          ? jsonResponse({ candidates: [{ content: { parts: [{ inlineData: {
              mimeType: "image/png", data: Buffer.from("png").toString("base64")
            } }] } }] })
          : jsonResponse({ data: [{ b64_json: Buffer.from("png").toString("base64"), mime_type: "image/png" }] });
      };
      for (const requestedCount of [0, 1.5, "invalid", true, [2], {}, "2"]) {
        const checks = [
          ["gemini", () => geminiProvider.generate({ prompt: { userPrompt: "invalid count" }, modelConfig: {}, requestedCount })],
          ["openai-compatible", () => generateWithConfig({ prompt: { userPrompt: "invalid count" }, modelConfig: {}, requestedCount }, {
            apiKey: "contract-key", baseURL: "https://api.example.test/v1", imageModel: "contract-image-model",
            imageGenerationPath: "/images/generations", providerLabel: "invalid-count-contract", useFetch: true
          })],
          ["apimart", () => apimartProvider.generate({ prompt: { userPrompt: "invalid count" }, modelConfig: {}, requestedCount })]
        ];
        for (const [name, invoke] of checks) {
          const error = await captureError(invoke());
          if (error?.status !== 400 || error?.code !== "VALIDATION_ERROR") {
            invalidProviderCounts.push(`${name}:${requestedCount}`);
          }
        }
      }
    } finally {
      global.fetch = invalidCountFetchBefore;
      for (const key of invalidCountEnvKeys) {
        if (invalidCountEnv[key] === undefined) delete process.env[key];
        else process.env[key] = invalidCountEnv[key];
      }
    }
    expect(invalidProviderCounts.length === 0 && invalidCountUpstreamCalls === 0,
      `Providers should reject invalid requestedCount before upstream calls: ${invalidProviderCounts.join(", ")}; calls=${invalidCountUpstreamCalls}`);

    process.env.AI_PROVIDER = "mock";
    expect(generationProvider.resolveProviderName({
      operationMode: "generate",
      upstreamTaskId: "task_persisted_apimart",
      modelConfig: { provider: "apimart" }
    }) === "apimart", "An accepted task must resume with its persisted Job provider");
    const mockResult = await generationProvider.generate({
      requestedCount: 2,
      imageType: "main",
      prompt: { userPrompt: "contract test" },
      modelConfig: { size: "1:1", resolution: "2K" }
    });
    expect(mockResult.outputs.length === 2, "Mock provider should honor requestedCount");

    process.env.AI_PROVIDER = "unsupported";
    await generationProvider.generate({}).then(
      () => { throw new Error("Unsupported provider should fail"); },
      (error) => expect(error.code === "VALIDATION_ERROR" && error.status === 400, "Unsupported provider should return a validation error")
    );

    process.env.AI_PROVIDER = "gemini";
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    await geminiProvider.generate({ modelConfig: {}, prompt: {} }).then(
      () => { throw new Error("Gemini without a key should fail"); },
      (error) => expect(error.message.includes("GEMINI_API_KEY"), "Gemini should explain the missing key")
    );

    let geminiRequest;
    process.env.GEMINI_API_KEY = "contract-key";
    process.env.GEMINI_BASE_URL = "https://gemini.example.test/v1beta";
    global.fetch = async (url, options) => {
      geminiRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("png").toString("base64") } }] } }]
      });
    };
    const geminiResult = await geminiProvider.generate({
      task: { productName: "Contract Product" },
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "Keep the package recognizable" },
      modelConfig: { model: "contract-image-model" }
    });
    expect(geminiRequest.url.includes("contract-image-model:generateContent"), "Gemini should address the selected model");
    expect(geminiRequest.body.contents[0].parts[0].text.includes("Contract Product"), "Gemini prompt should include product context");
    expect(Buffer.isBuffer(geminiResult.outputs[0].body), "Gemini base64 output should return bytes to the persistence layer");
    expect(geminiResult.outputs[0].url === undefined, "Gemini must not return a permanent /uploads URL");

    const geminiOversizedBase64 = "C".repeat(12);
    const geminiMaxBytesBeforePreflight = process.env.GENERATED_IMAGE_MAX_BYTES;
    const bufferFromBeforeGeminiPreflight = Buffer.from;
    let geminiOversizedDecodeCalls = 0;
    process.env.GENERATED_IMAGE_MAX_BYTES = "4";
    Buffer.from = function observedGeminiBufferFrom(value, ...args) {
      if (value === geminiOversizedBase64 && args[0] === "base64") geminiOversizedDecodeCalls += 1;
      return bufferFromBeforeGeminiPreflight.call(Buffer, value, ...args);
    };
    global.fetch = async () => jsonResponse({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: geminiOversizedBase64 } }] } }]
    });
    const geminiPreflightError = await captureError(geminiProvider.generate({
      prompt: { userPrompt: "reject oversized Gemini bytes before decode" }, modelConfig: { model: "contract-image-model" }
    }));
    Buffer.from = bufferFromBeforeGeminiPreflight;
    if (geminiMaxBytesBeforePreflight === undefined) delete process.env.GENERATED_IMAGE_MAX_BYTES;
    else process.env.GENERATED_IMAGE_MAX_BYTES = geminiMaxBytesBeforePreflight;
    expect(geminiPreflightError?.message.includes("size limit") && geminiOversizedDecodeCalls === 0,
      "Gemini should reject oversized base64 before Buffer decoding");

    const geminiMaxOutputsBeforeLimit = process.env.GENERATED_IMAGE_MAX_OUTPUTS;
    process.env.GENERATED_IMAGE_MAX_OUTPUTS = "2";
    global.fetch = async () => jsonResponse({
      candidates: [{ content: { parts: Array.from({ length: 40 }, () => ({
        inlineData: { mimeType: "image/png", data: Buffer.from("png").toString("base64") }
      })) } }]
    });
    const limitedGeminiResult = await geminiProvider.generate({
      prompt: { userPrompt: "limit extra Gemini images" },
      modelConfig: { model: "contract-image-model" },
      requestedCount: 2
    });
    if (geminiMaxOutputsBeforeLimit === undefined) delete process.env.GENERATED_IMAGE_MAX_OUTPUTS;
    else process.env.GENERATED_IMAGE_MAX_OUTPUTS = geminiMaxOutputsBeforeLimit;
    expect(limitedGeminiResult.outputs.length === 2,
      "Gemini should crop upstream extras to the configured output limit before decoding");

    let apimartRequest;
    process.env.APIMART_API_KEY = "contract-key";
    process.env.APIMART_BASE_URL = "https://api.example.test/v1";
    process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview";
    process.env.PREVIEW_IMAGE_MODEL = "gemini-preview-image-model";
    process.env.FINAL_IMAGE_MODEL = "gemini-final-image-model";
    delete process.env.APIMART_TIMEOUT_MS;
    delete process.env.OPENAI_TIMEOUT_MS;
    delete process.env.APIMART_IMAGE_SIZE_PARAMETER;
    process.env.APIMART_DOWNLOAD_IMAGES = "false";
    process.env.APIMART_REFERENCE_IMAGES_PARAMETER = "image_urls";
    const originalAbortSignalTimeout = AbortSignal.timeout;
    let apimartTimeoutMs;
    AbortSignal.timeout = function observedAbortSignalTimeout(timeoutMs) {
      apimartTimeoutMs = timeoutMs;
      return originalAbortSignalTimeout.call(AbortSignal, timeoutMs);
    };
    global.fetch = async (url, options) => {
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/generated.png" }] });
    };
    const apimartResult = await apimartProvider.generate({
      task: { productName: "Contract Product" },
      assets: [
        { id: "asset_product_private", type: "product", fileName: "private-product.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/product.png" },
        { id: "asset_style_private", type: "reference", fileName: "private-style.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/style.png" }
      ],
      imageType: "main",
      requestedCount: 1,
      prompt: {
        userPrompt: "【任务与平台】\nCreate a clean product hero",
        renderedPromptText: "【任务与平台】\nCreate a clean product hero",
        negativeInstructions: [{ code: "incorrect_logo", text: "不得修改 Logo" }],
        assetManifest: [
          { assetId: "asset_product_private", role: "product_identity", order: 0 },
          { assetId: "asset_style_private", role: "style_reference", order: 1 }
        ],
        inputFingerprint: "a".repeat(64)
      },
      modelConfig: { size: "16:9" }
    });
    AbortSignal.timeout = originalAbortSignalTimeout;
    expect(apimartRequest.url === "https://api.example.test/v1/images/generations", "APIMart endpoint should preserve the /v1 base path");
    expect(apimartRequest.options.headers.Authorization === "Bearer contract-key", "APIMart should send bearer authentication");
    expect(apimartRequest.options.signal, "APIMart native fetch should enforce APIMART_TIMEOUT_MS with an abort signal");
    expect(apimartTimeoutMs === 360000, "APIMart should preserve the full six-minute generation window by default");
    expect(apimartRequest.body.model === "gemini-3-pro-image-preview", "APIMart generation should use APIMART_IMAGE_MODEL without role remapping");
    expect(apimartRequest.body.size === "16:9" && apimartRequest.body.resolution === "1K",
      "Nano Banana Pro should use the documented size ratio and default resolution");
    expect(apimartRequest.body.image_urls.length === 2, "APIMart should resolve every Manifest reference image");
    expect(apimartRequest.body.image_urls[0] === "data:image/png;base64,cHJvZHVjdA==", "Product identity image bytes should be first");
    expect(apimartRequest.body.prompt.includes("【必须避免】"), "Compiled negatives should be merged into the Gemini prompt");
    expect(apimartRequest.body.prompt.includes("不得修改 Logo"), "Structured negative text should reach Gemini");
    expect(!apimartRequest.body.prompt.includes("asset_product_private"), "Provider prompt must exclude internal asset IDs");
    expect(!apimartRequest.body.prompt.includes("private-product.png"), "Provider prompt must exclude internal filenames");
    expect(apimartResult.outputs[0].downloadUrl === "https://cdn.example.test/generated.png", "APIMart should return a controlled download descriptor when eager downloads are disabled");
    expect(apimartResult.outputs[0].url === undefined, "Temporary APIMart URLs must not look like durable asset URLs");
    expect(apimartResult.outputs[0].metadata.provider === "apimart", "APIMart output metadata must not be labeled as OpenAI");
    expect(apimartResult.outputs[0].metadata.model === "gemini-3-pro-image-preview", "APIMart output metadata should retain the configured gateway model");

    const identityProviderInput = {
      pipelineVersion: "identity_creative_v1",
      task: { productName: "Identity contract product" },
      assets: [
        { id: "identity_style", fileName: "style.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/style.png", width: 1800, height: 1200, sha256: crypto.createHash("sha256").update("style").digest("hex") },
        { id: "identity_detail", fileName: "detail.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/source.png", width: 1200, height: 1600, sha256: crypto.createHash("sha256").update("source").digest("hex") },
        { id: "identity_canonical", fileName: "product.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/product.png", width: 1600, height: 1600, sha256: crypto.createHash("sha256").update("product").digest("hex") }
      ],
      prompt: {
        renderedPromptText: "Preserve the exact canonical product identity while creating an original scene.",
        assetManifest: [
          { assetId: "identity_style", role: "style_reference", order: 0 },
          { assetId: "identity_detail", role: "product_identity_detail", order: 4 },
          { assetId: "identity_canonical", role: "canonical_product_identity", order: 9 }
        ]
      },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "4:5", resolution: "2K", quality: "high" },
      requestedCount: 1
    };
    const preparedIdentityRequest = await apimartProvider.compileRequest(identityProviderInput);
    expect(preparedIdentityRequest.operationMode === "guided_edit", "Identity APIMart preparation uses the Nano guided-edit contract");
    let preparedIdentityFetchCalls = 0;
    global.fetch = async (url, options) => {
      preparedIdentityFetchCalls += 1;
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/identity-generated.png" }] });
    };
    await apimartProvider.generate({ ...identityProviderInput, providerRequest: preparedIdentityRequest });
    expect(preparedIdentityFetchCalls === 1, "A prepared identity request performs one paid submission without automatic retry");
    expect(JSON.stringify(apimartRequest.body) === JSON.stringify(preparedIdentityRequest.body),
      "The persisted Nano request boundary is the exact body sent to APIMart");
    expect(apimartRequest.body.resolution === "2K" && apimartRequest.body.size === "4:5",
      "The sent Nano request cannot silently downgrade 2K or remap its ratio through GPT fields");
    expect(apimartRequest.body.image_urls[0].endsWith("cHJvZHVjdA==")
      && apimartRequest.body.image_urls[1].endsWith("c291cmNl")
      && apimartRequest.body.image_urls[2].endsWith("c3R5bGU="),
    "The APIMart wire request preserves canonical-detail-style order");

    process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview-official";
    process.env.APIMART_IMAGE_SIZE_PARAMETER = "size";
    await apimartProvider.generate({
      assets: [{
        id: "asset_nano_reference",
        type: "product",
        fileName: "product.png",
        mimeType: "image/png",
        storageType: "local",
        objectKey: "frame/tasks/provider-contracts/sources/product.png"
      }],
      prompt: { userPrompt: "official Nano Banana Pro contract" },
      modelConfig: { size: "1:1", quality: "high" },
      requestedCount: 1
    });
    expect(apimartRequest.body.model === "gemini-3-pro-image-preview-official",
      "Official Nano Banana Pro keeps the configured model");
    expect(apimartRequest.body.size === "1:1",
      "Official Nano Banana Pro sends an aspect ratio instead of GPT pixel dimensions");
    expect(apimartRequest.body.resolution === "1K",
      "Official Nano Banana Pro sends the documented default resolution");
    expect(apimartRequest.body.n === 1 && apimartRequest.body.image_urls.length === 1,
      "Official Nano Banana Pro keeps one output and its product reference");
    process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview";

    delete process.env.APIMART_MAX_REFERENCE_IMAGES;
    const twelveReferences = Array.from({ length: 12 }, (_, index) => ({
      id: `asset_reference_${index + 1}`,
      type: "reference",
      fileName: `reference-${index + 1}.png`,
      mimeType: "image/png",
      storageType: "local",
      objectKey: "frame/tasks/provider-contracts/sources/style.png"
    }));
    await apimartProvider.generate({
      assets: twelveReferences,
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "use up to the default reference limit" },
      modelConfig: { size: "1:1" }
    });
    expect(
      apimartRequest.body.image_urls.length === 10,
      "APIMart should send up to ten reference images by default"
    );

    const revisionTarget = {
      id: "asset_revision_target",
      type: "generated_output",
      fileName: "revision-target.png",
      mimeType: "image/png",
      storageType: "local",
      objectKey: "frame/tasks/provider-contracts/sources/source.png"
    };
    await apimartProvider.generate({
      assets: [...twelveReferences.slice(0, 10), revisionTarget],
      assetRoles: { sourceImageId: revisionTarget.id },
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "revise the selected source image" },
      modelConfig: { size: "1:1" }
    });
    expect(
      apimartRequest.body.image_urls.length === 10,
      "APIMart should retain the ten-image revision limit"
    );
    expect(
      apimartRequest.body.image_urls[0] === "data:image/png;base64,c291cmNl",
      "APIMart should send the suite revision source first before truncation"
    );

    global.fetch = async () => jsonResponse({
      data: [{ b64_json: Buffer.from("openai-compatible-image").toString("base64"), mime_type: "image/png" }]
    });
    const compatibleBase64 = await apimartProvider.generate({
      prompt: { userPrompt: "return base64" }, modelConfig: {}, requestedCount: 1
    });
    expect(Buffer.isBuffer(compatibleBase64.outputs[0].body), "OpenAI-compatible base64 output should return bytes");
    expect(compatibleBase64.outputs[0].url === undefined, "OpenAI-compatible base64 output must not return an /uploads URL");

    const checkerboardRaw = Buffer.alloc(64 * 64 * 3);
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        const offset = (y * 64 + x) * 3;
        const isProduct = x >= 24 && x < 40 && y >= 24 && y < 40;
        const checker = ((Math.floor(x / 8) + Math.floor(y / 8)) % 2) === 0 ? 238 : 255;
        checkerboardRaw[offset] = isProduct ? 232 : checker;
        checkerboardRaw[offset + 1] = isProduct ? 48 : checker;
        checkerboardRaw[offset + 2] = isProduct ? 64 : checker;
      }
    }
    const checkerboardPng = await sharp(checkerboardRaw, {
      raw: { width: 64, height: 64, channels: 3 }
    }).png().toBuffer();
    process.env.APIMART_IMAGE_MODEL = "gpt-image-2.5-flare";
    process.env.APIMART_DOWNLOAD_IMAGES = "true";
    delete process.env.GENERATED_IMAGE_MAX_BYTES;
    let transparentRequest;
    global.fetch = async (url, options) => {
      if (String(url).includes("/images/generations")) {
        transparentRequest = { url, options, body: JSON.parse(options.body) };
        return jsonResponse({ data: [{ url: "https://93.184.216.34/checkerboard.png" }] });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => String(name).toLowerCase() === "content-type" ? "image/png" : null },
        arrayBuffer: async () => checkerboardPng
      };
    };
    const transparentResult = await apimartProvider.generate({
      prompt: { userPrompt: "transparent product" },
      modelConfig: { model: "gpt-image-2.5-flare", size: "1:1", background: "transparent", outputFormat: "png" },
      requestedCount: 1
    }, { downloadFetchImpl: global.fetch });
    const transparentMetadata = await sharp(transparentResult.outputs[0].body).metadata();
    const transparentPixels = await sharp(transparentResult.outputs[0].body).ensureAlpha().raw().toBuffer();
    expect(transparentRequest.body.background === "transparent" && transparentRequest.body.output_format === "png",
      "Transparent APIMart requests should preserve the optional output fields");
    expect(transparentRequest.body.prompt.includes("fully transparent background"),
      "Transparent requests should explicitly instruct the image model to isolate the subject on alpha");
    expect(transparentMetadata.hasAlpha === true, "Transparent output should be encoded with an alpha channel");
    expect(transparentPixels[3] === 0, "Checkerboard background should become transparent");
    const productPixelOffset = (32 * 64 + 32) * 4;
    expect(transparentPixels[productPixelOffset + 3] === 255 && transparentPixels[productPixelOffset + 1] < 100,
      "Foreground pixels should remain opaque after checkerboard cleanup");
    const opaquePng = await sharp(Buffer.alloc(64 * 64 * 3, 248), {
      raw: { width: 64, height: 64, channels: 3 }
    }).png().toBuffer();
    global.fetch = async (url, options) => String(url).includes("/images/generations")
      ? jsonResponse({ data: [{ url: "https://93.184.216.34/opaque.png" }] })
      : {
          ok: true,
          status: 200,
          headers: { get: (name) => String(name).toLowerCase() === "content-type" ? "image/png" : null },
          arrayBuffer: async () => opaquePng
        };
    await apimartProvider.generate({
      prompt: { userPrompt: "reject opaque transparent output" },
      modelConfig: { model: "gpt-image-2.5-flare", background: "transparent", outputFormat: "png" },
      requestedCount: 1
    }, { downloadFetchImpl: global.fetch }).then(
      () => { throw new Error("Opaque transparent output should be rejected"); },
      (error) => expect(error.message.includes("false-transparent"), "Opaque transparent output should fail closed")
    );
    process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview";
    process.env.APIMART_DOWNLOAD_IMAGES = "false";

    process.env.APIMART_DOWNLOAD_IMAGES = "true";
    process.env.GENERATED_IMAGE_MAX_BYTES = "4";
    global.fetch = async (url, options) => {
      if (String(url).includes("/images/generations")) {
        apimartRequest = { url, options, body: JSON.parse(options.body) };
        return jsonResponse({ data: [{ url: "https://93.184.216.34/bounded.png" }] });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : name.toLowerCase() === "content-length" ? "3" : null },
        arrayBuffer: async () => Buffer.from("png")
      };
    };
    const downloadedResult = await apimartProvider.generate({
      prompt: { userPrompt: "download bytes" }, modelConfig: {}, requestedCount: 1
    }, { downloadFetchImpl: global.fetch });
    expect(Buffer.isBuffer(downloadedResult.outputs[0].body), "Downloaded provider output should return bytes");
    expect(downloadedResult.outputs[0].body.toString() === "png", "Downloaded bytes should be preserved");
    expect(downloadedResult.outputs[0].url === undefined, "Downloaded provider output must not create /uploads records");

    global.fetch = async (url, options) => {
      if (String(url).includes("/images/generations")) {
        return jsonResponse({ data: [{ url: "https://93.184.216.34/oversize.png" }] });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : name.toLowerCase() === "content-length" ? "5" : null },
        arrayBuffer: async () => Buffer.from("large")
      };
    };
    await apimartProvider.generate(
      { prompt: { userPrompt: "reject oversize" }, modelConfig: {}, requestedCount: 1 },
      { downloadFetchImpl: global.fetch }
    ).then(
      () => { throw new Error("Oversized generated downloads should fail"); },
      (error) => expect(error.message.includes("size limit"), "Generated downloads should enforce GENERATED_IMAGE_MAX_BYTES")
    );

    global.fetch = async (url) => String(url).includes("/images/generations")
      ? jsonResponse({ data: [{ url: "https://93.184.216.34/not-image" }] })
      : {
          ok: true,
          status: 200,
          headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/html" : null },
          arrayBuffer: async () => Buffer.from("html")
        };
    await apimartProvider.generate(
      { prompt: { userPrompt: "reject MIME" }, modelConfig: {}, requestedCount: 1 },
      { downloadFetchImpl: global.fetch }
    ).then(
      () => { throw new Error("Non-image generated downloads should fail"); },
      (error) => expect(error.message.includes("MIME type"), "Generated downloads should reject non-image MIME types")
    );

    global.fetch = async (url) => String(url).includes("/images/generations")
      ? jsonResponse({ data: [{ url: "https://93.184.216.34/status-failure.png" }] })
      : { ok: false, status: 502, headers: { get: () => null } };
    await apimartProvider.generate(
      { prompt: { userPrompt: "reject status" }, modelConfig: {}, requestedCount: 1 },
      { downloadFetchImpl: global.fetch }
    ).then(
      () => { throw new Error("Failed generated downloads should fail"); },
      (error) => expect(error.message.includes("502"), "Generated downloads should reject unsuccessful HTTP status")
    );

    process.env.GENERATED_IMAGE_DOWNLOAD_TIMEOUT_MS = "5";
    global.fetch = async (url, options) => {
      if (String(url).includes("/images/generations")) {
        return jsonResponse({ data: [{ url: "https://93.184.216.34/timeout.png" }] });
      }
      return new Promise((resolve, reject) => options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true }));
    };
    await apimartProvider.generate(
      { prompt: { userPrompt: "reject timeout" }, modelConfig: {}, requestedCount: 1 },
      { downloadFetchImpl: global.fetch }
    ).then(
      () => { throw new Error("Timed out generated downloads should fail"); },
      (error) => expect(error.message.includes("timed out"), "Generated downloads should enforce a timeout")
    );
    delete process.env.GENERATED_IMAGE_DOWNLOAD_TIMEOUT_MS;
    process.env.GENERATED_IMAGE_MAX_BYTES = "31457280";
    process.env.APIMART_DOWNLOAD_IMAGES = "false";
    global.fetch = async (url, options) => {
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      if (apimartRequest.body.background === "transparent") {
        return jsonResponse({ data: [{ b64_json: checkerboardPng.toString("base64"), mime_type: "image/png" }] });
      }
      return jsonResponse({ data: [{ url: "https://cdn.example.test/generated.png" }] });
    };

    await apimartProvider.generate({
      prompt: { userPrompt: "final role model" }, modelConfig: { quality: "final" }, requestedCount: 1
    });
    expect(apimartRequest.body.model === "gemini-3-pro-image-preview", "APIMart final generation should not remap the configured gateway model");

    await apimartProvider.generate({
      prompt: { userPrompt: "explicit model" }, modelConfig: { quality: "draft", model: "gemini-explicit-image-model" }, requestedCount: 1
    });
    expect(apimartRequest.body.model === "gemini-explicit-image-model", "An explicit APIMart image model should override the role model");

    process.env.APIMART_IMAGE_MODEL = "gpt-image-2";
    process.env.APIMART_IMAGE_SIZE_PARAMETER = "size";
    await apimartProvider.generate({
      prompt: { userPrompt: "configurable default model" },
      modelConfig: { size: "16:9" },
      requestedCount: 1
    });
    expect(apimartRequest.body.model === "gpt-image-2", "APIMart should pass the configured image model through unchanged");
    expect(apimartRequest.body.size === "16:9", "APIMart GPT Image should preserve the ratio so resolution remains effective");
    expect(apimartRequest.body.aspect_ratio === undefined, "APIMart should not send an unconfigured aspect_ratio parameter");

    for (const [model, resolution] of [
      ["gpt-image-2", "1K"],
      ["gpt-image-2", "2K"],
      ["gpt-image-2", "4K"],
      ["gpt-image-2.5-flare", "1K"],
      ["gpt-image-2.5-flare", "2K"],
      ["gpt-image-2.5-flare", "4K"]
    ]) {
      await apimartProvider.generate({
        prompt: { userPrompt: `GPT resolution ${resolution}` },
        modelConfig: { model, size: "16:9", resolution },
        requestedCount: 1
      });
      expect(apimartRequest.body.model === model && apimartRequest.body.resolution === resolution.toLowerCase(),
        `${model} must send the selected ${resolution} tier to APIMart`);
    }

    const originalGptReferenceFetch = global.fetch;
    const gptReferenceCalls = [];
    const gptReferenceUploadCalls = [];
    process.env.APIMART_IMAGE_MODEL = "gpt-image-2.5-flare";
    process.env.APIMART_IMAGE_SIZE_PARAMETER = "aspect_ratio";
    global.fetch = async (url, options) => {
      gptReferenceCalls.push({ url, options });
      if (String(url).endsWith("/uploads/images")) {
        return jsonResponse({ url: "https://upload.apimart.test/reference.png" });
      }
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/gpt-reference-generated.png" }] });
    };
    await apimartProvider.generate({
      assets: [{
        id: "gpt_reference_asset",
        type: "product",
        fileName: "gpt-reference.png",
        mimeType: "image/png",
        storageType: "local",
        objectKey: "frame/tasks/provider-contracts/sources/product.png"
      }],
      prompt: { userPrompt: "edit the product reference" },
      modelConfig: { model: "gpt-image-2.5-flare", size: "9:16", resolution: "2K", quality: "high" },
      requestedCount: 1
    }, {
      uploadFetchImpl: async (url, options) => {
        gptReferenceUploadCalls.push({ url, options });
        return jsonResponse({ url: "https://upload.apimart.test/reference.png" });
      }
    });
    global.fetch = originalGptReferenceFetch;
    expect(gptReferenceUploadCalls[0]?.url.endsWith("/uploads/images"),
      "GPT reference uploads must use the multipart fetch implementation");
    expect(gptReferenceUploadCalls[0]?.options.body instanceof UndiciFormData,
      "GPT reference uploads must send a multipart FormData body");
    expect(gptReferenceCalls[0]?.url.endsWith("/images/generations"),
      "GPT reference generation should happen after upload");
    expect(apimartRequest.body.aspect_ratio === "9:16" && apimartRequest.body.size === undefined && apimartRequest.body.resolution === "2k",
      "GPT image-to-image should preserve the selected aspect ratio with the configured APIMart field");
    expect(apimartRequest.body.image_urls[0] === "https://upload.apimart.test/reference.png",
      "GPT image-to-image should send the uploaded public reference URL");
    process.env.APIMART_IMAGE_MODEL = "gemini-3-pro-image-preview";

    await apimartProvider.generate({
      prompt: { userPrompt: "transparent optional output" },
      modelConfig: {
        model: "gpt-image-2.5-flare",
        size: "1:1",
        outputFormat: "png",
        background: "transparent"
      },
      requestedCount: 1
    });
    expect(apimartRequest.body.output_format === "png" && apimartRequest.body.background === "transparent",
      "APIMart should send transparent PNG fields when explicitly requested");

    await apimartProvider.generate({
      prompt: { userPrompt: "transparent optional Nano output" },
      modelConfig: {
        model: "gemini-3-pro-image-preview-official",
        size: "1:1",
        outputFormat: "png",
        background: "transparent"
      },
      requestedCount: 1
    });
    expect(apimartRequest.body.output_format === "png" && apimartRequest.body.background === "transparent",
      "APIMart Nano models should accept the same optional transparent PNG fields");

    await apimartProvider.generate({
      prompt: { userPrompt: "default opaque output" },
      modelConfig: { model: "gpt-image-2.5-flare", size: "1:1" },
      requestedCount: 1
    });
    expect(apimartRequest.body.output_format === undefined && apimartRequest.body.background === undefined,
      "APIMart should preserve the existing request shape when transparency is not requested");

    process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
    process.env.APIMART_EXACT_EDIT_ENABLED = "true";
    global.fetch = async (url, options) => {
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/precision.png" }] });
    };
    await apimartProvider.generate({
      task: { productName: "Precision fixture", workflowType: "precision" },
      operationMode: "exact_edit",
      assets: [
        { id: "asset_source_private", type: "source_image", fileName: "source.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/source.png", metadata: { width: 1000, height: 800 } },
        { id: "asset_replacement_private", type: "replacement_reference", fileName: "replacement.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/replacement.png" }
      ],
      assetRoles: { sourceImageId: "asset_source_private", replacementReferenceIds: ["asset_replacement_private"], referenceIds: [] },
      editRegion: { x: 0.5, y: 0.25, width: 0.2, height: 0.5 },
      lockedElements: ["background", "layout"],
      allowedChanges: ["object inside region"],
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "Replace only the selected object" },
      modelConfig: { size: "1:1" }
    });
    expect(apimartRequest.body.image_urls[0] === "data:image/png;base64,c291cmNl", "Precision source image bytes must be first");
    expect(apimartRequest.body.image_urls[1] === "data:image/png;base64,cmVwbGFjZW1lbnQ=", "Replacement reference bytes must be second");
    expect(apimartRequest.body.n === 1, "Precision edits must request exactly one output");
    expect(apimartRequest.body.size === "2K" && apimartRequest.body.aspect_ratio === undefined, "Wan precision edits use the documented 2K size field instead of Gemini aspect_ratio");
    expect(apimartRequest.body.bbox_list.length === 2, "Each precision reference needs a bbox entry");
    expect(JSON.stringify(apimartRequest.body.bbox_list[0]) === JSON.stringify([[500, 200, 700, 600]]), "Normalized edit region becomes an absolute source bbox");
    expect(apimartRequest.body.bbox_list[1].length === 0, "Replacement reference has no edit bbox");
    expect(!apimartRequest.body.prompt.includes("asset_source_private"), "Precision prompt must exclude the source asset ID");
    expect(!apimartRequest.body.prompt.includes("asset_replacement_private"), "Precision prompt must exclude replacement asset IDs");
    process.env.APIMART_IMAGE_MODEL = "gemini-contract-image-model";
    delete process.env.APIMART_EXACT_EDIT_ENABLED;

    global.fetch = async (url, options) => {
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/guided.png" }] });
    };
    const guidedResult = await apimartProvider.generate({
      task: { productName: "Guided fixture", workflowType: "precision" },
      operationMode: "guided_edit",
      assets: [
        { id: "guided_source", type: "source_image", fileName: "source.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/source.png" },
        { id: "guided_replacement", type: "replacement_reference", fileName: "replacement.png", mimeType: "image/png", storageType: "local", objectKey: "frame/tasks/provider-contracts/sources/replacement.png" }
      ],
      assetRoles: { sourceImageId: "guided_source", replacementReferenceIds: ["guided_replacement"], referenceIds: [] },
      editRegion: { x: 0.35, y: 0.3, width: 0.3, height: 0.4 },
      lockedElements: ["background", "frame"],
      allowedChanges: ["center object"],
      requestedCount: 3,
      prompt: { userPrompt: "Replace only the center object" },
      modelConfig: { size: "1:1" }
    });
    expect(apimartRequest.body.image_urls.length === 2, "Guided edit sends source and replacement references");
    expect(apimartRequest.body.bbox_list === undefined, "Guided edit must not claim a strict region field");
    expect(apimartRequest.body.size === "1:1" && apimartRequest.body.resolution === "1K", "Legacy Gemini guided edit ignores caller resolution and retains the frozen 1K field");
    expect(apimartRequest.body.n === 1, "Guided edit forces one output");
    expect(apimartRequest.body.prompt.includes("semantic guidance only"), "Guided prompt discloses non-strict region semantics");
    expect(guidedResult.outputs[0].metadata.editMode === "guided_edit", "Guided outputs retain their non-strict mode");

    global.fetch = async () => jsonResponse({ error: { message: "contract rejection" } }, 429);
    const httpFailure = await apimartProvider.generate({ prompt: { userPrompt: "fail" }, modelConfig: {}, requestedCount: 1 }).then(
      () => { throw new Error("APIMart HTTP failure should fail"); },
      (error) => error
    );
    expect(httpFailure.message.includes("contract rejection"), "Provider errors should retain the upstream message");
    expect(httpFailure.provider === "apimart", "APIMart HTTP errors should retain the provider identity");
    expect(httpFailure.model === "gemini-contract-image-model", "APIMart HTTP errors should retain the actual model");
    expect(httpFailure.statusCode === 429, "APIMart HTTP errors should retain the status code");
    expect(httpFailure.failureCategory === "rate_limit", "APIMart HTTP 429 should be categorized as rate_limit");

    let asyncRequestCount = 0;
    global.fetch = async () => {
      asyncRequestCount += 1;
      return asyncRequestCount === 1
        ? jsonResponse({ data: [{ status: "submitted", task_id: "task_contract_failure" }] })
        : jsonResponse({ data: { id: "task_contract_failure", status: "failed", error: { message: "model rejected the request" } } });
    };
    const taskFailure = await apimartProvider.generate({ prompt: { userPrompt: "fail asynchronously" }, modelConfig: {}, requestedCount: 1 }).then(
      () => { throw new Error("APIMart asynchronous failure should fail"); },
      (error) => error
    );
    expect(taskFailure.message.includes("model rejected the request"), "APIMart task errors should retain the upstream message");
    expect(taskFailure.upstreamTaskId === "task_contract_failure", "APIMart task errors should retain task_id");
    expect(taskFailure.providerStatus === "failed", "APIMart task errors should retain the terminal status");
    expect(taskFailure.provider === "apimart", "APIMart task errors should retain the provider identity");
    expect(taskFailure.model === "gemini-contract-image-model", "APIMart task errors should retain the actual model");

    let policyRequestCount = 0;
    global.fetch = async () => {
      policyRequestCount += 1;
      return policyRequestCount === 1
        ? jsonResponse({ data: [{ status: "submitted", task_id: "task_policy_failure" }] })
        : jsonResponse({ data: { id: "task_policy_failure", status: "failed", error: {
          message: "Please try a new call. Your current call may be flagged as containing prohibited words or images."
        } } });
    };
    const policyFailure = await apimartProvider.generate({
      prompt: { userPrompt: "ordinary product image" }, modelConfig: {}, requestedCount: 1
    }).then(
      () => { throw new Error("Content policy failure should fail"); },
      (error) => error
    );
    expect(policyFailure.failureCategory === "content_policy", "Content policy rejection has a terminal category");
    expect(policyFailure.providerStatus === "failed", "Content policy rejection retains the terminal state");
    expect(!policyFailure.message.includes("prohibited words or images"), "Raw provider policy copy must not cross the boundary");

    let terminalMessageCalls = 0;
    global.fetch = async () => {
      terminalMessageCalls += 1;
      return terminalMessageCalls === 1
        ? jsonResponse({ data: [{ status: "submitted", task_id: "task_terminal_message_policy" }] })
        : jsonResponse({ data: {
            id: "task_terminal_message_policy",
            status: "completed",
            progress: 100,
            message: "Please try a new call. Your current call may be flagged as containing prohibited words or images."
          } });
    };
    const terminalMessageFailure = await apimartProvider.generate({
      prompt: { userPrompt: "ordinary product image" }, modelConfig: {}, requestedCount: 1
    }).then(
      () => { throw new Error("Terminal policy message should fail"); },
      (error) => error
    );
    expect(terminalMessageFailure.failureCategory === "content_policy",
      "Terminal data.message policy rejection has a content-policy category");
    expect(terminalMessageFailure.providerStatus === "completed",
      "Terminal data.message retains the observed Provider status");
    expect(!terminalMessageFailure.message.includes("prohibited words or images"),
      "Terminal data.message raw policy copy must not cross the Provider boundary");

    let reconciliationSubmitCalls = 0;
    let reconciliationPollCalls = 0;
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        reconciliationSubmitCalls += 1;
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_empty_completion" }] });
      }
      reconciliationPollCalls += 1;
      if (reconciliationPollCalls === 1) {
        return jsonResponse({ data: {
          id: "task_empty_completion",
          result: { status: "processing", message: "Queue is active" }
        } });
      }
      if (reconciliationPollCalls === 2) {
        return jsonResponse({ data: {
          id: "task_empty_completion", message: "Status has not propagated"
        } });
      }
      if (reconciliationPollCalls <= 4) {
        return jsonResponse({ data: { id: "task_empty_completion", status: "completed", progress: 100 } });
      }
      return jsonResponse({ data: {
        id: "task_empty_completion",
        status: "completed",
        result: { images: [{ url: "https://cdn.example.test/reconciled.png" }] }
      } });
    };
    const reconciled = await apimartProvider.generate({
      prompt: { userPrompt: "reconcile accepted task" }, modelConfig: {}, requestedCount: 1
    });
    expect(reconciled.outputs.length === 1,
      "A later image resolves a temporarily empty completion");
    expect(reconciliationSubmitCalls === 1 && reconciliationPollCalls === 5,
      "Pending or unknown status messages and empty completions poll one accepted task without resubmission");

    let unsupportedRequestCount = 0;
    global.fetch = async () => {
      unsupportedRequestCount += 1;
      return unsupportedRequestCount === 1
        ? jsonResponse({ data: [{ status: "submitted", task_id: "task_unsupported_option" }] })
        : jsonResponse({
            data: {
              id: "task_unsupported_option",
              status: "failed",
              error: { message: "The requested option isn't supported by the provider." }
            }
          });
    };
    const unsupportedFailure = await apimartProvider.generate({
      prompt: { userPrompt: "unsupported option" }, modelConfig: {}, requestedCount: 1
    }).then(
      () => { throw new Error("Unsupported option must fail"); },
      (error) => error
    );
    expect(unsupportedFailure.failureCategory === "validation",
      "Unsupported APIMart options are deterministic validation failures");

    let acceptedTask;
    let durableSubmitCalls = 0;
    let durablePollCalls = 0;
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        durableSubmitCalls += 1;
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_resume_contract" }] });
      }
      durablePollCalls += 1;
      return jsonResponse({ data: { id: "task_resume_contract", status: "completed", result: { images: [{ url: "https://cdn.example.test/resumed.png" }] } } });
    };
    await apimartProvider.generate({
      prompt: { userPrompt: "persist task id" }, modelConfig: {}, requestedCount: 1,
      onTaskAccepted: async (task) => { acceptedTask = task; }
    });
    expect(acceptedTask?.upstreamTaskId === "task_resume_contract", "APIMart should expose an accepted task before polling");
    expect(durableSubmitCalls === 1 && durablePollCalls === 1, "Normal generation should submit once and poll once");

    const progressEvents = [];
    let progressPollCalls = 0;
    const progressResponses = [
      { data: { id: "task_progress_contract", status: "processing", progress: 37.4 } },
      { status: "processing", result: { percentage: 0 } },
      { status: "processing", data: { result: { percent: 100 } } },
      { status: "processing", progress: "51", percentage: -1, percent: 101 },
      { status: "processing", completion_ratio: 88 },
      { data: { id: "task_progress_contract", status: "completed", result: { images: [{ url: "https://cdn.example.test/progress.png" }] } } }
    ];
    process.env.APIMART_TASK_POLL_INTERVAL_MS = "1";
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_progress_contract" }] });
      }
      progressPollCalls += 1;
      return jsonResponse(progressResponses[progressPollCalls - 1]);
    };
    await apimartProvider.generate({
      prompt: { userPrompt: "report real progress" }, modelConfig: {}, requestedCount: 1,
      onTaskProgress: async (event) => progressEvents.push(event)
    });
    expect(progressEvents.some((event) => event.upstreamTaskId === "task_progress_contract"
      && event.providerStatus === "processing" && event.providerProgress === 37),
    "APIMart polling should expose normalized real progress");
    expect(JSON.stringify(progressEvents.map((event) => event.providerProgress)) === JSON.stringify([37, 0, 100]),
      "APIMart polling should accept only finite numeric progress from the explicit field whitelist");
    delete process.env.APIMART_TASK_POLL_INTERVAL_MS;

    durableSubmitCalls = 0;
    durablePollCalls = 0;
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        durableSubmitCalls += 1;
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_resume_contract" }] });
      }
      durablePollCalls += 1;
      return jsonResponse({ data: { id: "task_resume_contract", status: "completed", result: { images: [{ url: "https://cdn.example.test/resumed.png" }] } } });
    };
    await apimartProvider.generate({
      prompt: { userPrompt: "resume task" }, modelConfig: {}, requestedCount: 1,
      upstreamTaskId: "task_resume_contract"
    });
    expect(durableSubmitCalls === 0 && durablePollCalls === 1, "Resume must poll the existing task without a new submission");

    process.env.APIMART_POLL_ERROR_RETRIES = "1";
    let recoverySubmitCalls = 0;
    let recoveryPollCalls = 0;
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        recoverySubmitCalls += 1;
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_network_recovery" }] });
      }
      recoveryPollCalls += 1;
      const error = new Error("fetch failed");
      error.cause = new Error("Client network socket disconnected before secure TLS connection was established");
      throw error;
    };
    const recoveryFailure = await apimartProvider.generate({
      prompt: { userPrompt: "recover polling" }, modelConfig: {}, requestedCount: 1
    }).then(
      () => { throw new Error("Polling retry exhaustion should request durable recovery"); },
      (error) => error
    );
    expect(recoverySubmitCalls === 1 && recoveryPollCalls === 1, "Polling errors must not resubmit an accepted task");
    expect(recoveryFailure.upstreamTaskId === "task_network_recovery", "Recovery error should retain the accepted task ID");
    expect(recoveryFailure.recoveryPending === true, "Polling retry exhaustion should request durable recovery");

    const providerUploadFiles = await fs.readdir(path.join(process.env.STORAGE_DIR, "uploads")).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    expect(providerUploadFiles.length === 0, "Provider contract verification must not leave permanent files under storage/uploads");

    console.log(JSON.stringify({ ok: true, cases: 102, storageDir: process.env.STORAGE_DIR }, null, 2));
  } finally {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
