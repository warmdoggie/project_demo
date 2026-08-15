# Task 4 implementer report

## Scope

Added the integrated acceptance verifier and `verify:direct-visual-analysis-all` aggregate. The verifier exercises the real authenticated HTTP router, direct-analysis service, image-content conversion, OpenAI-compatible adapter, and report schema while injecting the only outbound transport. No Task 1–3 production file needed an integration fix. `tmp/` was preserved.

## RED evidence

- Before the verifier existed, `node server/scripts/verifyDirectVisualAnalysisAcceptance.js` failed with `MODULE_NOT_FOUND`.
- The first complete verifier run failed with `503 !== 200`: fixtures carrying `objectKey` correctly selected private object storage. Removing only those fixture keys made the fixtures storage-independent; production code was unchanged.
- Before aggregate registration, `npm.cmd run verify:direct-visual-analysis-all` failed with `Missing script: "verify:direct-visual-analysis-all"`.

## GREEN evidence

- `npm.cmd run verify:direct-visual-analysis-all` passed: domain 22 cases, HTTP 10 cases, UI 9 sections with explicit-confirmation retry, acceptance 12 cases. Acceptance output recorded one injected fake transport call, two ordered provider image blocks, two report image mappings, zero live-provider calls, and zero generation calls.
- `npm.cmd run verify:visual-research` passed all advanced visual-research regression scripts; its HTTP verifier recorded zero fake generation calls.
- `npm.cmd run verify:visual-annotation-ui` passed with 15 domains and the balanced two-column layout.
- `npm.cmd run encoding:check` passed.
- `npm.cmd run verify:visual-annotation-http` did not enter its cases: `server/index.js` unconditionally initializes the PostgreSQL session pool, and this environment has no `DATABASE_URL`. The verifier sets `STORAGE_DRIVER=sqlite`, but session startup still fails with `DATABASE_URL is required when STORAGE_DRIVER=postgres`. This is pre-existing outside Task 1–3; per scope, neither the PostgreSQL baseline nor the strict annotation verifier/server session architecture was changed, and `verify:postgres` was not run.

## Browser acceptance

Browser: Codex in-app browser against `http://127.0.0.1:4177/`, serving the production frontend with local fake API endpoints and an injected fake analyzer identity. The harness state ended at `liveProviderCalls: 0` and `generationCalls: 0`.

- Desktop viewport: 1440×900. Default navigation opened the simplified direct-analysis page. Selecting two saved assets, moving image 2 left, removing image 1, and uploading a replacement all updated visible order correctly.
- Confirmation displayed provider `injected-fake`, model `fake-vision-qa`, 2 images, 1 model call, and maximum cost ¥2.50. Cancel left `analyzeCalls` at 0.
- Fake success rendered all nine Chinese report headings and both ordered per-image notes.
- Fake failure preserved both thumbnails and question `触发失败并保留输入`. Retry increased quotes from 3 to 4 while analyses stayed at 2, displayed confirmation again, and only the next explicit confirmation increased analyses to 3.
- Mobile viewport: 390×844. The page resolved to one 323px column with three 323px panels and document scroll width 375px, so there was no horizontal overflow. The report remained readable and exposed all nine headings.
- Screenshots: `browser-evidence/desktop-success.png`, `desktop-failure.png`, `desktop-retry-confirmation.png`, `mobile-success-viewport.png`, `mobile-success-fullpage.png`, and `mobile-report-viewport.png`. Harness and upload fixture also remain only in ignored `browser-evidence` scratch.

## Self-review

The committed verifier asserts behavior at the real application boundaries, derives expected ordered image payloads independently, rejects private owner/asset/storage/credential/ontology identifiers from the provider body, and verifies the authorization header only contains the inert test credential. The diff adds no persistence, jobs, generation actions, provider fallback, annotation state, or extra analyzer call.
