async function frameRequest(path, body, collectorToken) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(collectorToken ? { "X-Frame-Collector-Token": collectorToken } : {})
    },
    body: JSON.stringify(body || {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `FRAME returned HTTP ${response.status}`);
  return payload.data;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let operation;
  if (message?.type === "FRAME_TRAFFIC_IMPORT") {
    operation = frameRequest("/api/commerce/traffic-import/batches", message.batch)
      .then((data) => ({ ok: true, batch: data.batch }));
  } else if (message?.type === "FRAME_TRAFFIC_REFRESH_CLAIM") {
    operation = frameRequest("/api/commerce/traffic-refresh-requests/claim", {
      collectorId: message.collectorId
    }, message.collectorToken).then((data) => ({ ok: true, refreshRequest: data.refreshRequest }));
  } else if (message?.type === "FRAME_TRAFFIC_REFRESH_IMPORT") {
    operation = frameRequest(`/api/commerce/traffic-refresh-requests/${encodeURIComponent(message.requestId)}/import`, {
      collectorId: message.collectorId,
      batch: message.batch
    }, message.collectorToken).then((data) => ({ ok: true, refreshRequest: data.refreshRequest, batch: data.batch }));
  } else if (message?.type === "FRAME_TRAFFIC_REFRESH_FAIL") {
    operation = frameRequest(`/api/commerce/traffic-refresh-requests/${encodeURIComponent(message.requestId)}/fail`, {
      collectorId: message.collectorId,
      errorCode: message.errorCode
    }, message.collectorToken).then((data) => ({ ok: true, refreshRequest: data.refreshRequest }));
  } else {
    return undefined;
  }
  operation.then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
