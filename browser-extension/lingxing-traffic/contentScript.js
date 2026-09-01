(function installLingxingBridge() {
  const captured = new Map();
  let inspectedResponses = 0;
  const inspections = [];

  function addRows(rows) {
    for (const row of rows || []) {
      const key = `${row.providerStoreId}\u0000${row.siteCode}\u0000${row.platformSpu}\u0000${row.sourceDate}`;
      captured.set(key, row);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (event.data?.source !== "frame-lingxing-traffic-v1" || event.data?.type !== "INSPECTED_RESPONSE") return;
    inspectedResponses += 1;
    if (event.data.endpoint && event.data.diagnostic) {
      inspections.push({ endpoint: event.data.endpoint, diagnostic: event.data.diagnostic });
    }
    addRows(event.data.rows);
  });

  function readVisibleTables() {
    const records = [];
    for (const table of document.querySelectorAll("table")) {
      const headers = tableHeaders(table);
      if (!headers.length) continue;
      for (const row of table.querySelectorAll("tbody tr")) {
        const cells = [...row.querySelectorAll("td")];
        if (cells.length !== headers.length) continue;
        records.push(Object.fromEntries(headers.map((header, index) => [header, cells[index].innerText.trim()])));
      }
    }
    return globalThis.FrameLingxingTrafficExtractor.extractTrafficRows(records);
  }

  function tableHeaders(table) {
    const rows = [...table.querySelectorAll("thead tr")].map((row) =>
      [...row.querySelectorAll("th")].map((cell) => ({
        text: cell.innerText.trim(),
        rowSpan: cell.rowSpan,
        colSpan: cell.colSpan
      }))
    );
    return globalThis.FrameLingxingTrafficExtractor.resolveLeafHeaders(rows);
  }

  function visibleTableHeaders() {
    return [...document.querySelectorAll("table")].flatMap(tableHeaders).filter(Boolean);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== "FRAME_TRAFFIC_PREVIEW") return undefined;
    addRows(readVisibleTables());
    const diagnosticReport = globalThis.FrameLingxingDiagnosticReport.buildDiagnosticReport({
      pageUrl: window.location.href,
      inspectedResponses,
      visibleTableHeaders: visibleTableHeaders(),
      inspections
    });
    sendResponse({
      ok: true,
      sourcePageUrl: window.location.href,
      capturedAt: new Date().toISOString(),
      inspectedResponses,
      diagnosticReport,
      rows: [...captured.values()]
    });
    return false;
  });
})();
