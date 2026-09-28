const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createController } = require(path.join(__dirname, "../../singleConversationWorkspace.js"));
const { createSlots } = require(path.join(__dirname, "../services/generationState.js"));

const projectRoot = path.resolve(__dirname, "../..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const workspace = fs.readFileSync(path.join(projectRoot, "singleConversationWorkspace.js"), "utf8");
const styles = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const singleConversationView = html.slice(html.indexOf('id="singleConversationView"'), html.indexOf('id="historyView"'));

assert.match(singleConversationView, /id="singleConversationCount"/);
assert.match(singleConversationView, /value="4"/);
assert.match(workspace, /requestedCount: Number\(requestedCount\)/);
assert.match(workspace, /slotInputAssetIds/);
assert.match(workspace, /candidates/);
assert.match(workspace, /single-conversation-result-slots/);
assert.match(styles, /\.single-conversation-result-gallery/);
assert.doesNotMatch(html, /multiImagePrototype\.js/);
assert.doesNotMatch(singleConversationView, /data-generation-mode="multi"/);

const mappedSlots = createSlots("job_slot_refs", 2, [["asset_1"], ["asset_2"]]);
assert.deepEqual(mappedSlots.map((slot) => slot.inputAssetIds), [["asset_1"], ["asset_2"]]);

async function verifyControllerCreatesOneTurnWithMultipleCandidates() {
  let generationRequest;
  const request = async (url, options = {}) => {
    if (url === "/api/tasks") return { task: { id: "task_multi" } };
    if (url === "/api/tasks/task_multi/generation-jobs") {
      generationRequest = options.body;
      return { job: { id: "job_multi" } };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId }) => ({
    job: { id: jobId, status: "succeeded", requestedCount: 3, completedCount: 3 },
    versions: [1, 2, 3].map((index) => ({ id: `version_${index}`, jobId, assetId: `asset_${index}`, versionNumber: index })),
    assets: [1, 2, 3].map((index) => ({ id: `asset_${index}`, url: `/asset-${index}.png` }))
  });
  const controller = createController({ request, pollJob });
  await controller.submit({ prompt: "Generate three consistent candidates", requestedCount: 3, modelConfig: { model: "gpt-image-2" } });
  const state = controller.getState();
  assert.equal(generationRequest.requestedCount, 3);
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0].candidates.length, 3);
  controller.selectVersion("version_2");
  assert.equal(controller.getState().latestVersion.id, "version_2");
}

async function verifyControllerReportsSlotFailure() {
  const request = async (url) => {
    if (url === "/api/tasks") return { task: { id: "task_failed" } };
    if (url === "/api/tasks/task_failed/generation-jobs") return { job: { id: "job_failed" } };
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async () => ({
    job: {
      id: "job_failed",
      status: "failed",
      requestedCount: 3,
      completedCount: 0,
      slots: [
        { status: "failed", errorMessage: "APIMart 请求失败：上游拒绝请求" },
        { status: "failed", errorMessage: "APIMart 请求失败：上游拒绝请求" },
        { status: "failed", errorMessage: "APIMart 请求失败：上游拒绝请求" }
      ]
    },
    versions: [],
    assets: []
  });
  const controller = createController({ request, pollJob });
  await assert.rejects(
    controller.submit({ prompt: "Generate three consistent candidates", requestedCount: 3 }),
    /APIMart 请求失败：上游拒绝请求/
  );
  assert.equal(controller.getState().error, "生成失败：APIMart 请求失败：上游拒绝请求");
}

async function verifyControllerMapsOneReferenceToEachSlot() {
  let generationRequest;
  const request = async (url, options = {}) => {
    if (url === "/api/tasks/task_refs/generation-jobs") {
      generationRequest = options.body;
      return { job: { id: "job_refs" } };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId }) => ({
    job: { id: jobId, status: "succeeded", requestedCount: 3, completedCount: 3 },
    versions: [1, 2, 3].map((index) => ({ id: `ref_version_${index}`, jobId, assetId: `ref_asset_${index}`, versionNumber: 1, candidateIndex: index })),
    assets: [1, 2, 3].map((index) => ({ id: `ref_asset_${index}`, url: `/ref-asset-${index}.png` }))
  });
  const controller = createController({
    request,
    pollJob,
    initialState: {
      task: { id: "task_refs" },
      fixedAssets: [{ id: "asset_1" }, { id: "asset_2" }, { id: "asset_3" }],
      latestVersion: { id: "previous_version" },
      latestAsset: { id: "previous_asset" }
    }
  });
  await controller.submit({ prompt: "Turn each product into a white-background image", requestedCount: 3 });
  assert.deepEqual(generationRequest.slotInputAssetIds, [["asset_1"], ["asset_2"], ["asset_3"]]);
}

Promise.all([
  verifyControllerCreatesOneTurnWithMultipleCandidates(),
  verifyControllerReportsSlotFailure(),
  verifyControllerMapsOneReferenceToEachSlot()
]).then(() => {
  console.log("Single-conversation multi-output UI contract passed.");
});
