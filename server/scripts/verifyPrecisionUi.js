const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createSelectionStore } = require("../../assetLibrarySelection");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const workspace = fs.readFileSync(path.join(root, "precisionWorkspace.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
expect(html.includes('id="precisionCancelGeneration"') && html.includes("取消生成"), "Precision workspace exposes cancellation");
expect(workspace.includes("generation-cancellation") && workspace.includes("async function cancelGeneration"), "Precision cancellation aborts the edit operation and calls the task endpoint");

function createFakeElement(id = "") {
  const listeners = new Map();
  const classes = new Set();
  let html = "";
  const element = {
    id,
    attributes: {},
    children: [],
    className: "",
    complete: false,
    dataset: {},
    disabled: false,
    files: [],
    hidden: true,
    naturalHeight: 0,
    naturalWidth: 0,
    parentElement: null,
    style: {},
    textContent: "",
    value: "",
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle(name, force) {
        const enabled = force === undefined ? !classes.has(name) : Boolean(force);
        if (enabled) classes.add(name);
        else classes.delete(name);
        return enabled;
      },
      contains: (name) => classes.has(name)
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    append(...children) {
      children.forEach((child) => {
        child.parentElement = element;
        element.children.push(child);
      });
    },
    click() {
      return element.dispatchEvent({ type: "click" });
    },
    dispatchEvent(event) {
      const dispatched = {
        preventDefault() {},
        stopPropagation() {},
        ...event,
        currentTarget: element,
        target: event.target || element
      };
      return Promise.all((listeners.get(dispatched.type) || []).map((listener) => listener(dispatched)));
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 0, height: 0 };
    },
    setAttribute(name, value) {
      element.attributes[name] = String(value);
    },
    setPointerCapture() {}
  };
  Object.defineProperty(element, "innerHTML", {
    get: () => html,
    set(value) {
      html = String(value);
      if (!html) element.children.length = 0;
    }
  });
  return element;
}

function createPrecisionBehaviorHarness(failedJob = {
  status: "failed",
  slots: [{
    status: "failed",
    failureCategory: "unknown",
    errorMessage: "APIMart rejected the guided edit request"
  }]
}, {
  includeSource = true,
  requestHandler = null,
  pollJob = null,
  selectSharedReferences = true,
  canMutate = () => true,
  ImageClass = class {}
} = {}) {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, createFakeElement(id));
    return elements.get(id);
  };
  byId("precisionRegionOverlay").parentElement = createFakeElement("precisionCurrentFrame");
  byId("precisionOperationType").value = "object_replacement";

  const sharedA = { id: "reference-a", fileName: "shared-a.png", url: "/shared-a.png" };
  const sharedAngle = { id: "reference-angle", fileName: "angle.png", url: "/angle.png" };
  const sharedLayout = { id: "reference-layout", fileName: "layout.png", url: "/layout.png" };
  const persistedA = {
    id: "task-a",
    type: "replacement_reference",
    fileName: "persisted-a.png",
    url: "/persisted-a.png",
    metadata: { precisionItemId: "item-1", referenceAssetId: "reference-a" }
  };
  const persistedB = {
    id: "task-b",
    type: "replacement_reference",
    fileName: "persisted-b.png",
    url: "/persisted-b.png",
    metadata: { precisionItemId: "item-1", referenceAssetId: "reference-b" }
  };
  const persistedAngle = {
    id: "task-angle",
    type: "product_angle",
    fileName: "angle.png",
    url: "/angle.png",
    metadata: { precisionItemId: "item-1", referenceAssetId: "reference-angle" }
  };
  const persistedLayout = {
    id: "task-layout",
    type: "layout_reference",
    fileName: "layout.png",
    url: "/layout.png",
    metadata: { precisionItemId: "item-1", referenceAssetId: "reference-layout" }
  };
  const sourceAsset = {
    id: "source-1",
    type: "source_image",
    width: 1200,
    height: 1200,
    metadata: { precisionItemId: "item-1" }
  };
  const workspaceFixture = {
    items: [{ id: "item-1" }],
    assets: [...(includeSource ? [sourceAsset] : []), persistedA, persistedB, persistedAngle, persistedLayout],
    versions: []
  };
  const requests = [];
  const pollFeedback = [];
  const selectionStore = createSelectionStore();
  selectionStore.configure("precisionReplacementFile", { multiple: true });
  selectionStore.replace("precisionReplacementFile", selectSharedReferences ? [sharedA] : []);
  selectionStore.configure("precisionAngleFile", { multiple: true });
  selectionStore.replace("precisionAngleFile", selectSharedReferences ? [sharedAngle] : []);
  selectionStore.configure("precisionLayoutFile", { multiple: true });
  selectionStore.replace("precisionLayoutFile", selectSharedReferences ? [sharedLayout] : []);

  const frameAssetLibrary = {
    get: (inputId) => selectionStore.get(inputId),
    remove: (inputId, assetId) => selectionStore.replace(
      inputId,
      selectionStore.get(inputId).filter((asset) => asset.id !== assetId)
    ),
    subscribe: (listener) => selectionStore.subscribe(listener)
  };
  const document = {
    createElement: () => createFakeElement(),
    getElementById: byId,
    querySelector: (selector) => {
      const match = selector.match(/^\[data-precision-reference-list="([^"]+)"\]$/);
      if (!match) return null;
      return byId(match[1] === "precisionReplacementFile" ? "precisionReplacementList" : `${match[1]}List`);
    }
  };
  const window = {
    FrameAssetLibrary: frameAssetLibrary,
    FrameWorkspaceAccess: { canMutate },
    PrecisionRegionSelection: {},
    PrecisionSourceMetadata: {
      automaticBrief: () => ({ title: "Precision test", imageType: "main", outputSize: "1200x1200" }),
      deliveryLabel: () => "随原稿"
    },
    addEventListener() {},
    location: { origin: "https://example.test" }
  };
  window.window = window;

  const request = async (url, options = {}) => {
    requests.push({ url, options });
    if (requestHandler) return requestHandler(url, options);
    if (url === "/api/tasks/task-1/precision-workspace") return workspaceFixture;
    if (url === "/api/tasks/task-1/assets/from-reference-library") return { assets: [persistedA] };
    if (url === "/api/precision-items/item-1/exact-edits") return { job: { id: "job-1" } };
    throw new Error(`Unexpected behavior-harness request: ${url}`);
  };

  const context = {
    AbortController,
    Blob,
    FormData,
    GenerationLifecycle: {
      jobProgressCopy: () => "生成失败",
      pollJob: async (options) => {
        pollFeedback.push(byId("precisionFeedback").textContent);
        if (pollJob) return pollJob(options);
        return { job: failedJob };
      }
    },
    Image: ImageClass,
    Map,
    Promise,
    Set,
    URL,
    document,
    window
  };
  vm.runInNewContext(workspace, context, { filename: "precisionWorkspace.js" });
  window.PrecisionWorkspace.mount({ request });

  return {
    byId,
    pollFeedback,
    referenceList: (inputId) => byId(`${inputId}List`),
    replaceSelection: (inputId, assets) => selectionStore.replace(inputId, assets),
    requests,
    workspace: window.PrecisionWorkspace
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function precisionWorkspaceFixture(taskId, itemId, ownerUserId, suffix, { readOnly = false } = {}) {
  const source = {
    id: `source-${suffix}`, type: "source_image", url: `/${suffix}-source.png`, width: 1200, height: 1200,
    metadata: { precisionItemId: itemId }
  };
  const replacement = {
    id: `replacement-${suffix}`, type: "replacement_reference", url: `/${suffix}-replacement.png`,
    metadata: { precisionItemId: itemId }
  };
  const angle = {
    id: `angle-${suffix}`, type: "product_angle", url: `/${suffix}-angle.png`,
    metadata: { precisionItemId: itemId }
  };
  return {
    readOnly,
    task: { id: taskId, ownerUserId },
    items: [{ id: itemId }],
    assets: [source, replacement, angle],
    versions: [{
      id: `version-${suffix}`, versionNumber: suffix === "c" ? 7 : 3,
      precisionItemId: itemId, sourceType: "external", assetId: source.id
    }]
  };
}

async function verifyLatestPrecisionOpenOwnsEveryVisibleMutation() {
  const taskB = deferred();
  const taskC = deferred();
  const fixtureB = precisionWorkspaceFixture("task-b", "item-b", "user-b", "b", { readOnly: true });
  const fixtureC = precisionWorkspaceFixture("task-c", "item-c", "user-c", "c");
  const calls = new Map();
  const harness = createPrecisionBehaviorHarness(undefined, {
    canMutate: (ownerUserId) => ownerUserId === "user-c",
    requestHandler(url) {
      const taskId = url.match(/^\/api\/tasks\/([^/]+)\/precision-workspace$/)?.[1];
      calls.set(taskId, (calls.get(taskId) || 0) + 1);
      if (taskId === "task-b") return taskB.promise;
      if (taskId === "task-c" && calls.get(taskId) === 1) return taskC.promise;
      if (taskId === "task-c") return fixtureC;
      throw new Error(`Unexpected precision race request: ${url}`);
    }
  });
  const signalB = new AbortController();
  const signalC = new AbortController();

  const openingB = harness.workspace.open({ taskId: "task-b" }, { token: 2, signal: signalB.signal });
  const openingC = harness.workspace.open({ taskId: "task-c" }, { token: 3, signal: signalC.signal });
  taskC.resolve(fixtureC);
  await openingC;
  taskB.resolve(fixtureB);
  await openingB;

  expect(harness.workspace.currentTaskId() === "task-c", "A stale B response cannot replace C's task identity");
  expect(harness.byId("precisionTitle").disabled === false, "A stale read-only B response cannot disable mutable C");
  expect(harness.byId("precisionSourcePreview").src.endsWith("/c-source.png"), "C keeps its source preview");
  expect(harness.byId("precisionCurrentPreview").src.endsWith("/c-source.png"), "C keeps its current preview");
  expect(harness.byId("precisionCurrentVersion").textContent.includes("V7"), "C keeps its current version");
  const replacementUrls = harness.byId("precisionReplacementList").children.map((item) => item.children[0].src);
  const angleUrls = harness.referenceList("precisionAngleFile").children.map((item) => item.children[0].src);
  expect(replacementUrls.some((url) => url.endsWith("/c-replacement.png"))
    && !replacementUrls.some((url) => url.endsWith("/b-replacement.png")), "C keeps its replacement assets");
  expect(angleUrls.some((url) => url.endsWith("/c-angle.png"))
    && !angleUrls.some((url) => url.endsWith("/b-angle.png")), "C keeps its reference assets");
  expect(harness.requests[0].options.signal === signalB.signal, "Precision B receives coordinator cancellation context");
  expect(harness.requests[1].options.signal === signalC.signal, "Precision C receives coordinator cancellation context");
}

async function verifyStalePrecisionOpenFailureIsSilent() {
  const taskB = deferred();
  const fixtureC = precisionWorkspaceFixture("task-c", "item-c", "user-c", "c");
  const harness = createPrecisionBehaviorHarness(undefined, {
    requestHandler(url) {
      if (url === "/api/tasks/task-b/precision-workspace") return taskB.promise;
      if (url === "/api/tasks/task-c/precision-workspace") return fixtureC;
      throw new Error(`Unexpected stale precision request: ${url}`);
    }
  });

  const staleB = harness.workspace.open({ taskId: "task-b" }, { token: 4, signal: new AbortController().signal });
  await harness.workspace.open({ taskId: "task-c" }, { token: 5, signal: new AbortController().signal });
  taskB.reject(new Error("stale B failed"));
  const result = await staleB;

  expect(result == null, "A stale precision failure resolves silently");
  expect(harness.workspace.currentTaskId() === "task-c", "A stale failure preserves C");
  expect(harness.byId("precisionFeedback").textContent === "", "A stale failure cannot paint feedback over C");
}

async function verifySameTaskPrecisionReopenOwnsFreshRequest() {
  const firstTaskB = deferred();
  const secondTaskB = deferred();
  const latestB = precisionWorkspaceFixture("task-b", "item-b", "user-b", "latest-b");
  let calls = 0;
  const harness = createPrecisionBehaviorHarness(undefined, {
    requestHandler(url) {
      if (url !== "/api/tasks/task-b/precision-workspace") {
        throw new Error(`Unexpected same-task precision request: ${url}`);
      }
      calls += 1;
      if (calls === 1) return firstTaskB.promise;
      if (calls === 2) return secondTaskB.promise;
      return latestB;
    }
  });
  const firstController = new AbortController();
  const secondController = new AbortController();

  const firstOpen = harness.workspace.open({ taskId: "task-b" }, { token: 6, signal: firstController.signal });
  const secondOpen = harness.workspace.open({ taskId: "task-b" }, { token: 7, signal: secondController.signal });
  expect(calls === 2, "A same-task reactivation while loading must own a fresh request");
  secondTaskB.resolve(latestB);
  await secondOpen;
  firstController.abort();
  firstTaskB.reject(Object.assign(new Error("first B aborted"), { name: "AbortError" }));
  await firstOpen;

  expect(harness.workspace.currentTaskId() === "task-b");
  expect(harness.byId("precisionSourcePreview").src.endsWith("/latest-b-source.png"),
    "The latest same-task activation keeps its loaded projection");
  expect(harness.requests[1].options.signal === secondController.signal,
    "The latest same-task activation owns its coordinator signal");
}

async function verifySameTaskReopenDuringDimensionsWaitCompletesLatestProjection() {
  const dimensionsStarted = deferred();
  const dimensionsGate = deferred();
  const halfLoaded = precisionWorkspaceFixture("task-b", "item-b", "user-b", "half-dimensions");
  delete halfLoaded.assets[0].width;
  delete halfLoaded.assets[0].height;
  const complete = precisionWorkspaceFixture("task-b", "item-b", "user-b", "c");
  let calls = 0;
  class DeferredImage {
    set src(_value) {
      dimensionsStarted.resolve();
      dimensionsGate.promise.then(() => {
        this.naturalWidth = 1200;
        this.naturalHeight = 1200;
        this.onload();
      });
    }
  }
  const harness = createPrecisionBehaviorHarness(undefined, {
    ImageClass: DeferredImage,
    requestHandler(url) {
      if (url !== "/api/tasks/task-b/precision-workspace") {
        throw new Error(`Unexpected dimension-window request: ${url}`);
      }
      calls += 1;
      return calls === 1 ? halfLoaded : complete;
    }
  });

  const firstOpen = harness.workspace.open({ taskId: "task-b" }, { token: 8, signal: new AbortController().signal });
  await dimensionsStarted.promise;
  await harness.workspace.open({ taskId: "task-b" }, { token: 9, signal: new AbortController().signal });
  const latestCallCount = calls;
  dimensionsGate.resolve();
  await firstOpen;

  expect(latestCallCount === 3,
    "A same-task reopen during source-dimension loading must perform a complete latest open");
  expect(harness.byId("precisionSourcePreview").src.endsWith("/c-source.png"));
  expect(harness.byId("precisionCurrentPreview").src.endsWith("/c-source.png"));
  expect(harness.byId("precisionCurrentVersion").textContent.includes("V7"));
}

async function verifySameTaskReopenDuringRefreshWaitCompletesLatestProjection() {
  const refreshStarted = deferred();
  const refreshGate = deferred();
  const halfLoaded = precisionWorkspaceFixture("task-b", "item-b", "user-b", "half-refresh");
  const complete = precisionWorkspaceFixture("task-b", "item-b", "user-b", "c");
  let calls = 0;
  const harness = createPrecisionBehaviorHarness(undefined, {
    requestHandler(url) {
      if (url !== "/api/tasks/task-b/precision-workspace") {
        throw new Error(`Unexpected refresh-window request: ${url}`);
      }
      calls += 1;
      if (calls === 1) return halfLoaded;
      if (calls === 2) {
        refreshStarted.resolve();
        return refreshGate.promise;
      }
      return complete;
    }
  });

  const firstOpen = harness.workspace.open({ taskId: "task-b" }, { token: 10, signal: new AbortController().signal });
  await refreshStarted.promise;
  await harness.workspace.open({ taskId: "task-b" }, { token: 11, signal: new AbortController().signal });
  const latestCallCount = calls;
  refreshGate.resolve(halfLoaded);
  await firstOpen;

  expect(latestCallCount === 4,
    "A same-task reopen during workspace refresh must perform a complete latest open");
  expect(harness.byId("precisionSourcePreview").src.endsWith("/c-source.png"));
  expect(harness.byId("precisionCurrentPreview").src.endsWith("/c-source.png"));
  expect(harness.byId("precisionCurrentVersion").textContent.includes("V7"));
}

async function verifyStalePrecisionEditCannotMutateNewWorkspace() {
  const pollStarted = deferred();
  const pollGate = deferred();
  const fixtureA = precisionWorkspaceFixture("task-a", "item-a", "user-a", "a");
  const fixtureB = precisionWorkspaceFixture("task-b", "item-b", "user-b", "b");
  let pollSignal = null;
  const harness = createPrecisionBehaviorHarness(undefined, {
    selectSharedReferences: false,
    pollJob(options) {
      pollSignal = options.signal;
      pollStarted.resolve();
      return pollGate.promise;
    },
    requestHandler(url) {
      if (url === "/api/tasks/task-a/precision-workspace") return fixtureA;
      if (url === "/api/tasks/task-b/precision-workspace") return fixtureB;
      if (url === "/api/precision-items/item-a/exact-edits") return { job: { id: "job-a" } };
      throw new Error(`Unexpected concurrent precision request: ${url}`);
    }
  });

  await harness.workspace.open({ taskId: "task-a", itemId: "item-a" });
  const editA = harness.byId("precisionRunEdit").click();
  await pollStarted.promise;
  await harness.workspace.open({ taskId: "task-b", itemId: "item-b" });

  const status = harness.byId("precisionCanvasStatus");
  const feedback = harness.byId("precisionFeedback");
  const preview = harness.byId("precisionCurrentPreview");
  const checklist = harness.byId("precisionChecklist");
  const button = harness.byId("precisionRunEdit");
  status.textContent = "B status";
  feedback.textContent = "B feedback";
  preview.src = "/b-marker.png";
  checklist.classList.remove("passed");
  button.innerHTML = "B button";
  button.disabled = true;
  const bReadsBeforeCompletion = harness.requests.filter(
    ({ url }) => url === "/api/tasks/task-b/precision-workspace"
  ).length;

  pollGate.resolve({ job: { status: "succeeded", slots: [] } });
  await editA;

  const bWorkspaceReads = harness.requests.filter(({ url }) => url === "/api/tasks/task-b/precision-workspace");
  expect(pollSignal?.aborted === true, "Opening precision B aborts A polling");
  expect(bWorkspaceReads.length === bReadsBeforeCompletion, "A completion cannot refresh B's workspace");
  expect(status.textContent === "B status", "A completion cannot replace B status");
  expect(feedback.textContent === "B feedback", "A completion cannot replace B feedback");
  expect(preview.src === "/b-marker.png", "A completion cannot replace B preview");
  expect(!checklist.classList.contains("passed"), "A completion cannot mark B checklist passed");
  expect(button.innerHTML === "B button" && button.disabled, "A cleanup cannot change B run button");
}

async function verifyStalePrecisionPreparationCannotSubmitToNewWorkspace() {
  const referenceStarted = deferred();
  const referenceGate = deferred();
  const fixtureA = precisionWorkspaceFixture("task-a", "item-a", "user-a", "a");
  const fixtureB = precisionWorkspaceFixture("task-b", "item-b", "user-b", "b");
  const harness = createPrecisionBehaviorHarness(undefined, {
    requestHandler(url) {
      if (url === "/api/tasks/task-a/precision-workspace") return fixtureA;
      if (url === "/api/tasks/task-b/precision-workspace") return fixtureB;
      if (url === "/api/tasks/task-a/assets/from-reference-library") {
        referenceStarted.resolve();
        return referenceGate.promise;
      }
      if (url === "/api/precision-items/item-b/exact-edits") return { job: { id: "job-b-from-a" } };
      throw new Error(`Unexpected preparation race request: ${url}`);
    }
  });

  await harness.workspace.open({ taskId: "task-a", itemId: "item-a" });
  harness.replaceSelection("precisionReplacementFile", [{
    id: "reference-race", fileName: "race.png", url: "/race.png"
  }]);
  const editA = harness.byId("precisionRunEdit").click();
  await referenceStarted.promise;
  await harness.workspace.open({ taskId: "task-b", itemId: "item-b" });
  referenceGate.resolve({ assets: [{
    id: "task-a-reference",
    type: "replacement_reference",
    metadata: { precisionItemId: "item-a", referenceAssetId: "reference-a" }
  }] });
  await editA;

  expect(
    !harness.requests.some(({ url }) => url === "/api/precision-items/item-b/exact-edits"),
    "A preparation cannot submit an exact edit under B"
  );
}

async function verifyStaleNewPrecisionPreparationIsSilent() {
  const taskCreateGate = deferred();
  const fixtureB = precisionWorkspaceFixture("task-b", "item-b", "user-b", "b");
  let creationSignal = null;
  const harness = createPrecisionBehaviorHarness(undefined, {
    requestHandler(url, options) {
      if (url === "/api/tasks") {
        creationSignal = options.signal;
        return taskCreateGate.promise;
      }
      if (url === "/api/tasks/task-b/precision-workspace") return fixtureB;
      throw new Error(`Unexpected new precision race request: ${url}`);
    }
  });

  await harness.workspace.open();
  const editA = harness.byId("precisionRunEdit").click();
  await settleAsyncEvents();
  expect(creationSignal != null, "A new precision edit starts workspace creation");
  await harness.workspace.open({ taskId: "task-b", itemId: "item-b" });
  harness.byId("precisionFeedback").textContent = "B feedback";
  taskCreateGate.reject(Object.assign(new Error("A create aborted"), { name: "AbortError" }));
  await editA;

  expect(creationSignal?.aborted === true, "Opening precision B aborts A workspace creation");
  expect(
    harness.byId("precisionFeedback").textContent === "B feedback",
    "A aborted workspace creation cannot replace B feedback"
  );
}

async function verifyInjectedRequestClientBoundary() {
  const harness = createPrecisionBehaviorHarness();
  await harness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  expect(
    harness.requests[0]?.url === "/api/tasks/task-1/precision-workspace",
    "Precision workspace initialization uses the explicitly injected request client"
  );
}

async function verifyResetClearsVisibleCompletionState() {
  const harness = createPrecisionBehaviorHarness();
  await harness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  harness.byId("precisionChecklist").classList.add("passed");
  harness.byId("precisionFeedback").textContent = "Stale completion";
  harness.workspace.reset();

  expect(!harness.byId("precisionChecklist").classList.contains("passed"), "Precision reset clears completion styling");
  expect(harness.byId("precisionFeedback").textContent === "", "Precision reset clears completion feedback");
  expect(harness.byId("precisionSourcePreview").hidden, "Precision reset hides the prior source preview");
  expect(harness.byId("precisionCurrentPreview").hidden, "Precision reset hides the prior result preview");
}

function verifyMissingRequestClientFailsClosed() {
  const harness = createPrecisionBehaviorHarness();
  let mountError = null;
  try {
    harness.workspace.mount();
  } catch (error) {
    mountError = error;
  }
  expect(
    mountError?.message === "Precision workspace request client is required",
    "Precision workspace rejects mounting without a request client"
  );
}

async function settleAsyncEvents() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function verifyFailedGenerationErrorDisplay() {
  const providerError = "APIMart rejected the guided edit request";
  const harness = createPrecisionBehaviorHarness();
  await harness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  harness.byId("precisionRunEdit").click();
  await settleAsyncEvents();

  expect(
    harness.byId("precisionFeedback").textContent.includes(providerError),
    "Precision feedback shows the failed slot error"
  );
  expect(
    harness.byId("precisionCanvasStatus").textContent === `精修失败：${providerError}`,
    "Precision canvas status shows the failed slot error"
  );
  expect(harness.pollFeedback[0].includes("多参考图引导编辑"), "Referenced guided editing exposes multi-reference progress copy");

  const fallbackHarness = createPrecisionBehaviorHarness({ status: "failed", slots: [{ status: "failed" }] });
  await fallbackHarness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  fallbackHarness.byId("precisionRunEdit").click();
  await settleAsyncEvents();
  expect(
    fallbackHarness.byId("precisionCanvasStatus").textContent === "精修失败：精修生成失败",
    "Precision canvas status falls back when no diagnostic is available"
  );

  const terminalSlotHarness = createPrecisionBehaviorHarness({
    status: "failed",
    recoveryPending: true,
    slots: [{ status: "failed", recoveryPending: false, errorMessage: "Terminal slot failure" }]
  });
  await terminalSlotHarness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  terminalSlotHarness.byId("precisionRunEdit").click();
  await settleAsyncEvents();
  expect(
    terminalSlotHarness.byId("precisionCanvasStatus").textContent === "精修失败：Terminal slot failure",
    "A terminal slot overrides stale task-level recovery state"
  );

  const rawPolicyMessage = "Please try a new call. Your current call may be flagged as containing prohibited words or images.";
  const policyHarness = createPrecisionBehaviorHarness({
    status: "failed",
    slots: [{ status: "failed", failureCategory: "content_policy", errorMessage: rawPolicyMessage }]
  });
  await policyHarness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  policyHarness.byId("precisionRunEdit").click();
  await settleAsyncEvents();
  expect(
    policyHarness.byId("precisionFeedback").textContent === "输入图片或描述可能触发供应商内容审核，请调整后重试",
    "Precision feedback localizes content-policy failures"
  );
  expect(
    !policyHarness.byId("precisionCanvasStatus").textContent.includes("prohibited words or images"),
    "Precision canvas never exposes raw Provider policy copy"
  );
}

async function verifyReplacementReferenceBehavior() {
  const noSourceHarness = createPrecisionBehaviorHarness(undefined, { includeSource: false });
  await noSourceHarness.workspace.open({ taskId: "task-1", itemId: "item-1" });
  let missingSourceError = null;
  try {
    await noSourceHarness.workspace.createExactEdit();
  } catch (error) {
    missingSourceError = error;
  }
  expect(missingSourceError?.message === "请先上传待精修原稿", "Precision editing rejects submission without a source image");
  expect(noSourceHarness.requests.filter((request) => request.url.endsWith("/exact-edits")).length === 0, "Missing source validation sends no exact-edit request");

  const harness = createPrecisionBehaviorHarness();
  await harness.workspace.open({ taskId: "task-1", itemId: "item-1" });

  expect(harness.referenceList("precisionAngleFile").children.length === 1, "Angle references render inside their picker");
  expect(harness.referenceList("precisionLayoutFile").children.length === 1, "Layout references render inside their picker");
  expect(
    harness.referenceList("precisionAngleFile").children[0].children.length === 2,
    "Reference thumbnails render without a visible file name"
  );
  harness.referenceList("precisionAngleFile").children[0].children[1].click();
  expect(harness.referenceList("precisionAngleFile").children.length === 0, "Removing an angle reference clears only its list");
  expect(harness.byId("precisionReplacementList").children.length === 2, "Removing an angle reference preserves replacements");
  expect(harness.referenceList("precisionLayoutFile").children.length === 1, "Removing an angle reference preserves layout references");

  let list = harness.byId("precisionReplacementList");
  list.children[0].children[1].click();
  list = harness.byId("precisionReplacementList");
  expect(
    list.children.length === 1 && list.children[0].children[0].alt === "persisted-b.png",
    "Removing shared A keeps persisted B visible"
  );
  expect(harness.byId("precisionReplacementLabel").textContent === "已指定 1 张精准替换参照", "Removing shared A keeps the one-reference summary");

  await harness.workspace.createExactEdit();
  const submitted = harness.requests.filter((request) => request.url.endsWith("/exact-edits"));
  expect(
    submitted.length === 1 && submitted[0].options.body.replacementReferenceIds.join(",") === "task-b",
    "Removing shared A submits only persisted B"
  );

  list.children[0].children[1].click();
  expect(list.children.length === 0, "Removing the final reference clears the visible list");
  expect(harness.byId("precisionReplacementLabel").textContent === "从素材库选择", "Removing the final reference resets the summary");
  harness.referenceList("precisionLayoutFile").children[0].children[1].click();
  expect(harness.referenceList("precisionLayoutFile").children.length === 0, "Source-only precision removes the final optional reference");
  await harness.workspace.createExactEdit();
  const sourceOnlySubmission = harness.requests.filter((request) => request.url.endsWith("/exact-edits"))[1];
  expect(sourceOnlySubmission.options.body.replacementReferenceIds.length === 0, "Object replacement can submit without a replacement reference");
  expect(sourceOnlySubmission.options.body.referenceIds.length === 0, "Source-only precision submits without optional references");
  harness.byId("precisionRunEdit").click();
  await settleAsyncEvents();
  expect(harness.pollFeedback[0].includes("未提供额外参考图"), "Source-only guided editing exposes source-only progress copy");
}

expect(html.includes('id="precisionView"'), "Precision production workspace exists");
expect(html.includes('class="creator-shell precision-creator-shell"'), "Precision workspace reuses the creator shell");
expect(!html.includes("precision-process-strip"), "Precision workspace omits the redundant numbered process strip");
expect(html.includes('data-method="precision"'), "Method 03 remains available from the method picker");
expect(html.includes('data-view="precision"'), "Sidebar exposes method 03 directly");
const precisionInspector = html.slice(
  html.indexOf('<aside class="brief-inspector">', html.indexOf('id="precisionView"')),
  html.indexOf('<section class="canvas-workspace precision-workspace">')
);
const precisionWorkspaceHtml = html.slice(
  html.indexOf('<section class="canvas-workspace precision-workspace">'),
  html.indexOf('<aside class="ai-assistant precision-assistant">')
);
const precisionInputs = [
  ["precisionSourceFile", "source_image", false],
  ["precisionReplacementFile", "replacement_reference", true],
  ["precisionAngleFile", "product_angle", true],
  ["precisionLayoutFile", "layout_reference", true]
];
expect(!precisionInspector.includes("precision-upload"), "Precision inspector should not retain direct material uploads");
expect(!precisionInspector.includes('class="precision-more-assets"'), "Precision inspector should not retain the more-assets disclosure");
expect(precisionWorkspaceHtml.includes('class="precision-material-pickers"'), "Precision workspace should expose the compact material row");
expect(
  precisionWorkspaceHtml.includes('id="precisionReplacementList"') &&
    precisionWorkspaceHtml.includes('aria-live="polite"'),
  "Replacement references expose a live per-item list"
);
for (const inputId of ["precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
  expect(
    precisionWorkspaceHtml.includes(`data-precision-reference-list="${inputId}"`),
    `${inputId} should render references inside its picker`
  );
}
expect(
  styles.includes(".precision-reference-list {") &&
    styles.includes("grid-auto-flow:column") &&
    styles.includes("overflow-x:auto"),
  "Reference thumbnails share a single-row horizontally scrolling list style"
);
expect(workspace.includes("function renderReferenceList(inputId, assets)"), "Precision workspace shares reference rendering across roles");
expect(workspace.includes('if (!state.sourceAsset) throw new Error("请先上传待精修原稿")'), "Precision editing still requires a source image");
expect(!workspace.includes("指定物体替换必须上传准确替换参照"), "Precision editing no longer requires a replacement reference");
expect(workspace.includes("未提供额外参考图"), "Source-only guided editing exposes accurate progress copy");
expect(workspace.includes("function syncReferenceLibrarySelection(inputId, assets)"), "Library reference changes synchronize resolved task assets by role");
expect(workspace.includes("window.FrameAssetLibrary?.remove(inputId, referenceAssetId)"), "Removing a reference updates the matching shared selection");
expect(
  workspace.includes("state.replacementAssets = state.replacementAssets.filter") &&
    workspace.includes("state.libraryTaskAssets.delete(cacheKey)"),
  "Removing a replacement clears submission and task-asset state"
);
for (const [inputId, role, multiple] of precisionInputs) {
  expect(!precisionInspector.includes(`id="${inputId}"`), `${inputId} should leave the precision inspector`);
  expect(precisionWorkspaceHtml.includes(`id="${inputId}"`), `${inputId} should remain in the precision workspace`);
  expect(precisionWorkspaceHtml.includes(`data-precision-role="${role}"`), `${inputId} should preserve ${role}`);
  expect(precisionWorkspaceHtml.includes(`data-reference-library-target="${inputId}"`), `${inputId} should open the asset library`);
  expect(new RegExp(`id="${inputId}"[^>]*${multiple ? "multiple[^>]*hidden" : "hidden"}`).test(precisionWorkspaceHtml), `${inputId} should preserve its selection cardinality and remain hidden`);
}
expect(html.includes('id="precisionLockedElements"') && html.includes('id="precisionAllowedChanges"'), "Exact edit constraints are visible");
expect(html.includes('id="precisionManualFile"'), "Manual delivery is supported");
for (const inputId of ["precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
  expect(html.includes(`data-reference-library-target="${inputId}"`), `${inputId} can reuse a library image`);
}
expect(!html.includes('data-reference-library-target="precisionManualFile"'), "Manual delivery remains upload-only");
expect(html.includes('<script src="precisionWorkspace.js"></script>'), "Precision workspace script is loaded");
expect(app.includes("precisionView"), "Root navigation registers method 03");
expect(app.includes('name === "precision"'), "Method 03 receives canvas mode");
expect(app.includes("PrecisionWorkspace.open"), "Opening method 03 initializes its workspace");
expect(workspace.includes("window.PrecisionWorkspace"), "Precision workspace exposes a narrow public API");
expect(workspace.includes("function precisionErrorMessage"), "Precision UI centralizes safe provider error copy");
expect(workspace.includes("区域仅为语义约束"), "Precision UI discloses guided edit limits");
expect(workspace.includes("PROVIDER_CAPABILITY_UNSUPPORTED"), "Precision UI explains unsupported model capabilities");
expect(workspace.includes("authentication") && workspace.includes("余额"), "Precision UI distinguishes authentication or credit failures");
expect(workspace.includes("validation") && workspace.includes("参数"), "Precision UI distinguishes provider validation failures");
expect(workspace.includes("refresh: refreshWorkspace") && workspace.includes("reset,"), "Precision workspace supports refresh and reset");
expect(workspace.includes("createExactEdit"), "Precision workspace submits exact edit operations");
expect(workspace.includes("precisionLibraryRoles"), "Precision library inputs map to explicit asset roles");
expect(workspace.includes("/assets/from-reference-library"), "Precision library images become task assets without re-uploading");
expect(!workspace.includes('FrameAssetLibrary.get("precisionManualFile")'), "Manual precision delivery is never read from the library");
expect(workspace.includes("registerManualVersion"), "Precision workspace registers manual delivery versions");
expect(styles.includes(".precision-creator-shell"), "Precision workspace has scoped layout styling");
expect(styles.includes(".precision-compare-stage"), "Source and current versions have comparison styling");
expect(
  styles.includes("--creator-left-column: clamp(270px, 15vw, 300px)") &&
    styles.includes("--creator-right-column: clamp(310px, 18vw, 340px)"),
  "Single and precision creators share desktop column tokens"
);
expect(
  styles.includes("grid-template-columns: var(--creator-left-column) minmax(0, 1fr) var(--creator-right-column)"),
  "Creator workspaces consume the shared three-column scale"
);
expect(
  styles.includes("grid-template-rows:auto auto auto auto") &&
    styles.includes("height:clamp(420px,58vh,620px)") &&
    !styles.includes("grid-template-rows:auto auto minmax(390px,1fr) auto"),
  "Precision comparison height is content-driven and the version rail follows it"
);
expect(/\.precision-material-pickers\s*\{[\s\S]*?grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/.test(styles), "Precision material row should use four desktop columns");
expect(/@media \(max-width:1180px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(styles), "Precision material row should collapse to two columns");
expect(/@media \(max-width:640px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:1fr/.test(styles), "Precision material row should collapse to one column");
expect(
  styles.includes("width:min(100%,520px)") && styles.includes("justify-self:center"),
  "Precision source and result frames remain equal and centered"
);
expect(!styles.includes("--precision-accent"), "Method 03 does not introduce a separate visual theme");
expect(!html.includes('id="precisionRegion"'), "Precision UI omits the region selector");
expect(!html.includes('id="precisionRegionOverlay"'), "Precision canvas omits the region overlay");
expect(!html.includes('id="precisionSelectionHint"'), "Precision canvas omits the drag-selection hint");
expect(!html.includes('<script src="precisionRegionSelection.js"></script>'), "Precision UI does not load dormant region geometry");
expect(!workspace.includes('addEventListener("pointerdown"'), "Precision canvas does not bind pointer selection");
expect(!workspace.includes("setPointerCapture"), "Precision canvas does not capture selection pointers");
expect(
  workspace.includes("const FULL_IMAGE_REGION = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })") &&
    workspace.includes("editRegion: FULL_IMAGE_REGION"),
  "Precision edits always submit the normalized full image"
);
expect(!styles.includes(".precision-region-overlay") && !styles.includes(".precision-selection-hint"), "Removed region UI leaves no orphaned selection styles");
expect(!html.includes('id="precisionTitle"'), "Precision item name is generated internally");
expect(!html.includes('id="precisionImageType"'), "Precision image type is not a user-facing choice");
expect(!html.includes('id="precisionOutputSize"'), "Precision delivery size is not user editable");
expect(html.includes('id="precisionDeliverySize">随原稿</strong>'), "Precision delivery defaults to the source image");
expect(
  html.indexOf('<script src="precisionSourceMetadata.js"></script>') < html.indexOf('<script src="precisionWorkspace.js"></script>'),
  "Precision source metadata loads before the workspace"
);
expect(
  html.indexOf('<script src="precisionWorkspace.js"></script>') < html.indexOf('<script src="app.js"></script>'),
  "Precision workspace loads before the application composition root"
);
expect(
  app.includes("window.PrecisionWorkspace?.mount({ request: apiRequest, imageModelSelection })"),
  "Application composition injects the authenticated request client and image-model selection into precision"
);
const briefSection = workspace.slice(workspace.indexOf("function brief()"), workspace.indexOf("async function ensureWorkspace()"));
expect(briefSection.includes("PrecisionSourceMetadata.automaticBrief"), "Precision brief derives internal fields from source metadata");
const registerSourceSection = workspace.slice(workspace.indexOf("async function registerSource"), workspace.indexOf("async function registerReferences"));
const localPreviewCall = registerSourceSection.indexOf("showLocalSourcePreview(file)");
const firstRegistrationAwait = registerSourceSection.indexOf("await ");
expect(
  localPreviewCall >= 0 && firstRegistrationAwait >= 0 && localPreviewCall < firstRegistrationAwait,
  "Local source preview is visible before registration performs network work"
);
expect(
  workspace.includes("let localSourcePreviewUrl = null") &&
    workspace.includes("URL.revokeObjectURL(localSourcePreviewUrl)"),
  "Precision source preview owns and revokes one local object URL"
);
expect(
  registerSourceSection.includes('precisionCanvasStatus").textContent = "本地预览 · 正在登记"') &&
    registerSourceSection.includes('precisionCanvasStatus").textContent = "登记失败 · 尚未保存"'),
  "Source registration exposes pending and failed states"
);
expect(
  registerSourceSection.includes('precisionRunEdit").disabled = true') &&
    registerSourceSection.includes('precisionRunEdit").disabled = false'),
  "Strict editing remains gated until source registration succeeds"
);
expect(
  !workspace.includes("precisionItemStrip") && !workspace.includes("precisionAddItem"),
  "Removed precision item navigation has no JavaScript references"
);
expect(
  registerSourceSection.indexOf("updateSourceDimensions(file)") < registerSourceSection.indexOf("uploadRoleFiles(input)"),
  "Local source dimensions are read before workspace creation"
);
expect(workspace.includes("updateSourceDimensions(assets[0])"), "Library source selection updates the delivery summary");
const openSection = workspace.slice(workspace.indexOf("async function open("), workspace.indexOf("function reset()"));
expect(!openSection.includes("await ensureWorkspace()"), "Opening precision waits for a source before creating the workspace");

expect(
  !html.includes("Prompt 使用中文，图片广告文案使用英文。包装、Logo、色号与标签文字进入不可改写的保真检查。"),
  "TEMU workspace removes the redundant Prompt and fidelity explanation"
);
expect(
  !html.includes("严格执行需求 · 指定素材替换 · 人工审美把关"),
  "Precision workspace removes the redundant subtitle"
);
expect(
  !html.includes('id="precisionItemStrip"') && !html.includes('id="precisionAddItem"'),
  "Precision workspace removes the item strip and add-item capability"
);
expect(!styles.includes(".precision-item-strip"), "Deleted precision item strip leaves no dead CSS");
expect(styles.includes(".precision-version-rail button"), "Precision version rail styling remains available");

const librarySubscription = workspace.slice(
  workspace.indexOf("window.FrameAssetLibrary?.subscribe"),
  workspace.indexOf("async function open(", workspace.indexOf("window.FrameAssetLibrary?.subscribe"))
);
expect(librarySubscription.includes('inputId === "precisionSourceFile"'), "Source selection keeps its dedicated summary branch");
expect(librarySubscription.includes('"precisionSourceLabel"'), "Source selection updates its dedicated label");
for (const [inputId, labelId] of [
  ["precisionReplacementFile", "precisionReplacementLabel"],
  ["precisionAngleFile", "precisionAngleLabel"],
  ["precisionLayoutFile", "precisionLayoutLabel"]
]) {
  expect(workspace.includes(`${inputId}: "${labelId}"`), `${inputId} should map to ${labelId}`);
}
expect(librarySubscription.includes("updateReferenceLabel(inputId, references.length)"), "Multi-reference selections share label updates");

verifyMissingRequestClientFailsClosed();
verifyInjectedRequestClientBoundary()
  .then(verifyResetClearsVisibleCompletionState)
  .then(verifyLatestPrecisionOpenOwnsEveryVisibleMutation)
  .then(verifyStalePrecisionOpenFailureIsSilent)
  .then(verifySameTaskPrecisionReopenOwnsFreshRequest)
  .then(verifySameTaskReopenDuringRefreshWaitCompletesLatestProjection)
  .then(verifySameTaskReopenDuringDimensionsWaitCompletesLatestProjection)
  .then(verifyStalePrecisionEditCannotMutateNewWorkspace)
  .then(verifyStalePrecisionPreparationCannotSubmitToNewWorkspace)
  .then(verifyStaleNewPrecisionPreparationIsSilent)
  .then(verifyReplacementReferenceBehavior)
  .then(verifyFailedGenerationErrorDisplay)
  .then(() => console.log(JSON.stringify({ ok: true, cases: 140 }, null, 2)))
  .catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
