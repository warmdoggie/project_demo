const assert = require("node:assert/strict");
const controller = require("../../templateApply.js");

async function main() {
  const calls = [];
  const generationApi = {
    async createTask(input) {
      calls.push(["task", input]);
      return { id: "task-layer-1" };
    },
    async createAssets(taskId, assets) {
      calls.push(["assets", taskId, assets]);
      return assets.map((asset, index) => ({ id: `asset-${index + 1}`, ...asset }));
    },
    async createGeneration(task, assets, input) {
      calls.push(["generation", task, assets, input]);
      return { job: { id: "job-layer-1" } };
    },
    async pollJob({ jobId, onUpdate }) {
      calls.push(["poll", jobId]);
      onUpdate?.({ job: { progress: 55 } });
      return {
        job: { id: jobId, status: "succeeded" },
        versions: [{ assetId: "generated-layer" }],
        assets: [{ id: "generated-layer", url: "/generated/layer.png" }]
      };
    },
    assetUrl: (url) => `http://localhost:3000${url}`
  };
  const progress = [];
  const result = await controller.runTemplateLayerGeneration({
    layer: {
      id: "material-1",
      name: "主产品",
      assetUrl: "/materials/product.png",
      prompt: "替换为参考图中的银色唇釉",
      referenceFile: { name: "silver.png", type: "image/png" }
    },
    template: { id: "lip-gloss", title: "唇蜜" },
    pageIndex: 0,
    generationApi,
    modelConfig: { provider: "apimart", model: "gpt-image-2.5-flare" },
    fetchImage: async (url) => ({ ok: true, blob: async () => ({ url }) }),
    prepareFile: async (_blob, name) => ({ name, type: "image/png" }),
    randomUUID: () => "submission-layer-1",
    onProgress: (value) => progress.push(value)
  });

  assert.equal(result.imageUrl, "http://localhost:3000/generated/layer.png",
    "the generated image must be returned for replacement of only the selected layer");
  assert.deepEqual(progress, [55], "layer generation must report backend progress");
  assert.equal(calls[1][2].length, 2,
    "the selected layer and its optional product reference must be the only uploaded inputs");
  assert.deepEqual(calls[1][2].map((asset) => asset.type), ["reference_layout", "product_standard"]);
  assert.equal(calls[2][3].transparentBackground, undefined,
    "layer generation must not force transparent output over the user's request");
  assert.deepEqual(calls[2][3].modelConfig, { provider: "apimart", model: "gpt-image-2.5-flare" },
    "layer generation must use the selected provider and model");
  assert.equal(calls[2][3].prompt, "替换为参考图中的银色唇釉",
    "layer generation must submit the user's freeform request without a fixed preservation prompt");

  await assert.rejects(
    () => controller.runTemplateLayerGeneration({
      layer: { id: "empty", name: "空图层", assetUrl: "/empty.png", prompt: "" },
      template: { id: "lip-gloss", title: "唇蜜" },
      generationApi,
      fetchImage: async () => ({ ok: true, blob: async () => ({}) }),
      prepareFile: async () => ({})
    }),
    /请先填写/
  );

  console.log(JSON.stringify({ ok: true, cases: 2 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
