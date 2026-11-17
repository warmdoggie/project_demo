const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  createConversation,
  referencesForNextTurn,
  recordTurn
} = require("../../singleConversationContext.js");
const { createController, createWorkspaceStore } = require("../../singleConversationWorkspace.js");
const { downloadSequential } = require("../../historySelection.js");

function verifyFixedReferencesRemainUntilRemoved() {
  const initial = createConversation({
    fixedReferences: [
      { id: "product-card:lip-024", kind: "product_card" },
      { id: "asset_product", kind: "product_image" },
      { id: "asset_layout", kind: "reference_image" }
    ]
  });

  const afterFirstResult = recordTurn(initial, {
    prompt: "Use a pale pink background.",
    generatedReference: { id: "generated_v1", versionId: "version_1" }
  });

  assert.deepEqual(
    referencesForNextTurn(afterFirstResult).map((reference) => reference.id),
    ["product-card:lip-024", "asset_product", "asset_layout"]
  );
}

function verifyGeneratedImagesNeverBecomeTheNextBaseline() {
  const initial = createConversation({
    fixedReferences: [{ id: "asset_product", kind: "product_image" }]
  });
  const afterV1 = recordTurn(initial, {
    prompt: "Move the product to the right.",
    generatedReference: { id: "generated_v1", versionId: "version_1" }
  });
  const afterV2 = recordTurn(afterV1, {
    prompt: "Make the background lighter.",
    generatedReference: { id: "generated_v2", versionId: "version_2" }
  });

  assert.deepEqual(
    referencesForNextTurn(afterV2).map((reference) => reference.id),
    ["asset_product"]
  );
  assert.deepEqual(afterV2.turns.map((turn) => turn.prompt), [
    "Move the product to the right.",
    "Make the background lighter."
  ]);
}

verifyFixedReferencesRemainUntilRemoved();
verifyGeneratedImagesNeverBecomeTheNextBaseline();

async function verifyConversationEntryUsesAnIndependentCreateThenReviseFlow() {
  const requests = [];
  let uploadedAssetIndex = 0;
  const request = async (url, options = {}) => {
    requests.push({ url, body: options.body });
    if (url === "/api/tasks") return { task: { id: "task_chat" } };
    if (url === "/api/tasks/task_chat/assets/upload") {
      uploadedAssetIndex += 1;
      return { assets: [{ id: `asset_p${uploadedAssetIndex}` }] };
    }
    if (url === "/api/tasks/task_chat/generation-jobs") {
      return { job: { id: requests.filter((item) => item.url.endsWith("/generation-jobs")).length === 1 ? "job_v1" : "job_v2" } };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const pollJob = async ({ jobId, onUpdate }) => {
    assert.equal(typeof onUpdate, "function", "Conversation polling requires a progress callback");
    const detail = jobId === "job_v1"
      ? {
        job: { id: jobId, status: "succeeded" },
        versions: [{ id: "version_1", assetId: "generated_v1", versionNumber: 1 }],
        assets: [{ id: "generated_v1", url: "/generated-v1.png" }]
      }
      : {
        job: { id: jobId, status: "succeeded" },
        versions: [{ id: "version_2", assetId: "generated_v2", versionNumber: 2 }],
        assets: [{ id: "generated_v2", url: "/generated-v2.png" }]
      };
    onUpdate(detail);
    return detail;
  };
  const controller = createController({
    request,
    pollJob,
    randomUUID: (() => {
      let sequence = 0;
      return () => `conversation_${++sequence}`;
    })(),
    createFormData: () => ({ entries: [], append(name, value) { this.entries.push([name, value]); } })
  });
  controller.addFiles([
    { name: "product.png", type: "image/png" },
    { name: "layout.png", type: "image/png" }
  ]);

  await controller.submit({
    prompt: "Pale pink background",
    modelConfig: { model: "gemini-3-pro-image-preview-official", size: "4:5", resolution: "4K" }
  });
  controller.removeFile(controller.getState().fixedFiles[0].id);
  await controller.submit({
    prompt: "Make it lighter",
    modelConfig: { model: "gpt-image-2", size: "16:9", resolution: "1K" }
  });

  const taskCreate = requests.find((item) => item.url === "/api/tasks");
  assert.equal(taskCreate.body.workflowType, "single_conversation",
    "Conversational tasks need a distinct workflow identity for sidebar routing and restoration");
  assert.equal(taskCreate.body.title, "Pale pink background",
    "The first prompt must give each conversational task a distinguishable sidebar title");
  assert.equal(taskCreate.body.productName, "对话式单图",
    "Conversational image creation should use an internal task name without asking the user for product facts");
  const generation = requests.find((item) => item.url.endsWith("/generation-jobs"));
  assert.deepEqual(generation.body.inputAssetIds, ["asset_p1", "asset_p2"]);
  assert.equal(generation.body.pipelineVersion, "legacy_v5",
    "Conversational single-image generation must stay on the legacy pipeline even when the server default changes");
  assert.deepEqual(generation.body.modelConfig, {
      size: "4:5",
      quality: "high",
      model: "gemini-3-pro-image-preview-official",
      resolution: "4K"
    });
  assert.match(generation.body.prompt.systemInstruction, /P1, P2/,
    "The provider should receive the user's P-image numbering convention");
  assert.deepEqual(
    requests.filter((item) => item.url.endsWith("/assets/upload")).map((item) => item.body.entries[1]),
    [["type", "reference_layout"], ["type", "reference_layout"]],
    "Every uploaded P image should use one neutral reference type in upload order"
  );
  assert.equal(generation.body.prompt.userPrompt, "Pale pink background");
  const generations = requests.filter((item) => item.url.endsWith("/generation-jobs"));
  assert.equal(generations.length, 2,
    "Every conversational turn must submit an independent generation from the current attachments");
  assert.deepEqual(generations[1].body.inputAssetIds, ["asset_p2"],
    "A later turn must use the attached image asset, never the previous generated version");
  assert.equal(generations[1].body.parentVersionId, undefined,
    "A later conversational turn must not inherit the previous generated version as its parent");
  assert.equal(generations[1].body.prompt.userPrompt, "Make it lighter");
  assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), [
    "Pale pink background",
    "Make it lighter"
  ]);
  assert.equal(controller.getState().latestVersion.id, "version_2");
}

async function verifySelectedVersionNeverChangesAttachmentBaseline() {
  let generationBody = null;
  const controller = createController({
    request: async (url, options = {}) => {
      if (url === "/api/tasks/task_branch/generation-jobs") {
        generationBody = options.body;
        return { job: { id: "job_branch" } };
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    pollJob: async () => ({
      versions: [{ id: "version_3", assetId: "asset_3", versionNumber: 3 }],
      assets: [{ id: "asset_3", url: "/version-3.png" }]
    }),
    initialState: {
      task: { id: "task_branch" },
      fixedAssets: [{ id: "asset_context", contextFileId: "asset_context" }],
      turns: [
        { prompt: "first", version: { id: "version_1", assetId: "asset_1", versionNumber: 1 }, asset: { id: "asset_1", url: "/version-1.png" } },
        { prompt: "second", version: { id: "version_2", assetId: "asset_2", versionNumber: 2 }, asset: { id: "asset_2", url: "/version-2.png" } }
      ],
      latestVersion: { id: "version_2", assetId: "asset_2", versionNumber: 2 },
      latestAsset: { id: "asset_2", url: "/version-2.png" },
      phase: "ready"
    }
  });

  controller.selectVersion("version_1");
  assert.equal(controller.getState().latestVersion.id, "version_1",
    "Selecting an earlier result must still update the visible preview");
  await controller.submit({ prompt: "Branch from V1", modelConfig: { model: "gpt-image-2" } });
  assert.deepEqual(generationBody.inputAssetIds, ["asset_context"],
    "Selecting an earlier result must not replace the attached image baseline");
  assert.equal(generationBody.parentVersionId, undefined,
    "A conversational turn must not inherit any generated version as its parent");
  assert.equal(controller.getState().turns.at(-1).parentVersionId, null,
    "Attachment-based turns must not claim a generated parent in history");
}

async function verifyLocalizedRevisionCarriesTheSelectedRegion() {
  let generationBody = null;
  const controller = createController({
    request: async (url, options = {}) => {
      if (url === "/api/tasks/task_local_edit/generation-jobs") {
        generationBody = options.body;
        return { job: { id: "job_local_edit" } };
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    pollJob: async () => ({
      versions: [{ id: "version_2", assetId: "asset_2", versionNumber: 2 }],
      assets: [{ id: "asset_2", url: "/version-2.png" }]
    }),
    initialState: {
      task: { id: "task_local_edit" },
      fixedAssets: [{ id: "asset_context", contextFileId: "asset_context" }],
      turns: [{
        prompt: "first",
        version: { id: "version_1", assetId: "asset_1", versionNumber: 1 },
        asset: { id: "asset_1", url: "/version-1.png" }
      }],
      latestVersion: { id: "version_1", assetId: "asset_1", versionNumber: 1 },
      latestAsset: { id: "asset_1", url: "/version-1.png" },
      phase: "ready"
    }
  });
  const editRegion = { x: 0.12, y: 0.2, width: 0.31, height: 0.26 };

  controller.setEditRegion(editRegion);
  await controller.submit({ prompt: "Remove the label in this area", modelConfig: { model: "gpt-image-2" } });

  assert.deepEqual(generationBody.editRegion, editRegion,
    "A localized conversation revision must send its normalized selection to the backend");
  assert.deepEqual(generationBody.prompt.assistScopes, ["localized_region"],
    "A localized revision must identify its semantic target scope");
  assert.equal(controller.getState().editRegion, null,
    "A successful localized revision must clear the pending selection");
  assert.deepEqual(controller.getState().turns.at(-1).editRegion, editRegion,
    "The completed turn must retain the annotation region for history rendering");
}

function verifyBackgroundCompletionStaysWithItsOriginWorkspace() {
  assert.equal(typeof createWorkspaceStore, "function",
    "Conversational single-image creation needs a task-keyed workspace store");
  const store = createWorkspaceStore();
  const draftA = { source: "local-draft", id: "draft_a", workflowType: "single_conversation" };
  const draftB = { source: "local-draft", id: "draft_b", workflowType: "single_conversation" };
  const taskA = { source: "server-task", id: "task_a", workflowType: "single_conversation" };

  store.activate(draftA, { promptText: "A", phase: "generating" });
  store.activate(draftB, { promptText: "B", phase: "idle" });
  store.update(draftA, (snapshot) => ({ ...snapshot, phase: "ready", resultId: "version_a" }));

  assert.equal(store.getActive().promptText, "B",
    "A late result must not replace the active B conversation");
  assert.equal(store.get(draftA).resultId, "version_a",
    "The late result must still be retained in its originating conversation");
  store.promote(draftA, taskA);
  assert.equal(store.get(draftA), null, "Promoting a draft must remove its obsolete partition key");
  assert.equal(store.get(taskA).resultId, "version_a",
    "Draft promotion must retain the conversation state under the server task key");
  assert.equal(store.getActive().promptText, "B",
    "Promoting background A must not change the active B conversation");
}

async function verifyBackendAcceptsConversationWorkflowIdentity() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-conversation-task-"));
  process.env.STORAGE_DRIVER = "sqlite";
  const taskService = require("../services/taskService");
  let task;
  await assert.doesNotReject(async () => {
    task = await taskService.createTask({
      title: "Conversation A",
      productName: "对话式单图",
      workflowType: "single_conversation",
      imageTypes: ["main"],
      brief: { promptText: "Create image A" }
    }, { id: "conversation-user", role: "designer" });
  }, "The server must accept conversational tasks as a first-class workflow");
  assert.equal(task.workflowType, "single_conversation",
    "The server must persist the workflow identity used by task routing");
}

async function verifyGeneratedConversationImageOpensPreview() {
  const originalDocument = global.document;
  const originalFormData = global.FormData;
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;
  const createdElements = [];

  class FakeElement {
    constructor(tagName = "div") {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.listeners = {};
      this.parentElement = { classList: { toggle() {} } };
      this.classList = { toggle() {} };
      this.value = "";
      this.files = [];
      this.scrollHeight = 100;
      this.focused = false;
      this.hidden = false;
      this.style = {};
      this.naturalWidth = 600;
      this.naturalHeight = 400;
      this.complete = false;
    }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    append(...children) { this.children.push(...children); }
    focus() { this.focused = true; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400 }; }
    setAttribute(name, value) { this[name] = value; }
    set innerHTML(_value) { this.children = []; }
    async dispatch(name, event = {}) { return this.listeners[name]?.(event); }
  }

  const ids = [
    "singleConversationForm", "singleConversationPrompt", "singleConversationFiles",
    "singleConversationModel", "singleConversationRatio", "singleConversationResolution",
    "singleConversationTransparentBackground",
    "singleConversationContextList", "singleConversationThread", "singleConversationStatus",
    "singleConversationSubmit", "singleConversationContextCount", "singleConversationEditContext",
    "singleConversationClearEditRegion", "singleConversationImageEditor", "singleConversationEditorStage",
    "singleConversationEditorImage", "singleConversationEditorSelection", "singleConversationEditorComment",
    "singleConversationEditorClose", "singleConversationEditorClear", "singleConversationEditorCancel",
    "singleConversationEditorApply"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  elements.singleConversationPrompt.value = "Create the first image";
  elements.singleConversationModel.value = "gpt-image-2";
  elements.singleConversationRatio.value = "9:16";
  elements.singleConversationResolution.value = "4K";
  elements.singleConversationTransparentBackground.checked = false;
  const submittedGenerationConfigs = [];
  const polledJobIds = [];
  let holdNextPoll = false;
  let releasePendingPoll = null;
  const initialDrafts = [];

  global.document = {
    createElement(tagName) {
      const element = new FakeElement(tagName);
      createdElements.push(element);
      return element;
    }
  };
  global.FormData = class { append() {} };
  URL.createObjectURL = () => "blob:product";
  URL.revokeObjectURL = () => {};

  try {
    const previewCalls = [];
    const downloadedVersionIds = [];
    let downloadFailure = null;
    let releaseDownload = null;
    let holdDownload = false;
    const controller = require("../../singleConversationWorkspace.js").mount({
      ensureDraft: async (projection) => {
        initialDrafts.push(projection);
        controller.restoreDraft({ id: "first-send-draft", ...projection });
      },
      root: { querySelector: (selector) => elements[selector.slice(1)] },
      request: async (url, options = {}) => {
        if (url === "/api/tasks") return { task: { id: "task_preview" } };
        if (url === "/api/tasks/task_preview/assets/upload") return { assets: [{ id: "asset_product" }] };
        if (url.endsWith("/generation-jobs")) {
          submittedGenerationConfigs.push(options.body);
          return { job: { id: submittedGenerationConfigs.length === 1 ? "job_preview" : "job_revision" } };
        }
        if (url === "/api/tasks/task_resume") {
          return {
            task: { id: "task_resume", workflowType: "single_conversation", brief: { promptText: "Resume me" } },
            assets: [
              { id: "asset_source", type: "reference_layout", originalName: "source.png", url: "/source.png" },
              { id: "asset_previous", type: "generated_output", url: "/previous.png" },
              { id: "asset_preview", type: "generated_output", url: "/generated-preview.png" }
            ],
            versions: [
              { id: "version_previous", assetId: "asset_previous", versionNumber: 1 },
              { id: "version_preview", assetId: "asset_preview", versionNumber: 2 }
            ],
            jobs: [{ id: "job_resume", status: "succeeded" }]
          };
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      pollJob: async ({ jobId } = {}) => {
        polledJobIds.push(jobId);
        if (holdNextPoll) {
          holdNextPoll = false;
          await new Promise((resolve) => { releasePendingPoll = resolve; });
        }
        return {
        job: { id: jobId || "job_preview", status: "succeeded" },
        versions: [{ id: "version_preview", assetId: "asset_preview", versionNumber: 1 }],
        assets: [{ id: "asset_preview", url: "/generated-preview.png" }]
      };
      },
      openImage: (url, caption) => previewCalls.push({ url, caption }),
      downloadImages: (versionIds) => downloadSequential(versionIds.map((id) => ({ id })), {
        fetchDownload: async ({ id }) => {
          if (holdDownload) {
            holdDownload = false;
            await new Promise((resolve) => { releaseDownload = resolve; });
          }
          if (id === downloadFailure?.id) throw downloadFailure.error;
          return { blob: id, fileName: `${id}.png` };
        },
        saveBlob: async (versionId) => downloadedVersionIds.push(versionId),
        wait: async () => {}
      })
    });
    for (const method of ["restoreDraft", "openServerTask", "captureDraft", "disposeActiveTask", "evictWorkspace", "reset"]) {
      assert.equal(typeof controller[method], "function",
        `Conversational workspace must expose ${method} for shared task coordination`);
    }
    assert.equal(
      elements.singleConversationContextList.children.length,
      0,
      "The conversation context row should start empty"
    );
    let pastePrevented = false;
    await elements.singleConversationPrompt.dispatch("paste", {
      clipboardData: {
        files: [{ name: "pasted-reference.png", type: "image/png" }]
      },
      preventDefault() { pastePrevented = true; }
    });
    assert.equal(
      elements.singleConversationContextList.children.length,
      1,
      "Pasting an image into the prompt should add it as a conversation reference"
    );
    assert.equal(pastePrevented, true,
      "Image pastes should be handled by the composer instead of inserting an object into the prompt");
    controller.removeFile(controller.getState().fixedFiles[0].id);
    elements.singleConversationFiles.files = [{ name: "asset_1788332204642_long-file-name.png", type: "image/png" }];
    await elements.singleConversationFiles.dispatch("change");
    assert.equal(
      elements.singleConversationContextCount.textContent,
      "1 张图片",
      "The context count should describe the number of images without calling them P-images"
    );
    const uploadedImageCard = elements.singleConversationContextList.children[0];
    assert.equal(uploadedImageCard.className, "single-conversation-context-card image-card");
    assert.deepEqual(
      uploadedImageCard.children[1].children.map((child) => child.textContent),
      ["P1"],
      "P-image cards should show only the short P label instead of the uploaded file identifier"
    );

    assert.equal(initialDrafts.length, 0, "Opening and attaching an image must not create an empty task");
    await elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    assert.equal(initialDrafts.length, 1, "The first send must create a coordinated draft");
    assert.equal(initialDrafts[0].formState.promptText, "Create the first image");
    assert.equal(initialDrafts[0].formState.conversationState.fixedFiles.length, 1,
      "Lazy creation must preserve the attached reference image");
    assert.deepEqual(submittedGenerationConfigs[0].modelConfig, {
      provider: "apimart",
      size: "9:16",
      quality: "high",
      model: "gpt-image-2",
      resolution: "4K"
    }, "The composer model, ratio, and resolution selectors should control the submitted generation config");
    assert.equal(
      elements.singleConversationFiles.disabled,
      false,
      "Reference image input should remain available after the first generation"
    );
    elements.singleConversationFiles.files = [{ name: "new-reference.png", type: "image/png" }];
    await elements.singleConversationFiles.dispatch("change");
    assert.equal(elements.singleConversationContextList.children.length, 1,
      "Submitted references must leave the composer before the next task");
    elements.singleConversationPrompt.value = "Use the new reference where helpful";
    elements.singleConversationResolution.value = "1K";
    elements.singleConversationTransparentBackground.checked = true;
    await elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    assert.deepEqual(submittedGenerationConfigs[1].modelConfig, {
      provider: "apimart",
      model: "gpt-image-2",
      quality: "high",
      size: "9:16",
      resolution: "1K",
      outputFormat: "png",
      background: "transparent"
    }, "Resolution and optional transparency should apply to later conversational revisions");
    assert.deepEqual(submittedGenerationConfigs[1].inputAssetIds, ["asset_product"],
      "A new task should use only its newly attached reference");
    const resultImage = createdElements.find((element) => element.tagName === "IMG" && element.src === "/generated-preview.png");
    assert.ok(resultImage, "Conversation result should render its generated image");
    await resultImage.dispatch("click");
    assert.deepEqual(previewCalls, [{ url: "/generated-preview.png", caption: "V1 已生成" }]);
    const saveButtons = createdElements.filter((element) => element.tagName === "BUTTON" && element["data-save-result"] === "true");
    assert.equal(saveButtons.length >= 1, true, "Every generated result should expose a save-image action");
    await saveButtons.at(-1).dispatch("click");
    assert.deepEqual(downloadedVersionIds, ["version_preview"], "Saving a result should download its generated version");
    const editTaskDetail = {
      task: { id: "task_edit", workflowType: "single_conversation", brief: { promptText: "First version" } },
      assets: [
        { id: "asset_edit_1", type: "generated_output", url: "/edit-1.png" },
        { id: "asset_edit_2", type: "generated_output", url: "/edit-2.png" }
      ],
      versions: [
        { id: "version_edit_1", assetId: "asset_edit_1", versionNumber: 1 },
        { id: "version_edit_2", assetId: "asset_edit_2", versionNumber: 2 }
      ],
      revisionRequests: [{
        id: "revision_edit_2",
        versionId: "version_edit_1",
        resultVersionId: "version_edit_2",
        instruction: "Make the background warmer",
        status: "done"
      }],
      jobs: []
    };
    controller.openServerTask(editTaskDetail, {
      workspaceRef: { source: "server-task", id: "task_edit", workflowType: "single_conversation" }
    });
    assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), [
      "First version",
      "Make the background warmer"
    ], "Reopening a conversation must restore every persisted revision message instead of placeholders");
    const obsoleteResultButtons = createdElements.filter((element) => element.tagName === "BUTTON"
      && ["编辑此图", "圈选局部"].includes(element.textContent));
    assert.equal(obsoleteResultButtons.length, 0,
      "Generated results should no longer expose the edit or local-selection buttons");

    elements.singleConversationPrompt.value = "Keep testing the selected version";
    holdNextPoll = true;
    const pendingRevision = elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(submittedGenerationConfigs.at(-1).parentVersionId, undefined,
      "Selecting V1, switching tasks, reopening task A, and submitting must still use attachments instead of V1");
    releasePendingPoll();
    await pendingRevision;
    controller.openServerTask({
      task: { id: "task_resume", workflowType: "single_conversation", brief: { promptText: "Resume me" } },
      assets: [
        { id: "asset_source", type: "reference_layout", originalName: "source.png", url: "/source.png" },
        { id: "asset_previous", type: "generated_output", url: "/previous.png" }
      ],
      versions: [{ id: "version_previous", assetId: "asset_previous", versionNumber: 1 }],
      jobs: [
        { id: "job_previous", status: "succeeded" },
        { id: "job_resume", status: "running", slots: [{ status: "polling" }] }
      ]
    }, {
      workspaceRef: { source: "server-task", id: "task_resume", workflowType: "single_conversation" }
    });
    controller.addFiles([{ name: "unsent-resume.png", type: "image/png" }]);
    await elements.singleConversationContextList.children[0].children[2].dispatch("click");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(polledJobIds.includes("job_resume"), true,
      "Opening an active conversational task must resume its existing generation job");
    assert.deepEqual(controller.getState().fixedFiles, [],
      "An authoritative resume refresh must preserve locally removed fixed references");
    assert.deepEqual(controller.getState().turns.map((turn) => turn.version.id), ["version_previous", "version_preview"],
      "A job-scoped resume response must append to restored history instead of replacing it");

    controller.openServerTask({
      task: { id: "task_form_a", workflowType: "single_conversation" }, assets: [], versions: [], jobs: []
    }, { workspaceRef: { source: "server-task", id: "task_form_a", workflowType: "single_conversation" } });
    elements.singleConversationPrompt.value = "Unsent A";
    elements.singleConversationModel.value = "gpt-image-2";
    elements.singleConversationRatio.value = "16:9";
    elements.singleConversationResolution.value = "4K";
    elements.singleConversationFiles.files = [{ name: "pending-a.png", type: "image/png" }];
    await elements.singleConversationFiles.dispatch("change");
    controller.disposeActiveTask();
    controller.openServerTask({
      task: { id: "task_form_b", workflowType: "single_conversation" }, assets: [], versions: [], jobs: []
    }, { workspaceRef: { source: "server-task", id: "task_form_b", workflowType: "single_conversation" } });
    elements.singleConversationPrompt.value = "Unsent B";
    elements.singleConversationModel.value = "gemini-3-pro-image-preview-official";
    elements.singleConversationRatio.value = "4:5";
    elements.singleConversationResolution.value = "1K";
    controller.disposeActiveTask();
    controller.openServerTask({
      task: { id: "task_form_a", workflowType: "single_conversation" }, assets: [], versions: [], jobs: []
    }, { workspaceRef: { source: "server-task", id: "task_form_a", workflowType: "single_conversation" } });
    assert.deepEqual({
      prompt: elements.singleConversationPrompt.value,
      model: elements.singleConversationModel.value,
      ratio: elements.singleConversationRatio.value,
      resolution: elements.singleConversationResolution.value
    }, { prompt: "Unsent A", model: "gpt-image-2", ratio: "16:9", resolution: "4K" },
    "Unsent composer state must remain partitioned by server task");
    assert.deepEqual(controller.getState().fixedFiles.map((entry) => entry.name), ["pending-a.png"],
      "A cached task must preserve locally pending context files across a coordinated switch");
    controller.openServerTask({
      task: { id: "task_form_a", workflowType: "single_conversation" },
      assets: [{ id: "asset_external", type: "generated_output", url: "/external.png" }],
      versions: [{ id: "version_external", assetId: "asset_external", versionNumber: 1 }],
      jobs: []
    }, { workspaceRef: { source: "server-task", id: "task_form_a", workflowType: "single_conversation" } });
    assert.equal(controller.getState().latestVersion?.id, "version_external",
      "Reopening a cached idle task must reconcile authoritative server changes");

    const removedContextDetail = {
      task: { id: "task_removed_context", workflowType: "single_conversation" },
      assets: [
        { id: "asset_removed_source", type: "reference_layout", originalName: "remove-me.png", url: "/remove-me.png" },
        { id: "asset_removed_previous", type: "generated_output", url: "/remove-previous.png" }
      ],
      versions: [{ id: "version_removed_previous", assetId: "asset_removed_previous", versionNumber: 1 }],
      jobs: []
    };
    controller.openServerTask(removedContextDetail, {
      workspaceRef: { source: "server-task", id: "task_removed_context", workflowType: "single_conversation" }
    });
    assert.deepEqual(controller.getState().fixedFiles, [], "Previously submitted images must not refill a reopened composer");
    controller.addFiles([{ name: "new-unsent.png", type: "image/png" }]);
    const removeContextButton = elements.singleConversationContextList.children[0].children[2];
    await removeContextButton.dispatch("click");
    elements.singleConversationPrompt.value = "Continue without that reference";
    await elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    controller.disposeActiveTask();
    controller.openServerTask(removedContextDetail, {
      workspaceRef: { source: "server-task", id: "task_removed_context", workflowType: "single_conversation" }
    });
    assert.deepEqual(controller.getState().fixedFiles, [],
      "A locally removed fixed reference must not reappear after a successful revision and reopen");
    controller.openServerTask({
      task: { id: "task_job_prompts", workflowType: "single_conversation", brief: { promptText: "Create the product hero" } },
      assets: [
        { id: "asset_job_1", type: "generated_output", url: "/job-1.png" },
        { id: "asset_job_2", type: "generated_output", url: "/job-2.png" }
      ],
      versions: [
        { id: "version_job_1", jobId: "job_prompt_1", assetId: "asset_job_1", versionNumber: 1 },
        { id: "version_job_2", jobId: "job_prompt_2", assetId: "asset_job_2", versionNumber: 2 }
      ],
      jobs: [
        { id: "job_prompt_1", status: "succeeded", prompt: { userPrompt: "Create the product hero" } },
        { id: "job_prompt_2", status: "succeeded", prompt: { userPrompt: "Move the product to the right" } }
      ],
      revisionRequests: []
    }, {
      workspaceRef: { source: "server-task", id: "task_job_prompts", workflowType: "single_conversation" }
    });
    assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), [
      "Create the product hero",
      "Move the product to the right"
    ], "Reopening a conversation must restore prompts from generation jobs when no revision request exists");

    const batchCandidates = [1, 2, 3].map((index) => ({
      version: { id: `batch_version_${index}`, assetId: `batch_asset_${index}`, versionNumber: 2, candidateIndex: index },
      asset: { id: `batch_asset_${index}`, url: `/batch-${index}.png` }
    }));
    controller.restoreDraft({ id: "batch-download", formState: { conversationState: {
      turns: [
        { prompt: "Earlier result", version: { id: "earlier_version", versionNumber: 1 } },
        { prompt: "Same prompt for three images", candidates: batchCandidates, ...batchCandidates[0] }
      ],
      latestVersion: batchCandidates[0].version,
      latestAsset: batchCandidates[0].asset
    } } });
    const latestSaveButton = () => createdElements.findLast((element) => element["data-save-result"] === "true");
    const secondCandidate = createdElements.findLast((element) => element["aria-label"] === "查看候选 2");
    await secondCandidate.dispatch("click");
    downloadedVersionIds.length = 0;
    await latestSaveButton().dispatch("click");
    assert.deepEqual(downloadedVersionIds, ["batch_version_1", "batch_version_2", "batch_version_3"],
      "One save must download every candidate in its turn, regardless of preview selection, excluding other turns");
    assert.equal(latestSaveButton().textContent, "保存全部图片");
    assert.match(elements.singleConversationStatus.textContent, /3 张/);

    downloadedVersionIds.length = 0;
    downloadFailure = { id: "batch_version_2", error: new Error("Network failure") };
    await latestSaveButton().dispatch("click");
    assert.deepEqual(downloadedVersionIds, ["batch_version_1", "batch_version_3"],
      "A failed candidate must not prevent later candidates from downloading");
    assert.match(elements.singleConversationStatus.textContent, /2 张.*1 张/,
      "Partial failure feedback must report successful and failed download counts");
    assert.equal(latestSaveButton().disabled, false, "A failed batch can be retried");

    downloadedVersionIds.length = 0;
    downloadFailure = { id: "batch_version_2", error: Object.assign(new Error("Session expired"), { status: 401 }) };
    await latestSaveButton().dispatch("click");
    assert.deepEqual(downloadedVersionIds, ["batch_version_1"], "Session expiry must stop the batch");
    assert.match(elements.singleConversationStatus.textContent, /登录.*失效/);

    downloadedVersionIds.length = 0;
    downloadFailure = null;
    holdDownload = true;
    const batchButton = latestSaveButton();
    const saving = batchButton.dispatch("click");
    assert.equal(batchButton.disabled, true, "The save button must be disabled during a batch");
    await batchButton.dispatch("click");
    releaseDownload();
    await saving;
    assert.deepEqual(downloadedVersionIds, ["batch_version_1", "batch_version_2", "batch_version_3"],
      "Repeated clicks while saving must not start duplicate downloads");
    assert.equal(batchButton.disabled, false);
    controller.openEmpty();
    assert.equal(elements.singleConversationPrompt.value, "", "Deleted conversation content must leave the composer");
    assert.equal(controller.getState().turns.length, 0);
    controller.openServerTask({
      task: { id: "task_form_a", workflowType: "single_conversation" }, assets: [], versions: [], jobs: []
    }, { workspaceRef: { source: "server-task", id: "task_form_a", workflowType: "single_conversation" } });
    assert.equal(elements.singleConversationPrompt.value, "Unsent A",
      "Opening an empty composer must not purge another conversation's draft state");
  } finally {
    global.document = originalDocument;
    global.FormData = originalFormData;
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
  }
}

(async () => {
  verifyBackgroundCompletionStaysWithItsOriginWorkspace();
  await verifyBackendAcceptsConversationWorkflowIdentity();
  await verifyConversationEntryUsesAnIndependentCreateThenReviseFlow();
  await verifySelectedVersionNeverChangesAttachmentBaseline();
  await verifyLocalizedRevisionCarriesTheSelectedRegion();
  await verifyGeneratedConversationImageOpensPreview();
  console.log(JSON.stringify({ ok: true, cases: 8 }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
