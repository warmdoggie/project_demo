---
name: diagnosing-frame-errors
description: Use when FRAME shows a page error, server exception, failed verification, stale workspace state, misleading error copy, or when a verified FRAME repair must be added to the project error catalog.
---

# Diagnosing FRAME Errors

## Overview

Treat displayed copy as a symptom, trace the failing value or state to its producer, and add knowledge to the catalog only after a regression test proves the repair.

**REQUIRED SUB-SKILL:** Use systematic-debugging for root-cause investigation.

**REQUIRED SUB-SKILL:** Use test-driven-development before production changes.

**REQUIRED SUB-SKILL:** Use verification-before-completion before reporting success.

## Route the Request

| Need | Read |
| --- | --- |
| Match a known error, module, status code, or symptom | [error-catalog.md](references/error-catalog.md) |
| Add, merge, replace, or retire a catalog entry | [maintenance-workflow.md](references/maintenance-workflow.md) |

## Required Workflow

1. Capture the full error and reliable reproduction. Separate displayed wrapper copy from the underlying exception.
2. Trace the bad value or stale state backward across component boundaries and compare the failing path with a working sibling path.
3. State one root-cause hypothesis and test it with the smallest relevant observation.
4. Write a regression test that fails for the identified cause, then implement the smallest producer-side repair.
5. Run focused verification and risk-matched regression checks.
6. After verification passes, search the catalog and update it using the maintenance workflow.

## Evidence Gate

A catalog entry requires all three: a reproducible symptom, a demonstrated root cause, and a regression check that fails before the fix and passes after it. Otherwise report the investigation without adding an entry.

## Common Mistakes

| Mistake | Correction |
| --- | --- |
| Treating UI copy as the root cause | Preserve the underlying exception and trace its origin. |
| Adding optional chaining around a missing required callback | Restore the producer contract and test it. |
| Cataloging every `fix:` commit | Keep only reusable, evidence-backed diagnoses. |
| Writing a debugging diary | Store searchable symptoms, causes, repairs, and verification. |
