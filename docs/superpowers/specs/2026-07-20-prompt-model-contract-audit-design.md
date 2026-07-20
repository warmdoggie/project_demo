# Prompt Model Contract and Audit Design

## Goal

Make prompt analysis and prompt generation reliable enough for e-commerce production, and make every model or deterministic stage traceable when it succeeds or fails.

The immediate defect is `productVisualIr has an invalid schema`. The underlying cause is broader: the provider is asked only for a JSON object, while the local validator requires an exact schema. Model output can therefore be valid JSON but still contain missing, renamed, extra, or incorrectly typed fields. The current failure record retains only a short message and cannot show which role failed or what shape the model returned.

## Scope

This design covers the complete prompt-optimization execution chain:

1. Product visual analysis.
2. Style analysis.
3. Advertising-copy suggestions.
4. Creative planning.
5. Deterministic prompt compilation.
6. Prompt quality gates.

It does not change image-generation provider behavior, product-fact approval rules, or the rule that suggested claims and copy require human review.

## Chosen Approach

Use contract-first model calls, strict local validation, one targeted repair attempt, and durable stage-level audit records.

The system must not solve schema failures by broadly relaxing validators. Strict validators remain the release boundary. Harmless response envelopes may be normalized, but missing or invented semantic fields cannot silently pass.

## Output Contracts

Each model role owns a versioned response contract:

- `product_visual_ir.v1`
- `style_ir.v1`
- `copy_suggestions.v1`
- `creative_ir.v1`

The request includes:

- A concise task policy.
- The exact expected JSON example or provider-supported JSON Schema.
- Required and forbidden keys.
- Supplied asset IDs and other allowed identifiers.
- The contract name and version.

When APIMart supports provider-enforced `json_schema` for the selected model, the request uses it. Otherwise it uses `json_object` plus the same explicit contract in the system message. Local validation always remains authoritative.

## Validation and Repair

The first response is parsed and normalized only for explicitly supported harmless envelopes, such as `{ "productVisualIr": { ... } }`.

Validation returns structured issues rather than only a sentence:

- Contract name and version.
- Field path.
- Issue type: missing, unknown, invalid type, invalid value, unknown asset ID, or invalid coordinates.
- Safe expected-value summary.
- Safe actual-value summary.

If the first response fails schema validation, the system makes exactly one repair request. The repair request contains:

- The original sanitized response.
- Structured validation issues.
- The same output contract.
- An instruction to change structure only and not invent product facts.

The repaired response passes through the same strict validator. A second failure ends the stage. No additional automatic retry occurs.

Provider, authentication, rate-limit, network, timeout, and incomplete-response errors do not use schema repair. They retain their existing failure categories and return actionable errors.

## Execution and Audit Model

Every user-triggered analysis or planning action receives one `executionId`. Every stage receives a `stageRunId`, and every provider attempt receives an `attemptId`.

Stage records are persisted on the prompt optimization plan so the workspace can render them without administrator-only API access. Global audit entries are also appended for operational search.

Stage states are:

- `started`
- `succeeded`
- `failed`
- `skipped`

Audit actions are:

- `prompt_execution.started`
- `prompt_stage.started`
- `prompt_stage.succeeded`
- `prompt_stage.failed`
- `prompt_execution.succeeded`
- `prompt_execution.failed`

Each stage record contains, where applicable:

- Execution, stage-run, attempt, plan, and task identifiers.
- Stage and model role.
- Provider, requested model, and resolved model.
- Contract name and version.
- Attempt number and whether it is a repair attempt.
- Start, completion, and elapsed times.
- HTTP status, provider request ID when available, failure category, and stable error code.
- Token usage and finish reason when returned.
- Structured validation issues.
- Sanitized response preview.
- SHA-256 hash of the complete raw response.

Deterministic compiler and quality-gate stages record compiler/catalog versions, input fingerprint, output fingerprint, gate results, and elapsed time instead of provider fields.

## Safe Response Capture

Raw provider responses are never persisted verbatim. Before storage, the response is converted into a safe diagnostic:

- Redact authorization values, API keys, tokens, and secrets.
- Remove request headers, image URLs containing data URIs, and Base64 image data.
- Limit the response preview to 4,000 UTF-8 characters.
- Compute a SHA-256 hash from the complete response before discarding it.
- Store top-level response keys and parsed payload keys separately to make schema differences searchable.

Product descriptions and claims may remain in the preview because they are required for diagnosis, but the preview follows the same access controls as the prompt plan. Global audit-list access remains administrator-only.

## Failure Semantics

Parallel product, style, and copy stages remain independently identifiable. A failure in one stage does not overwrite evidence from completed sibling stages.

The API returns a stable error containing:

- `executionId`
- `stageRunId`
- failing stage
- error code and failure category
- validation issue summary

The UI displays this information without requiring the user to inspect the server terminal. Provider credentials and raw image data never cross the API boundary.

## Workspace UI

The prompt-optimization workspace adds an expandable “Prompt run log” timeline.

The collapsed row shows:

- Stage name and state.
- Provider and model, or deterministic component version.
- Duration.
- Attempt count.
- Short failure reason when applicable.

The expanded row shows:

- Contract/version.
- Request and response metadata.
- Missing, unknown, or invalid fields.
- Sanitized response preview.
- Response hash.
- Provider request ID and execution IDs.

The most recent failed stage is automatically expanded. Historical executions remain available on the plan detail view.

## Data Compatibility

Existing `analysisRuns`, `planningRuns`, and `agentRun` fields remain readable. New executions use a unified `promptExecutions` collection on the plan. The read layer maps legacy runs into a minimal historical representation where practical; no destructive migration is required.

Global audit records continue using the existing audit storage and filters. Metadata is deliberately bounded so PostgreSQL and JSON storage remain compatible.

## Testing

Tests must cover:

- Direct valid IR response.
- Harmless same-name envelope.
- Missing, unknown, and incorrectly typed fields.
- One successful repair attempt.
- Two invalid responses ending in a durable failure.
- Provider errors bypassing schema repair.
- Independent audit records for parallel stages.
- Sanitization of API keys, Authorization, data URLs, and Base64 content.
- Response preview truncation and stable hash generation.
- Success and failure audit persistence.
- API response trace identifiers.
- UI rendering of success, repair, and failure timelines.
- Compatibility with existing prompt plans.

No live paid-provider request is required for the default verification suite. A separate opt-in live smoke test validates the selected APIMart model and records only sanitized diagnostics.

## Success Criteria

- A schema mismatch identifies the exact failing fields in the UI and audit records.
- Common wrapper differences are normalized without weakening semantic validation.
- A repairable model response succeeds after at most one repair attempt.
- An unrepairable response stops safely and remains fully traceable by execution ID.
- Prompt model failures are at least as diagnosable as image-generation failures.
- No stored audit record contains credentials, Authorization values, image Base64, or unbounded provider payloads.

