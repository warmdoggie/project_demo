(function initTemplateApply(global) {
  const lifecycle = global.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle.js") : null);
  const TEMPLATE_LIBRARY = [
    {
      id: "beauty-editorial",
      title: "复古编辑感",
      category: "beauty",
      categoryLabel: "美妆",
      description: "暖色胶片、近景细节与高质感产品主视觉",
      accent: "#c77678",
      background: "#f3e3dc",
      pageCount: 6
    },
    {
      id: "beauty-clean",
      title: "清透成分感",
      category: "beauty",
      categoryLabel: "美妆",
      description: "留白、柔和高光和适合功能卖点的详情结构",
      accent: "#d6a46b",
      background: "#f2eee8",
      pageCount: 6
    },
    {
      id: "lifestyle-film",
      title: "生活方式胶片",
      category: "lifestyle",
      categoryLabel: "生活方式",
      description: "自然场景、人物氛围和适合品牌故事的套图",
      accent: "#769186",
      background: "#e3ebe3",
      pageCount: 6
    },
    {
      id: "lifestyle-soft",
      title: "柔和家居氛围",
      category: "lifestyle",
      categoryLabel: "生活方式",
      description: "低饱和空间与产品细节，适合家居和日用品",
      accent: "#9d806f",
      background: "#eee6dd",
      pageCount: 6
    },
    {
      id: "clean-product",
      title: "极简产品档案",
      category: "clean",
      categoryLabel: "清爽电商",
      description: "明亮背景、清晰信息层级和稳定的产品展示位",
      accent: "#5c7fc0",
      background: "#e8eff8",
      pageCount: 6
    },
    {
      id: "clean-contrast",
      title: "高对比展台",
      category: "clean",
      categoryLabel: "清爽电商",
      description: "深色背景、聚焦产品和适合科技感卖点的布局",
      accent: "#a78bd3",
      background: "#ebe9f4",
      pageCount: 6
    }
  ];

  function importedPages(folder, count, extension) {
    return Array.from({ length: count }, (_, index) => `/assets/template-apply/${folder}/${String(index + 1).padStart(3, "0")}.${extension}`);
  }

  const IMPORTED_TEMPLATES = [
    {
      id: "eyebrow-pencil",
      title: "眼部 · 眉笔",
      category: "eye",
      categoryLabel: "眼部 / 眉笔",
      description: "14 张眉笔产品详情套图，包含使用步骤与细节展示",
      accent: "#9d7768",
      background: "#f3e8e1",
      pageCount: 14,
      cover: "/assets/template-apply/eyebrow-pencil/001.jpg",
      pages: importedPages("eyebrow-pencil", 14, "jpg")
    },
    {
      id: "eyeshadow",
      title: "眼部 · 眼影",
      category: "eye",
      categoryLabel: "眼部 / 眼影",
      description: "7 张眼影产品详情套图，适合色号、质地和上妆效果展示",
      accent: "#ad7ca4",
      background: "#f0e4ee",
      pageCount: 7,
      cover: "/assets/template-apply/eyeshadow/001.avif",
      pages: importedPages("eyeshadow", 7, "avif")
    },
    {
      id: "lip-liner",
      title: "面部 · 唇线",
      category: "lip",
      categoryLabel: "面部 / 唇部 / 唇线",
      description: "13 张唇线产品详情套图，适合笔头、线条和妆效细节展示",
      accent: "#b87680",
      background: "#f3e3e5",
      pageCount: 13,
      cover: "/assets/template-apply/lip-liner/001.avif",
      pages: importedPages("lip-liner", 13, "avif")
    },
    {
      id: "lip-gloss",
      title: "面部 · 唇蜜",
      category: "lip",
      categoryLabel: "面部 / 唇部 / 唇蜜",
      description: "15 张唇蜜产品详情套图，适合水光质地和唇部效果展示",
      accent: "#d789a3",
      background: "#f5e6ec",
      pageCount: 15,
      cover: "/assets/template-apply/lip-gloss/001.avif",
      pages: importedPages("lip-gloss", 15, "avif"),
      workflow: {
        replace: ["主产品图", "色号信息", "唇色展示"],
        preserve: ["原模板排版", "页面顺序", "场景与构图", "文案结构"]
      }
    },
    {
      id: "blush",
      title: "面部 · 腮红",
      category: "blush",
      categoryLabel: "面部 / 腮红",
      description: "14 张腮红产品详情套图，适合色号、试色和上脸效果展示",
      accent: "#df8a82",
      background: "#f7e7e1",
      pageCount: 14,
      cover: "/assets/template-apply/blush/001.jpg",
      pages: importedPages("blush", 14, "jpg")
    }
  ];

  const templateApplyFixedElements = [
    { id: "background", label: "背景", description: "套图统一背景与色调" },
    { id: "portrait", label: "人像主体", description: "人物 / 面部展示" },
    { id: "product", label: "主产品", description: "替换为用户上传的产品" },
    { id: "lip-effect", label: "上嘴效果", description: "唇部质地与使用效果" },
    { id: "lip-panels", label: "右侧唇部展示", description: "多色号或效果展示" },
    { id: "texture", label: "质地展示", description: "产品膏体、刷痕或光泽" },
    { id: "headline", label: "标题文字", description: "保持原字体与排版" },
    { id: "copy", label: "底部文案", description: "卖点说明与辅助文字" }
  ];

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  const DEFAULT_WORKFLOW = {
    replace: ["主产品图", "色号信息", "产品效果展示"],
    preserve: ["原模板排版", "页面顺序", "场景与构图", "文案结构"]
  };

  function buildTemplatePrompt(options = {}) {
    const parts = [
      "Create a 1:1 e-commerce beauty detail image using the uploaded product image as the only product reference.",
      "Preserve the original template layout, model, composition, background, lighting, typography placement, borders and image proportions.",
      "Replace the main lip product with the uploaded product image while preserving its shape, packaging, logo and material."
    ];
    parts.push(options.lipColorMode === "custom" && String(options.lipColorValue || "").trim()
      ? `Change the main lip color and glossy finish to exactly ${String(options.lipColorValue).trim()}.`
      : "Keep the original lip color and glossy finish unchanged.");
    const panels = Array.isArray(options.lipPanels) ? options.lipPanels : [];
    panels.forEach((panel, index) => {
      parts.push(panel?.mode === "custom" && String(panel.value || "").trim()
        ? `Update the right-side lip panel ${index + 1} to exactly ${String(panel.value).trim()}.`
        : `Keep the right-side lip panel ${index + 1} unchanged.`);
    });
    parts.push(options.textMode === "custom" && String(options.textOverride || "").trim()
      ? `Replace the template text with exactly: ${String(options.textOverride).trim()}. Keep its original positions and visual style.`
      : "Keep the original template text unchanged.");
    const annotationKey = `${options.selectedTemplateId || ""}:${Number(options.currentPageIndex) || 0}`;
    if (options.pageAnnotations?.[annotationKey]) {
      parts.push("The annotated reference image contains the user's visual edit instructions. Treat the red marks, circles and arrows as instructions for what to change, do not keep the annotation marks in the final image, and preserve all unmarked areas.");
    }
    const textAnnotations = Array.isArray(options.pageTextAnnotations?.[annotationKey])
      ? options.pageTextAnnotations[annotationKey]
      : [];
    if (textAnnotations.length) {
      parts.push("For any annotated text instruction that says change, replace, or 改成, replace the original text in the marked region instead of adding a subtitle. Use the original font family, weight, outline, fill, size, spacing, alignment, angle and position. Do not add a second copy of the original text or an extra subtitle unless the instruction explicitly says add or 新增.");
      parts.push(`The user placed text instructions at specific positions on the annotated reference image: ${textAnnotations.map((item) => `"${String(item.text || "").trim()}" at x=${Math.round(Number(item.x) || 0)}%, y=${Math.round(Number(item.y) || 0)}%`).join("; ")}. Treat these as edit instructions and do not render the blue text boxes in the final image.`);
    }
    const pageEdit = options.pageEdits?.[annotationKey] || {};
    if (String(pageEdit.comment || "").trim()) {
      parts.push(`Additional visual edit instruction: ${String(pageEdit.comment).trim()}.`);
    }
    if (pageEdit.removeBackground) {
      parts.push("Remove the background from the final image while preserving the product and requested composition.");
    }
    parts.push("Do not redesign the layout, add extra objects, change the model or invent a different product.");
    return parts.join(" ");
  }

  const TEMPLATE_LAYER_DEFINITIONS = {
    "lip-gloss:0": [
      { id: "background", name: "背景", editable: false, locked: true, x: 0, y: 0, width: 100, height: 100 },
      { id: "subject", name: "人物主体", editable: false, locked: true, x: 0, y: 0, width: 66, height: 100 },
      { id: "product", name: "主产品", editable: true, locked: false, x: 0, y: 76, width: 42, height: 24 },
      { id: "lip-effect", name: "上嘴效果", editable: true, locked: false, x: 12, y: 48, width: 48, height: 24 },
      { id: "lip-panels", name: "右侧唇部展示", editable: true, locked: false, x: 66, y: 18, width: 32, height: 80 },
      { id: "texture", name: "质地展示", editable: true, locked: false, x: 45, y: 76, width: 30, height: 18 },
      { id: "text", name: "文字", editable: true, locked: false, x: 32, y: 3, width: 64, height: 13 },
      { id: "decorations", name: "装饰与边框", editable: false, locked: true, x: 0, y: 0, width: 100, height: 100 }
    ]
  };

  function createTemplateWorkflow(templateOrId) {
    const id = typeof templateOrId === "string" ? templateOrId : templateOrId?.id;
    const template = IMPORTED_TEMPLATES.find((entry) => entry.id === id);
    return {
      templateId: id || "",
      ...(template?.workflow || DEFAULT_WORKFLOW),
      ...(typeof templateOrId === "object" && templateOrId?.workflow ? templateOrId.workflow : {})
    };
  }

  function normalizeTemplateShade(value) {
    return String(value ?? "").trim().replace(/\s+/g, " ");
  }

  function addTemplateShade(shades = [], value) {
    const normalized = normalizeTemplateShade(value);
    const current = Array.isArray(shades) ? shades : [];
    if (!normalized || current.includes(normalized)) return [...current];
    return [...current, normalized];
  }

  function removeTemplateShade(shades = [], value) {
    const normalized = normalizeTemplateShade(value);
    return (Array.isArray(shades) ? shades : []).filter((shade) => shade !== normalized);
  }

  function renderShadeList(shades = []) {
    return (Array.isArray(shades) ? shades : []).map((shade) => `
      <span class="template-apply-shade-chip">
        <span>${escapeHtml(shade)}</span>
        <button type="button" data-remove-shade="${escapeHtml(shade)}" aria-label="移除色号 ${escapeHtml(shade)}">×</button>
      </span>`).join("");
  }

  function renderLipPanelOptions(panels = []) {
    return Array.from({ length: 4 }, (_, index) => {
      const panel = panels[index] || { mode: "keep", value: "" };
      return `
        <div class="template-apply-lip-panel-row">
          <span>#${String(index + 1).padStart(2, "0")}</span>
          <select data-lip-panel-mode="${index}" aria-label="右侧第 ${index + 1} 个唇色处理">
            <option value="keep"${panel.mode === "keep" ? " selected" : ""}>保持原图</option>
            <option value="custom"${panel.mode === "custom" ? " selected" : ""}>修改颜色</option>
          </select>
          <input type="text" data-lip-panel-value="${index}" value="${escapeHtml(panel.value || "")}" placeholder="色号/颜色"${panel.mode === "custom" ? "" : " disabled"}>
        </div>`;
    }).join("");
  }

  function getTemplateLayers(templateId, pageIndex = 0) {
    const key = `${templateId}:${Number(pageIndex) || 0}`;
    return (TEMPLATE_LAYER_DEFINITIONS[key] || [
      { id: "background", name: "背景", editable: false, locked: true },
      { id: "product", name: "主产品", editable: true, locked: false },
      { id: "effects", name: "产品效果", editable: true, locked: false },
      { id: "text", name: "文字", editable: true, locked: false },
      { id: "decorations", name: "装饰与边框", editable: false, locked: true }
    ]).map((layer) => ({ ...layer }));
  }

  const CANVAS_TEXT_FONTS = [
    { id: "sans", name: "清晰无衬线 · Arial", family: 'Arial, "Microsoft YaHei", sans-serif' },
    { id: "serif", name: "经典衬线 · Georgia", family: 'Georgia, "SimSun", serif' },
    { id: "display", name: "粗体标题 · Impact", family: 'Impact, "Microsoft YaHei", sans-serif' },
    { id: "hand", name: "轻松手写 · Comic Sans", family: '"Comic Sans MS", "KaiTi", cursive' },
    { id: "cjk-sans", name: "中文黑体 · 微软雅黑", family: '"Microsoft YaHei", sans-serif' },
    { id: "cjk-serif", name: "中文宋体 · 宋体", family: '"SimSun", serif' },
    { id: "black", name: "粗黑标题 · Arial Black", family: '"Arial Black", "Microsoft YaHei", sans-serif' },
    { id: "narrow", name: "紧凑标题 · Arial Narrow", family: '"Arial Narrow", "Microsoft YaHei", sans-serif' },
    { id: "script", name: "连笔手写 · Segoe Script", family: '"Segoe Script", "KaiTi", cursive' },
    { id: "light", name: "轻盈细体 · Segoe UI", family: '"Segoe UI", "Microsoft YaHei", sans-serif' }
  ];
  const DEFAULT_CANVAS_TEXT_STYLE = {
    font: "sans", fontSize: 72, fontWeight: "700", italic: false,
    color: "#111111", align: "left", letterSpacing: 0, lineHeight: 1.25,
    strokeWidth: 0, strokeColor: "#ffffff", shadow: false
  };
  const CANVAS_TEXT_PRESETS = [
    { id: "clean", name: "清晰标题", style: { ...DEFAULT_CANVAS_TEXT_STYLE } },
    { id: "step", name: "步骤标题", style: { ...DEFAULT_CANVAS_TEXT_STYLE, font: "display", fontSize: 88, strokeWidth: 2, shadow: true } },
    { id: "editorial", name: "编辑感衬线", style: { ...DEFAULT_CANVAS_TEXT_STYLE, font: "serif", fontWeight: "400", italic: true, letterSpacing: 1 } },
    { id: "handwritten", name: "手写说明", style: { ...DEFAULT_CANVAS_TEXT_STYLE, font: "hand", fontSize: 60, fontWeight: "400" } }
  ];

  const TEMPLATE_TYPOGRAPHY = [
    { id: "template:brow-step", name: "眉笔 · 粗体步骤", sourceTemplateId: "eyebrow-pencil", page: 0, sourceText: "STEP1", crop: [50, 2, 39, 10],
      style: { font: "black", fontSize: 80, fontWeight: "400" } },
    { id: "template:brow-italic", name: "眉笔 · 斜体说明", sourceTemplateId: "eyebrow-pencil", page: 1, sourceText: "Four colors are available for selection", crop: [1, 83, 91, 16],
      style: { font: "narrow", fontSize: 64, italic: true } },
    { id: "template:brow-colors", name: "眉笔 · 色号大标题", sourceTemplateId: "eyebrow-pencil", page: 11, sourceText: "5 colors", crop: [0, 0, 58, 24],
      style: { font: "black", fontSize: 96, fontWeight: "400", italic: true, color: "#503023" } },
    { id: "template:eye-green", name: "眼影 · 绿色窄体标题", sourceTemplateId: "eyeshadow", page: 4, sourceText: "GREEN HARMONY", crop: [48, 3, 51, 10],
      style: { font: "narrow", fontSize: 64, fontWeight: "400", color: "#68704b", letterSpacing: 1 } },
    { id: "template:eye-palette", name: "眼影 · 简洁大写标题", sourceTemplateId: "eyeshadow", page: 6, sourceText: "4-COLOR EYESHADOW PALETTE", crop: [15, 2, 81, 9],
      style: { font: "narrow", fontSize: 58, color: "#34362e", letterSpacing: 1 } },
    { id: "template:liner-script", name: "唇线 · 连笔手写", sourceTemplateId: "lip-liner", page: 2, sourceText: "Lipliner", crop: [5, 15, 92, 29],
      style: { font: "script", fontSize: 80, fontWeight: "400", color: "#bc7e76" } },
    { id: "template:liner-plump", name: "唇线 · 紧凑产品标题", sourceTemplateId: "lip-liner", page: 12, sourceText: "PLUMP LIP LINER", crop: [20, 8, 68, 14],
      style: { font: "narrow", fontSize: 80 } },
    { id: "template:liner-ultra", name: "唇线 · 粉色描边标题", sourceTemplateId: "lip-liner", page: 7, sourceText: "ULTRA LIP LINER", crop: [23, 1, 71, 9],
      style: { font: "narrow", fontSize: 80, color: "#ed7281", strokeWidth: 2 } },
    { id: "template:gloss-look", name: "唇蜜 · 光泽描边字", sourceTemplateId: "lip-gloss", page: 0, sourceText: "GLOSSY LOOK", crop: [39, 2, 60, 10],
      style: { font: "black", fontSize: 76, fontWeight: "400", italic: true, color: "#d89587", strokeWidth: 2 } },
    { id: "template:gloss-serum", name: "唇蜜 · 深红斜体标题", sourceTemplateId: "lip-gloss", page: 7, sourceText: "BRIGHTENING LIP SERUM", crop: [5, 1, 93, 10],
      style: { font: "black", fontSize: 66, fontWeight: "400", italic: true, color: "#592d30", strokeWidth: 1.5, strokeColor: "#f5c4b9" } },
    { id: "template:gloss-shade", name: "唇蜜 · 白色描边色号", sourceTemplateId: "lip-gloss", page: 4, sourceText: "04# RED BEAN", crop: [3, 79, 87, 15],
      style: { font: "narrow", fontSize: 84, color: "#ffffff", strokeWidth: 1.5, strokeColor: "#81464c" } },
    { id: "template:gloss-care", name: "唇蜜 · 深红描边标题", sourceTemplateId: "lip-gloss", page: 2, sourceText: "MAKEUP AND LIP CARE", crop: [0, 0, 84, 12],
      style: { font: "black", fontSize: 72, fontWeight: "400", color: "#572b30", strokeWidth: 2 } },
    { id: "template:blush-shade", name: "腮红 · 白色色号", sourceTemplateId: "blush", page: 2, sourceText: "07#", crop: [70, 0, 30, 15],
      style: { font: "sans", fontSize: 96, color: "#ffffff" } },
    { id: "template:blush-copy", name: "腮红 · 白色说明", sourceTemplateId: "blush", page: 13, sourceText: "Low-saturation warm tone", crop: [7, 5, 84, 16],
      style: { font: "sans", fontSize: 46, color: "#ffffff" } },
    { id: "template:metallic-title", name: "闪光口红 · 浓缩粗标题", sourceTemplateId: "temu-f7e0b73525de", page: 4, sourceText: "METALLIC SHINE GLITTER LIPSTICK", crop: [53, 8, 45, 36],
      style: { font: "display", fontSize: 88, fontWeight: "400", color: "#741e2b" } },
    { id: "template:metallic-shade", name: "闪光口红 · 粉色色号", sourceTemplateId: "temu-f7e0b73525de", page: 7, sourceText: "#01", crop: [66, 0, 34, 15],
      style: { font: "black", fontSize: 96, fontWeight: "400", color: "#ee96ae" } },
    { id: "template:metallic-copy", name: "闪光口红 · 红色大写说明", sourceTemplateId: "temu-f7e0b73525de", page: 6, sourceText: "BRINGING YOU 6 COLORS OF LIP GLOSS", crop: [2, 4, 75, 22],
      style: { font: "sans", fontSize: 60, color: "#a6242a" } },
    { id: "template:duo-shade", name: "双头唇彩 · 白色窄体色号", sourceTemplateId: "temu-7abfdc39dc6a", page: 0, sourceText: "#02", crop: [19, 78, 27, 14],
      style: { font: "narrow", fontSize: 96, color: "#ffffff" } },
    { id: "template:matte-formula", name: "哑光唇釉 · 黑色卖点标题", sourceTemplateId: "temu-57110c1cd80e", page: 0, sourceText: "COMFORTABLE FORMULA", crop: [43, 30, 54, 13],
      style: { font: "sans", fontSize: 70 } },
    { id: "template:matte-shade", name: "哑光唇釉 · 暖棕斜体色号", sourceTemplateId: "temu-57110c1cd80e", page: 4, sourceText: "#02", crop: [28, 77, 60, 20],
      style: { font: "sans", fontSize: 100, fontWeight: "400", italic: true, color: "#a86a63" } },
    { id: "template:matte-finish", name: "哑光唇釉 · 白色粗标题", sourceTemplateId: "temu-57110c1cd80e", page: 3, sourceText: "MATTE FINISH", crop: [53, 54, 46, 12],
      style: { font: "black", fontSize: 72, fontWeight: "400", color: "#ffffff" } },
    { id: "template:glossy-note", name: "亮面唇釉 · 灰色细体说明", sourceTemplateId: "temu-79e4099d23ce", page: 2, sourceText: "NO FILTER SHOT FROM HD", crop: [43, 4, 53, 18],
      style: { font: "light", fontSize: 46, fontWeight: "300", color: "#747474", letterSpacing: 0.5 } },
    { id: "template:velvet-number", name: "丝绒唇釉 · 白色细体编号", sourceTemplateId: "temu-79a645d3791e", page: 0, sourceText: "04", crop: [3, 81, 26, 18],
      style: { font: "light", fontSize: 100, fontWeight: "300", color: "#ffffff" } },
    { id: "template:balm-shade", name: "润唇膏 · 斜体描边色号", sourceTemplateId: "temu-5f2a2fc47cb9", page: 1, sourceText: "04# Oolong peach color", crop: [48, 36, 51, 21],
      style: { font: "narrow", fontSize: 78, italic: true, color: "#ffffff", strokeWidth: 1.5, strokeColor: "#bf7c7b" } }
  ];

  function getTemplateTextStyles(templates = []) {
    return TEMPLATE_TYPOGRAPHY.map((entry) => {
      const template = templates.find((item) => item.id === entry.sourceTemplateId && item.enabled !== false);
      const referenceUrl = template?.pages?.[entry.page];
      return referenceUrl ? { ...entry, match: "approximate", sourceTemplateTitle: template.title, referenceUrl,
        style: { ...DEFAULT_CANVAS_TEXT_STYLE, ...entry.style } } : null;
    }).filter(Boolean);
  }

  function drawTemplateCanvasText(drawing, item, outputSize = 1024) {
    const style = { ...DEFAULT_CANVAS_TEXT_STYLE, ...item.textStyle };
    const font = CANVAS_TEXT_FONTS.find((entry) => entry.id === style.font) || CANVAS_TEXT_FONTS[0];
    const scale = outputSize / 1024;
    const padding = (Number(style.strokeWidth) + (style.shadow ? 10 : 2)) * scale;
    const availableWidth = Math.max(1, item.width - padding * 2);
    let fontSize = Number(style.fontSize) * scale;
    drawing.save();
    drawing.beginPath();
    drawing.rect(item.x, item.y, item.width, item.height);
    drawing.clip();
    drawing.letterSpacing = `${Number(style.letterSpacing) * scale}px`;
    let lines;
    for (let attempt = 0; attempt < 32; attempt++) {
      drawing.font = `${style.italic ? "italic " : ""}${style.fontWeight} ${fontSize}px ${font.family}`;
      lines = [];
      String(item.text || "").split("\n").forEach((paragraph) => {
        let line = "";
        for (const character of paragraph) {
          if (line && drawing.measureText(line + character).width > availableWidth) {
            lines.push(line);
            line = character;
          } else line += character;
        }
        lines.push(line);
      });
      if (lines.length * fontSize * Number(style.lineHeight) <= item.height - padding * 2) break;
      fontSize *= 0.85;
    }
    drawing.textBaseline = "top";
    drawing.textAlign = style.align;
    drawing.fillStyle = style.color;
    drawing.strokeStyle = style.strokeColor;
    drawing.lineWidth = Number(style.strokeWidth) * scale * 2;
    drawing.lineJoin = "round";
    if (style.shadow) {
      drawing.shadowColor = "rgba(0, 0, 0, 0.35)";
      drawing.shadowBlur = 4 * scale;
      drawing.shadowOffsetX = 2 * scale;
      drawing.shadowOffsetY = 3 * scale;
    }
    const x = item.x + (style.align === "center" ? item.width / 2 : style.align === "right" ? item.width - padding : padding);
    lines.forEach((line, index) => {
      const y = item.y + padding + index * fontSize * Number(style.lineHeight);
      if (style.strokeWidth > 0) drawing.strokeText(line, x, y);
      drawing.fillText(line, x, y);
    });
    drawing.restore();
  }

  function canvasTextPreview(layer) {
    const canvas = document.createElement("canvas");
    const width = 1024 * layer.width / 100;
    const height = 1024 * layer.height / 100;
    canvas.width = Math.max(1, Math.ceil(width));
    canvas.height = Math.max(1, Math.ceil(height));
    drawTemplateCanvasText(canvas.getContext("2d"), { ...layer, x: 0, y: 0, width, height });
    return canvas.toDataURL("image/png");
  }

  function textStyleReference(entry) {
    if (!entry?.referenceUrl) return null;
    return { sourceTemplateId: entry.sourceTemplateId, sourceTemplateTitle: entry.sourceTemplateTitle,
      referenceUrl: entry.referenceUrl, crop: [...entry.crop], sourceText: entry.sourceText,
      match: entry.match, sourceAdjusted: Boolean(entry.sourceAdjusted) };
  }

  function renderTextStyleSource(source) {
    return source ? `<p class="template-apply-layer-source" data-text-template-source>参考：${escapeHtml(source.sourceTemplateTitle)}${source.sourceAdjusted ? " · 已调整" : ""} · 近似匹配 · <a href="${escapeHtml(source.referenceUrl)}" target="_blank" rel="noopener">查看原图</a></p>` : "";
  }

  function renderCanvasTextEditor(layer, savedStyles = [], templateStyles = []) {
    const style = { ...DEFAULT_CANVAS_TEXT_STYLE, ...layer.textStyle };
    const source = layer.textStyleSource || [...templateStyles, ...savedStyles].find((entry) => entry.id === layer.textStyleId && entry.referenceUrl);
    const disabled = layer.locked ? " disabled" : "";
    return `<section class="template-apply-layer-editor template-apply-text-editor" data-layer-editor="${escapeHtml(layer.id)}">
      <div class="template-apply-layer-editor-heading"><strong>文字图层</strong><small>随时修改内容</small></div>
      <label>文字内容<textarea rows="3" maxlength="500" data-text-content${disabled}>${escapeHtml(layer.text)}</textarea></label>
      <label>文字样式<select data-text-style${disabled}><option value="">自定义样式</option>${[...CANVAS_TEXT_PRESETS, ...templateStyles, ...savedStyles].map((entry) => `<option value="${escapeHtml(entry.id)}"${entry.id === layer.textStyleId ? " selected" : ""}>${escapeHtml(entry.name)}${entry.match === "approximate" ? "（近似）" : ""}</option>`).join("")}</select></label>
      <button type="button" data-text-library-open>打开模板字体库</button>
      ${renderTextStyleSource(source)}
      <label>字体<select data-text-font${disabled}>${CANVAS_TEXT_FONTS.map((entry) => `<option value="${entry.id}"${entry.id === style.font ? " selected" : ""}>${entry.name}</option>`).join("")}</select></label>
      <div class="template-apply-text-fields">
        <label>字号上限<input type="number" min="8" max="512" step="1" data-text-size value="${style.fontSize}"${disabled}></label>
        <label>文字颜色<input type="color" data-text-color value="${style.color}"${disabled}></label>
        <label>字重<select data-text-weight${disabled}><option value="300"${style.fontWeight === "300" ? " selected" : ""}>细体</option><option value="400"${style.fontWeight === "400" ? " selected" : ""}>常规</option><option value="700"${style.fontWeight === "700" ? " selected" : ""}>加粗</option></select></label>
        <label>字距<input type="number" min="-5" max="30" data-text-spacing value="${style.letterSpacing}"${disabled}></label>
        <label>对齐<select data-text-align${disabled}>${[["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]].map(([value, name]) => `<option value="${value}"${style.align === value ? " selected" : ""}>${name}</option>`).join("")}</select></label>
        <label>行距<select data-text-line-height${disabled}>${[1, 1.25, 1.5].map((value) => `<option value="${value}"${Number(style.lineHeight) === value ? " selected" : ""}>${value} 倍</option>`).join("")}</select></label>
        <label>描边粗细<input type="number" min="0" max="10" data-text-stroke-width value="${style.strokeWidth}"${disabled}></label>
        <label>描边颜色<input type="color" data-text-stroke-color value="${style.strokeColor}"${disabled}></label>
      </div>
      <div class="template-apply-text-checks"><label><input type="checkbox" data-text-italic${style.italic ? " checked" : ""}${disabled}>斜体</label><label><input type="checkbox" data-text-shadow${style.shadow ? " checked" : ""}${disabled}>阴影</label></div>
      <p class="template-apply-layer-source">文字自动换行并适应文字框；拖动四角可放大或缩小。</p>
      <label class="template-apply-layer-scale"><span>缩放 <output>${Math.round(Number(layer.scalePercent) || 100)}%</output></span><input type="range" min="25" max="250" step="5" value="${Math.round(Number(layer.scalePercent) || 100)}" data-layer-scale="${escapeHtml(layer.id)}"${disabled}></label>
      <label>保存此样式<input type="text" maxlength="40" data-text-style-name placeholder="例如：我的步骤标题"${disabled}></label>
      <button type="button" data-text-style-save${disabled}>保存为我的样式</button>
      <p class="template-apply-text-status" role="status"></p>
      <button type="button" class="template-apply-layer-delete" data-layer-delete="${escapeHtml(layer.id)}"${disabled}>删除文字图层</button>
    </section>`;
  }

  function renderTemplateLayers(layers = [], selectedId = "") {
    return layers.map((layer, index) => {
      const label = escapeHtml(layer.type === "text" ? `文字 · ${String(layer.text || "空文字").split("\n")[0].slice(0, 16)}` : `图层 ${String(index + 1).padStart(2, "0")}`);
      return `
      <div class="template-apply-layer-row${layer.id === selectedId ? " is-selected" : ""}" data-layer-id="${escapeHtml(layer.id)}">
        <button type="button" class="template-apply-layer-select" data-layer-select="${escapeHtml(layer.id)}" aria-label="${label}">
          <span class="template-apply-layer-name">${label}</span>
        </button>
        ${layer.type === "background" ? '<small>白色底色</small>' : `<div class="template-apply-layer-actions">
          <button type="button" data-layer-action="visibility" aria-label="${layer.visible === false ? "显示" : "隐藏"}${label}" aria-pressed="${layer.visible === false}">${layer.visible === false ? "显示" : "隐藏"}</button>
          <button type="button" data-layer-action="lock" aria-label="${layer.locked ? "解锁" : "锁定"}${label}" aria-pressed="${!!layer.locked}">${layer.locked ? "解锁" : "锁定"}</button>
          <button type="button" data-layer-action="raise" aria-label="上移${label}"${layer.locked ? " disabled" : ""}>上移</button>
          <button type="button" data-layer-action="lower" aria-label="下移${label}"${layer.locked ? " disabled" : ""}>下移</button>
        </div>`}
      </div>`;
    }).join("");
  }

  function renderTemplateLayerEditor(layer, savedStyles = [], templateStyles = []) {
    if (layer?.type === "text") return renderCanvasTextEditor(layer, savedStyles, templateStyles);
    if (!layer || layer.type === "background") {
      return '<div class="template-apply-layer-editor-empty">选择一个素材图层后，可调整大小、层级并单独生成。</div>';
    }
    return `
      <section class="template-apply-layer-editor" data-layer-editor="${escapeHtml(layer.id)}">
        <div class="template-apply-layer-editor-heading">
          <strong>${escapeHtml(layer.name)}</strong>
          <small>单图层编辑</small>
        </div>
        ${layer.sourceTemplateTitle ? `<p class="template-apply-layer-source">来自：${escapeHtml(layer.sourceTemplateTitle)}</p>` : ""}
        <button type="button" data-layer-background="${escapeHtml(layer.id)}"${layer.locked ? " disabled" : ""}>${layer.isCanvasBackground ? "恢复为普通素材" : "设为画布背景"}</button>
        <label class="template-apply-layer-scale">
          <span>缩放 <output>${Math.round(Number(layer.scalePercent) || 100)}%</output></span>
          <input type="range" min="25" max="250" step="5" value="${Math.round(Number(layer.scalePercent) || 100)}" data-layer-scale="${escapeHtml(layer.id)}"${layer.locked || layer.isCanvasBackground ? " disabled" : ""}>
        </label>
        <label class="template-apply-layer-field">
          <span>修改提示词</span>
          <textarea rows="4" data-layer-prompt="${escapeHtml(layer.id)}" placeholder="例如：把当前产品替换成参考图中的产品，保持角度与光影">${escapeHtml(layer.prompt || "")}</textarea>
        </label>
        <label class="template-apply-layer-reference">
          <span>产品/效果参考图</span>
          <input type="file" accept="image/*" data-layer-reference="${escapeHtml(layer.id)}">
          <b>${escapeHtml(layer.referenceFileName || "上传或粘贴参考图")}</b>
        </label>
        <div class="template-apply-layer-paste" tabindex="0" role="button" data-layer-paste="${escapeHtml(layer.id)}">点击后按 Ctrl + V 粘贴图片</div>
        <div class="template-apply-layer-models">
          <select data-layer-provider="${escapeHtml(layer.id)}" aria-label="图层生图服务"></select>
          <select data-layer-model="${escapeHtml(layer.id)}" aria-label="图层生图模型"></select>
        </div>
        <button type="button" class="template-apply-layer-generate" data-layer-generate="${escapeHtml(layer.id)}"${layer.generating ? " disabled" : ""}>${layer.generating ? "正在生成…" : "生成并替换此图层"}</button>
        <p class="template-apply-layer-generation-status" data-layer-status="${escapeHtml(layer.id)}">${escapeHtml(layer.generationStatus || "只修改当前图层，不改变其他图层。")}</p>
        <button type="button" class="template-apply-layer-delete" data-layer-delete="${escapeHtml(layer.id)}"${layer.locked ? " disabled" : ""}>删除图层</button>
      </section>`;
  }

  function createTemplateLayerState(layers = []) {
    return (Array.isArray(layers) ? layers : []).map((layer) => ({
      ...layer,
      visible: layer.visible !== false,
      locked: layer.locked === true
    }));
  }

  function toggleTemplateLayerVisibility(layers = [], layerId) {
    return (Array.isArray(layers) ? layers : []).map((layer) => (
      layer.id === layerId ? { ...layer, visible: layer.visible === false } : { ...layer }
    ));
  }

  function toggleTemplateLayerLock(layers = [], layerId) {
    return (Array.isArray(layers) ? layers : []).map((layer) => (
      layer.id === layerId ? { ...layer, locked: !layer.locked } : { ...layer }
    ));
  }

  function createTemplateCanvasState(layers = []) {
    return createTemplateLayerState(layers).map((layer) => ({
      ...layer,
      x: Number(layer.x) || 0,
      y: Number(layer.y) || 0,
      width: Number(layer.width) || 10,
      height: Number(layer.height) || 10
    }));
  }

  function moveTemplateCanvasLayer(layers = [], layerId, deltaX = 0, deltaY = 0) {
    return (Array.isArray(layers) ? layers : []).map((layer) => {
      if (layer.id !== layerId || layer.locked || layer.isCanvasBackground) return { ...layer };
      return {
        ...layer,
        x: Math.max(0, Math.min(100 - layer.width, layer.x + Number(deltaX || 0))),
        y: Math.max(0, Math.min(100 - layer.height, layer.y + Number(deltaY || 0)))
      };
    });
  }

  function scaleTemplateCanvasLayer(layers = [], layerId, scalePercent = 100) {
    const scale = Math.max(10, Math.min(300, Number(scalePercent) || 100)) / 100;
    return (Array.isArray(layers) ? layers : []).map((layer) => {
      if (layer.id !== layerId || layer.locked || layer.isCanvasBackground) return { ...layer };
      const width = Math.max(5, Math.min(100, layer.width * scale));
      const height = Math.max(5, Math.min(100, layer.height * scale));
      const centerX = layer.x + layer.width / 2;
      const centerY = layer.y + layer.height / 2;
      return {
        ...layer,
        x: Math.max(0, Math.min(100 - width, centerX - width / 2)),
        y: Math.max(0, Math.min(100 - height, centerY - height / 2)),
        width,
        height,
        ...(layer.type === "text" ? { textStyle: { ...layer.textStyle, fontSize: Number(layer.textStyle.fontSize) * width / layer.width } } : {})
      };
    });
  }

  function resizeTemplateCanvasLayer(layers = [], layerId, handle = "se", deltaX = 0, deltaY = 0) {
    return (Array.isArray(layers) ? layers : []).map((layer) => {
      if (layer.id !== layerId || layer.locked || layer.type === "background") return { ...layer };
      const horizontalDirection = handle.includes("e") ? 1 : -1;
      const verticalDirection = handle.includes("s") ? 1 : -1;
      const horizontalScaleDelta = horizontalDirection * Number(deltaX || 0) / layer.width;
      const verticalScaleDelta = verticalDirection * Number(deltaY || 0) / layer.height;
      const scaleDelta = Math.abs(horizontalScaleDelta) >= Math.abs(verticalScaleDelta)
        ? horizontalScaleDelta
        : verticalScaleDelta;
      const anchorX = handle.includes("w") ? layer.x + layer.width : layer.x;
      const anchorY = handle.includes("n") ? layer.y + layer.height : layer.y;
      const maximumScaleX = handle.includes("w") ? anchorX / layer.width : (100 - anchorX) / layer.width;
      const maximumScaleY = handle.includes("n") ? anchorY / layer.height : (100 - anchorY) / layer.height;
      const minimumScale = Math.max(5 / layer.width, 5 / layer.height);
      const scale = Math.max(minimumScale, Math.min(Math.min(maximumScaleX, maximumScaleY), 1 + scaleDelta));
      const width = layer.width * scale;
      const height = layer.height * scale;
      return {
        ...layer,
        x: handle.includes("w") ? anchorX - width : anchorX,
        y: handle.includes("n") ? anchorY - height : anchorY,
        width,
        height,
        scalePercent: (Number(layer.scalePercent) || 100) * scale,
        ...(layer.type === "text" ? { textStyle: { ...layer.textStyle, fontSize: Number(layer.textStyle.fontSize) * scale } } : {})
      };
    });
  }

  function reorderTemplateCanvasLayer(layers = [], layerId, direction) {
    const next = (Array.isArray(layers) ? layers : []).map((layer) => ({ ...layer }));
    const index = next.findIndex((layer) => layer.id === layerId);
    if (index < 0 || next[index].locked || next[index].type === "background") return next;
    if (next[index].isCanvasBackground) return next;
    const targetIndex = direction === "raise" ? index + 1 : direction === "lower" ? index - 1 : index;
    const minimumIndex = next.findIndex((layer) => layer.type !== "background" && !layer.isCanvasBackground);
    if (targetIndex < minimumIndex || targetIndex >= next.length || targetIndex === index) return next;
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    return next;
  }

  function removeTemplateCanvasLayer(layers = [], layerId) {
    return (Array.isArray(layers) ? layers : []).filter((layer) => (
      layer.id !== layerId || layer.type === "background" || layer.locked
    ));
  }

  function updateTemplateCanvasLayer(layers = [], layerId, changes = {}) {
    return (Array.isArray(layers) ? layers : []).map((layer) => (
      layer.id === layerId ? { ...layer, ...changes, id: layer.id } : { ...layer }
    ));
  }

  function buildTemplateCanvasExportPlan(layers = [], size = 1024) {
    const outputSize = Math.max(1, Number(size) || 1024);
    return (Array.isArray(layers) ? layers : [])
      .filter((layer) => layer.visible !== false && (layer.type === "background" || layer.type === "text" || layer.assetUrl))
      .map((layer) => ({
        id: layer.id,
        type: layer.type,
        assetUrl: layer.assetUrl || "",
        ...(layer.type === "text" ? { text: layer.text, textStyle: { ...DEFAULT_CANVAS_TEXT_STYLE, ...layer.textStyle } } : {}),
        ...(layer.isCanvasBackground ? { fit: "cover" } : {}),
        x: outputSize * (Number(layer.x) || 0) / 100,
        y: outputSize * (Number(layer.y) || 0) / 100,
        width: outputSize * (Number(layer.width) || 0) / 100,
        height: outputSize * (Number(layer.height) || 0) / 100
      }));
  }

  function buildTemplateLayerPrompt(layer = {}) {
    return String(layer.prompt || "").trim();
  }

  async function runTemplateLayerGeneration({
    layer,
    template,
    pageIndex = 0,
    generationApi,
    modelConfig = {},
    fetchImage = (...args) => fetch(...args),
    prepareFile,
    randomUUID = () => crypto.randomUUID(),
    onProgress = () => {}
  } = {}) {
    if (!String(layer?.prompt || "").trim()) throw new Error("请先填写希望如何修改这个图层。");
    if (!layer?.assetUrl) throw new Error("当前图层没有可用图片。");
    if (!generationApi?.createTask || !generationApi?.createAssets || !generationApi?.createGeneration || !generationApi?.pollJob) {
      throw new Error("生图服务尚未连接。");
    }
    if (typeof prepareFile !== "function") throw new Error("图层图片处理服务尚未连接。");
    const prompt = buildTemplateLayerPrompt(layer);
    const layerResponse = await fetchImage(layer.assetUrl);
    if (!layerResponse?.ok) throw new Error("当前图层图片读取失败");
    const layerFile = await prepareFile(
      await layerResponse.blob(),
      `template-layer-${pageIndex + 1}-${layer.id}.png`
    );
    const clientSubmissionId = randomUUID();
    const task = await generationApi.createTask({
      clientSubmissionId,
      title: `模板图层生成 · ${template?.title || "模板"} · ${layer.name || "素材"}`,
      productName: layer.referenceFileName || layer.name || "模板素材",
      platform: "TEMU",
      prompt,
      imageTypes: ["selling_point"],
      layoutRequirement: "reference"
    });
    const assets = await generationApi.createAssets(task.id, [
      { localFile: layerFile, type: "reference_layout", sortOrder: 0 },
      ...(layer.referenceFile ? [{ localFile: layer.referenceFile, type: "product_standard", sortOrder: 1 }] : [])
    ]);
    const generation = await generationApi.createGeneration(task, assets, {
      prompt,
      requestedCount: 1,
      imageType: "selling_point",
      size: "1:1",
      modelConfig,
      preservedElements: ["subject_shape", "logo_text"],
      assistScopes: ["selected_layer"],
      idempotencyKey: `${clientSubmissionId}:layer-generation`
    });
    if (!generation?.job?.id) throw new Error("后端未返回图层生图任务");
    const completed = await generationApi.pollJob({
      jobId: generation.job.id,
      onUpdate: (detail) => onProgress(Number(detail?.job?.progress || 0), detail)
    });
    if (completed?.job?.status !== "succeeded") {
      throw new Error(lifecycle.slotStatusCopy({ ...completed?.job?.slots?.[0], status: "failed" }));
    }
    const version = (Array.isArray(completed.versions) ? completed.versions : []).find((entry) => entry?.assetId);
    const asset = (Array.isArray(completed.assets) ? completed.assets : []).find((entry) => entry.id === version?.assetId);
    const rawUrl = asset?.thumbnailUrl || asset?.url || "";
    if (!rawUrl) throw new Error("生成完成但没有返回图层图片");
    return {
      imageUrl: generationApi.assetUrl ? generationApi.assetUrl(rawUrl) : rawUrl,
      prompt,
      task,
      generation: completed
    };
  }

  function renderTemplateCanvasLayers(layers = [], selectedId = "") {
    const selected = layers.find((layer) => layer.id === selectedId && layer.visible !== false && layer.type !== "background");
    const objects = layers.filter((layer) => layer.visible !== false).map((layer, index) => `
      <div class="template-apply-layer-object${layer.id === selectedId ? " is-selected" : ""}${layer.type === "background" ? " is-background" : ""}${layer.isCanvasBackground ? " is-image-background" : ""}${layer.editable && !layer.locked ? " is-movable" : " is-fixed"}"
        data-canvas-layer-id="${escapeHtml(layer.id)}"
        style="left:${layer.x}%;top:${layer.y}%;width:${layer.width}%;height:${layer.height}%;z-index:${index + 1};">
        ${layer.type === "text" || layer.assetUrl ? `<img src="${escapeHtml(layer.type === "text" ? canvasTextPreview(layer) : layer.assetUrl)}" alt="${escapeHtml(layer.type === "text" ? layer.text : layer.name)}" draggable="false">` : ""}
      </div>`).join("");
    return objects + (selected ? `<div class="template-apply-canvas-selection" data-canvas-selection-id="${escapeHtml(selected.id)}" style="left:${selected.x}%;top:${selected.y}%;width:${selected.width}%;height:${selected.height}%;z-index:${layers.length + 1}">${!selected.locked && !selected.isCanvasBackground ? ["nw", "ne", "sw", "se"].map((handle) => `<i class="template-apply-layer-resize-handle is-${handle}" data-layer-resize-handle="${handle}" aria-hidden="true"></i>`).join("") : ""}</div>` : "");
  }

  function createTemplateApplyState(initial = {}, onChange = () => {}) {
    let value = {
      selectedTemplateId: null,
      filter: "all",
      ...initial
    };
    return {
      get() { return { ...value }; },
      update(changes = {}) {
        value = { ...value, ...changes };
        onChange(value);
        return { ...value };
      },
      capture() { return { ...value }; },
      restore(next = {}) {
        value = { ...value, ...next };
        return { ...value };
      }
    };
  }

  function renderTemplateGallery(templates, selectedId = null) {
    return templates.map((template) => `
      <button type="button" class="template-apply-gallery-item${template.id === selectedId ? " is-selected" : ""}" data-template-id="${escapeHtml(template.id)}" aria-label="选择模板 ${escapeHtml(template.title)}">
        <img src="${escapeHtml(template.cover || "")}" alt="" loading="lazy">
      </button>`).join("");
  }

  function renderTemplatePages(template) {
    const pages = Array.isArray(template?.pages) && template.pages.length ? template.pages : [template?.cover];
    return pages.filter(Boolean).map((image, index) => `
      <button type="button" class="template-apply-modal-page" data-template-page-index="${index}" aria-label="预览 ${escapeHtml(template.title)} 第 ${index + 1} 张">
        <img src="${escapeHtml(image)}" alt="${escapeHtml(template.title)} 第 ${index + 1} 张" loading="lazy">
        <span>单独预览</span>
      </button>`).join("");
  }

  function renderTemplatePagePreview(template, index) {
    const pages = Array.isArray(template?.pages) && template.pages.length ? template.pages : [template?.cover];
    const pageIndex = Math.max(0, Math.min(Number(index) || 0, pages.length - 1));
    return {
      image: pages[pageIndex] || "",
      label: `${template?.title || "模板"} · 第 ${pageIndex + 1} 张`,
      index: pageIndex
    };
  }

  function renderTemplateSetWorkspace(template, pageIndex = 0, canvasLayers = null, selectedCanvasLayerId = "") {
    const pages = Array.isArray(template?.pages) && template.pages.length ? template.pages : [template?.cover];
    const usablePages = pages.filter(Boolean);
    const materials = Array.isArray(template?.materials) ? template.materials.filter((material) => material?.url) : [];
    const safeIndex = Math.max(0, Math.min(Number(pageIndex) || 0, Math.max(usablePages.length - 1, 0)));
    const image = usablePages[safeIndex] || "";
    return {
      title: template?.title || "套图工作台",
      meta: `${usablePages.length} 张页面 · 固定元素在整套图中共用`,
      image,
      index: safeIndex,
      pageCount: usablePages.length,
      materialCount: materials.length,
      materials: materials.length ? materials.map((material, index) => `
        <button type="button" class="template-apply-set-material" data-template-material-index="${index}" aria-label="添加素材 ${index + 1}">
          <img src="${escapeHtml(material.url)}" alt="模板素材 ${index + 1}" loading="lazy">
          <span>${String(index + 1).padStart(2, "0")}</span>
        </button>`).join("") : '<div class="template-apply-set-material-empty">当前模板暂无专属素材</div>',
      canvas: Array.isArray(canvasLayers) ? renderTemplateCanvasLayers(canvasLayers, selectedCanvasLayerId) : "",
      pageRail: usablePages.map((page, index) => `
        <button type="button" class="template-apply-set-page${index === safeIndex ? " is-active" : ""}" data-set-page-index="${index}" aria-label="查看第 ${index + 1} 张">
          <img src="${escapeHtml(page)}" alt="第 ${index + 1} 张" loading="lazy">
          <span>${String(index + 1).padStart(2, "0")}</span>
        </button>`).join(""),
      elements: templateApplyFixedElements.map((element) => `
        <button type="button" class="template-apply-set-element" disabled>
          <span class="template-apply-set-element-icon">${escapeHtml(element.label.slice(0, 1))}</span>
          <span><strong>${escapeHtml(element.label)}</strong><small>${escapeHtml(element.description)}</small></span>
          <em>待接入</em>
        </button>`).join(""),
      layers: Array.isArray(canvasLayers) ? renderTemplateLayers(canvasLayers, selectedCanvasLayerId) : templateApplyFixedElements.map((element) => `
        <div class="template-apply-set-layer-item is-placeholder">
          <span>${escapeHtml(element.label)}</span><small>—</small>
        </div>`).join(""),
      layerEditor: Array.isArray(canvasLayers)
        ? renderTemplateLayerEditor(canvasLayers.find((layer) => layer.id === selectedCanvasLayerId))
        : renderTemplateLayerEditor(null)
    };
  }

  function mergeTemplateLibraries(baseTemplates = [], importedTemplates = []) {
    const merged = (Array.isArray(baseTemplates) ? baseTemplates : []).map((template) => ({
      ...template,
      pages: Array.isArray(template.pages) ? [...template.pages] : [],
      materials: Array.isArray(template.materials) ? [...template.materials] : []
    }));
    (Array.isArray(importedTemplates) ? importedTemplates : []).forEach((template) => {
      const existing = merged.find((entry) => entry.id === template.id);
      if (!existing) {
        merged.push({
          ...template,
          pages: Array.isArray(template.pages) ? [...template.pages] : [],
          materials: Array.isArray(template.materials) ? [...template.materials] : []
        });
        return;
      }
      const pages = [...existing.pages];
      (Array.isArray(template.pages) ? template.pages : []).forEach((page) => {
        if (!pages.includes(page)) pages.push(page);
      });
      existing.pages = pages;
      const materials = [...existing.materials];
      (Array.isArray(template.materials) ? template.materials : []).forEach((material) => {
        const key = material?.sourceFile || material?.url || JSON.stringify(material);
        if (!materials.some((entry) => (entry?.sourceFile || entry?.url || JSON.stringify(entry)) === key)) materials.push(material);
      });
      existing.materials = materials;
      existing.cover = existing.cover || template.cover || pages[0] || "";
    });
    return merged;
  }

  function mount({ root, templates = IMPORTED_TEMPLATES, generationApi = null, libraryApi = null, imageModelSelection = null, ownerKey = "guest" } = {}) {
    if (!root) return null;
    let allTemplates = Array.isArray(templates) ? templates.map((template) => ({ ...template })) : [];
    const storageKey = `frame:material-canvases:v1:${ownerKey}`;
    let savedCanvasDraft = null;
    let canvasStorageMessage = "";
    let canvasSaveTimer;
    let destroyed = false;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved?.version === 1 && Array.isArray(saved.canvasDocuments) && saved.canvasDocuments.length
        && saved.canvasLayers && typeof saved.canvasLayers === "object"
        && saved.canvasDocuments.every((doc) => typeof doc.id === "string" && typeof doc.name === "string")
        && saved.canvasDocuments.some((doc) => doc.id === saved.activeCanvasId)) {
        Object.values(saved.canvasLayers).forEach((layers) => {
          if (!Array.isArray(layers)) return;
          layers.forEach((layer) => {
            if (layer.generating) layer.generationStatus = "上次生成未恢复，可重新生成此图层。";
            else if (layer.referenceFileName) layer.generationStatus = "参考文件未保存在草稿中，请重新上传参考图。";
            layer.generating = false;
            layer.referenceFileName = "";
          });
        });
        savedCanvasDraft = saved;
      }
    } catch (error) {
      canvasStorageMessage = "本机草稿暂时无法读取，本次仍可编辑和导出。";
    }
    const firstCanvasId = savedCanvasDraft?.activeCanvasId || crypto.randomUUID();
    const state = createTemplateApplyState({
      shades: [],
      productSelected: false,
      productFile: null,
      productFileName: "",
      selectedPageIndexes: [],
      pageDrafts: {},
      pageAnnotations: {},
      pageTextAnnotations: {},
      pageEdits: {},
      generatedPages: {},
      canvasDocuments: savedCanvasDraft?.canvasDocuments || [{ id: firstCanvasId, name: "画布 1" }],
      activeCanvasId: firstCanvasId,
      canvasLayers: savedCanvasDraft?.canvasLayers || {},
      selectedCanvasLayerIds: savedCanvasDraft?.selectedCanvasLayerIds || {},
      materialSourceId: "all",
      textStyles: savedCanvasDraft?.textStyles || [],
      libraryKind: "images",
      fontSourceId: "all",
      fontPreviewText: "ABCD",
      lipColorMode: "keep",
      lipColorValue: "",
      lipPanels: Array.from({ length: 4 }, () => ({ mode: "keep", value: "" })),
      textMode: "keep",
      textOverride: "",
      workflowStatus: "上传产品图后，可添加多个色号。"
    }, () => {
      if (destroyed) return;
      clearTimeout(canvasSaveTimer);
      canvasSaveTimer = setTimeout(saveCanvasDraft, 200);
    });
    const gallery = root.querySelector("#templateApplyGallery");
    const filters = root.querySelector("#templateApplyFilters");
    const templateApplyShell = root.querySelector(".template-apply-shell");
    const modal = root.querySelector("#templateApplyModal");
    const modalContent = root.querySelector(".template-apply-modal-content");
    const modalGallery = root.querySelector("#templateApplyModalGallery");
    const modalTitle = root.querySelector("#templateApplyModalTitle");
    const modalClose = root.querySelector("#templateApplyModalClose");
    const setWorkspace = root.querySelector("#templateApplySetWorkspace");
    const setWorkspaceTitle = root.querySelector("#templateApplySetWorkspaceTitle");
    const setWorkspaceMeta = root.querySelector("#templateApplySetWorkspaceMeta");
    const setPageRail = root.querySelector("#templateApplySetPageRail");
    const setPageCount = root.querySelector("#templateApplySetPageCount");
    const setMaterialCount = root.querySelector("#templateApplySetMaterialCount");
    const setMaterials = root.querySelector("#templateApplySetMaterials");
    const setCanvas = root.querySelector("#templateApplySetCanvas");
    const setCanvasImage = root.querySelector("#templateApplySetCanvasImage");
    const setCanvasLayers = root.querySelector("#templateApplySetCanvasLayers");
    const setCanvasLabel = root.querySelector("#templateApplySetCanvasLabel");
    const setExport = root.querySelector("#templateApplySetExport");
    const setFooterStatus = root.querySelector("#templateApplySetFooterStatus");
    const setLayerList = root.querySelector("#templateApplySetLayerList");
    const setLayerEditor = root.querySelector("#templateApplySetLayerEditor");
    const setBack = root.querySelector("#templateApplySetBack");
    const canvasSelect = root.querySelector("#templateApplyCanvasSelect");
    const canvasName = root.querySelector("#templateApplyCanvasName");
    const canvasNew = root.querySelector("#templateApplyCanvasNew");
    const canvasOpen = root.querySelector("#templateApplyCanvasOpen");
    const materialSource = root.querySelector("#templateApplyMaterialSource");
    const canvasCopy = root.querySelector("#templateApplyCanvasCopy");
    const canvasPaste = root.querySelector("#templateApplyCanvasPaste");
    const canvasUpload = root.querySelector("#templateApplyCanvasUpload");
    const canvasText = root.querySelector("#templateApplyCanvasText");
    const imageLibrary = root.querySelector("#templateApplyImageLibrary");
    const fontLibrary = root.querySelector("#templateApplyFontLibrary");
    const fontSource = root.querySelector("#templateApplyFontSource");
    const fontPreview = root.querySelector("#templateApplyFontPreview");
    const fontCards = root.querySelector("#templateApplyFontCards");
    let copiedCanvasLayer = null;
    const productInput = root.querySelector("#templateApplyProductInput");
    const productName = root.querySelector("#templateApplyProductName");
    const productPreview = root.querySelector("#templateApplyProductPreview");
    const productPreviewImage = root.querySelector("#templateApplyProductPreviewImage");
    const productPreviewName = root.querySelector("#templateApplyProductPreviewName");
    const productPaste = root.querySelector("#templateApplyProductPaste");
    const workflowSummary = root.querySelector("#templateApplyWorkflowSummary");
    const shadeInput = root.querySelector("#templateApplyShadeInput");
    const addShadeButton = root.querySelector("#templateApplyAddShade");
    const shadeList = root.querySelector("#templateApplyShadeList");
    const workflowSubmit = root.querySelector("#templateApplyWorkflowSubmit");
    const workflowStatus = root.querySelector("#templateApplyWorkflowStatus");
    const selectedCount = root.querySelector("#templateApplySelectedCount");
    const generatedResults = root.querySelector("#templateApplyOutputResults");
    const generatedResultsGrid = root.querySelector("#templateApplyOutputGrid");
    const pagePreview = root.querySelector("#templateApplyPagePreview");
    const pagePreviewClose = root.querySelector("#templateApplyPagePreviewClose");
    const pagePreviewImage = root.querySelector("#templateApplyPagePreviewImage");
    const annotationCanvas = root.querySelector("#templateApplyAnnotationCanvas");
    const annotationTextLayer = root.querySelector("#templateApplyAnnotationTextLayer");
    const annotationModeButton = root.querySelector("#templateApplyAnnotationMode");
    const annotationCommentToggle = root.querySelector("#templateApplyAnnotationCommentToggle");
    const annotationRemoveBackground = root.querySelector("#templateApplyAnnotationRemoveBackground");
    const annotationEraser = root.querySelector("#templateApplyAnnotationEraser");
    const annotationBrushSizeButton = root.querySelector("#templateApplyAnnotationBrushSize");
    const annotationUndo = root.querySelector("#templateApplyAnnotationUndo");
    const annotationClear = root.querySelector("#templateApplyAnnotationClear");
    const annotationBrushColorInput = root.querySelector("#templateApplyAnnotationBrushColor");
    const annotationTextColorInput = root.querySelector("#templateApplyAnnotationTextColor");
    const annotationBrushSizeInput = root.querySelector("#templateApplyAnnotationBrushSizeInput");
    const pagePreviewTitle = root.querySelector("#templateApplyPagePreviewTitle");
    const pagePreviewLabel = root.querySelector("#templateApplyPagePreviewLabel");
    const pagePreviewStatus = root.querySelector("#templateApplyPagePreviewStatus");
    const pageProductName = root.querySelector("#templateApplyPageProductName");
    const pageProductPaste = root.querySelector("#templateApplyPageProductPaste");
    const lipColorMode = root.querySelector("#templateApplyLipColorMode");
    const lipColorInput = root.querySelector("#templateApplyLipColorInput");
    const lipPanelOptions = root.querySelector("#templateApplyLipPanelOptions");
    const textMode = root.querySelector("#templateApplyTextMode");
    const textInput = root.querySelector("#templateApplyTextInput");
    const singleGenerate = root.querySelector("#templateApplySingleGenerate");
    const batchGenerate = root.querySelector("#templateApplyBatchGenerate");
    const refreshButton = root.querySelector("#templateApplyRefresh");
    const refreshStatus = root.querySelector("#templateApplyRefreshStatus");
    let productObjectUrl = "";
    let annotationHistory = [];
    let annotationDrawing = false;
    let annotationLoadToken = 0;
    let annotationMode = "draw";
    let annotationBrushSize = Number(annotationBrushSizeInput.value) || 12;
    let annotationBrushColor = annotationBrushColorInput.value || "#e5404c";
    let annotationTextColor = annotationTextColorInput.value || "#e5404c";
    let canvasDrag = null;

    root.insertBefore(setWorkspace, modal);
    setWorkspace.classList.add("template-apply-set-view");

    function visibleTemplates() {
      const current = state.get();
      const enabledTemplates = allTemplates.filter((template) => template.enabled !== false);
      return current.filter === "all" ? enabledTemplates : enabledTemplates.filter((template) => template.category === current.filter);
    }

    function render() {
      const current = state.get();
      const visible = visibleTemplates();
      gallery.innerHTML = renderTemplateGallery(visible, current.selectedTemplateId);
      filters.querySelectorAll("[data-template-filter]").forEach((button) => {
        button.classList.toggle("is-active", button.dataset.templateFilter === current.filter);
      });
      renderWorkflow();
    }

    function renderGeneratedResults() {
      const current = state.get();
      const prefix = `${current.selectedTemplateId}:`;
      const entries = Object.entries(current.generatedPages || {})
        .filter(([key, result]) => key.startsWith(prefix) && result?.url)
        .sort(([left], [right]) => Number(left.slice(prefix.length)) - Number(right.slice(prefix.length)));
      generatedResults.hidden = entries.length === 0;
      generatedResultsGrid.innerHTML = entries.map(([key, result]) => {
        const pageIndex = Number(key.slice(prefix.length));
        return `
          <article class="template-apply-generated-result">
            <span>第 ${pageIndex + 1} 张</span>
            <img src="${escapeHtml(result.url)}" alt="第 ${pageIndex + 1} 张生成结果">
          </article>`;
      }).join("");
      modalGallery.querySelectorAll("[data-template-page-index]").forEach((page) => {
        const pageIndex = Number(page.dataset.templatePageIndex);
        const result = current.generatedPages?.[`${current.selectedTemplateId}:${pageIndex}`];
        const image = page.querySelector("img");
        if (!image || !result?.url) return;
        image.src = result.url;
        image.alt = `第 ${pageIndex + 1} 张生成结果`;
        page.classList.add("has-generated-result");
      });
    }

    function renderWorkflow() {
      const current = state.get();
      shadeList.innerHTML = renderShadeList(current.shades);
      workflowStatus.textContent = current.workflowStatus;
      selectedCount.textContent = `已选 ${current.selectedPageIndexes.length} 张`;
      lipColorMode.value = current.lipColorMode;
      lipColorInput.disabled = current.lipColorMode !== "custom";
      lipColorInput.value = current.lipColorValue || "";
      lipPanelOptions.innerHTML = renderLipPanelOptions(current.lipPanels);
      textMode.value = current.textMode;
      textInput.hidden = current.textMode !== "custom";
      textInput.value = current.textOverride || "";
      pageProductName.textContent = current.productFileName || "未上传";
      batchGenerate.textContent = current.selectedPageIndexes.includes(current.currentPageIndex)
        ? "取消生成这张"
        : "选择生成这张";
      renderGeneratedResults();
    }

    function selectTemplate(id) {
      state.update({ selectedTemplateId: id });
      render();
    }

    async function loadImportedLibrary() {
      if (typeof libraryApi?.list !== "function") return;
      try {
        const result = await libraryApi.list();
        allTemplates = mergeTemplateLibraries(IMPORTED_TEMPLATES, result?.templates);
        render();
      } catch (error) {
        if (refreshStatus) refreshStatus.textContent = `读取新增图库失败：${error.message}`;
      }
    }

    async function refreshImportedLibrary() {
      if (typeof libraryApi?.refresh !== "function") {
        if (refreshStatus) refreshStatus.textContent = "当前环境未配置图库更新服务";
        return;
      }
      if (refreshButton) refreshButton.disabled = true;
      if (refreshStatus) refreshStatus.textContent = "正在扫描 TEMU 爆款积累…";
      try {
        const result = await libraryApi.refresh();
        allTemplates = mergeTemplateLibraries(IMPORTED_TEMPLATES, result?.templates);
        render();
        if (refreshStatus) refreshStatus.textContent = result.addedImages || result.addedMaterials
          ? `已新增 ${result.addedTemplates} 个模板、${result.addedImages} 张图片`
          : "图库已是最新，没有重复导入";
      } catch (error) {
        if (refreshStatus) refreshStatus.textContent = `更新失败：${error.message}`;
      } finally {
        if (refreshButton) refreshButton.disabled = false;
      }
    }

    function saveCanvasDraft() {
      clearTimeout(canvasSaveTimer);
      const current = state.get();
      try {
        localStorage.setItem(storageKey, JSON.stringify({
          version: 1,
          canvasDocuments: current.canvasDocuments,
          activeCanvasId: current.activeCanvasId,
          canvasLayers: current.canvasLayers,
          selectedCanvasLayerIds: current.selectedCanvasLayerIds,
          textStyles: current.textStyles
        }, (key, value) => key === "referenceFile" ? undefined : value));
        canvasStorageMessage = "";
      } catch (error) {
        canvasStorageMessage = "本机草稿保存失败，请先导出图片，避免刷新后丢失修改。";
        setFooterStatus.textContent = canvasStorageMessage;
      }
    }

    function canvasKey() {
      return state.get().activeCanvasId;
    }

    function currentSourceTemplate() {
      return allTemplates.find((entry) => entry.id === state.get().selectedTemplateId)
        || { id: "independent", title: "自由画布", pages: [], materials: [] };
    }

    function availableMaterials() {
      const sourceId = state.get().materialSourceId;
      const entries = [];
      allTemplates.filter((template) => template.enabled !== false && (sourceId === "all" || template.id === sourceId)).forEach((template) => {
        (template.materials || []).filter((material) => material?.url).forEach((material) => {
          entries.push({ ...material, sourceTemplateId: template.id, sourceTemplateTitle: template.title });
        });
      });
      return entries;
    }

    function fontLibraryStyles() {
      return [...CANVAS_TEXT_PRESETS.map((entry) => ({ ...entry, match: "built-in" })),
        ...getTemplateTextStyles(allTemplates), ...state.get().textStyles.map((entry) => ({ ...entry, personal: true }))];
    }

    function renderFontCards() {
      const current = state.get();
      const context = selectedCanvasContext();
      const styles = fontLibraryStyles().filter((entry) => current.fontSourceId === "all"
        || (current.fontSourceId === "mine" ? entry.personal : entry.sourceTemplateId === current.fontSourceId));
      if (current.libraryKind === "fonts") setMaterialCount.textContent = `${styles.length} 项`;
      fontCards.innerHTML = styles.length ? styles.map((entry) => {
        const style = { ...DEFAULT_CANVAS_TEXT_STYLE, ...entry.style };
        const color = parseInt(style.color.slice(1), 16);
        const light = ((color >> 16) & 255) * 0.3 + ((color >> 8) & 255) * 0.59 + (color & 255) * 0.11 > 170;
        const preview = canvasTextPreview({ text: current.fontPreviewText || "ABCD", width: 100, height: 36,
          textStyle: { ...style, fontSize: 180, align: "center" } });
        return `<article class="template-apply-font-card">
          <button type="button" data-template-type-style="${escapeHtml(entry.id)}"${context.layer?.type === "text" && context.layer.locked ? " disabled" : ""}>
            <img src="${preview}" alt="${escapeHtml(entry.name)} 字体预览" style="background:${light ? "#55484a" : "#ffffff"}">
            <strong>${escapeHtml(entry.name)}</strong>
            <small>${entry.personal ? "我的样式 · " : ""}${entry.match === "approximate" ? "近似匹配" : "可编辑样式"}</small>
          </button>
          ${entry.referenceUrl ? `<a class="template-apply-font-reference" href="${escapeHtml(entry.referenceUrl)}" target="_blank" rel="noopener" aria-label="查看 ${escapeHtml(entry.sourceText)} 原图参考"><svg viewBox="${entry.crop.join(" ")}" aria-hidden="true"><image href="${escapeHtml(entry.referenceUrl)}" x="0" y="0" width="100" height="100"/></svg><span>原图：${escapeHtml(entry.sourceText)}</span></a>` : ""}
        </article>`;
      }).join("") : '<p class="template-apply-set-material-empty">暂无可复用的文字样式；只含产品照片或包装标识的模板不生成标题样式。</p>';
    }

    function renderFontLibrary() {
      const current = state.get();
      imageLibrary.hidden = current.libraryKind === "fonts";
      fontLibrary.hidden = current.libraryKind !== "fonts";
      root.querySelectorAll("[data-canvas-library]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.canvasLibrary === current.libraryKind)));
      fontSource.innerHTML = '<option value="all">全部字体样式</option><option value="mine">我的样式</option>'
        + allTemplates.filter((template) => template.enabled !== false).map((template) => `<option value="${escapeHtml(template.id)}">${escapeHtml(template.title)}</option>`).join("");
      fontSource.value = current.fontSourceId;
      fontPreview.value = current.fontPreviewText;
      if (current.libraryKind === "fonts") renderFontCards();
      else setMaterialCount.textContent = `${availableMaterials().length} 项`;
    }

    function getCanvasLayers(template, pageIndex) {
      const key = canvasKey();
      const current = state.get().canvasLayers?.[key];
      if (Array.isArray(current) && current.length) return current;
      const layers = createTemplateCanvasState([{
        id: "canvas-background",
        name: "白色背景",
        type: "background",
        editable: false,
        locked: true,
        visible: true,
        x: 0,
        y: 0,
        width: 100,
        height: 100
      }]);
      state.update({ canvasLayers: { ...state.get().canvasLayers, [key]: layers } });
      return layers;
    }

    function addMaterialToCanvas(template, pageIndex, materialIndex, position) {
      const material = availableMaterials()[materialIndex];
      if (!material?.url) return;
      addCanvasImage(material.url, { ...material, ...position });
    }

    function addCanvasImage(url, options = {}) {
      if (destroyed) return;
      const template = currentSourceTemplate();
      const pageIndex = state.get().currentPageIndex || 0;
      const key = options.canvasId || canvasKey();
      const layers = state.get().canvasLayers[key] || getCanvasLayers(template, pageIndex);
      const materialNumber = layers.filter((layer) => layer.type === "material").length + 1;
      const layer = {
        id: crypto.randomUUID(),
        name: `素材 ${String(materialNumber).padStart(2, "0")}`,
        type: "material",
        assetUrl: url,
        sourceTemplateId: options.sourceTemplateId || "",
        sourceTemplateTitle: options.sourceTemplateTitle || "本地上传",
        sourceFile: options.sourceFile || "",
        editable: true,
        locked: false,
        visible: true,
        x: options.x ?? 10 + ((materialNumber - 1) % 3) * 8,
        y: options.y ?? 10 + ((materialNumber - 1) % 3) * 8,
        width: 40,
        height: 40,
        scalePercent: 100,
        prompt: "",
        referenceFile: null,
        referenceFileName: "",
        generationStatus: ""
      };
      const nextLayers = [...layers, layer];
      state.update({
        canvasLayers: { ...state.get().canvasLayers, [key]: nextLayers },
        selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [key]: layer.id }
      });
      if (canvasKey() === key) renderSetWorkspace(currentSourceTemplate(), state.get().currentPageIndex || 0);
      const image = new Image();
      image.onload = () => {
        if (destroyed) return;
        const width = image.naturalWidth >= image.naturalHeight ? 40 : 40 * image.naturalWidth / image.naturalHeight;
        const height = image.naturalHeight >= image.naturalWidth ? 40 : 40 * image.naturalHeight / image.naturalWidth;
        const existing = state.get().canvasLayers[key] || [];
        const currentLayer = existing.find((item) => item.id === layer.id);
        if (!currentLayer || currentLayer.isCanvasBackground || currentLayer.width !== layer.width || currentLayer.height !== layer.height
          || currentLayer.x !== layer.x || currentLayer.y !== layer.y) return;
        const fitted = updateTemplateCanvasLayer(existing, layer.id, { width, height,
          x: Math.max(0, Math.min(100 - width, layer.x)), y: Math.max(0, Math.min(100 - height, layer.y)) });
        state.update({ canvasLayers: { ...state.get().canvasLayers, [key]: fitted } });
        if (canvasKey() === key) renderSetWorkspace(currentSourceTemplate(), state.get().currentPageIndex || 0);
      };
      image.src = url;
    }

    function updateCanvasLayer(template, pageIndex, layerId, changes, { render = true, canvasId = canvasKey() } = {}) {
      if (destroyed) return;
      const key = canvasId;
      const nextLayers = updateTemplateCanvasLayer(state.get().canvasLayers[key] || [], layerId, changes);
      state.update({ canvasLayers: { ...state.get().canvasLayers, [key]: nextLayers } });
      if (render && canvasKey() === key) renderSetWorkspace(currentSourceTemplate(), state.get().currentPageIndex || 0);
      return nextLayers.find((layer) => layer.id === layerId);
    }

    function selectedCanvasContext(layerId = "") {
      const current = state.get();
      const template = currentSourceTemplate();
      const pageIndex = current.currentPageIndex || 0;
      const key = template ? canvasKey() : "";
      const selectedId = layerId || current.selectedCanvasLayerIds?.[key] || "";
      const layers = template ? getCanvasLayers(template, pageIndex) : [];
      return { current, template, pageIndex, key, selectedId, layers, layer: layers.find((item) => item.id === selectedId) };
    }

    function renderCanvasLayerGeometry(layer) {
      const id = CSS.escape(layer.id);
      setCanvasLayers.querySelectorAll(`[data-canvas-layer-id="${id}"], [data-canvas-selection-id="${id}"]`).forEach((node) => {
        Object.assign(node.style, { left: `${layer.x}%`, top: `${layer.y}%`, width: `${layer.width}%`, height: `${layer.height}%` });
      });
      if (layer.type === "text") {
        const image = setCanvasLayers.querySelector(`[data-canvas-layer-id="${id}"] img`);
        if (image) {
          image.src = canvasTextPreview(layer);
          image.alt = layer.text;
        }
        const sizeInput = setLayerEditor.querySelector("[data-text-size]");
        if (sizeInput && root.ownerDocument.activeElement !== sizeInput) sizeInput.value = Math.round(layer.textStyle.fontSize);
      }
    }

    function applyLayerReferenceFile(file, layerId) {
      if (!file || !file.type?.startsWith("image/")) return;
      const context = selectedCanvasContext(layerId);
      if (!context.template || !context.layer || context.layer.type === "background") return;
      updateCanvasLayer(context.template, context.pageIndex, context.layer.id, {
        referenceFile: file,
        referenceFileName: file.name || "已粘贴参考图",
        generationStatus: "参考图已就绪，可输入提示词后生成。"
      });
    }

    async function generateCanvasLayer(layerId) {
      const context = selectedCanvasContext(layerId);
      const { template, pageIndex, layer } = context;
      if (!template || !layer || layer.type === "background" || !layer.assetUrl) return;
      const updateLayer = (changes) => updateCanvasLayer(template, pageIndex, layer.id, changes, { canvasId: context.key });
      if (!String(layer.prompt || "").trim()) {
        updateLayer({ generationStatus: "请先填写希望如何修改这个图层。" });
        return;
      }
      if (!generationApi?.createTask || !generationApi?.createAssets || !generationApi?.createGeneration || !generationApi?.pollJob) {
        updateLayer({ generationStatus: "生图服务尚未连接。" });
        return;
      }
      const providerSelect = setLayerEditor.querySelector("[data-layer-provider]");
      const modelSelect = setLayerEditor.querySelector("[data-layer-model]");
      const modelConfig = imageModelSelection?.resolveModelConfig?.(modelSelect)
        || { provider: providerSelect?.value || "apimart", model: modelSelect?.value || "gpt-image-2.5-flare" };
      updateLayer({ generating: true, generationStatus: "正在读取当前图层并提交生成…" });
      try {
        const result = await runTemplateLayerGeneration({
          layer,
          template,
          pageIndex,
          generationApi,
          modelConfig,
          prepareFile: rasterizeTemplateReference,
          onProgress: (progress) => {
            updateLayer({
              generating: true,
              generationStatus: `正在生成当前图层…${progress}%`
            });
          }
        });
        updateLayer({
          assetUrl: result.imageUrl,
          generating: false,
          generationStatus: "图层已生成并替换，可继续调整位置和大小。"
        });
      } catch (error) {
        updateLayer({
          generating: false,
          generationStatus: `生成失败：${error.message || "请稍后重试"}`
        });
      }
    }

    function loadCanvasExportImage(src) {
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("素材图片读取失败"));
        image.src = src;
      });
    }

    async function exportCurrentCanvas() {
      const context = selectedCanvasContext();
      if (!context.template) return;
      const outputSize = 1024;
      const plan = buildTemplateCanvasExportPlan(context.layers, outputSize);
      const output = document.createElement("canvas");
      output.width = outputSize;
      output.height = outputSize;
      const drawing = output.getContext("2d");
      drawing.fillStyle = "#ffffff";
      drawing.fillRect(0, 0, outputSize, outputSize);
      setExport.disabled = true;
      setExport.textContent = "正在导出…";
      setFooterStatus.textContent = "正在合并当前可见图层…";
      try {
        for (const item of plan) {
          if (item.type === "text") {
            drawTemplateCanvasText(drawing, item, outputSize);
            continue;
          }
          if (item.type === "background" || !item.assetUrl) continue;
          const image = await loadCanvasExportImage(item.assetUrl);
          const scale = item.fit === "cover"
            ? Math.max(item.width / image.naturalWidth, item.height / image.naturalHeight)
            : Math.min(item.width / image.naturalWidth, item.height / image.naturalHeight);
          const width = image.naturalWidth * scale;
          const height = image.naturalHeight * scale;
          drawing.save();
          drawing.beginPath();
          drawing.rect(item.x, item.y, item.width, item.height);
          drawing.clip();
          drawing.drawImage(image, item.x + (item.width - width) / 2, item.y + (item.height - height) / 2, width, height);
          drawing.restore();
        }
        const blob = await new Promise((resolve) => output.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("无法生成导出图片");
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${state.get().canvasDocuments.find((doc) => doc.id === context.key)?.name || "画布"}.png`;
        link.click();
        URL.revokeObjectURL(url);
        setFooterStatus.textContent = "当前画布已合并并导出。";
      } catch (error) {
        setFooterStatus.textContent = `导出失败：${error.message || "请稍后重试"}`;
      } finally {
        setExport.disabled = false;
        setExport.textContent = "导出当前图片";
      }
    }

    function renderSetWorkspace(template, pageIndex = state.get().currentPageIndex || 0) {
      const key = canvasKey();
      const layers = getCanvasLayers(template, pageIndex);
      const workspace = renderTemplateSetWorkspace(template, pageIndex, layers, state.get().selectedCanvasLayerIds?.[key] || "");
      const current = state.get();
      const canvasDocument = current.canvasDocuments.find((doc) => doc.id === current.activeCanvasId);
      setWorkspaceTitle.textContent = "自由画布";
      setWorkspaceMeta.textContent = "跨模板组合素材 · 草稿保存在当前浏览器";
      canvasSelect.innerHTML = current.canvasDocuments.map((doc) => `<option value="${escapeHtml(doc.id)}">${escapeHtml(doc.name)}</option>`).join("");
      canvasSelect.value = current.activeCanvasId;
      canvasName.value = canvasDocument.name;
      materialSource.innerHTML = '<option value="all">全部模板素材</option>' + allTemplates.filter((entry) => entry.enabled !== false).map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.title)}</option>`).join("");
      materialSource.value = current.materialSourceId;
      setPageCount.textContent = `${workspace.pageCount} 张`;
      setPageRail.innerHTML = workspace.pageRail;
      setWorkspace.classList.toggle("has-template-reference", workspace.pageCount > 0);
      const materials = availableMaterials();
      setMaterialCount.textContent = `${materials.length} 项`;
      setMaterials.innerHTML = materials.length ? materials.map((material, index) => `<button type="button" class="template-apply-set-material" draggable="true" data-template-material-index="${index}" aria-label="添加 ${escapeHtml(material.sourceTemplateTitle)} 素材 ${index + 1}"><img src="${escapeHtml(material.url)}" alt="" draggable="false" loading="lazy"><span>${escapeHtml(material.sourceTemplateTitle)} · ${index + 1}</span></button>`).join("") : '<p class="template-apply-set-material-empty">暂无素材，可切换来源或加入自己的图片。</p>';
      setCanvasImage.hidden = true;
      setCanvasImage.removeAttribute("src");
      setCanvasLayers.innerHTML = workspace.canvas;
      const canvasEmpty = setCanvas.querySelector(".template-apply-set-canvas-empty");
      if (canvasEmpty) canvasEmpty.hidden = layers.some((layer) => layer.type === "material" || layer.type === "text");
      setCanvasImage.alt = `${workspace.title} 第 ${workspace.index + 1} 张`;
      setCanvasLabel.textContent = `${canvasDocument.name} · 1024 × 1024`;
      setLayerList.innerHTML = workspace.layers;
      setLayerEditor.innerHTML = renderTemplateLayerEditor(layers.find((layer) => layer.id === current.selectedCanvasLayerIds?.[key]), current.textStyles, getTemplateTextStyles(allTemplates));
      const providerSelect = setLayerEditor.querySelector("[data-layer-provider]");
      const modelSelect = setLayerEditor.querySelector("[data-layer-model]");
      imageModelSelection?.mountProviderSelector?.(providerSelect);
      imageModelSelection?.mountSelector?.(modelSelect, { includeFollowDefault: true });
      const selectedLayer = layers.find((layer) => layer.id === state.get().selectedCanvasLayerIds?.[key]);
      if (providerSelect && selectedLayer?.providerId) providerSelect.value = selectedLayer.providerId;
      if (modelSelect && selectedLayer?.modelId) modelSelect.value = selectedLayer.modelId;
      canvasCopy.disabled = !selectedLayer || selectedLayer.type === "background";
      canvasPaste.disabled = !copiedCanvasLayer;
      setFooterStatus.textContent = canvasStorageMessage || "白底画布 · 支持 Ctrl+C / Ctrl+V 跨画布复制素材";
      setCanvas.dataset.pageIndex = String(workspace.index);
      renderFontLibrary();
    }

    function openTemplateWorkspace(id) {
      const template = allTemplates.find((entry) => entry.id === id) || currentSourceTemplate();
      state.update({ selectedTemplateId: template.id, materialSourceId: id ? template.id : "all", currentPageIndex: 0 });
      modalTitle.textContent = template.title;
      const workflow = createTemplateWorkflow(template);
      workflowSummary.innerHTML = `<span>替换：${workflow.replace.map(escapeHtml).join("、")}</span><span>保留：${workflow.preserve.map(escapeHtml).join("、")}</span>`;
      modalGallery.innerHTML = renderTemplatePages(template);
      renderSetWorkspace(template, 0);
      templateApplyShell.hidden = true;
      root.classList.add("is-set-workspace");
      modalContent.hidden = true;
      setWorkspace.hidden = false;
      modal.hidden = true;
      modal.setAttribute("aria-hidden", "true");
      render();
      setBack.focus();
    }

    function openTemplate(id) {
      openTemplateWorkspace(id);
    }

    function openPagePreview(templateId, index) {
      const template = allTemplates.find((entry) => entry.id === templateId);
      if (!template) return;
      const preview = renderTemplatePagePreview(template, index);
      const pageDraft = state.get().pageDrafts[`${templateId}:${preview.index}`] || defaultPageDraft();
      state.update({
        selectedTemplateId: templateId,
        currentPageIndex: preview.index,
        ...(pageDraft || {})
      });
      annotationMode = "draw";
      renderAnnotationTools();
      renderTextAnnotations();
      pagePreviewImage.src = preview.image;
      if (pagePreviewImage.complete) restoreAnnotationCanvas();
      pagePreviewTitle.textContent = "单图预览";
      pagePreviewLabel.textContent = preview.label;
      pagePreviewStatus.textContent = `已选 ${state.get().selectedPageIndexes.length} 张，可继续加入多图生成。`;
      pagePreview.hidden = false;
      pagePreview.setAttribute("aria-hidden", "false");
      pagePreviewClose.focus();
    }

    function closePagePreview() {
      pagePreview.hidden = true;
      pagePreview.setAttribute("aria-hidden", "true");
    }

    function currentAnnotationKey(current = state.get()) {
      return `${current.selectedTemplateId || ""}:${Number(current.currentPageIndex) || 0}`;
    }

    function currentPageEdit(current = state.get()) {
      return current.pageEdits?.[currentAnnotationKey(current)] || {};
    }

    function renderAnnotationTools() {
      const edit = currentPageEdit();
      annotationCommentToggle.classList.toggle("is-active", annotationMode === "text");
      annotationRemoveBackground.classList.toggle("is-active", edit.removeBackground === true);
      annotationModeButton.classList.toggle("is-active", annotationMode === "draw");
      annotationEraser.classList.toggle("is-active", annotationMode === "erase");
      annotationBrushColorInput.value = annotationBrushColor;
      annotationTextColorInput.value = annotationTextColor;
      annotationBrushSizeInput.value = String(annotationBrushSize);
      updateAnnotationControls();
    }

    function updatePageEdit(changes) {
      const current = state.get();
      const key = currentAnnotationKey(current);
      state.update({
        pageEdits: {
          ...current.pageEdits,
          [key]: { ...currentPageEdit(current), ...changes }
        }
      });
      renderAnnotationTools();
    }

    function updateAnnotationControls() {
      annotationUndo.disabled = annotationHistory.length === 0;
      annotationClear.disabled = !annotationCanvas.width || !annotationCanvas.height;
    }

    function persistAnnotation() {
      const current = state.get();
      const key = currentAnnotationKey(current);
      const pageAnnotations = { ...current.pageAnnotations };
      const hasMarks = annotationCanvas.width && annotationCanvas.height
        && annotationCanvas.getContext("2d").getImageData(0, 0, annotationCanvas.width, annotationCanvas.height).data.some((value, index) => index % 4 === 3 && value > 0);
      if (hasMarks) pageAnnotations[key] = annotationCanvas.toDataURL("image/png");
      else delete pageAnnotations[key];
      state.update({ pageAnnotations });
      updateAnnotationControls();
    }

    function persistTextAnnotations() {
      const current = state.get();
      const key = currentAnnotationKey(current);
      const stageRect = annotationTextLayer.getBoundingClientRect();
      const annotations = [...annotationTextLayer.querySelectorAll("[data-text-annotation]")]
        .map((box) => {
          const rect = box.getBoundingClientRect();
          return {
            id: box.dataset.textAnnotation,
            text: box.querySelector("[contenteditable]")?.textContent || "",
            x: (rect.left - stageRect.left) / stageRect.width * 100,
            y: (rect.top - stageRect.top) / stageRect.height * 100,
            width: rect.width / stageRect.width * 100,
            height: rect.height / stageRect.height * 100,
            color: box.dataset.textColor || annotationTextColor
          };
        })
        .filter((item) => item.text.trim());
      state.update({ pageTextAnnotations: { ...current.pageTextAnnotations, [key]: annotations } });
    }

    function renderTextAnnotations() {
      const entries = state.get().pageTextAnnotations?.[currentAnnotationKey()] || [];
      annotationTextLayer.innerHTML = "";
      entries.forEach((entry) => {
        const box = document.createElement("div");
        box.className = "template-apply-annotation-text-box";
        box.dataset.textAnnotation = entry.id;
        box.style.left = `${Number(entry.x) || 0}%`;
        box.style.top = `${Number(entry.y) || 0}%`;
        box.style.width = `${Math.max(8, Number(entry.width) || 26)}%`;
        box.style.height = `${Math.max(5, Number(entry.height) || 10)}%`;
        box.dataset.textColor = entry.color || annotationTextColor;
        box.style.color = box.dataset.textColor;
        const content = document.createElement("div");
        content.contentEditable = "false";
        content.textContent = entry.text || "";
        content.addEventListener("input", persistTextAnnotations);
        content.addEventListener("pointerdown", () => {
          if (box.classList.contains("is-editing")) return;
          box.classList.add("is-editing");
          content.contentEditable = "true";
          content.focus();
        });
        content.addEventListener("blur", () => {
          persistTextAnnotations();
          if (!content.textContent.trim()) {
            box.remove();
            persistTextAnnotations();
            return;
          }
          box.classList.remove("is-editing");
          content.contentEditable = "false";
        });
        const drag = document.createElement("span");
        drag.className = "template-apply-annotation-text-drag";
        drag.dataset.textDragHandle = "true";
        drag.textContent = "⠿";
        drag.title = "拖动文字位置";
        drag.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const stageRect = annotationTextLayer.getBoundingClientRect();
          const startX = event.clientX;
          const startY = event.clientY;
          const initialX = parseFloat(box.style.left) || 0;
          const initialY = parseFloat(box.style.top) || 0;
          const move = (moveEvent) => {
            box.style.left = `${initialX + (moveEvent.clientX - startX) / stageRect.width * 100}%`;
            box.style.top = `${initialY + (moveEvent.clientY - startY) / stageRect.height * 100}%`;
          };
          const end = () => {
            document.removeEventListener("pointermove", move);
            persistTextAnnotations();
          };
          document.addEventListener("pointermove", move);
          document.addEventListener("pointerup", end, { once: true });
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.title = "删除文字标注";
        remove.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          box.remove();
          persistTextAnnotations();
        });
        box.addEventListener("pointerup", persistTextAnnotations);
        box.append(drag, content, remove);
        annotationTextLayer.append(box);
      });
    }

    function updateTextAnnotationColor(color) {
      annotationTextColor = color || "#e5404c";
      annotationTextLayer.querySelectorAll("[data-text-annotation]").forEach((box) => {
        box.dataset.textColor = annotationTextColor;
        box.style.color = annotationTextColor;
      });
      persistTextAnnotations();
    }

    function createTextAnnotation(point) {
      const current = state.get();
      const key = currentAnnotationKey(current);
      const entries = [...(current.pageTextAnnotations?.[key] || [])];
      entries.push({
        id: `text-${Date.now()}-${entries.length}`,
        text: "",
        color: annotationTextColor,
        x: Math.max(0, Math.min(74, point.x / annotationCanvas.width * 100)),
        y: Math.max(0, Math.min(88, point.y / annotationCanvas.height * 100)),
        width: 26,
        height: 10
      });
      state.update({ pageTextAnnotations: { ...current.pageTextAnnotations, [key]: entries } });
      renderTextAnnotations();
      const box = annotationTextLayer.querySelector("[data-text-annotation]:last-child");
      box?.classList.add("is-editing");
      const content = box?.querySelector("[contenteditable]");
      if (content) content.contentEditable = "true";
      content?.focus();
      annotationMode = "select";
      renderAnnotationTools();
    }

    function restoreAnnotationCanvas() {
      const image = pagePreviewImage;
      if (!image.naturalWidth || !image.naturalHeight) return;
      const token = ++annotationLoadToken;
      annotationCanvas.width = image.naturalWidth;
      annotationCanvas.height = image.naturalHeight;
      const context = annotationCanvas.getContext("2d");
      context.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
      annotationHistory = [];
      updateAnnotationControls();
      const saved = state.get().pageAnnotations[currentAnnotationKey()];
      if (!saved) return;
      const marks = new Image();
      marks.onload = () => {
        if (token !== annotationLoadToken) return;
        context.drawImage(marks, 0, 0, annotationCanvas.width, annotationCanvas.height);
        updateAnnotationControls();
      };
      marks.src = saved;
    }

    function annotationPoint(event) {
      const rect = annotationCanvas.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) * annotationCanvas.width / rect.width,
        y: (event.clientY - rect.top) * annotationCanvas.height / rect.height
      };
    }

    function clearAnnotations() {
      if (!annotationCanvas.width || !annotationCanvas.height) return;
      annotationCanvas.getContext("2d").clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
      annotationHistory = [];
      persistAnnotation();
      pagePreviewStatus.textContent = "标注已清空。";
    }

    function imageFromSource(source) {
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("标注参考图无法读取"));
        image.src = source;
      });
    }

    async function composeAnnotatedReference(templateFile, annotationDataUrl, textAnnotations, fileName) {
      const objectUrl = URL.createObjectURL(templateFile);
      try {
        const templateImage = await imageFromSource(objectUrl);
        const canvas = document.createElement("canvas");
        canvas.width = templateImage.naturalWidth;
        canvas.height = templateImage.naturalHeight;
        const context = canvas.getContext("2d");
        context.drawImage(templateImage, 0, 0);
        if (annotationDataUrl) {
          const marks = await imageFromSource(annotationDataUrl);
          context.drawImage(marks, 0, 0, canvas.width, canvas.height);
        }
        (Array.isArray(textAnnotations) ? textAnnotations : []).forEach((entry) => {
          const x = canvas.width * (Number(entry.x) || 0) / 100;
          const y = canvas.height * (Number(entry.y) || 0) / 100;
          const width = canvas.width * (Number(entry.width) || 26) / 100;
          const height = canvas.height * (Number(entry.height) || 10) / 100;
          context.fillStyle = "rgba(255, 255, 255, .86)";
          context.fillRect(x, y, width, height);
          context.strokeStyle = "#4e83ff";
          context.setLineDash([10, 8]);
          context.strokeRect(x, y, width, height);
          context.setLineDash([]);
          context.fillStyle = "#e5404c";
          context.font = `600 ${Math.max(18, canvas.width / 48)}px sans-serif`;
          context.textBaseline = "top";
          context.fillText(String(entry.text || ""), x + 12, y + 10, Math.max(20, width - 24));
        });
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob((result) => {
            if (result) resolve(result);
            else reject(new Error("标注参考图转换失败"));
          }, "image/png");
        });
        return new File([blob], fileName, { type: "image/png" });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }

    function generatedImageUrl(detail) {
      const versions = Array.isArray(detail?.versions) ? detail.versions : [];
      const assets = Array.isArray(detail?.assets) ? detail.assets : [];
      const version = versions.find((entry) => entry?.assetId);
      if (!version?.assetId) return "";
      const asset = assets.find((entry) => entry.id === version.assetId);
      if (!asset) return "";
      const rawUrl = asset?.thumbnailUrl || asset?.url || "";
      return generationApi?.assetUrl ? generationApi.assetUrl(rawUrl) : rawUrl;
    }

    async function rasterizeTemplateReference(blob, fileName) {
      const objectUrl = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.decoding = "async";
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = () => reject(new Error("模板参考图无法读取"));
          image.src = objectUrl;
        });
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("模板参考图转换失败");
        context.drawImage(image, 0, 0);
        const pngBlob = await new Promise((resolve, reject) => {
          canvas.toBlob((result) => {
            if (result) resolve(result);
            else reject(new Error("模板参考图转换失败"));
          }, "image/png");
        });
        return new File([pngBlob], fileName, { type: "image/png" });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }

    function storeGeneratedPage(pageIndex, url) {
      if (!url) return;
      const current = state.get();
      const key = `${current.selectedTemplateId}:${pageIndex}`;
      state.update({
        generatedPages: {
          ...current.generatedPages,
          [key]: { url, pageIndex }
        }
      });
      renderGeneratedResults();
    }

    function currentPageDraft(current) {
      return {
        lipColorMode: current.lipColorMode,
        lipColorValue: current.lipColorValue,
        lipPanels: current.lipPanels,
        textMode: current.textMode,
        textOverride: current.textOverride
      };
    }

    function defaultPageDraft() {
      return {
        lipColorMode: "keep",
        lipColorValue: "",
        lipPanels: Array.from({ length: 4 }, () => ({ mode: "keep", value: "" })),
        textMode: "keep",
        textOverride: ""
      };
    }

    function saveCurrentPage() {
      const current = state.get();
      if (current.currentPageIndex === undefined || current.currentPageIndex === null) return;
      const key = `${current.selectedTemplateId}:${current.currentPageIndex}`;
      state.update({
        pageDrafts: { ...current.pageDrafts, [key]: currentPageDraft(current) },
        workflowStatus: `已保存第 ${Number(current.currentPageIndex) + 1} 张的修改设置。`
      });
      pagePreviewStatus.textContent = "本图设置已保存，可继续选择是否生成。";
      renderWorkflow();
    }

    function toggleCurrentPageSelection() {
      const current = state.get();
      const pageIndex = Number(current.currentPageIndex);
      if (!Number.isInteger(pageIndex)) return;
      const selected = current.selectedPageIndexes.includes(pageIndex)
        ? current.selectedPageIndexes.filter((index) => index !== pageIndex)
        : [...current.selectedPageIndexes, pageIndex].sort((a, b) => a - b);
      state.update({ selectedPageIndexes: selected });
      pagePreviewStatus.textContent = selected.includes(pageIndex)
        ? `已选择第 ${pageIndex + 1} 张，当前共 ${selected.length} 张。`
        : `已取消第 ${pageIndex + 1} 张，当前共 ${selected.length} 张。`;
      renderWorkflow();
    }

    async function generateSinglePage({ pageIndex: requestedPageIndex, draft: requestedDraft } = {}) {
      const base = state.get();
      const pageIndex = Number.isInteger(requestedPageIndex) ? requestedPageIndex : Number(base.currentPageIndex) || 0;
      const current = { ...base, ...(requestedDraft || {}), currentPageIndex: pageIndex };
      const template = allTemplates.find((entry) => entry.id === current.selectedTemplateId);
      if (!current.productFile) {
        pagePreviewStatus.textContent = "请先上传或粘贴产品图片。";
        return;
      }
      if (!generationApi?.createTask || !generationApi?.createAssets || !generationApi?.createGeneration) {
        pagePreviewStatus.textContent = "生图服务尚未连接，请稍后重试。";
        return;
      }

      const prompt = buildTemplatePrompt(current);
      const templateReferenceUrl = template?.pages?.[pageIndex] || template?.cover || "";
      singleGenerate.disabled = true;
      pagePreviewStatus.textContent = "正在提交生图任务……";
      try {
        const clientSubmissionId = crypto.randomUUID();
        const templateResponse = await fetch(templateReferenceUrl);
        if (!templateResponse.ok) throw new Error("模板参考图读取失败");
        const templateBlob = await templateResponse.blob();
        const templateFile = await rasterizeTemplateReference(
          templateBlob,
          `template-${current.selectedTemplateId}-${pageIndex + 1}.png`
        );
        const annotationDataUrl = current.pageAnnotations?.[currentAnnotationKey(current)] || "";
        const textAnnotations = current.pageTextAnnotations?.[currentAnnotationKey(current)] || [];
        const annotatedTemplateFile = annotationDataUrl || textAnnotations.length
          ? await composeAnnotatedReference(
            templateFile,
            annotationDataUrl,
            textAnnotations,
            `template-${current.selectedTemplateId}-${pageIndex + 1}-annotated.png`
          )
          : null;
        const task = await generationApi.createTask({
          clientSubmissionId,
          title: `模板套用 · ${template?.title || "唇蜜模板"} · 第 ${pageIndex + 1} 张`,
          productName: current.productFileName || "模板套用产品",
          platform: "TEMU",
          prompt,
          imageTypes: ["selling_point"],
          layoutRequirement: "reference"
        });
        const assets = await generationApi.createAssets(task.id, [
          {
            localFile: templateFile,
            type: "reference_layout",
            sortOrder: 0
          },
          ...(annotatedTemplateFile ? [{
            localFile: annotatedTemplateFile,
            type: "reference_layout",
            sortOrder: 1
          }] : []),
          {
            localFile: current.productFile,
            type: "product_standard",
            sortOrder: annotatedTemplateFile ? 2 : 1
          }
        ]);
        const generation = await generationApi.createGeneration(task, assets, {
          prompt,
          requestedCount: 1,
          imageType: "selling_point",
          size: "1:1",
          preservedElements: [],
          assistScopes: [],
          idempotencyKey: `${clientSubmissionId}:generation`
        });
        state.update({ preparedPrompt: prompt, generation: { task, ...generation } });
        pagePreviewStatus.textContent = "任务已提交，正在生成……";

        if (!generationApi?.pollJob) throw new Error("生图任务轮询服务未连接");
        if (!generation.job?.id) throw new Error("后端未返回生图任务");
        if (generationApi?.pollJob && generation.job?.id) {
          const completed = await generationApi.pollJob({
            jobId: generation.job.id,
            onUpdate: (detail) => {
              const imageUrl = generatedImageUrl(detail);
              if (imageUrl) pagePreviewImage.src = imageUrl;
              pagePreviewStatus.textContent = `正在生成…… ${Number(detail?.job?.progress || 0)}%`;
            }
          });
          if (!completed?.job) throw new Error("生图任务没有返回结果");
          if (completed.job.status !== "succeeded") {
            const detail = lifecycle.slotStatusCopy({ ...completed.job.slots?.[0], status: "failed" });
            throw new Error(detail);
          }
          const imageUrl = generatedImageUrl(completed);
          if (!imageUrl) throw new Error("生成任务已完成，但后端没有返回图片");
          pagePreviewImage.src = imageUrl;
          storeGeneratedPage(pageIndex, imageUrl);
          state.update({ generation: { task, ...completed } });
          pagePreviewStatus.textContent = completed?.job?.status === "succeeded"
            ? "已生成，可继续查看或下载结果。"
            : `生成任务状态：${completed?.job?.status || "未知"}`;
        }
      } catch (error) {
        pagePreviewStatus.textContent = `生成失败：${error.message || "请稍后重试"}`;
        throw error;
      } finally {
        singleGenerate.disabled = false;
        renderWorkflow();
      }
    }

    function addShade() {
      const next = addTemplateShade(state.get().shades, shadeInput.value);
      if (next.length === state.get().shades.length) return;
      state.update({ shades: next, workflowStatus: `已添加 ${next.length} 个色号，可继续补充。` });
      shadeInput.value = "";
      renderWorkflow();
      shadeInput.focus();
    }

    async function generateSelectedPages() {
      const current = state.get();
      if (!current.productSelected) {
        state.update({ workflowStatus: "请先上传产品图片。" });
        renderWorkflow();
        return;
      }
      const selectedPageIndexes = [...current.selectedPageIndexes].sort((a, b) => a - b);
      if (!selectedPageIndexes.length) {
        state.update({ workflowStatus: "请先打开图片并选择需要生成的页面。" });
        renderWorkflow();
        return;
      }
      workflowSubmit.disabled = true;
      state.update({ workflowStatus: `准备生成已选 ${selectedPageIndexes.length} 张图片……` });
      renderWorkflow();
      try {
        for (const pageIndex of selectedPageIndexes) {
          const key = `${current.selectedTemplateId}:${pageIndex}`;
          await generateSinglePage({
            pageIndex,
            draft: current.pageDrafts[key] || current
          });
        }
        state.update({ workflowStatus: `已完成已选 ${selectedPageIndexes.length} 张图片的生成。` });
      } catch (error) {
        state.update({ workflowStatus: `生成已选图片时失败：${error.message || "请稍后重试"}` });
      } finally {
        workflowSubmit.disabled = false;
        renderWorkflow();
      }
    }

    function applyProductFile(file) {
      if (!file || !file.type?.startsWith("image/")) return;
      if (productObjectUrl) URL.revokeObjectURL(productObjectUrl);
      productObjectUrl = URL.createObjectURL(file);
      productName.textContent = file.name || "已粘贴产品图片";
      productPreviewName.textContent = file.name || "已粘贴产品图片";
      productPreviewImage.src = productObjectUrl;
      productPreview.hidden = false;
      state.update({
        productSelected: true,
        productFile: file,
        productFileName: file.name || "产品图片",
        workflowStatus: "产品图已就绪，可添加多个色号。"
      });
      renderWorkflow();
    }

    function closeModal() {
      closePagePreview();
      setWorkspace.hidden = true;
      templateApplyShell.hidden = false;
      root.classList.remove("is-set-workspace");
      modalContent.hidden = false;
      modal.hidden = true;
      modal.setAttribute("aria-hidden", "true");
    }

    gallery.addEventListener("click", (event) => {
      const tile = event.target.closest("[data-template-id]");
      if (tile) openTemplate(tile.dataset.templateId);
    });
    filters.addEventListener("click", (event) => {
      const button = event.target.closest("[data-template-filter]");
      if (!button) return;
      state.update({ filter: button.dataset.templateFilter });
      render();
    });
    refreshButton?.addEventListener("click", () => { void refreshImportedLibrary(); });
    modalClose.addEventListener("click", closeModal);
    setBack.addEventListener("click", closeModal);
    setPageRail.addEventListener("click", (event) => {
      const page = event.target.closest("[data-set-page-index]");
      const template = allTemplates.find((entry) => entry.id === state.get().selectedTemplateId);
      if (!page || !template) return;
      const pageIndex = Number(page.dataset.setPageIndex);
      state.update({ currentPageIndex: pageIndex });
      renderSetWorkspace(template, pageIndex);
    });
    canvasOpen.addEventListener("click", () => openTemplateWorkspace());
    function addCanvasText(style = DEFAULT_CANVAS_TEXT_STYLE, text = "输入文字", styleId = "clean", source = null) {
      const context = selectedCanvasContext();
      const layer = {
        id: crypto.randomUUID(), type: "text", name: "文字图层", text,
        textStyle: { ...DEFAULT_CANVAS_TEXT_STYLE, ...style }, textStyleId: styleId, textStyleSource: textStyleReference(source),
        x: 10, y: 10, width: 60, height: 24, editable: true,
        visible: true, locked: false, scalePercent: 100
      };
      state.update({ canvasLayers: { ...state.get().canvasLayers, [context.key]: [...context.layers, layer] },
        selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [context.key]: layer.id } });
      renderSetWorkspace(context.template, context.pageIndex);
      setLayerEditor.querySelector("[data-text-content]").focus();
      setLayerEditor.querySelector("[data-text-content]").select();
    }
    canvasText.addEventListener("click", () => addCanvasText());
    root.querySelectorAll("[data-canvas-library]").forEach((button) => button.addEventListener("click", () => {
      state.update({ libraryKind: button.dataset.canvasLibrary });
      renderFontLibrary();
    }));
    fontSource.addEventListener("change", () => {
      state.update({ fontSourceId: fontSource.value });
      renderFontCards();
    });
    fontPreview.addEventListener("input", () => {
      state.update({ fontPreviewText: fontPreview.value });
      renderFontCards();
    });
    fontCards.addEventListener("click", (event) => {
      const button = event.target.closest("[data-template-type-style]");
      if (!button) return;
      const entry = fontLibraryStyles().find((style) => style.id === button.dataset.templateTypeStyle);
      if (!entry) return;
      const context = selectedCanvasContext();
      if (context.layer?.type === "text") {
        if (context.layer.locked) return;
        updateCanvasLayer(context.template, context.pageIndex, context.layer.id, {
          textStyle: { ...DEFAULT_CANVAS_TEXT_STYLE, ...entry.style }, textStyleId: entry.id, textStyleSource: textStyleReference(entry)
        });
      } else addCanvasText(entry.style, state.get().fontPreviewText || "ABCD", entry.id, entry);
      setFooterStatus.textContent = entry.style.color === "#ffffff" ? "已应用白字样式，适合搭配深色背景。" : "字体样式已应用，文字内容仍可自由编辑。";
    });
    canvasNew.addEventListener("click", () => {
      const current = state.get();
      const id = crypto.randomUUID();
      state.update({
        activeCanvasId: id,
        canvasDocuments: [...current.canvasDocuments, { id, name: `画布 ${current.canvasDocuments.length + 1}` }]
      });
      renderSetWorkspace(currentSourceTemplate());
    });
    canvasSelect.addEventListener("change", () => {
      state.update({ activeCanvasId: canvasSelect.value });
      renderSetWorkspace(currentSourceTemplate());
    });
    canvasName.addEventListener("change", () => {
      const current = state.get();
      const name = canvasName.value.trim() || "未命名画布";
      state.update({ canvasDocuments: current.canvasDocuments.map((doc) => doc.id === current.activeCanvasId ? { ...doc, name } : doc) });
      renderSetWorkspace(currentSourceTemplate());
    });
    materialSource.addEventListener("change", () => {
      state.update({ materialSourceId: materialSource.value, ...(materialSource.value === "all" ? {} : { selectedTemplateId: materialSource.value, currentPageIndex: 0 }) });
      renderSetWorkspace(currentSourceTemplate());
    });
    function copyCanvasLayer() {
      const { layer } = selectedCanvasContext();
      if (!layer || layer.type === "background") return false;
      copiedCanvasLayer = { ...layer };
      canvasPaste.disabled = false;
      setFooterStatus.textContent = "素材已复制，可粘贴到当前或其他画布。";
      return true;
    }
    function pasteCanvasLayer() {
      if (!copiedCanvasLayer) return;
      const context = selectedCanvasContext();
      const layer = {
        ...copiedCanvasLayer,
        ...(copiedCanvasLayer.type === "text" ? { textStyle: { ...copiedCanvasLayer.textStyle } } : {}),
        id: crypto.randomUUID(),
        isCanvasBackground: false,
        locked: false,
        visible: true,
        generating: false,
        generationStatus: "",
        width: copiedCanvasLayer.isCanvasBackground ? 40 : copiedCanvasLayer.width,
        height: copiedCanvasLayer.isCanvasBackground ? 40 : copiedCanvasLayer.height
      };
      layer.x = Math.min(100 - layer.width, copiedCanvasLayer.x + 4);
      layer.y = Math.min(100 - layer.height, copiedCanvasLayer.y + 4);
      state.update({ canvasLayers: { ...state.get().canvasLayers, [context.key]: [...context.layers, layer] },
        selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [context.key]: layer.id } });
      renderSetWorkspace(context.template, context.pageIndex);
    }
    function importCanvasFile(file, position = {}) {
      if (!file?.type.startsWith("image/")) return;
      const canvasId = canvasKey();
      const reader = new FileReader();
      reader.onload = () => addCanvasImage(reader.result, { ...position, canvasId, sourceFile: file.name });
      reader.onerror = () => { setFooterStatus.textContent = "图片读取失败，请重新加入图片。"; };
      reader.readAsDataURL(file);
    }
    canvasCopy.addEventListener("click", copyCanvasLayer);
    canvasPaste.addEventListener("click", pasteCanvasLayer);
    canvasUpload.addEventListener("change", () => {
      importCanvasFile(canvasUpload.files?.[0]);
      canvasUpload.value = "";
    });
    const canvasClipboardActive = (event) => root.classList.contains("active") && !setWorkspace.hidden
      && !event.target?.isContentEditable && !event.target?.closest?.("input, textarea, select, [role='textbox'], [data-layer-paste]");
    const handleCanvasCopy = (event) => {
      if (!canvasClipboardActive(event) || !copyCanvasLayer()) return;
      event.clipboardData?.setData("text/plain", "FRAME_CANVAS_LAYER");
      event.preventDefault();
    };
    const handleCanvasPaste = (event) => {
      if (!canvasClipboardActive(event)) return;
      const file = Array.from(event.clipboardData?.items || []).find((item) => item.type.startsWith("image/"))?.getAsFile();
      if (file) {
        event.preventDefault();
        importCanvasFile(file);
      } else if (copiedCanvasLayer && (!event.clipboardData?.types.length || event.clipboardData.getData("text/plain") === "FRAME_CANVAS_LAYER")) {
        event.preventDefault();
        pasteCanvasLayer();
      }
    };
    root.ownerDocument.addEventListener("copy", handleCanvasCopy);
    root.ownerDocument.addEventListener("paste", handleCanvasPaste);
    root.ownerDocument.defaultView.addEventListener("pagehide", saveCanvasDraft);
    setMaterials.addEventListener("dragstart", (event) => {
      const material = event.target.closest("[data-template-material-index]");
      if (!material) return;
      event.dataTransfer.setData("application/x-frame-material", JSON.stringify(availableMaterials()[Number(material.dataset.templateMaterialIndex)]));
      event.dataTransfer.effectAllowed = "copy";
    });
    setCanvas.addEventListener("dragover", (event) => {
      if (!Array.from(event.dataTransfer.types).some((type) => type === "application/x-frame-material" || type === "Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setCanvas.classList.add("is-drop-target");
    });
    setCanvas.addEventListener("dragleave", () => setCanvas.classList.remove("is-drop-target"));
    setCanvas.addEventListener("drop", (event) => {
      event.preventDefault();
      setCanvas.classList.remove("is-drop-target");
      const rect = setCanvas.getBoundingClientRect();
      const position = { x: Math.max(0, Math.min(60, (event.clientX - rect.left) / rect.width * 100 - 20)), y: Math.max(0, Math.min(60, (event.clientY - rect.top) / rect.height * 100 - 20)) };
      const payload = event.dataTransfer.getData("application/x-frame-material");
      if (payload) {
        const material = JSON.parse(payload);
        if (material?.url) addCanvasImage(material.url, { ...material, ...position });
      } else {
        Array.from(event.dataTransfer.files).forEach((file) => importCanvasFile(file, position));
      }
    });
    setCanvas.addEventListener("pointerdown", (event) => {
      if (event.target.closest("[data-canvas-layer-id]:not(.is-background), [data-canvas-selection-id]")) return;
      state.update({ selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [canvasKey()]: "" } });
      renderSetWorkspace(currentSourceTemplate());
    });
    setMaterials.addEventListener("click", (event) => {
      const material = event.target.closest("[data-template-material-index]");
      const current = state.get();
      const template = currentSourceTemplate();
      if (!material || !template) return;
      addMaterialToCanvas(template, current.currentPageIndex || 0, Number(material.dataset.templateMaterialIndex));
    });
    setLayerList.addEventListener("click", (event) => {
      const context = selectedCanvasContext(event.target.closest("[data-layer-id]")?.dataset.layerId || event.target.closest("[data-layer-select]")?.dataset.layerSelect || "");
      if (!context.template || !context.layer) return;
      const action = event.target.closest("[data-layer-action]")?.dataset.layerAction;
      let nextLayers = context.layers;
      if (action === "visibility") nextLayers = toggleTemplateLayerVisibility(context.layers, context.layer.id);
      else if (action === "lock") nextLayers = toggleTemplateLayerLock(context.layers, context.layer.id);
      else if (action === "raise" || action === "lower") nextLayers = reorderTemplateCanvasLayer(context.layers, context.layer.id, action);
      state.update({
        canvasLayers: { ...state.get().canvasLayers, [context.key]: nextLayers },
        selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [context.key]: context.layer.id }
      });
      renderSetWorkspace(context.template, context.pageIndex);
    });
    setLayerEditor.addEventListener("input", (event) => {
      const textContext = selectedCanvasContext();
      if (textContext.layer?.type === "text") {
        if (textContext.layer.locked) return;
        if (event.target.matches("[data-text-content]")) {
          const next = updateCanvasLayer(textContext.template, textContext.pageIndex, textContext.layer.id, { text: event.target.value }, { render: false });
          renderCanvasLayerGeometry(next);
          setLayerList.innerHTML = renderTemplateLayers(selectedCanvasContext().layers, next.id);
          return;
        }
        if (event.target.matches("[data-text-style]")) {
          const preset = fontLibraryStyles().find((entry) => entry.id === event.target.value);
          if (preset) updateCanvasLayer(textContext.template, textContext.pageIndex, textContext.layer.id, { textStyle: { ...preset.style }, textStyleId: preset.id, textStyleSource: textStyleReference(preset) });
          return;
        }
        const textFields = [
          ["font", "[data-text-font]"], ["fontSize", "[data-text-size]", 8, 512],
          ["color", "[data-text-color]"], ["fontWeight", "[data-text-weight]"],
          ["letterSpacing", "[data-text-spacing]", -5, 30], ["align", "[data-text-align]"],
          ["lineHeight", "[data-text-line-height]", 1, 1.5], ["strokeWidth", "[data-text-stroke-width]", 0, 10],
          ["strokeColor", "[data-text-stroke-color]"], ["italic", "[data-text-italic]"], ["shadow", "[data-text-shadow]"]
        ];
        const field = textFields.find((entry) => event.target.matches(entry[1]));
        if (field) {
          const [key, , min, max] = field;
          if (min !== undefined && (event.target.value === "" || !Number.isFinite(Number(event.target.value)))) return;
          const value = event.target.type === "checkbox" ? event.target.checked : min !== undefined ? Math.max(min, Math.min(max, Number(event.target.value))) : event.target.value;
          const source = textContext.layer.textStyleSource || textStyleReference(fontLibraryStyles().find((entry) => entry.id === textContext.layer.textStyleId));
          const next = updateCanvasLayer(textContext.template, textContext.pageIndex, textContext.layer.id, {
            textStyle: { ...textContext.layer.textStyle, [key]: value }, textStyleId: "",
            textStyleSource: source ? { ...source, sourceAdjusted: true } : null
          }, { render: false });
          setLayerEditor.querySelector("[data-text-style]").value = "";
          const sourceNote = setLayerEditor.querySelector("[data-text-template-source]");
          if (sourceNote) sourceNote.outerHTML = renderTextStyleSource(next.textStyleSource);
          renderCanvasLayerGeometry(next);
          return;
        }
      }
      const scaleInput = event.target.closest("[data-layer-scale]");
      const promptInput = event.target.closest("[data-layer-prompt]");
      const providerInput = event.target.closest("[data-layer-provider]");
      const modelInput = event.target.closest("[data-layer-model]");
      const layerId = scaleInput?.dataset.layerScale || promptInput?.dataset.layerPrompt
        || providerInput?.dataset.layerProvider || modelInput?.dataset.layerModel;
      if (!layerId) return;
      const context = selectedCanvasContext(layerId);
      if (!context.template || !context.layer) return;
      if (promptInput) {
        updateCanvasLayer(context.template, context.pageIndex, layerId, { prompt: promptInput.value }, { render: false });
        return;
      }
      if (modelInput) {
        updateCanvasLayer(context.template, context.pageIndex, layerId, { modelId: modelInput.value }, { render: false });
        return;
      }
      if (providerInput) {
        updateCanvasLayer(context.template, context.pageIndex, layerId, { providerId: providerInput.value }, { render: false });
        return;
      }
      const nextScale = Number(scaleInput.value) || 100;
      const previousScale = Number(context.layer.scalePercent) || 100;
      let nextLayers = scaleTemplateCanvasLayer(context.layers, layerId, nextScale / previousScale * 100);
      nextLayers = updateTemplateCanvasLayer(nextLayers, layerId, { scalePercent: nextScale });
      state.update({ canvasLayers: { ...state.get().canvasLayers, [context.key]: nextLayers } });
      const nextLayer = nextLayers.find((layer) => layer.id === layerId);
      if (nextLayer) renderCanvasLayerGeometry(nextLayer);
      const output = scaleInput.closest("label")?.querySelector("output");
      if (output) output.textContent = `${nextScale}%`;
    });
    setLayerEditor.addEventListener("change", (event) => {
      const referenceInput = event.target.closest("[data-layer-reference]");
      if (referenceInput?.files?.[0]) applyLayerReferenceFile(referenceInput.files[0], referenceInput.dataset.layerReference);
    });
    setLayerEditor.addEventListener("click", (event) => {
      if (event.target.closest("[data-text-library-open]")) {
        state.update({ libraryKind: "fonts" });
        renderFontLibrary();
        imageLibrary.parentElement.scrollTop = 0;
        fontPreview.focus();
        return;
      }
      if (event.target.closest("[data-text-style-save]")) {
        const context = selectedCanvasContext();
        if (context.layer?.type !== "text" || context.layer.locked) return;
        const name = setLayerEditor.querySelector("[data-text-style-name]").value.trim();
        if (!name) {
          setLayerEditor.querySelector(".template-apply-text-status").textContent = "请先填写样式名称。";
          return;
        }
        const existing = state.get().textStyles.find((entry) => entry.name === name);
        const source = context.layer.textStyleSource || textStyleReference(fontLibraryStyles().find((entry) => entry.id === context.layer.textStyleId));
        const preset = { id: existing?.id || crypto.randomUUID(), name, style: { ...context.layer.textStyle },
          ...textStyleReference(source) };
        state.update({ textStyles: [...state.get().textStyles.filter((entry) => entry.id !== preset.id), preset] });
        updateCanvasLayer(context.template, context.pageIndex, context.layer.id, { textStyleId: preset.id });
        setLayerEditor.querySelector(".template-apply-text-status").textContent = "样式已保存，可在其他文字图层和画布中复用。";
        return;
      }
      const backgroundButton = event.target.closest("[data-layer-background]");
      if (backgroundButton) {
        const context = selectedCanvasContext(backgroundButton.dataset.layerBackground);
        if (!context.layer || context.layer.locked) return;
        const isCanvasBackground = !context.layer.isCanvasBackground;
        const normalLayers = context.layers.filter((layer) => layer.id !== context.layer.id).map((layer) => layer.isCanvasBackground ? { ...layer, ...layer.canvasPlacement, isCanvasBackground: false, canvasPlacement: null } : layer);
        const nextLayer = { ...context.layer, isCanvasBackground,
          ...(isCanvasBackground ? { x: 0, y: 0, width: 100, height: 100, scalePercent: 100,
            canvasPlacement: { x: context.layer.x, y: context.layer.y, width: context.layer.width, height: context.layer.height, scalePercent: context.layer.scalePercent } }
            : { ...context.layer.canvasPlacement, canvasPlacement: null }) };
        if (isCanvasBackground) normalLayers.splice(1, 0, nextLayer);
        else normalLayers.push(nextLayer);
        state.update({ canvasLayers: { ...state.get().canvasLayers, [context.key]: normalLayers } });
        renderSetWorkspace(context.template, context.pageIndex);
        return;
      }
      const pasteTarget = event.target.closest("[data-layer-paste]");
      if (pasteTarget) pasteTarget.focus();
      const deleteButton = event.target.closest("[data-layer-delete]");
      if (deleteButton) {
        const context = selectedCanvasContext(deleteButton.dataset.layerDelete);
        if (!context.template || !context.layer || context.layer.type === "background") return;
        const layerIndex = context.layers.findIndex((layer) => layer.id === context.layer.id);
        const nextLayers = removeTemplateCanvasLayer(context.layers, context.layer.id);
        const nextSelection = nextLayers[Math.min(layerIndex, nextLayers.length - 1)]?.id || "";
        state.update({
          canvasLayers: { ...state.get().canvasLayers, [context.key]: nextLayers },
          selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [context.key]: nextSelection }
        });
        renderSetWorkspace(context.template, context.pageIndex);
        return;
      }
      const generateButton = event.target.closest("[data-layer-generate]");
      if (generateButton) void generateCanvasLayer(generateButton.dataset.layerGenerate);
    });
    setLayerEditor.addEventListener("paste", (event) => {
      const pasteTarget = event.target.closest("[data-layer-paste]");
      if (!pasteTarget) return;
      const item = Array.from(event.clipboardData?.items || []).find((entry) => entry.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      applyLayerReferenceFile(file, pasteTarget.dataset.layerPaste);
    });
    setCanvasLayers.addEventListener("pointerdown", (event) => {
      const selection = event.target.closest("[data-canvas-selection-id]");
      const target = selection ? setCanvasLayers.querySelector(`[data-canvas-layer-id="${CSS.escape(selection.dataset.canvasSelectionId)}"]`) : event.target.closest("[data-canvas-layer-id]");
      const resizeHandle = event.target.closest("[data-layer-resize-handle]");
      const current = state.get();
      const template = currentSourceTemplate();
      const pageIndex = current.currentPageIndex || 0;
      if (!target || !template || target.classList.contains("is-fixed")) return;
      const key = canvasKey();
      const layers = getCanvasLayers(template, pageIndex);
      const layer = layers.find((item) => item.id === target.dataset.canvasLayerId);
      if (!layer || layer.locked) return;
      if (layer.isCanvasBackground) {
        state.update({ selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [key]: layer.id } });
        renderSetWorkspace(template, pageIndex);
        return;
      }
      setCanvas.tabIndex = -1;
      setCanvas.focus({ preventScroll: true });
      canvasDrag = {
        pointerId: event.pointerId,
        template,
        pageIndex,
        key,
        layerId: layer.id,
        selectionChanged: current.selectedCanvasLayerIds?.[key] !== layer.id,
        startX: event.clientX,
        startY: event.clientY,
        startLayers: layers,
        rect: setCanvas.getBoundingClientRect(),
        target,
        mode: resizeHandle ? "resize" : "move",
        resizeHandle: resizeHandle?.dataset.layerResizeHandle || ""
      };
      state.update({ selectedCanvasLayerIds: { ...state.get().selectedCanvasLayerIds, [key]: layer.id } });
      setCanvas.setPointerCapture?.(event.pointerId);
      target.classList.add("is-dragging");
      event.preventDefault();
    });
    setCanvas.addEventListener("dblclick", () => {
      const context = selectedCanvasContext();
      if (context.layer?.type !== "text" || context.layer.locked) return;
      const field = setLayerEditor.querySelector("[data-text-content]");
      field?.focus();
      field?.select();
    });
    setExport.addEventListener("click", () => { void exportCurrentCanvas(); });
    setCanvas.addEventListener("pointermove", (event) => {
      const drag = canvasDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const deltaX = drag.rect.width ? (event.clientX - drag.startX) / drag.rect.width * 100 : 0;
      const deltaY = drag.rect.height ? (event.clientY - drag.startY) / drag.rect.height * 100 : 0;
      const nextLayers = drag.mode === "resize"
        ? resizeTemplateCanvasLayer(drag.startLayers, drag.layerId, drag.resizeHandle, deltaX, deltaY)
        : moveTemplateCanvasLayer(drag.startLayers, drag.layerId, deltaX, deltaY);
      state.update({ canvasLayers: { ...state.get().canvasLayers, [drag.key]: nextLayers } });
      const layer = nextLayers.find((item) => item.id === drag.layerId);
      if (layer && drag.target?.isConnected) renderCanvasLayerGeometry(layer);
      event.preventDefault();
    });
    const finishCanvasDrag = (event) => {
      const drag = canvasDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      canvasDrag = null;
      drag.target?.classList.remove("is-dragging");
      if (setCanvas.hasPointerCapture?.(event.pointerId)) setCanvas.releasePointerCapture(event.pointerId);
      if (drag.selectionChanged || event.clientX !== drag.startX || event.clientY !== drag.startY) renderSetWorkspace(drag.template, drag.pageIndex);
    };
    setCanvas.addEventListener("pointerup", finishCanvasDrag);
    setCanvas.addEventListener("pointercancel", finishCanvasDrag);
    modalGallery.addEventListener("click", (event) => {
      const page = event.target.closest("[data-template-page-index]");
      const templateId = state.get().selectedTemplateId;
      if (page && templateId) openPagePreview(templateId, page.dataset.templatePageIndex);
    });
    annotationModeButton.addEventListener("click", () => {
      annotationMode = "draw";
      renderAnnotationTools();
    });
    annotationEraser.addEventListener("click", () => {
      annotationMode = "erase";
      renderAnnotationTools();
    });
    annotationCommentToggle.addEventListener("click", (event) => {
      event.preventDefault();
      annotationMode = "text";
      renderAnnotationTools();
      pagePreviewStatus.textContent = "文字工具已开启，点击图片任意位置添加文字框。";
    });
    annotationRemoveBackground.addEventListener("click", () => {
      const removeBackground = !currentPageEdit().removeBackground;
      updatePageEdit({ removeBackground });
      pagePreviewStatus.textContent = removeBackground ? "已加入移除背景指令。" : "已取消移除背景指令。";
    });
    annotationBrushSizeButton.addEventListener("click", () => {
      annotationBrushSizeInput.hidden = !annotationBrushSizeInput.hidden;
      annotationBrushSizeButton.classList.toggle("is-active", !annotationBrushSizeInput.hidden);
    });
    annotationBrushSizeInput.addEventListener("input", () => {
      annotationBrushSize = Number(annotationBrushSizeInput.value) || 12;
      pagePreviewStatus.textContent = `标注大小：${annotationBrushSize}px。`;
    });
    annotationBrushColorInput.addEventListener("input", () => {
      annotationBrushColor = annotationBrushColorInput.value || "#e5404c";
      pagePreviewStatus.textContent = "画笔颜色已更新，之后的新标注会使用该颜色。";
    });
    annotationTextColorInput.addEventListener("input", () => {
      updateTextAnnotationColor(annotationTextColorInput.value);
      pagePreviewStatus.textContent = "字体颜色已更新。";
    });
    pagePreviewImage.addEventListener("load", restoreAnnotationCanvas);
    annotationCanvas.addEventListener("pointerdown", (event) => {
      if (!annotationCanvas.width || !annotationCanvas.height) return;
      if (annotationMode === "text") {
        event.preventDefault();
        event.stopPropagation();
        createTextAnnotation(annotationPoint(event));
        return;
      }
      const context = annotationCanvas.getContext("2d");
      annotationHistory.push(context.getImageData(0, 0, annotationCanvas.width, annotationCanvas.height));
      const point = annotationPoint(event);
      context.beginPath();
      context.moveTo(point.x, point.y);
      context.globalCompositeOperation = annotationMode === "erase" ? "destination-out" : "source-over";
      context.strokeStyle = annotationBrushColor;
      context.lineWidth = Math.max(2, annotationCanvas.width / 1024 * annotationBrushSize);
      context.lineCap = "round";
      context.lineJoin = "round";
      annotationDrawing = true;
      annotationCanvas.setPointerCapture(event.pointerId);
    });
    annotationCanvas.addEventListener("pointermove", (event) => {
      if (!annotationDrawing) return;
      const point = annotationPoint(event);
      const context = annotationCanvas.getContext("2d");
      context.lineTo(point.x, point.y);
      context.stroke();
    });
    const finishAnnotationStroke = (event) => {
      if (!annotationDrawing) return;
      annotationDrawing = false;
      if (annotationCanvas.hasPointerCapture(event.pointerId)) annotationCanvas.releasePointerCapture(event.pointerId);
      persistAnnotation();
      pagePreviewStatus.textContent = "标注已保存，生成时会作为修改参考传入模型。";
    };
    annotationCanvas.addEventListener("pointerup", finishAnnotationStroke);
    annotationCanvas.addEventListener("pointercancel", finishAnnotationStroke);
    annotationUndo.addEventListener("click", () => {
      const previous = annotationHistory.pop();
      if (!previous) return;
      annotationCanvas.getContext("2d").putImageData(previous, 0, 0);
      persistAnnotation();
      pagePreviewStatus.textContent = "已撤销上一笔标注。";
    });
    annotationClear.addEventListener("click", clearAnnotations);
    pagePreviewClose.addEventListener("click", closePagePreview);
    pagePreview.addEventListener("click", (event) => {
      if (event.target === pagePreview) closePagePreview();
    });
    lipColorMode.addEventListener("change", () => {
      state.update({ lipColorMode: lipColorMode.value });
      renderWorkflow();
      pagePreviewStatus.textContent = "主唇部效果设置已更新。";
    });
    lipColorInput.addEventListener("input", () => state.update({ lipColorValue: lipColorInput.value }));
    lipPanelOptions.addEventListener("change", (event) => {
      const modeInput = event.target.closest("[data-lip-panel-mode]");
      if (!modeInput) return;
      const index = Number(modeInput.dataset.lipPanelMode);
      const next = state.get().lipPanels.map((panel, panelIndex) => (
        panelIndex === index ? { ...panel, mode: modeInput.value } : panel
      ));
      state.update({ lipPanels: next });
      renderWorkflow();
      pagePreviewStatus.textContent = `右侧第 ${index + 1} 个唇色设置已更新。`;
    });
    lipPanelOptions.addEventListener("input", (event) => {
      const valueInput = event.target.closest("[data-lip-panel-value]");
      if (!valueInput) return;
      const index = Number(valueInput.dataset.lipPanelValue);
      state.update({ lipPanels: state.get().lipPanels.map((panel, panelIndex) => (
        panelIndex === index ? { ...panel, value: valueInput.value } : panel
      )) });
    });
    textMode.addEventListener("change", () => {
      state.update({ textMode: textMode.value });
      renderWorkflow();
      pagePreviewStatus.textContent = "模板文字设置已更新。";
    });
    textInput.addEventListener("input", () => state.update({ textOverride: textInput.value }));
    singleGenerate.addEventListener("click", saveCurrentPage);
    batchGenerate.addEventListener("click", toggleCurrentPageSelection);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeModal();
    });
    const handleWorkspaceKeydown = (event) => {
      if (event.key === "Backspace") {
        if (!root.classList.contains("active") || setWorkspace.hidden || event.defaultPrevented || event.isComposing
          || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.target?.isContentEditable
          || event.target?.closest?.("input, textarea, select, [role='textbox']")) return;
        const deleteButton = setLayerEditor.querySelector("[data-layer-delete]");
        if (!deleteButton) return;
        event.preventDefault();
        deleteButton.click();
        return;
      }
      if (event.key !== "Escape" || modal.hidden) return;
      if (!pagePreview.hidden) closePagePreview();
      else closeModal();
    };
    root.ownerDocument?.addEventListener("keydown", handleWorkspaceKeydown);
    productInput.addEventListener("change", () => {
      const file = productInput.files?.[0];
      if (!file) return;
      applyProductFile(file);
    });
    productPaste.addEventListener("click", () => productPaste.focus());
    pageProductPaste.addEventListener("click", () => pageProductPaste.focus());
    modal.addEventListener("paste", (event) => {
      const item = Array.from(event.clipboardData?.items || []).find((entry) => entry.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      applyProductFile(file);
      productPaste.querySelector("span").textContent = "已粘贴，可继续替换产品图片";
      pageProductPaste.querySelector("span").textContent = "已粘贴产品图，可继续替换";
    });
    addShadeButton.addEventListener("click", addShade);
    shadeInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addShade();
      }
    });
    shadeList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-shade]");
      if (!button) return;
      const next = removeTemplateShade(state.get().shades, button.dataset.removeShade);
      state.update({ shades: next, workflowStatus: next.length ? `已保留 ${next.length} 个色号。` : "上传产品图后，可添加多个色号。" });
      renderWorkflow();
    });
    workflowSubmit.addEventListener("click", () => { void generateSelectedPages(); });
    render();
    void loadImportedLibrary();
    return {
      getState: () => state.get(),
      selectTemplate,
      openTemplate,
      openTemplateWorkspace,
      closeModal,
      destroy() {
        if (destroyed) return;
        saveCanvasDraft();
        destroyed = true;
        root.ownerDocument.removeEventListener("keydown", handleWorkspaceKeydown);
        root.ownerDocument.removeEventListener("copy", handleCanvasCopy);
        root.ownerDocument.removeEventListener("paste", handleCanvasPaste);
        root.ownerDocument.defaultView.removeEventListener("pagehide", saveCanvasDraft);
        if (productObjectUrl) URL.revokeObjectURL(productObjectUrl);
      }
    };
  }

  const api = {
    mount,
    renderTemplateGallery,
    renderTemplatePages,
    renderTemplatePagePreview,
    renderTemplateSetWorkspace,
    templateApplyFixedElements,
    getTemplateLayers,
    renderTemplateLayers,
    renderTemplateLayerEditor,
    createTemplateLayerState,
    toggleTemplateLayerVisibility,
    toggleTemplateLayerLock,
    createTemplateCanvasState,
    moveTemplateCanvasLayer,
    scaleTemplateCanvasLayer,
    resizeTemplateCanvasLayer,
    reorderTemplateCanvasLayer,
    removeTemplateCanvasLayer,
    updateTemplateCanvasLayer,
    buildTemplateCanvasExportPlan,
    buildTemplateLayerPrompt,
    runTemplateLayerGeneration,
    renderTemplateCanvasLayers,
    createTemplateApplyState,
    createTemplateWorkflow,
    buildTemplatePrompt,
    mergeTemplateLibraries,
    addTemplateShade,
    removeTemplateShade,
    renderShadeList,
    getTemplateTextStyles,
    templates: IMPORTED_TEMPLATES
  };
  global.FrameTemplateApply = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
