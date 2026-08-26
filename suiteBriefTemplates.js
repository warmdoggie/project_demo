(function defineSuiteBriefTemplates(globalScope) {
  const MAX_SUITE_BRIEF_LENGTH = 1000;
  const COMMON_FIDELITY = "严格依据参考图还原产品；Logo、字体、包装文字、图案、结构、比例、材质与颜色一个都不能少，不得变形、改写或重新设计；无法识别的内容标记为需人工确认。同套产品外观与色号始终一致。";
  const COMMON_OUTPUT = "由文字模型按所选图片数量拆分套图；每个图位分别规划不同的构图、妆效展示和英文电商文案，避免重复；逐图输出图位目标、创意主题、构图、产品摆放、模特/妆效、背景道具、英文主副标题、卖点短句及反向约束。";

  const TEMPLATE_DEFINITIONS = Object.freeze([
    Object.freeze({
      id: "charm_lip_oil",
      label: "马卡龙挂件透明唇油",
      targetMarket: "欧美市场",
      imageCount: 6,
      shadeCount: 1,
      summary: "产品：基本无色的挂件唇油。风格：马卡龙果冻感唇油 + 欧美 clean girl 水光唇 + 可爱挂饰配件风。卖点：透明水光、滋润保湿、唇纹看起来更柔和、挂件可挂包包/钥匙。模特：20 岁左右欧美女性，干净高级自然脸，饱满但不过度夸张的水光唇，金棕/浅棕自然发。保持精致自然，避免廉价网红感、儿童卡通感和浓艳唇色。"
    }),
    Object.freeze({
      id: "mature_foundation_stick",
      label: "成熟肌奢华粉底棒",
      targetMarket: "欧美市场",
      imageCount: 6,
      shadeCount: 1,
      summary: "产品：粉底棒。风格：50 岁左右欧美女性 + 高遮瑕 + 贵气底妆 + 奢华大牌感。卖点：高遮瑕修饰斑点/暗沉/肤色不均，膏体顺滑易推，成熟肌友好，妆面细腻服帖，棒状便携。模特保留真实成熟美感与自然白发丝，不过度磨皮；妆效有修饰度但不能厚重假面。避免年轻女孩、纯黑发、卡粉油腻、错误包装和廉价塑料感。"
    }),
    Object.freeze({
      id: "pastel_makeup_case",
      label: "Pastel Vanity 多功能彩妆盒",
      targetMarket: "欧美市场",
      imageCount: 6,
      shadeCount: 1,
      summary: "产品：多功能彩妆盒。风格：欧美甜酷公主 + Pastel Vanity 高级礼物感，奶油裸粉低饱和。卖点：眼影/腮红/面部粉区/镜子/小刷具一盒多用，爱心外观，新手友好，便携补妆，适合送礼。必须清楚展示真实分区、镜子和刷具；模特眼影、腮红与盘内颜色一致。避免儿童玩具感、廉价卡通、高饱和糖果色、暗黑风和红色背景。"
    }),
    Object.freeze({
      id: "watermelon_lip_tint",
      label: "韩系夏日西瓜染唇液",
      targetMarket: "韩国市场",
      imageCount: 5,
      shadeCount: 4,
      summary: "产品：西瓜造型染唇液。风格：韩系夏日清凉 + 清爽果感电商风；薄荷绿背景，可用西瓜切片、冰块、水珠、清水飞溅、透明亚克力和冷感玻璃。卖点：初涂水润、速干、可叠涂、易卸、可搭配唇油/唇线笔。颜色以手臂薄涂干后试色为准；上唇保持同色相，浅两个色阶并降低约一半浓度，呈半哑光染色效果。避免玻璃唇、水光唇釉、过饱和红唇和儿童卡通感。"
    }),
    Object.freeze({
      id: "soft_glam_shimmer_lip_oil",
      label: "Soft Glam 微闪透明唇油",
      targetMarket: "欧美市场",
      imageCount: 5,
      shadeCount: 1,
      summary: "产品：水润无色微闪唇油。风格：欧美 Soft Glam INS 轻奢感；精致自然模特、细腻面部高光、明显玻璃感水光唇、温柔高级背景，可加少量珠光/镜面道具。重点表达微闪高级感、拍照出片、社交妆容加分与轻奢感。避免大颗粒廉价亮片、油腻妆面、艳丽唇色和杂乱背景。"
    })
  ]);
  const TEMPLATE_BY_ID = new Map(TEMPLATE_DEFINITIONS.map((template) => [template.id, template]));

  function cleanText(value) {
    return String(value ?? "").trim();
  }

  function positiveInteger(value, fallback) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  function listSuiteBriefTemplates() {
    return TEMPLATE_DEFINITIONS.map(({ id, label, targetMarket, imageCount, shadeCount }) => ({
      id, label, targetMarket, imageCount, shadeCount
    }));
  }

  function formValue(documentLike, id) {
    return cleanText(documentLike?.getElementById?.(id)?.value);
  }

  function readSuiteBriefForm(documentLike) {
    const base = {
      mode: formValue(documentLike, "temuCreativeInputMode") || "freeform",
      freeformDirection: formValue(documentLike, "temuCreativeDirection"),
      templateDraft: formValue(documentLike, "temuSuiteTemplateDraft")
    };
    if (base.mode === "curated_template") {
      base.imageCount = formValue(documentLike, "temuSuiteTemplateImageCount");
    }
    return base;
  }

  function resolveSuiteImageCount(input = {}, fallback = 6) {
    if (input.mode !== "curated_template") return positiveInteger(fallback, 6);
    const imageCount = Number(input.imageCount);
    if (!Number.isInteger(imageCount) || imageCount < 1 || imageCount > 6) {
      throw new Error("套图数量必须为 1 到 6 张。");
    }
    return imageCount;
  }

  function applySuiteBriefTemplateToForm(documentLike) {
    const draft = createSuiteBriefDraft({
      templateId: formValue(documentLike, "temuSuiteTemplateId"),
      targetMarket: formValue(documentLike, "temuSuiteTemplateMarket"),
      imageCount: formValue(documentLike, "temuSuiteTemplateImageCount"),
      shadeCount: formValue(documentLike, "temuSuiteTemplateShadeCount"),
      customDetails: formValue(documentLike, "temuSuiteTemplateCustomDetails")
    });
    const draftField = documentLike?.getElementById?.("temuSuiteTemplateDraft");
    if (!draftField) throw new Error("找不到套图模板编辑区。");
    draftField.value = draft;
    return draft;
  }

  function createSuiteBriefDraft(input = {}) {
    const template = TEMPLATE_BY_ID.get(cleanText(input.templateId));
    if (!template) throw new Error("未知的套图模板，请重新选择。");
    const targetMarket = cleanText(input.targetMarket) || template.targetMarket;
    const imageCount = positiveInteger(input.imageCount, template.imageCount);
    const shadeCount = positiveInteger(input.shadeCount, template.shadeCount);
    const customDetails = cleanText(input.customDetails);
    const parts = [
      `为 Temu ${targetMarket}制作 ${imageCount} 张产品主副图，图片文字使用英文，提供 ${shadeCount} 个色号。`,
      COMMON_FIDELITY,
      template.summary,
      customDetails ? `本次可变细节：${customDetails}` : "",
      COMMON_OUTPUT
    ].filter(Boolean);
    const draft = parts.join("\n");
    if ([...draft].length > MAX_SUITE_BRIEF_LENGTH) {
      throw new Error(`套图概括提示词不能超过 ${MAX_SUITE_BRIEF_LENGTH} 个字符。`);
    }
    return draft;
  }

  function resolveSuiteCreativeDirection(input = {}) {
    if (input.mode !== "curated_template") return cleanText(input.freeformDirection);
    const draft = cleanText(input.templateDraft);
    if (!draft) throw new Error("请选择模板并确认套图概括提示词。");
    if ([...draft].length > MAX_SUITE_BRIEF_LENGTH) {
      throw new Error(`套图概括提示词不能超过 ${MAX_SUITE_BRIEF_LENGTH} 个字符。`);
    }
    return draft;
  }

  const api = Object.freeze({
    MAX_SUITE_BRIEF_LENGTH,
    applySuiteBriefTemplateToForm,
    createSuiteBriefDraft,
    listSuiteBriefTemplates,
    readSuiteBriefForm,
    resolveSuiteImageCount,
    resolveSuiteCreativeDirection
  });

  if (typeof module === "object" && module.exports) module.exports = api;
  if (globalScope) globalScope.FrameSuiteBriefTemplates = api;
})(typeof window !== "undefined" ? window : globalThis);
