# Error Catalog Maintenance

## Evidence gate

Add or revise an incident only when all three exist:

1. A reproducible symptom or stable failure signature.
2. A demonstrated root cause traced to its producer.
3. A regression check observed failing before the repair and passing afterward.

If any item is missing, report the investigation without cataloging it as fixed.

## Before editing

1. Search `error-catalog.md` by error text, module, status code, user action, and root-cause keyword.
2. Merge symptoms caused by the same root cause.
3. Keep separate entries when identical messages have different root causes.
4. Prefer stable module and function names over line numbers.
5. Check every verification command against the current `package.json`; replace or remove stale commands.

## Required entry shape

```markdown
## `<searchable error or symptom>`

- Module: `<files or components>`
- Trigger: `<reproducible user action or execution path>`
- Error signature: `<stable message, status, or failed assertion>`
- Misleading wrapper: `<wrapper text or None>`
- Root cause: `<producer and propagation path>`
- Fix: `<smallest root-cause repair>`
- Regression test: `<test behavior and file>`
- Verification: `<commands actually run>`
- Evidence: `<commit SHA or inspected working-tree evidence>`
- Confirmed: `<YYYY-MM-DD>`
- Supersedes: `<older entry heading or None>`
```

Use `None` for fields that do not apply. Do not omit fields.

## After a verified repair

1. Add or update the entry only after focused and risk-matched regression checks pass.
2. Record commands actually executed; never convert planned checks into claimed evidence.
3. Keep the diagnosis reusable: symptom, boundary, root cause, repair pattern, and proof. Exclude debugging chronology.
4. If a later repair disproves an entry, write the replacement first, set its `Supersedes` field, then mark the older entry as superseded.

## Initial-history screening

For historical fixes, require a production diff plus a related regression test or verification script. A `fix:` subject alone is not evidence. Skip changes that only rename, format, or describe behavior without a reusable diagnostic pattern.
