(function expose(rootScope, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (rootScope) rootScope.DirectVisualAnalysisWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const MAX_ASSETS = 12;
  const DEFAULT_QUESTION = "分析这些图片的构图、排版、视觉元素和可复用规律";
  const reportSections = [
    ["总体结论", "summary"],
    ["构图规律", "composition"],
    ["版式与信息层级", "layout"],
    ["视觉元素", "visualElements"],
    ["色彩与光线", "colorAndLighting"],
    ["文案与字体关系", "copyAndTypography"],
    ["差异与例外", "differences"]
  ];

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function assetUrl(asset) {
    return asset?.thumbnailUrl || asset?.url || "";
  }

  function createController(options = {}) {
    if (typeof options.request !== "function") throw new Error("request is required");
    const documentRef = options.document || globalThis.document;
    const root = options.root || documentRef?.querySelector?.("#visualResearchView");
    if (!root) throw new Error("direct visual analysis root is required");

    const request = options.request;
    const upload = options.upload || (async (files) => {
      const assets = [];
      for (let offset = 0; offset < files.length; offset += 8) {
        const formData = new FormData();
        files.slice(offset, offset + 8).forEach((file) => formData.append("files", file));
        const result = await request("/api/reference-assets/upload", { method: "POST", body: formData });
        assets.push(...(result?.assets || []));
      }
      return { assets };
    });
    const state = { assets: [], question: "", quote: null, report: null, status: "idle", error: "" };
    let availableAssets = [];
    let visible = true;
    let destroyed = false;
    let quoteEpoch = 0;
    let activeQuoteToken = 0;
    let quotedPayload = null;

    function questionValue() {
      const input = root.querySelector?.("[data-direct-visual-question]");
      return typeof input?.value === "string" ? input.value.trim() : state.question;
    }

    function updateQuestion() {
      const nextQuestion = questionValue();
      if (nextQuestion === state.question) return false;
      state.question = nextQuestion;
      const hadQuote = Boolean(state.quote || activeQuoteToken);
      invalidateQuote();
      if (hadQuote) render();
      return true;
    }

    function invalidateQuote() {
      quoteEpoch += 1;
      activeQuoteToken = 0;
      quotedPayload = null;
      state.quote = null;
      if (state.status === "loading") state.status = "idle";
    }

    function showCapacityError() {
      state.status = "idle";
      state.error = `最多可选择 ${MAX_ASSETS} 张图片`;
      render();
    }

    function thumbnail(asset, index) {
      const url = assetUrl(asset);
      return `<article class="direct-visual-analysis-thumbnail">
        ${url ? `<img src="${escapeHtml(url)}" alt="图 ${index + 1}: ${escapeHtml(asset.fileName || "参考图片")}">` : "<span class=\"direct-visual-analysis-thumbnail-placeholder\">图片</span>"}
        <div><strong>图 ${index + 1}</strong><small>${escapeHtml(asset.fileName || "已选素材")}</small></div>
        <div class="direct-visual-analysis-thumbnail-actions">
          <button type="button" data-direct-visual-action="move-left" data-asset-id="${escapeHtml(asset.id)}" ${index === 0 ? "disabled" : ""}>左移</button>
          <button type="button" data-direct-visual-action="move-right" data-asset-id="${escapeHtml(asset.id)}" ${index === state.assets.length - 1 ? "disabled" : ""}>右移</button>
          <button type="button" data-direct-visual-action="remove" data-asset-id="${escapeHtml(asset.id)}">移除</button>
        </div>
      </article>`;
    }

    function quotePanel() {
      if (!state.quote) return "";
      const quote = state.quote;
      return `<section class="direct-visual-analysis-confirmation" aria-live="polite">
        <h3>确认本次分析</h3>
        <dl><div><dt>服务商</dt><dd>${escapeHtml(quote.provider)}</dd></div><div><dt>模型</dt><dd>${escapeHtml(quote.model)}</dd></div><div><dt>图片数量</dt><dd>${Number(quote.imageCount)} 张图片</dd></div><div><dt>模型调用</dt><dd>${Number(quote.callCount)} 次模型调用</dd></div><div><dt>最高预估费用</dt><dd>¥${Number(quote.maxEstimatedCost).toFixed(2)}</dd></div></dl>
        <p>确认后仅发起 1 次分析请求。</p>
        <div class="direct-visual-analysis-actions"><button type="button" class="secondary-button" data-direct-visual-action="cancel-confirmation">取消</button><button type="button" class="primary-button" data-direct-visual-action="confirm-analysis">确认并分析</button></div>
      </section>`;
    }

    function list(values) {
      return Array.isArray(values) && values.length ? `<ul>${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : "<p>暂无可总结的内容。</p>";
    }

    function reportPanel() {
      if (!state.report) return "<p class=\"direct-visual-analysis-empty\">完成分析后将在这里显示中文报告。</p>";
      const report = state.report;
      return `<div class="direct-visual-analysis-report">${reportSections.map(([title, key]) => `<section><h3>${title}</h3>${key === "summary" ? `<p>${escapeHtml(report[key])}</p>` : list(report[key])}</section>`).join("")}
        <section><h3>可复用规律</h3>${Array.isArray(report.reusablePatterns) && report.reusablePatterns.length ? `<ul>${report.reusablePatterns.map((item) => `<li><b>${escapeHtml(item.pattern)}</b>（图 ${item.imageIndexes.join("、")} · 置信度 ${Math.round(Number(item.confidence) * 100)}%）</li>`).join("")}</ul>` : "<p>暂无可复用规律。</p>"}</section>
        <section><h3>逐图简述</h3><ol>${(report.perImage || []).map((item) => `<li><b>图 ${Number(item.imageIndex)}</b>：${escapeHtml(item.note)}</li>`).join("")}</ol></section>
      </div>`;
    }

    function availableOptions() {
      const selected = new Set(state.assets.map((asset) => asset.id));
      return availableAssets.filter((asset) => !selected.has(asset.id)).map((asset) => (
        `<option value="${escapeHtml(asset.id)}">${escapeHtml(asset.fileName || asset.id)}</option>`
      )).join("");
    }

    function render() {
      if (destroyed) return;
      const canAnalyze = state.assets.length > 0 && state.assets.length <= MAX_ASSETS && state.status !== "loading";
      root.innerHTML = `<div class="direct-visual-analysis-layout">
        <section class="direct-visual-analysis-panel"><header><p>DIRECT VISUAL ANALYSIS</p><h2>输入图片</h2><span>选择或上传 1–12 张已有参考素材；拖动顺序以编号为准。</span></header>
          <div class="direct-visual-analysis-inputs"><label class="direct-visual-analysis-upload"><span>上传新素材</span><input type="file" accept="image/*" multiple data-direct-visual-upload><small>上传后自动加入本次分析</small></label>
            <label><span>已保存素材</span><select multiple data-direct-visual-existing>${availableOptions()}</select></label><button type="button" class="secondary-button" data-direct-visual-action="add-existing">加入所选素材</button></div>
          <div class="direct-visual-analysis-thumbnail-grid">${state.assets.map(thumbnail).join("") || "<p class=\"direct-visual-analysis-empty\">尚未选择图片。</p>"}</div>
          ${state.assets.length >= MAX_ASSETS ? `<p class="direct-visual-analysis-message">最多可选择 ${MAX_ASSETS} 张图片。</p>` : ""}
        </section>
        <section class="direct-visual-analysis-panel"><header><p>QUESTION</p><h2>分析要求</h2><span>可选；留空时将使用默认问题。</span></header>
          <textarea rows="4" data-direct-visual-question placeholder="${DEFAULT_QUESTION}">${escapeHtml(state.question)}</textarea>
          <div class="direct-visual-analysis-actions"><button type="button" class="primary-button" data-direct-visual-action="request-quote" ${canAnalyze ? "" : "disabled"}>分析这些图片</button><button type="button" class="secondary-button" data-direct-visual-action="reset">开始新的分析</button></div>
          ${state.status === "loading" ? "<p class=\"direct-visual-analysis-message\" role=\"status\">正在处理，请稍候…</p>" : ""}
          ${state.error ? `<div class="direct-visual-analysis-error" role="alert"><p>${escapeHtml(state.error)}</p><button type="button" class="secondary-button" data-direct-visual-action="retry">重新获取报价</button></div>` : ""}
          ${quotePanel()}
        </section>
        <section class="direct-visual-analysis-panel direct-visual-analysis-result"><header><p>REPORT</p><h2>分析结果</h2><span>每次确认只生成一份报告。</span></header>${reportPanel()}</section>
      </div>`;
    }

    function addAssets(assets) {
      const known = new Set(state.assets.map((asset) => asset.id));
      const additions = (assets || []).filter((asset) => asset?.id && !known.has(asset.id));
      if (state.assets.length + additions.length > MAX_ASSETS) {
        showCapacityError();
        return false;
      }
      invalidateQuote();
      state.assets = [...state.assets, ...additions];
      state.report = null;
      state.error = "";
      state.status = "idle";
      render();
      return true;
    }

    async function addFiles(files) {
      if (!files?.length) return;
      if (state.assets.length + files.length > MAX_ASSETS) {
        showCapacityError();
        return false;
      }
      state.status = "loading";
      state.error = "";
      render();
      try {
        const result = await upload([...files]);
        addAssets(result?.assets || []);
      } catch (error) {
        state.status = "idle";
        state.error = error.message || "图片上传失败，请重试";
        render();
      }
    }

    async function loadReferenceAssets() {
      try {
        const result = await request("/api/reference-assets?limit=100", { method: "GET" });
        availableAssets = Array.isArray(result?.assets) ? result.assets : [];
        render();
      } catch (error) {
        state.error = error.message || "无法加载已保存素材";
        render();
      }
    }

    async function requestQuote() {
      updateQuestion();
      if (!state.assets.length || state.assets.length > MAX_ASSETS) {
        state.error = `请选择 1–${MAX_ASSETS} 张图片`;
        render();
        return;
      }
      state.error = "";
      invalidateQuote();
      state.status = "loading";
      const quoteToken = ++quoteEpoch;
      activeQuoteToken = quoteToken;
      const payload = { assetIds: state.assets.map((asset) => asset.id), question: state.question || DEFAULT_QUESTION };
      render();
      try {
        const result = await request("/api/direct-visual-analysis/quote", {
          method: "POST",
          body: payload
        });
        if (activeQuoteToken !== quoteToken) return;
        state.quote = result?.quote || null;
        state.status = "idle";
        if (!state.quote) throw new Error("未收到有效报价");
        quotedPayload = { ...payload, assetIds: [...payload.assetIds] };
      } catch (error) {
        if (activeQuoteToken !== quoteToken) return;
        state.status = "idle";
        state.error = error.message || "无法获取分析报价";
      } finally {
        if (activeQuoteToken === quoteToken) activeQuoteToken = 0;
      }
      if (!destroyed && quoteEpoch === quoteToken) render();
    }

    async function confirmAnalysis() {
      if (!state.quote || !quotedPayload || state.status === "loading") return;
      state.status = "loading";
      state.error = "";
      render();
      try {
        const result = await request("/api/direct-visual-analysis/analyze", {
          method: "POST",
          body: { ...quotedPayload, assetIds: [...quotedPayload.assetIds], confirm: true }
        });
        state.report = result?.analysis?.report || null;
        invalidateQuote();
        state.status = "idle";
        if (!state.report) throw new Error("未收到有效分析结果");
      } catch (error) {
        state.status = "idle";
        invalidateQuote();
        state.error = error.message || "分析失败，请重新获取报价后再试";
      }
      render();
    }

    function moveAsset(assetId, direction) {
      const index = state.assets.findIndex((asset) => asset.id === assetId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= state.assets.length) return;
      const assets = [...state.assets];
      [assets[index], assets[nextIndex]] = [assets[nextIndex], assets[index]];
      invalidateQuote();
      state.assets = assets;
      state.report = null;
      render();
    }

    function handleClick(event) {
      const target = event.target?.closest?.("[data-direct-visual-action]");
      if (!target) return;
      event.preventDefault();
      const action = target.dataset.directVisualAction;
      if (action === "request-quote" || action === "retry") return requestQuote();
      if (action === "confirm-analysis") return confirmAnalysis();
      if (action === "cancel-confirmation") { invalidateQuote(); state.status = "idle"; render(); return; }
      if (action === "reset") { invalidateQuote(); state.assets = []; state.question = ""; state.report = null; state.status = "idle"; state.error = ""; render(); return; }
      if (action === "remove") { invalidateQuote(); state.assets = state.assets.filter((asset) => asset.id !== target.dataset.assetId); state.report = null; render(); return; }
      if (action === "move-left") { moveAsset(target.dataset.assetId, -1); return; }
      if (action === "move-right") { moveAsset(target.dataset.assetId, 1); return; }
      if (action === "add-existing") {
        const select = root.querySelector?.("[data-direct-visual-existing]");
        const selectedIds = [...(select?.selectedOptions || [])].map((option) => option.value);
        addAssets(availableAssets.filter((asset) => selectedIds.includes(asset.id)));
        return;
      }
    }

    function handleChange(event) {
      if (event.target?.matches?.("[data-direct-visual-upload]")) return addFiles([...event.target.files || []]);
      if (event.target?.matches?.("[data-direct-visual-question]")) updateQuestion();
    }

    root.addEventListener("click", handleClick);
    root.addEventListener("change", handleChange);
    root.addEventListener("input", handleChange);
    render();
    if (visible) loadReferenceAssets();

    return {
      addFiles,
      setAssets(assets) { state.assets = []; addAssets(assets); },
      getState: () => ({ ...state, assets: [...state.assets] }),
      show() { visible = true; loadReferenceAssets(); },
      hide() { visible = false; },
      destroy() { destroyed = true; root.removeEventListener("click", handleClick); root.removeEventListener("change", handleChange); root.removeEventListener("input", handleChange); }
    };
  }

  return { createController };
}));
