const { readDatabase } = require("../repositories/storageRepository");
const { filterTasksForRead, normalizeActor } = require("./workspaceAccessService");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf
} = require("./generationAdoptionMetricsDomain");

async function getGenerationAdoptionMetrics(actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const taskIds = new Set(filterTasksForRead(db.tasks, actor).map(({ id }) => id));
  const assets = db.assets.filter(({ taskId }) => taskIds.has(taskId));
  const generatedAssetIds = generatedAssetIdsOf(assets);
  const versions = db.generatedVersions.filter((version) => (
    taskIds.has(version.taskId) && isCountableGeneratedVersion(version, generatedAssetIds)
  ));

  return {
    generatedImageCount: versions.length,
    currentAdoptedCount: versions.filter(({ isSelected, status }) => isSelected === true && status !== "deleted").length,
    cumulativeAdoptionCount: versions.reduce((sum, version) => sum + selectionCountOf(version), 0)
  };
}

module.exports = { getGenerationAdoptionMetrics };
