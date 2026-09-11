const DEFAULT_MAX_PAGES = 200;

function pageFailure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function readTotalCount(payload) {
  const candidates = [
    payload?.data?.count,
    payload?.data?.total,
    payload?.data?.totalCount,
    payload?.data?.total_count,
    payload?.count,
    payload?.total
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === "") continue;
    const parsed = Number(candidate);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function defaultSelectRows(payload) {
  return Array.isArray(payload?.data?.data) ? payload.data.data : [];
}

function defaultRowKey(row) {
  return JSON.stringify(row);
}

async function collectPages({
  requestPage,
  selectRows = defaultSelectRows,
  rowKey = defaultRowKey,
  pageSize,
  initialPageNum = 1,
  maxPages = DEFAULT_MAX_PAGES,
  requestGate
}) {
  const effectivePageSize = positiveInteger(pageSize, 1);
  const effectiveMaxPages = positiveInteger(maxPages, DEFAULT_MAX_PAGES);
  const pages = [];
  const rows = [];
  const seenRows = new Set();
  let total = null;
  let sawFullPage = false;
  let pageNum = initialPageNum;
  let complete = false;

  while (pages.length < effectiveMaxPages) {
    const run = () => requestPage(pageNum);
    const payload = requestGate ? await requestGate.run(run) : await run();
    const pageRows = selectRows(payload) || [];
    const newRows = pageRows.filter((row) => {
      const key = rowKey(row);
      if (seenRows.has(key)) return false;
      seenRows.add(key);
      return true;
    });
    pages.push(payload);
    rows.push(...newRows);

    const fullPage = pageRows.length >= effectivePageSize;
    if (fullPage) sawFullPage = true;
    const pageTotal = readTotalCount(payload);
    if (sawFullPage && pageTotal !== null && pageTotal > rows.length) total = pageTotal;

    if (pageRows.length === 0) {
      complete = true;
      break;
    }
    if (total !== null && rows.length >= total) {
      complete = true;
      break;
    }
    if (!fullPage) {
      complete = true;
      break;
    }
    if (newRows.length === 0) {
      complete = true;
      break;
    }
    pageNum += 1;
  }

  if (!complete) {
    throw pageFailure(
      "LINGXING_PAGE_LIMIT_EXCEEDED",
      `Lingxing pagination stopped after ${effectiveMaxPages} pages; the result would be incomplete`
    );
  }
  if (total !== null && rows.length < total) {
    throw pageFailure(
      "LINGXING_INCOMPLETE_RESULT",
      `Lingxing returned ${rows.length} of ${total} rows; refusing to import an incomplete result`
    );
  }

  return { pages, rows, total, pageCount: pages.length, complete };
}

module.exports = {
  DEFAULT_MAX_PAGES,
  collectPages,
  readTotalCount
};
