# Task 2 report

## Status

Completed. Updated only `PROJECT_BEGINNER_TUTORIAL.md` in the tutorial content.

## What was added

- Beginner mental model contrasting LeetCode's single-process flow with FRAME's browser/Node.js/HTTP/SQLite/Provider flow.
- Plain-language definitions for frontend, backend, request, response, route, service, repository, Provider, state, and log.
- Explicit `mock`-only safety guidance and a prohibition on exposing `.env` contents.
- Chapter 0 symptom-classification exercise for a click that produces no visible page change.
- Chapter 1 runtime map, request-flow diagram, and login/database/Provider failure exercise.
- Chapter 2 exact startup and health-check commands plus Elements, Console, Sources, and Network guidance.
- Goal, file anchors, observable steps, exercise, troubleshooting, and completion checks for Chapters 0–2.

## Validation

- `rg -n 'LeetCode|浏览器.*HTTP.*Express|npm run dev|localhost:3000/api/health|Console|Network|Sources' PROJECT_BEGINNER_TUTORIAL.md` — passed; all required anchors found.
- `npm run encoding:check` — passed (`Encoding check passed.`).

## Concerns

- Chapters 3–9 and appendices remain the existing skeleton for later tasks. Appendix A was not expanded, as requested.
