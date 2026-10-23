const assert = require("node:assert/strict");
const { generateWithConfig } = require("../providers/openaiCompatibleProvider");
const { classifyTransportError } = require("../providers/providerTransport");

const disconnected = () => new TypeError("fetch failed", {
  cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" })
});
const json = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

async function verifySuiteNetworkRecovery() {
  assert.equal(classifyTransportError(disconnected()).failureCategory, "network");
  const { createFailureDiagnostic } = require("../services/generationFailureDiagnostics");
  const diagnostic = createFailureDiagnostic({ message: "upload interrupted", requestStage: "reference_upload", transportCode: "UND_ERR_SOCKET" });
  assert.equal(diagnostic.requestStage, "reference_upload");
  assert.equal(diagnostic.transportCode, "UND_ERR_SOCKET");
  assert.equal(createFailureDiagnostic({ requestStage: "secret arbitrary value", transportCode: "token=secret" }).transportCode, undefined);
  const originalFetch = global.fetch;
  const config = {
    providerLabel: "apimart", baseURL: "https://provider.invalid/v1", useFetch: true,
    apiKey: "fixture", pollTask: true, pollErrorRetries: 2, retrySleep: async () => {},
    referenceImagesParameter: "image_urls", referenceImageTransport: "upload"
  };
  const input = { requestedCount: 1, modelConfig: { model: "gpt-image-2" }, prompt: { userPrompt: "fixture" } };
  try {
    let gets = 0;
    global.fetch = async (_url, options) => {
      assert.equal(options.method, undefined, "Recover only the accepted task GET");
      if (++gets === 1) throw disconnected();
      return json({ data: [{ b64_json: Buffer.from("image").toString("base64") }] });
    };
    await generateWithConfig({ ...input, upstreamTaskId: "accepted-task" }, config);
    assert.equal(gets, 2);
    gets = 0;
    global.fetch = async () => { gets += 1; throw disconnected(); };
    await assert.rejects(generateWithConfig({ ...input, upstreamTaskId: "accepted-task" }, config),
      (error) => error.recoveryPending === true && error.upstreamTaskId === "accepted-task");
    assert.equal(gets, 2);

    let submits = 0;
    global.fetch = async () => { submits += 1; return json({ data: [{ b64_json: Buffer.from("image").toString("base64") }] }); };
    const assetInput = { ...input, assets: [{ id: "ref", type: "product", fileName: "ref.png", mimeType: "image/png",
      url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/04AAAAASUVORK5CYII=" }] };
    const forms = [];
    const delays = [];
    await generateWithConfig(assetInput, { ...config, retrySleep: async (ms) => delays.push(ms), uploadFetchImpl: async (_url, options) => {
      forms.push(options.body);
      if (forms.length === 1) throw disconnected();
      return json({ url: "https://upload.invalid/reference.png" });
    } });
    assert.equal(forms.length, 2);
    assert.notEqual(forms[0], forms[1], "Each upload attempt needs a fresh multipart body");
    assert.deepEqual(delays, [1000]);
    assert.equal(submits, 1, "Upload recovery must submit generation only once");
    let uploads = 0;
    await assert.rejects(generateWithConfig(assetInput, { ...config, uploadFetchImpl: async () => {
      uploads += 1; throw disconnected();
    } }), (error) => error.failureCategory === "network" && error.requestStage === "reference_upload"
      && error.transportCode === "UND_ERR_SOCKET");
    assert.equal(uploads, 3);
    assert.equal(submits, 1);
    uploads = 0;
    await assert.rejects(generateWithConfig(assetInput, { ...config, uploadFetchImpl: async () => {
      uploads += 1; return json({ error: { message: "denied" } }, 401);
    } }), (error) => error.statusCode === 401);
    assert.equal(uploads, 1);
    for (const status of [408, 429, 500, 503]) {
      uploads = 0;
      await generateWithConfig(assetInput, { ...config, uploadFetchImpl: async () => {
        uploads += 1;
        return uploads === 1 ? json({ error: { message: "temporary" } }, status) : json({ url: "https://upload.invalid/reference.png" });
      } });
      assert.equal(uploads, 2, `Upload HTTP ${status} must recover`);
    }
    uploads = 0;
    await generateWithConfig(assetInput, { ...config, uploadFetchImpl: async () => {
      uploads += 1;
      return uploads === 1 ? { ok: false, status: 408, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } }
        : json({ url: "https://upload.invalid/reference.png" });
    } });
    assert.equal(uploads, 2, "An empty HTTP 408 response must retain timeout classification and recover");
    const submitsBeforeCancel = submits;
    let interruptedBodies = 0;
    await generateWithConfig(assetInput, { ...config, uploadFetchImpl: async () => {
      interruptedBodies += 1;
      return interruptedBodies === 1 ? { ok: true, status: 200, json: async () => { throw disconnected(); } }
        : json({ url: "https://upload.invalid/reference.png" });
    } });
    assert.equal(interruptedBodies, 2, "An interrupted upload response body must recover");
    const controller = new AbortController();
    uploads = 0;
    await assert.rejects(generateWithConfig({ ...assetInput, signal: controller.signal }, { ...config,
      retrySleep: async () => controller.abort(), uploadFetchImpl: async () => { uploads += 1; throw disconnected(); }
    }));
    assert.equal(uploads, 1, "Cancellation must prevent another upload");
    assert.equal(submits, submitsBeforeCancel + 1);
    const deadline = AbortSignal.timeout(10);
    uploads = 0;
    await assert.rejects(generateWithConfig({ ...assetInput, signal: deadline }, { ...config, uploadFetchImpl: async (_url, options) => {
      uploads += 1;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 100);
        options.signal.addEventListener("abort", () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
      });
      throw Error("deadline did not abort");
    } }));
    assert.equal(uploads, 1, "An active-upload deadline must stop without another attempt");
    const backoffAbort = new AbortController();
    uploads = 0;
    await assert.rejects(generateWithConfig({ ...assetInput, signal: backoffAbort.signal }, { ...config, retrySleep: undefined,
      uploadFetchImpl: async () => {
        uploads += 1;
        setTimeout(() => backoffAbort.abort(), 10);
        throw disconnected();
      }
    }));
    assert.equal(uploads, 1, "Cancellation during real backoff must stop retries");
    assert.equal(submits, submitsBeforeCancel + 1);
    submits = 0;
    global.fetch = async () => { submits += 1; throw disconnected(); };
    await assert.rejects(generateWithConfig(input, { ...config, submitMaxAttempts: 3 }),
      (error) => error.requestStage === "generation_submit" && error.failureCategory === "network");
    assert.equal(submits, 1, "An ambiguous billable generation POST must never be resubmitted automatically");
    console.log(JSON.stringify({ ok: true, suiteNetworkRecovery: true }));
  } finally {
    global.fetch = originalFetch;
  }
}

module.exports = verifySuiteNetworkRecovery;
if (require.main === module) verifySuiteNetworkRecovery().catch((error) => { console.error(error); process.exitCode = 1; });
