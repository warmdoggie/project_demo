const assert = require("node:assert/strict");
const { createController } = require("../../singleConversationWorkspace");

async function main() {
  const requests = [];
  const polls = new Map();
  let releaseTask;
  let failStop = false;
  const taskGate = new Promise((resolve) => { releaseTask = resolve; });
  const controller = createController({
    createFormData: () => ({ append() {} }),
    request: async (url, { body } = {}) => {
      requests.push({ url, body });
      if (url === "/api/tasks") { await taskGate; return { task: { id: "parallel_task" } }; }
      if (url.endsWith("/assets/upload")) return { assets: [{ id: `asset_${requests.length}` }] };
      if (url.endsWith("/generation-jobs")) return { job: { id: body.prompt.userPrompt } };
      if (url.endsWith("/conversation-stop")) {
        if (failStop) throw new Error("offline");
        return {};
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    pollJob: ({ jobId, signal }) => new Promise((resolve) => { polls.set(jobId, { resolve, signal }); })
  });
  const first = controller.submit({ prompt: "First", turnId: "first" });
  const second = controller.submit({ prompt: "Second", turnId: "second" });
  second.catch(() => {});
  releaseTask();
  await new Promise(setImmediate);
  assert.equal(polls.size, 2, "A second task must start without waiting for the first result");
  assert.equal(requests.filter(({ url }) => url === "/api/tasks").length, 1, "Overlapping initial sends must share one conversation");
  polls.get("Second").resolve({ versions: [{ id: "v2", assetId: "a2" }], assets: [{ id: "a2" }] });
  await second;
  assert.equal(controller.getState().phase, "generating", "Completing one task must keep the other pending");
  const stoppedFirst = assert.rejects(first, (error) => error.name === "AbortError");
  await controller.stop("first");
  assert.equal(polls.get("First").signal.aborted, true);
  assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), ["Second"]);
  assert.equal(requests.at(-1).body.idempotencyKey, "first", "The stop action must target only its own task");
  polls.get("First").resolve({ versions: [{ id: "late" }], assets: [] });
  await stoppedFirst;

  const third = controller.submit({ prompt: "Third", turnId: "third" });
  const fourth = controller.submit({ prompt: "Fourth", turnId: "fourth" });
  await new Promise(setImmediate);
  polls.get("Fourth").resolve({ versions: [{ id: "v4" }], assets: [] });
  await fourth;
  polls.get("Third").resolve({ versions: [{ id: "v3" }], assets: [] });
  await third;
  assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), ["Second", "Third", "Fourth"],
    "Results finishing out of order must stay in submission order");
  const fifth = controller.submit({ prompt: "Fifth", turnId: "fifth" });
  const cancelledFifth = assert.rejects(fifth, (error) => error.name === "AbortError");
  await new Promise(setImmediate);
  failStop = true;
  await assert.rejects(controller.stop("fifth"), /offline/);
  polls.get("Fifth").resolve({ versions: [{ id: "cancelled_fifth" }], assets: [] });
  await cancelledFifth;
  controller.restore({ ...controller.getState(), phase: "ready", pendingTurns: [] });
  assert.equal(controller.getState().pendingTurns[0]?.status, "stop_failed", "A refresh must preserve a failed-stop retry after its poll ends");
  failStop = false;
  await controller.stop("fifth");
  assert.equal(controller.getState().phase, "stopped");
  console.log("Concurrent conversation turns verification passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
