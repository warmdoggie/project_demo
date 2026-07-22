function latestByCreatedAt(items) {
  return [...items].sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))[0] || null;
}

function buildPromptSuiteTaskView({ jobs = [], items = [], versions = [] } = {}) {
  const promptItems = items
    .filter((item) => item?.id && (item.slotInstanceId || item.slotId))
    .sort((left, right) => Number(left.slotIndex || 0) - Number(right.slotIndex || 0));
  if (!promptItems.length) return null;

  const entries = promptItems.map((item) => {
    const slotInstanceId = item.slotInstanceId || item.slotId;
    const job = latestByCreatedAt(jobs.filter((candidate) => (
      candidate.promptOptimizationItemId === item.id || candidate.canvasSlotId === slotInstanceId
    )));
    const slot = job?.slots?.[0] || null;
    const version = job ? latestByCreatedAt(versions.filter((candidate) => candidate.jobId === job.id)) : null;
    return {
      slotInstanceId,
      slotIndex: Number(item.slotIndex || 1),
      slotType: item.slotType || item.slotId,
      promptOptimizationItemId: item.id,
      jobId: job?.id || null,
      slotId: slot?.id || null,
      status: slot?.status || job?.status || "queued",
      errorMessage: slot?.lastErrorMessage || slot?.errorMessage || null,
      failureCategory: slot?.failureCategory || null,
      versionId: version?.id || null,
      assetId: version?.assetId || null,
      verificationStatus: version?.verificationStatus || null,
      verificationScore: version?.verificationScore ?? null,
      verificationReportId: version?.verificationReportId || null
    };
  });

  return { entries };
}

module.exports = { buildPromptSuiteTaskView };
