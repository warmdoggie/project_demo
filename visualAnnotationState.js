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

  return { domainProgress, fieldWasModified, matchImageFiles, normalizeFilename, validateDistinctParticipants };
}));
