const fs = require("fs/promises");
const path = require("path");
const { isDeepStrictEqual } = require("util");

const ROOT_COLLECTIONS = new Set(["tasks", "referenceAssets"]);
const NON_CHILD_COLLECTIONS = new Set(["users", "tasks", "referenceAssets", "auditLogs"]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function targetOwner(record, userIds) {
  if (typeof record.ownerUserId === "string" && userIds.has(record.ownerUserId)) {
    return { ownerUserId: record.ownerUserId, ownershipState: "owned", status: "unchanged" };
  }
  if (typeof record.createdBy === "string" && userIds.has(record.createdBy)) {
    return { ownerUserId: record.createdBy, ownershipState: "owned", status: "matched" };
  }
  return { ownerUserId: null, ownershipState: "legacy-unowned", status: "quarantined" };
}

function rootEntry(collection, record, target) {
  return {
    collection,
    id: record.id,
    createdBy: record.createdBy ?? null,
    previousOwnerUserId: record.ownerUserId ?? null,
    nextOwnerUserId: target.ownerUserId,
    ownershipState: target.ownershipState,
    status: target.status,
    reason: target.status === "matched"
      ? "createdBy exactly matches an existing user ID"
      : target.status === "unchanged"
        ? "existing ownerUserId exactly matches an existing user ID"
        : "createdBy does not exactly match an existing user ID"
  };
}

const DIRECT_TASK_CHILD_COLLECTIONS = new Set([
  "generationJobs",
  "generatedVersions",
  "promptOptimizationPlans",
  "promptOptimizationItems",
  "revisionBatches",
  "revisionRequests",
  "reviewRecords",
  "precisionItems",
  "precisionOperations",
  "performanceFeedback"
]);

function childEntry(collection, record, parent) {
  const inherited = Boolean(parent);
  return {
    collection,
    id: record.id,
    createdBy: record.createdBy ?? null,
    previousOwnerUserId: record.ownerUserId ?? null,
    nextOwnerUserId: parent?.ownerUserId ?? null,
    ownershipState: parent?.ownershipState || "legacy-unowned",
    status: inherited ? "inherited" : "orphaned",
    reason: inherited ? parent.reason : "parent workspace root does not exist"
  };
}

function createChildParentResolver(database, tasksById, referencesById) {
  const assetsById = new Map((database.assets || []).map((record) => [record?.id, record]));
  const imageJobsById = new Map((database.imageProcessingJobs || []).map((record) => [record?.id, record]));
  const generationJobsById = new Map((database.generationJobs || []).map((record) => [record?.id, record]));
  const versionsById = new Map((database.generatedVersions || []).map((record) => [record?.id, record]));
  const promptItemsById = new Map((database.promptOptimizationItems || []).map((record) => [record?.id, record]));

  function taskParent(taskId) {
    const task = typeof taskId === "string" ? tasksById.get(taskId) : undefined;
    return task ? { ...task, reason: `inherits ownership through taskId ${taskId}` } : null;
  }

  function referenceParent(referenceId) {
    const reference = typeof referenceId === "string" ? referencesById.get(referenceId) : undefined;
    return reference ? { ...reference, reason: `inherits ownership through referenceAssetId ${referenceId}` } : null;
  }

  function sourceParent(sourceId, seen) {
    if (assetsById.has(sourceId)) return assetParent(assetsById.get(sourceId), seen);
    return referenceParent(sourceId);
  }

  function imageJobParent(job, seen = new Set()) {
    if (!job || seen.has(`job:${job.id}`)) return null;
    const nextSeen = new Set(seen).add(`job:${job.id}`);
    return sourceParent(job.requestedSourceAssetId, nextSeen);
  }

  function assetParent(asset, seen = new Set()) {
    if (!asset || seen.has(`asset:${asset.id}`)) return null;
    const nextSeen = new Set(seen).add(`asset:${asset.id}`);
    const direct = taskParent(asset.taskId);
    if (direct) return direct;
    if (asset.metadata?.sourceCollection === "referenceAssets") {
      return referenceParent(asset.metadata.sourceRecordId);
    }
    return imageJobParent(imageJobsById.get(asset.metadata?.imageProcessingJobId), nextSeen);
  }

  return function resolveChildParent(collection, record) {
    if (collection === "assets") return assetParent(record);
    if (collection === "imageProcessingJobs") return imageJobParent(record);
    if (collection === "verificationReports") {
      const versionParent = taskParent(versionsById.get(record.versionId)?.taskId);
      const promptParent = taskParent(promptItemsById.get(record.promptOptimizationItemId)?.taskId);
      if (versionParent && promptParent && versionParent.id !== promptParent.id) return null;
      return versionParent || promptParent;
    }
    if (collection === "fidelityRepairContexts") {
      return taskParent(generationJobsById.get(record.jobId)?.taskId);
    }
    if (DIRECT_TASK_CHILD_COLLECTIONS.has(collection) || typeof record.taskId === "string") {
      return taskParent(record.taskId);
    }
    return null;
  };
}

function planWorkspaceOwnership(database) {
  const nextDatabase = clone(database);
  const userIds = new Set((nextDatabase.users || [])
    .map((user) => user?.id)
    .filter((id) => typeof id === "string"));
  const entries = [];
  const summary = { matched: 0, quarantined: 0, unchanged: 0, inherited: 0, orphans: 0, ownerChanges: 0 };

  for (const collection of ROOT_COLLECTIONS) {
    const records = Array.isArray(nextDatabase[collection]) ? nextDatabase[collection] : [];
    nextDatabase[collection] = records.map((record) => {
      const target = targetOwner(record, userIds);
      const changed = (record.ownerUserId ?? null) !== target.ownerUserId
        || record.ownershipState !== target.ownershipState;
      summary[target.status] += 1;
      if (changed) summary.ownerChanges += 1;
      entries.push(rootEntry(collection, record, target));
      return { ...record, ownerUserId: target.ownerUserId, ownershipState: target.ownershipState };
    });
  }

  const tasksById = new Map((nextDatabase.tasks || []).map((task) => [task?.id, task]));
  const referencesById = new Map((nextDatabase.referenceAssets || []).map((reference) => [reference?.id, reference]));
  const resolveChildParent = createChildParentResolver(nextDatabase, tasksById, referencesById);
  for (const [collection, records] of Object.entries(nextDatabase)) {
    if (NON_CHILD_COLLECTIONS.has(collection) || !Array.isArray(records)) continue;
    for (const record of records) {
      const entry = childEntry(collection, record, resolveChildParent(collection, record));
      entries.push(entry);
      if (entry.status === "inherited") summary.inherited += 1;
      else summary.orphans += 1;
    }
  }

  return { nextDatabase, entries, summary };
}

function parseArguments(argv) {
  const args = [...argv];
  let apply = false;
  let dryRun = false;
  let checkpoint = "";

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--apply" && !apply) {
      apply = true;
    } else if (argument === "--dry-run" && !dryRun) {
      dryRun = true;
    } else if (argument === "--checkpoint" && !checkpoint) {
      checkpoint = args[index + 1] || "";
      index += 1;
    } else if (["--apply", "--dry-run", "--checkpoint"].includes(argument)) {
      throw new Error(`Duplicate argument: ${argument}`);
    } else {
      throw new Error(`Unknown arguments: ${argument}`);
    }
  }

  if (apply && dryRun) throw new Error("Choose dry-run or apply, not both");
  if (apply && (!checkpoint || !path.isAbsolute(checkpoint))) {
    throw new Error("Apply requires an absolute --checkpoint path");
  }
  if (!apply && checkpoint) throw new Error("Checkpoint is accepted only with apply");
  return { mode: apply ? "apply" : "dry-run", checkpoint };
}

async function assertSafeCheckpointPath(checkpoint, fileSystem) {
  if (!path.isAbsolute(String(checkpoint || ""))) {
    throw new Error("Apply requires an absolute --checkpoint path");
  }

  const parent = path.dirname(checkpoint);
  const parsed = path.parse(parent);
  let current = parsed.root;
  for (const part of parent.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stats = await fileSystem.lstat(current);
    if (stats.isSymbolicLink()) throw new Error(`Linked checkpoint parent is not allowed: ${current}`);
    if (!stats.isDirectory()) throw new Error(`Checkpoint parent is not a directory: ${current}`);
  }
}

async function assertCheckpointPathUnchanged(checkpoint, handle, fileSystem) {
  await assertSafeCheckpointPath(checkpoint, fileSystem);
  const [opened, current] = await Promise.all([handle.stat(), fileSystem.lstat(checkpoint)]);
  if (current.isSymbolicLink() || opened.dev !== current.dev || opened.ino !== current.ino) {
    throw new Error("Checkpoint path changed after exclusive creation");
  }
}

function checkpointLines(entries, status) {
  if (!entries.length) return "";
  return `${entries.map((entry) => JSON.stringify({ ...entry, planStatus: entry.status, status })).join("\n")}\n`;
}

function sameDatabase(left, right) {
  if (!left || !right || typeof left !== "object" || typeof right !== "object") {
    return isDeepStrictEqual(left, right);
  }
  const leftCollections = Object.keys(left);
  const rightCollections = Object.keys(right);
  if (leftCollections.length !== rightCollections.length
    || leftCollections.some((collection) => !Object.hasOwn(right, collection))) return false;

  return leftCollections.every((collection) => {
    const leftRecords = left[collection];
    const rightRecords = right[collection];
    if (!Array.isArray(leftRecords) || !Array.isArray(rightRecords)) {
      return isDeepStrictEqual(leftRecords, rightRecords);
    }
    if (leftRecords.length !== rightRecords.length) return false;
    const leftIds = new Set(leftRecords.map((record) => record?.id));
    const rightById = new Map(rightRecords.map((record) => [record?.id, record]));
    if (leftIds.size !== leftRecords.length || rightById.size !== rightRecords.length
      || rightRecords.some((record) => typeof record?.id !== "string")
      || leftRecords.some((record) => typeof record?.id !== "string" || !rightById.has(record.id))) {
      return false;
    }
    return leftRecords.every((record) => isDeepStrictEqual(record, rightById.get(record.id)));
  });
}

async function runWorkspaceOwnershipMigration(options = {}) {
  const mode = options.mode === "apply" ? "apply" : "dry-run";
  const checkpoint = String(options.checkpoint || "");
  const repository = options.repository;
  const fileSystem = options.fileSystem || fs;
  if (!repository || typeof repository.readDatabase !== "function"
    || (mode === "apply" && typeof repository.updateDatabase !== "function")) {
    throw new Error("Migration repository dependencies are required");
  }

  const database = await repository.readDatabase();
  const plan = planWorkspaceOwnership(database);
  if (mode === "dry-run") return { mode, ...plan };

  await assertSafeCheckpointPath(checkpoint, fileSystem);
  let handle;
  try {
    handle = await fileSystem.open(checkpoint, "wx");
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(`Checkpoint already exists: ${checkpoint}`);
    throw error;
  }

  try {
    await assertSafeCheckpointPath(checkpoint, fileSystem);
    await handle.writeFile(checkpointLines(plan.entries, "planned"), "utf8");
    await handle.sync();
    await assertCheckpointPathUnchanged(checkpoint, handle, fileSystem);

    let updateError;
    try {
      await repository.updateDatabase((current) => {
        if (!sameDatabase(current, database)) throw new Error("Database changed before ownership migration");
        return plan.nextDatabase;
      });
    } catch (error) {
      updateError = error;
    }

    let actual;
    try {
      actual = await repository.readDatabase();
    } catch (error) {
      await handle.appendFile(checkpointLines(plan.entries, "commit-uncertain"), "utf8");
      await handle.sync();
      throw new Error(`Could not verify post-commit ownership state: ${error.message}`);
    }

    if (!sameDatabase(actual, plan.nextDatabase)) {
      if (updateError && sameDatabase(actual, database)) {
        await handle.appendFile(checkpointLines(plan.entries, "failed"), "utf8");
        await handle.sync();
        throw updateError;
      }
      await handle.appendFile(checkpointLines(plan.entries, "commit-uncertain"), "utf8");
      await handle.sync();
      throw new Error("Post-commit ownership state does not exactly match the plan");
    }

    await handle.appendFile(checkpointLines(plan.entries, "committed"), "utf8");
    await handle.sync();
    return { mode, ...plan };
  } finally {
    await handle.close();
  }
}

async function runCli(argv = process.argv.slice(2)) {
  const parsed = parseArguments(argv);
  const repository = require("../repositories/storageRepository");
  if (repository.getStorageDriverName() !== "postgres") {
    throw new Error("Workspace ownership migration requires PostgreSQL storage");
  }
  return runWorkspaceOwnershipMigration({ ...parsed, repository });
}

if (require.main === module) {
  runCli().then((result) => {
    process.stdout.write(`${JSON.stringify({ mode: result.mode, summary: result.summary, entries: result.entries })}\n`);
  }).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArguments,
  planWorkspaceOwnership,
  runCli,
  runWorkspaceOwnershipMigration
};
