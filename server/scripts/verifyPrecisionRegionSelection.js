const assert = require("node:assert/strict");
const {
  getContainedImageRect,
  selectionFromPointers
} = require("../../precisionRegionSelection");

const squareFrame = { left: 100, top: 50, width: 400, height: 400 };
assert.deepEqual(
  getContainedImageRect(squareFrame, 800, 400),
  { left: 100, top: 150, width: 400, height: 200 }
);

const imageRect = { left: 100, top: 150, width: 400, height: 200 };
assert.deepEqual(
  selectionFromPointers(imageRect, { clientX: 300, clientY: 250 }, { clientX: 180, clientY: 190 }),
  { x: 0.2, y: 0.2, width: 0.3, height: 0.3 }
);
assert.deepEqual(
  selectionFromPointers(imageRect, { clientX: 50, clientY: 100 }, { clientX: 550, clientY: 400 }),
  { x: 0, y: 0, width: 1, height: 1 }
);
assert.equal(
  selectionFromPointers(imageRect, { clientX: 120, clientY: 170 }, { clientX: 124, clientY: 174 }),
  null
);

console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
