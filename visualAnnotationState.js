(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameVisualAnnotationState = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const confirmedStates = new Set(["observed", "unknown", "not_observable", "not_applicable"]);

  function domainProgress(fields, values) {
    return fields.reduce((result, field) => {
      const value = values[field.fieldId];
      result.total += 1;
      if (value && confirmedStates.has(value.state)) result.confirmed += 1;
      if (value?.error) result.errors += 1;
      return result;
    }, { total: 0, confirmed: 0, errors: 0 });
  }

  function fieldWasModified(prefill, current) {
    return prefill !== null && JSON.stringify(prefill) !== JSON.stringify(current);
  }

  return { domainProgress, fieldWasModified };
}));
