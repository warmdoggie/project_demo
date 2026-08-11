# Creative IR Claim Reference Recovery Design

## Problem

The creative planner receives two overlapping claim identifier namespaces:

- Fact Registry selling-point facts such as `claim_001`.
- Claim Registry records such as `claim_1786416371511_d840d17f65fc`.

It also receives pending Claim Registry records alongside verified and approved records. The model can therefore place a fact ID, unknown ID, or pending claim ID in `copy.claimRefs`. Strict Creative IR validation correctly rejects that output, but the contract runner currently treats this semantic error as non-repairable and returns HTTP 400 immediately.

## Goal

Prevent ambiguous or unverified claim references from reaching normal planner output, repair a single invalid provider response when possible, and preserve strict validation if the provider cannot comply.

## Scope

This change covers the Creative IR planner boundary and its provider-contract tests. It does not rename persisted IDs, migrate historical plans, approve pending claims, or weaken compiler and validator claim checks.

## Design

### Planner claim allowlist

Before building the provider payload, derive `allowedClaims` from `input.claimRegistry` by retaining only records whose status is `verified` or `approved`. Send only these records as `claimRegistry` and send their exact IDs separately as `allowedClaimIds`.

The output contract remains structurally unchanged. Its example continues to use an empty `claimRefs` array so the model is never encouraged to invent an ID.

### Planner policy

Add an explicit policy stating that every `copy.claimRefs` entry must exactly copy an ID from `allowedClaimIds`. The policy must also state that Fact Registry IDs, including IDs shaped like `claim_001`, are not Claim Registry IDs and must never be placed in `claimRefs` unless the exact value also appears in `allowedClaimIds`.

### Semantic repair

When Creative IR validation detects unknown or unverified claim references, include structured issue metadata identifying `copy.claimRefs` and mark the error as repairable. The existing contract runner will then make its single configured repair attempt.

The repair prompt must handle this claim-reference issue specifically: replace or remove only invalid `claimRefs`, use only `allowedClaimIds`, and leave all unrelated creative fields unchanged. It must not reinterpret a fact ID by value or silently approve a pending claim.

If the repaired response is still invalid, strict validation returns the existing `VALIDATION_ERROR`. This preserves the security boundary and avoids silently compiling a different selling point.

## Data Flow

1. The reviewed prompt plan supplies the complete Claim Registry.
2. The planner boundary filters it to verified and approved claims.
3. The provider receives the filtered registry plus `allowedClaimIds`.
4. The provider returns Creative IR.
5. The validator accepts exact allowed references or emits a structured, repairable claim-reference error.
6. The contract runner requests one narrow repair when needed.
7. The validator checks the repaired response again before compilation.

## Error Handling

- Pending, unknown, and Fact Registry claim-shaped IDs remain invalid in `copy.claimRefs`.
- No invalid reference is silently mapped to another claim.
- No pending claim is promoted or exposed as allowed.
- A failed repair retains the existing HTTP 400 and execution diagnostics.
- Empty `claimRefs` remains valid for slots that do not select an approved claim.

## Tests

Provider-contract regression tests will verify:

1. Pending claims are absent from the provider payload and `allowedClaimIds` contains only verified or approved IDs.
2. The system policy distinguishes `factRefs` from `claimRefs` and requires exact allowlist copying.
3. A provider response containing `claim_001` or a pending claim ID triggers one repair request.
4. A repaired response using an allowed claim ID succeeds and preserves unrelated Creative IR fields.
5. A second invalid response still fails with `VALIDATION_ERROR`.
6. Existing valid approved-claim planning continues to pass.

Run the focused prompt-agent provider verification first, followed by the prompt optimization and prompt compiler verification suites.

## Compatibility

The Creative IR response schema and persisted plan schema do not change. Historical records remain readable. Filtering occurs only in the outbound planner payload; compilation and final validation continue to receive the complete reviewed Claim Registry.
