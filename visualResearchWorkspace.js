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
      requestEpoch: 0,
      message: "",
      generationMessage: "",
      ruleErrors: {}
    };

    function runPath(...segments) {
      return ["", "api", "visual-research", "runs", encodeURIComponent(state.runId), ...segments.map(encodeURIComponent)].join("/");
    }

    function sampleImageUrl(sample) {
      return sample?.referenceAssetId
        ? `/api/stored-objects/reference-assets/${encodeURIComponent(sample.referenceAssetId)}`
        : "";
    }

    function stageTabs() {
      return `<nav class="visual-research-stage-tabs" aria-label="视觉研究阶段">${stageNames.map(([id, label], index) => {
        const selected = state.stage === id;
        return `<button type="button" data-visual-research-stage="${id}" aria-selected="${selected}"><b>${index + 1}</b><span>${label}</span></button>`;
      }).join("")}</nav>`;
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
        ${failed ? `<div class="visual-research-sample-actions"><button type="button" data-visual-research-retry="${escapeHtml(sample.sampleId)}">重试</button><button type="button" data-visual-research-exclude="${escapeHtml(sample.sampleId)}">排除</button></div>` : ""}
      </article>`;
    }

    function imageStage() {
      const run = state.run;
      const samples = run?.samples || [];
      const remainingCount = Math.max(0, samples.length - 1);
      const approval = !run
        ? "<p>载入研究后，可先确认 1 张图片进行试分析。</p>"
        : !run.approvals?.smoke
        ? `<button type="button" class="primary-button" data-visual-research-smoke>确认试分析 1 张图片（预计 1 次模型调用）</button>`
        : !run.approvals?.remaining && run.status === "awaiting_remaining_approval"
        ? `<button type="button" class="primary-button" data-visual-research-remaining>确认调用剩余 ${remainingCount} 张图片（预计 ${remainingCount} 次模型调用）</button>`
        : "<p class=\"visual-research-decision-state\">本轮图片调用范围已确认。</p>";
      return `<section class="visual-research-stage-panel" data-visual-research-panel="images"${state.stage === "images" ? "" : " hidden"}>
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
      return `<section class="visual-research-stage-panel" data-visual-research-panel="analysis"${state.stage === "analysis" ? "" : " hidden"}>
        <header><p>STAGE 02</p><h2>AI 分析</h2><span>查看整体进度与异常图片，不需要逐字段确认。</span></header>
        <div class="visual-research-analysis-progress"><div><strong>${progress}%</strong><span>${terminal} / ${total} 张已完成</span></div><progress value="${terminal}" max="${Math.max(total, 1)}">${progress}%</progress></div>
        <div class="visual-research-sample-grid">${(state.run?.samples || []).map(sampleCard).join("") || "<p>等待载入分析进度。</p>"}</div>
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
            <h3>${escapeHtml(statement)}</h3>
            <p><b>机器说明：</b>${escapeHtml(rule.rationale || "未提供补充说明")}</p>
            <div class="visual-research-evidence-counts"><span>支持 ${supportCount} 张</span><span>反例 ${contradictionCount} 张</span></div>
            <div class="visual-research-evidence-strip">${evidenceMarkup(rule.supportingEvidence, "supporting", sampleById)}${evidenceMarkup(rule.contradictingEvidence, "contradicting", sampleById)}</div>
          </div>
          <div class="visual-research-rule-decision">
            <span class="visual-research-decision-state">${escapeHtml(decisionLabels[decision?.decision] || "待负责人决定")}</span>
            <label>编辑后的规律<textarea data-rule-edit-statement="${escapeHtml(rule.ruleId)}">${escapeHtml(decision?.editedStatement || rule.statement)}</textarea></label>
            <label>决定说明（可选）<input data-rule-edit-rationale="${escapeHtml(rule.ruleId)}" value="${escapeHtml(decision?.rationale || "")}"></label>
            ${state.ruleErrors[rule.ruleId] ? `<p role="alert">${escapeHtml(state.ruleErrors[rule.ruleId])}</p>` : ""}
            <div class="visual-research-rule-actions">
              <button type="button" data-rule-decision="accepted" data-rule-id="${escapeHtml(rule.ruleId)}">接受</button>
              <button type="button" data-rule-decision="edited" data-rule-id="${escapeHtml(rule.ruleId)}">编辑后接受</button>
              <button type="button" data-rule-decision="rejected" data-rule-id="${escapeHtml(rule.ruleId)}">拒绝</button>
              <button type="button" data-rule-decision="uncertain" data-rule-id="${escapeHtml(rule.ruleId)}">不确定</button>
            </div>
          </div>
        </div>
      </article>`;
    }

    function rulesStage() {
      const rules = state.run?.synthesis?.rules || [];
      const samples = new Map((state.run?.samples || []).map((sample) => [sample.sampleId, sample]));
      const decisions = new Map((state.run?.decisions || []).map((decision) => [decision.ruleId, decision]));
      return `<section class="visual-research-stage-panel" data-visual-research-panel="rules"${state.stage === "rules" ? "" : " hidden"}>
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
      const decisions = new Set((run.decisions || []).map((decision) => decision.ruleId));
      const remaining = (run.synthesis.rules || []).filter((rule) => !decisions.has(rule.ruleId)).length;
      if (remaining) return `仍有 ${remaining} 条规律待决定，完成后才能发布。`;
      return "";
    }

    function validationStage() {
      const blocker = publishBlocker();
      const published = state.run?.status === "published";
      return `<section class="visual-research-stage-panel" data-visual-research-panel="validation"${state.stage === "validation" ? "" : " hidden"}>
        <header><p>STAGE 04</p><h2>应用验证</h2><span>先发布已审定规律，再进入独立的生成审批。</span></header>
        <div class="visual-research-validation-card"><h3>发布研究规律</h3>${published ? "<p>规律已发布。</p>" : blocker ? `<p role="status">${escapeHtml(blocker)}</p>` : "<p>所有发布条件已满足。</p>"}<button type="button" class="primary-button" data-visual-research-publish${blocker || published ? " disabled" : ""}>发布规律</button></div>
        <div class="visual-research-validation-card"><h3>生成审批边界</h3><p>发布规律不会启动图片生成；生成需单独审批。</p><button type="button" data-visual-research-generation-preview>检查生成审批边界</button>${state.generationMessage ? `<p role="status">${escapeHtml(state.generationMessage)}</p>` : ""}</div>
      </section>`;
    }

    function render() {
      if (state.destroyed) return;
      root.innerHTML = `<div class="visual-research-workspace">
        <header class="visual-research-heading"><div><p>OWNER-LED RESEARCH</p><h1>AI 视觉研究</h1></div><span>从图片证据到可审定规律</span></header>
        ${state.message ? `<p class="visual-research-message" role="status">${escapeHtml(state.message)}</p>` : ""}
        ${stageTabs()}${imageStage()}${analysisStage()}${rulesStage()}${validationStage()}
      </div>`;
    }

    function stopPolling() {
      if (state.pollTimer !== null) {
        cancelTimeout(state.pollTimer);
        state.pollTimer = null;
      }
    }

    function shouldPoll() {
      return Boolean(state.visible && !state.destroyed && state.runId && activeStatuses.has(state.run?.status));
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
        const epoch = state.requestEpoch;
        try {
          const data = await request(runPath(), { method: "GET" });
          if (state.destroyed || !state.visible || epoch !== state.requestEpoch) return;
          state.run = data.run;
          state.message = "";
          render();
        } catch (error) {
          if (state.destroyed || !state.visible || epoch !== state.requestEpoch) return;
          state.message = error.message || "研究进度刷新失败，请稍后重试。";
          render();
        }
        schedulePoll();
      }, pollDelayMs);
    }

    async function loadRun(runId) {
      const normalized = String(runId || "").trim();
      if (!normalized) throw new Error("runId is required");
      stopPolling();
      state.runId = normalized;
      state.requestEpoch += 1;
      const epoch = state.requestEpoch;
      const data = await request(runPath(), { method: "GET" });
      if (state.destroyed || epoch !== state.requestEpoch) return null;
      state.run = data.run;
      state.stage = initialStageFor(state.run);
      state.message = "";
      render();
      schedulePoll();
      return state.run;
    }

    async function updateRun(pathSegments, options) {
      if (!state.runId) return null;
      const data = await request(runPath(...pathSegments), options);
      if (data?.run) state.run = data.run;
      state.message = "";
      render();
      schedulePoll();
      return data;
    }

    async function recordDecision(target) {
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

    async function handleClick(event) {
      const target = event.target;
      const nextStage = target?.dataset?.visualResearchStage;
      if (nextStage && stageNames.some(([stage]) => stage === nextStage)) {
        state.stage = nextStage;
        render();
        return;
      }
      try {
        if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchSmoke")) {
          await updateRun(["smoke"], { method: "POST", body: { confirm: true } });
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchRemaining")) {
          await updateRun(["approve-remaining"], { method: "POST", body: { confirm: true } });
        } else if (target?.dataset?.visualResearchRetry) {
          await updateRun(["samples", target.dataset.visualResearchRetry, "retry"], { method: "POST" });
        } else if (target?.dataset?.visualResearchExclude) {
          await updateRun(["samples", target.dataset.visualResearchExclude, "exclude"], { method: "POST", body: { reason: "负责人确认排除此失败图片" } });
        } else if (target?.dataset?.ruleDecision) {
          await recordDecision(target);
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchPublish")) {
          if (publishBlocker()) return;
          const data = await request(runPath("publish"), { method: "POST" });
          state.run = { ...state.run, status: "published", knowledgeSnapshotId: data.knowledgeSnapshot?.payloadDigest || null };
          render();
        } else if (Object.prototype.hasOwnProperty.call(target?.dataset || {}, "visualResearchGenerationPreview")) {
          try {
            await request(runPath("compile-preview"), { method: "POST", body: {} });
          } catch (error) {
            state.generationMessage = error.code === "GENERATION_APPROVAL_REQUIRED"
              ? "生成需要单独明确审批。"
              : error.message || "暂时无法检查生成审批边界。";
            render();
          }
        }
      } catch (error) {
        state.message = error.message || "操作失败，请重试。";
        render();
      }
    }

    function show() {
      if (state.destroyed) return;
      state.visible = true;
      root.hidden = false;
      render();
      schedulePoll();
    }

    function hide() {
      state.visible = false;
      root.hidden = true;
      stopPolling();
    }

    function destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      state.requestEpoch += 1;
      stopPolling();
      root.removeEventListener?.("click", handleClick);
      root.innerHTML = "";
    }

    root.addEventListener("click", handleClick);
    render();

    return { show, hide, loadRun, destroy };
  }

  return { createVisualResearchWorkspace };
}));
