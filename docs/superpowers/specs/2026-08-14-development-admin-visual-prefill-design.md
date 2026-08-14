# Development administrator visual prefill design

## Goal

Reduce the visual-annotation pilot's manual workload during development by letting one administrator run a real vision model, review only exceptions, confirm each image as a whole, and generate an explicitly non-production single-review report.

This mode is a development aid. It does not replace or weaken the existing production A/B annotation and adjudication workflow.

## Current problem

The workbench currently approves only a simulated prefill. Assisted samples receive `unknown` values with zero confidence, so Annotator A and Annotator B must each make an explicit decision for every applicable field on every image. A real-pilot project contains 30–60 images, and each image can expose 35–70 applicable fields. The resulting workload works against the immediate development goal of validating the downstream workflow with limited human effort.

The repository already has an OpenAI-compatible visual-analyzer client and a configured Qwen visual-analyzer role. The annotation prefill service does not use it because live prefill is disabled and its output contract is not the visual-annotation ontology contract.

## Scope

The change adds a development-only administrator fast path for an existing prepared visual-annotation project:

1. Run one explicitly approved real-model smoke analysis.
2. Show sanitized usage, latency, model, and projected remaining calls.
3. Require a second administrator approval before processing the remaining images.
4. Persist validated model prefill results and resumable per-image status.
5. Present only review exceptions by default.
6. Let the administrator confirm an entire image after resolving its exceptions.
7. Generate a development, AI-prefilled, single-review report.

The change does not delete, bypass, or reinterpret the existing formal A/B and adjudication path. It does not enable the administrator fast path in production. It does not claim that a single-review report is a blind experiment or inter-annotator agreement report.

## Access boundary

Every fast-path API requires both conditions:

- `NODE_ENV === "development"`;
- the authenticated user has the `admin` role.

The server enforces both conditions independently of the UI. The UI hides the controls when either condition is false, but UI hiding is not an authorization control. Production behavior remains unchanged even if a client calls the development endpoints directly.

The mode operates on the administrator's selected prepared project. It reuses that project's prepared manifest, samples, images, applicability contexts, and ontology version. It does not require Annotator A, Annotator B, or Adjudicator sessions.

## Architecture

### Annotation model adapter

Add a visual-annotation-specific adapter that reuses the existing configured visual-analyzer transport but owns a separate prompt and response contract. The existing product/style Visual IR contracts remain unchanged.

For one image, the adapter receives:

- the authenticated internal image content;
- sample context;
- the exact applicable ontology fields, including field ID, Chinese name, definition, data type, allowed values, evidence type, and severity;
- normalized-coordinate evidence instructions.

The model must return exactly one entry for every supplied field:

- `fieldId`;
- `state`: `observed`, `not_applicable`, `not_observable`, or `unknown`;
- a contract-valid value when state is `observed`, otherwise `null`;
- confidence from `0` through `1`;
- zero or more normalized evidence rectangles;
- a short note.

The server validates the result with the existing annotation schema. Free-form or partial output is never persisted as a valid prefill. One contract-repair attempt may repair JSON structure only; it must not invent additional observations. The stored result records whether repair was used.

### Batch service

Add a development administrator prefill batch bound to one project, prepared-manifest digest, ontology version, provider, and requested model. Each sample has an idempotent state:

- `pending`;
- `running`;
- `ready`;
- `failed`;
- `confirmed`.

The service supports starting with one smoke-test sample, approving the remaining samples, resuming incomplete work, and retrying one failed sample. A ready or confirmed sample is not called again unless the administrator explicitly requests a retry before report finalization. Existing successful results survive process restart.

Only one active development prefill batch may be bound to a project at a time. Repeated start or approval requests return the existing batch instead of creating duplicate provider calls. A stale running lease returns to retryable work after its lease expires.

### Review projection

The server derives review flags rather than trusting flags supplied by the model. A field requires review when any condition holds:

- confidence is below `0.80`;
- state is `unknown` or `not_observable`;
- ontology severity is `critical`;
- contract repair was used for that field or response;
- an observation that requires evidence has no evidence region;
- server validation or normalization identifies an anomaly.

Fields without flags are collapsed by default but remain available through **View all**. When the administrator edits a field, the service preserves the validated model value separately and records the validated final value, actor, and timestamp.

The administrator may confirm an image only after every required-review field is valid. Confirming an image atomically accepts the remaining validated model fields and records the administrator and confirmation time. No per-field confirmation clicks are required. The UI may bulk-confirm ready images with zero review flags only after showing the exact image count and receiving a second confirmation.

### Development report

After every successfully analyzed sample is confirmed and no sample remains pending or running, the administrator can generate a development report. Failed samples must either be retried successfully or remain explicitly excluded and counted as failures; they never silently enter denominators.

The report contains:

- total, successful, failed, and human-confirmed image counts;
- model-accepted and human-reviewed field counts and review ratio;
- administrator-modified field count and modification rate;
- low-confidence, unknown, not-observable, and critical-risk distributions;
- total and per-image latency and available token usage;
- provider, requested model, and resolved model;
- sanitized failure categories;
- creation actor and timestamp.

The report prominently carries all labels below:

- `Development validation`;
- `AI prefill`;
- `Single human review`;
- `Not a blind A/B experiment`.

It contains no A/B agreement rate, adjudication claim, model-superiority claim, secret, complete provider response, private image URL, session value, or credential.

## User flow

1. An administrator opens a prepared project in development.
2. The project panel offers **Test real prefill on one image**.
3. The administrator confirms that this action may incur a provider charge.
4. The server analyzes one sample and returns sanitized model, latency, token usage, validation result, and projected remaining calls.
5. On success, the panel offers **Approve remaining prefill** with the exact remaining image and projected call counts.
6. The administrator approves, then watches resumable per-image progress.
7. Failed images expose a sanitized reason and an individual retry action.
8. The review workspace shows the current image and flagged fields; **View all** expands the complete model result.
9. After correcting exceptions, the administrator selects **Confirm image and next**.
10. Images with no flags may be bulk-confirmed after an exact-count confirmation dialog.
11. When the batch is ready, the administrator generates and views the development report.

The old project participant selectors, A/B progress, annotator workspace, and adjudication workspace remain available for the formal workflow. Development fast-path progress and reports use separate labels so the two workflows cannot be mistaken for each other.

## Cost and external-call controls

Automated tests use injected mock transports and make zero paid calls.

Real calls require two distinct administrator actions:

1. approve exactly one smoke-test call;
2. after inspecting its result and projected work, approve the remaining batch.

The server does not automatically continue from the smoke test into the batch. Retry actions state that they may incur another call. Provider API keys remain in existing runtime configuration and are never returned to the browser or stored with a batch.

## Error handling

- An inaccessible image produces a per-sample failure without calling the provider when access fails before the request.
- A provider/model that does not support image input produces a sanitized capability failure and prevents batch approval until a smoke test succeeds.
- Invalid model output receives at most one structure-only repair attempt, then becomes a retryable per-sample failure.
- One failed sample does not erase or block inspection of successful samples.
- Interruption leaves completed results intact; expired running leases are safely resumable.
- Ontology or prepared-manifest digest mismatch prevents reuse of stale prefill data.
- Report generation rejects pending, running, unconfirmed successful samples, or results bound to another project version.

## Data and audit requirements

Persist only the response material required for validation and audit:

- validated structured model values;
- a sanitized response digest and contract-attempt metadata;
- provider/model provenance, available usage, and latency;
- review flags derived by the server;
- final validated values;
- changed field IDs;
- administrator actors and timestamps;
- sanitized failure category and retry count.

Do not persist provider credentials, authorization headers, session IDs, private object URLs, proxy credentials, or an unrestricted raw provider response. Existing audit logging records smoke approval, batch approval, sample retry, image confirmation, bulk confirmation, and report creation without secrets or raw business content.

## Verification

### Unit verification

- The annotation adapter builds an image request from applicable ontology fields and validates complete results.
- Missing, extra, duplicate, invalid-state, invalid-value, invalid-confidence, and invalid-evidence responses fail closed.
- One structure-only repair is allowed and marked; an invalid repaired result fails.
- Review flags are derived correctly at the `0.80` threshold and for unknown, not-observable, critical, repaired, and missing-evidence cases.
- Report aggregation uses explicit denominators and excludes failed samples.

### Service and HTTP verification

- Non-admin users receive `403` and non-development environments reject every fast-path endpoint.
- Smoke test, separate batch approval, idempotent repeated requests, resumable leases, individual retry, and manifest/ontology binding behave correctly.
- Confirm-image accepts all non-flagged model fields atomically but rejects unresolved invalid exception fields.
- Bulk confirmation operates only on ready images with zero review flags and requires explicit confirmation input.
- Report creation rejects incomplete batches and produces the required labels and metrics without restricted data.

### UI verification

- Controls are visible only to a development administrator.
- Smoke results display sanitized provider, model, usage, latency, validation, and projected calls.
- Progress survives reload and exposes individual retry actions.
- Exception-first review, **View all**, image confirmation, and zero-exception bulk confirmation render and call the intended endpoints.
- Formal A/B and adjudication UI behavior remains unchanged.

### Manual paid smoke verification

After automated verification passes, an administrator may run one explicitly approved, non-sensitive project image through the configured Qwen role. Record only sanitized provider/model resolution, success or failure category, latency, available usage, and contract validity. Do not automatically approve or run the remaining 44 calls. Batch approval remains a separate user action.

## Acceptance criteria

- The fast path is unusable outside development or without an administrator session.
- One real Qwen image call can produce a complete, schema-valid annotation prefill before batch approval is offered.
- A 45-image project can be processed with restart-safe progress and individual failure retry.
- The default human workflow focuses on exceptions and confirms an image with one action.
- The resulting report accurately describes AI prefill and one-person review and cannot be confused with a formal A/B result.
- Existing formal A/B, signed batch, agreement, and adjudication behavior remains intact and verified.
