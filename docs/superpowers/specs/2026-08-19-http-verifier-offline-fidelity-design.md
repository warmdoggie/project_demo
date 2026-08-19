# HTTP Verifier Offline Fidelity Design

## Context

The merged `main` tree enables `identity_creative_v1` inside `server/scripts/verifyHttpApi.js` while configuring the child FRAME server with `AI_PROVIDER=mock` and `FIDELITY_PROVIDER=mock`. The current runtime contract correctly requires an enabled identity pipeline to use APIMart and rejects APIMart plus mock fidelity. As a result, the child server exits before the HTTP verifier can run.

The repair must keep the runtime gate unchanged, preserve the HTTP verifier's offline and non-billable behavior, and avoid touching unrelated production code.

## Design

`verifyHttpApi.js` will start a loopback-only fake OpenAI-compatible fidelity server before starting FRAME. The FRAME child will receive a valid development identity configuration:

- `AI_PROVIDER=apimart` with dummy credentials and a verified Nano Banana Pro image model;
- the canonical APIMart generation path, size parameter, and reference-image parameter;
- `FIDELITY_PROVIDER=openai-compatible` pointing to the loopback fake server;
- all prompt roles configured as `mock`;
- every HTTP generation request continuing to pass `modelConfig.provider=mock` explicitly.

The fake fidelity server will accept only the expected local POST request and return a complete OpenAI-compatible chat-completion payload containing all required fidelity checks in an `unknown` state. This preserves the verifier's existing `manual_review_required` assertions without invoking APIMart or any external Provider.

Both the FRAME child and fake fidelity server will be closed in `finally` blocks. Temporary PostgreSQL and storage cleanup remains unchanged.

## Safety Boundaries

- No production runtime validation is relaxed.
- No real APIMart API key, Provider URL, or model call is used.
- The fake server binds only to `127.0.0.1` on an ephemeral port.
- Image-generation requests remain explicitly bound to the mock provider.
- The verifier will count fake fidelity calls and assert that at least one completed mock image was checked through the loopback server.
- A malformed method, path, or request body receives a local error response rather than being forwarded.

## Verification

The RED condition is the current `verify:http` startup failure:

```text
AI_PROVIDER=apimart is required when identity_creative_v1 is enabled
APIMART_IMAGE_SIZE_PARAMETER must equal aspect_ratio when identity_creative_v1 is enabled
```

After implementation:

1. `npm.cmd run verify:http` must pass with the repository `.env` loaded.
2. `npm.cmd run verify:prompt-visual-provider` must pass both with and without the repository `.env`.
3. `npm.cmd run encoding:check` and `git diff --check` must pass.
4. The full `npm.cmd run verify` suite must exit zero from the isolated merged-result worktree.

## Integration

The test-only repair and its error-catalog entry will be committed on `codex/apimart-merge-test-isolation`, fast-forwarded into local `main`, and verified at the exact resulting commit. Once green, the temporary worktree and the two now-merged branches will be removed according to the approved local-merge workflow. Existing unstaged and untracked files in the main workspace remain untouched.
