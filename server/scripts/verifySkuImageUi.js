const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createController } = require("../../skuImageWorkspace.js");

class TestFormData {
  constructor() {
    this.entries = [];
  }

  append(name, value) {
    this.entries.push([name, value]);
  }
}

function createFailureScenario() {
  const requests = [];
  const failures = { task: 0, upload: 0, generation: 0 };
  const jobs = new Map();
  let taskCount = 0;
  const request = async (url, options = {}) => {
    requests.push({ url, method: options.method, body: options.body });
    if (url === "/api/tasks") {
      if (failures.task > 0) {
        failures.task -= 1;
        throw new Error("task creation failed");
      }
      taskCount += 1;
      return { task: { id: `task_${String.fromCharCode(64 + taskCount)}` } };
    }
    const upload = url.match(/^\/api\/tasks\/(task_[A-Z])\/assets\/upload$/);
    if (upload) {
      if (failures.upload > 0) {
        failures.upload -= 1;
        throw new Error("upload failed");
      }
      return { assets: [{ id: `${upload[1]}_asset` }] };
    }
    if (/^\/api\/sku-images\/task_[A-Z]\/prefill$/.test(url)) return { suggestions: {} };
    const generation = url.match(/^\/api\/sku-images\/(task_[A-Z])\/generations$/);
    if (generation) {
      if (failures.generation > 0) {
        failures.generation -= 1;
        throw new Error("generation creation failed");
      }
      return {
        jobs: options.body.kinds.map((kind) => {
          const job = { id: `${generation[1]}_${kind}_job` };
          jobs.set(job.id, { taskId: generation[1], kind });
          return { kind, job };
        })
      };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    if (/^\/api\/sku-images\/task_[A-Z]\/selection$/.test(url)) return { versions: options.body.versionIds };
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId, fetchJob, onUpdate }) => {
    const context = jobs.get(jobId);
    assert.ok(context, `Missing job context for ${jobId}`);
    await fetchJob(jobId);
    const detail = {
      job: { id: jobId, status: "succeeded" },
      versions: [{ id: `${context.taskId}_${context.kind}_v1`, assetId: `${context.taskId}_${context.kind}_asset` }],
      assets: [{ id: `${context.taskId}_${context.kind}_asset`, url: `/${context.taskId}_${context.kind}.png` }]
    };
    onUpdate(detail);
    return detail;
  };
  return {
    controller: createController({ request, pollJob, createFormData: () => new TestFormData() }),
    failures,
    requests
  };
}

function enterConfirmedFacts(controller) {
  controller.setField("productType", "唇釉");
  controller.setField("skuName", "04 Watermelon");
  controller.setField("colorDescription", "watermelon red");
  controller.setField("textureType", "水润镜面");
  controller.confirmFacts();
}

async function verifyFileReplacementStartsCleanTask() {
  const { controller, requests } = createFailureScenario();
  controller.setFiles([{ name: "task-a.png" }]);
  await controller.prepare();
  enterConfirmedFacts(controller);
  controller.setIncludeModel(true);
  await controller.generate();
  controller.select("texture", "task_A_texture_v1");
  controller.select("model", "task_A_model_v1");

  controller.setFiles([{ name: "task-b.png" }]);
  assert.deepEqual(controller.getState().selected, { texture: null, model: null });
  assert.deepEqual(controller.getState().groups.texture.versions, []);
  assert.deepEqual(controller.getState().groups.model.versions, []);
  await controller.prepare();
  assert.equal(controller.getState().taskId, "task_B");
  await assert.rejects(controller.save(), /请选择/);
  assert.equal(requests.filter((item) => item.url.endsWith("/selection")).length, 0);

  enterConfirmedFacts(controller);
  controller.setIncludeModel(false);
  await controller.generate();
  controller.select("texture", "task_B_texture_v1");
  await controller.save();
  const selection = requests.find((item) => item.url === "/api/sku-images/task_B/selection");
  assert.deepEqual(selection.body.versionIds, ["task_B_texture_v1"]);
}

async function verifyPrepareFailureCanRetry() {
  for (const failurePoint of ["task", "upload"]) {
    const { controller, failures } = createFailureScenario();
    controller.setFiles([{ name: `${failurePoint}.png` }]);
    controller.setField("skuName", "Retry SKU");
    failures[failurePoint] = 1;
    await assert.rejects(controller.prepare(), new RegExp(failurePoint === "task" ? "task creation failed" : "upload failed"));
    assert.notEqual(controller.getState().phase, "preparing");
    assert.match(controller.getState().message, /failed/);
    assert.equal(controller.getState().facts.skuName, "Retry SKU");
    await controller.prepare();
    assert.equal(controller.getState().phase, "ready");
    assert.equal(controller.getState().assets.length, 1);
  }
}

async function verifyGenerationCreationFailureCanRetry() {
  const { controller, failures } = createFailureScenario();
  controller.setFiles([{ name: "generation.png" }]);
  await controller.prepare();
  enterConfirmedFacts(controller);
  controller.setIncludeModel(true);
  await controller.generate();
  controller.select("model", "task_A_model_v1");
  const modelVersions = controller.getState().groups.model.versions;

  failures.generation = 1;
  await assert.rejects(controller.regenerate("texture"), /generation creation failed/);
  assert.notEqual(controller.getState().phase, "generating");
  assert.equal(controller.getState().groups.texture.phase, "failed");
  assert.match(controller.getState().groups.texture.error, /generation creation failed/);
  assert.equal(controller.getState().groups.model.phase, "ready");
  assert.deepEqual(controller.getState().groups.model.versions, modelVersions);
  assert.equal(controller.getState().selected.model, "task_A_model_v1");

  await controller.regenerate("texture");
  assert.equal(controller.getState().groups.texture.phase, "ready");
  assert.equal(controller.getState().groups.texture.versions.length, 1);
}

async function main() {
  const requests = [];
  let failModelPoll = false;
  let failSave = false;
  const request = async (url, options = {}) => {
    requests.push({ url, method: options.method, body: options.body });
    if (url === "/api/tasks") return { task: { id: "task_1" } };
    if (url === "/api/tasks/task_1/assets/upload") return { assets: [{ id: "asset_primary" }, { id: "asset_angle" }] };
    if (url === "/api/sku-images/task_1/prefill") return { suggestions: { colorDescription: "watermelon red" } };
    if (url === "/api/sku-images/task_1/generations") {
      return { jobs: options.body.kinds.map((kind) => ({ kind, job: { id: `${kind}_job` } })) };
    }
    if (url.startsWith("/api/generation-jobs/")) return {};
    if (url === "/api/sku-images/task_1/selection") {
      if (failSave) throw new Error("save failed");
      return { versions: options.body.versionIds };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId, fetchJob, onUpdate }) => {
    const kind = jobId.replace("_job", "");
    const detail = failModelPoll && kind === "model"
      ? { job: { id: jobId, status: "failed" }, versions: [], assets: [] }
      : {
        job: { id: jobId, status: "succeeded" },
        versions: [{ id: `${kind}_v1` }, { id: `${kind}_v2` }],
        assets: [{ id: `${kind}_asset` }]
      };
    await fetchJob(jobId);
    onUpdate(detail);
    return detail;
  };
  const controller = createController({ request, pollJob, createFormData: () => new TestFormData() });
  const primaryFile = { name: "primary.png" };
  const angleFile = { name: "angle.png" };
  const ignoredThirdFile = { name: "ignored.png" };

  controller.setFiles([primaryFile, angleFile, ignoredThirdFile]);
  await controller.prepare();
  assert.equal(controller.getState().assets.length, 2);
  assert.equal(controller.getState().facts.colorDescription, "watermelon red");
  assert.equal(requests.find((item) => item.url.endsWith("/assets/upload")).body.entries.filter(([name]) => name === "files").length, 2);

  controller.setFiles([{ name: "replacement.png" }]);
  assert.equal(controller.getState().taskId, null);
  assert.deepEqual(controller.getState().assets, []);
  await assert.rejects(controller.generate(), /确认/);
  await controller.prepare();
  assert.equal(controller.getState().factsConfirmed, false);

  await assert.rejects(controller.generate(), /确认/);
  controller.setField("productType", "唇釉");
  controller.setField("skuName", "04 Watermelon");
  controller.setField("colorDescription", "confirmed mauve");
  controller.setField("textureType", "水润镜面");
  controller.confirmFacts();
  await controller.prepare();
  assert.equal(controller.getState().facts.colorDescription, "watermelon red");
  assert.equal(controller.getState().factsConfirmed, false);
  await assert.rejects(controller.generate(), /确认/);
  controller.confirmFacts();
  controller.setIncludeModel(true);
  await controller.generate();
  assert.deepEqual(requests.find((item) => item.url.endsWith("/generations")).body.kinds, ["texture", "model"]);
  assert.equal(controller.getState().groups.texture.versions.length, 2);
  assert.equal(controller.getState().groups.model.versions.length, 2);

  controller.select("texture", "texture_v1");
  controller.select("texture", "texture_v2");
  assert.equal(controller.getState().selected.texture, "texture_v2");
  controller.select("model", "model_v1");
  await controller.save();
  assert.deepEqual(requests.at(-1).body.versionIds, ["texture_v2", "model_v1"]);

  failSave = true;
  await assert.rejects(controller.save(), /save failed/);
  assert.deepEqual(controller.getState().selected, { texture: "texture_v2", model: "model_v1" });
  failSave = false;

  const modelVersions = controller.getState().groups.model.versions;
  await controller.regenerate("texture");
  assert.deepEqual(requests.find((item) => item.url.endsWith("/generations") && item.body.kinds.length === 1).body.kinds, ["texture"]);
  assert.equal(controller.getState().selected.texture, null);
  assert.equal(controller.getState().selected.model, "model_v1");
  assert.deepEqual(controller.getState().groups.model.versions, modelVersions);
  assert.throws(() => controller.select("texture", "missing_version"), /current group/);
  const textureVersions = controller.getState().groups.texture.versions;
  failModelPoll = true;
  await controller.regenerate("model");
  assert.deepEqual(controller.getState().groups.texture.versions, textureVersions);
  assert.equal(controller.getState().groups.model.phase, "failed");

  controller.setField("colorDescription", "changed red");
  assert.equal(controller.getState().factsConfirmed, false);

  controller.select("texture", "texture_v1");
  controller.setFiles([{ name: "new-primary.png" }]);
  assert.deepEqual(controller.getState().selected, { texture: null, model: null });
  await assert.rejects(controller.save(), /重新上传/);

  await verifyFileReplacementStartsCleanTask();
  await verifyPrepareFailureCanRetry();
  await verifyGenerationCreationFailureCanRetry();

  const root = path.join(__dirname, "../..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const workspaceSource = fs.readFileSync(path.join(root, "skuImageWorkspace.js"), "utf8");
  const serverSource = fs.readFileSync(path.join(root, "server/index.js"), "utf8");
  for (const required of [
    'class="method-home-layout"', 'class="method-creation-zone"', 'class="method-tool-zone"',
    'data-method="productLibrary"', 'data-method="skuImage"', 'id="skuImageView"',
    'id="skuImageFiles"', 'id="skuImageProductType"', 'id="skuImageSkuName"',
    'id="skuImageColorDescription"', 'id="skuImageColorValue"', 'id="skuImageTextureType"',
    'id="skuImageNotes"', 'id="skuImageConfirmFacts"', 'id="skuImageIncludeModel"',
    'id="skuImageGenerate"', 'id="skuImageTextureResults"', 'id="skuImageModelResults"',
    'id="skuImageSave"', 'aria-live="polite"', 'src="skuImageWorkspace.js"'
  ]) assert.ok(html.includes(required), `Missing SKU image UI contract: ${required}`);
  assert.ok(styles.includes(".method-home-layout"));
  assert.ok(styles.includes(".tool-method > p"));
  assert.ok(styles.includes(".sku-image-layout"));
  assert.ok(styles.includes(".sku-image-candidate.is-selected"));
  assert.ok(styles.includes("@media (max-width: 900px)"));
  assert.ok(appSource.includes("skuImage:"));
  assert.ok(appSource.includes('method === "productLibrary" || method === "skuImage"'));
  assert.ok(appSource.includes('sku_image: "AI SKU 图'));
  for (const id of ["skuImageSkuName", "skuImageRetryTexture", "skuImageRetryModel", "skuImageTextureResults", "skuImageModelResults"]) {
    assert.ok(workspaceSource.includes(id), `Workspace adapter does not bind #${id}`);
  }
  assert.ok(serverSource.includes('"/skuImageWorkspace.js"'));

  console.log(JSON.stringify({ ok: true, cases: 71 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
