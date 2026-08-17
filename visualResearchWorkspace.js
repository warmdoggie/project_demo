(function expose(rootScope, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (rootScope) rootScope.FrameVisualResearchWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const activeStatuses = new Set(["analyzing_smoke", "analyzing_remaining", "awaiting_synthesis"]);
  const stageNames = [
    ["images", "图片集"],
    ["analysis", "AI 分析"],
    ["rules", "规律总结"],
    ["validation", "应用验证"]
  ];
  const decisionLabels = {
    accepted: "已接受",
    edited: "编辑后接受",
    rejected: "已拒绝",
    uncertain: "不确定"
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function createVisualResearchWorkspace(options = {}) {
    if (typeof options.request !== "function") throw new Error("request is required");
    const documentRef = options.document || globalThis.document;
    const root = options.root || documentRef?.querySelector?.("#visualResearchView") || null;
    if (!root) throw new Error("visual research root is required");

    const request = options.request;
    const getCurrentUser = options.getCurrentUser || (() => null);
    const clock = options.clock || (() => new Date());
    const scheduleTimeout = options.setTimeout || globalThis.setTimeout;
    const cancelTimeout = options.clearTimeout || globalThis.clearTimeout;
    const pollDelayMs = options.pollDelayMs ?? 1500;
    const state = {
      run: null,
      runId: "",
      stage: "images",
      visible: true,
      destroyed: false,
      pollTimer: null,
      quoteTimer: null,
      requestEpoch: 0,
      message: "",
      generationMessage: "",
      constraintPreview: null,
      ruleErrors: {},
      operationQuotes: {},
      quoteErrors: {},
      quoteRequests: new Map(),
      projects: [],
      mutationPending: false
    };

    function runPathFor(runId, ...segments) {
      return ["", "api", "visual-research", "runs", encodeURIComponent(runId), ...segments.map(encodeURIComponent)].join("/");
    }

    function currentUser() {
      return getCurrentUser() || null;
    }

    function canAuthorOwnerActions() {
      return Boolean(state.run?.ownerUserId && currentUser()?.id === state.run.ownerUserId);
    }

    function canOperateRun() {
      const user = currentUser();
      return Boolean(user?.id && (user.id === state.run?.ownerUserId || user.role === "admin"));
    }

    function quoteKey(phase, sampleId = null) {
      return `${phase}:${sampleId || ""}`;
    }

    function currentTimeMs() {
      const value = clock();
      const date = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(date.getTime())) throw new Error("clock must return a valid date");
      return date.getTime();
    }

    function quoteExpired(quote) {
      const expiresAt = new Date(quote?.expiresAt).getTime();
      return !Number.isFinite(expiresAt) || expiresAt <= currentTimeMs();
    }

    function quoteNeeds(run = state.run) {
      if (!run || !canAuthorOwnerActions()) return [];
      const needs = [];
      if (!run.approvals?.smoke) needs.push({ phase: "smoke", sampleId: null });
      if (!run.approvals?.remaining && run.status === "awaiting_remaining_approval") {
        needs.push({ phase: "completion", sampleId: null });
      }
      (run.samples || []).filter((sample) => sample.status === "failed").forEach((sample) => {
        needs.push({ phase: "observation_retry", sampleId: sample.sampleId });
      });
      if (run.synthesisWork?.status === "failed" && run.synthesisWork.failure?.retryable === true) {
        needs.push({ phase: "synthesis_retry", sampleId: null });
      }
      return needs;
    }

    function validQuoteResponse(quote, { phase, sampleId }) {
      const operations = quote?.operations;
      const numberFields = [
        "totalCalls", "observationImages", "primaryObservationRequests", "conditionalRepairRequests",
        "maximumObservationProviderRequests", "synthesisRequests", "maximumProviderRequests",
        "observationCostCny", "synthesisCostCny", "estimatedCostCny", "maximumEstimatedCostCny"
      ];
      return Boolean(quote && typeof quote === "object" && !Array.isArray(quote)
        && [quote.digest, quote.provider, quote.requestedModel, quote.expiresAt].every((value) => typeof value === "string" && value)
        && quote.phase === phase && (quote.sampleId || null) === (sampleId || null)
        && operations && typeof operations === "object" && !Array.isArray(operations)
        && [operations.observation, operations.synthesis].every((value) => Number.isInteger(value) && value >= 0)
        && numberFields.every((field) => typeof quote[field] === "number" && Number.isFinite(quote[field]) && quote[field] >= 0)
        && quote.totalCalls === operations.observation + operations.synthesis
        && quote.observationImages === operations.observation
        && quote.primaryObservationRequests === quote.observationImages
        && quote.conditionalRepairRequests === quote.observationImages
        && quote.maximumObservationProviderRequests === quote.observationImages * 2
        && quote.synthesisRequests === operations.synthesis
        && quote.maximumProviderRequests === quote.maximumObservationProviderRequests + quote.synthesisRequests
        && Number.isFinite(new Date(quote.expiresAt).getTime()));
    }

    function discardQuote(key, message) {
      const quotes = { ...state.operationQuotes };
      delete quotes[key];
      state.operationQuotes = quotes;
      if (message) state.quoteErrors = { ...state.quoteErrors, [key]: message };
    }

    function storeQuote(key, quote) {
      state.operationQuotes = { ...state.operationQuotes, [key]: quote };
      const errors = { ...state.quoteErrors };
      delete errors[key];
      state.quoteErrors = errors;
    }

    function fetchOperationQuote(context, { phase, sampleId = null }, { allowExpiredReplacement = true } = {}) {
      const key = quoteKey(phase, sampleId);
      if (!state.visible || state.destroyed || !contextIsCurrent(context)) return Promise.resolve(null);
      if (state.quoteRequests.has(key)) return state.quoteRequests.get(key);
      const requestOnce = async () => {
        const data = await request(runPathFor(context.runId, "quotes"), {
          method: "POST",
          body: { phase, ...(sampleId ? { sampleId } : {}) }
        });
        if (!validQuoteResponse(data?.quote, { phase, sampleId })) throw new Error("报价响应无效");
        return data.quote;
      };
      let quoteRequest;
      quoteRequest = (async () => {
        try {
          let quote = await requestOnce();
          if (!contextIsCurrent(context)) return null;
          if (quoteExpired(quote)) {
            discardQuote(key);
            if (!allowExpiredReplacement || !state.visible || state.destroyed) {
              if (state.visible && !state.destroyed) discardQuote(key, "Quote expired; refresh required");
              return null;
            }
            quote = await requestOnce();
            if (!contextIsCurrent(context)) return null;
            if (quoteExpired(quote)) {
              discardQuote(key, "Quote expired; refresh required");
              return null;
            }
          }
          storeQuote(key, quote);
          return quote;
        } catch (error) {
          if (contextIsCurrent(context)) discardQuote(key, error.message || "报价加载失败");
          return null;
        }
      })().finally(() => {
        if (state.quoteRequests.get(key) === quoteRequest) state.quoteRequests.delete(key);
      });
      state.quoteRequests.set(key, quoteRequest);
      return quoteRequest;
    }

    async function refreshOperationQuotes(context) {
      if (!state.visible || state.destroyed || !contextIsCurrent(context)) return;
      const needs = quoteNeeds();
      const neededKeys = new Set(needs.map(({ phase, sampleId }) => quoteKey(phase, sampleId)));
      state.operationQuotes = Object.fromEntries(Object.entries(state.operationQuotes).filter(([key]) => neededKeys.has(key)));
      state.quoteErrors = Object.fromEntries(Object.entries(state.quoteErrors).filter(([key]) => neededKeys.has(key)));
      await Promise.all(needs.map((need) => {
        const key = quoteKey(need.phase, need.sampleId);
        const quote = state.operationQuotes[key];
        if (quote && !quoteExpired(quote)) return quote;
        if (quote) discardQuote(key);
        return fetchOperationQuote(context, need);
      }));
      if (contextIsCurrent(context)) scheduleQuoteRefresh();
    }

    async function refreshOperationQuote(context, { phase, sampleId = null }) {
      await fetchOperationQuote(context, { phase, sampleId });
      if (contextIsCurrent(context)) scheduleQuoteRefresh();
    }

    function quoteCard(phase, sampleId, actionAttribute, actionLabel) {
      const key = quoteKey(phase, sampleId);
      const quote = state.operationQuotes[key];
      const error = state.quoteErrors[key];
      if (!quote) {
        return `<div class="visual-research-quote-card" data-quote-phase="${escapeHtml(phase)}"><p>${escapeHtml(error || "正在加载服务器报价…")}</p><button type="button" disabled>${escapeHtml(actionLabel)}</button></div>`;
      }
      const expired = quoteExpired(quote);
      return `<div class="visual-research-quote-card${expired ? " is-expired" : ""}" data-quote-phase="${escapeHtml(phase)}">
        <div class="visual-research-quote-heading"><strong>${escapeHtml(quote.provider)}</strong><span>${escapeHtml(quote.requestedModel)}</span></div>
        <dl><div><dt>观察图片</dt><dd>${Number(quote.observationImages || 0)}</dd></div><div><dt>主要分析请求</dt><dd>${Number(quote.primaryObservationRequests || 0)}</dd></div><div><dt>条件修复请求</dt><dd>${Number(quote.conditionalRepairRequests || 0)}</dd></div><div><dt>综合请求</dt><dd>${Number(quote.synthesisRequests || 0)}</dd></div><div><dt>最多请求</dt><dd>${Number(quote.maximumProviderRequests || 0)}</dd></div></dl>
        ${Number(quote.observationImages || 0) ? "<p>单张图片最多 2 次请求（1 次分析 + 最多 1 次结构修复）</p>" : ""}
        <p>观察单价 ¥${Number(quote.observationCostCny || 0).toFixed(2)} · 综合单价 ¥${Number(quote.synthesisCostCny || 0).toFixed(2)}</p>
        <p><b>最高预估费用 ¥${Number(quote.maximumEstimatedCostCny || 0).toFixed(2)}</b> · 有效期至 ${escapeHtml(quote.expiresAt)}</p>
        ${expired ? "<p class=\"visual-research-quote-expired\" role=\"status\">报价已过期，正在等待新报价。</p>" : ""}
        <button type="button" class="primary-button" ${actionAttribute}${expired ? " disabled" : ""}>${escapeHtml(actionLabel)}</button>
      </div>`;
    }

    function contextFor(runId = state.runId) {
      state.requestEpoch += 1;
      state.mutationPending = false;
      state.quoteRequests.clear();
      return { epoch: state.requestEpoch, runId };
    }

    function contextIsCurrent(context) {
      return !state.destroyed && context.epoch === state.requestEpoch && context.runId === state.runId;
    }

    function sampleImageUrl(sample) {
      return sample?.referenceAssetId
        ? `/api/stored-objects/reference-assets/${encodeURIComponent(sample.referenceAssetId)}`
        : "";
    }

    function stageTabs() {
      return `<nav class="visual-research-stage-tabs" role="tablist" aria-label="视觉研究阶段">${stageNames.map(([id, label], index) => {
        const selected = state.stage === id;
        return `<button type="button" id="visual-research-tab-${id}" role="tab" data-visual-research-stage="${id}" aria-controls="visual-research-panel-${id}" aria-selected="${selected}" tabindex="${selected ? "0" : "-1"}"><b>${index + 1}</b><span>${label}</span></button>`;
      }).join("")}</nav>`;
    }

    function startPanel() {
      const projects = state.projects;
      const optionsHtml = projects.length
        ? projects.map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name || project.id)}</option>`).join("")
        : "<option value=\"\">暂无已准备项目</option>";
      return `<section class="visual-research-start-panel" aria-label="开始视觉研究">
        <div><h2>开始新的视觉研究</h2><p>选择已准备的图片项目，并说明希望 AI 总结的问题。</p></div>
        <label>已准备项目<select data-visual-research-project required${projects.length ? "" : " disabled"}>${optionsHtml}</select></label>
        <label>研究问题<textarea data-visual-research-question required placeholder="例如：总结这组主图稳定复现的构图与光线规律"></textarea></label>
        <button type="button" class="primary-button" data-visual-research-create${projects.length ? "" : " disabled"}>创建研究</button>
        <div class="visual-research-open-existing"><label>已有研究 ID<input data-visual-research-open-id placeholder="输入 runId"></label><button type="button" class="secondary-button" data-visual-research-open>打开已有研究</button></div>
      </section>`;
    }

    function sampleCard(sample) {
      const failed = sample.status === "failed";
      const statusLabels = {
        waiting: "等待分析",
        pending: "排队中",
        running: "分析中",
        ready: "分析完成",
        failed: "分析失败",
        excluded: "已排除"
      };
      return `<article class="visual-research-sample-card" data-sample-status="${escapeHtml(sample.status)}">
        ${sampleImageUrl(sample) ? `<img src="${sampleImageUrl(sample)}" alt="研究图片 ${escapeHtml(sample.sampleId)}">` : ""}
        <div><strong>${escapeHtml(sample.manifestSampleId || sample.sampleId)}</strong><span>${escapeHtml(statusLabels[sample.status] || sample.status)}</span></div>
        ${failed && canOperateRun() ? `<div class="visual-research-sample-actions">${canAuthorOwnerActions() ? quoteCard("observation_retry", sample.sampleId, `data-visual-research-confirm-observation-retry="${escapeHtml(sample.sampleId)}"`, "确认重试") : ""}<button type="button" data-visual-research-exclude="${escapeHtml(sample.sampleId)}">排除</button></div>` : ""}
      </article>`;
    }

    function imageStage() {
      const run = state.run;
      const samples = run?.samples || [];
      const approval = !run
        ? "<p>载入研究后，可先确认 1 张图片进行试分析。</p>"
        : !run.approvals?.smoke && canAuthorOwnerActions()
        ? quoteCard("smoke", null, "data-visual-research-confirm-smoke", "确认试分析")
        : !run.approvals?.remaining && run.status === "awaiting_remaining_approval" && canAuthorOwnerActions()
        ? quoteCard("completion", null, "data-visual-research-confirm-completion", "确认完成分析")
        : "<p class=\"visual-research-decision-state\">本轮图片调用范围已确认。</p>";
      return `<section class="visual-research-stage-panel" id="visual-research-panel-images" role="tabpanel" aria-labelledby="visual-research-tab-images" data-visual-research-panel="images"${state.stage === "images" ? "" : " hidden"}>
        <header><p>STAGE 01</p><h2>图片集</h2><span>${escapeHtml(run?.researchQuestion || "准备一组具有共同研究问题的图片")}</span></header>
        <div class="visual-research-sample-grid">${samples.length ? samples.map(sampleCard).join("") : "<p>尚未载入研究图片。</p>"}</div>
        <aside class="visual-research-call-boundary"><strong>模型调用确认</strong>${approval}</aside>
      </section>`;
    }

    function ontologyInspector() {
      const rules = state.run?.synthesis?.rules || [];
      const citationCount = rules.reduce((count, rule) => count
        + (rule.supportingEvidence || []).reduce((sum, evidence) => sum + (evidence.fieldIds || []).length, 0)
        + (rule.contradictingEvidence || []).reduce((sum, evidence) => sum + (evidence.fieldIds || []).length, 0), 0);
      return `<details class="visual-research-ontology-inspector"><summary>本体检查器（只读）</summary><p>本轮规律引用 ${citationCount} 项结构化观察证据。此处仅供追溯，不要求负责人逐字段确认。</p></details>`;
    }

    function analysisStage() {
      const counts = state.run?.counts || {};
      const total = counts.total || 0;
      const terminal = (counts.ready || 0) + (counts.failed || 0) + (counts.excluded || 0);
      const progress = total ? Math.round((terminal / total) * 100) : 0;
      const synthesisFailure = state.run?.synthesisWork?.status === "failed"
        ? `<aside class="visual-research-synthesis-failure" role="status"><strong>综合失败：${escapeHtml(state.run.synthesisWork.failure?.category || "unknown")}</strong>${canAuthorOwnerActions() && state.run.synthesisWork.failure?.retryable === true ? quoteCard("synthesis_retry", null, "data-visual-research-confirm-synthesis-retry", "确认重试综合") : ""}</aside>`
        : "";
      return `<section class="visual-research-stage-panel" id="visual-research-panel-analysis" role="tabpanel" aria-labelledby="visual-research-tab-analysis" data-visual-research-panel="analysis"${state.stage === "analysis" ? "" : " hidden"}>
        <header><p>STAGE 02</p><h2>AI 分析</h2><span>查看整体进度与异常图片，不需要逐字段确认。</span></header>
        <div class="visual-research-analysis-progress"><div><strong>${progress}%</strong><span>${terminal} / ${total} 张已完成</span></div><progress value="${terminal}" max="${Math.max(total, 1)}">${progress}%</progress></div>
        <div class="visual-research-sample-grid">${(state.run?.samples || []).map(sampleCard).join("") || "<p>等待载入分析进度。</p>"}</div>
        ${synthesisFailure}
        <details class="visual-research-analysis-details"><summary>查看分析细节</summary><p>完成 ${counts.ready || 0} 张，失败 ${counts.failed || 0} 张，排除 ${counts.excluded || 0} 张。</p></details>
        ${ontologyInspector()}
      </section>`;
    }

    function evidenceMarkup(evidence, kind, sampleById) {
      const label = kind === "supporting" ? "支持" : "反例";
      return (evidence || []).map((citation) => {
        const sample = sampleById.get(citation.sampleId);
        return `<figure class="visual-research-evidence-thumbnail" data-evidence-kind="${kind}">${sampleImageUrl(sample) ? `<img src="${sampleImageUrl(sample)}" alt="${label}证据 ${escapeHtml(citation.sampleId)}">` : ""}<figcaption>${label}证据 · ${escapeHtml(citation.sampleId)}</figcaption></figure>`;
      }).join("");
    }

    function evidenceStrengthMarkup(rule) {
      if (rule.evidenceStrength === "verified_performance" && rule.evidenceProvenance) {
        return `<span class="visual-research-evidence-provenance">已授权效果证据 · ${escapeHtml(rule.evidenceProvenance.evidenceId)} · ${escapeHtml(rule.evidenceProvenance.evidenceType)} · ${escapeHtml(rule.evidenceProvenance.measuredAt)}</span>`;
      }
      return "<span class=\"visual-research-evidence-provenance\">精选图相关性（不代表商业效果或因果关系）</span>";
    }

    function ruleCard(rule, sampleById, decisionsById) {
      const decision = decisionsById.get(rule.ruleId);
      const supportCount = new Set((rule.supportingEvidence || []).map((item) => item.sampleId)).size;
      const contradictionCount = new Set((rule.contradictingEvidence || []).map((item) => item.sampleId)).size;
      const appliesTo = [...(rule.appliesTo?.categories || []), ...(rule.appliesTo?.slots || [])];
      const statement = decision?.decision === "edited" ? decision.editedStatement : rule.statement;
      return `<article class="visual-research-rule-card" data-rule-id="${escapeHtml(rule.ruleId)}">
        <div class="visual-research-rule-layout">
          <div class="visual-research-rule-copy">
            <div class="visual-research-rule-meta"><span>适用于：${escapeHtml(appliesTo.join(" · ") || "当前图片集")}</span><b class="visual-research-confidence">置信度 ${Math.round((rule.confidence || 0) * 100)}%</b></div>
            ${evidenceStrengthMarkup(rule)}
            <h3>${escapeHtml(statement)}</h3>
            <p><b>机器说明：</b>${escapeHtml(rule.rationale || "未提供补充说明")}</p>
            <div class="visual-research-evidence-counts"><span>支持 ${supportCount} 张</span><span>反例 ${contradictionCount} 张</span></div>
            <div class="visual-research-evidence-strip">${evidenceMarkup(rule.supportingEvidence, "supporting", sampleById)}${evidenceMarkup(rule.contradictingEvidence, "contradicting", sampleById)}</div>
          </div>
          <div class="visual-research-rule-decision">
            <span class="visual-research-decision-state">${escapeHtml(decisionLabels[decision?.decision] || "待负责人决定")}</span>
            ${canAuthorOwnerActions() ? `
            <label>编辑后的规律<textarea data-rule-edit-statement="${escapeHtml(rule.ruleId)}">${escapeHtml(decision?.editedStatement || rule.statement)}</textarea></label>
            <label>决定说明（可选）<input data-rule-edit-rationale="${escapeHtml(rule.ruleId)}" value="${escapeHtml(decision?.rationale || "")}"></label>
            ${state.ruleErrors[rule.ruleId] ? `<p role="alert">${escapeHtml(state.ruleErrors[rule.ruleId])}</p>` : ""}
            <div class="visual-research-rule-actions">
              <button type="button" data-rule-decision="accepted" data-rule-id="${escapeHtml(rule.ruleId)}">接受</button>
              <button type="button" data-rule-decision="edited" data-rule-id="${escapeHtml(rule.ruleId)}">编辑后接受</button>
              <button type="button" data-rule-decision="rejected" data-rule-id="${escapeHtml(rule.ruleId)}">拒绝</button>
              <button type="button" data-rule-decision="uncertain" data-rule-id="${escapeHtml(rule.ruleId)}">不确定</button>
            </div>
            ` : "<p>仅研究负责人可以编辑或决定此规律。</p>"}
          </div>
        </div>
      </article>`;
    }

    function rulesStage() {
      const rules = state.run?.synthesis?.rules || [];
      const samples = new Map((state.run?.samples || []).map((sample) => [sample.sampleId, sample]));
      const decisions = new Map((state.run?.decisions || []).map((decision) => [decision.ruleId, decision]));
      return `<section class="visual-research-stage-panel" id="visual-research-panel-rules" role="tabpanel" aria-labelledby="visual-research-tab-rules" data-visual-research-panel="rules"${state.stage === "rules" ? "" : " hidden"}>
        <header><p>STAGE 03</p><h2>规律总结</h2><span>${escapeHtml(state.run?.synthesis?.summary || "AI 完成分析后，会在这里汇总可审阅的视觉规律。")}</span></header>
        <div class="visual-research-rule-list">${rules.length ? rules.map((rule) => ruleCard(rule, samples, decisions)).join("") : "<p>尚未生成规律卡片。</p>"}</div>
      </section>`;
    }

    function publishBlocker() {
      const run = state.run;
      if (!run) return "载入研究后才能验证发布条件。";
      if (!run.synthesis) return "AI 分析尚未形成规律，暂不能发布。";
      if ((run.samples || []).some((sample) => !["ready", "excluded"].includes(sample.status))) {
        return "存在失败或未完成图片，需重试或排除后才能发布。";
      }
      const decisions = new Map((run.decisions || []).map((decision) => [decision.ruleId, decision.decision]));
      const criticalIds = new Set(run.criticalRuleIds || []);
      const unresolved = (run.synthesis.rules || []).filter((rule) => {
        if (rule.requiresOwnerDecision !== true && !criticalIds.has(rule.ruleId)) return false;
        const decision = decisions.get(rule.ruleId);
        return !decision || decision === "uncertain";
      }).length;
      if (unresolved) return `仍有 ${unresolved} 条关键规律需要明确决定，完成后才能发布。`;
      return "";
    }

    function validationStage() {
      const blocker = publishBlocker();
      const published = state.run?.status === "published";
      const scopes = state.run?.availableTaskScopes || [];
      const publishAction = canAuthorOwnerActions()
        ? `<button type="button" class="primary-button" data-visual-research-publish${blocker || published ? " disabled" : ""}>发布规律</button>`
        : "<button type=\"button\" disabled>仅负责人可发布</button>";
      const scopeOptions = scopes.map((scope, index) => `<option value="${index}">${escapeHtml(scope.category)} / ${escapeHtml(scope.slotId)}</option>`).join("");
      const preview = state.constraintPreview;
      const previewMarkup = preview ? `<div class="visual-research-constraint-preview"><p><b>签名约束包</b> ${escapeHtml(preview.packDigest)}</p>${(preview.sections || []).filter((section) => section.count).map((section) => `<section><h4>${escapeHtml(section.name)} (${section.count})</h4><ul>${section.rules.map((rule) => `<li><code>${escapeHtml(rule.code)}</code> ${escapeHtml(rule.text)}</li>`).join("")}</ul></section>`).join("")}<p><strong>生成仍需单独审批。</strong></p></div>` : "";
      return `<section class="visual-research-stage-panel" id="visual-research-panel-validation" role="tabpanel" aria-labelledby="visual-research-tab-validation" data-visual-research-panel="validation"${state.stage === "validation" ? "" : " hidden"}>
        <header><p>STAGE 04</p><h2>应用验证</h2><span>先发布已审定规律，再进入独立的生成审批。</span></header>
        <div class="visual-research-validation-card"><h3>发布研究规律</h3>${published ? "<p>规律已发布。</p>" : blocker ? `<p role="status">${escapeHtml(blocker)}</p>` : "<p>所有发布条件已满足。</p>"}${publishAction}</div>
        <div class="visual-research-validation-card"><h3>签名约束预览</h3><p>预览不会启动图片生成；生成仍需单独审批。</p><label>任务范围<select data-visual-research-task-scope${scopes.length ? "" : " disabled"}>${scopeOptions || "<option>暂无可用范围</option>"}</select></label><button type="button" data-visual-research-compile-preview${published && scopes.length ? "" : " disabled"}>编译约束预览</button>${state.generationMessage ? `<p role="status">${escapeHtml(state.generationMessage)}</p>` : ""}${previewMarkup}</div>
      </section>`;
    }

    function render() {
      if (state.destroyed) return;
      root.innerHTML = `<div class="visual-research-workspace">
        <header class="visual-research-heading"><div><p>OWNER-LED RESEARCH</p><h1>AI 视觉研究</h1></div><span>从图片证据到可审定规律</span></header>
        ${state.message ? `<p class="visual-research-message" role="status">${escapeHtml(state.message)}</p>` : ""}
        ${state.run && !canAuthorOwnerActions() ? "<p class=\"visual-research-readonly-notice\" role=\"status\">管理员正在只读查看负责人研究；规律决定、编辑与发布仅对负责人开放。</p>" : ""}
        ${startPanel()}${stageTabs()}${imageStage()}${analysisStage()}${rulesStage()}${validationStage()}
      </div>`;
    }

    function stopPolling() {
      if (state.pollTimer !== null) {
        cancelTimeout(state.pollTimer);
        state.pollTimer = null;
      }
    }

    function stopQuoteTimer() {
      if (state.quoteTimer !== null) {
        cancelTimeout(state.quoteTimer);
        state.quoteTimer = null;
      }
    }

    function evictExpiredQuotes() {
      const expiredKeys = Object.entries(state.operationQuotes)
        .filter(([, quote]) => quoteExpired(quote))
        .map(([key]) => key);
      if (!expiredKeys.length) return false;
      state.operationQuotes = Object.fromEntries(Object.entries(state.operationQuotes).filter(([key]) => !expiredKeys.includes(key)));
      return true;
    }

    function scheduleQuoteRefresh() {
      stopQuoteTimer();
      if (!state.visible || state.destroyed || state.mutationPending || !state.runId) return;
      const now = currentTimeMs();
      const expirations = Object.entries(state.operationQuotes)
        .map(([key, quote]) => ({ key, expiresAt: new Date(quote?.expiresAt).getTime() }))
        .filter(({ expiresAt }) => Number.isFinite(expiresAt) && expiresAt > now)
        .sort((left, right) => left.expiresAt - right.expiresAt);
      if (!expirations.length) return;
      const nearest = expirations[0];
      const context = { epoch: state.requestEpoch, runId: state.runId };
      state.quoteTimer = scheduleTimeout(async () => {
        state.quoteTimer = null;
        if (!state.visible || !contextIsCurrent(context)) return;
        if (!evictExpiredQuotes()) {
          scheduleQuoteRefresh();
          return;
        }
        render();
        await refreshOperationQuotes(context);
        if (!state.visible || !contextIsCurrent(context)) return;
        render();
      }, nearest.expiresAt - now);
      state.quoteTimer?.unref?.();
    }

    function shouldPoll() {
      return Boolean(state.visible && !state.destroyed && !state.mutationPending && state.runId && activeStatuses.has(state.run?.status));
    }

    function initialStageFor(run) {
      if (run?.status === "published") return "validation";
      if (run?.synthesis) return "rules";
      if (activeStatuses.has(run?.status)) return "analysis";
      return "images";
    }

    function schedulePoll() {
      stopPolling();
      if (!shouldPoll()) return;
      state.pollTimer = scheduleTimeout(async () => {
        state.pollTimer = null;
        const context = { epoch: state.requestEpoch, runId: state.runId };
        if (state.mutationPending) return;
        try {
          const data = await request(runPathFor(context.runId), { method: "GET" });
          if (!state.visible || !contextIsCurrent(context)) return;
          state.run = data.run;
          state.message = "";
          await refreshOperationQuotes(context);
          if (!state.visible || !contextIsCurrent(context)) return;
          render();
        } catch (error) {
          if (!state.visible || !contextIsCurrent(context)) return;
          state.message = error.message || "研究进度刷新失败，请稍后重试。";
          render();
        }
        if (contextIsCurrent(context)) schedulePoll();
      }, pollDelayMs);
    }

    async function loadRun(runId) {
      const normalized = String(runId || "").trim();
      if (!normalized) throw new Error("runId is required");
      stopPolling();
      stopQuoteTimer();
      state.runId = normalized;
      const context = contextFor(normalized);
      state.run = null;
      state.constraintPreview = null;
      state.generationMessage = "";
      state.operationQuotes = {};
      state.quoteErrors = {};
      state.message = "正在加载视觉研究…";
      render();
      try {
        const data = await request(runPathFor(normalized), { method: "GET" });
        if (!contextIsCurrent(context)) return null;
        state.run = data.run;
        state.runId = data.run.id;
        state.stage = initialStageFor(state.run);
        state.message = "";
        await refreshOperationQuotes(context);
        if (!contextIsCurrent(context)) return null;
        render();
        schedulePoll();
        return state.run;
      } catch (error) {
        if (contextIsCurrent(context)) {
          state.run = null;
          state.runId = "";
          stopQuoteTimer();
          state.message = error.message || "视觉研究加载失败。";
          render();
        }
        throw error;
      }
    }

    async function updateRun(pathSegments, options, apply) {
      if (!state.runId) return null;
      stopPolling();
      stopQuoteTimer();
      const runId = state.runId;
      const context = contextFor(runId);
      state.mutationPending = true;
      try {
        const data = await request(runPathFor(runId, ...pathSegments), options);
        if (!contextIsCurrent(context)) return data;
        if (apply) apply(data);
        else if (data?.run) state.run = data.run;
        state.message = "";
        state.operationQuotes = {};
        state.quoteErrors = {};
        await refreshOperationQuotes(context);
        if (!contextIsCurrent(context)) return data;
        render();
        return data;
      } finally {
        if (contextIsCurrent(context)) {
          state.mutationPending = false;
          schedulePoll();
          scheduleQuoteRefresh();
        }
      }
    }

    async function discoverProjects() {
      if (state.destroyed) return state.projects;
      const context = { epoch: state.requestEpoch, runId: state.runId };
      try {
        const data = await request("/api/visual-annotations/projects", { method: "GET" });
        if (!contextIsCurrent(context)) return state.projects;
        state.projects = (data.projects || []).filter((project) => project.status === "prepared");
        state.message = "";
        render();
        return state.projects;
      } catch (error) {
        if (contextIsCurrent(context)) {
          state.message = error.message || "已准备项目加载失败。";
          render();
        }
        return state.projects;
      }
    }

    async function createRunFromStartPanel() {
      const projectId = root.querySelector?.("[data-visual-research-project]")?.value?.trim() || "";
      const researchQuestion = root.querySelector?.("[data-visual-research-question]")?.value?.trim() || "";
      if (!projectId || !researchQuestion) {
        state.message = "请选择已准备项目并填写研究问题。";
        render();
        return null;
      }
      stopPolling();
      stopQuoteTimer();
      const context = contextFor(state.runId);
      state.mutationPending = true;
      try {
        const data = await request("/api/visual-research/runs", {
          method: "POST",
          body: { projectId, researchQuestion }
        });
        if (!contextIsCurrent(context)) return data.run;
        state.run = data.run;
        state.runId = data.run.id;
        state.stage = initialStageFor(data.run);
        state.message = "";
        state.constraintPreview = null;
        state.generationMessage = "";
        state.operationQuotes = {};
        state.quoteErrors = {};
        const runContext = { epoch: context.epoch, runId: data.run.id };
        await refreshOperationQuotes(runContext);
        if (!contextIsCurrent(runContext)) return data.run;
        render();
        return data.run;
      } finally {
        if (!state.destroyed && context.epoch === state.requestEpoch) {
          state.mutationPending = false;
          schedulePoll();
          scheduleQuoteRefresh();
        }
      }
    }

    async function compileConstraintPreview() {
      if (!state.runId) return;
      const scopes = state.run?.availableTaskScopes || [];
      const selectedValue = root.querySelector?.("[data-visual-research-task-scope]")?.value;
      const selectedIndex = Number.isInteger(Number(selectedValue)) ? Number(selectedValue) : 0;
      const scope = scopes[selectedIndex] || scopes[0];
      if (!scope) return;
      stopPolling();
      stopQuoteTimer();
      const context = contextFor(state.runId);
      state.mutationPending = true;
      state.constraintPreview = null;
      state.generationMessage = "";
      try {
        const data = await request(runPathFor(context.runId, "compile-preview"), {
          method: "POST",
          body: {
            task: {
              taskId: `preview-${context.runId}`,
              category: scope.category,
              slotId: scope.slotId
            }
          }
        });
        if (!contextIsCurrent(context)) return;
        state.constraintPreview = data.constraintPreview || null;
        state.generationMessage = data.generationApprovalRequired === true
          ? "生成仍需单独审批。"
          : "";
        render();
      } catch (error) {
        if (contextIsCurrent(context)) {
          state.generationMessage = error.message || "暂时无法编译签名约束预览。";
          render();
        }
      } finally {
        if (contextIsCurrent(context)) {
          state.mutationPending = false;
          schedulePoll();
          scheduleQuoteRefresh();
        }
      }
    }

    async function recordDecision(target) {
      if (!canAuthorOwnerActions()) return;
      const ruleId = target.dataset.ruleId;
      const decision = target.dataset.ruleDecision;
      if (!ruleId || !decision) return;
      const body = { decision };
      if (decision === "edited") {
        const statement = root.querySelector?.(`[data-rule-edit-statement="${ruleId}"]`)?.value?.trim() || "";
        const rationale = root.querySelector?.(`[data-rule-edit-rationale="${ruleId}"]`)?.value?.trim() || "";
        if (!statement) {
          state.ruleErrors[ruleId] = "编辑后的规律不能为空。";
          render();
          return;
        }
        body.editedStatement = statement;
        if (rationale) body.rationale = rationale;
      }
      delete state.ruleErrors[ruleId];
      await updateRun(["rules", ruleId, "decision"], { method: "PUT", body });
    }

    async function confirmOperationQuote({ phase, sampleId = null, pathSegments }) {
      const key = quoteKey(phase, sampleId);
      const quote = state.operationQuotes[key];
      if (!quote) return;
      if (quoteExpired(quote)) {
        const context = { epoch: state.requestEpoch, runId: state.runId };
        state.operationQuotes = Object.fromEntries(Object.entries(state.operationQuotes).filter(([candidate]) => candidate !== key));
        render();
        await refreshOperationQuote(context, { phase, sampleId });
        if (contextIsCurrent(context)) render();
        return;
      }
      try {
        await updateRun(pathSegments, { method: "POST", body: { confirm: true, quoteDigest: quote.digest } });
      } catch (error) {
        if (!["VISUAL_RESEARCH_QUOTE_EXPIRED", "VISUAL_RESEARCH_QUOTE_STALE"].includes(error?.code)) throw error;
        const context = { epoch: state.requestEpoch, runId: state.runId };
        state.operationQuotes = Object.fromEntries(Object.entries(state.operationQuotes).filter(([candidate]) => candidate !== key));
        render();
        await refreshOperationQuote(context, { phase, sampleId });
        if (contextIsCurrent(context)) render();
      }
    }

    async function handleClick(event) {
      const target = event.target;
      const stageTarget = target?.closest?.("[data-visual-research-stage]")
        || (target?.dataset?.visualResearchStage ? target : null);
      const nextStage = stageTarget?.dataset?.visualResearchStage;
      if (nextStage && stageNames.some(([stage]) => stage === nextStage)) {
        state.stage = nextStage;
        render();
        return;
      }
      try {
        if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchCreate")) {
          await createRunFromStartPanel();
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchOpen")) {
          const runId = root.querySelector?.("[data-visual-research-open-id]")?.value?.trim() || "";
          if (!runId) {
            state.message = "请输入要打开的研究 ID。";
            render();
          } else {
            await loadRun(runId);
          }
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchConfirmSmoke") && canAuthorOwnerActions()) {
          await confirmOperationQuote({ phase: "smoke", pathSegments: ["smoke"] });
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchConfirmCompletion") && canAuthorOwnerActions()) {
          await confirmOperationQuote({ phase: "completion", pathSegments: ["approve-remaining"] });
        } else if (target?.dataset?.visualResearchConfirmObservationRetry && canAuthorOwnerActions()) {
          const sampleId = target.dataset.visualResearchConfirmObservationRetry;
          await confirmOperationQuote({ phase: "observation_retry", sampleId, pathSegments: ["samples", sampleId, "retry"] });
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchConfirmSynthesisRetry") && canAuthorOwnerActions()) {
          await confirmOperationQuote({ phase: "synthesis_retry", pathSegments: ["synthesis", "retry"] });
        } else if (target?.dataset?.visualResearchExclude && canOperateRun()) {
          await updateRun(["samples", target.dataset.visualResearchExclude, "exclude"], { method: "POST", body: { reason: "负责人确认排除此失败图片" } });
        } else if (target?.dataset?.ruleDecision) {
          await recordDecision(target);
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchPublish") && canAuthorOwnerActions()) {
          if (publishBlocker()) return;
          await updateRun(["publish"], { method: "POST" }, (data) => {
            state.run = { ...state.run, status: "published", knowledgeSnapshotId: data.knowledgeSnapshot?.payloadDigest || null };
          });
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchCompilePreview")) {
          await compileConstraintPreview();
        }
      } catch (error) {
        state.message = error.message || "操作失败，请重试。";
        render();
      }
    }

    function handleKeydown(event) {
      const target = event.target;
      const stageTarget = target?.closest?.("[data-visual-research-stage]")
        || (target?.dataset?.visualResearchStage ? target : null);
      const currentIndex = stageNames.findIndex(([stage]) => stage === stageTarget?.dataset?.visualResearchStage);
      if (currentIndex < 0) return;
      let nextIndex;
      if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % stageNames.length;
      else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + stageNames.length) % stageNames.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = stageNames.length - 1;
      else return;
      event.preventDefault();
      const nextStage = stageNames[nextIndex][0];
      state.stage = nextStage;
      render();
      const nextTab = root.querySelector?.(`#visual-research-tab-${nextStage}`)
        || documentRef?.querySelector?.(`#visual-research-tab-${nextStage}`);
      nextTab?.focus?.();
    }

    async function show() {
      if (state.destroyed) return;
      state.visible = true;
      root.hidden = false;
      render();
      await discoverProjects();
      if (state.destroyed || !state.visible) return;
      const context = { epoch: state.requestEpoch, runId: state.runId };
      if (state.runId) {
        if (evictExpiredQuotes()) render();
        await refreshOperationQuotes(context);
        if (!contextIsCurrent(context)) return;
        render();
      }
      schedulePoll();
    }

    function hide() {
      state.visible = false;
      root.hidden = true;
      stopPolling();
      stopQuoteTimer();
    }

    function destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      state.requestEpoch += 1;
      state.quoteRequests.clear();
      stopPolling();
      stopQuoteTimer();
      root.removeEventListener?.("click", handleClick);
      root.removeEventListener?.("keydown", handleKeydown);
      root.innerHTML = "";
    }

    root.addEventListener("click", handleClick);
    root.addEventListener("keydown", handleKeydown);
    render();

    return { show, hide, loadRun, destroy };
  }

  return { createVisualResearchWorkspace };
}));
