(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingDiagnostics = api;
})(typeof globalThis === "object" ? globalThis : this, function buildDiagnostics() {
  const MAX_DEPTH = 3;
  const MAX_KEYS = 40;

  function valueType(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    return typeof value === "object" ? "object" : typeof value;
  }

  function lengthBucket(length) {
    if (length === 0) return "0";
    if (length === 1) return "1";
    if (length <= 10) return "2-10";
    if (length <= 100) return "11-100";
    return "100+";
  }

  function describePayload(value, depth = 0) {
    const type = valueType(value);
    if (type === "array") {
      const result = { type, lengthBucket: lengthBucket(value.length) };
      if (value.length && depth < MAX_DEPTH) result.item = describePayload(value[0], depth + 1);
      return result;
    }
    if (type === "object") {
      const keys = Object.keys(value).sort().slice(0, MAX_KEYS);
      const result = { type, keys };
      if (depth < MAX_DEPTH - 1) {
        result.children = Object.fromEntries(keys.map((key) => [key, describePayload(value[key], depth + 1)]));
      }
      return result;
    }
    return { type };
  }

  return { describePayload };
});
