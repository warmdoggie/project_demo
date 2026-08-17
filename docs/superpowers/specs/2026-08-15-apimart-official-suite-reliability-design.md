# APIMart Official Suite Reliability Design

## Problem

Suite generation uses `gemini-3-pro-image-preview-official`, which APIMart documents as a supported Nano Banana Pro model. The current shared OpenAI-compatible request builder converts a requested `1:1` ratio into `size: "1024x1024"` whenever the configured parameter name is `size`. Nano Banana Pro expects ratio values such as `1:1` and optionally accepts `resolution: "1K"`; APIMart accepts the task but the upstream provider later rejects the unsupported option.

The generation runner classifies every terminal upstream failure as retryable. It therefore submits the same deterministic capability error up to three times. A second local Mock backend sharing PostgreSQL also raced the real worker, persisted a 70-byte 1x1 Mock image, and marked one affected slot successful even though that object was unavailable to the real backend.

## Confirmed Scope

- Keep `APIMART_IMAGE_MODEL=gemini-3-pro-image-preview-official` unchanged.
- Correct the ordinary APIMart request profile for Nano Banana Pro.
- Stop automatic resubmission for deterministic unsupported-option failures.
- Prevent another backend instance from processing a generation slot already claimed by a worker.
- Remove only the confirmed 70-byte Mock result from task `task_1786783837189_416b4e6dd82a` and restore that slot to a failed state.
- Do not bulk-delete historical Mock fixtures or remove the repository's Mock Provider used by tests.
- Do not run a billed live generation request as part of verification.

## Request Shape

APIMart request construction will distinguish model families instead of inferring value semantics only from the parameter name.

For `gemini-3-pro-image-preview`, `gemini-3-pro-image-preview-official`, and their documented Nano Banana Pro aliases:

- preserve the normalized aspect ratio as `size`, for example `size: "1:1"`;
- send `n: 1` for each independently generated suite slot;
- send `resolution: "1K"` unless a supported resolution is explicitly selected;
- retain `image_urls` reference inputs and the existing prompt;
- omit GPT-specific pixel sizes such as `1024x1024`.

Other model request shapes remain unchanged. In particular, GPT Image models continue using their existing pixel-size normalization.

## Failure Classification and Retry

When an asynchronous APIMart task fails with a message indicating an unsupported option, unsupported parameter, invalid request, or unsupported capability, the Provider will classify it as `validation` rather than generic `upstream`. The runner will persist the failure immediately and will not queue a replacement attempt.

Transient rate limits and explicitly retryable upstream availability failures retain their existing bounded retry behavior. Network interruption after an accepted task continues polling the same task ID rather than submitting a replacement.

## Worker Ownership

Generation slot execution will use an atomic PostgreSQL claim before provider work begins. Only the worker that changes a queued slot to submitting may call the Provider. A second process observing the slot after the claim receives no work and cannot replace an APIMart result with Mock output.

The claim must preserve existing restart behavior: accepted APIMart tasks remain resumable by task ID, and interrupted unaccepted submissions remain terminal to avoid duplicate billing. File-backed verification aliases may retain their serialized in-process update behavior, while PostgreSQL must prove cross-process exclusivity.

## Targeted Data Repair

Repair only the confirmed affected records:

- asset `asset_1786784642227_23d428fd9638`;
- version `version_1786784642227_eab6fa07d6ca`;
- job `job_1786784513816_eafcfd2f56d8`;
- slot `slot_1786784513816_a233f2ef0c7b`.

The repair will verify all identifiers, `metadata.provider === "mock"`, and `size === 70` before mutation. It will delete the asset and generated version, clear the slot's `assetId` and `versionId`, set the slot to `failed`, preserve the last APIMart error, recompute the job and task summaries, and attempt deletion of the corresponding local object only when its resolved path stays within the configured object root. If any guard does not match, the repair stops without changing data.

## Verification

Automated verification will prove, without a live billed request:

1. Nano Banana Pro ordinary generation sends ratio `size`, `resolution: "1K"`, `n: 1`, and reference images.
2. GPT Image request size behavior remains unchanged.
3. An asynchronous unsupported-option response is classified as validation and produces exactly one submission.
4. A transient upstream availability failure still follows the existing bounded retry policy.
5. Two concurrent workers can claim a queued PostgreSQL slot only once.
6. The guarded repair rejects mismatched records and removes only the confirmed Mock artifact when all guards match.
7. Existing Provider, asynchronous generation, prompt-suite generation, PostgreSQL concurrency, and UI generation verifiers remain green.

## Non-Goals

- Changing the selected APIMart model.
- Deleting the Mock Provider source code or test fixtures.
- Bulk-cleaning unrelated historical data.
- Triggering a paid smoke generation.
- Refactoring unrelated generation or visual-annotation code.
