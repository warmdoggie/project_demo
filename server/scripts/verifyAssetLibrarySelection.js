const assert = require("assert/strict");
const { createSelectionStore } = require("../../assetLibrarySelection");
const { subscribeAssetLibrarySummary } = require("../../app");

const a = { id: "ref-a", fileName: "a.png" };
const b = { id: "ref-b", fileName: "b.png" };
const store = createSelectionStore();
const changes = [];

store.configure("multi", { multiple: true });
store.configure("single", { multiple: false });
store.subscribe((inputId, assets) => changes.push([inputId, assets.map((asset) => asset.id)]));

store.replace("multi", [a, a, b]);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-a", "ref-b"]);

store.replace("single", [a]);
assert.throws(() => store.replace("single", [a, b]), /only one asset/i);

store.toggle("multi", a);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-b"]);
assert.deepEqual(store.get("single").map((asset) => asset.id), ["ref-a"]);

const returned = store.get("single");
returned.length = 0;
assert.deepEqual(store.get("single").map((asset) => asset.id), ["ref-a"], "get should return an isolated array");

store.clear("single");
assert.deepEqual(store.get("single"), []);
assert.deepEqual(changes.at(-1), ["single", []]);

store.replace("multi", [a, b]);
store.replace("single", [a]);
changes.length = 0;

assert.deepEqual(store.removeAsset("ref-a").sort(), ["multi", "single"]);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-b"]);
assert.deepEqual(store.get("single"), []);
assert.deepEqual(changes, [["multi", ["ref-b"]], ["single", []]]);
assert.deepEqual(store.removeAsset("missing"), []);

const summaryStore = createSelectionStore();
let renderedSummary = [];
subscribeAssetLibrarySummary(summaryStore, (inputId) => {
  renderedSummary = summaryStore.get(inputId).map((asset) => asset.fileName);
});
summaryStore.replace("temuStandardFiles", [a]);
assert.deepEqual(renderedSummary, ["a.png"]);
summaryStore.replace("temuStandardFiles", []);
assert.deepEqual(summaryStore.get("temuStandardFiles"), []);
assert.deepEqual(renderedSummary, [], "Clearing a suite asset selection must clear its visible summary");

console.log(JSON.stringify({ ok: true, cases: 16 }, null, 2));
