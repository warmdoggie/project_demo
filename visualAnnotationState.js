(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameVisualAnnotationState = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  function domainProgress(fields, values, confirmedFieldIds = []) {
    const confirmed = confirmedFieldIds instanceof Set ? confirmedFieldIds : new Set(confirmedFieldIds);
    return fields.reduce((result, field) => {
      const value = values[field.fieldId];
      result.total += 1;
      if (value && confirmed.has(field.fieldId)) result.confirmed += 1;
      if (value?.error) result.errors += 1;
      return result;
    }, { total: 0, confirmed: 0, errors: 0 });
  }

  function fieldWasModified(prefill, current) {
    return prefill !== null && JSON.stringify(prefill) !== JSON.stringify(current);
  }

  function clamp(value) {
    return Math.max(0, Math.min(1, value));
  }

  function normalizeEvidenceRectangle(start, end, bounds) {
    const width = Number(bounds?.width);
    const height = Number(bounds?.height);
    if (!(width > 0) || !(height > 0)) return null;
    const left = Number(bounds.left) || 0;
    const top = Number(bounds.top) || 0;
    const firstX = clamp((Number(start?.x) - left) / width);
    const firstY = clamp((Number(start?.y) - top) / height);
    const secondX = clamp((Number(end?.x) - left) / width);
    const secondY = clamp((Number(end?.y) - top) / height);
    const x = Math.min(firstX, secondX);
    const y = Math.min(firstY, secondY);
    return { x, y, width: Math.abs(secondX - firstX), height: Math.abs(secondY - firstY) };
  }

  function fieldControlType(field = {}) {
    if (field.dataType === "enum") return "select";
    if (field.dataType === "number") return "number";
    if (field.dataType === "array") return "checkboxes";
    return "text";
  }

  function annotationProgress(queue = [], fields = [], values = {}, confirmedFieldIds = []) {
    const domains = fields.reduce((result, field) => {
      if (!result[field.domainId]) result[field.domainId] = [];
      result[field.domainId].push(field);
      return result;
    }, {});
    return {
      batch: { confirmed: queue.filter((sample) => sample.status === "submitted").length, total: queue.length },
      image: domainProgress(fields, values, confirmedFieldIds),
      domains: Object.fromEntries(Object.entries(domains).map(([domainId, domainFields]) => [domainId, domainProgress(domainFields, values, confirmedFieldIds)]))
    };
  }

  const participantFields = ["annotatorAId", "annotatorBId", "adjudicatorId"];

  function validateDistinctParticipants(roles = {}) {
    const values = participantFields.map((field) => [field, String(roles[field] || "").trim()]);
    const duplicateFields = values
      .filter(([, userId]) => userId && values.filter(([, otherId]) => otherId === userId).length > 1)
      .map(([field]) => field);
    return {
      valid: values.every(([, userId]) => userId) && duplicateFields.length === 0,
      duplicateFields
    };
  }

  function normalizeFilename(value) {
    return String(value || "").trim().normalize("NFC");
  }

  function matchImageFiles(rows = [], files = []) {
    const expected = new Map();
    const selected = new Map();
    rows.forEach((row) => {
      const name = normalizeFilename(row?.imageFileName);
      expected.set(name, [...(expected.get(name) || []), row]);
    });
    files.forEach((file) => {
      const name = normalizeFilename(file?.name);
      selected.set(name, [...(selected.get(name) || []), file]);
    });
    const duplicates = [...new Set([
      ...[...expected].filter(([, entries]) => entries.length !== 1).map(([name]) => name),
      ...[...selected].filter(([, entries]) => entries.length !== 1).map(([name]) => name)
    ])].filter(Boolean).sort();
    const missing = [...expected]
      .filter(([name, entries]) => name && entries.length === 1 && !selected.has(name))
      .map(([name]) => name)
      .sort();
    const extra = [...selected]
      .filter(([name]) => name && !expected.has(name))
      .map(([name]) => name)
      .sort();
    const bindings = [...expected]
      .filter(([name, entries]) => name && entries.length === 1 && selected.get(name)?.length === 1)
      .map(([name, entries]) => ({ name, row: entries[0], file: selected.get(name)[0] }));
    return {
      valid: rows.length > 0 && bindings.length === rows.length && missing.length === 0 && extra.length === 0 && duplicates.length === 0,
      bindings,
      missing,
      extra,
      duplicates
    };
  }

  return {
    annotationProgress,
    domainProgress,
    fieldControlType,
    fieldWasModified,
    matchImageFiles,
    normalizeEvidenceRectangle,
    normalizeFilename,
    validateDistinctParticipants
  };
}));
