const assert = require("assert/strict");
const metadata = require("../../precisionSourceMetadata");

assert.equal(metadata.deliveryLabel({ width: 1500, height: 1500 }), "1500 × 1500 · 1:1");
assert.equal(metadata.deliveryLabel({ width: 1200, height: 1500 }), "1200 × 1500 · 4:5");
assert.equal(metadata.deliveryLabel(null), "随原稿");
assert.deepEqual(
  metadata.automaticBrief({
    itemNumber: 1,
    operationType: "background_change",
    dimensions: { width: 1200, height: 1500 }
  }),
  {
    title: "精修项 01 · 背景更换",
    imageType: "main",
    outputSize: "1200 × 1500"
  }
);
assert.deepEqual(
  metadata.automaticBrief({ itemNumber: 2, operationType: "object_replacement", dimensions: null }),
  {
    title: "精修项 02 · 指定物体替换",
    imageType: "main",
    outputSize: "随原稿"
  }
);

console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
