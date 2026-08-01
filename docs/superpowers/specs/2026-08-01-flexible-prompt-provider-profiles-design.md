# Flexible Prompt Provider Profiles Design

## Goal

Allow each active prompt-model role to select its own OpenAI Chat Completions-compatible provider and model. APIMart, Alibaba Cloud Model Studio, and future compatible providers must be configurable without changing application code. No real API keys are stored in the repository.

## Scope

The active prompt roles are:

- `visual_analyzer`: analyzes product and style-reference images into structured visual observations.
- `creative_planner`: produces structured creative plans and generation prompts from approved product facts.
- `copy_agent`: produces short English copy candidates from approved claims.

`patch_agent` and `evaluator` are not called by the current runtime. Their unused role registrations and example environment variables will be removed. Adding either capability later requires a separate design tied to an actual runtime workflow.

This change covers providers that implement the OpenAI Chat Completions-compatible request and response contract already used by the project. A future provider with an incompatible protocol requires a separate adapter.

## Configuration Model

Role configuration selects a provider profile and a model:

```env
VISUAL_ANALYZER_PROVIDER=
VISUAL_ANALYZER_MODEL=

CREATIVE_PLANNER_PROVIDER=
CREATIVE_PLANNER_MODEL=

COPY_AGENT_PROVIDER=
COPY_AGENT_MODEL=
```

Provider profiles hold shared connection settings:

```env
PROMPT_PROVIDER_APIMART_BASE_URL=
PROMPT_PROVIDER_APIMART_API_KEY=
PROMPT_PROVIDER_APIMART_PATH=/chat/completions
PROMPT_PROVIDER_APIMART_PROXY_URL=

PROMPT_PROVIDER_QWEN_BASE_URL=
PROMPT_PROVIDER_QWEN_API_KEY=
PROMPT_PROVIDER_QWEN_PATH=/chat/completions
PROMPT_PROVIDER_QWEN_PROXY_URL=
```

Provider identifiers are normalized to lowercase for runtime identity and uppercase for environment-variable lookup. For example, `qwen` resolves `PROMPT_PROVIDER_QWEN_*`. Identifiers must contain only ASCII letters, digits, underscores, or hyphens. Hyphens are converted to underscores when constructing the environment prefix.

`mock` remains a reserved provider identifier. A role configured with `mock` uses its existing deterministic mock implementation and does not require a model, URL, key, path, or proxy.

An empty role provider is not interpreted as `mock`. It leaves that prompt role unconfigured until the user supplies a value.

There is no fallback to the removed global `PROMPT_AGENT_PROVIDER`, `PROMPT_AGENT_BASE_URL`, `PROMPT_AGENT_API_KEY`, `PROMPT_AGENT_PATH`, or `PROMPT_AGENT_PROXY_URL` variables. Timeouts, token limits, retry settings, and other provider-independent prompt execution settings remain global.

## Runtime Resolution

`promptModelRoles` remains the single configuration boundary. For a requested role it will:

1. Read `<ROLE>_PROVIDER` and `<ROLE>_MODEL`.
2. Return the existing mock configuration when the provider is `mock`.
3. Validate the provider identifier.
4. Resolve `PROMPT_PROVIDER_<PROVIDER>_BASE_URL`, `API_KEY`, `PATH`, and `PROXY_URL`.
5. Default an omitted compatible-provider path to `/chat/completions`.
6. Report the exact missing environment-variable names when the role or profile is incomplete.

All real providers use one renamed OpenAI-compatible transport. The current APIMart-specific filenames and local variable names will be renamed where they represent this generic transport. Request bodies, JSON contract repair, batching, retry behavior, and prompt policies remain unchanged.

Provider identity in execution metadata, errors, diagnostics, and live verification comes from the resolved role configuration. It must never be hard-coded as `apimart`.

## Routing

The three public prompt-agent entry points keep their current behavior:

- A `mock` role routes to the existing mock implementation.
- Any configured non-mock role routes to the OpenAI-compatible implementation with its resolved profile.
- A missing or invalid role/profile fails explicitly and never falls back to another provider.

The image-generation provider configuration is outside this change. `AI_PROVIDER`, `APIMART_API_KEY`, `APIMART_BASE_URL`, and `APIMART_IMAGE_MODEL` continue to control image generation only.

## Validation and Errors

Startup validation will no longer use a fixed prompt-provider allowlist. It validates the syntax of configured role providers without forcing optional prompt features to be configured. Role readiness remains module-local: invoking an empty or incomplete role fails at that module boundary with a configuration error.

Configuration failures must identify the role and exact missing or invalid keys without exposing secret values. Provider HTTP and transport failures retain the existing status classification while reporting the resolved provider identifier and model.

## Compatibility

This is an intentional configuration break. Existing deployments must replace the five removed global prompt-provider variables with role selections and provider profiles before using a real prompt provider. Mock-based local and automated flows will explicitly configure the active roles as `mock` where required.

No compatibility fallback will be added.

## Verification

Automated verification will cover:

- different active roles resolving APIMart and Qwen profiles in the same process;
- a previously unknown but valid compatible-provider identifier resolving without a code change;
- `mock` roles requiring no provider profile;
- precise failures for missing role provider, role model, provider base URL, and provider API key;
- invalid provider identifiers;
- runtime metadata and errors retaining the resolved provider identity;
- removal of the unused `patch_agent` and `evaluator` registrations;
- existing creative planning, visual analysis, copy generation, schema repair, and provider contract behavior.

A billed live smoke test is not run without an API key and explicit authorization. The repository will provide blank example fields for the user to fill later.
