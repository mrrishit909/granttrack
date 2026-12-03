# GrantTrack: case study (draft)

**Live URL:** https://granttrack.mrrishit909.workers.dev. **Live model:** claude-sonnet-5-5, about $0.019 to $0.030 per eligibility review. **Repository:** https://github.com/mrrishit909/granttrack

Everything below describes a deployed showcase running on fictional data. There are no customers, no revenue and no usage figures.

## The buyer decision

A development director at a small nonprofit, with one colleague and limited matching funds, has a funding notice in front of her. Before anyone spends a week drafting, she has to answer one question: pursue or pass.

Three things usually go wrong at that point, and the product is built around them:

1. **A disqualifier gets argued away.** The grant looks like a perfect fit, so a rule the organization does not meet is treated as negotiable. Here each rule sits beside the evidence on file, and a rule that is not met removes the "pursue" option. Strategic fit and staff readiness are recorded separately and cannot outvote it.
2. **The match is misread.** "A 20% match is required" on an $80,000 grant is $20,000 if it means 20% of total project cost and $16,000 if it means 20% of the grant. The product shows both and keeps the status at "pending clarification" until a person records the funder's answer and where it came from.
3. **The deadline moves and nobody knows what that did to the plan.** Tasks are stored as days before the deadline. When the sample's amendment moves the deadline a week earlier, the planner says: 29 tasks moved, 4 fixed dates stayed, 5 are now in the past, 8 sit in weeks where someone is over capacity.

## One technical tradeoff: the model proposes, code decides

The eligibility review is the only step that uses a language model, and it was given as little authority as possible.

- It returns conditions with a verbatim quote, one evidence ID and a proposed assessment. Its output schema has no field for money or dates.
- Code checks each quote character by character (after documented normalization) against the stored guidance. A quote that is not there is stored as unverified, its verdict becomes "unknown", and it is never highlighted. The recorded sample includes such a quote on purpose.
- "Met" also needs an evidence record that actually exists in the workspace.
- The gate that allows "pursue" is a function whose signature has no parameter for a fit score.

**What this costs.** Native citations could not be combined with structured output (the platform returned an error for that combination when the coordinator checked on 2026-11-29), so the design asks for quotes and verifies them itself. Exact matching is strict: a correct quote that the model tidied up, or one that appears twice in a section, is marked unverified and a person has to read it. That trades some false alarms for never showing an unsupported rule as settled. How often it happens on real guidance is not known: no evaluation has been run.

A second, smaller tradeoff: a deadline is a calendar date string everywhere, enforced by CHECK constraints, so a date-only deadline cannot pick up a time. The price is that a funder's published time of day is shown as text and is not in the calendar export.

## Measured results

Only what was observed on this build, on one laptop.

| What | Result | How |
|---|---|---|
| Unit and API tests | 67 passing | `npm test` |
| Browser tests | 34 passing, 4 skipped (screenshot spec is Chromium only), on Chromium and WebKit | `npm run e2e` |
| Acceptance cases | 3 of 3, each at rule, API and browser level | see `docs/TESTING.md` |
| Automated accessibility | No WCAG A or AA violations on 15 scanned states | axe-core in Playwright |
| Lighthouse, mobile, lab and emulated | Performance 100, accessibility 100, LCP 0.8 s, CLS 0 (accessibility was 98 before a heading-order fix) | `evidence/lighthouse.md` |
| Reflow | No horizontal overflow at 320 px and at 200% zoom on the two main screens | `evidence/lighthouse.md` |
| Common queries at 42,000 local rows | Medians of 11 to 34 microseconds, all index searches | `evidence/scale.md` |
| Held-out evaluation, 8 synthetic cases, Sonnet 5.5 | Every row met except one: 1 false "met" in 17 conditions (threshold 0); 0 critical failures; 24 of 24 conditions found; median 7.7 s, $0.023 per review | `five-builds` evaluation records |
| Live pilot journey on the deployed site | profile, evidence, pasted notice, live review, a restricting sentence held for a person, pursue decision by name, 10-task plan, ICS (11 events) and CSV (6 materials) | 2026-12-03 |
| Model spend, all development, evaluation and live runs | $0.86 | production ledger, cap $35 |

Not measured: real-device behavior, screen readers, anything about real users. The rule that holds restricting sentences for a person was added after the held-out run and has not been evaluated on unseen cases.

## What is fixture and what is real

The notices, the organization and the "model output" are fixtures. The quote check, the gate, the arithmetic, the planner, the exports, role checks, version checks, the audit log and the spend ledger are real code with tests. `docs/LIMITATIONS.md` lists what is missing.

## Try it

`npm install && npm run preview`, then open http://localhost:8791. A two-minute version with no setup is `walkthrough/standalone.html`. The export the demo produces is in `examples/`.
