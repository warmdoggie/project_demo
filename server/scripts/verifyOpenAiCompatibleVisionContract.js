const assert = require("node:assert/strict");
const { requestStructuredVision } = require("../agents/openaiCompatibleVisionContract");

async function main() {
  const calls = [];
  const config = {
    provider: "qwen", baseUrl: "https://vision.invalid/v1", apiKey: "test-only",
    model: "vision-test", path: "/chat/completions", proxyUrl: "",
    proxyPreflight: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return new Response(JSON.stringify({
        model: "vision-test-resolved", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ answer: "ok" }) } }]
      }), { status: 200, headers: { "content-type": "application/json", "x-request-id": "req-1" } });
    }
  };
  const result = await requestStructuredVision({
    assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
    config, contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" },
    contractExample: { answer: "ok" },
    validate: (value) => {
      assert.deepEqual(value, { answer: "ok" });
      return value;
    }
  });
  assert.equal(calls[0].body.response_format.type, "json_object");
  assert.equal(calls[0].body.messages[1].content[1].type, "image_url");
  assert.equal(result.meta.providerRequestId, "req-1");
  assert.equal(result.meta.usage.totalTokens, 15);

  let emptyChoiceCalls = 0;
  const recoveredEmptyChoice = await requestStructuredVision({
    assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
    config: {
      ...config,
      transientResponseAttempts: 2,
      retryDelayMs: 0,
      fetchImpl: async () => {
        emptyChoiceCalls += 1;
        if (emptyChoiceCalls === 1) {
          return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 });
        }
        return new Response(JSON.stringify({
          code: 200,
          data: {
            model: "vision-test-resolved",
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ answer: "ok" }) } }]
          }
        }), { status: 200, headers: { "x-request-id": "req-recovered" } });
      }
    },
    contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" },
    contractExample: { answer: "ok" },
    validate: (value) => {
      assert.deepEqual(value, { answer: "ok" });
      return value;
    }
  });
  assert.equal(emptyChoiceCalls, 2, "a transient HTTP 200 response without choices is retried once");
  assert.equal(recoveredEmptyChoice.meta.providerCallCount, 2);
  assert.equal(recoveredEmptyChoice.meta.providerRequestId, "req-recovered");

  let cappedCalls = 0;
  await assert.rejects(() => requestStructuredVision({
    assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
    config: {
      ...config,
      transientResponseAttempts: 2,
      retryDelayMs: 0,
      fetchImpl: async () => {
        cappedCalls += 1;
        if (cappedCalls === 1) return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 });
        const content = cappedCalls === 2 ? { unexpected: "field" } : { answer: "ok" };
        return new Response(JSON.stringify({
          model: "vision-test-resolved",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }]
        }), { status: 200 });
      }
    },
    contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" }, contractExample: { answer: "ok" },
    validate: (value) => {
      if (!Object.hasOwn(value, "answer") || Object.keys(value).length !== 1) {
        const error = new Error("Expected answer only");
        error.code = "VALIDATION_ERROR";
        error.details = { repairable: true };
        throw error;
      }
      return value;
    }
  }), (error) => error.failureCategory === "invalid_response" && error.providerCallCount === 2);
  assert.equal(cappedCalls, 2, "transient recovery and schema repair share the two-completion image budget");

  let incompleteCalls = 0;
  await assert.rejects(() => requestStructuredVision({
    assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
    config: {
      ...config,
      transientResponseAttempts: 2,
      retryDelayMs: 0,
      fetchImpl: async () => {
        incompleteCalls += 1;
        return new Response(JSON.stringify({ code: 200, data: { trace: "must-not-survive" } }), {
          status: 200,
          headers: { "x-request-id": `incomplete-${incompleteCalls}` }
        });
      }
    },
    contractName: "product_visual_ir",
    policy: "Observe only.",
    task: { kind: "test" },
    contractExample: { answer: "ok" },
    validate: (value) => value
  }), (error) => {
    assert.equal(error.code, "INCOMPLETE_RESPONSE");
    assert.equal(error.finishReason, null);
    assert.equal(error.providerRequestId, "incomplete-2");
    assert.equal(error.providerCallCount, 2);
    assert.deepEqual(error.responseKeys, ["code", "data"]);
    assert.equal(JSON.stringify(error).includes("must-not-survive"), false);
    return true;
  });
  assert.equal(incompleteCalls, 2);

  const repairCalls = [];
  const repairResult = await requestStructuredVision({
    assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
    config: {
      ...config,
      fetchImpl: async (url, options) => {
        repairCalls.push(JSON.parse(options.body));
        const content = repairCalls.length === 1 ? { unexpected: "field" } : { answer: "ok" };
        const usage = repairCalls.length === 1
          ? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
          : { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
        return new Response(JSON.stringify({
          model: "vision-test-resolved",
          usage,
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }]
        }), { status: 200, headers: { "x-request-id": `repair-request-${repairCalls.length}` } });
      }
    },
    contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" }, contractExample: { answer: "ok" },
    validate: (value) => {
      if (!Object.hasOwn(value, "answer") || Object.keys(value).length !== 1) {
        const error = new Error("Expected answer only");
        error.code = "VALIDATION_ERROR";
        error.details = { repairable: true };
        throw error;
      }
      return value;
    }
  });
  assert.equal(repairCalls.length, 2);
  assert.equal(repairCalls[1].messages[1].content.includes("unexpected"), true);
  assert.equal(repairCalls[1].messages[1].content.includes("image_url"), false);
  assert.equal(repairResult.meta.attempts.length, 2);
  assert.equal(repairResult.meta.providerCallCount, 2, "a repaired image records both paid provider completions");
  assert.deepEqual(repairResult.meta.usage, {
    available: true,
    promptTokens: 14,
    completionTokens: 7,
    totalTokens: 21
  }, "repaired-success usage must aggregate every provider completion");
  assert.deepEqual(repairResult.meta.providerRequestIds, ["repair-request-1", "repair-request-2"]);

  const privateImageUrl = "https://storage.invalid/private-assets/product.png?signature=private-image-signature";
  const credentialUrl = "https://other-user:other-password@provider.invalid/v1";
  await assert.rejects(
    () => requestStructuredVision({
      assets: [{ id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" }],
      config: {
        ...config,
        apiKey: "secret-value",
        fetchImpl: async () => new Response(JSON.stringify({
          error: { message: `Authorization: Bearer secret-value; rejected image ${privateImageUrl}; provider ${credentialUrl}` }
        }), { status: 401 })
      },
      contractName: "product_visual_ir", policy: "Observe only.", task: { kind: "test" }, contractExample: { answer: "ok" }, validate: (value) => value
    }),
    (error) => {
      const publicError = JSON.stringify({ message: error.message, ...error });
      return error.code === "INVALID_API_KEY"
        && !publicError.includes("secret-value")
        && !publicError.includes(privateImageUrl)
        && !publicError.includes(credentialUrl);
    }
  );

  console.log(JSON.stringify({ ok: true, cases: 17 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
