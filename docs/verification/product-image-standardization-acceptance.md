# Product Image Standardization Acceptance Record

**Date:** 2026-07-27

**Branch:** `codex/product-image-standardization`

**Decision:** `accepted_with_limits`

## Scope of This Decision

The implementation is accepted for internal Windows development and controlled integration testing. It is not yet accepted as an automatically publishable product-identity pipeline or as a production Alibaba Cloud deployment.

The accepted capability includes:

- authenticated, button-triggered asynchronous standardization;
- private Node.js-to-Python HTTP communication;
- immutable source snapshot and versioned derivatives;
- transparent cutout, mask, and standard white-background output;
- explicit human confirmation;
- timeout, unavailable-service, malformed-result, permission, retry, and stale-job recovery behavior;
- Windows Python 3.12 operation and Linux container definitions.

## Deterministic Verification

Commands run from the isolated worktree:

```powershell
.\services\background-removal\.venv\Scripts\python.exe -m pytest services\background-removal\tests -v
npm.cmd run verify
```

Results:

- Python 3.12.13: `13 passed`, exit code `0`.
- Complete Node verification chain: exit code `0`.
- New focused checks included in the Node chain:
  - image-processing state: 27 cases;
  - background-removal provider and bundle safety: 24 cases;
  - PostgreSQL atomic claim: 4 cases;
  - authenticated image-processing HTTP lifecycle: 24 cases;
  - product-standardization UI/controller: 31 cases.

The HTTP and PostgreSQL checks create isolated temporary PostgreSQL databases and delete them after completion. They do not use JSON or SQLite as an application runtime.

## Real Model Smoke Test

### Runtime

```text
Python: 3.12.13
rembg: 2.0.67
model: u2netp
service: FastAPI/Uvicorn on 127.0.0.1:8001
```

`u2netp` was selected because it is small enough for a first network and runtime smoke test. This does not approve it as the final quality model; `u2net`, BiRefNet, and representative SKU evaluation remain required before production selection.

### Complex advertising image

```text
dimensions: 1024 × 1024
cold request wall time: 72.691 s
reported inference duration: 72,297 ms
result ZIP: 2,640,736 bytes
foreground area ratio: 0.981411
semi-transparent ratio: 0.981360
risk flags: FULL_FRAME_FOREGROUND, SEMITRANSPARENT_BOUNDARY, TOUCHES_IMAGE_EDGE
source SHA-256: 8816B70CB3FD4B926EBF409F7F1FDDB0CC45DEBDF26B4E77F7795BCE9733E65C
source hash after processing: unchanged
```

The mask included most of the composed advertisement rather than isolating only the central products. The result is correctly treated as high risk and is rejected as an identity asset without manual correction or object selection.

### White-background product image with dimension annotations

```text
dimensions: 785 × 784
warm request wall time: 0.224 s
reported inference duration: 143 ms
result ZIP: 206,552 bytes
foreground area ratio: 0.152512
semi-transparent ratio: 0.150834
risk flags: SEMITRANSPARENT_BOUNDARY, TOUCHES_IMAGE_EDGE
source SHA-256: D5EC23C27EC3F4FB80AB6BA487770C56B13B602EE76908D20A5DB00FC11265BB
source hash after processing: unchanged
```

The product was isolated, but the mask also retained measurement text and lines. This is valid evidence for keeping preview and human confirmation mandatory. A clean standard product photograph without annotations should be preferred as the identity source.

### Memory observation

After one warm `u2netp` request:

```text
working set: approximately 467.0 MiB
private memory: approximately 1,644.3 MiB
configured concurrency: 1
```

This is a single local observation, not a peak-memory guarantee. The provisional Alibaba Cloud starting point of approximately 4 vCPU / 8 GB and concurrency 1 remains conservative until representative load testing is performed.

## Data Integrity and Recovery Evidence

- Deterministic image tests confirm the cutout uses source RGB pixels plus inferred Alpha.
- Both real smoke-test source hashes were unchanged after processing.
- State verification retains confirmed V1, failed V2, and recovered V3 records.
- Reprocessing reuses the immutable source snapshot and does not overwrite older derivatives.
- The fake-service HTTP test verifies `queued → processing → awaiting_confirmation → confirmed`.
- A 503 inference response persists a safe `BACKGROUND_REMOVAL_UNAVAILABLE` failure without exposing upstream details.
- An expired processing lease is recovered and processed once.
- Anonymous and reviewer start attempts are rejected; admin/operator/designer are the allowed write roles.

## Deployment Verification

Passed:

```powershell
docker compose config
```

The resolved configuration binds Python only to `127.0.0.1:8001`, mounts the persistent `rembg_models` volume, preloads the configured model, and checks `/health/ready`.

Not completed:

- `docker compose build background-removal` could not download `python:3.12-slim` because Docker Hub OAuth/IPv6 connectivity timed out.
- A DaoCloud mirror retry also failed during blob transfer with EOF.
- The image must be built and health-checked on a network-capable Windows or target Alibaba Cloud Linux host before deployment.

## UI Verification Limitation

Controller behavior, HTML contracts, CSS contracts, JavaScript syntax, HTTP lifecycle, and existing UI regressions passed. Automated Chrome visual inspection could not connect because the browser-control runtime was denied access to the local Chrome profile directory. Before internal user testing, manually verify:

- the reference-library card action does not change card selection;
- the modal fits desktop and narrow screens;
- checkerboard, white, and black previews make edge defects visible;
- focus returns to the triggering button after close;
- failure, retry, review, confirming, and confirmed states are visually clear.

## Limits Required for Internal Pilot

- Keep `BACKGROUND_REMOVAL_CONCURRENCY=1` until measured load evidence supports an increase.
- Every result requires human confirmation; risk-free inference completion is not automatic approval.
- Do not use complex composed advertisements as the default source identity image.
- Do not classify a product card as publishable based only on a confirmed cutout.
- Keep the Python endpoint private and require a production service token.
- Use Python 3.12 for Windows and Linux deployment parity; the locally installed Python 3.13 is not the validated runtime.

## Production Prerequisites

1. Build the Docker image and pass live/ready checks on the target Linux network.
2. Move original and derivative bytes to Alibaba Cloud OSS before multi-instance deployment.
3. Run a representative SKU set covering opaque products, transparent glass, reflective metal, white-on-white, soft packaging, and fine edges.
4. Compare candidate rembg/BiRefNet models using edge quality, manual correction time, latency, and memory.
5. Complete the browser visual acceptance listed above.
6. Add manual keep/erase edge correction or object selection before accepting difficult multi-object images as product identity assets.
