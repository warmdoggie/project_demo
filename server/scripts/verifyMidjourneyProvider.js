const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-midjourney-"));
  try {
    Object.assign(process.env, {
      STORAGE_DIR: storageDir,
      OBJECT_STORAGE_DRIVER: "local",
      APIMART_API_KEY: "existing-apimart-key",
      APIMART_BASE_URL: "https://apimart.example.test/v1",
      APIMART_IMAGE_MODEL: "gpt-image-2.5-flare",
      APIMART_DOWNLOAD_IMAGES: "false",
      // Existing GPT endpoint overrides must not redirect MidJourney requests.
      APIMART_IMAGE_GENERATION_PATH: "/images/generations",
      APIMART_IMAGE_SIZE_PARAMETER: "aspect_ratio"
    });
    const { createObjectStorage } = require("../storage/objectStorage");
    await createObjectStorage().putObject({
      key: "frame/references/product.png", body: Buffer.from("product-reference"), contentType: "image/png"
    });
    const submissions = [];
    const polls = [];
    global.fetch = async (url, options) => {
      assert.equal(options.headers.Authorization, "Bearer existing-apimart-key");
      if (options.method === "POST") {
        submissions.push({ url, body: JSON.parse(options.body) });
        return Response.json({ code: 200, data: [{ status: "submitted", task_id: "mj-task-1" }] });
      }
      polls.push(url);
      return Response.json({ code: 200, data: {
        id: "mj-task-1", status: "completed", result: { images: [
          { url: "https://cdn.example.test/mj-1.png" },
          { url: "https://cdn.example.test/mj-2.png" },
          { url: "https://cdn.example.test/mj-3.png" },
          { url: "https://cdn.example.test/mj-4.png" }
        ] }
      } });
    };
    const provider = require("../providers/apimartProvider");
    const accepted = [];
    const input = {
      prompt: { userPrompt: "A product on a studio table" },
      requestedCount: 2,
      modelConfig: { model: "midjourney", size: "16:9", resolution: "4K", quality: "high", outputFormat: "png" },
      assets: [{ id: "product", type: "product", fileName: "product.png", mimeType: "image/png",
        storageType: "local", objectKey: "frame/references/product.png" }],
      onTaskAccepted: async (task) => accepted.push(task)
    };
    const result = await provider.generate(input);
    assert.equal(submissions[0].url, "https://apimart.example.test/v1/midjourney/generations");
    assert.deepEqual(Object.keys(submissions[0].body).sort(), ["image_urls", "prompt", "size"]);
    assert.equal(submissions[0].body.size, "16:9");
    assert.match(submissions[0].body.prompt, /A product on a studio table/);
    assert.equal(submissions[0].body.image_urls[0],
      `data:image/png;base64,${Buffer.from("product-reference").toString("base64")}`);
    assert.equal(submissions.length, 1, "use returned MJ images before submitting another paid task");
    assert.deepEqual(polls, ["https://apimart.example.test/v1/tasks/mj-task-1"]);
    assert.equal(accepted[0].upstreamTaskId, "mj-task-1");
    assert.equal(result.outputs.length, 2);
    assert.deepEqual(result.outputs.map((output) => output.downloadUrl),
      ["https://cdn.example.test/mj-1.png", "https://cdn.example.test/mj-2.png"]);

    const resumed = await provider.generate({ ...input, requestedCount: 1, upstreamTaskId: "mj-task-1" });
    assert.equal(submissions.length, 1, "resume accepted tasks without resubmitting");
    assert.equal(resumed.outputs.length, 1);
    assert.equal(accepted.length, 1);

    await provider.generate({ ...input, operationMode: "guided_edit", requestedCount: 1 });
    assert.deepEqual(Object.keys(submissions.at(-1).body).sort(), ["image_urls", "prompt", "size"],
      "reference-guided MidJourney generation also uses the MJ request contract");

    await provider.generate({ ...input, requestedCount: 1, assets: [], modelConfig: { model: "midjourney", size: "auto" } });
    assert.equal(submissions.at(-1).body.size, undefined, "auto leaves the ratio to MidJourney");
    assert.equal(submissions.at(-1).body.image_urls, undefined);
    console.log(JSON.stringify({ ok: true, providerCalls: 0, cases: ["request", "references", "poll", "resume", "guided-edit", "auto-ratio"] }));
  } finally {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await fs.rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
