# Visual ontology annotation protocol

## Purpose and unit of work

This protocol tests whether the 120-field visual ontology can be applied consistently by different annotators. Each annotation record covers one `sampleId` and the applicable ontology fields. It preserves disagreement for review; it does not average annotators' values into a replacement label.

## Independent annotation procedure

1. The annotator records an open description of what is visibly present before opening the structured field form. The description must distinguish direct observation from an inference.
2. The annotator then completes each applicable structured field using its catalog definition and allowed values.
3. Two or more annotators work independently and blind: they must not inspect another annotator's description, field values, confidence, notes, elapsed time, or provisional agreement result before submission.
4. Record `startedAt`, `submittedAt`, and elapsed minutes with each submitted annotation. Interrupted work records the active annotation time and the interruption separately.

## States, evidence, and confidence

Use `observed` only when the field value is supported by visible evidence. Use `not_applicable` when the field definition cannot apply to this sample. Use `not_observable` when it could apply but the supplied image does not reveal it. Use `unknown` only when applicability or value cannot be resolved from the available evidence. Do not use `not_applicable` to mean that evidence is missing.

For every observed field, note the evidence region when a region can support the decision. Store each region as normalized image coordinates in the inclusive 0-1 range: `{ x, y, width, height }`, measured from the image's top-left corner. A region must stay within the image after normalization.

Confidence is a number from 0 to 1 with these anchors: `0` = no supporting evidence / cannot defend the value; `0.5` = plausible but ambiguous evidence; `0.8` = clear evidence with a minor ambiguity; `1` = direct, unambiguous evidence. Confidence records certainty; it does not suppress a disagreement.

## Agreement calculation

Compare only records for the same sample with identical, duplicate-free field-id sets. A field's state agreement contributes one state comparison. A value agreement contributes only when both annotators chose the same `observed` state; a state mismatch is a field disagreement and never enters a value-agreement denominator.

For categorical fields, agreement is exact value equality. For numeric fields, both values must be finite numbers. The numeric agreement is `abs(left - right) <= 0.05`; 0.05 is inclusive and is the ratio tolerance, not a rounded percentage. A non-finite numeric value is reported as a disagreement and excluded from the numeric denominator. Empty categorical, numeric, or state denominators are reported as zero agreement, never `NaN`.

Report each metric with its explicit denominator:

- `categoricalAgreement`: matching observed categorical values / comparable categorical values.
- `numericToleranceAgreement`: numeric values within the inclusive 0.05 tolerance / comparable finite numeric values.
- `stateAgreement`: matching states / all compared fields.

The pilot target is at least 80% categorical agreement for core categorical fields. The target is a diagnostic threshold, not permission to discard outliers or revise labels silently.

## Disagreement and adjudication

Keep every disagreement in `fieldDisagreements` with `sampleId`, `fieldId`, reason, both states, and adjudication requirement. Reasons include `state_mismatch`, `value_mismatch`, `numeric_tolerance_exceeded`, and `numeric_value_not_finite`. Sort the record deterministically by sample, field, then reason.

All disagreements in a fidelity-designated field, a `hard` constraint field, or a hard/critical severity field enter `adjudicationQueue`; no such disagreement may be omitted because another metric is high. The queue uses the same deterministic ordering.

An adjudicator resolves a queued item by applying the field definition, allowed values, and cited evidence region—not by majority taste. The adjudication output records the sample and field IDs, original annotator values and states, evidence considered, the catalog definition used, the decision, the rationale, adjudicator ID, and decision timestamp. It may define a gold label for follow-up analysis, but the original annotations and disagreement remain immutable in the audit record.
