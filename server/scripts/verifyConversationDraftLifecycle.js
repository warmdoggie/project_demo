const assert = require("assert/strict");
const { createConversationNavigation } = require("../../app");
const { createWorkspaceCoordinator } = require("../../workspaceCoordinator");
const { deleteWorkspaceEntry } = require("../../workspaceTaskList");

async function main() {
  const drafts = new Map();
  let active = null;
  let view = "request";
  const store = {
    get: async (_user, id) => drafts.get(id) || null,
    put: async (_user, draft) => drafts.set(draft.id, draft),
    delete: async (_user, id) => drafts.delete(id)
  };
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a", draftStore: store,
    loadServerTask: async (id) => ({ task: { id, workflowType: "single_conversation" } }),
    saveActiveView: async (ref) => { await store.put("user_a", { id: ref.id, workflowType: "single_conversation" }); },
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
