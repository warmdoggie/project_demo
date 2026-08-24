const assert = require("assert/strict");
const {
  bindWorkspaceCreationActions,
  createWorkspaceCoordinator
} = require("../../workspaceCoordinator");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function verifySwitchIsolation() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "single" }]
  ]);
  const slowTask = deferred();
  const loadStarted = deferred();
  const renderedIds = [];
  const savedIds = [];
  const taskSignals = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id, { signal }) => {
      taskSignals.push({ id, signal });
      signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        slowTask.reject(error);
      }, { once: true });
      loadStarted.resolve();
      return slowTask.promise;
    },
    saveActiveView: async (ref) => savedIds.push(ref.id),
    renderWorkspace: async (workspace) => renderedIds.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  const slow = coordinator.activate({ source: "server-task", id: "task_a" });
  await loadStarted.promise;
  await coordinator.activate({ source: "local-draft", id: "draft_b" });
  await slow;

  assert.deepEqual(renderedIds, ["draft_a", "draft_b"]);
  assert.deepEqual(savedIds, ["draft_a"]);
  assert.equal(taskSignals[0].signal.aborted, true);
  coordinator.dispose();
}

async function verifyQueuedHandoff() {
  const drafts = new Map([
    ["draft_ok", { id: "draft_ok", userId: "user_a", workflowType: "suite", status: "creating" }],
    ["draft_fail", { id: "draft_fail", userId: "user_a", workflowType: "single", status: "creating" }]
  ]);
  const deleted = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => {
        deleted.push(id);
        drafts.delete(id);
      }
    },
    loadServerTask: async (id) => {
      if (id === "task_fail") throw new Error("task is not readable yet");
      return { id };
    },
    saveActiveView: async () => {},
    renderWorkspace: async () => {}
  });

  await coordinator.markQueued("draft_ok", "task_ok");
  assert.deepEqual(deleted, ["draft_ok"]);
  assert.equal(drafts.has("draft_ok"), false);

  await assert.rejects(() => coordinator.markQueued("draft_fail", "task_fail"), /not readable/);
  assert.equal(drafts.has("draft_fail"), true);
  assert.equal(drafts.get("draft_fail").status, "save_failed");
  assert.match(drafts.get("draft_fail").submissionError.message, /not readable/);
}

async function verifyWorkspaceCreationActions() {
  assert.equal(
    typeof bindWorkspaceCreationActions,
    "function",
    "Workspace creation actions must expose guest feedback and authenticated creation behavior"
  );
  const createButton = () => ({
    onclick: null,
    click() {
      return this.onclick?.();
    }
  });
  const suiteButton = createButton();
  const singleButton = createButton();
  const unavailableWorkflows = [];
  const createdWorkflows = [];
  let coordinator = null;

  bindWorkspaceCreationActions({
    suiteButton,
    singleButton,
    getCoordinator: () => coordinator,
    onUnavailable: (workflowType) => unavailableWorkflows.push(workflowType)
  });

  await suiteButton.click();
  await singleButton.click();
  assert.deepEqual(unavailableWorkflows, ["suite", "single"]);

  coordinator = {
    async createDraft(workflowType) {
      createdWorkflows.push(workflowType);
    }
  };
  await suiteButton.click();
  await singleButton.click();
  assert.deepEqual(createdWorkflows, ["suite", "single"]);
}

async function main() {
  await verifySwitchIsolation();
  await verifyQueuedHandoff();
  await verifyWorkspaceCreationActions();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 11 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
