const views = {
  request: {
    el: document.querySelector("#requestView"),
    eyebrow: "制作方式",
    title: "选择制作方式"
  },
  suite: {
    el: document.querySelector("#suiteView"),
    eyebrow: "套图画布",
    title: "AI 生成套图"
  },
  single: {
    el: document.querySelector("#singleView"),
    eyebrow: "单张制作",
    title: "手工 AI 单张制作"
  },
  history: {
    el: document.querySelector("#historyView"),
    eyebrow: "生成历史",
    title: "生成历史"
  },
  result: {
    el: document.querySelector("#resultView"),
    eyebrow: "方案结果",
    title: "智能分流结果"
  },
  workspace: {
    el: document.querySelector("#workspaceView"),
    eyebrow: "美工工作台",
    title: "美工工作台"
  },
  review: {
    el: document.querySelector("#reviewView"),
    eyebrow: "审核返修",
    title: "审核与返修"
  }
};

let selectedLayout = "reference";
let hasReferenceFile = false;
let currentResult = null;
let currentData = null;
let currentPromptTab = "model";
let selectedSuiteImage = null;
let suiteGenerated = false;
let suiteSaved = false;
let singleGenerated = false;
let selectedSingleTargets = new Set();
let currentHistoryFilter = "all";
let singleReferenceObjectUrl = null;
let singleReferenceThumbUrls = [];
const uploadPreviewUrls = new Map();

const HISTORY_STORAGE_KEY = "frame-generation-history-v1";
const THEME_STORAGE_KEY = "frame-color-theme-v1";
const COLOR_THEMES = ["night", "day", "focus"];
const COLOR_THEME_LABELS = {
  night: "夜间",
  day: "白天",
  focus: "玫红"
};

const themeSwitch = document.querySelector("#themeSwitch");
const themeSwitchLabel = document.querySelector("#themeSwitchLabel");
const appShell = document.querySelector(".app-shell");
const sidebarToggle = document.querySelector("#sidebarToggle");

function getSavedTheme() {
  try {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    return COLOR_THEMES.includes(savedTheme) ? savedTheme : "night";
  } catch {
    return "night";
  }
}

function setColorTheme(theme, shouldPersist = true) {
  const nextTheme = COLOR_THEMES.includes(theme) ? theme : "night";
  if (nextTheme === "night") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", nextTheme);
  }
  if (themeSwitch) {
    themeSwitch.setAttribute("aria-pressed", String(nextTheme !== "night"));
    themeSwitch.title = `当前颜色模式：${COLOR_THEME_LABELS[nextTheme]}`;
  }
  if (themeSwitchLabel) {
    themeSwitchLabel.textContent = COLOR_THEME_LABELS[nextTheme];
  }
  if (shouldPersist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // Theme still changes for the current page if localStorage is unavailable.
    }
  }
}

setColorTheme(getSavedTheme(), false);

if (themeSwitch) {
  themeSwitch.addEventListener("click", () => {
    const currentTheme = document.documentElement.dataset.theme || "night";
    const currentIndex = COLOR_THEMES.indexOf(currentTheme);
    setColorTheme(COLOR_THEMES[(currentIndex + 1) % COLOR_THEMES.length]);
  });
}

if (sidebarToggle) {
  sidebarToggle.addEventListener("click", () => {
    const isCollapsed = appShell.classList.toggle("sidebar-collapsed");
    sidebarToggle.setAttribute("aria-expanded", String(!isCollapsed));
  });
}

const workflowDefinitions = {
  method1: {
    number: "01",
    name: "AI 一键生成套图",
    reason: "需求没有明确排版和精细卡位要求，适合先由 AI 批量生成，再由美工筛选和小改。",
    confidence: "95%",
    time: "50–90 分钟",
    risk: "较低",
    human: "轻度",
    steps: [
      ["整理商品信息", "确认产品、卖点、人群和投放平台"],
      ["处理白底产品图", "清理瑕疵并保持包装信息真实"],
      ["生成风格方案", "根据平台和人群确定视觉方向"],
      ["批量生成套图", "使用统一提示词生成多个候选版本"],
      ["美工筛选小改", "选择可用结果并调整细节"],
      ["提交运营审核", "保存版本并收集反馈"]
    ]
  },
  method2: {
    number: "02",
    name: "手工 AI 单张制作",
    reason: "有参考图或大致排版方向，但不要求完全卡位，适合 AI 生成局部素材后由美工合成。",
    confidence: "92%",
    time: "1–2 小时",
    risk: "中等",
    human: "必要",
    steps: [
      ["拆分单张任务", "按主图、卖点图拆解制作目标"],
      ["处理真实产品图", "保留原始产品、Logo、颜色和文字"],
      ["分析参考方向", "提取构图、光影与风格特征"],
      ["生成辅助素材", "AI 负责背景、模特或局部元素"],
      ["美工合成调整", "人工完成排版并修正细节"],
      ["一致性检查", "核对产品、文字与平台规范"]
    ]
  },
  method3: {
    number: "03",
    name: "精确需求制作 + AI 辅助",
    reason: "需求包含精确排版或产品角度约束，应由美工主导，AI 仅用于背景、模特和局部素材辅助。",
    confidence: "97%",
    time: "3–8 小时",
    risk: "较高",
    human: "主导",
    steps: [
      ["确认完整需求", "锁定版式、文案、模特与产品角度"],
      ["制定拍摄清单", "补齐指定角度和比例的产品素材"],
      ["建立精确版式", "按要求确定文字与产品位置"],
      ["AI 辅助素材", "仅生成背景、模特和局部效果"],
      ["人工精修合成", "美工主导审美与产品真实性"],
      ["逐项审核交付", "检查细节、版本和上线表现"]
    ]
  }
};

function showView(name) {
  document.body.dataset.view = name;
  Object.entries(views).forEach(([key, view]) => {
    view.el.classList.toggle("active", key === name);
  });
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === name);
  });
  document.querySelector("#pageEyebrow").textContent = views[name].eyebrow;
  document.querySelector("#pageTitle").textContent = views[name].title;
  document.querySelector(".main").classList.toggle("canvas-mode", name === "suite" || name === "single");
  if (name === "history") renderHistory();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => showView(item.dataset.view));
});

document.querySelectorAll("[data-back]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.back));
});

document.querySelectorAll("[data-view-target]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.viewTarget));
});

document.querySelectorAll("[data-method]").forEach((button) => {
  button.addEventListener("click", () => {
    const method = button.dataset.method;
    const notice = document.querySelector("#methodNotice");
    if (method === "suite" || method === "single") {
      notice.classList.remove("show");
      showView(method);
      return;
    }
    notice.textContent = "方式三“精确需求 + AI 辅助”将在下一阶段开发。";
    notice.classList.add("show");
  });
});

document.querySelectorAll(".choice").forEach((button) => {
  button.addEventListener("click", () => button.classList.toggle("active"));
});

document.querySelectorAll("#layoutLevel button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("#layoutLevel button").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    selectedLayout = button.dataset.value;
  });
});

document.querySelector("#referenceFile").addEventListener("change", (event) => {
  const file = event.target.files[0];
  hasReferenceFile = Boolean(file);
  if (file) {
    document.querySelector("#uploadTitle").textContent = file.name;
    document.querySelector("#uploadHint").textContent = "参考资料已选择，本演示不会上传文件";
    document.querySelector("#uploadBox").style.borderColor = "#7bb6a6";
  }
  renderUploadPreview(event.target, document.querySelector("#uploadBox"), file ? [file] : [], { single: true });
});

function clearUploadPreview(input) {
  const previousUrls = uploadPreviewUrls.get(input) || [];
  previousUrls.forEach((url) => URL.revokeObjectURL(url));
  uploadPreviewUrls.set(input, []);
}

function renderUploadPreview(input, zone, files, options = {}) {
  if (!zone) return;
  clearUploadPreview(input);
  let preview = zone.querySelector(".upload-preview-grid");
  if (!preview) {
    preview = document.createElement("div");
    preview.className = "upload-preview-grid";
    zone.append(preview);
  }

  const visibleFiles = options.single ? files.slice(0, 1) : files.slice(0, 8);
  zone.classList.toggle("has-upload-preview", visibleFiles.length > 0);
  preview.innerHTML = "";

  visibleFiles.forEach((file) => {
    const url = URL.createObjectURL(file);
    uploadPreviewUrls.get(input).push(url);
    const item = document.createElement("span");
    item.className = "upload-preview-thumb";
    const image = document.createElement("img");
    image.src = url;
    image.alt = file.name || "upload preview";
    const name = document.createElement("em");
    name.textContent = file.name || "image";
    item.append(image, name);
    preview.append(item);
  });

  if (visibleFiles.length) {
    const add = document.createElement("span");
    add.className = "upload-add-thumb";
    add.textContent = "+";
    preview.append(add);
  }
}

function updateSuiteUpload(inputId, labelId, emptyText) {
  const input = document.querySelector(inputId);
  const label = document.querySelector(labelId);
  input.addEventListener("change", () => {
    const files = [...input.files];
    label.textContent = files.length
      ? `${files.length} 个文件 · ${files.map((file) => file.name).join("、")}`
      : emptyText;
    renderUploadPreview(input, input.closest(".mini-upload"), files);
  });
}

updateSuiteUpload("#suiteProductFile", "#productFileLabel", "白底图、细节图、不同角度");
updateSuiteUpload("#suiteReferenceFile", "#referenceFileLabel", "参考图、排版或品牌规范");
updateSuiteUpload("#singleProductFile", "#singleProductFileLabel", "建议使用已完成 AI 修图的产品图");

document.querySelector("#singleReferenceFile").addEventListener("change", (event) => {
  const preview = document.querySelector("#singleReferencePreview");
  const image = document.querySelector("#singleReferenceImage");
  let thumbStack = preview.querySelector(".reference-thumb-stack");
  if (!thumbStack) {
    thumbStack = document.createElement("div");
    thumbStack.className = "reference-thumb-stack";
    preview.append(thumbStack);
  }
  singleReferenceThumbUrls.forEach((url) => URL.revokeObjectURL(url));
  singleReferenceThumbUrls = [];
  thumbStack.innerHTML = "";
  const files = [...event.target.files];
  preview.classList.toggle("has-file", files.length > 0);
  if (files.length) {
    if (singleReferenceObjectUrl) URL.revokeObjectURL(singleReferenceObjectUrl);
    singleReferenceObjectUrl = URL.createObjectURL(files[0]);
    image.src = singleReferenceObjectUrl;
    image.hidden = false;
    const thumbUrl = URL.createObjectURL(files[0]);
    singleReferenceThumbUrls.push(thumbUrl);
    const thumb = document.createElement("img");
    thumb.src = thumbUrl;
    thumb.alt = "Reference";
    thumbStack.append(thumb);
    const addHint = document.createElement("span");
    addHint.className = "reference-add-hint";
    addHint.textContent = "+";
    thumbStack.append(addHint);
    preview.querySelector("span").textContent = "✓";
    preview.querySelector("strong").textContent = "参考图已载入";
    preview.querySelector("small").textContent = files.length > 1
      ? `${files.length} 张参考图 · ${files[0].name}`
      : files[0].name;
    preview.querySelector("small").textContent = files[0].name;
  } else {
    if (singleReferenceObjectUrl) URL.revokeObjectURL(singleReferenceObjectUrl);
    singleReferenceObjectUrl = null;
    singleReferenceThumbUrls.forEach((url) => URL.revokeObjectURL(url));
    singleReferenceThumbUrls = [];
    thumbStack.innerHTML = "";
    image.removeAttribute("src");
    image.hidden = true;
    preview.querySelector("span").textContent = "↥";
    preview.querySelector("strong").textContent = "点击上传参考图";
    preview.querySelector("small").textContent = "支持排版图、风格图和品牌参考";
  }
});

let fallbackHistory = [];

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function loadHistoryRecords() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return fallbackHistory;
  }
}

function persistHistoryRecords(records) {
  fallbackHistory = records;
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // File previews or privacy settings may block localStorage; session memory remains available.
  }
}

function addHistoryRecords(entries) {
  const existing = loadHistoryRecords();
  const normalized = entries.map((entry, index) => ({
    id: `${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`,
    createdAt: new Date().toISOString(),
    ...entry
  }));
  persistHistoryRecords([...normalized, ...existing].slice(0, 120));
  if (views.history.el.classList.contains("active")) renderHistory();
}

function deleteHistoryRecord(id) {
  const nextRecords = loadHistoryRecords().filter((record) => record.id !== id);
  persistHistoryRecords(nextRecords);
  renderHistory();
}

function historyLabel(mode) {
  if (mode === "suite") return "AI 套图";
  if (mode === "single") return "单张制作";
  return "修改版本";
}

function renderHistory() {
  const allRecords = loadHistoryRecords();
  const records = currentHistoryFilter === "all"
    ? allRecords
    : allRecords.filter((record) => record.mode === currentHistoryFilter);
  const grid = document.querySelector("#historyGrid");
  const empty = document.querySelector("#historyEmpty");
  const allowedArtClasses = new Set([
    "artboard-a", "artboard-b", "artboard-c",
    "artboard-d", "artboard-e", "artboard-f"
  ]);

  document.querySelector("#historyTotal").textContent = allRecords.length;
  empty.style.display = records.length ? "none" : "flex";
  grid.style.display = records.length ? "grid" : "none";
  grid.innerHTML = records.map((record) => {
    const artClass = allowedArtClasses.has(record.artClass) ? record.artClass : "artboard-a";
    const previewClass = record.previewType === "single" ? "single" : artClass;
    const openMode = record.sourceMode === "suite" || record.sourceMode === "single"
      ? record.sourceMode
      : record.mode === "suite" ? "suite" : "single";
    const date = new Date(record.createdAt).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    return `
      <article class="history-card">
        <button type="button" class="history-delete" data-delete-history="${escapeHtml(record.id)}" aria-label="Delete history record">删除</button>
        <div class="history-thumb ${previewClass}">
          <span class="history-version">${escapeHtml(record.version || "V1")}</span>
        </div>
        <div class="history-card-body">
          <div class="history-card-meta">
            <span>${historyLabel(record.mode)}</span>
            <time>${date}</time>
          </div>
          <h3>${escapeHtml(record.title || "未命名生成")}</h3>
          <p>${escapeHtml(record.prompt || "未记录 Prompt")}</p>
          <button type="button" data-open-history="${openMode}">回到对应画布 →</button>
        </div>
      </article>
    `;
  }).join("");
}

document.querySelectorAll("[data-history-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-history-filter]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentHistoryFilter = button.dataset.historyFilter;
    renderHistory();
  });
});

document.querySelector("#historyGrid").addEventListener("click", (event) => {
  const deleteButton = event.target.closest("[data-delete-history]");
  if (deleteButton) {
    deleteHistoryRecord(deleteButton.dataset.deleteHistory);
    return;
  }
  const button = event.target.closest("[data-open-history]");
  if (button) showView(button.dataset.openHistory);
});

function setSuiteFeedback(message) {
  const feedback = document.querySelector("#suiteFeedback");
  feedback.textContent = message;
  feedback.classList.add("show");
}

function resetSuiteSelection() {
  selectedSuiteImage = null;
  document.querySelectorAll(".suite-artboard").forEach((artboard) => {
    artboard.classList.remove("selected");
  });
  document.querySelector("#selectedPreview").textContent = "—";
  document.querySelector("#selectedImageLabel").textContent = "尚未选择图片";
  document.querySelector("#selectedCount").textContent = "0";
  document.querySelector("#revisionPrompt").value = "";
  document.querySelector("#revisionPrompt").disabled = true;
  document.querySelector("#applyRevision").disabled = true;
}

function generateSuite() {
  const prompt = document.querySelector("#suitePrompt").value.trim();
  const generateButton = document.querySelector("#generateSuite");
  if (!prompt) {
    setSuiteFeedback("请先输入套图创意描述，再开始生成。");
    document.querySelector("#suitePrompt").focus();
    return;
  }

  generateButton.disabled = true;
  generateButton.innerHTML = "正在生成 <b>•••</b>";
  document.querySelector("#canvasEmpty").hidden = true;
  document.querySelector("#suiteArtboards").hidden = true;
  document.querySelector("#canvasLoading").hidden = false;
  document.querySelector("#canvasStatus").textContent = "AI 生成中";
  document.querySelector("#assistantTitle").textContent = "正在生成 6 张候选图";
  document.querySelector("#assistantText").textContent = "我正在组合产品信息、平台规则与 Prompt。生成完成后可以逐张选择和修改。";
  document.querySelector("#generationSummary").hidden = true;
  document.querySelector("#assistantActions").hidden = true;
  document.querySelector("#suiteFeedback").classList.remove("show");
  resetSuiteSelection();

  window.setTimeout(() => {
    suiteGenerated = true;
    suiteSaved = false;
    document.querySelector("#canvasLoading").hidden = true;
    document.querySelector("#suiteArtboards").hidden = false;
    document.querySelector("#canvasStatus").textContent = "已生成 6 张 · 点击图片可选择";
    document.querySelector("#assistantTitle").textContent = "套图已生成";
    document.querySelector("#assistantText").textContent = "可以直接保存，或点击单张图片后输入修改要求。只有点击保存后，当前套图才会进入生成历史。";
    document.querySelector("#generationSummary").hidden = false;
    document.querySelector("#assistantActions").hidden = false;
    generateButton.disabled = false;
    generateButton.innerHTML = "重新生成 6 张 <b>✦</b>";
  }, 1050);
}

document.querySelector("#generateSuite").addEventListener("click", generateSuite);

document.querySelector("#suitePrompt").addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    generateSuite();
  }
});

document.querySelectorAll(".suite-artboard").forEach((artboard) => {
  artboard.addEventListener("click", () => {
    if (!suiteGenerated) return;
    document.querySelectorAll(".suite-artboard").forEach((item) => item.classList.remove("selected"));
    artboard.classList.add("selected");
    selectedSuiteImage = artboard;

    const index = artboard.dataset.imageIndex;
    const title = artboard.querySelector(".artboard-order").textContent;
    document.querySelector("#selectedPreview").textContent = index.padStart(2, "0");
    document.querySelector("#selectedImageLabel").textContent = `已选择 ${title}`;
    document.querySelector("#selectedCount").textContent = "1";
    document.querySelector("#revisionPrompt").disabled = false;
    document.querySelector("#applyRevision").disabled = false;
    document.querySelector("#assistantTitle").textContent = `准备修改第 ${index} 张图片`;
    document.querySelector("#assistantText").textContent = "请在下方说明背景、构图、产品大小、光影或文案位置需要如何调整。";
    document.querySelector("#suiteFeedback").classList.remove("show");
  });
});

document.querySelector("#applyRevision").addEventListener("click", () => {
  const revision = document.querySelector("#revisionPrompt").value.trim();
  const button = document.querySelector("#applyRevision");
  if (!selectedSuiteImage || !revision) {
    setSuiteFeedback("请先选择一张图片，并输入具体修改要求。");
    return;
  }

  const index = selectedSuiteImage.dataset.imageIndex;
  button.disabled = true;
  button.textContent = "正在修改选中的图片…";
  document.querySelector("#canvasStatus").textContent = `正在修改第 ${index} 张`;

  window.setTimeout(() => {
    suiteSaved = false;
    selectedSuiteImage.classList.add("revised");
    selectedSuiteImage.querySelector(".artboard-version").textContent = "V2";
    document.querySelector("#assistantTitle").textContent = `第 ${index} 张已生成 V2`;
    document.querySelector("#assistantText").textContent = `已根据“${revision}”完成单图修改。你可以继续修改这张，或选择其他图片。`;
    document.querySelector("#canvasStatus").textContent = `第 ${index} 张已更新为 V2`;
    setSuiteFeedback(`修改完成：仅更新了第 ${index} 张，其余 5 张保持不变。`);
    button.disabled = false;
    button.textContent = "继续修改选中的图片";
  }, 720);
});

document.querySelector("#approveSuite").addEventListener("click", () => {
  if (!suiteGenerated) {
    setSuiteFeedback("请先生成套图，再保存到历史。");
    return;
  }
  if (suiteSaved) {
    setSuiteFeedback("当前套图已经保存到生成历史。");
    return;
  }

  const prompt = document.querySelector("#suitePrompt").value.trim();
  const product = document.querySelector("#suiteProduct").value.trim() || "未命名产品";
  const historyEntries = [...document.querySelectorAll(".suite-artboard")].map((artboard) => {
    const artClass = [...artboard.classList].find((className) => className.startsWith("artboard-"));
    const version = artboard.querySelector(".artboard-version").textContent.trim() || "V1";
    return {
      mode: version.includes("V2") ? "revision" : "suite",
      sourceMode: "suite",
      previewType: "suite",
      artClass,
      version,
      title: `${product} · ${artboard.querySelector(".artboard-order").textContent}`,
      prompt
    };
  });

  addHistoryRecords(historyEntries);
  suiteSaved = true;
  document.querySelector("#canvasStatus").textContent = "套图已保存 · 可在历史查看";
  document.querySelector("#assistantTitle").textContent = "套图已保存";
  document.querySelector("#assistantText").textContent = "当前 6 张图片已写入生成历史。之后如果继续修改，请再次保存才会更新历史记录。";
  setSuiteFeedback("保存成功：当前套图已加入生成历史。");
});

document.querySelector("#saveSuiteDraft").addEventListener("click", () => {
  setSuiteFeedback("草稿已保存在当前页面状态中；刷新页面后会重置。");
});

function setSingleFeedback(message) {
  const feedback = document.querySelector("#singleFeedback");
  feedback.textContent = message;
  feedback.classList.add("show");
}

function generateSingle() {
  const prompt = document.querySelector("#singlePrompt").value.trim();
  const generateButton = document.querySelector("#generateSingle");
  if (!prompt) {
    setSingleFeedback("请先描述这张图的参考方向和需要 AI 辅助的部分。");
    document.querySelector("#singlePrompt").focus();
    return;
  }

  singleGenerated = false;
  selectedSingleTargets.clear();
  document.querySelector(".single-creator-shell").classList.remove("revision-open");
  document.querySelectorAll("[data-revision-target]").forEach((button) => button.classList.remove("active"));
  generateButton.disabled = true;
  generateButton.innerHTML = "正在生成 <b>•••</b>";
  document.querySelector("#singleOutputEmpty").hidden = true;
  document.querySelector("#singleGeneratedArt").hidden = true;
  document.querySelector("#singleOutputLoading").hidden = false;
  document.querySelector("#singleGeneratedArt").classList.remove("revised");
  document.querySelector("#singleVersion").textContent = "AI 生成中";
  document.querySelector("#singleCanvasStatus").textContent = "正在提取参考方向";
  document.querySelector("#singleAssistantTitle").textContent = "正在生成背景与局部素材";
  document.querySelector("#singleAssistantText").textContent = "根据参考排版、基础卖点和 AI 辅助范围构建当前单张方案。";
  document.querySelector("#singleResultMeta").hidden = true;
  document.querySelector("#singleAssistantActions").hidden = true;
  document.querySelector("#singleRevisionPrompt").value = "";
  document.querySelector("#singleRevisionPrompt").disabled = true;
  document.querySelector("#applySingleRevision").disabled = true;
  document.querySelector("#singleFeedback").classList.remove("show");

  window.setTimeout(() => {
    singleGenerated = true;
    document.querySelector("#singleOutputLoading").hidden = true;
    document.querySelector("#singleGeneratedArt").hidden = false;
    document.querySelector("#singleVersion").textContent = "V1 · 单张方案";
    document.querySelector("#singleCanvasStatus").textContent = "V1 已生成 · 等待人工检查";
    document.querySelector("#singleAssistantTitle").textContent = "单张方案已生成，哪里不合适？";
    document.querySelector("#singleAssistantText").textContent = "请检查产品真实度、排版、美观度和平台适配。若需要调整，先选择背景、排版、模特或局部效果。";
    document.querySelector(".single-creator-shell").classList.add("revision-open");
    document.querySelector("#singleResultMeta").hidden = false;
    document.querySelector("#singleAssistantActions").hidden = false;
    document.querySelector("#singleRevisionPrompt").disabled = false;
    document.querySelector("#applySingleRevision").disabled = false;
    generateButton.disabled = false;
    generateButton.innerHTML = "重新生成当前单张 <b>◇</b>";

    addHistoryRecords([{
      mode: "single",
      sourceMode: "single",
      previewType: "single",
      version: "V1",
      title: `${document.querySelector("#singleProduct").value.trim() || "未命名产品"} · ${document.querySelector("#singleImageType").value}`,
      prompt
    }]);
  }, 900);
}

document.querySelector("#generateSingle").addEventListener("click", generateSingle);

document.querySelector("#singlePrompt").addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    generateSingle();
  }
});

document.querySelectorAll("[data-revision-target]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!singleGenerated) {
      setSingleFeedback("请先生成当前单张，再选择需要修改的位置。");
      return;
    }
    const target = button.dataset.revisionTarget;
    if (selectedSingleTargets.has(target)) {
      selectedSingleTargets.delete(target);
      button.classList.remove("active");
    } else {
      selectedSingleTargets.add(target);
      button.classList.add("active");
    }
  });
});

document.querySelector("#focusSingleRevision").addEventListener("click", () => {
  document.querySelector("#singleAssistantTitle").textContent = "请选择不合适的部分";
  document.querySelector("#singleAssistantText").textContent = "先选择修改范围，再描述具体问题。修改只作用于当前图片，不影响历史版本。";
  document.querySelector("#singleRevisionPrompt").focus();
});

document.querySelector("#applySingleRevision").addEventListener("click", () => {
  const revision = document.querySelector("#singleRevisionPrompt").value.trim();
  const button = document.querySelector("#applySingleRevision");
  if (!singleGenerated) return;
  if (!selectedSingleTargets.size) {
    setSingleFeedback("请先选择修改范围：背景、排版、模特/妆效或局部效果。");
    return;
  }
  if (!revision) {
    setSingleFeedback("请说明具体哪里不合适，以及希望怎样修改。");
    document.querySelector("#singleRevisionPrompt").focus();
    return;
  }

  const targets = [...selectedSingleTargets].join("、");
  button.disabled = true;
  button.textContent = "正在修改当前图片…";
  document.querySelector("#singleCanvasStatus").textContent = `正在修改：${targets}`;

  window.setTimeout(() => {
    document.querySelector("#singleGeneratedArt").classList.add("revised");
    document.querySelector("#singleVersion").textContent = "V2 · 已定向修改";
    document.querySelector("#singleResultMeta").querySelector("b").textContent = "V2";
    document.querySelector("#singleCanvasStatus").textContent = "V2 已生成 · 保留 V1 历史";
    document.querySelector("#singleAssistantTitle").textContent = "定向修改已完成";
    document.querySelector("#singleAssistantText").textContent = `已修改${targets}：${revision}。V1 已保留，可在生成历史中查看。`;
    setSingleFeedback(`V2 已生成，仅调整${targets}，原始 V1 未被覆盖。`);
    addHistoryRecords([{
      mode: "revision",
      sourceMode: "single",
      previewType: "single",
      version: "V2",
      title: `${document.querySelector("#singleProduct").value.trim() || "未命名产品"} · ${targets}修改`,
      prompt: revision
    }]);
    button.disabled = false;
    button.textContent = "继续修改当前图片";
  }, 700);
});

document.querySelector("#approveSingle").addEventListener("click", () => {
  document.querySelector("#singleCanvasStatus").textContent = "单张已确认 · 待人工合成";
  document.querySelector("#singleAssistantTitle").textContent = "当前单张已确认";
  document.querySelector("#singleAssistantText").textContent = "正式系统中，此结果会进入人工合成与产品真实性检查，并保留完整版本记录。";
  setSingleFeedback("已确认当前单张，下一步由美工完成真实产品合成和最终检查。");
});

document.querySelector("#saveSingleDraft").addEventListener("click", () => {
  setSingleFeedback("单张草稿已保存在当前页面状态中；生成结果会进入本地历史。");
});

function collectFormData() {
  return {
    product: document.querySelector("#product").value.trim(),
    platform: document.querySelector("#platform").value,
    types: [...document.querySelectorAll(".choice.active")].map((button) => button.dataset.value),
    sellingPoint: document.querySelector("#sellingPoint").value.trim(),
    audience: document.querySelector("#audience").value.trim(),
    style: document.querySelector("#style").value,
    constraints: [...document.querySelectorAll(".check-grid input:checked")].map((item) => item.value)
  };
}

function classify(data) {
  const hasExactConstraint = data.constraints.includes("产品角度");
  if (selectedLayout === "exact" || hasExactConstraint) return workflowDefinitions.method3;
  if (selectedLayout === "reference" || hasReferenceFile) return workflowDefinitions.method2;
  return workflowDefinitions.method1;
}

function getMissingItems(data) {
  const missing = [];
  if (!hasReferenceFile) missing.push("产品白底图 / 参考图");
  if (!data.audience) missing.push("目标人群");
  if (!data.sellingPoint) missing.push("主卖点文案");
  missing.push("最终图片尺寸");
  return missing.slice(0, 3);
}

function workflowPromptInstruction(result) {
  if (result.number === "01") {
    return "生成一套风格统一但构图有变化的电商图片；先给出 3 个视觉方向，再为每种图片类型给出独立画面方案。";
  }
  if (result.number === "02") {
    return "AI 只生成背景、模特或局部辅助素材；真实产品必须由美工后期合成，不要让 AI 重绘产品主体。";
  }
  return "严格遵守参考版式、文字位置和产品角度；AI 只提供背景、模特或局部素材，最终构图和产品呈现由美工主导。";
}

function buildModelPrompt(data, result) {
  const constraints = data.constraints.length
    ? data.constraints.join("、")
    : "产品外形、颜色、Logo 与包装文字";

  return [
    "【角色】",
    `你是一名擅长 ${data.platform} 电商视觉的资深商业设计师。`,
    "",
    "【设计任务】",
    `为“${data.product}”设计${data.types.join("、")}。`,
    `核心卖点：${data.sellingPoint || "待补充"}`,
    `目标人群：${data.audience || "待补充"}`,
    `视觉方向：${data.style}`,
    "",
    "【制作策略】",
    workflowPromptInstruction(result),
    "画面应具有清晰的视觉焦点、足够的商品展示空间和可用于文案排版的留白。",
    "采用高级商业摄影质感，光影自然，材质真实，画面干净，符合电商转化目标。",
    "",
    "【产品保真约束】",
    `必须保持：${constraints}。`,
    "不得改变产品比例、包装结构、SKU 色号及真实材质。",
    "不得生成错误文字、乱码、虚假功效或不存在的产品结构。",
    "",
    "【输出要求】",
    `输出适配 ${data.platform} 的画面方案，分别说明构图、场景、光影、配色和可放置文案的位置。`,
    hasReferenceFile
      ? "已提供参考图：提取其构图和氛围，但不要复制品牌元素或直接照搬画面。"
      : "未提供参考图：先给出稳定、可执行的通用电商构图。",
    "",
    "【负面提示词】",
    "产品变形，比例错误，Logo 错误，包装文字乱码，色号偏移，低清晰度，过度磨皮，杂乱背景，不合理阴影，虚假功效，廉价塑料质感。"
  ].join("\n");
}

function buildDesignerBrief(data, result) {
  const missing = getMissingItems(data);
  return [
    "【制作结论】",
    `推荐流程：方式 ${result.number} · ${result.name}`,
    `判断原因：${result.reason}`,
    `预计耗时：${result.time}；返修风险：${result.risk}；人工参与：${result.human}。`,
    "",
    "【美工执行原则】",
    workflowPromptInstruction(result),
    `重点表达：${data.sellingPoint || "待补充"}`,
    `目标视觉：${data.style}，面向${data.audience || "待补充人群"}。`,
    "",
    "【制作步骤】",
    ...result.steps.map(([title, description], index) => `${index + 1}. ${title}：${description}`),
    "",
    "【交付前检查】",
    `1. 核对${data.constraints.join("、") || "产品外形、颜色、Logo 和包装文字"}。`,
    "2. 检查产品比例、边缘、阴影及场景光线是否一致。",
    `3. 检查画面尺寸与 ${data.platform} 平台规范。`,
    "4. 保存 V1 版本并记录返修原因，不覆盖原始产品图。",
    "",
    "【当前需要补充】",
    ...missing.map((item, index) => `${index + 1}. ${item}`)
  ].join("\n");
}

function renderPrompt() {
  if (!currentData || !currentResult) return;
  const output = currentPromptTab === "model"
    ? buildModelPrompt(currentData, currentResult)
    : buildDesignerBrief(currentData, currentResult);
  const textarea = document.querySelector("#promptOutput");
  textarea.value = output;
  document.querySelector("#promptModeLabel").textContent =
    currentPromptTab === "model" ? "IMAGE MODEL PROMPT" : "DESIGNER PRODUCTION BRIEF";
  document.querySelector("#promptCharCount").textContent = `${output.length} 字`;
}

function renderResult(data, result) {
  currentResult = result;
  currentData = data;
  document.querySelector("#resultNumber").textContent = result.number;
  document.querySelector("#resultName").textContent = result.name;
  document.querySelector("#resultReason").textContent = result.reason;
  document.querySelector("#confidenceValue").textContent = result.confidence;
  document.querySelector("#estimatedTime").textContent = result.time;
  document.querySelector("#riskLevel").textContent = result.risk;
  document.querySelector("#humanLevel").textContent = result.human;

  document.querySelector("#summaryProduct").textContent = data.product;
  document.querySelector("#summaryPlatform").textContent = data.platform;
  document.querySelector("#summaryTypes").textContent = data.types.join("、") || "未选择";
  document.querySelector("#summaryAudience").textContent = data.audience || "待补充";
  document.querySelector("#summaryStyle").textContent = data.style;

  document.querySelector("#missingList").innerHTML = getMissingItems(data)
    .map((item) => `<li>${item}</li>`)
    .join("");

  document.querySelector("#workflowList").innerHTML = result.steps
    .map(([title, description]) => `<li><b>${title}</b><span>${description}</span></li>`)
    .join("");

  document.querySelector("#taskProduct").textContent = data.product;
  document.querySelector("#taskWorkflow").textContent = `方式${["一", "二", "三"][Number(result.number) - 1]} · ${result.name}`;
  document.querySelector("#reviewProduct").textContent = data.product;
  renderPrompt();
}

document.querySelector("#requestForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const data = collectFormData();
  if (!data.types.length) {
    alert("请至少选择一种图片类型。");
    return;
  }
  renderResult(data, classify(data));
  showView("result");
});

document.querySelector("#confirmWorkflow").addEventListener("click", () => {
  if (!currentResult) {
    const data = collectFormData();
    renderResult(data, classify(data));
  }
  showView("workspace");
});

document.querySelectorAll("[data-prompt-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-prompt-tab]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentPromptTab = button.dataset.promptTab;
    renderPrompt();
    document.querySelector("#promptStatus").textContent = "";
  });
});

document.querySelector("#promptOutput").addEventListener("input", (event) => {
  document.querySelector("#promptCharCount").textContent = `${event.target.value.length} 字`;
});

document.querySelector("#regeneratePrompt").addEventListener("click", () => {
  renderPrompt();
  document.querySelector("#promptStatus").textContent = "已按当前需求重新生成";
});

document.querySelector("#copyPrompt").addEventListener("click", async () => {
  const textarea = document.querySelector("#promptOutput");
  try {
    await navigator.clipboard.writeText(textarea.value);
  } catch {
    textarea.select();
    document.execCommand("copy");
    textarea.setSelectionRange(0, 0);
  }
  document.querySelector("#promptStatus").textContent = "已复制，可粘贴到生图工具";
});

document.querySelectorAll("[data-prompt-feedback]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-prompt-feedback]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    document.querySelector("#promptStatus").textContent =
      `已记录反馈：${button.dataset.promptFeedback}（演示数据）`;
  });
});

document.querySelectorAll("[data-decision]").forEach((button) => {
  button.addEventListener("click", () => {
    const decision = button.dataset.decision;
    const note = document.querySelector("#reviewNote").value.trim();
    const message = document.querySelector("#decisionMessage");
    message.textContent = note
      ? `已标记为“${decision}”，审核备注已加入版本记录。`
      : `已标记为“${decision}”。这是前端演示，刷新页面后记录会重置。`;
    message.classList.add("show");
  });
});

renderResult(collectFormData(), workflowDefinitions.method2);

const requestedView = new URLSearchParams(window.location.search).get("view");
if (requestedView && views[requestedView]) {
  showView(requestedView);
}
