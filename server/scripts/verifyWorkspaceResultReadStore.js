const assert = require("assert/strict");

function createMemoryIndexedDB() {
  const databases = new Map();

  function asyncRequest(transaction, operation) {
    const request = {};
    transaction.pending += 1;
    setTimeout(() => {
      try {
        request.result = operation();
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
      } finally {
        setTimeout(() => {
          transaction.pending -= 1;
          transaction.finish();
        }, 0);
      }
    }, 0);
    return request;
  }

  function objectStore(record, transaction) {
    return {
      get(key) {
        return asyncRequest(transaction, () => record.records.get(key));
      },
      put(value) {
        return asyncRequest(transaction, () => {
          record.records.set(value[record.keyPath], structuredClone(value));
          return value[record.keyPath];
        });
      },
      createIndex(name, keyPath) {
        record.indexes.set(name, keyPath);
      },
      index(name) {
        return {
          getAll(value) {
            return asyncRequest(transaction, () => [...record.records.values()]
              .filter((entry) => entry[record.indexes.get(name)] === value)
              .map((entry) => structuredClone(entry)));
          }
        };
      },
      indexNames: { contains: (name) => record.indexes.has(name) }
    };
  }

  return {
    open(name) {
      const request = {};
      setTimeout(() => {
        let databaseRecord = databases.get(name);
        const created = !databaseRecord;
        if (!databaseRecord) {
          databaseRecord = { stores: new Map() };
          databases.set(name, databaseRecord);
        }
        const database = {
          objectStoreNames: { contains: (storeName) => databaseRecord.stores.has(storeName) },
          createObjectStore(storeName, options) {
            const record = { keyPath: options.keyPath, records: new Map(), indexes: new Map() };
            databaseRecord.stores.set(storeName, record);
            return objectStore(record, request.transaction);
          },
          transaction(storeName) {
            const transaction = {
              pending: 0,
              completed: false,
              objectStore: () => objectStore(databaseRecord.stores.get(storeName), transaction),
              finish() {
                if (!transaction.completed && transaction.pending === 0) {
                  transaction.completed = true;
                  transaction.oncomplete?.();
                }
              }
            };
            return transaction;
          }
        };
        request.result = database;
        if (created) {
          request.transaction = database.transaction("reads");
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      }, 0);
      return request;
    }
  };
}

async function main() {
  const {
    create,
    newerResultMarker,
    resultReadStorageKey
  } = require("../../workspaceResultReadStore");

  assert.equal(newerResultMarker(null, "2026-08-12T01:00:00.000Z"), "2026-08-12T01:00:00.000Z");
  assert.equal(
    newerResultMarker("2026-08-12T02:00:00.000Z", "2026-08-12T01:00:00.000Z"),
    "2026-08-12T02:00:00.000Z"
  );
  assert.equal(
    newerResultMarker("2026-08-12T02:00:00.000Z", "2026-08-12T03:00:00.000Z"),
    "2026-08-12T03:00:00.000Z"
  );
  assert.equal(resultReadStorageKey("user_a", "task_b"), "user_a:task_b");
  assert.notEqual(resultReadStorageKey("user_a", "task_b"), resultReadStorageKey("user_b", "task_b"));
  assert.throws(() => resultReadStorageKey("", "task_b"), /userId/);
  assert.throws(() => resultReadStorageKey("user_a", ""), /taskId/);

  const indexedDB = createMemoryIndexedDB();
  const firstStore = create({ indexedDB });
  await firstStore.markSeen("user_a", "task_a", "2026-08-12T02:00:00.000Z");
  await firstStore.markSeen("user_a", "task_a", "2026-08-12T01:00:00.000Z");
  await firstStore.markSeen("user_b", "task_a", "2026-08-12T03:00:00.000Z");

  const recreatedStore = create({ indexedDB });
  assert.deepEqual(await recreatedStore.list("user_a"), [{
    userId: "user_a",
    taskId: "task_a",
    resultUpdatedAt: "2026-08-12T02:00:00.000Z"
  }]);
  assert.deepEqual(await recreatedStore.list("user_b"), [{
    userId: "user_b",
    taskId: "task_a",
    resultUpdatedAt: "2026-08-12T03:00:00.000Z"
  }]);
  await assert.rejects(() => recreatedStore.markSeen("user_a", "task_a", ""), /resultUpdatedAt/);

  process.stdout.write(`${JSON.stringify({ ok: true, cases: 10 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
