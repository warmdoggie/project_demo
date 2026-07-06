const views = {
  request: {
    el: document.querySelector("#requestView"),
    eyebrow: "CREATE REQUEST",
    title: "创建图片需求"
  },
  result: {
    el: document.querySelector("#resultView"),
    eyebrow: "WORKFLOW ROUTING",
    title: "智能分流结果"
  },
  workspace: {
    el: document.querySelector("#workspaceView"),
    eyebrow: "DESIGN WORKSPACE",
    title: "美工工作台"
  },
  review: {
    el: document.querySelector("#reviewView"),
    eyebrow: "QUALITY REVIEW",
    title: "审核与返修"
  }
};

let selectedLayout = "reference";
let hasReferenceFile = false;
let currentResult = null;
let currentData = null;
let currentPromptTab = "model";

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
  Object.entries(views).forEach(([key, view]) => {
    view.el.classList.toggle("active", key === name);
  });
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === name);
  });
  document.querySelector("#pageEyebrow").textContent = views[name].eyebrow;
  document.querySelector("#pageTitle").textContent = views[name].title;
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
