const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

class Element {
  constructor(id = "") {
    this.id = id;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.checked = false;
    this.files = [];
    this.textContent = "";
    this._innerHTML = "";
    this.listeners = new Map();
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this.classes.add(name)),
      remove: (...names) => names.forEach((name) => this.classes.delete(name)),
      toggle: (name, force) => {
        const enabled = force === undefined ? !this.classes.has(name) : Boolean(force);
        if (enabled) this.classes.add(name);
        else this.classes.delete(name);
        return enabled;
      },
      contains: (name) => this.classes.has(name)
    };
  }
  set innerHTML(value) { this._innerHTML = String(value); this.children = []; }
  get innerHTML() { return this._innerHTML; }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  dispatchEvent(event) {
    const pending = (this.listeners.get(event.type) || []).map((listener) => listener.call(this, event));
    return Promise.all(pending);
  }
  click() { return this.dispatchEvent({ type: "click", target: this, preventDefault() {} }); }
  focus() {}
  setAttribute(name, value) { this[name] = value; }
  getAttribute(name) { return this[name]; }
  append(child) { this.children.push(child); child.parentElement = this; }
  appendChild(child) { this.append(child); }
  prepend(child) { this.children.unshift(child); child.parentElement = this; }
  replaceChildren(...children) { this.children = children; }
  closest() { return null; }
  matches() { return false; }
  getContext() { return { clearRect() {}, drawImage() {}, fillRect() {} }; }
  querySelector(selector) {
    if (selector.startsWith(".")) {
      const name = selector.slice(1);
      if (!this._innerHTML.includes(name)) return null;
    }
    if (selector.startsWith("[") && !this._innerHTML.includes(selector.slice(1, -1).split("=")[0])) return null;
    return new Element(selector);
  }
  querySelectorAll() { return []; }
}

function createDom() {
  const elements = new Map();
  const get = (key) => {
    if (!elements.has(key)) elements.set(key, new Element(key));
    return elements.get(key);
  };
  const revisionTarget = get("[data-revision-target=background]");
  revisionTarget.dataset.revisionTarget = "background";
  const standardInput = get("#temuProductIdentityFiles");
  standardInput.id = "temuProductIdentityFiles";
  const standardHint = get("#temuProductIdentityFilesHint");
  const standardField = get("#temuProductIdentityFilesField");
  standardField.querySelector = (selector) => selector === "small" ? standardHint : null;
  standardInput.closest = (selector) => selector === ".temu-upload-field" ? standardField : null;
  const standardLibraryButton = get('[data-reference-library-target="temuProductIdentityFiles"]');
  standardLibraryButton.dataset.referenceLibraryTarget = "temuProductIdentityFiles";
  const singleProductCardButton = get('[data-product-card-workflow="single"]');
  singleProductCardButton.dataset.productCardWorkflow = "single";
  standardLibraryButton.textContent = "从素材库选择产品图";
  get("#temuProductIdentityLibrarySummary").hidden = true;
  const skuImageView = get("#skuImageView");
  skuImageView.querySelector = (selector) => get(selector);
  return {
    elements,
    document: {
      body: get("body"),
      createElement: () => new Element(),
      getElementById: (id) => get(`#${id}`),
      querySelector: (selector) => get(selector),
      querySelectorAll: (selector) => {
        if (selector === "[data-revision-target]") return [revisionTarget];
        if (selector === "[data-reference-library-target]") return [standardLibraryButton];
        if (selector === "[data-product-card-workflow]") return [singleProductCardButton];
        return [];
      },
      addEventListener() {}
    }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function loadScripts() {
  const { document, elements } = createDom();
  const storage = new Map();
  const windowListeners = new Map();
  const context = {
    console,
    document,
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) },
    location: { protocol: "http:", origin: "http://example.test", search: "" },
    navigator: { clipboard: { writeText: async () => undefined } },
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ success: false, error: { message: "unauthorized" } }) }),
    FormData,
    Blob,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (callback) => callback(),
    structuredClone,
    alert() {},
    confirm: () => false,
    Image: class {},
    crypto: { randomUUID: () => "uuid" }
  };
  context.FrameAssetLibrarySelection = {
    createSelectionStore: () => ({
      add() {}, clear() {}, getSelected: () => [], removeAsset: () => [], subscribe: () => () => undefined
    })
  };
  context.FrameProductImageStandardization = {
    createStandardizationController: () => ({ subscribe() {}, start: async () => undefined })
  };
  context.FrameErrorEventConsoleUi = {
    mountErrorEventConsole: () => ({ setUser() {} })
  };
  context.window = context;
  context.window.addEventListener = (type, listener) => {
    if (!windowListeners.has(type)) windowListeners.set(type, []);
    windowListeners.get(type).push(listener);
  };
  context.window.scrollTo = () => undefined;
  context.window.location = context.location;
  vm.createContext(context);
  for (const file of [
    "uploadFileCollection.js",
    "assetLibrarySelection.js",
    "generationLifecycle.js",
    "singleOutputState.js",
    "workspaceDraftModel.js",
    "workspaceCoordinator.js",
    "productCardSelection.js",
    "productCardUiAdapters.js",
    "historyPagination.js",
    "historySelection.js",
    "skuImageWorkspace.js",
    "suiteWorkspaceState.js",
    "promptOptimizationWorkspace.js",
    "precisionSourceMetadata.js",
    "precisionWorkspace.js",
    "workspaceRefreshCoordinator.js",
    "app.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8"), context, { filename: file });
  }
  context.PrecisionWorkspace.mount({
    request: async (requestPath, options = {}) => {
      const response = await context.fetch(`${context.location.origin}${requestPath}`, options);
      const payload = await response.json();
      if (!response.ok || payload?.success === false) throw new Error(payload?.error?.message || "request failed");
      return payload?.data ?? payload;
    }
  });
  return { context, elements, windowListeners };
}

async function main() {
  const { context, elements, windowListeners } = loadScripts();
  const access = context.FrameWorkspaceAccess;
  const ui = context.FrameWorkspaceUi;
  let cases = 0;
  const check = (action) => { action(); cases += 1; };
  const admin = { id: "user_admin", role: "admin", name: "Admin" };
  const userA = { id: "user_a", role: "designer", name: "A" };

  check(() => {
    const summary = elements.get("#temuProductIdentityLibrarySummary");
    context.FrameAssetLibrary.replace("temuProductIdentityFiles", [{
      id: "asset_a", fileName: "product-a.png", url: "/product-a.png"
    }]);
    assert.equal(summary.hidden, false);
    assert.match(summary.innerHTML, /product-a\.png/);
    context.FrameAssetLibrary.replace("temuProductIdentityFiles", []);
    assert.equal(summary.hidden, true);
    assert.equal(summary.innerHTML, "", "Programmatic workspace clearing must clear the visible asset summary");
  });

  check(() => assert.equal(typeof access?.canMutate, "function"));
  check(() => assert.equal(typeof access?.canRead, "function"));
  const metricElements = [
    context.document.querySelector("#workspaceGeneratedImageCount"),
    context.document.querySelector("#workspaceAdoptedImageCount"),
    context.document.querySelector("#workspaceAdoptionRate")
  ];
  metricElements.forEach((element, index) => { element.textContent = String(9 - index); });
  ui.setCurrentUser(admin);
  check(() => assert.deepEqual(metricElements.map(({ textContent }) => textContent), ["0", "0", "0.0%"]));
  check(() => assert.equal(access.canRead("user_b"), true));
  check(() => assert.equal(access.canMutate("user_admin"), true));
  check(() => assert.equal(access.canMutate("user_b"), false));
  check(() => assert.equal(access.isForeignAdmin("user_b"), true));
  check(() => assert.equal(access.isForeignAdmin("user_admin"), false));
  check(() => {
    ui.setGenerationReadOnly("user_b");
    assert.equal(elements.get("#temuApplySuiteRevision").disabled, true);
    assert.equal(elements.get("#temuSaveSelectedSuite").disabled, true);
    assert.equal(elements.get("#generateSingle").disabled, true);
    assert.equal(elements.get("#applySingleRevision").disabled, true);
  });
  ui.setCurrentUser(userA);
  check(() => assert.equal(access.canRead("user_b"), false));
  check(() => assert.equal(access.canMutate("user_b"), false));

  ui.setCurrentUser(admin);
  ui.renderTaskRows([{ id: "task_b", title: "B Task", ownerUserId: "user_b", owner: { id: "user_b", name: "B User", email: "b@example.com" } }]);
  const taskMarkup = elements.get("#taskList").innerHTML;
  check(() => assert.match(taskMarkup, /B User/));
  check(() => {
    assert.match(taskMarkup, /只读/);
    ui.renderTaskRows([{ id: "task_legacy", title: "Legacy", ownerUserId: null, owner: { name: "Legacy" } }]);
    assert.match(elements.get("#taskList").innerHTML, /只读/);
  });
  ui.renderTaskRows([{ id: "task_admin", title: "Own", ownerUserId: "user_admin", owner: { id: "user_admin", name: "Admin", email: "admin@example.com" } }]);
  check(() => assert.doesNotMatch(elements.get("#taskList").innerHTML, /只读/));

  const foreignReference = { id: "reference_b", fileName: "b.png", url: "/b.png", ownerUserId: "user_b", owner: { id: "user_b", name: "B User", email: "b@example.com" } };
  ui.renderReferenceLibrary([foreignReference]);
  const foreignCard = elements.get("#referenceLibraryGrid").children[0];
  check(() => assert.match(foreignCard.innerHTML, /B User/));
  check(() => assert.equal(foreignCard.querySelector(".reference-library-delete"), null));
  check(() => assert.equal(foreignCard.querySelector(".reference-library-standardize"), null));
  check(() => assert.doesNotMatch(foreignCard.innerHTML, /reference-library-select[^>]*disabled/));
  ui.renderReferenceLibrary([{ ...foreignReference, id: "reference_admin", ownerUserId: "user_admin" }]);
  const ownCard = elements.get("#referenceLibraryGrid").children[0];
  check(() => assert.notEqual(ownCard.querySelector(".reference-library-delete"), null));

  ui.renderHistoryRecords([{ id: "version_b", mode: "single", sourceMode: "single", isRemote: true, createdAt: "2026-08-03T00:00:00.000Z", ownerUserId: "user_b", owner: { name: "B User", email: "b@example.com" } }]);
  const historyMarkup = elements.get("#historyGrid").innerHTML;
  check(() => assert.match(historyMarkup, /B User/));
  check(() => assert.doesNotMatch(historyMarkup, /data-delete-history/));
  ui.renderHistoryRecords([{ id: "version_admin", mode: "single", sourceMode: "single", isRemote: true, createdAt: "2026-08-03T00:00:00.000Z", ownerUserId: "user_admin" }]);
  check(() => assert.match(elements.get("#historyGrid").innerHTML, /data-delete-history/));

  const prompt = context.TemuPromptOptimization;
  prompt.openTask({ task: { id: "task_legacy", ownerUserId: null } });
  check(() => assert.equal(prompt.isReadOnly(), true));
  check(() => assert.equal(elements.get("#temuCreatePlan").disabled, true));
  check(() => assert.equal(elements.get("#temuGenerateSuite").disabled, true));
  const verification = new Element("#verification");
  prompt.renderVerificationReport(verification, { status: "manual_review_required", checks: [] }, {});
  check(() => assert.doesNotMatch(verification.innerHTML, /fidelity-manual-approve/));
  prompt.setReadOnly(false);
  check(() => assert.equal(prompt.isReadOnly(), false));

  const precision = context.PrecisionWorkspace;
  precision.setReadOnly(true);
  check(() => assert.equal(precision.isReadOnly(), true));
  check(() => assert.equal(elements.get("#precisionRunEdit").disabled, true));
  check(() => assert.equal(elements.get("#precisionRegisterManual").disabled, true));
  check(() => assert.equal(elements.get("#precisionSourceFile").disabled, true));
  precision.setReadOnly(false);
  check(() => assert.equal(precision.isReadOnly(), false));

  await new Promise((resolve) => setImmediate(resolve));
  ui.setCurrentUser(admin);
  const lateRevision = deferred();
  let revisionPollStarted = false;
  let revisionPollSignal;
  context.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/api/revision-batches") && options.method === "POST") {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { jobs: [{ id: "job_revision_old" }] } }) };
    }
    if (String(url).endsWith("/api/generation-jobs/job_revision_old")) {
      revisionPollStarted = true;
      revisionPollSignal = options.signal;
      return lateRevision.promise;
    }
    throw new Error(`Unexpected workspace isolation request: ${url}`);
  };
  await context.FrameSingleWorkspace.openSingleServerTask({
    task: { id: "task_old", title: "Old", productName: "Old", workflowType: "single", ownerUserId: "user_admin" },
    jobs: [{ id: "job_old", status: "succeeded", requestedCount: 1, prompt: { userPrompt: "Old" } }],
    versions: [{ id: "version_old", versionNumber: 1, assetId: "asset_old", isSaved: true }],
    assets: [{ id: "asset_old", url: "/old.png" }]
  });
  elements.get("[data-revision-target=background]").click();
  elements.get("#singleRevisionPrompt").value = "Change background";
  const applyingRevision = elements.get("#applySingleRevision").click();
  while (!revisionPollStarted) await new Promise((resolve) => setImmediate(resolve));
  context.FrameSingleWorkspace.disposeSingleTask();
  assert.equal(revisionPollSignal?.aborted, true, "Switching workspaces should abort revision polling");
  elements.get("#singleCanvasStatus").textContent = "NEW WORKSPACE";
  lateRevision.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        job: { id: "job_revision_old", status: "succeeded" },
        versions: [{ id: "version_revision_old", versionNumber: 2, assetId: "asset_revision_old" }],
        assets: [{ id: "asset_revision_old", url: "/revision-old.png" }]
      }
    })
  });
  await applyingRevision;
  check(() => assert.equal(elements.get("#singleCanvasStatus").textContent, "NEW WORKSPACE",
    "A late revision result must not overwrite the newly active workspace"));

  let activeWorkspaceRef = null;
  const reportActivationError = context.createGenerationActivationErrorReporter({
    workspaceRoot: context,
    getTaskList: () => ({ refresh: async () => {} }),
    getActiveWorkspaceRef: () => activeWorkspaceRef,
    setActiveWorkspaceRef: (ref) => { activeWorkspaceRef = ref; },
    showView() {},
    showMessage() {}
  });
  const terminalError = () => Object.assign(new Error("task removed"), { status: 404, code: "NOT_FOUND" });

  [
    "#singleProduct", "#singlePrompt", "#singleGeneratedArt", "#singleOutputEmpty", "#singleFeedback",
    ".single-creator-shell", "#singleAssistantMessage", "#singleAssistantTitle", "#singleAssistantText",
    "#singleResultMeta", "#singleVersion", "#singleFidelityReport", "#singleRevisionPrompt", "#applySingleRevision",
    "#precisionSourcePreview", "#precisionSourceEmpty", "#precisionCurrentPreview", "#precisionCurrentEmpty",
    "#precisionVersionList", "#precisionFeedback", "#skuImageTextureResults", "#precisionChecklist"
  ].forEach((selector) => context.document.querySelector(selector));

  elements.get("#singleProduct").value = "Stale single product";
  elements.get("#singlePrompt").value = "Stale single prompt";
  elements.get("#singleGeneratedArt").hidden = false;
  elements.get("#singleOutputEmpty").hidden = true;
  elements.get("#singleFeedback").textContent = "Stale single feedback";
  elements.get(".single-creator-shell").classList.add("revision-open");
  elements.get("#singleAssistantMessage").hidden = false;
  elements.get("#singleAssistantTitle").textContent = "Stale assistant title";
  elements.get("#singleAssistantText").textContent = "Stale assistant text";
  elements.get("#singleResultMeta").hidden = false;
  elements.get("#singleVersion").textContent = "版本 V9 · 单张方案";
  elements.get("#singleFidelityReport").hidden = false;
  elements.get("#singleRevisionPrompt").disabled = false;
  elements.get("#applySingleRevision").disabled = false;
  activeWorkspaceRef = { source: "server-task", id: "single_gone", workflowType: "single" };
  await reportActivationError(terminalError(), activeWorkspaceRef);
  check(() => assert.equal(elements.get("#singleProduct").value, ""));
  check(() => assert.equal(elements.get("#singlePrompt").value, ""));
  check(() => assert.equal(elements.get("#singleGeneratedArt").hidden, true));
  check(() => assert.equal(elements.get("#singleOutputEmpty").hidden, false));
  check(() => assert.equal(elements.get("#singleFeedback").textContent, ""));
  check(() => assert.equal(elements.get(".single-creator-shell").classList.contains("revision-open"), false));
  check(() => assert.equal(elements.get("#singleAssistantMessage").hidden, true));
  check(() => assert.equal(elements.get("#singleAssistantTitle").textContent, ""));
  check(() => assert.equal(elements.get("#singleAssistantText").textContent, ""));
  check(() => assert.equal(elements.get("#singleResultMeta").hidden, true));
  check(() => assert.equal(elements.get("#singleVersion").textContent, "等待生成"));
  check(() => assert.equal(elements.get("#singleFidelityReport").hidden, true));
  check(() => assert.equal(elements.get("#singleRevisionPrompt").disabled, true));
  check(() => assert.equal(elements.get("#applySingleRevision").disabled, true));
  check(() => assert.equal(elements.get("#singleProduct").disabled, false, "Terminal reset restores mutable controls"));
  check(() => assert.equal(activeWorkspaceRef, null));

  elements.get("#precisionSourcePreview").src = "/stale-source.png";
  elements.get("#precisionSourcePreview").hidden = false;
  elements.get("#precisionSourceEmpty").hidden = true;
  elements.get("#precisionCurrentPreview").src = "/stale-current.png";
  elements.get("#precisionCurrentPreview").hidden = false;
  elements.get("#precisionCurrentEmpty").hidden = true;
  elements.get("#precisionVersionList").innerHTML = "<button>stale</button>";
  elements.get("#precisionFeedback").textContent = "Stale precision feedback";
  elements.get("#precisionChecklist").classList.add("passed");
  activeWorkspaceRef = { source: "server-task", id: "precision_gone", workflowType: "precision" };
  await reportActivationError(terminalError(), activeWorkspaceRef);
  check(() => assert.equal(elements.get("#precisionSourcePreview").hidden, true));
  check(() => assert.equal(elements.get("#precisionSourceEmpty").hidden, false));
  check(() => assert.equal(elements.get("#precisionCurrentPreview").hidden, true));
  check(() => assert.equal(elements.get("#precisionCurrentEmpty").hidden, false));
  check(() => assert.equal(elements.get("#precisionVersionList").innerHTML, ""));
  check(() => assert.equal(elements.get("#precisionFeedback").textContent, ""));
  check(() => assert.equal(elements.get("#precisionChecklist").classList.contains("passed"), false));
  check(() => assert.equal(activeWorkspaceRef, null));

  elements.get("#skuImageTextureResults").append(new Element("stale-sku-result"));
  assert.equal(elements.get("#skuImageTextureResults").children.length, 1);
  activeWorkspaceRef = { source: "server-task", id: "sku_gone", workflowType: "sku_image" };
  await reportActivationError(terminalError(), activeWorkspaceRef);
  check(() => assert.equal(elements.get("#skuImageTextureResults").children.length, 0));
  check(() => assert.equal(activeWorkspaceRef, null));

  const terminalLifecycleCases = [
    {
      workflowType: "suite",
      error: Object.assign(new Error("suite forbidden"), { status: 403 }),
      throwShowView: true,
      async seed(activeA) {
        await context.TemuPromptOptimization.openServerTask({
          task: { id: activeA.id, workflowType: "suite", productName: "Visible suite A", ownerUserId: "user_admin" },
          promptOptimization: { plan: null, items: [] }, jobs: [], versions: [], assets: []
        }, { workspaceRef: activeA });
      },
      verify(activeA, targetB) {
        assert.equal(
          context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${activeA.id}`).formValues.temuProductName,
          "Visible suite A",
          "Terminal B cleanup must retain cached suite A while clearing the failed visible B projection"
        );
        assert.equal(context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${targetB.id}`), null);
        assert.equal(elements.get("#temuProductName").value, "");
      }
    },
    {
      workflowType: "single",
      error: Object.assign(new Error("single forbidden"), { status: 403 }),
      seed() { elements.get("#singleProduct").value = "Visible task A"; },
      verify() { assert.equal(elements.get("#singleProduct").value, "Visible task A"); }
    },
    {
      workflowType: "precision",
      error: Object.assign(new Error("precision missing"), { status: 404 }),
      seed() {
        elements.get("#precisionCurrentPreview").src = "/visible-a.png";
        elements.get("#precisionCurrentPreview").hidden = false;
      },
      verify() { assert.equal(elements.get("#precisionCurrentPreview").hidden, false); }
    },
    {
      workflowType: "sku_image",
      error: Object.assign(new Error("sku not found"), { code: "NOT_FOUND" }),
      seed() { elements.get("#skuImageTextureResults").append(new Element("visible-sku-a")); },
      verify() { assert.ok(elements.get("#skuImageTextureResults").children.length > 0); }
    },
    {
      workflowType: "sku_image",
      error: Object.assign(new Error("sku forbidden"), { code: "FORBIDDEN" }),
      seed() { elements.get("#skuImageTextureResults").append(new Element("visible-sku-a")); },
      verify() { assert.ok(elements.get("#skuImageTextureResults").children.length > 0); }
    }
  ];
  for (const lifecycleCase of terminalLifecycleCases) {
    let lifecycleActiveRef = null;
    let refreshCount = 0;
    const shownViews = [];
    const runtime = context.createGenerationWorkspaceRuntime({
      reporterOptions: {
        workspaceRoot: context,
        getTaskList: () => ({ refresh: async () => { refreshCount += 1; } }),
        getActiveWorkspaceRef: () => lifecycleActiveRef,
        setActiveWorkspaceRef: (ref) => { lifecycleActiveRef = ref; },
        showView(view) {
          shownViews.push(view);
          if (lifecycleCase.throwShowView) throw new Error("view adapter failed");
        },
        showMessage() {}
      },
      createCoordinator: (options) => context.FrameWorkspaceCoordinator.createWorkspaceCoordinator(options),
      coordinatorOptions: {
        currentUserId: "user_admin",
        draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
        saveActiveView: async () => {},
        loadServerTask: async (id) => {
          if (id.endsWith("_b")) throw lifecycleCase.error;
          return { task: { id, workflowType: lifecycleCase.workflowType } };
        },
        prepareWorkspace: async (ref, activationContext) => {
          if (ref.workflowType !== "suite") return;
          lifecycleActiveRef = ref;
          await context.TemuPromptOptimization.prepareWorkspace(ref, activationContext);
        },
        renderWorkspace: async (workspace, activationContext) => {
          lifecycleActiveRef = activationContext.workspaceRef;
          if (activationContext.workspaceRef.workflowType === "suite") {
            await context.TemuPromptOptimization.openServerTask(workspace, activationContext);
          }
        }
      },
      mountTaskList: () => ({})
    });
    const coordinator = runtime.coordinator;
    const activeA = { source: "server-task", id: `${lifecycleCase.workflowType}_a`, workflowType: lifecycleCase.workflowType };
    const targetB = { source: "server-task", id: `${lifecycleCase.workflowType}_b`, workflowType: lifecycleCase.workflowType };
    await coordinator.activate(activeA);
    await lifecycleCase.seed(activeA);
    await assert.rejects(() => coordinator.activate(targetB), (error) => error === lifecycleCase.error);
    check(() => {
      const coordinatorRef = coordinator.getActiveRef();
      assert.equal(
        lifecycleCase.workflowType === "suite"
          ? coordinatorRef === null
          : coordinatorRef?.source === activeA.source && coordinatorRef?.id === activeA.id,
        true,
        `Terminal ${lifecycleCase.workflowType} activation must match the retained visible projection`
      );
    });
    check(() => assert.equal(
      lifecycleCase.workflowType === "suite"
        ? lifecycleActiveRef === null
        : lifecycleActiveRef?.source === activeA.source && lifecycleActiveRef?.id === activeA.id,
      true,
      `Terminal ${lifecycleCase.workflowType} activation must preserve any unrelated active projection`
    ));
    check(() => lifecycleCase.verify(activeA, targetB));
    check(() => assert.equal(refreshCount, 1,
      `Terminal ${lifecycleCase.workflowType} activation must attempt sidebar refresh`));
    if (lifecycleCase.workflowType === "suite") {
      check(() => assert.deepEqual(shownViews, ["request"],
        "Terminal suite eviction must navigate to the explicit request view"));
      check(() => assert.equal(elements.get("#temuCreatePlan").disabled, true,
        "Terminal suite eviction must disable Create Plan"));
      await assert.doesNotReject(() => elements.get("#temuCreatePlan").click(),
        "Clicking the disabled terminal suite action must remain contained");
    }
    coordinator.dispose();
  }

  function suiteDetail(id, productName) {
    return {
      task: { id, workflowType: "suite", productName, ownerUserId: "user_admin" },
      promptOptimization: { plan: null, items: [] }, jobs: [], versions: [], assets: []
    };
  }
  function singleDetail(id, productName) {
    return {
      task: { id, workflowType: "single", title: productName, productName, ownerUserId: "user_admin" },
      jobs: [], versions: [], assets: []
    };
  }

  {
    const isolated = loadScripts();
    const cardContext = isolated.context;
    const cardElements = isolated.elements;
    const cardUserA = { id: "card_user_a", role: "designer", name: "Card A" };
    const cardUserB = { id: "card_user_b", role: "designer", name: "Card B" };
    const cardRefA = { source: "local-draft", id: "card_draft_a", workflowType: "single" };
    const cardRefB = { source: "local-draft", id: "card_draft_b", workflowType: "single" };
    const cardDrafts = new Map([
      [cardRefA.id, { id: cardRefA.id, userId: cardUserA.id, workflowType: "single", formState: { productFacts: {}, prompt: "A prompt" }, selectedAssets: [], attachments: [] }],
      [cardRefB.id, { id: cardRefB.id, userId: cardUserB.id, workflowType: "single", formState: { productFacts: {}, prompt: "B prompt" }, selectedAssets: [], attachments: [] }]
    ]);
    const firstUpdateStarted = deferred();
    const firstUpdateGate = deferred();
    let gateFirstUpdate = false;
    const cardDraftStore = {
      get: async (_userId, id) => cardDrafts.get(id) || null,
      list: async (userId) => [...cardDrafts.values()].filter((draft) => draft.userId === userId),
      put: async (_userId, draft) => {
        if (gateFirstUpdate && draft.id === cardRefA.id && draft.status === "uploading") {
          gateFirstUpdate = false;
          firstUpdateStarted.resolve();
          await firstUpdateGate.promise;
        }
        cardDrafts.set(draft.id, draft);
      },
      delete: async (_userId, id) => cardDrafts.delete(id)
    };
    let cardTaskListOptions = null;
    cardContext.indexedDB = {};
    cardContext.FrameWorkspaceDraftStore = { create: () => cardDraftStore };
    cardContext.FrameWorkspaceTaskList = {
      mountWorkspaceTaskList(options) {
        cardTaskListOptions = options;
        return { start() {}, dispose() {}, refresh: async () => {} };
      }
    };
    const cardRefreshStarted = deferred();
    const cardRefreshGate = deferred();
    const cardReads = { card_a: 0, card_b: 0 };
    let chooserCard = "card_a";
    let generationNetworkCalls = 0;
    const cardDetail = (id) => ({
      id, status: "active", updatedAt: `${id}-v1`, productName: id === "card_a" ? "Product Card A" : "Product Card B",
      skus: [{ id: `${id}_sku`, status: "active", updatedAt: "sku-v1", skuCode: id.toUpperCase(), defaultImageId: `${id}_image` }],
      images: [{ id: `${id}_image`, status: "active", updatedAt: "image-v1", productSkuId: `${id}_sku`, role: "primary", fileName: `${id}.png`, url: `/${id}.png` }]
    });
    const resolvedCard = (id) => ({
      card: cardDetail(id), skus: cardDetail(id).skus, images: cardDetail(id).images,
      productFacts: { productName: id === "card_a" ? "Product Card A" : "Product Card B" },
      skuFacts: [{ skuId: `${id}_sku`, skuCode: id.toUpperCase(), facts: {} }]
    });
    const response = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });
    cardContext.fetch = async (url, options = {}) => {
      const value = String(url);
      if (value.includes("/api/product-cards?") && options.method === "GET") {
        return response({ productCards: [{ id: chooserCard, productName: cardDetail(chooserCard).productName }] });
      }
      const matchedCard = value.match(/\/api\/product-cards\/(card_[ab])$/);
      if (matchedCard && options.method === "GET") {
        const id = matchedCard[1];
        cardReads[id] += 1;
        if (id === "card_a" && cardReads[id] === 3) {
          cardRefreshStarted.resolve();
          return cardRefreshGate.promise;
        }
        return response({ productCard: cardDetail(id) });
      }
      const matchedResolve = value.match(/\/api\/product-cards\/(card_[ab])\/resolve-selection$/);
      if (matchedResolve && options.method === "POST") return response(resolvedCard(matchedResolve[1]));
      if (value.includes("/api/tasks")) generationNetworkCalls += 1;
      throw new Error(`Unexpected product-card generation request: ${url}`);
    };
    async function chooseCard(id) {
      chooserCard = id;
      await cardElements.get('[data-product-card-workflow="single"]').click();
      await cardElements.get("#productCardChooserCards").dispatchEvent({
        type: "click", target: { closest: () => ({ dataset: { productCardChooserCard: id } }) }
      });
      await new Promise((resolve) => setImmediate(resolve));
      await cardElements.get("#productCardChooserSkus").dispatchEvent({
        type: "change", target: { closest: () => ({ dataset: { productCardChooserSku: `${id}_sku` } }) }
      });
      await cardElements.get("#productCardChooserToReview").click();
      await cardElements.get("#productCardChooserConfirm").click();
    }

    cardContext.FrameWorkspaceUi.setCurrentUser(cardUserA);
    await new Promise((resolve) => setImmediate(resolve));
    await cardTaskListOptions.coordinator.activate(cardRefA);
    await chooseCard("card_a");
    cardElements.get("#singlePrompt").value = "A prompt";
    gateFirstUpdate = true;
    const generating = cardElements.get("#generateSingle").click();
    await firstUpdateStarted.promise;
    cardContext.FrameWorkspaceUi.setCurrentUser(cardUserB);
    firstUpdateGate.resolve();
    await cardRefreshStarted.promise;
    while (cardTaskListOptions.userId !== cardUserB.id) await new Promise((resolve) => setImmediate(resolve));
    await cardTaskListOptions.coordinator.activate(cardRefB);
    await chooseCard("card_b");
    cardRefreshGate.resolve(response({ productCard: { ...cardDetail("card_a"), status: "archived" } }));
    await generating;
    check(() => {
      assert.equal(cardElements.get("#singleProduct").value, "Product Card B",
        "A's stale product-card review must not overwrite B's filled product facts");
      assert.equal(cardElements.get("#productCardChooserModal").hidden, true,
        "A's stale review must not reopen B's product-card chooser");
      assert.equal(generationNetworkCalls, 0,
        "A stale selection must fail before task submission under B's session");
    });
  }

  {
    const isolated = loadScripts();
    const authContext = isolated.context;
    const authElements = isolated.elements;
    const userAuthA = { id: "generate_auth_a", role: "designer", name: "Generate A" };
    const userAuthB = { id: "generate_auth_b", role: "designer", name: "Generate B" };
    const refAuthA = { source: "local-draft", id: "generate_draft_a", workflowType: "single" };
    const authDrafts = new Map([[refAuthA.id, {
      id: refAuthA.id, userId: userAuthA.id, workflowType: "single", clientSubmissionId: "generate-auth-submission",
      formState: { productFacts: { productName: "Generate A product" }, prompt: "Generate A prompt" },
      selectedAssets: [], attachments: []
    }]]);
    const authDraftStore = {
      get: async (_userId, id) => authDrafts.get(id) || null,
      list: async (userId) => [...authDrafts.values()].filter((draft) => draft.userId === userId),
      put: async (_userId, draft) => authDrafts.set(draft.id, draft),
      delete: async (_userId, id) => authDrafts.delete(id)
    };
    let authTaskListOptions = null;
    authContext.indexedDB = {};
    authContext.FrameWorkspaceDraftStore = { create: () => authDraftStore };
    authContext.FrameWorkspaceTaskList = {
      mountWorkspaceTaskList(options) {
        authTaskListOptions = options;
        return { start() {}, dispose() {}, refresh: async () => {} };
      }
    };
    const taskCreateStarted = deferred();
    const taskCreateGate = deferred();
    let postTaskCreateCalls = 0;
    authContext.fetch = async (url, options = {}) => {
      if (String(url).endsWith("/api/tasks") && options.method === "POST") {
        taskCreateStarted.resolve();
        return taskCreateGate.promise;
      }
      if (String(url).includes("/api/tasks/generate_task_a")) postTaskCreateCalls += 1;
      throw new Error(`Unexpected delayed single generation request: ${url}`);
    };
    authContext.FrameWorkspaceUi.setCurrentUser(userAuthA);
    await new Promise((resolve) => setImmediate(resolve));
    const authCoordinator = authTaskListOptions.coordinator;
    await authCoordinator.activate(refAuthA);
    authElements.get("#singleProduct").value = "Generate A product";
    authElements.get("#singlePrompt").value = "Generate A prompt";
    authElements.get("#singleImageType").value = "main";
    authContext.FrameAssetLibrary.replace("singleProductFile", [{
      id: "generate_asset_a", type: "product_standard", fileName: "a.png", url: "/a.png"
    }]);
    const generating = authElements.get("#generateSingle").click();
    await taskCreateStarted.promise;
    authContext.FrameWorkspaceUi.setCurrentUser(userAuthB);
    await new Promise((resolve) => setImmediate(resolve));
    taskCreateGate.resolve({
      ok: true, status: 200,
      json: async () => ({ success: true, data: { task: { id: "generate_task_a", workflowType: "single" } } })
    });
    await generating;
    check(() => {
      assert.equal(postTaskCreateCalls, 0,
        "A delayed single create must stop before asset/generation requests under B's session");
      assert.equal(authDrafts.has(refAuthA.id), false,
        "The captured A coordinator must still promote and remove A's local draft");
      assert.equal(authTaskListOptions.getActiveWorkspaceRef?.()?.id === refAuthA.id, false,
        "B must not be reactivated or replaced by A's delayed completion");
    });
  }

  {
    const activeA = { source: "server-task", id: "suite_transient_a", workflowType: "suite" };
    const targetB = { source: "server-task", id: "suite_transient_b", workflowType: "suite" };
    const transientError = Object.assign(new Error("suite network unavailable"), { status: 503 });
    let lifecycleActiveRef = null;
    let refreshCount = 0;
    const runtime = context.createGenerationWorkspaceRuntime({
      reporterOptions: {
        workspaceRoot: context,
        getTaskList: () => ({ refresh: async () => { refreshCount += 1; } }),
        getActiveWorkspaceRef: () => lifecycleActiveRef,
        setActiveWorkspaceRef: (ref) => { lifecycleActiveRef = ref; },
        showView() {}, showMessage() {}
      },
      createCoordinator: (options) => context.FrameWorkspaceCoordinator.createWorkspaceCoordinator(options),
      coordinatorOptions: {
        currentUserId: "user_admin",
        draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
        saveActiveView: async () => {},
        loadServerTask: async (id) => {
          if (id === targetB.id) throw transientError;
          return suiteDetail(id, "Transient suite A");
        },
        prepareWorkspace: async (ref, activationContext) => {
          lifecycleActiveRef = ref;
          await context.TemuPromptOptimization.prepareWorkspace(ref, activationContext);
        },
        renderWorkspace: async (workspace, activationContext) => {
          lifecycleActiveRef = activationContext.workspaceRef;
          await context.TemuPromptOptimization.openServerTask(workspace, activationContext);
        }
      },
      mountTaskList: () => ({})
    });
    const coordinator = runtime.coordinator;
    await coordinator.activate(activeA);
    await context.TemuPromptOptimization.openServerTask(suiteDetail(targetB.id, "Cached suite B"), { workspaceRef: targetB });
    await context.TemuPromptOptimization.openServerTask(suiteDetail(activeA.id, "Transient suite A"), { workspaceRef: activeA });
    await assert.rejects(() => coordinator.activate(targetB), (error) => error === transientError);
    const retainedB = context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${targetB.id}`);
    check(() => assert.equal(coordinator.getActiveRef(), null));
    check(() => assert.deepEqual({ ...lifecycleActiveRef }, targetB,
      "Transient suite B must retain the prepared global ref for retry"));
    check(() => {
      assert.equal(retainedB.formValues.temuProductName, "Cached suite B");
      assert.equal(retainedB.loadError, "suite network unavailable");
      assert.equal(elements.get("#temuProductName").value, "Cached suite B");
    });
    check(() => assert.equal(
      context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${activeA.id}`).formValues.temuProductName,
      "Transient suite A"
    ));
    check(() => assert.equal(refreshCount, 0, "Transient activation must not run terminal sidebar cleanup"));
    coordinator.dispose();
  }

  {
    const activeA = { source: "server-task", id: "single_unauthorized_a", workflowType: "single" };
    const targetB = { source: "server-task", id: "single_unauthorized_b", workflowType: "single" };
    const unauthorizedError = Object.assign(new Error("session expired"), { status: 401, code: "UNAUTHORIZED" });
    const messages = [];
    let lifecycleActiveRef = null;
    let refreshCount = 0;
    const runtime = context.createGenerationWorkspaceRuntime({
      reporterOptions: {
        workspaceRoot: context,
        getTaskList: () => ({ refresh: async () => { refreshCount += 1; } }),
        getActiveWorkspaceRef: () => lifecycleActiveRef,
        setActiveWorkspaceRef: (ref) => { lifecycleActiveRef = ref; },
        showView() {},
        showMessage: (error) => messages.push(error)
      },
      createCoordinator: (options) => context.FrameWorkspaceCoordinator.createWorkspaceCoordinator(options),
      coordinatorOptions: {
        currentUserId: "user_admin",
        draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
        saveActiveView: async () => {},
        loadServerTask: async (id) => {
          if (id === targetB.id) throw unauthorizedError;
          return singleDetail(id, "Authorized task A");
        },
        renderWorkspace: async (workspace, activationContext) => {
          lifecycleActiveRef = activationContext.workspaceRef;
          await context.FrameSingleWorkspace.openSingleServerTask(workspace, activationContext);
        }
      },
      mountTaskList: () => ({})
    });
    const coordinator = runtime.coordinator;
    await coordinator.activate(activeA);
    await assert.rejects(() => coordinator.activate(targetB), (error) => error === unauthorizedError);
    check(() => {
      const coordinatorRef = coordinator.getActiveRef();
      assert.equal(coordinatorRef?.source, activeA.source);
      assert.equal(coordinatorRef?.id, activeA.id);
    });
    check(() => assert.deepEqual({ ...lifecycleActiveRef }, activeA,
      "401 activation must retain the prior global task A ref"));
    check(() => assert.equal(elements.get("#singleProduct").value, "Authorized task A"));
    check(() => assert.deepEqual(messages, [unauthorizedError]));
    check(() => assert.equal(refreshCount, 0, "401 activation must not run terminal sidebar cleanup"));
    coordinator.dispose();
  }

  {
    const activeA = { source: "server-task", id: "single_race_a", workflowType: "single" };
    const targetB = { source: "server-task", id: "single_race_b", workflowType: "single" };
    const targetC = { source: "server-task", id: "single_race_c", workflowType: "single" };
    const terminalError = Object.assign(new Error("race task B removed"), { status: 404 });
    const cleanupStarted = deferred();
    const cleanupGate = deferred();
    const originalResetSingleTask = context.FrameSingleWorkspace.resetSingleTask;
    let lifecycleActiveRef = null;
    let refreshCount = 0;
    let resetCount = 0;
    let coordinator = null;
    try {
      context.FrameSingleWorkspace.resetSingleTask = async (...args) => {
        resetCount += 1;
        originalResetSingleTask.apply(context.FrameSingleWorkspace, args);
        cleanupStarted.resolve();
        await cleanupGate.promise;
      };
      const runtime = context.createGenerationWorkspaceRuntime({
        reporterOptions: {
          workspaceRoot: context,
          getTaskList: () => ({ refresh: async () => { refreshCount += 1; } }),
          getActiveWorkspaceRef: () => lifecycleActiveRef,
          setActiveWorkspaceRef: (ref) => { lifecycleActiveRef = ref; },
          showView() {}, showMessage() {}
        },
        createCoordinator: (options) => context.FrameWorkspaceCoordinator.createWorkspaceCoordinator(options),
        coordinatorOptions: {
          currentUserId: "user_admin",
          draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
          saveActiveView: async () => {},
          loadServerTask: async (id) => {
            if (id === targetB.id) throw terminalError;
            return singleDetail(id, id === activeA.id ? "Race task A" : "Race task C");
          },
          renderWorkspace: async (workspace, activationContext) => {
            lifecycleActiveRef = activationContext.workspaceRef;
            await context.FrameSingleWorkspace.openSingleServerTask(workspace, activationContext);
          }
        },
        mountTaskList: () => ({})
      });
      coordinator = runtime.coordinator;
      await coordinator.activate(activeA);
      const activatingB = coordinator.activate(targetB);
      let activationBSettled = false;
      activatingB.then(
        () => { activationBSettled = true; },
        () => { activationBSettled = true; }
      );
      const observedBFailure = assert.rejects(() => activatingB, (error) => error === terminalError);
      await cleanupStarted.promise;
      await new Promise((resolve) => setImmediate(resolve));
      check(() => assert.equal(activationBSettled, false,
        "B activation must remain unsettled while its terminal projection cleanup is gated"));
      await coordinator.activate(targetC);
      cleanupGate.resolve();
      await observedBFailure;
      check(() => assert.deepEqual({ ...coordinator.getActiveRef() }, targetC,
        "A real coordinator activation C must remain internally active after B cleanup resumes"));
      check(() => assert.deepEqual({ ...lifecycleActiveRef }, targetC,
        "B cleanup must not clear C's global ref"));
      check(() => assert.equal(elements.get("#singleProduct").value, "Race task C",
        "B cleanup must not clear C's real visible projection"));
      check(() => assert.equal(resetCount, 1));
      check(() => assert.equal(refreshCount, 1));
    } finally {
      cleanupGate.resolve();
      context.FrameSingleWorkspace.resetSingleTask = originalResetSingleTask;
      coordinator?.dispose();
    }
  }

  {
    ui.setCurrentUser(userA);
    const suiteA = { source: "server-task", id: "suite_user_a_active", workflowType: "suite" };
    const suiteInactive = { source: "server-task", id: "suite_user_a_inactive", workflowType: "suite" };
    await context.TemuPromptOptimization.openServerTask(suiteDetail(suiteInactive.id, "Private inactive A"), {
      workspaceRef: suiteInactive
    });
    await context.TemuPromptOptimization.openServerTask(suiteDetail(suiteA.id, "Private active A"), {
      workspaceRef: suiteA
    });
    await context.FrameSingleWorkspace.openSingleServerTask({
      task: { id: "single_user_a", workflowType: "single", productName: "Private single A", ownerUserId: userA.id },
      jobs: [{ id: "single_job_a", status: "succeeded", prompt: { userPrompt: "Private prompt A" } }],
      versions: [{ id: "single_version_a", versionNumber: 1, assetId: "single_asset_a", isSaved: true }],
      assets: [{ id: "single_asset_a", url: "/private-single-a.png" }]
    });
    context.fetch = async (url) => {
      if (!String(url).endsWith("/api/tasks/precision_user_a/precision-workspace")) {
        throw new Error(`Unexpected session purge request: ${url}`);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            task: { id: "precision_user_a", ownerUserId: userA.id },
            items: [{ id: "precision_item_a" }],
            assets: [{
              id: "precision_asset_a", type: "source_image", url: "/private-precision-a.png",
              width: 1200, height: 1200, metadata: { precisionItemId: "precision_item_a" }
            }],
            versions: [{
              id: "precision_version_a", versionNumber: 1, sourceType: "external",
              precisionItemId: "precision_item_a", assetId: "precision_asset_a"
            }]
          }
        })
      };
    };
    await context.PrecisionWorkspace.open({ taskId: "precision_user_a" }, { signal: new AbortController().signal });
    await context.FrameSkuImageWorkspace.openServerTask({
      task: { id: "sku_user_a", workflowType: "sku_image", ownerUserId: userA.id, brief: {} },
      jobs: [{ id: "sku_job_a", imageType: "sku", status: "succeeded" }],
      versions: [{ id: "sku_version_a", imageType: "sku", jobId: "sku_job_a", assetId: "sku_asset_a" }],
      assets: [{ id: "sku_asset_a", type: "generated_output", url: "/private-sku-a.png" }]
    }, { signal: new AbortController().signal });
    check(() => assert.equal(context.PrecisionWorkspace.currentTaskId(), "precision_user_a"));
    check(() => assert.equal(elements.get("#precisionCurrentPreview").hidden, false));
    check(() => assert.equal(elements.get("#skuImageTextureResults").children.length, 1));

    const staleAssetsStarted = deferred();
    const staleAssets = deferred();
    context.fetch = async (url) => {
      if (!String(url).endsWith("/api/reference-assets?limit=200")) {
        throw new Error(`Unexpected stale single restore request: ${url}`);
      }
      staleAssetsStarted.resolve();
      return { ok: true, status: 200, json: () => staleAssets.promise };
    };
    const staleSingleRestore = context.FrameSingleWorkspace.restoreSingleDraft({
      id: "single_draft_user_a",
      formState: { productFacts: { productName: "Stale private A" }, prompt: "Stale A" },
      selectedAssets: [{ inputId: "singleProductFile", assetIds: ["reference_user_a"] }],
      attachments: []
    }, { signal: new AbortController().signal });
    await staleAssetsStarted.promise;

    ui.setCurrentUser({ id: "user_b", role: "designer", name: "B" });
    staleAssets.resolve({
      success: true,
      data: { assets: [{ id: "reference_user_a", fileName: "private-a.png", url: "/private-a.png" }] }
    });
    await staleSingleRestore;
    await new Promise((resolve) => setImmediate(resolve));

    check(() => assert.equal(context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${suiteA.id}`), null,
      "Switching users must purge the active suite partition"));
    check(() => assert.equal(context.TemuPromptOptimization.getWorkspaceSnapshot(`server-task:${suiteInactive.id}`), null,
      "Switching users must purge inactive suite partitions"));
    check(() => assert.equal(elements.get("#temuProductName").value, ""));
    check(() => assert.equal(elements.get("#temuCreatePlan").disabled, true));
    check(() => assert.equal(elements.get("#singleProduct").value, ""));
    check(() => assert.equal(elements.get("#singleGeneratedArt").hidden, true));
    check(() => assert.equal(elements.get("#singleOutputEmpty").hidden, false));
    check(() => assert.equal(context.FrameAssetLibrary.get("singleProductFile").length, 0,
      "An old user's deferred single restore must not repopulate the new session's assets"));
    check(() => assert.equal(elements.get("#precisionCurrentPreview").hidden, true));
    check(() => assert.equal(context.PrecisionWorkspace.currentTaskId(), null));
    check(() => assert.equal(elements.get("#skuImageTextureResults").children.length, 0));
  }

  {
    const lifecycleUser = { id: "delete_race_user", role: "designer", name: "Delete Race" };
    const suiteA = { source: "local-draft", id: "delete_suite_a", workflowType: "suite" };
    const suiteC = { source: "local-draft", id: "delete_suite_c", workflowType: "suite" };
    const singleA = { source: "local-draft", id: "delete_single_a", workflowType: "single" };
    const singleC = { source: "local-draft", id: "delete_single_c", workflowType: "single" };
    const drafts = new Map([
      [suiteA.id, {
        id: suiteA.id, userId: lifecycleUser.id, workflowType: "suite",
        formState: { formValues: { temuProductName: "Delete suite A" }, suiteSlotDrafts: [], stage: "facts" },
        selectedAssets: [], attachments: []
      }],
      [suiteC.id, {
        id: suiteC.id, userId: lifecycleUser.id, workflowType: "suite",
        formState: { formValues: { temuProductName: "Latest suite C" }, suiteSlotDrafts: [], stage: "facts" },
        selectedAssets: [], attachments: []
      }],
      [singleA.id, {
        id: singleA.id, userId: lifecycleUser.id, workflowType: "single",
        formState: { productFacts: { productName: "Delete single A" }, prompt: "Single A" },
        selectedAssets: [], attachments: []
      }],
      [singleC.id, {
        id: singleC.id, userId: lifecycleUser.id, workflowType: "single",
        formState: { productFacts: { productName: "Latest single C" }, prompt: "Single C" },
        selectedAssets: [], attachments: []
      }]
    ]);
    const draftStore = {
      get: async (_userId, id) => drafts.get(id) || null,
      list: async () => [...drafts.values()],
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    };
    let taskListOptions = null;
    const originalDraftStore = context.FrameWorkspaceDraftStore;
    const originalTaskList = context.FrameWorkspaceTaskList;
    const originalIndexedDb = context.indexedDB;
    context.indexedDB = {};
    context.FrameWorkspaceDraftStore = { create: () => draftStore };
    context.FrameWorkspaceTaskList = {
      mountWorkspaceTaskList(options) {
        taskListOptions = options;
        return { start() {}, dispose() {}, refresh: async () => {} };
      }
    };
    let coordinator = null;
    let suiteOutcome = null;
    try {
      ui.setCurrentUser(lifecycleUser);
      await new Promise((resolve) => setImmediate(resolve));
      coordinator = taskListOptions.coordinator;

      await coordinator.activate(suiteA);
      elements.get("#temuProductName").value = "Pagehide suite A";
      await windowListeners.get("pagehide")[0]({ type: "pagehide" });
      await coordinator.activate(suiteC);
      await coordinator.activate(suiteA);
      check(() => assert.equal(elements.get("#temuProductName").value, "Pagehide suite A",
        "Pagehide must capture a click-only active projection and restore it from the draft store"));
      const suiteCleanupStarted = deferred();
      const suiteCleanupGate = deferred();
      const originalEvictWorkspace = context.TemuPromptOptimization.evictWorkspace;
      context.TemuPromptOptimization.evictWorkspace = async (ref) => {
        const result = await originalEvictWorkspace.call(context.TemuPromptOptimization, ref);
        suiteCleanupStarted.resolve();
        await suiteCleanupGate.promise;
        return result;
      };
      try {
        await draftStore.delete(lifecycleUser.id, suiteA.id);
        await coordinator.discard(suiteA);
        const deletingSuiteA = taskListOptions.onDeleted(suiteA);
        await suiteCleanupStarted.promise;
        await coordinator.activate(suiteC);
        check(() => assert.equal(taskListOptions.getActiveWorkspaceRef().id, suiteC.id));
        suiteCleanupGate.resolve();
        await deletingSuiteA;
        suiteOutcome = {
          activeId: taskListOptions.getActiveWorkspaceRef()?.id,
          view: context.document.body.dataset.view,
          productName: elements.get("#temuProductName").value,
          deletedSnapshot: context.TemuPromptOptimization.getWorkspaceSnapshot(`local-draft:${suiteA.id}`)
        };
      } finally {
        suiteCleanupGate.resolve();
        context.TemuPromptOptimization.evictWorkspace = originalEvictWorkspace;
      }

      await coordinator.activate(singleA);
      const singleCleanupStarted = deferred();
      const singleCleanupGate = deferred();
      const originalResetSingleTask = context.FrameSingleWorkspace.resetSingleTask;
      context.FrameSingleWorkspace.resetSingleTask = async (...args) => {
        const result = await originalResetSingleTask.apply(context.FrameSingleWorkspace, args);
        singleCleanupStarted.resolve();
        await singleCleanupGate.promise;
        return result;
      };
      try {
        await draftStore.delete(lifecycleUser.id, singleA.id);
        await coordinator.discard(singleA);
        const deletingSingleA = taskListOptions.onDeleted(singleA);
        await singleCleanupStarted.promise;
        await coordinator.activate(singleC);
        check(() => assert.equal(taskListOptions.getActiveWorkspaceRef().id, singleC.id));
        singleCleanupGate.resolve();
        await deletingSingleA;
        check(() => assert.equal(taskListOptions.getActiveWorkspaceRef()?.id, singleC.id,
          "Deleting single A must not clear newer single C identity after reset awaits"));
        check(() => assert.equal(context.document.body.dataset.view, "single",
          "Deleting single A must not navigate away from newer single C"));
        check(() => assert.equal(elements.get("#singleProduct").value, "Latest single C"));
        check(() => assert.equal(suiteOutcome.activeId, suiteC.id,
          "Deleting suite A must not clear newer suite C identity after eviction awaits"));
        check(() => assert.equal(suiteOutcome.view, "promptOptimization",
          "Deleting suite A must not navigate away from newer suite C"));
        check(() => assert.equal(suiteOutcome.productName, "Latest suite C"));
        check(() => assert.equal(suiteOutcome.deletedSnapshot, null));
      } finally {
        singleCleanupGate.resolve();
        context.FrameSingleWorkspace.resetSingleTask = originalResetSingleTask;
      }
    } finally {
      coordinator?.dispose();
      context.indexedDB = originalIndexedDb;
      context.FrameWorkspaceDraftStore = originalDraftStore;
      context.FrameWorkspaceTaskList = originalTaskList;
    }
  }

  {
    const taskAsset = { id: "asset_task_owned_ui", workspaceAssetSource: "task", type: "product_standard" };
    const referenceAsset = { id: "asset_reference_ui", type: "product_standard" };
    context.FrameAssetLibrary.replace("temuProductIdentityFiles", [taskAsset, referenceAsset]);
    const previousFetch = context.fetch;
    context.fetch = async (url) => {
      if (String(url).includes("/api/reference-assets?limit=100")) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { assets: [referenceAsset] } }) };
      }
      return previousFetch(url);
    };
    await elements.get('[data-reference-library-target="temuProductIdentityFiles"]').click();
    await elements.get("#referenceLibraryConfirm").click();
    check(() => assert.deepEqual(
      context.FrameAssetLibrary.get("temuProductIdentityFiles").map((asset) => asset.id),
      ["asset_task_owned_ui", "asset_reference_ui"],
      "Reference-library confirmation must preserve hydrated task-owned assets"
    ));
    context.fetch = previousFetch;
  }

  assert.equal(cases, 125);
  console.log(JSON.stringify({ ok: true, cases }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
