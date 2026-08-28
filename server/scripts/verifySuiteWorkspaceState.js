const assert = require("assert/strict");
const {
  createEmptySuiteSnapshot,
  createSuiteWorkspaceStore,
  deriveSuiteStage,
  snapshotFromDraft,
  snapshotFromTaskDetail,
  suiteWorkspaceKey
} = require("../../suiteWorkspaceState");

assert.equal(suiteWorkspaceKey({ source: "local-draft", id: "draft_a" }), "local-draft:draft_a");
assert.equal(suiteWorkspaceKey({ source: "server-task", id: "task_a" }), "server-task:task_a");
assert.throws(() => suiteWorkspaceKey({ source: "server-task", id: "" }), /workspace/i);
assert.throws(() => suiteWorkspaceKey({ source: "anything", id: "task_a" }), /workspace/i);

const blank = createEmptySuiteSnapshot({ source: "local-draft", id: "draft_b" });
assert.equal(blank.formValues.temuProductName, "");
assert.equal(blank.formValues.temuPromptPipelineVersion, "");
assert.equal(blank.formValues.temuCreativeDirection, "");
assert.equal(blank.plan, null);
assert.deepEqual(blank.items, []);
assert.deepEqual(blank.versions, []);
assert.equal(blank.stage, "facts");
assert.equal(blank.activity.planning, false);

const draft = snapshotFromDraft({
  id: "draft_a", workflowType: "suite", clientSubmissionId: "submission_a",
  formState: {
    formValues: { temuProductName: "Product A", temuClaims: "Claim A" },
    suiteSlotDrafts: [{ slotType: "hero", userDirection: "Front view" }],
    stage: "prompts"
  },
  selectedAssets: [], attachments: []
});
assert.equal(draft.formValues.temuProductName, "Product A");
assert.equal(draft.formValues.temuBrand, "");
assert.equal(draft.stage, "prompts");
assert.equal(draft.clientSubmissionId, "submission_a");

const historicalDraft = snapshotFromDraft({
  id: "draft_pre_task_8",
  formState: { formValues: { temuProductName: "Historical classic" } },
  selectedAssets: [
    { inputId: "temuStandardFiles", assetIds: ["product_front", "product_detail"] },
    { inputId: "temuStyleReferenceFiles", assetIds: ["style_first", "style_second"] }
  ],
  attachments: [
    { inputId: "temuStandardFiles", file: { name: "front.png" } },
    { inputId: "temuStyleReferenceFiles", file: { name: "style.png" } }
  ]
});
assert.deepEqual(historicalDraft.selectedAssets, [
  { inputId: "temuProductIdentityFiles", assetIds: ["product_front", "product_detail"] },
  { inputId: "temuCreativeReferenceFiles", assetIds: ["style_first", "style_second"] }
], "Pre-Task-8 asset selections migrate input ids without changing selection order");
assert.deepEqual(historicalDraft.attachments.map((entry) => [entry.inputId, entry.file.name]), [
  ["temuProductIdentityFiles", "front.png"],
  ["temuCreativeReferenceFiles", "style.png"]
], "Pre-Task-8 local attachments retain their product/reference association during hydration");

const impossiblePromptResults = snapshotFromDraft({
  id: "draft_impossible_prompts",
  formState: { stage: "results", plan: { id: "plan_a" }, items: [{ id: "item_a" }] }
});
assert.equal(impossiblePromptResults.stage, "prompts",
  "A result-stage draft without jobs or versions must restore to prompts when prompt work exists");
const impossibleFactResults = snapshotFromDraft({
  id: "draft_impossible_facts", formState: { stage: "results" }
});
assert.equal(impossibleFactResults.stage, "facts",
  "A result-stage draft without prompt or result work must restore to facts");
const resultBearingDraft = snapshotFromDraft({
  id: "draft_with_results",
  formState: { stage: "results", jobs: [{ id: "job_a" }], versions: [{ id: "version_a" }] }
});
assert.equal(resultBearingDraft.stage, "results", "A result-bearing draft must remain on results");
assert.deepEqual(resultBearingDraft.jobs, [{ id: "job_a" }]);
assert.deepEqual(resultBearingDraft.versions, [{ id: "version_a" }]);

const detail = {
  task: {
    id: "task_a", workflowType: "suite", productName: "Stale task product",
    clientSubmissionId: "submission_server_a",
    brief: {
      visualStyle: "Stale task style",
      productFacts: { brand: "Stale task brand", modelProfile: "Stale task model" }
    }
  },
  assets: [
    { id: "standard_a", type: "product_standard" },
    { id: "primary_a", type: "product_white_bg" },
    { id: "angle_a", type: "product_angle" },
    { id: "style_a", type: "reference_layout" },
    { id: "generated_a", type: "generated_output" }
  ],
  promptOptimization: {
    plan: {
      id: "plan_a", status: "confirmed", visualStyle: "Clean studio",
      factsSnapshot: {
        productName: "Product A", brand: "Brand A", dimensions: "10 x 20 cm",
        packageText: ["BOX A", "10 ML"], skus: [{ id: "sku_a", label: "Rose" }],
        claims: ["Claim A"], usageAdvice: ["Use daily"], modelProfile: "Adult model"
      },
      suiteSlots: [{ slotType: "hero", userDirection: "Front view" }]
    },
    items: [{ id: "item_a", slotIndex: 1, chinesePrompt: "Prompt A" }]
  },
  jobs: [{ id: "job_a", status: "succeeded" }],
  versions: [{ id: "version_a", jobId: "job_a", assetId: "result_a" }]
};
const restored = snapshotFromTaskDetail(detail);
assert.equal(restored.formValues.temuProductName, "Product A");
assert.equal(restored.clientSubmissionId, "submission_server_a");
assert.equal(restored.formValues.temuBrand, "Brand A");
assert.equal(restored.formValues.temuDimensions, "10 x 20 cm");
assert.equal(restored.formValues.temuPackageText, "BOX A\n10 ML");
assert.equal(restored.formValues.temuSkus, "sku_a | Rose");
assert.equal(restored.formValues.temuUsageAdvice, "Use daily");
assert.equal(restored.formValues.temuModelProfile, "Adult model");
assert.equal(restored.formValues.temuVisualStyle, "Clean studio");
assert.equal(restored.formValues.temuPromptPipelineVersion, "legacy_v5",
  "A historical server Plan without a version remains on the legacy fallback");
assert.equal(restored.formValues.temuCreativeDirection, "");
assert.deepEqual(restored.selectedAssets.map((asset) => asset.id), ["standard_a", "primary_a", "angle_a", "style_a", "generated_a"]);
assert.deepEqual(restored.standardAssets.map((asset) => asset.id), ["standard_a", "primary_a", "angle_a"]);
assert.deepEqual(restored.styleAssets.map((asset) => asset.id), ["style_a"]);
assert.deepEqual(restored.generatedAssets.map((asset) => asset.id), ["generated_a"]);
assert.deepEqual(restored.generatedImages.map((asset) => asset.id), ["generated_a"]);
assert.equal(restored.stage, "results");
assert.equal(deriveSuiteStage(restored), "results");

const restoredIdentity = snapshotFromTaskDetail({
  task: { id: "task_identity_restore", workflowType: "suite" },
  assets: [{ id: "identity_front", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_identity_restore", pipelineVersion: "identity_creative_v1", status: "planned",
      userDirection: "更年轻大胆，但保持产品绝对保真", factsSnapshot: { sourceAssetIds: ["identity_front"] }
    },
    items: []
  }
});
assert.equal(restoredIdentity.formValues.temuPromptPipelineVersion, "identity_creative_v1");
assert.equal(restoredIdentity.formValues.temuCreativeDirection, "更年轻大胆，但保持产品绝对保真",
  "An identity server Plan hydrates its persisted creative direction into the workspace");

const restoredPreparing = snapshotFromTaskDetail({
  task: {
    id: "task_preparing_restore", workflowType: "suite", status: "asset_uploaded",
    submissionStatus: "preparing", updatedAt: new Date().toISOString()
  },
  assets: [{ id: "preparing_product", type: "product_standard" }],
  promptOptimization: null,
  jobs: [],
  versions: []
});
assert.equal(restoredPreparing.activity.planning, true,
  "Reopening a recently preparing suite task must keep duplicate analysis disabled");
assert.equal(restoredPreparing.activity.tone, "working");

const restoredAnalyzing = snapshotFromTaskDetail({
  task: { id: "task_analyzing_restore", workflowType: "suite", submissionStatus: "preparing" },
  assets: [{ id: "analyzing_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_analyzing_restore", status: "draft",
      factsSnapshot: { sourceAssetIds: ["analyzing_product"] },
      promptExecutions: [{
        id: "execution_analyzing", kind: "analysis", status: "started",
        startedAt: new Date().toISOString(), stages: []
      }]
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredAnalyzing.activity.planning, true,
  "Reopening a task with a started analysis keeps duplicate analysis disabled");

const restoredBetweenPlanAndAnalysis = snapshotFromTaskDetail({
  task: { id: "task_plan_handoff_restore", workflowType: "suite", submissionStatus: "preparing" },
  assets: [{ id: "handoff_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_handoff_restore", status: "draft", updatedAt: new Date().toISOString(),
      factsSnapshot: { sourceAssetIds: ["handoff_product"] }, promptExecutions: []
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredBetweenPlanAndAnalysis.activity.planning, true,
  "The short Plan-to-analysis handoff remains locked after reopening");

const restoredPromptPlanning = snapshotFromTaskDetail({
  task: { id: "task_prompt_planning_restore", workflowType: "suite", submissionStatus: "preparing" },
  assets: [{ id: "prompt_planning_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_prompt_planning_restore", status: "reviewed",
      factsSnapshot: { sourceAssetIds: ["prompt_planning_product"] },
      promptExecutions: [{
        id: "execution_prompt_planning", kind: "planning", status: "started",
        startedAt: new Date().toISOString(), stages: []
      }]
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredPromptPlanning.activity.approving, true,
  "Reopening during Prompt planning must preserve the pending action");
assert.equal(restoredPromptPlanning.activity.planning, false);

const identityPlanningStartedAt = new Date(Date.now() - 16 * 60 * 1000).toISOString();
const restoredExpiredIdentityPlanning = snapshotFromTaskDetail({
  task: { id: "task_expired_identity_planning", workflowType: "suite" },
  promptExecutionLeaseMs: 30 * 60 * 1000,
  identityPlanningLeaseMs: 15 * 60 * 1000,
  promptOptimization: {
    plan: {
      id: "plan_expired_identity_planning", pipelineVersion: "identity_creative_v1", status: "reviewed",
      creativeRevision: 1, factsSnapshot: { sourceAssetIds: [] }, promptExecutions: [],
      identityPlanning: { status: "started", creativeRevision: 1, startedAt: identityPlanningStartedAt }
    },
    items: []
  }
});
assert.equal(restoredExpiredIdentityPlanning.activity.approving, false,
  "Identity planning expiry uses the server identity lease instead of a longer generic execution lease");

const longIdentityPlanningStartedAt = new Date(Date.now() - 70 * 60 * 1000).toISOString();
const restoredLongIdentityPlanning = snapshotFromTaskDetail({
  task: { id: "task_long_identity_planning", workflowType: "suite" },
  promptExecutionLeaseMs: 60 * 60 * 1000,
  identityPlanningLeaseMs: 2 * 60 * 60 * 1000,
  promptOptimization: {
    plan: {
      id: "plan_long_identity_planning", pipelineVersion: "identity_creative_v1", status: "reviewed",
      creativeRevision: 1, factsSnapshot: { sourceAssetIds: [] }, promptExecutions: [],
      identityPlanning: { status: "started", creativeRevision: 1, startedAt: longIdentityPlanningStartedAt }
    },
    items: []
  }
});
assert.equal(restoredLongIdentityPlanning.activity.approving, true,
  "Identity planning remains locked for the exact longer server identity lease");

const restoredUnauthorized = snapshotFromTaskDetail({
  task: { id: "task_unauthorized_restore", workflowType: "suite", submissionStatus: "preparing" },
  assets: [{ id: "unauthorized_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_unauthorized_restore", status: "draft",
      factsSnapshot: { sourceAssetIds: ["unauthorized_product"] },
      promptExecutions: [{
        id: "execution_unauthorized", kind: "analysis", status: "failed",
        stages: [{
          stage: "product_visual_analysis", status: "failed",
          errorCode: "MODEL_NOT_AUTHORIZED", errorMessage: "Visual analyzer authentication failed"
        }]
      }]
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredUnauthorized.activity.planning, false,
  "A persisted authorization failure must allow an intentional retry");
assert.equal(restoredUnauthorized.activity.tone, "error");
assert.match(restoredUnauthorized.activity.message, /未授权/,
  "A persisted model authorization failure must restore actionable Chinese feedback");

const stalePreparationTimestamp = new Date(Date.now() - 16 * 60 * 1000).toISOString();
const restoredLongLeaseExecution = snapshotFromTaskDetail({
  promptExecutionLeaseMs: 30 * 60 * 1000,
  task: { id: "task_long_lease", workflowType: "suite", submissionStatus: "preparing" },
  assets: [{ id: "long_lease_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_long_lease", status: "draft",
      factsSnapshot: { sourceAssetIds: ["long_lease_product"] },
      promptExecutions: [{
        id: "execution_long_lease", kind: "analysis", status: "started",
        startedAt: stalePreparationTimestamp, stages: []
      }]
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredLongLeaseExecution.activity.planning, true,
  "Client restoration honors the authoritative server execution lease");

const restoredAbandonedExecution = snapshotFromTaskDetail({
  task: {
    id: "task_abandoned_restore", workflowType: "suite", submissionStatus: "preparing",
    updatedAt: stalePreparationTimestamp
  },
  assets: [{ id: "abandoned_product", type: "product_standard" }],
  promptOptimization: {
    plan: {
      id: "plan_abandoned_restore", status: "draft", updatedAt: stalePreparationTimestamp,
      factsSnapshot: { sourceAssetIds: ["abandoned_product"] },
      promptExecutions: [{
        id: "execution_abandoned", kind: "analysis", status: "started",
        startedAt: stalePreparationTimestamp, stages: []
      }]
    },
    items: []
  },
  jobs: [],
  versions: []
});
assert.equal(restoredAbandonedExecution.activity.planning, false,
  "An expired started analysis cannot permanently disable retry");
assert.equal(restoredAbandonedExecution.activity.tone, "error");

const restoredAbandonedPreparation = snapshotFromTaskDetail({
  task: {
    id: "task_abandoned_preparation", workflowType: "suite", status: "asset_uploaded",
    submissionStatus: "preparing",
    updatedAt: stalePreparationTimestamp
  },
  assets: [{ id: "abandoned_preparation_product", type: "product_standard" }],
  promptOptimization: null,
  jobs: [],
  versions: []
});
assert.equal(restoredAbandonedPreparation.activity.planning, false,
  "An expired preparation lease must not permanently disable retry");
assert.equal(restoredAbandonedPreparation.activity.tone, "error");

const mutablePlan = { suiteSlots: [{ slotType: "hero" }] };
const isolated = snapshotFromDraft({ id: "draft_clone", formState: { plan: mutablePlan } });
mutablePlan.suiteSlots[0].slotType = "comparison";
assert.equal(isolated.plan.suiteSlots[0].slotType, "hero");
isolated.plan.suiteSlots[0].slotType = "model";
assert.equal(snapshotFromDraft({ id: "draft_clone", formState: { plan: isolated.plan } }).plan.suiteSlots[0].slotType, "model");
const planStore = createSuiteWorkspaceStore();
planStore.activate({ source: "local-draft", id: "draft_store_clone" }, isolated);
const retrieved = planStore.get("local-draft:draft_store_clone");
retrieved.plan.suiteSlots[0].slotType = "usage_scene";
assert.equal(planStore.get("local-draft:draft_store_clone").plan.suiteSlots[0].slotType, "model");

const renders = [];
const store = createSuiteWorkspaceStore({ onActiveChange: (snapshot) => renders.push(snapshot.formValues.temuProductName) });
store.activate({ source: "local-draft", id: "draft_a" }, draft);
store.activate({ source: "local-draft", id: "draft_b" }, blank);
store.update("local-draft:draft_a", (value) => ({ ...value, formValues: { ...value.formValues, temuProductName: "A finished" } }));
assert.equal(store.get("local-draft:draft_a").formValues.temuProductName, "A finished");
assert.equal(store.get("local-draft:draft_b").formValues.temuProductName, "");
assert.deepEqual(renders, ["Product A", ""]);

store.replace("local-draft:draft_a", { ...draft, formValues: { ...draft.formValues, temuProductName: "A replaced" } });
store.update("local-draft:draft_a", (value) => ({ ...value, formValues: { ...value.formValues, temuProductName: "A inactive" } }));
assert.deepEqual(renders, ["Product A", ""]);
store.replace("local-draft:draft_b", { ...blank, formValues: { ...blank.formValues, temuProductName: "B replaced" } });
store.update("local-draft:draft_b", (value) => ({ ...value, formValues: { ...value.formValues, temuProductName: "B updated" } }));
assert.deepEqual(renders, ["Product A", "", "B replaced", "B updated"]);

store.activate({ source: "server-task", id: "task_b" }, draft);
assert.deepEqual(store.get("server-task:task_b").workspaceRef, { source: "server-task", id: "task_b" });

store.rekey("local-draft:draft_a", { source: "server-task", id: "task_a" });
assert.equal(store.get("local-draft:draft_a"), null);
assert.equal(store.get("server-task:task_a").formValues.temuProductName, "A inactive");
assert.deepEqual(store.get("server-task:task_a").workspaceRef, { source: "server-task", id: "task_a" });
store.rekey("server-task:task_b", { source: "server-task", id: "task_b_rekeyed" });
assert.equal(store.getActiveKey(), "server-task:task_b_rekeyed");
assert.deepEqual(renders, ["Product A", "", "B replaced", "B updated", "Product A", "Product A"]);

store.clear();
assert.equal(store.getActiveKey(), null, "Session purge must release the active suite identity");
for (const key of ["local-draft:draft_b", "server-task:task_a", "server-task:task_b_rekeyed"]) {
  assert.equal(store.get(key), null, `Session purge must remove cached suite partition ${key}`);
}

console.log(JSON.stringify({ ok: true, cases: 39 }, null, 2));
