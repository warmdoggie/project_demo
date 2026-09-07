(function exposeWorkspaceDraftModel(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceDraftModel = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const DRAFT_STATUSES = Object.freeze(["draft", "uploading", "creating", "queued", "save_failed"]);
  const STATUS_SET = new Set(DRAFT_STATUSES);
  const WORKFLOW_TYPES = new Set(["suite", "single", "single_conversation"]);

  function requiredString(value, field) {
    const normalized = String(value || "").trim();
    if (!normalized) throw new TypeError(`${field} is required`);
    return normalized;
  }

  function normalizeDraft(draft = {}) {
    const userId = requiredString(draft.userId, "userId");
    const id = requiredString(draft.id, "id");
    const workflowType = requiredString(draft.workflowType, "workflowType");
    if (!WORKFLOW_TYPES.has(workflowType)) throw new TypeError("workflowType must be suite, single, or single_conversation");
    const status = String(draft.status || "draft");
    if (!STATUS_SET.has(status)) throw new TypeError(`status must be one of: ${DRAFT_STATUSES.join(", ")}`);
    const createdAt = requiredString(draft.createdAt, "createdAt");
    const updatedAt = requiredString(draft.updatedAt || createdAt, "updatedAt");

    return {
      id,
      userId,
      workflowType,
      title: String(draft.title || ""),
      formState: draft.formState && typeof draft.formState === "object" ? draft.formState : {},
      selectedAssets: Array.isArray(draft.selectedAssets) ? [...draft.selectedAssets] : [],
      attachments: Array.isArray(draft.attachments) ? [...draft.attachments] : [],
      status,
      clientSubmissionId: requiredString(draft.clientSubmissionId, "clientSubmissionId"),
      createdAt,
      updatedAt,
      lastViewedAt: String(draft.lastViewedAt || updatedAt),
      ...(draft.serverTaskId ? { serverTaskId: String(draft.serverTaskId) } : {}),
      ...(draft.submissionError ? { submissionError: draft.submissionError } : {})
    };
  }

  function createDraft({ userId, workflowType, now = () => new Date().toISOString(), randomUUID = () => crypto.randomUUID() }) {
    const timestamp = now();
    return normalizeDraft({
      id: randomUUID(),
      userId,
      workflowType,
      title: "",
      formState: {},
      selectedAssets: [],
      attachments: [],
      status: "draft",
      clientSubmissionId: randomUUID(),
      createdAt: timestamp,
      updatedAt: timestamp,
      lastViewedAt: timestamp
    });
  }

  function draftStorageKey(userId, draftId) {
    return `${requiredString(userId, "userId")}:${requiredString(draftId, "draftId")}`;
  }

  return { DRAFT_STATUSES, createDraft, normalizeDraft, draftStorageKey };
}));
