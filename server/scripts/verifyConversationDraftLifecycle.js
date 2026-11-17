const assert = require("assert/strict");
const { createConversationNavigation, createGenerationWorkflowEntry } = require("../../app");
const { createWorkspaceCoordinator } = require("../../workspaceCoordinator");
const { deleteWorkspaceEntry } = require("../../workspaceTaskList");
const draftModel = require("../../workspaceDraftModel");

async function verifyEmptyConversationReuse() {
  const drafts = new Map();
  let visible = null;
  let saveFailure = null;
  let saveGate = null;
  let onSaveStarted = () => {};
  const store = {
    list: async (userId) => [...drafts.values()].filter((draft) => draft.userId === userId),
    get: async (userId, id) => drafts.get(id)?.userId === userId ? drafts.get(id) : null,
    put: async (_userId, draft) => drafts.set(draft.id, draft),
    delete: async (_userId, id) => drafts.delete(id)
  };
  const options = {
    currentUserId: "user_a", draftStore: store,
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async (ref) => {
      if (saveFailure) throw saveFailure;
      onSaveStarted();
      if (saveGate) await saveGate;
      const draft = await store.get("user_a", ref.id);
      await store.put("user_a", { ...draft, ...visible });
    },
    renderWorkspace: async (draft) => { visible = structuredClone(draft); }
  };
  let coordinator = createWorkspaceCoordinator(options);
  const launch = createGenerationWorkflowEntry({ getCoordinator: () => coordinator });
  const first = await coordinator.createDraft("single_conversation");
  const reopened = await launch("single_conversation");
  assert.equal(reopened.id, first.id, "Reopening an untouched conversation must reuse its empty draft");
  const rapid = await Promise.all(Array.from({ length: 8 }, () => launch("single_conversation")));
  assert.ok(rapid.every((draft) => draft.id === first.id), "Rapid repeated entry must reuse one empty conversation");
  assert.equal(drafts.size, 1);

  visible.formState = { promptText: "Unsaved product request" };
  const next = await coordinator.createDraft("single_conversation");
  assert.notEqual(next.id, first.id, "A conversation with an unsaved prompt must be preserved separately");
  assert.equal(drafts.get(first.id).formState.promptText, "Unsaved product request");
  await coordinator.dispose();
  coordinator = createWorkspaceCoordinator(options);
  assert.equal((await coordinator.createDraft("single_conversation")).id, next.id,
    "Reopening after a fresh session must reuse the persisted empty conversation");

  const seed = (id, changes = {}) => {
    const draft = { ...draftModel.createDraft({ userId: "user_a", workflowType: "single_conversation" }), id, ...changes };
    drafts.set(id, draft);
    return draft;
  };
  seed("old_empty", { title: "未命名对话式单图", formState: {
    promptText: "  ", model: "gpt-image-2", conversationState: {
      fixedFiles: [], fixedAssets: [], turns: [], task: null, latestVersion: null,
      latestAsset: null, selectedVersionId: null, editRegion: null, phase: "idle", error: ""
    }
  } });
  const protectedDrafts = [
    seed("named", { title: "My product" }),
    seed("text", { formState: { promptText: "Keep this prompt" } }),
    seed("attachment", { attachments: [new Blob(["image"])] }),
    seed("selected", { selectedAssets: ["asset_a"] }),
    seed("image", { formState: { conversationState: { fixedFiles: [{ id: "image_a" }] } } }),
    seed("asset", { formState: { conversationState: { fixedAssets: [{ id: "asset_a" }] } } }),
    seed("turn", { formState: { conversationState: { turns: [{ prompt: "Previous request" }] } } }),
    seed("generated", { formState: { conversationState: { latestVersion: { id: "version_a" } } } }),
    seed("task", { formState: { conversationState: { task: { id: "task_a" } } } }),
    seed("failed", { status: "save_failed", serverTaskId: "task_failed" }),
    seed("uploading", { status: "uploading" }),
    seed("other_workflow", { workflowType: "single" }),
    seed("other_user", { userId: "user_b" })
  ];
  await coordinator.createDraft("single_conversation");
  assert.equal(drafts.has("old_empty"), false, "Previously accumulated empty drafts must collapse to one");
  assert.equal(drafts.size, protectedDrafts.length + 2, "Only one empty draft and all meaningful drafts should remain");
  for (const draft of protectedDrafts) assert.deepEqual(drafts.get(draft.id), draft, `Preserve ${draft.id}`);

  const submitted = await coordinator.createDraft("single_conversation", {
    title: "New request", formState: { promptText: "Generate the attached product", conversationState: { fixedFiles: [{ id: "product" }] } }
  });
  assert.equal(submitted.formState.promptText, "Generate the attached product",
    "First-send draft creation must retain the full supplied projection");
  assert.equal(submitted.formState.conversationState.fixedFiles[0].id, "product");

  saveFailure = new Error("Draft storage unavailable");
  const existingIds = [...drafts.keys()];
  await assert.rejects(() => launch("single_conversation"), /Draft storage unavailable/);
  assert.deepEqual([...drafts.keys()], existingIds, "A failed active save must not create or delete any drafts");
  assert.equal(coordinator.getActiveRef().id, submitted.id, "Save failure must keep the original conversation attached");
  saveFailure = null;

  let releaseSave;
  saveGate = new Promise((resolve) => { releaseSave = resolve; });
  const saveStarted = new Promise((resolve) => { onSaveStarted = resolve; });
  const opening = launch("single_conversation");
  await saveStarted;
  const switching = coordinator.activate({ source: "local-draft", id: first.id, workflowType: "single_conversation" });
  releaseSave();
  await Promise.all([opening, switching]);
  assert.equal(coordinator.getActiveRef().id, first.id,
    "A new conversation must not override a later task selection while the old draft is saving");
  saveGate = null;
  await coordinator.dispose();
}

async function main() {
  await verifyEmptyConversationReuse();
  const drafts = new Map();
  let active = null;
  let view = "request";
  const store = {
    list: async () => [...drafts.values()],
    get: async (_user, id) => drafts.get(id) || null,
    put: async (_user, draft) => drafts.set(draft.id, draft),
    delete: async (_user, id) => drafts.delete(id)
  };
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a", draftStore: store,
    loadServerTask: async (id) => ({ task: { id, workflowType: "single_conversation" } }),
    saveActiveView: async (ref) => { await store.put("user_a", await store.get("user_a", ref.id)); },
    renderWorkspace: async (_workspace, context) => { active = context.workspaceRef; view = "singleConversation"; }
  });
  const navigate = createConversationNavigation({
    getCoordinator: () => coordinator,
    getActiveRef: () => active,
    listEntries: async () => [...drafts.values()].map((draft) => ({ ...draft, source: "local-draft" })),
    showEmpty: async () => { await coordinator.deactivate(); active = null; view = "singleConversation"; }
  });
  await navigate();
  await navigate();
  assert.equal(drafts.size, 0, "Opening an empty conversation module must not persist drafts");
  assert.equal(view, "singleConversation");

  const draft = await coordinator.createDraft("single_conversation", {
    title: "My product", formState: { promptText: "My product" }
  });
  assert.equal(draft.formState.promptText, "My product", "First-send draft creation must preserve the typed prompt");
  active = null; // A fresh login has no active attachment.
  await navigate();
  assert.equal(active.id, draft.id, "Reentry must restore an existing conversation");
  assert.equal(drafts.size, 1);

  await deleteWorkspaceEntry({
    remove: () => store.delete("user_a", active.id),
    discard: () => coordinator.discard(active),
    commit: async () => {
      await coordinator.deactivate();
      assert.equal(drafts.size, 0, "The deleted draft must stay absent while the view commits deletion");
    },
    onDeleted: async () => { active = null; view = "singleConversation"; },
    refresh: async () => {}
  });
  assert.equal(drafts.size, 0, "Deletion must revoke the attachment before any view save can recreate it");
  await navigate();
  assert.equal(drafts.size, 0, "Reopening after deletion must not create a replacement empty draft");
  assert.equal(view, "singleConversation");
  await coordinator.dispose();
  process.stdout.write("Conversation draft lifecycle passed\n");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
