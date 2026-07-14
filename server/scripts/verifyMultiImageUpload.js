const assert = require("assert");
const { fileIdentity, mergeImageFiles, removeImageFile } = require("../../uploadFileCollection");

const file = (name, size, lastModified) => ({ name, size, lastModified });
const a = file("a.png", 10, 1);
const b = file("b.png", 20, 2);

assert.deepStrictEqual(mergeImageFiles([a], [b]).files, [a, b], "a later selection should append");
assert.strictEqual(mergeImageFiles([a], [a]).duplicateCount, 1, "duplicate files should be counted and ignored");
assert.strictEqual(
  mergeImageFiles([], Array.from({ length: 9 }, (_, index) => file(`${index}.png`, index, index))).files.length,
  8,
  "the collection should retain no more than eight files"
);
assert.deepStrictEqual(removeImageFile([a, b], fileIdentity(a)), [b], "removal should preserve the other files");

console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
