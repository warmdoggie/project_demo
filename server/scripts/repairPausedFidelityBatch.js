const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { summarizeSlots } = require("../services/generationState");
const { buildPromptSuiteTaskView } = require("../services/promptSuiteTaskView");

const TARGET_JOB_IDS = Object.freeze([
  "job_1785570149044_bcb9a10c3968",
  "job_1785570148245_337d29033275",
  "job_1785570147373_8c80a9832f75",
  "job_1785570146471_006e963c7fac",
  "job_1785570145576_8d1ed1ec268f",
  "job_1785570144638_8aed20c802fd"
]);

function fail(message, jobId) {
  throw new Error(jobId ? `${message}: ${jobId}` : message);
}

function inspectTargets(db, targetJobIds = TARGET_JOB_IDS) {
  const ids = [...new Set(targetJobIds)];
  if (ids.length !== TARGET_JOB_IDS.length
    || TARGET_JOB_IDS.some((id) => !ids.includes(id))
    || ids.some((id) => !TARGET_JOB_IDS.includes(id))) {
    fail("修复目标必须精确匹配已批准的 6 个 Job ID");
  }
  const targets = ids.map((id) => {
    const job = db.generationJobs?.find((candidate) => candidate.id === id);
    if (!job) fail("未找到目标 Job", id);
    if (String(job.modelConfig?.provider || "").trim().toLowerCase() !== "apimart") fail("目标 Job 不是 APIMart 任务", id);
    if (job.status !== "manual_review_required") fail("目标 Job 不再处于人工复核状态", id);
    if (!Array.isArray(job.slots) || job.slots.length !== 1) fail("目标 Job 必须恰好包含一个 Slot", id);
    const slot = job.slots[0];
    if (slot.status !== "manual_review_required") fail("目标 Slot 不再处于人工复核状态", id);
    if (!slot.assetId || !slot.versionId) fail("目标 Slot 缺少 Asset 或 Version", id);
    const asset = db.assets?.find((candidate) => candidate.id === slot.assetId);
    const version = db.generatedVersions?.find((candidate) => candidate.id === slot.versionId);
    if (!asset) fail("目标 Asset 不存在", id);
    if (!version) fail("目标 Version 不存在", id);
    if (version.jobId !== job.id || version.assetId !== asset.id) fail("Version、Job 与 Asset 关联不匹配", id);
    if (asset.taskId !== job.taskId || version.taskId !== job.taskId) fail("Asset 或 Version 不属于目标 Task", id);
    const item = db.promptOptimizationItems?.find((candidate) => candidate.id === job.promptOptimizationItemId);
    if (!item || item.taskId !== job.taskId) fail("目标 Job 缺少同一 Task 的套图条目", id);
    return { job, slot, version, asset, item };
  });
  const taskIds = [...new Set(targets.map((target) => target.job.taskId))];
  if (taskIds.length !== 1) fail("6 个目标 Job 不属于同一个 Task");
  const task = db.tasks?.find((candidate) => candidate.id === taskIds[0]);
  if (!task) fail("目标 Task 不存在");
  if (new Set(targets.map((target) => target.item.id)).size !== TARGET_JOB_IDS.length) {
    fail("6 个目标 Job 未对应 6 个独立套图条目");
  }
  return { task, targets };
}

function repairTargets(db, inspection, now = new Date().toISOString()) {
  const targetJobIds = new Set(inspection.targets.map((target) => target.job.id));
  const targetVersionIds = new Set(inspection.targets.map((target) => target.version.id));
  const generationJobs = db.generationJobs.map((job) => {
    if (!targetJobIds.has(job.id)) return job;
    const slots = job.slots.map((slot) => ({
      ...slot,
      status: "succeeded",
      verificationStatus: "not_required",
      failureCategory: undefined,
      errorMessage: undefined,
      lastErrorMessage: undefined,
      completedAt: slot.completedAt || now
    }));
    return { ...job, slots, ...summarizeSlots(slots) };
  });
  return {
    ...db,
    tasks: db.tasks.map((task) => task.id === inspection.task.id
      ? { ...task, status: "generated", updatedAt: now }
      : task),
    generationJobs,
    generatedVersions: db.generatedVersions.map((version) => targetVersionIds.has(version.id)
      ? { ...version, verificationStatus: "not_required" }
      : version)
  };
}

function assertPromptSuiteProjection(db, taskId) {
  const view = buildPromptSuiteTaskView({
    jobs: db.generationJobs.filter((job) => job.taskId === taskId),
    items: db.promptOptimizationItems.filter((item) => item.taskId === taskId),
    versions: db.generatedVersions.filter((version) => version.taskId === taskId)
  });
  const targetEntries = view?.entries?.filter((entry) => TARGET_JOB_IDS.includes(entry.jobId)) || [];
  if (targetEntries.length !== TARGET_JOB_IDS.length
    || targetEntries.some((entry) => entry.status !== "succeeded" || entry.verificationStatus !== "not_required")) {
    fail("修复后的套图投影状态不完整");
  }
}

function summary(inspection, mode) {
  return {
    ok: true,
    mode,
    taskId: inspection.task.id,
    targets: inspection.targets.map(({ job, slot, version, asset }) => ({
      jobId: job.id,
      jobStatus: job.status,
      slotId: slot.id,
      slotStatus: slot.status,
      versionId: version.id,
      verificationStatus: version.verificationStatus,
      assetId: asset.id,
      upstreamTaskId: slot.upstreamTaskId || null,
      verificationReportId: slot.verificationReportId || version.verificationReportId || null
    }))
  };
}

async function main() {
  require("../config/env");
  const apply = process.argv.includes("--apply");
  const before = await readDatabase();
  const inspection = inspectTargets(before);
  if (!apply) {
    console.log(JSON.stringify(summary(inspection, "dry-run"), null, 2));
    return;
  }
  const preserved = {
    assets: JSON.stringify(before.assets),
    reports: JSON.stringify(before.verificationReports),
    audits: JSON.stringify(before.auditLogs)
  };
  await updateDatabase((current) => {
    const currentInspection = inspectTargets(current);
    const repaired = repairTargets(current, currentInspection);
    assertPromptSuiteProjection(repaired, currentInspection.task.id);
    return repaired;
  });
  const after = await readDatabase();
  if (JSON.stringify(after.assets) !== preserved.assets
    || JSON.stringify(after.verificationReports) !== preserved.reports
    || JSON.stringify(after.auditLogs) !== preserved.audits) {
    fail("修复修改了必须保留的 Asset、报告或审计记录");
  }
  assertPromptSuiteProjection(after, inspection.task.id);
  const repairedInspection = {
    task: after.tasks.find((task) => task.id === inspection.task.id),
    targets: inspection.targets.map((target) => ({
      job: after.generationJobs.find((job) => job.id === target.job.id),
      slot: after.generationJobs.find((job) => job.id === target.job.id).slots[0],
      version: after.generatedVersions.find((version) => version.id === target.version.id),
      asset: after.assets.find((asset) => asset.id === target.asset.id)
    }))
  };
  console.log(JSON.stringify(summary(repairedInspection, "applied"), null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, message: error.message }, null, 2));
    process.exit(1);
  });
}

module.exports = { TARGET_JOB_IDS, inspectTargets, repairTargets };
