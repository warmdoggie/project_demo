chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "FRAME_TRAFFIC_IMPORT") return undefined;
  fetch("/api/commerce/traffic-import/batches", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message.batch)
  }).then(async (response) => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message || `FRAME returned HTTP ${response.status}`);
    sendResponse({ ok: true, batch: payload.data.batch });
  }).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
