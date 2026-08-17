const { buildSuiteDiversityBlueprint, validatePromptSuiteDiversity } = require("../services/promptSuiteDiversity");
const { getSlotSkill } = require("../services/temuSlotSkills");
const { planCreativeConceptsWithConfig, validateConceptSet } = require("../agents/identityCreativePlanner");
const { validateLayoutIr } = require("../agents/creativeIrValidator");
const { coordinateSuiteDiversity } = require("../services/creativeDiversityCoordinatorV1");
const { planIdentityCreativeSuite } = require("../services/promptOptimizationService");
const { validateProductIdentityIr } = require("../services/productIdentityIr");

let cases = 0;
function expect(condition, message) { cases += 1; if (!condition) throw new Error(message); }
async function expectReject(action, message) {
  cases += 1;
  try { await action(); } catch (error) { return error?.code === "VALIDATION_ERROR"; }
  throw new Error(message);
}
function item(slotId, overrides = {}) {
  return {
    slotId,
    slotInstanceId: `slot_${slotId}`,
    creativeDirection: "清晰呈现当前图位的独特销售叙事",
    composition: { layoutType: "single_focus", productCount: 1, productAnchor: "center" },
    camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter" },
    background: { type: "studio_gradient", environment: null },
    ...overrides
  };
}
function rejects(items, slots, expected) {
  try { validatePromptSuiteDiversity(items, slots); } catch (error) { return error.code === "VALIDATION_ERROR" && error.message.includes(expected); }
  return false;
}

async function main() {
const duplicateA = item("hero", { slotInstanceId: "suite_slot_01" });
const duplicateB = item("core_selling_point", { slotInstanceId: "suite_slot_02" });
expect(rejects([duplicateA, duplicateB], [{ slotInstanceId: "suite_slot_01", slotType: "hero" }, { slotInstanceId: "suite_slot_02", slotType: "core_selling_point" }], "相似"), "Near-identical cross-slot plans must fail");

expect(rejects([item("usage_scene", { slotInstanceId: "suite_slot_01" })], [{ slotInstanceId: "suite_slot_01", slotType: "usage_scene" }], "使用场景"), "Usage scene cannot degrade into a studio product pose");

const beforeAfter = item("comparison", {
  slotInstanceId: "suite_slot_01",
  creativeDirection: "展示两个不同色号并排",
  composition: { layoutType: "paired_comparison", productCount: 2, productAnchor: "distributed" }
});
expect(rejects([beforeAfter], [{ slotInstanceId: "suite_slot_01", slotType: "comparison", userDirection: "同一模特使用前后对比" }], "前后"), "Before-after request cannot be replaced by two SKUs");

const valid = [
  item("hero", { slotInstanceId: "suite_slot_01" }),
  item("usage_scene", { slotInstanceId: "suite_slot_02", creativeDirection: "模特手持产品完成真实佩戴动作", composition: { layoutType: "human_interaction", productCount: 1, productAnchor: "center_left" }, camera: { shotType: "closeup", viewAngle: "side" }, background: { type: "lifestyle", environment: "vanity" } }),
  item("multi_angle", { slotInstanceId: "suite_slot_03", composition: { layoutType: "angle_grid", productCount: 4, productAnchor: "distributed" }, camera: { shotType: "grid", viewAngle: "multiple" }, background: { type: "white", environment: null } }),
  item("product_detail", { slotInstanceId: "suite_slot_04", creativeDirection: "微距展示根部纤维和弧度细节", composition: { layoutType: "macro_detail", productCount: 1, productAnchor: "center" }, camera: { shotType: "macro", viewAngle: "front" }, background: { type: "studio_solid", environment: null } })
];
expect(validatePromptSuiteDiversity(valid, [
  { slotInstanceId: "suite_slot_01", slotType: "hero" },
  { slotInstanceId: "suite_slot_02", slotType: "usage_scene" },
  { slotInstanceId: "suite_slot_03", slotType: "multi_angle" },
  { slotInstanceId: "suite_slot_04", slotType: "product_detail" }
]).length === 4, "A differentiated four-image beauty suite must pass");

const blueprintSlots = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"].map((slotType, index) => ({
  slotType,
  slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
  slotIndex: index + 1
}));
const blueprint = buildSuiteDiversityBlueprint(blueprintSlots);
expect(Object.keys(blueprint).length === blueprintSlots.length, "Every suite slot receives a global diversity directive");
for (const slot of blueprintSlots) {
  const directive = blueprint[slot.slotInstanceId];
  const skill = getSlotSkill(slot.slotType);
  expect(skill.compositionRules.allowedLayoutTypes.includes(directive.layoutType), "Blueprint layout stays inside the slot skill allowlist");
  expect(skill.compositionRules.allowedProductAnchors.includes(directive.productAnchor), "Blueprint anchor stays inside the slot skill allowlist");
  expect(directive.productCount >= skill.compositionRules.productCount.min && directive.productCount <= skill.compositionRules.productCount.max, "Blueprint count stays inside the slot skill range");
  expect(Boolean(directive.shotType && directive.viewAngle && directive.backgroundType && directive.instruction), "Blueprint contains camera, background and readable instructions");
}
const directives = Object.values(blueprint);
for (let leftIndex = 0; leftIndex < directives.length; leftIndex += 1) {
  for (let rightIndex = leftIndex + 1; rightIndex < directives.length; rightIndex += 1) {
    const left = directives[leftIndex];
    const right = directives[rightIndex];
    const sameCount = [
      left.layoutType === right.layoutType,
      left.productCount === right.productCount,
      left.productAnchor === right.productAnchor,
      `${left.shotType}/${left.viewAngle}` === `${right.shotType}/${right.viewAngle}`,
      `${left.backgroundType}/${left.backgroundEnvironment || "none"}` === `${right.backgroundType}/${right.backgroundEnvironment || "none"}`
    ].filter(Boolean).length;
    expect(sameCount < 4, "Global blueprint never assigns an over-similar pair");
  }
}

const precisionIdentity = {
  components: [{ componentId: "precision_tip", name: "精密金属尖端", geometry: "细长锥形", material: "拉丝金属", color: "银色" }],
  materialRegions: [{ anchorId: "grip", material: "哑光防滑握柄" }],
  verifiedFacts: { productName: "FRAME Precision Brow Tool", category: "precision tool" }
};
const glossIdentity = {
  components: [{ componentId: "glass_tube", name: "透明圆柱管身", geometry: "圆柱形", material: "高光透明塑料", color: "玫瑰色" }],
  materialRegions: [{ anchorId: "finish", material: "高光透明材质" }],
  verifiedFacts: { productName: "FRAME Rose Lip Gloss", category: "lip gloss" }
};
const concepts = await planCreativeConceptsWithConfig({ productIdentity: precisionIdentity, verifiedFacts: precisionIdentity.verifiedFacts, styleReferences: [], userDirection: "" }, { provider: "mock" });
const otherConcepts = await planCreativeConceptsWithConfig({ productIdentity: glossIdentity, verifiedFacts: glossIdentity.verifiedFacts, styleReferences: [], userDirection: "" }, { provider: "mock" });
expect(concepts.concepts.length >= 3, "Concept planning returns at least three product-specific directions");
expect(concepts.concepts.every((concept) => concept.bigIdea && concept.visualMetaphor && concept.layoutSystem), "Every concept carries an idea, metaphor, and layout system");
expect(concepts.concepts.every((concept) => Array.isArray(concept.productSignals) && concept.productSignals.some((signal) => signal.startsWith("component:precision_tip:") && signal.length > "component:precision_tip:".length)), "Every concept cites an explicit current-product identity signal with evidence descriptors");
expect(!JSON.stringify(concepts).includes("Discover the Details"), "Concept planning never injects the retired fixed fallback copy");
expect(concepts.concepts[0].bigIdea !== otherConcepts.concepts[0].bigIdea, "Different product identities do not collapse to one fixed concept");
const zeroSignalAsset = { id: "zero_signal_asset" };
const zeroSignalIdentity = validateProductIdentityIr({
  schemaVersion: "product-identity-ir-v2",
  canonicalPrimaryAssetId: zeroSignalAsset.id,
  referenceAssets: [{ assetId: zeroSignalAsset.id, role: "canonical_product_identity", order: 0, view: "front", confidence: 1 }],
  components: [],
  relations: [],
  textAnchors: [],
  logoAnchors: [],
  colorRegions: [],
  materialRegions: [],
  verifiedFacts: {},
  visualObservations: [],
  mustPreserve: [zeroSignalAsset.id],
  allowedChanges: [],
  uncertainties: []
}, [zeroSignalAsset]);
const zeroSignalConceptSet = JSON.parse(JSON.stringify(concepts));
zeroSignalConceptSet.concepts = zeroSignalConceptSet.concepts.map((concept) => ({ ...concept, productSignals: ["component:invented:signal"] }));
let zeroSignalValidationError;
try {
  validateConceptSet(zeroSignalConceptSet, { productIdentity: zeroSignalIdentity, verifiedFacts: zeroSignalIdentity.verifiedFacts });
} catch (error) {
  zeroSignalValidationError = error;
}
expect(zeroSignalValidationError?.code === "VALIDATION_ERROR" && zeroSignalValidationError?.details?.field === "productIdentity", "Direct ConceptSet validation fails closed when the current identity has no allowed product signals");
expect(await expectReject(
  () => Promise.resolve(validateConceptSet(otherConcepts, { productIdentity: precisionIdentity, verifiedFacts: precisionIdentity.verifiedFacts })),
  "A concept set for another product must not validate against the current identity"
), "Product-bound concepts are not interchangeable between identities");
const sharedIdTool = { components: [{ componentId: "body", name: "拉丝金属精密笔身", geometry: "细长锥形", material: "拉丝金属", color: "银色" }], verifiedFacts: {} };
const sharedIdGloss = { components: [{ componentId: "body", name: "透明唇釉管身", geometry: "圆柱形", material: "高光透明塑料", color: "玫瑰色" }], verifiedFacts: {} };
const sharedIdToolConcepts = await planCreativeConceptsWithConfig({ productIdentity: sharedIdTool, verifiedFacts: sharedIdTool.verifiedFacts }, { provider: "mock" });
expect(await expectReject(
  () => Promise.resolve(validateConceptSet(sharedIdToolConcepts, { productIdentity: sharedIdGloss, verifiedFacts: sharedIdGloss.verifiedFacts })),
  "Reusable component IDs must not make concepts interchangeable"
), "Product signals include evidence descriptors beyond reusable identity IDs");
const verboseIdentity = {
  components: [{
    componentId: "verbose_component",
    name: "n".repeat(90),
    geometry: "g".repeat(90),
    material: "m".repeat(90),
    color: "c".repeat(90)
  }],
  verifiedFacts: {}
};
const verboseConcepts = await planCreativeConceptsWithConfig({ productIdentity: verboseIdentity, verifiedFacts: verboseIdentity.verifiedFacts }, { provider: "mock" });
expect(verboseConcepts.concepts.every((concept) => concept.productSignals.every((signal) => signal.length <= 300)), "Verbose identity descriptors remain plannable within the product-signal contract");
const verboseFactIdentity = {
  components: [{ componentId: "short_component", name: "Short component" }],
  verifiedFacts: { productName: "p".repeat(400) }
};
const verboseFactConcepts = await planCreativeConceptsWithConfig({ productIdentity: verboseFactIdentity, verifiedFacts: verboseFactIdentity.verifiedFacts }, { provider: "mock" });
expect(verboseFactConcepts.concepts.every((concept) => concept.productSignals.every((signal) => signal.length <= 300)), "Verbose verified facts remain plannable within the product-signal contract");
const fallbackVariant = JSON.parse(JSON.stringify(concepts));
fallbackVariant.concepts[0].copyDirection = "  DIS-COVER the DETAILS  ";
expect(await expectReject(
  () => Promise.resolve(validateConceptSet(fallbackVariant, { productIdentity: precisionIdentity, verifiedFacts: precisionIdentity.verifiedFacts })),
  "Normalized fixed fallback variants must be rejected"
), "Fixed fallback detection normalizes case, whitespace, and punctuation");

const identitySlots = ["hero", "core_selling_point", "usage_scene", "product_detail"].map((slotType, index) => ({
  slotType,
  slotInstanceId: `identity_slot_${index + 1}`,
  slotIndex: index + 1
}));
const assignments = coordinateSuiteDiversity({ concept: concepts.concepts[0], slots: identitySlots });
for (const field of ["commercialObjective", "productState", "narrativeMode", "shotScale", "viewAngle", "compositionFamily", "interaction", "environment", "light", "informationDensity", "copyRole"]) {
  expect(new Set(assignments.map((assignment) => assignment[field])).size >= 3, `${field} is perceptually diverse before slot planning`);
}
expect(assignments.find((assignment) => assignment.slotType === "hero").copyRole === "optional_or_none", "Hero copy is optional rather than synthesized by fallback");
expect(["none", "handheld", "in_use", "natural_surface"].every((mode) => assignments.some((assignment) => assignment.contactMode === mode)), "Suite assignments support non-pedestal contact modes");
const repeatedTypeAssignments = coordinateSuiteDiversity({
  concept: concepts.concepts[0],
  slots: ["hero", "core_selling_point", "core_selling_point", "core_selling_point"].map((slotType, index) => ({ slotType, slotInstanceId: `repeated_${index + 1}`, slotIndex: index + 1 }))
});
expect(new Set(repeatedTypeAssignments.map((assignment) => `${assignment.productState}/${assignment.narrativeMode}/${assignment.shotScale}/${assignment.viewAngle}/${assignment.compositionFamily}`)).size === 4, "Repeated slot types still receive materially distinct pre-planning assignments");

const layout = validateLayoutIr({
  layoutFamily: "precision_grid",
  readingOrder: ["product", "headline", "callouts"],
  primaryFocus: "product tip",
  secondaryFocus: "verified callouts",
  readingMotion: "diagonal then vertical",
  productCopyRelationship: "copy follows the product silhouette without covering it",
  productZone: "center_right",
  headlineZone: "top_left",
  supportingCopyZone: null,
  calloutZones: ["left_column"],
  visualBalance: "asymmetric",
  typographyCharacter: "technical condensed",
  headlineScale: "medium",
  copyDensity: "low",
  alignmentLogic: "align annotations to a shared left rail",
  overlapPolicy: "never overlap immutable product regions",
  safeRegions: ["top_left", "left_column"],
  rationale: "The grid echoes the product's precision and preserves a clean product silhouette."
});
expect(layout.readingOrder.join(",") === "product,headline,callouts", "Layout IR preserves explicit reading order");
expect(layout.safeRegions.length === 2 && layout.primaryFocus === "product tip", "Layout IR retains safe regions and visual focus hierarchy");

function identityItemFor(assignment, index) {
  return {
    slotType: assignment.slotType,
    slotInstanceId: assignment.slotInstanceId,
    slotIndex: index + 1,
    conceptId: concepts.concepts[0].conceptId,
    diversityAssignment: assignment,
    layoutIr: layout,
    copy: { source: "none", text: null, factRef: null }
  };
}

const planningOrder = [];
const plannedSuite = await planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  styleReferences: [],
  userDirection: "",
  slots: identitySlots
}, {
  conceptPlanner: {
    async planCreativeConcepts(input) {
      planningOrder.push("concept");
      expect(input.productIdentity !== precisionIdentity, "Concept planning receives an immutable identity summary rather than the source object");
      return concepts;
    }
  },
  slotPlanner: {
    async planSlots(input) {
      planningOrder.push("slots");
      expect(input.diversityAssignments.length === identitySlots.length, "Slot planning receives the complete pre-generation diversity assignment");
      expect(JSON.stringify(input.conceptSet) === JSON.stringify(concepts) && input.conceptSet !== concepts, "Slot planning receives an isolated selected product-specific concept set");
      return { items: input.diversityAssignments.map((assignment, index) => ({
        ...identityItemFor(assignment, index),
        diversityAssignment: index === 0 ? Object.fromEntries(Object.entries(assignment).reverse()) : assignment
      })), meta: { provider: "mock" } };
    }
  }
});
expect(planningOrder.join(",") === "concept,slots", "Product concepts are planned before any per-slot planning call");
expect(JSON.stringify(plannedSuite.conceptSet) === JSON.stringify(concepts) && plannedSuite.conceptSet !== concepts && plannedSuite.diversityAssignments.length === 4 && plannedSuite.items.length === 4, "Suite planning returns a validated concept snapshot, assignments, and slot items");
let aliasedPlannerAssignments;
const aliasSafeSuite = await planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => concepts },
  slotPlanner: { planSlots: async (input) => {
    aliasedPlannerAssignments = input.diversityAssignments;
    const validItems = JSON.parse(JSON.stringify(input.diversityAssignments)).map(identityItemFor);
    input.diversityAssignments[1] = input.diversityAssignments[0];
    return { items: validItems };
  } }
});
expect(aliasSafeSuite.diversityAssignments[0].slotInstanceId !== aliasSafeSuite.diversityAssignments[1].slotInstanceId, "A malicious adapter cannot alias authoritative diversity assignments");
expect(Object.isFrozen(aliasSafeSuite.diversityAssignments) && Object.isFrozen(aliasSafeSuite.diversityAssignments[0]), "Returned authoritative assignments stay deeply frozen");
expect(aliasSafeSuite.diversityAssignments !== aliasedPlannerAssignments, "Slot planning receives a clone rather than the authoritative assignment array");

let genericSlotCalls = 0;
const genericConceptSet = JSON.parse(JSON.stringify(concepts));
genericConceptSet.concepts = genericConceptSet.concepts.map((concept) => ({ ...concept, productSignals: ["component:generic-product"] }));
expect(await expectReject(() => planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => genericConceptSet },
  slotPlanner: { planSlots: async () => { genericSlotCalls += 1; return { items: [] }; } }
}), "Generic injected concepts must fail before slot planning"), "Orchestration validates injected concept product signals");
expect(genericSlotCalls === 0, "Invalid generic concepts never reach per-slot planning");

let zeroSignalSlotCalls = 0;
expect(await expectReject(() => planIdentityCreativeSuite({
  productIdentityIr: zeroSignalIdentity,
  verifiedFacts: zeroSignalIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => zeroSignalConceptSet },
  slotPlanner: { planSlots: async () => { zeroSignalSlotCalls += 1; return { items: [] }; } }
}), "Zero-signal identities must fail before slot planning"), "Orchestration rejects malicious provider signals when no current-product signals can be derived");
expect(zeroSignalSlotCalls === 0, "Zero-signal identity rejection never calls the slot planner");

let maliciousSlotCalls = 0;
expect(await expectReject(() => planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => ({ ...concepts, finalPrompt: "bypass concept boundary" }) },
  slotPlanner: { planSlots: async () => { maliciousSlotCalls += 1; return { items: [] }; } }
}), "Injected final prompt fields must fail before slot planning"), "Orchestration rejects finalPrompt/prompt fields from injected concept adapters");
expect(maliciousSlotCalls === 0, "Malicious concept fields never reach per-slot planning");
expect(await expectReject(() => planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => concepts },
  slotPlanner: { planSlots: async () => ({ items: [] }) }
}), "Identity suite planning must reject a missing per-slot result"), "Identity suite planning rejects incomplete slot output");
expect(await expectReject(() => planIdentityCreativeSuite({
  productIdentityIr: precisionIdentity,
  verifiedFacts: precisionIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async () => concepts },
  slotPlanner: { planSlots: async (input) => ({
    items: input.diversityAssignments.map((assignment, index) => index === 1
      ? { ...identityItemFor(input.diversityAssignments[0], index), conceptId: "wrong-concept", diversityAssignment: {} }
      : identityItemFor(assignment, index))
  }) }
}), "Identity suite planning must reject rewritten server assignments"), "Identity suite planning binds slot identity, concept, and diversity assignment");

const immutableIdentity = JSON.parse(JSON.stringify(precisionIdentity));
await planIdentityCreativeSuite({
  productIdentityIr: immutableIdentity,
  verifiedFacts: immutableIdentity.verifiedFacts,
  slots: identitySlots
}, {
  conceptPlanner: { planCreativeConcepts: async (input) => {
    input.verifiedFacts.productName = "MUTATED BY CONCEPT ADAPTER";
    input.productIdentity.components[0].name = "MUTATED CONCEPT SUMMARY";
    return concepts;
  } },
  slotPlanner: { planSlots: async (input) => {
    input.productIdentityIr.components[0].name = "MUTATED BY ADAPTER";
    input.verifiedFacts.productName = "MUTATED FACT";
    return { items: input.diversityAssignments.map(identityItemFor) };
  } }
});
expect(immutableIdentity.components[0].name === "精密金属尖端", "Untrusted slot planning cannot mutate the caller's ProductIdentityIR");
expect(immutableIdentity.verifiedFacts.productName === "FRAME Precision Brow Tool", "Identity facts remain immutable through aliased slot-planner input");

console.log(JSON.stringify({ ok: true, cases }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
