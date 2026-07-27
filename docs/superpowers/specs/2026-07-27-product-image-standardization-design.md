# Product Image Standardization and Background Removal Design

## Context

FRAME needs background removal as the first step of product-card creation, not as an isolated image utility. The business goal is to establish trustworthy product identity assets so later generation can preserve the real product pixels and use generative models only for backgrounds, lighting, people, props, and narrowly controlled blending regions.

The first implementation runs on the developer's Windows machine. The production target is a company-managed Alibaba Cloud Linux environment whose final container, storage, and networking details will be confirmed later. The integration must therefore keep the application contract stable while allowing the inference service to move from localhost to an Alibaba Cloud private network without frontend changes.

## Goals

- Let an authenticated user explicitly start product-image standardization from an uploaded source asset.
- Preserve the original upload and create versioned derivative assets rather than replacing it.
- Produce a transparent product cutout, product mask, and standard white-background image from one processing run.
- Preserve source RGB pixels inside the product cutout; background removal changes alpha coverage rather than asking a generative model to redraw the product.
- Require user confirmation before a standardization result becomes the selected identity version on a product card.
- Use one internal HTTP contract on Windows and Alibaba Cloud Linux.
- Provide a boundary that can replace `rembg` with BiRefNet, SAM2, or another segmentation/matting implementation later.

## Non-goals

- Building the complete product-card domain, SKU/version model, fidelity engine, or background-generation compositor in this increment.
- Providing a full manual edge-editing canvas in the first increment.
- Solving strict matting automatically for every transparent, reflective, white-on-white, or fine-detail product.
- Exposing the Python inference service directly to browsers or the public Internet.
- Introducing GPU infrastructure before representative CPU measurements show it is necessary.

## Chosen Approach

Run background removal as a separate Python HTTP service and call it from the existing Node.js/Express backend.

This is preferred to launching the `rembg` CLI from Node.js because it loads the model once, defines explicit health and timeout behavior, contains Python dependencies, and avoids operating-system-specific child-process and path handling. It is preferred to a third-party API because product identity images remain under company control and the system avoids per-image vendor cost and availability dependence.

The Python service lives in the same repository under a separately deployable boundary:

```text
services/background-removal/
├── app/
├── tests/
├── requirements.txt
├── Dockerfile
└── README.md
```

Keeping the service code in the project repository does not mean importing Python into Node.js. Node.js and Python run as separate processes and communicate over an internal HTTP API.

## Architecture

```text
Browser
  │ authenticated request
  ▼
Node.js / Express
  ├── authorization and validation
  ├── processing-job lifecycle
  ├── source/output asset persistence
  └── audit and product-card association
          │ private HTTP request
          ▼
Python background-removal service
  ├── model lifecycle and inference
  ├── alpha/mask validation
  ├── transparent PNG creation
  └── white-background rendering
```

Only Node.js is a browser-facing application API. The Python service is an internal compute component with no user session, product-card business logic, or public endpoint.

## User Flow

1. The user uploads a product image. FRAME saves it as the immutable source asset.
2. The user clicks **产品图标准化**.
3. Node.js validates access, source format, byte size, and image-processing eligibility.
4. Node.js creates a queued processing job and returns its identifier immediately.
5. The background runner changes the job to `processing` and submits the source bytes to Python.
6. Python creates the transparent cutout, alpha-derived mask, standard white image, and processing metadata.
7. Node.js validates and persists each output as a derivative asset and changes the job to `awaiting_confirmation`.
8. The UI shows checkerboard, white, and black previews so edge and transparency defects are visible.
9. The user confirms the result or starts a new processing version. Confirmation changes the job to `confirmed` and makes that version eligible for product-card identity use.

The original image remains available throughout the flow. A second run creates V2 and does not overwrite V1.

## Application API

### Start standardization

```http
POST /api/assets/:assetId/standardize
```

The endpoint requires an authenticated role allowed to manage product assets. It returns `202 Accepted` with an `imageProcessingJobId`, status, and polling URL. Repeated submissions use an idempotency key or equivalent active-job check so accidental double clicks do not create duplicate inference work.

### Read job state

```http
GET /api/image-processing-jobs/:jobId
```

The response contains job status, source asset, derivative summaries when available, risk flags, timestamps, and a stable error code/message on failure.

### Confirm a result

```http
POST /api/image-processing-jobs/:jobId/confirm
```

Only a job in `awaiting_confirmation` can be confirmed. Confirmation records the acting user and time and makes the result version available to the product-card workflow. A later confirmation of another version supersedes the selected version without deleting history.

## Internal Python API

```http
POST /v1/remove-background
Content-Type: multipart/form-data
```

The request contains one supported image plus an explicit model/profile value selected by server configuration, not arbitrary browser input. The response is an `application/zip` result bundle:

```text
cutout.png
mask.png
white.png
metadata.json
```

`metadata.json` includes input/output dimensions, model and model version, processing duration, foreground bounding box and area ratio, risk flags, and output hashes. The Node.js caller enforces limits on compressed and expanded response size and validates the exact expected file set before persistence.

The service also exposes private readiness and liveness endpoints. Readiness remains false until the configured model can serve inference.

## Data Model

An image-processing job records at least:

```text
id
sourceAssetId
operation                 product_standardization
status                    queued | processing | awaiting_confirmation | confirmed | failed
version
modelName
modelVersion
outputAssetIds
riskFlags
errorCode
errorMessage
createdBy
confirmedBy
createdAt
startedAt
completedAt
confirmedAt
```

Each output remains an ordinary asset with an explicit derivative role and provenance:

```text
source_original
product_cutout_rgba
product_mask
product_standard_white
```

Derivative records reference the source asset, processing job, and result version. Output hashes, dimensions, and MIME types are stored for traceability. Product cards later reference the confirmed derivative version rather than only a mutable asset URL.

## State and Concurrency

The state machine is:

```text
queued → processing → awaiting_confirmation → confirmed
                   ↘ failed
```

A failed job may be retried as a new attempt while retaining the original failure evidence. Only one active standardization job per source asset and configuration profile is permitted by default. The runner claims work atomically so multiple Node.js instances cannot process the same job concurrently when the application later scales out.

The first local version may reuse the project's existing in-process runner pattern. Production rollout must preserve the same persisted state contract even if execution later moves to a dedicated worker or queue.

## Risk Classification and Human Confirmation

Automatic output is not equivalent to an approved identity asset. The following conditions require a visible high-risk flag and user confirmation:

- transparent glass or liquid;
- reflective metal and specular edges;
- white product on a white or very bright background;
- fur, ribbons, chains, holes, or other fine structures;
- soft packaging and overlapping products;
- meaningful original shadow or translucent boundary;
- empty, nearly full-frame, fragmented, or otherwise abnormal foreground masks.

The first increment does not automatically claim that these cases are correct. Preview on checkerboard, white, and black backgrounds makes common matte defects easier to detect. Manual keep/erase brushes can be designed as a later version without changing the processing or asset contracts.

## Error Handling

- Unsupported type, invalid dimensions, or an excessive upload is rejected before a job is queued.
- An unavailable Python service, readiness failure, timeout, invalid result bundle, or inference error changes the job to `failed`; it never changes or deletes the source asset.
- Errors use stable internal codes and safe user messages. Python stack traces and filesystem paths are logged server-side and are not returned to browsers.
- Partial output persistence is rolled back logically: outputs are not exposed as a valid result unless the complete expected asset set passes validation.
- A process restart must not leave jobs permanently in `processing`; stale claims are recovered or failed according to a configured lease/timeout policy.
- Repeated confirmation is idempotent for the same job. A user cannot confirm another user's inaccessible job.

## Security and Resource Limits

- The Python port binds to loopback on Windows and a private container/network interface in Alibaba Cloud.
- The browser never receives the private service URL or credentials.
- Node.js applies existing session and role checks before processing or confirming assets.
- Both services validate MIME signature rather than trusting only the uploaded filename.
- Input pixels, bytes, execution time, result size, and concurrency are bounded to protect memory and CPU.
- Temporary files use isolated names and are removed after each request.
- Internal requests use a shared service credential or equivalent private-service authentication in production, in addition to network isolation.

## Windows Development Deployment

The developer runs:

```text
Node.js application       http://localhost:3000
Python inference service http://127.0.0.1:8001
```

The Python service uses Python 3.12 and its own virtual environment. The configured `rembg` model is downloaded once and kept in a persistent user or project-specific model cache. Node.js reads configuration similar to:

```env
BACKGROUND_REMOVAL_URL=http://127.0.0.1:8001
BACKGROUND_REMOVAL_TIMEOUT_MS=120000
BACKGROUND_REMOVAL_CONCURRENCY=1
```

Development documentation must provide independent install, start, health-check, and one-image smoke-test commands. Failure to start Python should not prevent unrelated FRAME features from starting; the health/status UI should report that product standardization is unavailable.

## Alibaba Cloud Deployment

The initial production shape is two isolated application containers behind the existing public application boundary:

```text
Internet → HTTPS/Nginx → Node.js container → private network → Python container
                                      │
                                      ├── PostgreSQL
                                      └── Alibaba Cloud OSS
```

The Python container keeps its model cache on a persistent volume or in a prewarmed image layer. Only Node.js is exposed publicly. Node.js changes `BACKGROUND_REMOVAL_URL` to the internal service address; browser code and public API contracts do not change.

For an initial internal pilot, CPU inference should be measured first. A provisional starting point is approximately 4 vCPU and 8 GB RAM with concurrency limited to one or two jobs. This is a measurement baseline, not a final capacity guarantee. Representative SKU latency, peak memory, queue time, and failure rate determine whether to add replicas, a dedicated queue, or GPU inference.

Current local upload storage can support the Windows prototype. Before multi-instance production deployment, original and derivative image bytes should move to OSS while PostgreSQL retains metadata, provenance, job state, and asset relationships. This storage migration is coordinated with deployment but does not alter the standardization API.

## Testing and Acceptance

### Python service

- Unit tests validate alpha-to-mask and white-background composition without network access.
- Contract tests verify accepted inputs, exact bundle contents, metadata schema, limits, timeouts, and stable errors.
- A fixed local fixture verifies that output dimensions are preserved and nontransparent product RGB pixels are copied from the source rather than regenerated.
- Model-dependent smoke tests are separate from fast deterministic tests.

### Node.js integration

- Route tests cover authorization, validation, idempotency, polling, confirmation, and inaccessible jobs.
- Service tests cover state transitions, complete output validation, provenance, versioning, retry behavior, and stale-job recovery.
- A fake Python adapter provides deterministic success, malformed bundle, timeout, and unavailable-service cases.

### End-to-end acceptance

- A normal product image produces the transparent cutout, mask, and white image and can be confirmed.
- The original upload and every historical result version remain accessible and traceable.
- Stopping Python produces a visible failed job without losing or modifying the source.
- A retry creates a new attempt and does not overwrite an earlier result.
- High-risk fixtures such as transparent glass, reflective metal, fine edges, and white-on-white products are flagged for human review.
- The same internal contract passes on Windows Python 3.12 and the Linux container.

## Rollout

1. Implement the private Python service, deterministic image operations, health endpoints, and contract tests.
2. Add the Node.js adapter, persisted processing-job lifecycle, derivative persistence, and focused verification scripts.
3. Add the button, job progress, three-background preview, confirmation, retry, and error states.
4. Run a representative internal SKU evaluation before declaring the result suitable for product-card identity use.
5. Containerize and validate the unchanged contract on Linux.
6. Move production image bytes to OSS and deploy Python only on the Alibaba Cloud private network.

## Success Criteria

The feature succeeds when FRAME treats background removal as a traceable product-identity preparation step: users intentionally start it, source pixels remain protected, all required derivative assets are versioned, risky results require confirmation, downstream product cards can reference an approved result, and moving inference from Windows localhost to Alibaba Cloud requires configuration and deployment changes rather than application redesign.
