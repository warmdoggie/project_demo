(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HistoryPagination = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function positiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
  }

  function nonNegativeInteger(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : 0;
  }

  function normalize(meta = {}) {
    const totalPages = nonNegativeInteger(meta.totalPages);
    const requestedPage = positiveInteger(meta.page, 1);
    return {
      page: totalPages ? Math.min(requestedPage, totalPages) : 1,
      pageSize: positiveInteger(meta.pageSize, 50),
      totalItems: nonNegativeInteger(meta.totalItems),
      totalPages
    };
  }

  function pageTokens(pageInput, totalPagesInput) {
    const totalPages = nonNegativeInteger(totalPagesInput);
    if (!totalPages) return [];
    const page = Math.min(positiveInteger(pageInput, 1), totalPages);
    if (totalPages <= 5) return Array.from({ length: totalPages }, (_, index) => index + 1);
    if (page <= 3) return [1, 2, 3, "ellipsis", totalPages];
    if (page >= totalPages - 2) return [1, "ellipsis", totalPages - 2, totalPages - 1, totalPages];
    return [1, "ellipsis", page - 1, page, page + 1, "ellipsis", totalPages];
  }

  function buildSearchParams({ page = 1, pageSize = 50, workflow = "all", adoption = "all" } = {}) {
    const params = new URLSearchParams();
    params.set("page", String(positiveInteger(page, 1)));
    params.set("pageSize", String(positiveInteger(pageSize, 50)));
    if (workflow !== "all") params.set("workflowType", workflow);
    params.set("adoption", adoption === "adopted" || adoption === "unadopted" ? adoption : "all");
    return params;
  }

  function controlState(meta, busy = false) {
    const pagination = normalize(meta);
    return {
      previousDisabled: busy || pagination.page <= 1,
      nextDisabled: busy || pagination.page >= pagination.totalPages,
      pageDisabled: Boolean(busy)
    };
  }

  return { buildSearchParams, controlState, normalize, pageTokens };
});
