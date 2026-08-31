const { emptyDatabase } = require("../repositories/jsonRepository");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const actorFixtures = Object.freeze({
  userA: Object.freeze({ id: "user_a", role: "designer", name: "A User", email: "a@example.com" }),
  userB: Object.freeze({ id: "user_b", role: "operator", name: "B User", email: "b@example.com" }),
  admin: Object.freeze({ id: "user_admin", role: "admin", name: "Admin", email: "admin@example.com" })
});

function baseWorkspaceDatabase() {
  const { userA, userB, admin } = actorFixtures;
  return {
    ...clone(emptyDatabase),
    users: [userA, userB, admin].map((user) => ({ ...user, status: "active", sessionVersion: 1 })),
    tasks: [
      { id: "task_a", title: "A Task", ownerUserId: "user_a", ownershipState: "owned", createdBy: "user_a", createdAt: "2026-08-01T01:00:00.000Z", updatedAt: "2026-08-01T01:00:00.000Z" },
      { id: "task_b", title: "B Task", ownerUserId: "user_b", ownershipState: "owned", createdBy: "user_b", createdAt: "2026-08-01T02:00:00.000Z", updatedAt: "2026-08-01T02:00:00.000Z" },
      { id: "task_legacy", title: "Legacy Task", ownerUserId: null, ownershipState: "legacy-unowned", createdBy: "local-user", createdAt: "2026-08-01T03:00:00.000Z", updatedAt: "2026-08-01T03:00:00.000Z" }
    ],
    referenceAssets: [
      { id: "reference_a", ownerUserId: "user_a", ownershipState: "owned", createdBy: "user_a", fileName: "a.png", createdAt: "2026-08-01T01:00:00.000Z" },
      { id: "reference_b", ownerUserId: "user_b", ownershipState: "owned", createdBy: "user_b", fileName: "b.png", createdAt: "2026-08-01T02:00:00.000Z" },
      { id: "reference_legacy", ownerUserId: null, ownershipState: "legacy-unowned", createdBy: "local-user", fileName: "legacy.png", createdAt: "2026-08-01T03:00:00.000Z" }
    ]
  };
}

function installStorageFixture(database, { forbidFullSnapshotRead = false } = {}) {
  const storagePath = require.resolve("../repositories/storageRepository");
  const storage = require(storagePath);
  const originalExports = require.cache[storagePath].exports;
  let pendingUpdate = Promise.resolve();
  const fixtureExports = {
    ...storage,
    ensureDatabase: async () => clone(database.current),
    readDatabase: async () => {
      if (forbidFullSnapshotRead) throw new Error("Full snapshot reads are forbidden in this fixture");
      return clone(database.current);
    },
    readUserById: async (userId) => clone(database.current.users.find((user) => user.id === userId) || null),
    readTaskListDatabase: async (actor = {}) => {
      const isAdmin = actor.role === "admin";
      const tasks = database.current.tasks.filter((task) => isAdmin || task.ownerUserId === actor.id);
      const taskIds = new Set(tasks.map((task) => task.id));
      const ownerIds = new Set(tasks.map((task) => task.ownerUserId).filter(Boolean));
      return clone({
        users: isAdmin ? database.current.users.filter((user) => ownerIds.has(user.id)) : [],
        tasks,
        generationJobs: database.current.generationJobs.filter((job) => taskIds.has(job.taskId))
      });
    },
    readGenerationAdoptionMetricsDatabase: async (actor = {}) => {
      const isAdmin = actor.role === "admin";
      const tasks = database.current.tasks.filter((task) => isAdmin || task.ownerUserId === actor.id);
      const taskIds = new Set(tasks.map((task) => task.id));
      const versions = database.current.generatedVersions.filter((version) => taskIds.has(version.taskId));
      const versionIds = new Set(versions.map((version) => version.id));
      const jobs = database.current.generationJobs.filter((job) => taskIds.has(job.taskId));
      const itemIds = new Set([
        ...versions.map((version) => version.promptOptimizationItemId),
        ...jobs.map((job) => job.promptOptimizationItemId)
      ].filter(Boolean));
      const plans = database.current.promptOptimizationPlans.filter((plan) => taskIds.has(plan.taskId));
      const planIds = new Set(plans.map((plan) => plan.id));
      const cardIds = new Set(tasks.map((task) => task.brief?.productCardSource?.productCardId).filter(Boolean));
      return clone({
        tasks,
        assets: database.current.assets.filter((asset) => taskIds.has(asset.taskId)),
        generatedVersions: versions,
        generationJobs: jobs,
        generationOutcomes: database.current.generationOutcomes.filter((outcome) => versionIds.has(outcome.versionId)),
        promptOptimizationPlans: plans,
        promptOptimizationItems: database.current.promptOptimizationItems.filter((item) => (
          taskIds.has(item.taskId) || itemIds.has(item.id) || planIds.has(item.planId)
        )),
        verificationReports: database.current.verificationReports.filter((report) => versionIds.has(report.versionId)),
        productCards: database.current.productCards.filter((card) => cardIds.has(card.id))
      });
    },
    readTaskWorkspaceSummaryDatabase: async (actor = {}) => {
      const isAdmin = actor.role === "admin";
      const tasks = database.current.tasks.filter((task) => isAdmin || task.ownerUserId === actor.id);
      const taskIds = new Set(tasks.map((task) => task.id));
      const ownerIds = new Set(tasks.map((task) => task.ownerUserId).filter(Boolean));
      return clone({
        users: isAdmin ? database.current.users.filter((user) => ownerIds.has(user.id)) : [],
        tasks,
        generationJobs: database.current.generationJobs.filter((job) => taskIds.has(job.taskId)),
        generatedVersions: database.current.generatedVersions.filter((version) => taskIds.has(version.taskId))
      });
    },
    getTaskWorkspaceSummaryVersion: async () => "fixture-summary-version",
    writeDatabase: async (next) => {
      database.current = clone(next);
      return clone(database.current);
    },
    updateDatabase: (updater) => {
      const operation = pendingUpdate.then(async () => {
        database.current = clone(await updater(clone(database.current)));
        return clone(database.current);
      });
      pendingUpdate = operation.catch(() => undefined);
      return operation;
    }
  };
  require.cache[storagePath].exports = fixtureExports;
  return function restoreStorageFixture() {
    require.cache[storagePath].exports = originalExports;
  };
}

module.exports = {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
};
