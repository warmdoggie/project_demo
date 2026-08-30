const assert = require("node:assert/strict");
const {
  createConversation,
  referencesForNextTurn,
  recordTurn
} = require("../../singleConversationContext.js");
const { createController } = require("../../singleConversationWorkspace.js");

function verifyFixedReferencesRemainUntilRemoved() {
  const initial = createConversation({
    fixedReferences: [
      { id: "product-card:lip-024", kind: "product_card" },
      { id: "asset_product", kind: "product_image" },
      { id: "asset_layout", kind: "reference_image" }
    ]
  });

  const afterFirstResult = recordTurn(initial, {
    prompt: "Use a pale pink background.",
    generatedReference: { id: "generated_v1", versionId: "version_1" }
  });

  assert.deepEqual(
    referencesForNextTurn(afterFirstResult).map((reference) => reference.id),
    ["generated_v1", "product-card:lip-024", "asset_product", "asset_layout"]
  );
}

function verifyOnlyLatestGeneratedImageBecomesTheNextBaseline() {
  const initial = createConversation({
    fixedReferences: [{ id: "asset_product", kind: "product_image" }]
  });
  const afterV1 = recordTurn(initial, {
    prompt: "Move the product to the right.",
    generatedReference: { id: "generated_v1", versionId: "version_1" }
  });
  const afterV2 = recordTurn(afterV1, {
    prompt: "Make the background lighter.",
    generatedReference: { id: "generated_v2", versionId: "version_2" }
  });

  assert.deepEqual(
    referencesForNextTurn(afterV2).map((reference) => reference.id),
    ["generated_v2", "asset_product"]
  );
  assert.deepEqual(afterV2.turns.map((turn) => turn.prompt), [
    "Move the product to the right.",
    "Make the background lighter."
  ]);
}

verifyFixedReferencesRemainUntilRemoved();
verifyOnlyLatestGeneratedImageBecomesTheNextBaseline();

async function verifyConversationEntryUsesAnIndependentCreateThenReviseFlow() {
  const requests = [];
  const request = async (url, options = {}) => {
    requests.push({ url, body: options.body });
    if (url === "/api/tasks") return { task: { id: "task_chat" } };
    if (url === "/api/tasks/task_chat/assets/upload") return { assets: [{ id: "asset_product" }] };
    if (url === "/api/tasks/task_chat/generation-jobs") return { job: { id: "job_v1" } };
    if (url === "/api/revision-batches") return { jobs: [{ id: "job_v2" }] };
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId }) => jobId === "job_v1"
    ? {
        job: { id: jobId, status: "succeeded" },
        versions: [{ id: "version_1", assetId: "generated_v1", versionNumber: 1 }],
        assets: [{ id: "generated_v1", url: "/generated-v1.png" }]
      }
    : {
        job: { id: jobId, status: "succeeded" },
        versions: [{ id: "version_2", assetId: "generated_v2", versionNumber: 2 }],
        assets: [{ id: "generated_v2", url: "/generated-v2.png" }]
      };
  const controller = createController({
    request,
    pollJob,
    randomUUID: () => "submission_chat",
    createFormData: () => ({ entries: [], append(name, value) { this.entries.push([name, value]); } })
  });
  controller.addFiles([{ name: "product.png", type: "image/png" }], "product_white_bg");

  const productFacts = { brand: "FRAME", sku: "03 Rose" };
  await controller.submit({ productName: "Lipstick", productFacts, prompt: "Pale pink background" });
  controller.removeFile(controller.getState().fixedFiles[0].id);
  await controller.submit({ productName: "Lipstick", productFacts, prompt: "Make it lighter" });

  const generation = requests.find((item) => item.url.endsWith("/generation-jobs"));
  assert.deepEqual(generation.body.inputAssetIds, ["asset_product"]);
  assert.equal(generation.body.prompt.userPrompt, "固定商品信息：品牌 FRAME；SKU 03 Rose\n本轮要求：Pale pink background");
  const revision = requests.find((item) => item.url === "/api/revision-batches");
  assert.deepEqual(revision.body, {
    versionIds: ["version_1"],
    instruction: "固定商品信息：品牌 FRAME；SKU 03 Rose\n本轮要求：Make it lighter",
    targetScopes: [],
    referenceAssetIds: []
  });
  assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), [
    "Pale pink background",
    "Make it lighter"
  ]);
  assert.equal(controller.getState().latestVersion.id, "version_2");
}

(async () => {
  await verifyConversationEntryUsesAnIndependentCreateThenReviseFlow();
  console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
