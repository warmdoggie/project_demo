"use strict";

const assert = require("node:assert/strict");
const {
  PRODUCT_RETOUCH_POLICY_VERSION,
  PRODUCT_RETOUCH_TASK_TYPES,
  getProductRetouchTemplate,
  normalizeProductRetouchRequest
} = require("../services/productRetouchPolicy");

let cases = 0;

function expect(condition, message) {
  cases += 1;
  assert.ok(condition, message);
}

function expectValidationError(action, message) {
  cases += 1;
  assert.throws(action, (error) => error?.code === "VALIDATION_ERROR", message);
}

function expectRequiredKeys(constraints) {
  const requiredKeys = [
    "taskType",
    "language",
    "inputAssets",
    "generationIntent",
    "productLocks",
    "allowedAdjustments",
    "retouchRequirements",
    "cameraLighting",
    "composition",
    "background",
    "qualityTargets",
    "negativeElements",
    "imageLayout",
    "requiresHumanReview",
    "reviewReasons"
  ];

  expect(
    requiredKeys.every((key) => Object.hasOwn(constraints, key)),
    "Normalized constraints expose every required key"
  );
}

expect(
  PRODUCT_RETOUCH_POLICY_VERSION === "product-retouch-policy-v1",
  "Policy version is exact"
);
expect(Object.isFrozen(PRODUCT_RETOUCH_TASK_TYPES), "Task types are frozen");
expect(
  PRODUCT_RETOUCH_TASK_TYPES.join(",") === [
    "white_background_single",
    "preserve_background_single",
    "white_background_batch",
    "commercial_retouch_general"
  ].join(","),
  "Task types are the exact four supported values"
);

for (const taskType of PRODUCT_RETOUCH_TASK_TYPES) {
  const template = getProductRetouchTemplate(taskType);
  expect(template.taskType === taskType, `${taskType} template exists`);
  expect(Object.isFrozen(template), `${taskType} template is frozen`);
  expect(Object.isFrozen(template.background), `${taskType} nested template values are frozen`);
}

const requiredRetouchNegativeCodes = [
  "product_deformation",
  "composition_drift",
  "color_shift",
  "material_drift",
  "incorrect_logo",
  "incorrect_packaging_text",
  "unregistered_detail",
  "plastic_ai_texture",
  "remaining_surface_defect",
  "harsh_reflection",
  "dirty_background",
  "extra_product",
  "extra_person_or_hand",
  "watermark_or_border"
];
expect(
  PRODUCT_RETOUCH_TASK_TYPES.every((taskType) => requiredRetouchNegativeCodes.every((code) => (
    getProductRetouchTemplate(taskType).negativeElements.includes(code)
  ))),
  "Every retouch task includes the complete designed negative rule set"
);

const white = normalizeProductRetouchRequest({
  taskType: "white_background_single",
  inputAssets: [{ assetId: "asset_1", role: "product_identity", order: 0 }]
});
expectRequiredKeys(white);
expect(white.background.mode === "pure_white", "White-background task uses pure white mode");
expect(white.background.rgb === "255,255,255", "White-background task uses exact white RGB");
expect(white.composition.lockToReference === true, "White-background task locks reference composition");
expect(Object.isFrozen(white) && Object.isFrozen(white.background), "Normalized constraints are deeply frozen");
expect(
  ["shape", "structure", "proportions", "color", "material", "logo", "packaging_text", "sku", "position", "angle", "scale", "negative_space"].every((lock) => white.productLocks.includes(lock)),
  "Single-image white-background task locks identity and reference composition"
);

const preserved = normalizeProductRetouchRequest({ taskType: "preserve_background_single" });
expect(preserved.background.mode === "preserve", "Preserve-background task retains the source background");
expect(!preserved.allowedAdjustments.includes("replace_background"), "Preserve-background task forbids replacement");
expect(preserved.requiresHumanReview === true, "Missing identity asset requires review");
expect(
  preserved.reviewReasons.includes("missing_product_identity_asset"),
  "Missing identity asset has the required review reason"
);

expectValidationError(
  () => normalizeProductRetouchRequest({ taskType: "unknown" }),
  "Unknown task types are rejected"
);
expectValidationError(
  () => normalizeProductRetouchRequest({ taskType: "white_background_single", backgroundMode: "preserve" }),
  "White-background and preserve-background directions conflict"
);
expectValidationError(
  () => normalizeProductRetouchRequest({ taskType: "white_background_batch", inputAssets: [] }),
  "Batch white-background tasks require asset bindings"
);
expectValidationError(
  () => normalizeProductRetouchRequest({
    taskType: "white_background_batch",
    inputAssets: [
      { assetId: "asset_1", role: "product_identity", order: 0 },
      { assetId: "asset_2", role: "product_identity", order: 1 }
    ],
    assetBindings: [{ assetId: "asset_1" }]
  }),
  "Batch white-background tasks reject mismatched asset bindings"
);

const batch = normalizeProductRetouchRequest({
  taskType: "white_background_batch",
  inputAssets: [
    { assetId: "asset_1", role: "product_identity", order: 0 },
    { assetId: "asset_2", role: "product_identity", order: 1 }
  ],
  assetBindings: [
    { assetId: "asset_1", composition: { position: "center", angle: "front", scale: "65%", negative_space: "even" } },
    { assetId: "asset_2", composition: { position: "center", angle: "front", scale: "65%", negative_space: "even" } }
  ]
});
expect(batch.composition.assetBindings.length === 2, "Batch task preserves every explicit binding");
expect(
  batch.composition.assetBindings.every((binding) => binding.lockedFields.join(",") === "position,angle,scale,negative_space"),
  "Batch task locks composition fields per binding"
);

const recomposed = normalizeProductRetouchRequest({
  taskType: "white_background_single",
  allowRecompose: true,
  inputAssets: [{ assetId: "asset_1", role: "product_identity", order: 0 }]
});
expect(
  ["position", "angle", "scale"].every((lock) => !recomposed.productLocks.includes(lock)),
  "allowRecompose unlocks position, angle, and scale only"
);
expect(
  recomposed.productLocks.includes("negative_space"),
  "allowRecompose keeps negative-space locking"
);
expect(
  ["shape", "structure", "proportions", "color", "material", "logo", "packaging_text", "sku"].every((lock) => recomposed.productLocks.includes(lock)),
  "allowRecompose never unlocks product identity"
);

const commercial = normalizeProductRetouchRequest({ taskType: "commercial_retouch_general" });
expect(
  commercial.productLocks.join(",") === "shape,structure,proportions,color,material,logo,packaging_text,sku,position,angle,scale,negative_space",
  "Commercial retouch defaults to identity and composition locks"
);

function requestForTask(taskType, allowRecompose = false) {
  const inputAssets = [{ assetId: `asset_${taskType}`, role: "product_identity", order: 0 }];
  return {
    taskType,
    allowRecompose,
    inputAssets,
    ...(taskType === "white_background_batch" ? {
      assetBindings: [{ assetId: inputAssets[0].assetId, composition: { position: "center" } }]
    } : {})
  };
}

for (const taskType of PRODUCT_RETOUCH_TASK_TYPES) {
  const locked = normalizeProductRetouchRequest(requestForTask(taskType));
  expect(locked.composition.lockToReference === true, `${taskType} locks composition by default`);
  expect(
    ["position", "angle", "scale", "negative_space"].every((field) => locked.composition.lockedFields.includes(field)),
    `${taskType} exposes every default composition lock`
  );

  const unlocked = normalizeProductRetouchRequest(requestForTask(taskType, true));
  expect(unlocked.composition.lockToReference === false, `${taskType} honors allowRecompose`);
  expect(
    unlocked.composition.lockedFields.join(",") === "negative_space",
    `${taskType} allowRecompose keeps only the negative-space composition lock`
  );
  expect(
    ["position", "angle", "scale"].every((field) => !unlocked.productLocks.includes(field))
      && unlocked.productLocks.includes("negative_space"),
    `${taskType} allowRecompose unlocks position, angle, and scale only`
  );
}

const unverifiedRepair = normalizeProductRetouchRequest({
  taskType: "commercial_retouch_general",
  repairMissingStructure: true
});
expect(
  !unverifiedRepair.allowedAdjustments.includes("repair_structure"),
  "Unverified structure repair is not allowed"
);
expect(
  unverifiedRepair.reviewReasons.includes("unverified_structure_repair"),
  "Unverified structure repair has the required review reason"
);

const verifiedRepair = normalizeProductRetouchRequest({
  taskType: "commercial_retouch_general",
  inputAssets: [{
    assetId: "asset_repair_1",
    role: "product_identity",
    order: 0,
    verifiedForStructureRepair: true
  }],
  repairMissingStructure: true,
  verifiedRepairAssetIds: ["asset_repair_1"]
});
expect(verifiedRepair.allowedAdjustments.includes("repair_structure"), "Verified structure repair is allowed");
expectValidationError(
  () => normalizeProductRetouchRequest({
    taskType: "commercial_retouch_general",
    inputAssets: [{
      assetId: "asset_identity_1",
      role: "product_identity",
      order: 0,
      verifiedForStructureRepair: true
    }],
    repairMissingStructure: true,
    verifiedRepairAssetIds: ["asset_repair_1"]
  }),
  "Verified structure repair assets must belong to the resolved input set"
);

console.log(JSON.stringify({ ok: true, cases }, null, 2));
