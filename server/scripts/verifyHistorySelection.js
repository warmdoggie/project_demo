const {
  adoptableSelectedRecords,
  createBatchAdoptionController,
  createBatchDeletionController,
  createState,
  downloadSequential,
  filterRecords
} = require("../../historySelection");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const state = createState();
  const records = [
    { id: "suite-1", imageUrl: "/uploads/suite-1.png" },
    { id: "single-1", imageUrl: "/uploads/single-1.png" },
    { id: "legacy-1", imageUrl: "" }
  ];

  state.toggleVisible(records.slice(0, 2));
  expect(state.snapshot().join(",") === "suite-1,single-1", "Visible downloadable records are selected");
  state.toggleVisible(records.slice(0, 1));
  expect(state.snapshot().join(",") === "single-1", "A fully selected visible group toggles off only that group");
  state.reconcile([records[0], records[2]]);
  expect(state.snapshot().length === 0, "Missing and non-downloadable records are removed during reconciliation");
  state.toggle(records[0].id);
  state.toggle(records[1].id);
  state.clear();
  expect(state.snapshot().length === 0, "Page changes clear every selected history record");

  const downloadRecords = [
    records[0],
    records[1],
    { id: "revision-1", imageUrl: "/uploads/revision-1.png" }
  ];
  const fetched = [];
  const saved = [];
  const result = await downloadSequential(downloadRecords, {
    fetchDownload: async (record) => {
      fetched.push(record.id);
      return { blob: { id: record.id }, fileName: `${record.id}.png` };
    },
    saveBlob: async (blob, fileName) => {
      saved.push(`${blob.id}:${fileName}`);
    },
    wait: async () => undefined
  });
  expect(fetched.join(",") === "suite-1,single-1,revision-1", "Every selected record is fetched independently");
  expect(
    saved.join(",") === "suite-1:suite-1.png,single-1:single-1.png,revision-1:revision-1.png",
    "Every fetched response creates an independent save"
  );
  expect(result.succeeded.join(",") === "suite-1,single-1,revision-1", "All independently saved records succeed");

  const partialSaved = [];
  const partial = await downloadSequential(downloadRecords, {
    fetchDownload: async (record) => {
      if (record.id === "single-1") throw Object.assign(new Error("upstream failed"), { status: 502 });
      return { blob: { id: record.id }, fileName: `${record.id}.png` };
    },
    saveBlob: async (blob) => partialSaved.push(blob.id),
    wait: async () => undefined
  });
  expect(partialSaved.join(",") === "suite-1,revision-1", "A failed record does not prevent later saves");
  expect(
    partial.succeeded.join(",") === "suite-1,revision-1" && partial.failed.length === 1 && partial.failed[0].id === "single-1",
    "Partial failure is reported without aborting later records"
  );

  let fetchCalls = 0;
  let saveCalls = 0;
  const unauthorized = await downloadSequential(downloadRecords, {
    fetchDownload: async () => {
      fetchCalls += 1;
      throw Object.assign(new Error("login required"), { status: 401 });
    },
    saveBlob: async () => {
      saveCalls += 1;
    },
    wait: async () => undefined
  });
  expect(fetchCalls === 1 && saveCalls === 0 && unauthorized.unauthorized, "Authentication failure stops before remaining fetches or saves");

  const adoptionRecords = [
    { id: "suite-new-v1", versionId: "version_suite_v1", mode: "suite", imageUrl: "/suite-v1.png", adoptionEligible: true, hasEverBeenAdopted: false, ownerUserId: "user_a", slotId: "hero" },
    { id: "suite-new-v2", versionId: "version_suite_v2", mode: "suite", imageUrl: "/suite-v2.png", adoptionEligible: true, hasEverBeenAdopted: false, ownerUserId: "user_a", slotId: "hero" },
    { id: "sku-new", versionId: "version_sku", mode: "sku_image", imageUrl: "/sku.png", adoptionEligible: true, hasEverBeenAdopted: false, ownerUserId: "user_a" },
    { id: "single-adopted", versionId: "version_single", mode: "single", imageUrl: "/single.png", adoptionEligible: true, hasEverBeenAdopted: true, ownerUserId: "user_a" },
    { id: "manual", versionId: "version_manual", mode: "single", imageUrl: "/manual.png", adoptionEligible: false, hasEverBeenAdopted: false, ownerUserId: "user_a" },
    { id: "foreign", versionId: "version_foreign", mode: "suite", imageUrl: "/foreign.png", adoptionEligible: true, hasEverBeenAdopted: false, ownerUserId: "user_b" },
    { id: "revision-new", versionId: "version_revision", mode: "revision", imageUrl: "/revision.png", adoptionEligible: true, hasEverBeenAdopted: false, ownerUserId: "user_a" }
  ];
  expect(
    filterRecords(adoptionRecords, { workflow: "sku_image", adoption: "unadopted" }).map(({ id }) => id).join(",") === "sku-new",
    "SKU and unadopted filters combine"
  );
  expect(
    filterRecords(adoptionRecords, { workflow: "all", adoption: "all" }).some(({ id }) => id === "revision-new"),
    "Revision records remain visible through all results"
  );
  expect(
    filterRecords(adoptionRecords, { workflow: "all", adoption: "adopted" }).map(({ id }) => id).join(",") === "single-adopted",
    "Adopted status filter uses historical adoption"
  );
  expect(
    !filterRecords(adoptionRecords, { workflow: "all", adoption: "unadopted" }).some(({ id }) => id === "manual"),
    "Unadopted status excludes records that are not adoption eligible"
  );
  const mixedSelectedIds = new Set(["suite-new-v1", "single-adopted", "manual", "foreign"]);
  expect(
    adoptableSelectedRecords(adoptionRecords, mixedSelectedIds, (record) => record.ownerUserId === "user_a")
      .map(({ id }) => id).join(",") === "suite-new-v1",
    "Only writable, eligible, never-adopted records become candidates"
  );

  const adoptionState = createState();
  ["suite-new-v1", "suite-new-v2", "single-adopted"].forEach((id) => adoptionState.toggle(id));
  let identity = "user_a";
  let context = "history_1";
  const submitted = [];
  const controller = createBatchAdoptionController({
    getIdentityKey: () => identity,
    getContextKey: () => context,
    getRecords: () => adoptionRecords,
    getSelectedIds: () => adoptionState.selectedIds,
    canMutate: (record) => record.ownerUserId === identity,
    submitVersionIds: async (ids) => submitted.push(ids),
    removeSelected: (id) => adoptionState.remove(id)
  });
  const success = await controller.adopt();
  expect(success.status === "succeeded" && success.count === 2, "Batch adoption succeeds atomically");
  expect(submitted[0].join(",") === "version_suite_v1,version_suite_v2", "Different versions of one slot are submitted independently");
  expect(adoptionState.selectedIds.has("single-adopted"), "Non-candidate download selection remains selected");

  const failedState = createState();
  failedState.toggle("suite-new-v1");
  const failedController = createBatchAdoptionController({
    getIdentityKey: () => "user_a",
    getContextKey: () => "history_1",
    getRecords: () => adoptionRecords,
    getSelectedIds: () => failedState.selectedIds,
    canMutate: () => true,
    submitVersionIds: async () => { throw Object.assign(new Error("fidelity blocked"), { status: 409 }); },
    removeSelected: (id) => failedState.remove(id)
  });
  const failed = await failedController.adopt();
  expect(failed.status === "failed" && failed.error.status === 409, "Batch failure is returned to the UI");
  expect(failedState.selectedIds.has("suite-new-v1"), "Batch failure preserves the full selection");

  let resolveStale;
  const staleSubmission = new Promise((resolve) => { resolveStale = resolve; });
  const staleState = createState();
  staleState.toggle("suite-new-v1");
  const staleController = createBatchAdoptionController({
    getIdentityKey: () => identity,
    getContextKey: () => context,
    getRecords: () => adoptionRecords,
    getSelectedIds: () => staleState.selectedIds,
    canMutate: () => true,
    submitVersionIds: async () => staleSubmission,
    removeSelected: (id) => staleState.remove(id)
  });
  identity = "user_a";
  context = "history_1";
  const stalePromise = staleController.adopt();
  const busy = await staleController.adopt();
  expect(busy.status === "busy", "A second request cannot submit while adoption is in progress");
  identity = "user_b";
  staleController.invalidate();
  resolveStale();
  const stale = await stalePromise;
  expect(stale.status === "stale", "An identity change makes the old response stale");
  expect(staleState.selectedIds.has("suite-new-v1"), "A stale success cannot mutate the current selection");

  const deletionState = createState();
  ["suite-new-v1", "single-adopted", "foreign"].forEach((id) => deletionState.toggle(id));
  const deletedSubmissions = [];
  const deletionController = createBatchDeletionController({
    getIdentityKey: () => "user_a",
    getContextKey: () => "history_1",
    getRecords: () => adoptionRecords,
    getSelectedIds: () => deletionState.selectedIds,
    canMutate: (record) => record.ownerUserId === "user_a",
    submitVersionIds: async (ids) => {
      deletedSubmissions.push(ids);
      return { deletedCount: ids.length, storageDeletedCount: 2, storageCleanupFailedCount: 0 };
    },
    removeSelected: (id) => deletionState.remove(id)
  });
  const deletion = await deletionController.remove();
  expect(deletion.status === "succeeded" && deletion.count === 1, "Batch deletion removes writable unadopted selected records");
  expect(deletedSubmissions[0].join(",") === "version_suite_v1", "Batch deletion retains adopted versions and submits persisted version ids");
  expect(deletionState.selectedIds.has("single-adopted"), "Adopted selections remain retained");
  expect(deletionState.selectedIds.has("foreign"), "Read-only selections are never submitted or cleared");

  const failedDeletionState = createState();
  failedDeletionState.toggle("suite-new-v1");
  const failedDeletionController = createBatchDeletionController({
    getIdentityKey: () => "user_a",
    getContextKey: () => "history_1",
    getRecords: () => adoptionRecords,
    getSelectedIds: () => failedDeletionState.selectedIds,
    canMutate: () => true,
    submitVersionIds: async () => { throw Object.assign(new Error("storage unavailable"), { status: 503 }); },
    removeSelected: (id) => failedDeletionState.remove(id)
  });
  const failedDeletion = await failedDeletionController.remove();
  expect(failedDeletion.status === "failed" && failedDeletion.error.status === 503, "Batch deletion reports request failure");
  expect(failedDeletionState.selectedIds.has("suite-new-v1"), "Failed deletion preserves the selection for retry");

  const pendingState = createState();
  pendingState.toggle("pending-delete");
  let pendingSubmission = [];
  const pendingController = createBatchDeletionController({
    getIdentityKey: () => "user_a",
    getContextKey: () => "history_1",
    getRecords: () => [{
      id: "pending-delete", versionId: "version_pending_a", ownerUserId: "user_a",
      status: "deletion_pending", deletionBatchVersionIds: ["version_pending_a", "version_pending_b"]
    }],
    getSelectedIds: () => pendingState.selectedIds,
    canMutate: () => true,
    submitVersionIds: async (ids) => { pendingSubmission = ids; return { deletedCount: 2 }; },
    removeSelected: (id) => pendingState.remove(id)
  });
  await pendingController.remove();
  expect(pendingSubmission.join(",") === "version_pending_a,version_pending_b", "A visible pending item retries its complete persisted deletion batch");

  let staleContext = "history_1";
  const staleFailureController = createBatchDeletionController({
    getIdentityKey: () => "user_a",
    getContextKey: () => staleContext,
    getRecords: () => [adoptionRecords[0]],
    getSelectedIds: () => new Set([adoptionRecords[0].id]),
    canMutate: () => true,
    submitVersionIds: async () => { staleContext = "history_2"; throw new Error("OSS unavailable"); },
    removeSelected: () => undefined
  });
  const staleFailure = await staleFailureController.remove();
  expect(staleFailure.status === "stale" && staleFailure.identityMatches && staleFailure.error.message === "OSS unavailable",
    "A same-identity stale failure remains discoverable and refreshable");

  console.log(JSON.stringify({ ok: true, cases: 30 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
