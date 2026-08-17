const assert = require("assert/strict");
const express = require("express");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function addGeneratedVersion(db, {
  id,
  taskId,
  createdAt,
  selectionCount = 0,
  status = "generated",
  isSaved = true
}) {
  const assetId = `asset_${id}`;
  db.assets.push({
    id: assetId,
    taskId,
    type: "generated_output",
    url: `/api/stored-objects/assets/${assetId}`
  });
  db.generatedVersions.push({
    id,
    taskId,
    assetId,
    status,
    isSaved,
    selectionCount,
    createdAt
  });
}

function paginationDatabase() {
  const db = baseWorkspaceDatabase();
  db.tasks.find((task) => task.id === "task_a").workflowType = "suite";
  db.tasks.push({
    id: "task_a_single",
    title: "A Single Task",
    workflowType: "single",
    ownerUserId: actorFixtures.userA.id,
    ownershipState: "owned",
    createdBy: actorFixtures.userA.id,
    createdAt: "2026-08-01T04:00:00.000Z",
    updatedAt: "2026-08-01T04:00:00.000Z"
  });

  for (let index = 0; index < 126; index += 1) {
    addGeneratedVersion(db, {
      id: `version_a_${String(index).padStart(3, "0")}`,
      taskId: index < 60 ? "task_a" : "task_a_single",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      selectionCount: index % 10 === 0 ? 1 : 0
    });
  }
  for (let index = 0; index < 4; index += 1) {
    addGeneratedVersion(db, {
      id: `version_b_${index}`,
      taskId: "task_b",
      createdAt: new Date(Date.UTC(2026, 1, 1, 0, index)).toISOString()
    });
  }
  addGeneratedVersion(db, {
    id: "version_a_deleted",
    taskId: "task_a",
    createdAt: "2026-03-01T00:00:00.000Z",
    status: "deleted"
  });
  addGeneratedVersion(db, {
    id: "version_a_unsaved",
    taskId: "task_a",
    createdAt: "2026-03-02T00:00:00.000Z",
    isSaved: false
  });
  return db;
}

async function verifyServicePagination() {
  const database = { current: paginationDatabase() };
  const restoreStorage = installStorageFixture(database);
  try {
    delete require.cache[require.resolve("../services/historyService")];
    const historyService = require("../services/historyService");
    const pages = await Promise.all([1, 2, 3].map((page) => (
      historyService.listHistoryPage({ page, pageSize: 50 }, actorFixtures.userA)
    )));

    assert.deepEqual(pages.map(({ items }) => items.length), [50, 50, 26]);
    assert.deepEqual(pages[0].pagination, {
      page: 1,
      pageSize: 50,
      totalItems: 126,
      totalPages: 3
    });
    const allIds = pages.flatMap(({ items }) => items.map((item) => item.versionId));
    assert.equal(new Set(allIds).size, 126);
    assert.equal(pages[0].items[0].createdAt, "2026-01-01T02:05:00.000Z");
    assert.equal(pages[2].items.at(-1).createdAt, "2026-01-01T00:00:00.000Z");

    const suite = await historyService.listHistoryPage({ workflowType: "suite", pageSize: 50 }, actorFixtures.userA);
    assert.deepEqual(suite.pagination, { page: 1, pageSize: 50, totalItems: 60, totalPages: 2 });
    assert.equal(suite.items.every((item) => item.workflowType === "suite"), true);

    const adopted = await historyService.listHistoryPage({ adoption: "adopted", pageSize: 10 }, actorFixtures.userA);
    assert.deepEqual(adopted.pagination, { page: 1, pageSize: 10, totalItems: 13, totalPages: 2 });
    assert.equal(adopted.items.every((item) => item.adoptionEligible && item.hasEverBeenAdopted), true);

    const unadopted = await historyService.listHistoryPage({ adoption: "unadopted", page: 12, pageSize: 10 }, actorFixtures.userA);
    assert.deepEqual(unadopted.pagination, { page: 12, pageSize: 10, totalItems: 113, totalPages: 12 });
    assert.equal(unadopted.items.length, 3);
    assert.equal(unadopted.items.every((item) => item.adoptionEligible && !item.hasEverBeenAdopted), true);

    const invalid = await historyService.listHistoryPage({ page: "1.5", pageSize: 50 }, actorFixtures.userA);
    assert.equal(invalid.pagination.page, 1);
    const overflow = await historyService.listHistoryPage({ page: 99, pageSize: 50 }, actorFixtures.userA);
    assert.equal(overflow.pagination.page, 3);
    assert.equal(overflow.items.length, 26);
    const empty = await historyService.listHistoryPage({ workflowType: "sku_image" }, actorFixtures.userA);
    assert.deepEqual(empty.pagination, { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 });
    assert.deepEqual(empty.items, []);

    const userB = await historyService.listHistoryPage({}, actorFixtures.userB);
    assert.equal(userB.pagination.totalItems, 4);
    const admin = await historyService.listHistoryPage({ pageSize: 100 }, actorFixtures.admin);
    assert.equal(admin.pagination.totalItems, 130);
  } finally {
    restoreStorage();
    delete require.cache[require.resolve("../services/historyService")];
  }
}

async function verifyRouteContract() {
  const previousAuthRequired = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "false";
  const expected = {
    items: [{ versionId: "version_page_2" }],
    pagination: { page: 2, pageSize: 50, totalItems: 51, totalPages: 2 }
  };
  const { createHistoryRouter } = require("../routes/history");
  const app = express();
  app.use("/api/history", createHistoryRouter({
    historyService: {
      async listHistoryPage(filters) {
        assert.equal(filters.page, "2");
        return expected;
      },
      async listHistory() {
        throw new Error("Collection route must use listHistoryPage");
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/history?page=2`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.data, expected);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (previousAuthRequired === undefined) delete process.env.AUTH_REQUIRED;
    else process.env.AUTH_REQUIRED = previousAuthRequired;
  }
}

async function main() {
  await verifyServicePagination();
  await verifyRouteContract();
  console.log(JSON.stringify({ ok: true, cases: 21 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
