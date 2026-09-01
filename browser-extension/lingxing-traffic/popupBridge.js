(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingPopupBridge = api;
})(typeof globalThis === "object" ? globalThis : this, function buildPopupBridge() {
  function missingReceiver(error) {
    return /Receiving end does not exist|Could not establish connection/i.test(String(error?.message || error || ""));
  }

  async function readPreview({ sendPreview, injectScripts }) {
    try {
      return await sendPreview();
    } catch (error) {
      if (!missingReceiver(error)) throw error;
      await injectScripts();
      return sendPreview();
    }
  }

  return { readPreview };
});
