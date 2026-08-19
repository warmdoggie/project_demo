# HTTP Verifier Split-Environment Design

## Context

The merged `main` tree enables `identity_creative_v1` inside `server/scripts/verifyHttpApi.js` while configuring the child FRAME server with `AI_PROVIDER=mock` and `FIDELITY_PROVIDER=mock`. The current runtime contract correctly requires an enabled identity pipeline to use APIMart and rejects APIMart plus mock fidelity. As a result, the child server exits before the HTTP verifier can run.

The first proposed repair configured the child with APIMart and added a loopback fidelity fake. RED/GREEN execution disproved one of its assumptions: `server/providers/generationProvider.js` intentionally resolves `process.env.AI_PROVIDER` before a Job's `modelConfig.provider`. Consequently, the valid APIMart startup configuration also routes the verifier's legacy mock Jobs into APIMart request preparation. The repair must therefore separate the incompatible runtime configurations rather than trying to combine them in one process.

The final repair must keep both runtime and Provider-precedence gates unchanged, preserve offline and non-billable verification, and avoid touching unrelated production code.

## Design

`verifyHttpApi.js` will run two FRAME child environments sequentially. Each environment owns a separate temporary PostgreSQL database, storage directory, port, child process, and cleanup boundary.

### Identity phase

The identity child will receive a valid development identity configuration:

- `AI_PROVIDER=apimart` with dummy credentials and a verified Nano Banana Pro image model;
- the canonical APIMart generation path, size parameter, and reference-image parameter;
- all prompt roles configured as `mock`;
- `FIDELITY_VERIFICATION_ENABLED=false` and `FIDELITY_PROVIDER=mock`;
- `APIMART_BASE_URL=http://127.0.0.1:9/v1`, so an accidental Provider call remains loopback-only and fails immediately.

This phase will perform only the identity-specific HTTP flow already covered by the verifier: authenticate, create the Task and its two role-bound assets, create/analyze/review/plan the identity Plan, prove generation is blocked before confirmation, revise direction, reload, and replan. It will assert that the Task has zero image-generation Jobs before the child shuts down. No confirmed identity generation request is allowed.

### Legacy phase

The legacy child will retain the verifier's established offline configuration:

- `AI_PROVIDER=mock`;
- `PROMPT_PIPELINE_DEFAULT=legacy_v5`;
- `PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false`;
- `FIDELITY_VERIFICATION_ENABLED=true` and `FIDELITY_PROVIDER=mock`;
- all prompt roles configured as `mock`.

All non-identity HTTP assertions, including mock image generation, fidelity reports, revision generation, adoption, and workspace progress, will run only in this phase. The identity-specific block will no longer execute inside the legacy child.

The two phases will reuse small verifier-local lifecycle helpers for child startup, health readiness, termination, database cleanup, and storage cleanup. Cleanup remains in `finally` blocks, and a failed identity phase prevents the legacy phase from starting.

## Safety Boundaries

- No production runtime validation is relaxed.
- No production Provider selection or precedence is changed.
- No real APIMart API key, Provider URL, image request, or fidelity request is used.
- The identity APIMart URL is an unreachable loopback endpoint, never an external hostname.
- The identity phase must finish with zero image-generation Jobs.
- The legacy phase keeps both image generation and fidelity verification on their existing mock providers.
- Each child uses a distinct temporary database and storage directory, and every child/resource is cleaned up even on failure.

## Verification

The RED condition is the current `verify:http` startup failure:

```text
AI_PROVIDER=apimart is required when identity_creative_v1 is enabled
APIMART_IMAGE_SIZE_PARAMETER must equal aspect_ratio when identity_creative_v1 is enabled
```

After implementation:

1. `npm.cmd run verify:http` must pass with the repository `.env` loaded and report successful identity and legacy phases.
2. `npm.cmd run verify:prompt-visual-provider` must pass both with and without the repository `.env`.
3. `npm.cmd run encoding:check` and `git diff --check` must pass.
4. The full `npm.cmd run verify` suite must exit zero from the isolated merged-result worktree.

## Integration

The obsolete uncommitted loopback-fidelity attempt will be replaced by the split-environment verifier. The test-only repair and its error-catalog entry will be committed on `codex/apimart-merge-test-isolation`, fast-forwarded into local `main`, and verified at the exact resulting commit. Once green, the temporary worktree and the two now-merged branches will be removed according to the approved local-merge workflow. Existing unstaged and untracked files in the main workspace remain untouched.
