const assert = require("node:assert/strict");
const {
  createConversation,
  referencesForNextTurn,
  recordTurn
} = require("../../singleConversationContext.js");
const { createController } = require("../../singleConversationWorkspace.js");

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
    ["generated_v1", "product-card:lip-024", "asset_product", "asset_layout"]
  );
}

function verifyOnlyLatestGeneratedImageBecomesTheNextBaseline() {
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
    ["generated_v2", "asset_product"]
  );
  assert.deepEqual(afterV2.turns.map((turn) => turn.prompt), [
    "Move the product to the right.",
    "Make the background lighter."
  ]);
}

verifyFixedReferencesRemainUntilRemoved();
verifyOnlyLatestGeneratedImageBecomesTheNextBaseline();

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
    if (url === "/api/tasks/task_chat/generation-jobs") return { job: { id: "job_v1" } };
    if (url === "/api/revision-batches") return { jobs: [{ id: "job_v2" }] };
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
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "4:5" }
  });
  controller.removeFile(controller.getState().fixedFiles[0].id);
  await controller.submit({
    prompt: "Make it lighter",
    modelConfig: { provider: "apimart", model: "gpt-image-2", size: "16:9" }
  });

  const taskCreate = requests.find((item) => item.url === "/api/tasks");
  assert.equal(taskCreate.body.productName, "对话式单图",
    "Conversational image creation should use an internal task name without asking the user for product facts");
  const generation = requests.find((item) => item.url.endsWith("/generation-jobs"));
  assert.deepEqual(generation.body.inputAssetIds, ["asset_p1", "asset_p2"]);
  assert.deepEqual(generation.body.modelConfig, {
    size: "4:5",
    quality: "draft",
    provider: "apimart",
    model: "gemini-3-pro-image-preview-official"
  });
  assert.match(generation.body.prompt.systemInstruction, /P1, P2/,
    "The provider should receive the user's P-image numbering convention");
  assert.deepEqual(
    requests.filter((item) => item.url.endsWith("/assets/upload")).map((item) => item.body.entries[1]),
    [["type", "reference_layout"], ["type", "reference_layout"]],
    "Every uploaded P image should use one neutral reference type in upload order"
  );
  assert.equal(generation.body.prompt.userPrompt, "Pale pink background");
  const revision = requests.find((item) => item.url === "/api/revision-batches");
  assert.deepEqual(revision.body, {
    versionIds: ["version_1"],
    instruction: "Make it lighter",
    targetScopes: [],
    referenceAssetIds: ["asset_p2"],
    modelConfig: { provider: "apimart", model: "gpt-image-2", size: "16:9" }
  });
  assert.deepEqual(controller.getState().turns.map((turn) => turn.prompt), [
    "Pale pink background",
    "Make it lighter"
  ]);
  assert.equal(controller.getState().latestVersion.id, "version_2");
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
    }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    append(...children) { this.children.push(...children); }
    setAttribute(name, value) { this[name] = value; }
    set innerHTML(_value) { this.children = []; }
    async dispatch(name, event = {}) { return this.listeners[name]?.(event); }
  }

  const ids = [
    "singleConversationForm", "singleConversationPrompt", "singleConversationFiles",
    "singleConversationModel", "singleConversationRatio",
    "singleConversationContextList", "singleConversationThread", "singleConversationStatus",
    "singleConversationSubmit", "singleConversationContextCount"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  elements.singleConversationPrompt.value = "Create the first image";
  elements.singleConversationModel.value = "gpt-image-2";
  elements.singleConversationRatio.value = "9:16";
  let submittedGenerationConfig = null;
  let revisionReferenceAssetIds = null;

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
    const controller = require("../../singleConversationWorkspace.js").mount({
      root: { querySelector: (selector) => elements[selector.slice(1)] },
      request: async (url, options = {}) => {
        if (url === "/api/tasks") return { task: { id: "task_preview" } };
        if (url === "/api/tasks/task_preview/assets/upload") return { assets: [{ id: "asset_product" }] };
        if (url === "/api/tasks/task_preview/generation-jobs") {
          submittedGenerationConfig = options.body?.modelConfig || null;
          return { job: { id: "job_preview" } };
        }
        if (url === "/api/revision-batches") {
          revisionReferenceAssetIds = options.body?.referenceAssetIds || null;
          return { jobs: [{ id: "job_revision" }] };
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      pollJob: async () => ({
        job: { id: "job_preview", status: "succeeded" },
        versions: [{ id: "version_preview", assetId: "asset_preview", versionNumber: 1 }],
        assets: [{ id: "asset_preview", url: "/generated-preview.png" }]
      }),
      openImage: (url, caption) => previewCalls.push({ url, caption })
    });
    assert.equal(
      elements.singleConversationContextList.children.length,
      0,
      "The conversation context row should start empty"
    );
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

    await elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    assert.deepEqual(submittedGenerationConfig, {
      size: "9:16",
      quality: "draft",
      provider: "apimart",
      model: "gpt-image-2"
    }, "The composer model and ratio selectors should control the submitted generation config");
    assert.equal(
      elements.singleConversationFiles.disabled,
      false,
      "Reference image input should remain available after the first generation"
    );
    elements.singleConversationFiles.files = [{ name: "new-reference.png", type: "image/png" }];
    await elements.singleConversationFiles.dispatch("change");
    assert.equal(elements.singleConversationContextList.children.length, 2);
    elements.singleConversationPrompt.value = "Use the new reference where helpful";
    await elements.singleConversationForm.dispatch("submit", { preventDefault() {} });
    assert.deepEqual(revisionReferenceAssetIds, ["asset_product", "asset_product"],
      "A newly added reference should join the existing conversation references");
    const resultImage = createdElements.find((element) => element.tagName === "IMG" && element.src === "/generated-preview.png");
    assert.ok(resultImage, "Conversation result should render its generated image");
    await resultImage.dispatch("click");
    assert.deepEqual(previewCalls, [{ url: "/generated-preview.png", caption: "V1 已生成" }]);
  } finally {
    global.document = originalDocument;
    global.FormData = originalFormData;
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
  }
}

(async () => {
  await verifyConversationEntryUsesAnIndependentCreateThenReviseFlow();
  await verifyGeneratedConversationImageOpensPreview();
  console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
