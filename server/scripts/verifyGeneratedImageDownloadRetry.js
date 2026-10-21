const assert = require("node:assert/strict");
const { Response } = require("undici");
const { downloadGeneratedImage, generateWithConfig } = require("../providers/openaiCompatibleProvider");

const url = "https://images.example.test/private/result.png?token=secret";
const image = () => new Response(Buffer.from("png"), { headers: { "content-type": "image/png" } });
const reset = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

async function main() {
  let calls = 0;
  let closes = 0;
  const delays = [];
  const diagnostics = [];
  const options = {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    dispatcherFactory: () => ({ close: async () => { closes += 1; } }),
    retrySleep: async (ms) => { delays.push(ms); }
  };
  const previousInfo = console.info;
  let result;
  try {
    console.info = (tag, value) => { assert.equal(tag, "[generated-image-download]"); diagnostics.push(JSON.parse(value)); };
    result = await downloadGeneratedImage(url, {
      ...options,
      fetchImpl: async (target) => {
        assert.equal(target, url, "Retry must keep the existing signed image URL");
        if (++calls < 3) throw reset();
        return image();
      }
    });
  } finally {
    console.info = previousInfo;
  }
  assert.equal(result.body.toString(), "png");
  assert.equal(calls, 3);
  assert.equal(closes, 3, "Each attempt must release its dispatcher");
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(diagnostics.length, 3);
  assert.equal(diagnostics[2].hostname, "images.example.test");
  assert.equal(diagnostics[2].bytes, 3);
  assert.equal(diagnostics[2].statusCode, 200);
  assert.equal(diagnostics[2].result, "succeeded");
  for (const key of ["dnsMs", "headersMs", "bodyMs", "elapsedMs"]) assert.ok(diagnostics[2][key] >= 0);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private|token|secret|93\.184\.216\.34/,
    "Download diagnostics must not expose URLs or resolved addresses");

  const failedDnsDiagnostics = [];
  try {
    console.info = (_tag, value) => failedDnsDiagnostics.push(JSON.parse(value));
    await assert.rejects(downloadGeneratedImage(url, {
      ...options,
      lookup: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        throw Object.assign(new Error("temporary DNS failure"), { code: "EAI_AGAIN" });
      }
    }), /DNS failure/);
  } finally {
    console.info = previousInfo;
  }
  assert.equal(failedDnsDiagnostics.length, 3);
  assert.equal(failedDnsDiagnostics[0].hostname, "images.example.test", "DNS failure must identify the attempted host");
  assert.ok(failedDnsDiagnostics[0].dnsMs >= 5, "DNS failure must retain lookup duration");

  calls = 0;
  await assert.rejects(downloadGeneratedImage(url, {
    ...options,
    fetchImpl: async () => { calls += 1; throw reset(); }
  }), /connection failed/);
  assert.equal(calls, 3, "Persistent failures must stop after three downloads");

  for (const status of [408, 429, 500, 502, 503, 504]) {
    calls = 0;
    await downloadGeneratedImage(url, {
      ...options,
      fetchImpl: async () => ++calls === 1 ? new Response("temporary", { status }) : image()
    });
    assert.equal(calls, 2, `HTTP ${status} should retry only the download`);
  }
  for (const status of [400, 401, 403, 404, 410, 422]) {
    calls = 0;
    await assert.rejects(downloadGeneratedImage(url, {
      ...options,
      fetchImpl: async () => { calls += 1; return new Response("permanent", { status }); }
    }), (error) => error.statusCode === status);
    assert.equal(calls, 1, `HTTP ${status} must not retry`);
  }
  for (const response of [
    () => new Response("html", { headers: { "content-type": "text/html" } }),
    () => new Response("oversize", { headers: { "content-type": "image/png", "content-length": "8" } })
  ]) {
    calls = 0;
    await assert.rejects(downloadGeneratedImage(url, {
      ...options, maxBytes: 4,
      fetchImpl: async () => { calls += 1; return response(); }
    }));
    assert.equal(calls, 1, "Invalid image content must not retry");
  }
  calls = 0;
  await assert.rejects(downloadGeneratedImage(url, {
    ...options,
    fetchImpl: async () => {
      calls += 1;
      throw Object.assign(new Error("certificate failure"), { code: "CERT_HAS_EXPIRED" });
    }
  }));
  assert.equal(calls, 1, "Certificate failures must not retry");

  calls = 0;
  await downloadGeneratedImage(url, {
    ...options,
    timeoutMs: 10,
    fetchImpl: async (_target, { signal }) => {
      if (++calls > 1) return image();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
  });
  assert.equal(calls, 2, "A download timeout must be retried");

  calls = 0;
  await downloadGeneratedImage(url, {
    ...options,
    fetchImpl: async () => ++calls === 1 ? {
      ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }),
      arrayBuffer: async () => { throw Object.assign(new Error("body interrupted"), { code: "UND_ERR_SOCKET" }); }
    } : image()
  });
  assert.equal(calls, 2, "An interrupted response body must restart the download");

  let lookups = 0;
  calls = 0;
  await assert.rejects(downloadGeneratedImage(url, {
    ...options,
    lookup: async () => [{ address: ++lookups === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }],
    fetchImpl: async () => { calls += 1; throw reset(); }
  }), /public IP/);
  assert.equal(lookups, 2, "Retry must revalidate DNS");
  assert.equal(calls, 1, "DNS rebinding must not reach a private target");

  calls = 0;
  const controller = new AbortController();
  await assert.rejects(downloadGeneratedImage(url, {
    ...options,
    signal: controller.signal,
    fetchImpl: async (_target, { signal }) => {
      calls += 1;
      controller.abort(new Error("generation deadline"));
      signal.throwIfAborted();
      return image();
    }
  }), /generation deadline/);
  assert.equal(calls, 1, "Parent cancellation must not retry");

  calls = 0;
  const backoffController = new AbortController();
  await assert.rejects(downloadGeneratedImage(url, {
    ...options, signal: backoffController.signal,
    retrySleep: async () => { backoffController.abort(new Error("cancel during backoff")); },
    fetchImpl: async () => { calls += 1; throw reset(); }
  }), /cancel during backoff/);
  assert.equal(calls, 1);

  let submissions = 0;
  let downloads = 0;
  const previousFetch = global.fetch;
  try {
    global.fetch = async () => {
      submissions += 1;
      return new Response(JSON.stringify({ data: [{ url: "https://93.184.216.34/result.png" }] }), {
        headers: { "content-type": "application/json" }
      });
    };
    const generated = await generateWithConfig({
      prompt: { userPrompt: "download recovery" }, modelConfig: {}, requestedCount: 1
    }, {
      apiKey: "fixture", baseURL: "https://api.example.test/v1", imageModel: "fixture",
      providerLabel: "apimart", useFetch: true, downloadExternalImages: true,
      downloadFetchImpl: async () => { if (++downloads === 1) throw reset(); return image(); }
    });
    assert.equal(generated.outputs.length, 1);
    assert.equal(submissions, 1, "Download recovery must never resubmit image generation");
    assert.equal(downloads, 2);
    const generationController = new AbortController();
    await assert.rejects(generateWithConfig({
      prompt: { userPrompt: "cancel download" }, modelConfig: {}, requestedCount: 1,
      signal: generationController.signal
    }, {
      apiKey: "fixture", baseURL: "https://api.example.test/v1", imageModel: "fixture",
      providerLabel: "apimart", useFetch: true, downloadExternalImages: true,
      downloadFetchImpl: async (_target, { signal }) => {
        generationController.abort(new Error("generation deadline reached"));
        signal.throwIfAborted();
        return image();
      }
    }), /generation deadline reached/);
    assert.equal(submissions, 2, "Cancellation must not submit another generation");
  } finally {
    global.fetch = previousFetch;
  }
  console.log("Generated image download retry verification passed");
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = main;
