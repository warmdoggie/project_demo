(function exposeAdminErrorCenter(global, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (global) {
    global.FrameAdminErrorCenter = Object.freeze(api);
    global.addEventListener("DOMContentLoaded", function mountAdminErrorCenter() {
      api.mount({ root: global.document.querySelector("#errorCenterRoot") });
    });
  }
})(typeof window !== "undefined" ? window : undefined, function createAdminErrorCenter() {
  "use strict";

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function timeValue(value) {
    const parsed = Date.parse(String(value || ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function incidentKey(event) {
    return String(event?.fingerprint || [event?.source, event?.errorCode, event?.message].join("|"));
  }

  function regressionEvidence(event) {
    return event?.regressionTest || event?.resolution?.regressionTest || null;
  }

  function groupErrorEvents(events = []) {
    const grouped = new Map();
    [...events]
      .sort((left, right) => timeValue(left?.createdAt) - timeValue(right?.createdAt))
      .forEach((event) => {
        const fingerprint = incidentKey(event);
        const existing = grouped.get(fingerprint);
        if (!existing) {
          grouped.set(fingerprint, {
            fingerprint,
            count: 1,
            affectedActorIds: new Set(event?.actorId ? [event.actorId] : []),
            firstSeenAt: event?.createdAt,
            lastSeenAt: event?.createdAt,
            latest: event
          });
          return;
        }
        existing.count += 1;
        if (event?.actorId) existing.affectedActorIds.add(event.actorId);
        existing.lastSeenAt = event?.createdAt;
        existing.latest = event;
      });

    return [...grouped.values()]
      .map((group) => ({
        ...group,
        affectedActors: group.affectedActorIds.size,
        affectedActorIds: undefined
      }))
      .sort((left, right) => timeValue(right.lastSeenAt) - timeValue(left.lastSeenAt));
  }

  function formatDate(value) {
    if (!timeValue(value)) return "未知";
    return new Date(value).toLocaleString("zh-CN", { hour12: false });
  }

  function renderErrorGroups(groups = []) {
    if (!groups.length) return '<div class="error-center-empty">没有匹配的线上错误。</div>';
    return groups.map((group) => {
      const event = group.latest || {};
      const evidence = regressionEvidence(event);
      const regressionLabel = evidence
        ? `已记录回归测试：${escapeHtml(typeof evidence === "string" ? evidence : evidence.name || evidence.path || "已有证据")}`
        : "未记录回归测试";
      const correlation = [event.taskId, event.jobId, event.slotId].filter(Boolean).join(" · ");
      return `<article class="error-incident">
        <header>
          <div><span class="error-source">${escapeHtml(event.source || "unknown")}</span><strong>${escapeHtml(event.errorCode || "UNEXPECTED_ERROR")}</strong></div>
          <span class="error-count">${group.count} 次</span>
        </header>
        <h2>${escapeHtml(event.message || "未知错误")}</h2>
        <dl>
          <div><dt>最近发生</dt><dd>${escapeHtml(formatDate(group.lastSeenAt))}</dd></div>
          <div><dt>首次发生</dt><dd>${escapeHtml(formatDate(group.firstSeenAt))}</dd></div>
          <div><dt>影响用户</dt><dd>${group.affectedActors}</dd></div>
          <div><dt>错误指纹</dt><dd><code>${escapeHtml(group.fingerprint)}</code></dd></div>
        </dl>
        ${correlation ? `<p class="error-correlation">关联：${escapeHtml(correlation)}</p>` : ""}
        <p class="regression-status ${evidence ? "has-evidence" : "missing-evidence"}">${regressionLabel}</p>
        ${event.stackPreview ? `<details><summary>查看堆栈</summary><pre>${escapeHtml(event.stackPreview)}</pre></details>` : ""}
      </article>`;
    }).join("");
  }

  function matchesFilters(group, filters = {}) {
    const event = group.latest || {};
    const source = String(filters.source || "").trim();
    const query = String(filters.query || "").trim().toLowerCase();
    if (source && event.source !== source) return false;
    if (!query) return true;
    return [event.errorCode, event.message, group.fingerprint, event.taskId, event.jobId]
      .some((value) => String(value || "").toLowerCase().includes(query));
  }

  function mount({
    root,
    fetchImpl = typeof globalThis !== "undefined" ? globalThis.fetch?.bind(globalThis) : undefined
  } = {}) {
    if (!root || !fetchImpl) return null;
    const list = root.querySelector("[data-error-list]");
    const status = root.querySelector("[data-error-status]");
    const source = root.querySelector("[data-error-source]");
    const query = root.querySelector("[data-error-query]");
    const refresh = root.querySelector("[data-error-refresh]");
    const total = root.querySelector("[data-error-total]");
    const incidents = root.querySelector("[data-error-incidents]");
    const missing = root.querySelector("[data-error-missing]");
    let groups = [];

    function render() {
      const visible = groups.filter((group) => matchesFilters(group, {
        source: source?.value,
        query: query?.value
      }));
      if (list) list.innerHTML = renderErrorGroups(visible);
      if (total) total.textContent = String(groups.reduce((sum, group) => sum + group.count, 0));
      if (incidents) incidents.textContent = String(groups.length);
      if (missing) missing.textContent = String(groups.filter((group) => !regressionEvidence(group.latest)).length);
    }

    async function load() {
      if (status) status.textContent = "正在读取线上错误…";
      if (refresh) refresh.disabled = true;
      try {
        const response = await fetchImpl("/api/error-events?limit=1000", { credentials: "same-origin" });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error?.message || `读取失败 (${response.status})`);
        groups = groupErrorEvents(payload?.data?.errorEvents || []);
        render();
        if (status) status.textContent = `最后更新：${formatDate(new Date().toISOString())}`;
      } catch (error) {
        if (status) status.textContent = error?.message || "读取线上错误失败";
        if (list) list.innerHTML = '<div class="error-center-empty">无法读取错误记录，请确认管理员登录状态。</div>';
      } finally {
        if (refresh) refresh.disabled = false;
      }
    }

    source?.addEventListener("change", render);
    query?.addEventListener("input", render);
    refresh?.addEventListener("click", load);
    void load();
    return { load, render };
  }

  return {
    groupErrorEvents,
    matchesFilters,
    mount,
    renderErrorGroups
  };
});
