(function exposeSuiteStudio(root, factory) {
  const uploadFiles = root?.FrameUploadFiles
    || (typeof require === "function" ? require("./uploadFileCollection.js") : null);
  const api = factory(uploadFiles);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSuiteStudio = api;
}(typeof window !== "undefined" ? window : globalThis, (uploadFiles) => {
  const MODE_STEPS = Object.freeze({
    single: ["基础资料", "视觉策划", "生成与交付"],
    multi: ["基础资料", "色号编排", "视觉策划", "生成与交付"]
  });

  const PROMPT_LIMIT = 1000;
  const PROMPT_ROWS = 8;
  const PROMPT_PLACEHOLDER = "写出你认为需要补充给 AI 的信息，例如主推卖点、使用场景、必须保留的包装文字。";

  // Step 01 · 基础资料 keeps exactly two paste windows plus one prompt. Images are never
  // classified by type: each window just collects whatever the user drops into it.
  const IMAGE_FIELDS = Object.freeze({
    product: {
      key: "product",
      label: "产品图",
      stateKey: "productImages",
      prefix: "P",
      limit: 8,
      required: true,
      emptyTitle: "把产品图粘贴到这里",
      action: "选择图片",
      hintEmpty: "必填。点进框内即可按 Ctrl+V 粘贴，也可以拖入或点「选择图片」；多角度 / 开合 / 内料 / 包材不用分类。",
      hintReady: (count) => `已添加 ${count} 张。`
    },
    reference: {
      key: "reference",
      label: "参考图",
      stateKey: "referenceImages",
      prefix: "R",
      limit: 4,
      required: false,
      emptyTitle: "把参考图粘贴到这里",
      action: "选择图片",
      hintEmpty: "选填。点进框内即可按 Ctrl+V 粘贴，也可以拖入或点「选择图片」；风格 / 配色 / 构图参考都可以。",
      hintReady: (count) => `已添加 ${count} 张参考图。`
    }
  });
  const IMAGE_FIELD_KEYS = Object.freeze(Object.keys(IMAGE_FIELDS));
  const IMAGE_LIMITS = Object.freeze(IMAGE_FIELD_KEYS.reduce((limits, key) => {
    limits[key] = IMAGE_FIELDS[key].limit;
    return limits;
  }, {}));

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function fileIdentity(file) {
    if (typeof uploadFiles?.fileIdentity === "function") return uploadFiles.fileIdentity(file);
    return `${file?.name || ""}::${Number(file?.size) || 0}::${Number(file?.lastModified) || 0}`;
  }

  function imageFiles(incoming = []) {
    return [...incoming].filter((file) => String(file?.type || "").startsWith("image/"));
  }

  function mergeImages(current = [], incoming = [], limit = 8) {
    if (typeof uploadFiles?.mergeImageFiles === "function") return uploadFiles.mergeImageFiles(current, incoming, limit);
    const files = [...current];
    const seen = new Set(files.map(fileIdentity));
    let duplicateCount = 0;
    let overflowCount = 0;
    for (const file of incoming) {
      const identity = fileIdentity(file);
      if (seen.has(identity)) {
        duplicateCount += 1;
        continue;
      }
      if (files.length >= limit) {
        overflowCount += 1;
        continue;
      }
      seen.add(identity);
      files.push(file);
    }
    return { files, duplicateCount, overflowCount };
  }

  function assertImageField(field) {
    const config = IMAGE_FIELDS[field];
    if (!config) throw new Error("图片字段无效");
    return config;
  }

  function createSuiteStudioState() {
    const tasks = new Map();

    function readTask(taskId) {
      const task = tasks.get(taskId);
      if (!task) return null;
      return {
        ...task,
        productImages: [...task.productImages],
        referenceImages: [...task.referenceImages]
      };
    }

    function createTask(taskId) {
      if (!taskId || tasks.has(taskId)) throw new Error("套图任务 ID 必须唯一");
      const task = {
        id: taskId,
        mode: null,
        currentStep: 0,
        totalSteps: 0,
        productImages: [],
        referenceImages: [],
        prompt: ""
      };
      tasks.set(taskId, task);
      return readTask(taskId);
    }

    function selectMode(taskId, mode) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      if (task.mode) throw new Error("当前套图任务的模式已锁定，无法更改");
      if (!MODE_STEPS[mode]) throw new Error("套图模式无效");
      task.mode = mode;
      task.currentStep = 1;
      task.totalSteps = MODE_STEPS[mode].length;
      return readTask(taskId);
    }

    function blockingReason(task) {
      if (!task?.mode) return "请先选择套图模式";
      if (task.currentStep !== 1) return null;
      if (!task.productImages.length) return "请先添加至少 1 张产品图";
      if (!task.prompt.trim()) return "请先填写补充提示词";
      return null;
    }

    function isBasicInfoReady(task) {
      return Boolean(task?.productImages?.length) && Boolean(task.prompt.trim());
    }

    function addImages(taskId, field, incoming) {
      const config = assertImageField(field);
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      const before = task[config.stateKey].length;
      const merged = mergeImages(task[config.stateKey], imageFiles(incoming), config.limit);
      task[config.stateKey] = merged.files;
      return {
        addedCount: merged.files.length - before,
        duplicateCount: merged.duplicateCount,
        overflowCount: merged.overflowCount
      };
    }

    function removeImage(taskId, field, identity) {
      const config = assertImageField(field);
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      const removed = task[config.stateKey].filter((file) => fileIdentity(file) === identity);
      task[config.stateKey] = task[config.stateKey].filter((file) => fileIdentity(file) !== identity);
      return removed;
    }

    function setPrompt(taskId, value) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("套图任务不存在");
      task.prompt = String(value ?? "").slice(0, PROMPT_LIMIT);
      return task.prompt;
    }

    function nextStep(taskId) {
      const task = tasks.get(taskId);
      const blocked = blockingReason(task);
      if (blocked) throw new Error(blocked);
      task.currentStep = Math.min(task.totalSteps, task.currentStep + 1);
      return readTask(taskId);
    }

    function previousStep(taskId) {
      const task = tasks.get(taskId);
      if (!task?.mode) throw new Error("请先选择套图模式");
      task.currentStep = Math.max(1, task.currentStep - 1);
      return readTask(taskId);
    }

    return {
      addImages,
      blockingReason,
      createTask,
      isBasicInfoReady,
      nextStep,
      previousStep,
      readTask,
      removeImage,
      selectMode,
      setPrompt
    };
  }

  function mount({ root, taskId = `suite-${Date.now()}` } = {}) {
    if (!root) throw new Error("套图工作区挂载节点不存在");
    const state = createSuiteStudioState();
    const taskIds = [];
    const previewUrls = new Map();
    const noteTimers = new Map();
    let activeTaskId = taskId;
    let activeImageField = IMAGE_FIELD_KEYS[0];
    // The paste window behaves like an input: clicking inside focuses it, and Ctrl+V lands there.
    let focusedImageField = null;
    let taskSequence = 0;
    let dragDepth = 0;

    function addTask(id = `suite-${Date.now()}-${++taskSequence}`) {
      state.createTask(id);
      taskIds.unshift(id);
      activeTaskId = id;
      activeImageField = IMAGE_FIELD_KEYS[0];
      render();
      return id;
    }

    function taskTitle(id) {
      return `套图 ${taskIds.indexOf(id) + 1}`;
    }

    function previewUrlFor(file) {
      const identity = fileIdentity(file);
      let url = previewUrls.get(identity);
      if (!url) {
        url = globalThis.URL?.createObjectURL?.(file) || "";
        previewUrls.set(identity, url);
      }
      return url;
    }

    function revokePreview(file) {
      const identity = fileIdentity(file);
      const url = previewUrls.get(identity);
      if (url) globalThis.URL?.revokeObjectURL?.(url);
      previewUrls.delete(identity);
    }

    function renderTaskRail() {
      return `<aside class="suite-studio-task-rail" aria-label="新套图任务">
        <button type="button" class="suite-studio-task-peek" aria-label="展开套图任务侧栏"><span>›</span></button>
        <header><span>SUITE TASKS</span><strong>套图任务</strong><small>任务之间完全隔离，可并行推进</small></header>
        <button type="button" class="suite-studio-new-task" data-suite-new-task>＋ 新建套图</button>
        <div class="suite-studio-task-list">${taskIds.map((id) => {
          const task = state.readTask(id);
          const active = id === activeTaskId;
          const status = task.mode
            ? `${task.mode === "single" ? "单色号" : "多色号"} · 第 ${task.currentStep}/${task.totalSteps} 步${task.currentStep === 1 && !state.isBasicInfoReady(task) ? " · 待补基础资料" : ""}`
            : "待选择模式";
          return `<button type="button" class="suite-studio-task${active ? " is-active" : ""}" data-suite-task="${id}"${active ? ' aria-current="true"' : ""}><i></i><span><strong>${taskTitle(id)}</strong><small>${status}</small></span></button>`;
        }).join("")}</div>
      </aside>`;
    }

    function renderModePicker() {
      return `<section class="suite-studio-mode-panel" data-suite-mode-picker>
        <div class="suite-studio-kicker">NEW SUITE WORKFLOW</div>
        <h2>这组套图包含几个色号？</h2>
        <p>模式决定后续生成链路。确认后将永久锁定在当前任务中，无法返回修改。</p>
        <div class="suite-studio-mode-grid">
          <article class="suite-studio-mode-card">
            <span class="suite-studio-mode-index">01</span><div class="suite-studio-mode-icon" aria-hidden="true">◉</div>
            <h3>单色号模式</h3><p>围绕一个色号完成一整套视觉内容，共 3 个步骤。</p>
            <ol><li>基础资料</li><li>视觉策划</li><li>生成与交付</li></ol>
            <button type="button" data-suite-mode="single" aria-label="选择单色号模式">选择单色号模式 <span>→</span></button>
          </article>
          <article class="suite-studio-mode-card is-multi">
            <span class="suite-studio-mode-index">02</span><div class="suite-studio-mode-icon" aria-hidden="true"><i></i><i></i><i></i></div>
            <h3>多色号模式</h3><p>先统一规划多个色号，再进入套图策划，共 4 个步骤。</p>
            <ol><li>基础资料</li><li>色号编排</li><li>视觉策划</li><li>生成与交付</li></ol>
            <button type="button" data-suite-mode="multi" aria-label="选择多色号模式">选择多色号模式 <span>→</span></button>
          </article>
        </div>
        <div class="suite-studio-warning"><b>!</b><span><strong>选择后不可更改</strong>每个任务独立锁定模式，新建其他任务不会影响当前任务。</span></div>
      </section>`;
    }

    function renderImageZone(task, field) {
      const config = IMAGE_FIELDS[field];
      const files = task[config.stateKey];
      if (!files.length) {
        return `<div class="suite-studio-dropzone-empty">
          <i aria-hidden="true"></i>
          <span class="suite-studio-dropzone-copy">
            <strong class="suite-studio-copy-idle">${config.emptyTitle}</strong>
            <strong class="suite-studio-copy-focused">按 Ctrl+V 粘贴到${config.label}</strong>
          </span>
          <button type="button" class="suite-studio-dropzone-cta" data-suite-image-add="${field}">${config.action}</button>
        </div>`;
      }
      const thumbs = files.map((file, index) => `<figure class="suite-studio-thumb" data-suite-image-thumb="${field}">
          <img src="${previewUrlFor(file)}" alt="${config.label} ${config.prefix}${index + 1}">
          <span>${config.prefix}${index + 1}</span>
          <button type="button" data-suite-image-remove="${field}" data-suite-image-identity="${escapeHtml(fileIdentity(file))}" aria-label="移除${config.label}${config.prefix}${index + 1}（${escapeHtml(file.name || "未命名")}）">×</button>
        </figure>`).join("");
      const addTile = files.length < config.limit
        ? `<button type="button" class="suite-studio-thumb-add" data-suite-image-add="${field}"><span aria-hidden="true">＋</span><small>添加</small></button>`
        : "";
      return `<div class="suite-studio-thumbs">${thumbs}${addTile}</div>`;
    }

    function imageHintCopy(config, count, focused) {
      if (focused) return `已聚焦${config.label}：直接按 Ctrl+V 粘贴，或拖入图片。`;
      return count ? config.hintReady(count) : config.hintEmpty;
    }

    function renderImageField(task, field) {
      const config = IMAGE_FIELDS[field];
      const files = task[config.stateKey];
      return `<div class="suite-studio-field" data-suite-image-field="${field}">
          <div class="suite-studio-field-head">
            <h3>${config.label} <b class="suite-studio-badge${config.required ? " is-required" : ""}">${config.required ? "必填" : "选填"}</b></h3>
            <span class="suite-studio-field-count" data-suite-image-count="${field}">已添加 ${files.length} / ${config.limit} 张</span>
          </div>
          <div class="suite-studio-dropzone" data-suite-image-zone="${field}" tabindex="0" role="group" aria-label="${config.label}粘贴区域，点进框内后按 Ctrl+V 粘贴">
            <div class="suite-studio-dropzone-inner" data-suite-image-inner="${field}">${renderImageZone(task, field)}</div>
          </div>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint${files.length ? " is-ready" : ""}" data-suite-image-hint="${field}">${imageHintCopy(config, files.length, false)}</p>
            <span class="suite-studio-field-note" data-suite-image-note="${field}" role="status" aria-live="polite"></span>
          </div>
          <input type="file" accept="image/*" multiple hidden data-suite-image-input="${field}">
        </div>`;
    }

    function promptHintCopy(task) {
      return task.prompt.trim()
        ? "已填写，可以进入下一步。"
        : "必填。写出你认为需要补充给 AI 的信息，留空无法进入下一步。";
    }

    function renderPromptField(task) {
      return `<div class="suite-studio-field">
          <div class="suite-studio-field-head">
            <h3>补充提示词 <b class="suite-studio-badge is-required">必填</b></h3>
            <span class="suite-studio-field-count" data-suite-prompt-count>${task.prompt.length} / ${PROMPT_LIMIT}</span>
          </div>
          <textarea class="suite-studio-prompt" data-suite-prompt aria-label="补充提示词" rows="${PROMPT_ROWS}" maxlength="${PROMPT_LIMIT}" placeholder="${escapeHtml(PROMPT_PLACEHOLDER)}">${escapeHtml(task.prompt)}</textarea>
          <div class="suite-studio-field-foot">
            <p class="suite-studio-field-hint${task.prompt.trim() ? " is-ready" : ""}" data-suite-prompt-hint>${promptHintCopy(task)}</p>
          </div>
        </div>`;
    }

    function renderBasicInfo(task) {
      return `<div class="suite-studio-basic-grid">
          <div class="suite-studio-basic-column" data-suite-basic-column="media">
            ${IMAGE_FIELD_KEYS.map((field) => renderImageField(task, field)).join("")}
          </div>
          <div class="suite-studio-basic-column" data-suite-basic-column="prompt">
            ${renderPromptField(task)}
          </div>
        </div>`;
    }

    function renderStageBody(task) {
      if (task.currentStep === 1) return renderBasicInfo(task);
      const stepName = MODE_STEPS[task.mode][task.currentStep - 1];
      return `<div class="suite-studio-placeholder"><i></i><span><strong>${stepName}区域</strong><small>本阶段先完成链路 UI，具体表单与生成能力将在后续接入。</small></span></div>`;
    }

    function renderWorkflow(task) {
      const labels = MODE_STEPS[task.mode];
      const stepName = labels[task.currentStep - 1];
      const firstStep = task.currentStep === 1;
      const lastStep = task.currentStep === task.totalSteps;
      const blocked = firstStep && !state.isBasicInfoReady(task);
      return `<section class="suite-studio-workflow">
        <button type="button" class="suite-studio-back" data-suite-back${firstStep ? " disabled" : ""} aria-label="返回上一步"><span aria-hidden="true">←</span>返回上一步</button>
        <div class="suite-studio-mode-lock" data-suite-mode-lock><span>${task.mode === "single" ? "单色号模式" : "多色号模式"}</span><b>模式已锁定</b></div>
        <nav class="suite-studio-stepper" aria-label="套图制作进度">${labels.map((label, index) => {
          const step = index + 1;
          return `<div class="suite-studio-step${step === task.currentStep ? " is-current" : ""}${step < task.currentStep ? " is-complete" : ""}" data-suite-step="${step}"${step === task.currentStep ? ' aria-current="step"' : ""}><span>${step < task.currentStep ? "✓" : step}</span><small>${label}</small></div>`;
        }).join("")}</nav>
        <div class="suite-studio-stage-card${firstStep ? " is-basic-info" : ""}">
          <span>STEP ${String(task.currentStep).padStart(2, "0")}</span>
          <h2>${stepName}</h2>
          <p>${firstStep ? "先把产品图放进来（图片不需要分类），有参考图也可以一起放；再写上你希望 AI 知道的信息。" : `正在推进“${stepName}”，当前任务状态不会影响其他套图。`}</p>
          ${renderStageBody(task)}
          <button type="button" class="suite-studio-next" data-suite-next${lastStep || blocked ? " disabled" : ""}>${lastStep ? "已到最后一步" : "保存并进入下一步"} <span>→</span></button>
        </div>
      </section>`;
    }

    function render() {
      const task = state.readTask(activeTaskId);
      focusedImageField = null;
      root.innerHTML = `<div class="suite-studio-shell">${renderTaskRail()}<main class="suite-studio-main">${task.mode ? renderWorkflow(task) : renderModePicker()}</main></div>`;
      const outerMain = root.closest(".main");
      if (outerMain) outerMain.scrollTop = 0;
      const stageScroller = root.querySelector(".suite-studio-main");
      if (stageScroller) stageScroller.scrollTop = 0;
    }

    function isBasicInfoStage() {
      const task = state.readTask(activeTaskId);
      return Boolean(task?.mode) && task.currentStep === 1;
    }

    function syncNextButton(task) {
      const next = root.querySelector("[data-suite-next]");
      if (!next) return;
      const lastStep = task.currentStep === task.totalSteps;
      next.disabled = lastStep || !state.isBasicInfoReady(task);
    }

    function renderRailStatus() {
      const list = root.querySelector(".suite-studio-task-list");
      if (!list) return;
      const task = state.readTask(activeTaskId);
      const active = list.querySelector(`[data-suite-task="${activeTaskId}"] small`);
      if (!task || !active) return;
      active.textContent = `${task.mode === "single" ? "单色号" : "多色号"} · 第 ${task.currentStep}/${task.totalSteps} 步${task.currentStep === 1 && !state.isBasicInfoReady(task) ? " · 待补基础资料" : ""}`;
    }

    function syncBasicInfo() {
      if (!isBasicInfoStage()) return;
      const task = state.readTask(activeTaskId);
      IMAGE_FIELD_KEYS.forEach((field) => {
        const config = IMAGE_FIELDS[field];
        const files = task[config.stateKey];
        const inner = root.querySelector(`[data-suite-image-inner="${field}"]`);
        const count = root.querySelector(`[data-suite-image-count="${field}"]`);
        const hint = root.querySelector(`[data-suite-image-hint="${field}"]`);
        if (inner) inner.innerHTML = renderImageZone(task, field);
        if (count) count.textContent = `已添加 ${files.length} / ${config.limit} 张`;
        if (hint) {
          hint.textContent = imageHintCopy(config, files.length, focusedImageField === field);
          hint.classList.toggle("is-ready", Boolean(files.length));
        }
      });
      const promptHint = root.querySelector("[data-suite-prompt-hint]");
      if (promptHint) {
        promptHint.textContent = promptHintCopy(task);
        promptHint.classList.toggle("is-ready", Boolean(task.prompt.trim()));
      }
      syncNextButton(task);
      renderRailStatus();
    }

    function syncFieldHint(field) {
      const task = state.readTask(activeTaskId);
      if (!task) return;
      const config = IMAGE_FIELDS[field];
      const hint = root.querySelector(`[data-suite-image-hint="${field}"]`);
      if (!config || !hint) return;
      const count = task[config.stateKey].length;
      hint.textContent = imageHintCopy(config, count, focusedImageField === field);
      hint.classList.toggle("is-ready", Boolean(count));
    }

    function setFieldNote(field, message) {
      const note = root.querySelector(`[data-suite-image-note="${field}"]`);
      if (!note) return;
      const pending = noteTimers.get(field);
      if (pending) clearTimeout(pending);
      note.textContent = message;
      noteTimers.set(field, setTimeout(() => {
        noteTimers.delete(field);
        const current = root.querySelector(`[data-suite-image-note="${field}"]`);
        if (current) current.textContent = "";
      }, 3000));
    }

    function openFilePicker(field) {
      const input = root.querySelector(`[data-suite-image-input="${field}"]`);
      if (input) input.click();
    }

    function addImages(incoming, field = activeImageField) {
      if (!isBasicInfoStage()) return;
      const config = IMAGE_FIELDS[field];
      if (!config) return;
      const files = imageFiles(incoming);
      if (!files.length) return;
      activeImageField = field;
      const result = state.addImages(activeTaskId, field, files);
      syncBasicInfo();
      if (result.duplicateCount) {
        setFieldNote(field, `已跳过 ${result.duplicateCount} 张重复图片`);
        return;
      }
      if (result.overflowCount) setFieldNote(field, `${config.label}最多 ${config.limit} 张，超出部分未加入`);
    }

    function isViewActive() {
      const view = root.closest(".view");
      if (!view) return true;
      return view.classList.contains("active");
    }

    function onDocumentPaste(event) {
      if (!isViewActive() || !isBasicInfoStage()) return;
      const files = imageFiles(event.clipboardData?.files || []);
      if (!files.length) return;
      const hasText = Boolean(event.clipboardData?.getData?.("text/plain"));
      const inPrompt = Boolean(event.target?.closest?.("[data-suite-prompt]"));
      if (!(inPrompt && hasText)) event.preventDefault();
      const field = focusedImageField || activeImageField;
      addImages(files, field);
      setFieldNote(field, `${files.length} 张图片已加入${IMAGE_FIELDS[field].label}`);
    }

    document.addEventListener("paste", onDocumentPaste);

    root.addEventListener("click", (event) => {
      const newTask = event.target.closest("[data-suite-new-task]");
      if (newTask) return void addTask();
      const taskButton = event.target.closest("[data-suite-task]");
      if (taskButton) {
        activeTaskId = taskButton.dataset.suiteTask;
        activeImageField = IMAGE_FIELD_KEYS[0];
        render();
        return;
      }
      const modeButton = event.target.closest("[data-suite-mode]");
      if (modeButton) {
        state.selectMode(activeTaskId, modeButton.dataset.suiteMode);
        render();
        return;
      }
      const removeButton = event.target.closest("[data-suite-image-remove]");
      if (removeButton) {
        const field = removeButton.dataset.suiteImageRemove;
        const removed = state.removeImage(activeTaskId, field, removeButton.dataset.suiteImageIdentity);
        removed.forEach(revokePreview);
        const config = IMAGE_FIELDS[field];
        if (config.required && state.readTask(activeTaskId)[config.stateKey].length === 0) {
          setFieldNote(field, `${config.label}为必填项，至少保留 1 张`);
        }
        syncBasicInfo();
        return;
      }
      const addButton = event.target.closest("[data-suite-image-add]");
      if (addButton) {
        activeImageField = addButton.dataset.suiteImageAdd;
        openFilePicker(activeImageField);
        return;
      }
      // Clicking anywhere else inside the frame only focuses it — like an input, paste is next.
      if (event.target.closest("[data-suite-image-zone]")) return;
      if (event.target.closest("[data-suite-back]")) {
        state.previousStep(activeTaskId);
        render();
        return;
      }
      if (event.target.closest("[data-suite-next]")) {
        state.nextStep(activeTaskId);
        render();
      }
    });

    root.addEventListener("focusin", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      const field = zone.dataset.suiteImageZone;
      if (focusedImageField === field) return;
      const previous = focusedImageField;
      focusedImageField = field;
      activeImageField = field;
      zone.classList.add("is-focused");
      if (previous) {
        const previousZone = root.querySelector(`[data-suite-image-zone="${previous}"]`);
        if (previousZone) previousZone.classList.remove("is-focused");
        syncFieldHint(previous);
      }
      syncFieldHint(field);
    });

    root.addEventListener("focusout", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      const field = zone.dataset.suiteImageZone;
      const next = event.relatedTarget;
      if (next && zone.contains(next)) return;
      zone.classList.remove("is-focused");
      if (focusedImageField === field) focusedImageField = null;
      syncFieldHint(field);
    });

    root.addEventListener("input", (event) => {
      const prompt = event.target.closest?.("[data-suite-prompt]");
      if (!prompt) return;
      const value = state.setPrompt(activeTaskId, prompt.value);
      if (prompt.value !== value) prompt.value = value;
      const count = root.querySelector("[data-suite-prompt-count]");
      if (count) count.textContent = `${value.length} / ${PROMPT_LIMIT}`;
      const task = state.readTask(activeTaskId);
      if (!task) return;
      const hint = root.querySelector("[data-suite-prompt-hint]");
      if (hint) {
        hint.textContent = promptHintCopy(task);
        hint.classList.toggle("is-ready", Boolean(task.prompt.trim()));
      }
      syncNextButton(task);
      renderRailStatus();
    });

    root.addEventListener("change", (event) => {
      const input = event.target.closest?.("[data-suite-image-input]");
      if (!input) return;
      addImages(input.files || [], input.dataset.suiteImageInput);
      input.value = "";
    });

    root.addEventListener("dragover", (event) => {
      if (!event.target.closest?.("[data-suite-image-zone]")) return;
      event.preventDefault();
    });

    root.addEventListener("dragenter", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      event.preventDefault();
      dragDepth += 1;
      activeImageField = zone.dataset.suiteImageZone;
      zone.classList.add("is-dragging");
    });

    root.addEventListener("dragleave", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) zone.classList.remove("is-dragging");
    });

    root.addEventListener("drop", (event) => {
      const zone = event.target.closest?.("[data-suite-image-zone]");
      if (!zone) return;
      event.preventDefault();
      dragDepth = 0;
      zone.classList.remove("is-dragging");
      const field = zone.dataset.suiteImageZone;
      const files = imageFiles(event.dataTransfer?.files || []);
      if (!files.length) return;
      addImages(files, field);
      setFieldNote(field, `${files.length} 张图片已加入${IMAGE_FIELDS[field].label}`);
    });

    state.createTask(taskId);
    taskIds.push(taskId);
    render();
    return {
      addImages: (field, files) => state.addImages(taskId, field, files),
      destroy() {
        document.removeEventListener("paste", onDocumentPaste);
        noteTimers.forEach((timer) => clearTimeout(timer));
        noteTimers.clear();
        previewUrls.forEach((url) => globalThis.URL?.revokeObjectURL?.(url));
        previewUrls.clear();
      },
      isBasicInfoReady: state.isBasicInfoReady,
      previousStep: state.previousStep,
      readTask: state.readTask,
      removeImage: (field, identity) => state.removeImage(taskId, field, identity),
      selectMode: state.selectMode,
      setPrompt: state.setPrompt
    };
  }

  return { IMAGE_FIELDS, IMAGE_LIMITS, PROMPT_LIMIT, PROMPT_ROWS, createSuiteStudioState, mount };
}));
