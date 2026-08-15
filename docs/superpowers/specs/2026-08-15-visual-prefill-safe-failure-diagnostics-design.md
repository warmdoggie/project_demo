# Visual Prefill Safe Failure Diagnostics Design

## Goal

Make a failed development visual-prefill request diagnosable without retaining model output, image locations, credentials, prompts, or other sensitive content. This work does not retry a provider request or approve the remaining image batch.

## Chosen approach

Persist a strict allowlist of scalar diagnostics on each failed sample:

- `code`: an allowlisted internal failure code.
- `finishReason`: a short provider finish reason or `null`.
- `providerRequestId`: a bounded request identifier or `null`.
- `providerCallCount`: an integer from 0 through the existing two-call image limit.
- `responseKeys`: bounded structural key names from the provider envelope; never values.

The stored failure continues to include `category` and `retryable`. Unknown codes and malformed diagnostic values are omitted rather than copied through.

## Security boundary

The diagnostics pipeline must never persist or expose:

- raw or previewed provider responses;
- prompts, validation payloads, reasoning content, or completion text;
- API keys, authorization headers, credential-bearing URLs, or proxy details;
- image URLs, signed asset URLs, or image bytes;
- arbitrary provider error messages.

Every layer reconstructs the diagnostic object from an allowlist. It does not spread or clone the original error or failure object.

## Data flow

1. The OpenAI-compatible vision boundary classifies an incomplete response and derives structural keys from the parsed envelope.
2. The visual annotation adapter copies only the approved diagnostic fields onto its sanitized error.
3. The development runner converts that error into an allowlisted failure object.
4. The development-prefill service validates and persists the same allowlist.
5. Existing public batch responses expose the sanitized failure so the development administrator can distinguish empty choices, non-stop completion, and exhausted two-call budget.
6. The development-only administrator panel renders those safe fields next to the failed sample and never renders provider content or arbitrary failure properties.

Existing production guards, administrator authorization, retry controls, and the two-provider-call limit remain unchanged.

## Error handling

- Missing diagnostic fields are valid and remain absent or `null`.
- Overlong strings are truncated to conservative bounds.
- `providerCallCount` outside 0..2 is omitted.
- `responseKeys` accepts only short strings and has a fixed maximum count.
- The generic `invalid_response` category remains the fallback when diagnostics are unavailable.

## Verification

Use test-first coverage at each trust boundary:

1. Vision contract: an incomplete provider response reports safe structural diagnostics and no raw content.
2. Adapter: approved diagnostics survive sanitization while secret response fields do not.
3. Runner: the failure passed to the service contains only approved fields.
4. Service: diagnostics persist and appear in the public batch; injected secrets and arbitrary fields are absent.
5. Run the development visual-prefill aggregate, encoding check, diff check, and full repository verification.

No verification step may contact a real provider.
