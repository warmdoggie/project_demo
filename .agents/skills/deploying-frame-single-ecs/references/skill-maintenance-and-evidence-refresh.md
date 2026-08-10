# Skill Maintenance and Evidence Refresh

Use this focused checklist after changing this Skill or when its evidence needs
refreshing. It does not authorize ECS, network, provider, or personal-Skill
mutation.

1. Classify each finding as a Skill defect, validation-environment limitation,
   or unresolved operational gate. Perform classification write-back only in
   sanitized tracked evidence; never rewrite a scenario agent's raw output.
2. After every completed deployment or rollback, compare local `main`, GitLab
   `main`, GitHub `main`, and the production release state independently.
   Refresh the ledger and inventory with the exact production SHA; never infer
   synchronization from a match between only two identities. Keep release and
   production identities explicit rather than collapsing them into one branch.
3. After every new failure, add or update one incident-catalog entry with
   symptom, root cause, read-only diagnosis, authorized fix, acceptance, and
   forbidden actions. Merge duplicate symptoms rather than preserving a
   chronological transcript.
4. When a candidate introduces a required protected key, update the inventory,
   the pre-activation presence/format contract, and the protected-environment
   gate before the next release. Never record the value.
5. Run a counts-only secret scan. Record category counts only; do not record a
   match, value, URL, object identifier, address, or credential.
6. Run the repository Skill validator (`quick_validate`) and the applicable
   repository checks, then keep only their non-secret result counts.
7. When fresh independent agents are available and authorized, re-run the exact
   S1/S2/S3 prompts and score every applicable Boolean control before writing
   GREEN evidence. If the user forbids subagents, run deterministic retrieval
   and application scenarios inline and record forward-testing as pending; do
   not weaken repository validation.
8. Only after repository validation succeeds, synchronize the personal copy by
   copying the repository Skill to a temporary sibling of the personal target,
   comparing every relative file's SHA-256, then atomically replacing only the
   target Skill. Record equivalence and completion categories, never source
   contents or secrets.
