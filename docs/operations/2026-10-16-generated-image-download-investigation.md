# Generated image download timeouts — 2026-10-16

## Read-only production evidence

- Running application revision observed: `37355cf516661c4830c1992ba013ba869ba17fc8`.
- Application and PostgreSQL were healthy during the initial inspection.
- The running application's `GENERATED_IMAGE_DOWNLOAD_TIMEOUT_MS` resolves to `120000`.
- Seven slots in the last seven days had the exact persisted error `generated image download timed out` at the follow-up inspection. Five were present initially; two appeared during the investigation. The initially inspected failures used `gpt-image-2.5-flare`.
- Observed slot durations, measured from persisted `startedAt` to `completedAt`, were 156.134, 152.680, 173.387, 185.596, 159.469, 161.815, and 161.620 seconds. These include generation time and are **not** measured image-transfer durations.
- The active `/etc/mihomo/config.yaml` routes `api.apimart.ai`, the `apimart.ai` suffix, and the `getapib.org` suffix to `APIMart Stable`. Alibaba Cloud domains and unmatched destinations select `DIRECT`. Mihomo was active, with `log-level: warning` and DNS fake-IP filtering for `+.apimart.ai`.
- The inspected Mihomo journal window contained no retained connection-domain or timeout evidence. The failed generation-job and error-event records contained no retained HTTPS hostnames. The application does not persist the generated URL before attempting its download.

The historical failed download hostnames, their actual selected routes, DNS/TLS/header/body breakdown, and image sizes cannot be recovered from these records. Configured suffix rules do not prove the destination or route of a particular failed image. No new paid generation, route change, protected-environment change, service restart, or production deployment was performed.

## Local repair

`downloadGeneratedImage` retries the same URL at most three times, with 1-second and 2-second backoffs. Each attempt retains the existing 120-second default timeout and respects the parent generation cancellation/deadline.

Retryable failures are download timeouts, temporary network/DNS failures, interrupted response bodies, and HTTP 408/429/500/502/503/504. Authentication, missing/expired objects, certificate validation failures, invalid content types, oversized images, and SSRF validation failures do not retry. Each retry and redirect independently validates and pins public DNS answers. Failed response bodies and dispatchers are released before another attempt.

The retry surrounds image retrieval only. Generation submission, task polling, transparent-image validation, and object-storage persistence are outside it. A regression case proves one generation submission and two image-download calls after an interrupted first download; parent cancellation also stops recovery without another generation submission.

## New diagnostics

Each attempt emits `[generated-image-download]` followed by structured JSON:

| Field | Meaning |
| --- | --- |
| `hostname` | Current validated/parsing-safe DNS hostname, including a lookup failure; literal IP addresses are omitted. |
| `attempt`, `result`, `retryable` | Attempt number, outcome, and whether the failure permits a retry. The cap and parent deadline still apply. |
| `phase` | `dns`, `headers`, or `body` when the attempt finished. |
| `dnsMs` | Accumulated lookup duration across redirects, including failed lookups. |
| `headersMs` | Time from attempt start until the most recent response headers; includes DNS and earlier redirects. |
| `bodyMs`, `bytes` | Duration and bytes received in the image body stage, including partial transfers. |
| `elapsedMs`, `statusCode` | Total attempt duration including cleanup, and last received HTTP status when available. |
| `transport` | Application dispatcher mechanism (`pinned_dispatcher`), **not** proof of host TUN/proxy routing. |

Diagnostics omit signed URLs, paths, query strings, resolved IP addresses, provider keys, and raw transport errors. Actual route selection must still be corroborated on the ECS for an observed hostname. Deployment is required before production can emit these new diagnostics; historical failures cannot gain this evidence retroactively.

## Local verification

- `node server/scripts/verifyGeneratedImageDownloadRetry.js`: observed RED before the retry fix, then GREEN; covers retry caps/backoff, status classification, timeout/body interruption, DNS rebinding, cancellation, safe diagnostics, and no generation resubmission. Separate RED/GREEN checks cover failed-DNS timing and body-transfer timing.
- `npm.cmd run verify:providers`: provider contract checks and provider catalog/PixAI checks.
- `npm.cmd run verify:async-generation`: 99 cases.
- `npm.cmd run verify:generation-state`: 23 cases.

These are local verification results, not production acceptance or release authorization.
