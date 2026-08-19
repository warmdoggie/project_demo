const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const {
  parseArguments,
  planWorkspaceOwnership,
  runWorkspaceOwnershipMigration
} = require("./migrateWorkspaceOwnership");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function reverseObjectKeys(value) {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]));
}

function reverseCollectionRows(database) {
  return Object.fromEntries(Object.entries(database).map(([collection, records]) => [
    collection,
    Array.isArray(records) ? [...records].reverse() : records
  ]));
}

function fixture() {
  return {
    users: [
      { id: "user_a", email: "a@example.com" },
      { id: "user_b", email: "b@example.com" },
      { id: "user_admin", email: "admin@example.com" }
    ],
    tasks: [
      { id: "task_a", createdBy: "user_a", imageUrl: "/images/a.png" },
      { id: "task_email", createdBy: "a@example.com", objectKey: "frame/tasks/email/source.png" },
      { id: "task_missing", imageUrl: "/images/missing.png" },
      { id: "task_owned", createdBy: "user_a", ownerUserId: "user_b", ownershipState: "owned" }
    ],
    referenceAssets: [
      { id: "reference_admin", createdBy: "user_admin", url: "/images/admin.png" },
      { id: "reference_unknown", createdBy: "unknown", objectKey: "frame/references/unknown.png" },
      { id: "reference_missing", thumbnailUrl: "/images/reference-missing.png" }
    ],
    assets: [
      { id: "asset_a", taskId: "task_a", url: "/images/asset-a.png", objectKey: "frame/tasks/task_a/a.png" },
      { id: "asset_orphan", taskId: "task_gone", url: "/images/orphan.png" }
    ],
    generationJobs: [
      {
        id: "job_a",
        taskId: "task_email",
        slots: [
          { id: "slot_a", objectKey: "frame/tasks/task_email/slot-a.png" },
          { id: "slot_b", objectKey: "frame/tasks/task_email/slot-b.png" }
        ]
      },
      { id: "job_orphan", taskId: "task_gone" }
    ],
    generatedVersions: [
      { id: "version_orphan", objectKey: "frame/tasks/task_gone/version.png" }
    ],
    auditLogs: [{ id: "audit_1", actorId: "user_a" }]
  };
}

function byId(database, collection, id) {
  return database[collection].find((record) => record.id === id);
}

function memoryRepository(initial, events = []) {
  const state = { current: clone(initial), writes: 0, reads: 0 };
  return {
    state,
    async readDatabase() {
      state.reads += 1;
      events.push("read");
      return clone(state.current);
    },
    async updateDatabase(updater) {
      state.writes += 1;
      events.push("update");
      state.current = clone(await updater(clone(state.current)));
      return clone(state.current);
    }
  };
}

async function main() {
  let cases = 0;
  const input = fixture();
  const original = clone(input);
  const result = planWorkspaceOwnership(input);

  assert.equal(byId(result.nextDatabase, "tasks", "task_a").ownerUserId, "user_a");
  cases += 1;
  assert.deepEqual(
    { ownerUserId: byId(result.nextDatabase, "tasks", "task_email").ownerUserId, ownershipState: byId(result.nextDatabase, "tasks", "task_email").ownershipState },
    { ownerUserId: null, ownershipState: "legacy-unowned" }
  );
  cases += 1;
  assert.deepEqual(
    ["task_missing", "reference_missing", "reference_unknown"].map((id) => {
      const collection = id.startsWith("task") ? "tasks" : "referenceAssets";
      return byId(result.nextDatabase, collection, id).ownershipState;
    }),
    ["legacy-unowned", "legacy-unowned", "legacy-unowned"]
  );
  cases += 1;
  assert.equal(byId(result.nextDatabase, "tasks", "task_owned").ownerUserId, "user_b");
  cases += 1;
  assert.equal(byId(result.nextDatabase, "referenceAssets", "reference_admin").ownerUserId, "user_admin");
  cases += 1;
  assert.deepEqual(input, original);
  cases += 1;
  assert.deepEqual(
    {
      ids: Object.fromEntries(Object.entries(result.nextDatabase).map(([name, records]) => [name, records.map((record) => record.id)])),
      urls: [byId(result.nextDatabase, "tasks", "task_a").imageUrl, byId(result.nextDatabase, "assets", "asset_a").url],
      keys: [byId(result.nextDatabase, "tasks", "task_email").objectKey, byId(result.nextDatabase, "assets", "asset_a").objectKey]
    },
    {
      ids: Object.fromEntries(Object.entries(original).map(([name, records]) => [name, records.map((record) => record.id)])),
      urls: ["/images/a.png", "/images/asset-a.png"],
      keys: ["frame/tasks/email/source.png", "frame/tasks/task_a/a.png"]
    }
  );
  cases += 1;
  assert.equal(Object.hasOwn(byId(result.nextDatabase, "assets", "asset_a"), "ownerUserId"), false);
  assert.deepEqual(
    result.entries.find((entry) => entry.collection === "assets" && entry.id === "asset_a"),
    {
      collection: "assets",
      id: "asset_a",
      createdBy: null,
      previousOwnerUserId: null,
      nextOwnerUserId: "user_a",
      ownershipState: "owned",
      status: "inherited",
      reason: "inherits ownership through taskId task_a"
    }
  );
  assert.deepEqual(
    {
      nextOwnerUserId: result.entries.find((entry) => entry.id === "job_a").nextOwnerUserId,
      ownershipState: result.entries.find((entry) => entry.id === "job_a").ownershipState
    },
    { nextOwnerUserId: null, ownershipState: "legacy-unowned" }
  );
  cases += 1;
  assert.deepEqual(
    result.entries.filter((entry) => entry.status === "orphaned").map((entry) => entry.id).sort(),
    ["asset_orphan", "job_orphan", "version_orphan"]
  );
  cases += 1;
  assert.deepEqual(result.summary, { matched: 2, quarantined: 4, unchanged: 1, inherited: 2, orphans: 3, ownerChanges: 6 });
  cases += 1;
  const indirectPlan = planWorkspaceOwnership({
    users: [{ id: "user_a" }],
    tasks: [{ id: "task_indirect", createdBy: "user_a" }],
    referenceAssets: [],
    assets: [{ id: "asset_indirect", taskId: "task_indirect" }],
    imageProcessingJobs: [{ id: "image_job_indirect", requestedSourceAssetId: "asset_indirect" }],
    generationJobs: [{ id: "job_indirect", taskId: "task_indirect" }],
    generatedVersions: [{ id: "version_indirect", taskId: "task_indirect" }],
    verificationReports: [{ id: "report_indirect", versionId: "version_indirect" }],
    fidelityRepairContexts: [{ id: "repair_context_indirect", jobId: "job_indirect", sourceVersionId: "version_indirect" }],
    auditLogs: []
  });
  assert.deepEqual(
    ["image_job_indirect", "report_indirect", "repair_context_indirect"].map((id) => {
      const entry = indirectPlan.entries.find((candidate) => candidate.id === id);
      return { id, status: entry.status, nextOwnerUserId: entry.nextOwnerUserId };
    }),
    [
      { id: "image_job_indirect", status: "inherited", nextOwnerUserId: "user_a" },
      { id: "report_indirect", status: "inherited", nextOwnerUserId: "user_a" },
      { id: "repair_context_indirect", status: "inherited", nextOwnerUserId: "user_a" }
    ]
  );
  cases += 1;
  assert.deepEqual(planWorkspaceOwnership(result.nextDatabase).nextDatabase, result.nextDatabase);
  cases += 1;
  assert.deepEqual(planWorkspaceOwnership(clone(input)), result);
  cases += 1;

  assert.deepEqual(parseArguments([]), { mode: "dry-run", checkpoint: "" });
  cases += 1;
  assert.deepEqual(parseArguments(["--dry-run"]), { mode: "dry-run", checkpoint: "" });
  cases += 1;
  const absoluteCheckpoint = path.resolve("ownership-checkpoint.jsonl");
  assert.deepEqual(parseArguments(["--apply", "--checkpoint", absoluteCheckpoint]), { mode: "apply", checkpoint: absoluteCheckpoint });
  cases += 1;
  assert.throws(() => parseArguments(["--apply"]), /absolute --checkpoint/i);
  assert.throws(() => parseArguments(["--apply", "--checkpoint", "relative.jsonl"]), /absolute --checkpoint/i);
  cases += 1;
  assert.throws(() => parseArguments(["--apply", "--dry-run", "--checkpoint", absoluteCheckpoint]), /dry-run or apply/i);
  cases += 1;
  assert.throws(() => parseArguments(["--wat"]), /unknown arguments/i);
  assert.throws(() => parseArguments(["--dry-run", "--dry-run"]), /duplicate/i);
  assert.throws(() => parseArguments(["--apply", "--checkpoint", absoluteCheckpoint, "--checkpoint", absoluteCheckpoint]), /duplicate/i);
  cases += 1;

  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-ownership-migration-"));
  const dryRepository = memoryRepository(input);
  const dryResult = await runWorkspaceOwnershipMigration({ repository: dryRepository });
  assert.equal(dryResult.mode, "dry-run");
  assert.equal(dryRepository.state.writes, 0);
  assert.deepEqual(dryRepository.state.current, input);
  cases += 1;
  const explicitDryRepository = memoryRepository(input);
  const ignoredCheckpoint = path.join(temporaryRoot, "dry-run.jsonl");
  await runWorkspaceOwnershipMigration({ mode: "dry-run", checkpoint: ignoredCheckpoint, repository: explicitDryRepository });
  assert.equal(explicitDryRepository.state.writes, 0);
  await assert.rejects(fs.access(ignoredCheckpoint));
  cases += 1;

  const events = [];
  const applyRepository = memoryRepository(input, events);
  const checkpoint = path.join(temporaryRoot, "apply.jsonl");
  const trackingFs = {
    ...fs,
    async open(...args) {
      const handle = await fs.open(...args);
      return {
        async writeFile(...writeArgs) { events.push("checkpoint-write"); return handle.writeFile(...writeArgs); },
        async appendFile(...appendArgs) { events.push("checkpoint-append"); return handle.appendFile(...appendArgs); },
        async sync() { events.push("checkpoint-sync"); return handle.sync(); },
        async stat() { return handle.stat(); },
        async close() { return handle.close(); }
      };
    }
  };
  await runWorkspaceOwnershipMigration({ mode: "apply", checkpoint, repository: applyRepository, fileSystem: trackingFs });
  assert.equal(applyRepository.state.writes, 1);
  assert(events.indexOf("checkpoint-write") < events.indexOf("checkpoint-sync"));
  assert(events.indexOf("checkpoint-sync") < events.indexOf("update"));
  const checkpointEntries = (await fs.readFile(checkpoint, "utf8")).trim().split("\n").map(JSON.parse);
  assert(checkpointEntries.some((entry) => entry.status === "planned" && entry.previousOwnerUserId === null));
  assert(checkpointEntries.some((entry) => entry.status === "committed"));
  cases += 1;

  await assert.rejects(
    runWorkspaceOwnershipMigration({ mode: "apply", checkpoint, repository: memoryRepository(input) }),
    /already exists/i
  );
  cases += 1;

  const realParent = path.join(temporaryRoot, "real-parent");
  const linkedParent = path.join(temporaryRoot, "linked-parent");
  await fs.mkdir(realParent);
  await fs.symlink(realParent, linkedParent, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(
    runWorkspaceOwnershipMigration({ mode: "apply", checkpoint: path.join(linkedParent, "checkpoint.jsonl"), repository: memoryRepository(input) }),
    /linked checkpoint parent/i
  );

  const swappedRepository = memoryRepository(input);
  let checkpointOpened = false;
  const swappedFs = {
    ...fs,
    async open(...args) {
      const handle = await fs.open(...args);
      checkpointOpened = true;
      return handle;
    },
    async lstat(target) {
      if (checkpointOpened && path.resolve(target) === path.resolve(realParent)) {
        return { isSymbolicLink: () => true, isDirectory: () => true };
      }
      return fs.lstat(target);
    }
  };
  await assert.rejects(
    runWorkspaceOwnershipMigration({
      mode: "apply",
      checkpoint: path.join(realParent, "swapped.jsonl"),
      repository: swappedRepository,
      fileSystem: swappedFs
    }),
    /linked checkpoint parent/i
  );
  assert.equal(swappedRepository.state.writes, 0);

  const lateSwappedRepository = memoryRepository(input);
  const lateCheckpoint = path.join(realParent, "late-swapped.jsonl");
  let checkpointSynced = false;
  const lateSwappedFs = {
    ...fs,
    async open(...args) {
      const handle = await fs.open(...args);
      return {
        async writeFile(...writeArgs) { return handle.writeFile(...writeArgs); },
        async appendFile(...appendArgs) { return handle.appendFile(...appendArgs); },
        async sync() {
          const result = await handle.sync();
          checkpointSynced = true;
          return result;
        },
        async stat() { return handle.stat(); },
        async close() { return handle.close(); }
      };
    },
    async lstat(target) {
      if (checkpointSynced && path.resolve(target) === path.resolve(lateCheckpoint)) {
        return { dev: -1, ino: -1, isSymbolicLink: () => false, isDirectory: () => false };
      }
      return fs.lstat(target);
    }
  };
  await assert.rejects(
    runWorkspaceOwnershipMigration({
      mode: "apply",
      checkpoint: lateCheckpoint,
      repository: lateSwappedRepository,
      fileSystem: lateSwappedFs
    }),
    /checkpoint path changed/i
  );
  assert.equal(lateSwappedRepository.state.writes, 0);
  cases += 1;

  const rerunRepository = memoryRepository(result.nextDatabase);
  const rerunCheckpoint = path.join(temporaryRoot, "rerun.jsonl");
  const rerun = await runWorkspaceOwnershipMigration({ mode: "apply", checkpoint: rerunCheckpoint, repository: rerunRepository });
  assert.equal(rerun.summary.ownerChanges, 0);
  assert.deepEqual(rerunRepository.state.current, result.nextDatabase);
  const recoveryEntries = (await fs.readFile(rerunCheckpoint, "utf8")).trim().split("\n").map(JSON.parse);
  assert(recoveryEntries.every((entry) => Object.hasOwn(entry, "previousOwnerUserId") && Object.hasOwn(entry, "nextOwnerUserId")));

  const reorderedRepository = memoryRepository(input);
  const reorderedRead = reorderedRepository.readDatabase;
  reorderedRepository.readDatabase = async () => {
    const database = await reorderedRead();
    return reorderedRepository.state.reads > 1
      ? reverseCollectionRows(reverseObjectKeys(database))
      : database;
  };
  await runWorkspaceOwnershipMigration({
    mode: "apply",
    checkpoint: path.join(temporaryRoot, "reordered-jsonb.jsonl"),
    repository: reorderedRepository
  });

  const reorderedSlotsRepository = memoryRepository(input);
  const reorderedSlotsRead = reorderedSlotsRepository.readDatabase;
  reorderedSlotsRepository.readDatabase = async () => {
    const database = await reorderedSlotsRead();
    if (reorderedSlotsRepository.state.reads > 1) {
      database.generationJobs.find((job) => job.id === "job_a").slots.reverse();
    }
    return database;
  };
  await assert.rejects(
    runWorkspaceOwnershipMigration({
      mode: "apply",
      checkpoint: path.join(temporaryRoot, "reordered-slots.jsonl"),
      repository: reorderedSlotsRepository
    }),
    /post-commit ownership state/i
  );

  const duplicateIdDatabase = fixture();
  duplicateIdDatabase.tasks[1] = clone(duplicateIdDatabase.tasks[0]);
  const duplicateIdRepository = memoryRepository(duplicateIdDatabase);
  await assert.rejects(
    runWorkspaceOwnershipMigration({
      mode: "apply",
      checkpoint: path.join(temporaryRoot, "duplicate-id.jsonl"),
      repository: duplicateIdRepository
    }),
    /post-commit ownership state/i
  );
  assert.deepEqual(duplicateIdRepository.state.current, duplicateIdDatabase);

  const mixedRepository = memoryRepository(input);
  const originalUpdate = mixedRepository.updateDatabase;
  mixedRepository.updateDatabase = async (updater) => {
    const updated = await originalUpdate(updater);
    mixedRepository.state.current.tasks[0].ownerUserId = null;
    mixedRepository.state.current.tasks[0].ownershipState = "legacy-unowned";
    return updated;
  };
  const mixedCheckpoint = path.join(temporaryRoot, "mixed.jsonl");
  await assert.rejects(
    runWorkspaceOwnershipMigration({ mode: "apply", checkpoint: mixedCheckpoint, repository: mixedRepository }),
    /post-commit ownership state/i
  );
  const mixedEntries = (await fs.readFile(mixedCheckpoint, "utf8")).trim().split("\n").map(JSON.parse);
  assert(mixedEntries.some((entry) => entry.status === "commit-uncertain"));
  cases += 1;

  assert.equal(cases, 25);
  process.stdout.write(`${JSON.stringify({ ok: true, cases })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
