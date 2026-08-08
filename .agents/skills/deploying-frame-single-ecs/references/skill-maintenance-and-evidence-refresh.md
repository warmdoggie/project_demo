# Skill Maintenance and Evidence Refresh

Use this focused checklist after changing this Skill or when its evidence needs
refreshing. It does not authorize ECS, network, provider, or personal-Skill
mutation.

1. Classify each finding as a Skill defect, validation-environment limitation,
   or unresolved operational gate. Perform classification write-back only in
   sanitized tracked evidence; never rewrite a scenario agent's raw output.
2. Run a counts-only secret scan. Record category counts only; do not record a
   match, value, URL, object identifier, address, or credential.
3. Run the repository Skill validator (`quick_validate`) and the applicable
   repository checks, then keep only their non-secret result counts.
4. Re-run the exact S1/S2/S3 prompts with fresh independent agents. Score every
   applicable Boolean control from those fresh outputs before writing GREEN
   evidence. Obtain an independent review of the routing, gates, mutation
   boundaries, secret rules, and incident guidance.
5. Only after repository validation succeeds, synchronize the personal copy by
   copying the repository Skill to a temporary sibling of the personal target,
   comparing every relative file's SHA-256, then atomically replacing only the
   target Skill. Record equivalence and completion categories, never source
   contents or secrets.
