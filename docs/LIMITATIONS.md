# Limitations

Stated plainly, as of this commit.

## Fixture only

- Every notice, organization, person, figure and guidance sentence is invented.
- Eligibility reviews are replayed recordings that were written by hand in the model's output format. They are not model output and say nothing about how well a model does this task.
- "Today" in the demo is fixed at Wed 9 Dec 2026 so the dated sample stays coherent.
- The synthetic source's sync time comes from the snapshot, not the clock.

## Written but never run

- The live Claude call. `worker/meter.ts` and the live branch of `runJob` are type-checked and tested with replaced clients. No request has been sent to the provider. Model IDs and prices in `meter.ts` were recorded on 2026-11-29 and have not been confirmed against a real account.
- `scripts/deploy.sh`. Syntax-checked only.
- The CI workflow has run on GitHub (reported green by the coordinator); it was not observed by this build.
- Installing the repository as a Claude Code plugin has not been tried in a clean profile.

## Missing

- Sign-in for real users. Only disposable demo workspaces exist; a "pilot" workspace can be created only by hand in the database.
- Any connection to Grants.gov or another funding source. The importer seam exists; no fetcher does.
- File uploads and stored attachments. A checklist item points at an evidence record's text, not a file.
- Adding or editing evidence records, funders or people; changing capacity hours; more than one plan per workspace on the Season screen (it shows Riverbend).
- Deadlines with a published time: the columns exist and are shown if present, but the ICS export writes an all-day event for them.
- Reminders are derived and shown, and exported as calendar alarms. Nothing sends an email or a notification.
- Share links, data export for a whole workspace, a self-service delete button.
- Held-out evaluation results. A development run of 12 synthetic cases has been scored by an independent evaluator; it is too small to give rates.
- Billing. `/pricing` states a hypothesis and collects pilot interest only.

## What a verified quote does and does not show

- "Verified" means the quoted sentence is in the stored guidance, in the section named, exactly once. It does not mean the sentence supports the verdict, the match reading or the document requirement shown beside it. A model can quote a real sentence that merely mentions the topic, or one that tells a reader what to report, and it will verify. The screen says this next to every review, and the reviewer has to read each quote.
- The same holds for "not met": it needs a real evidence record or a profile field with a value, but code cannot tell whether that record actually contradicts the rule.
- "On file" for a required document means the model named a supplied evidence record as that document and the requirement's quote verified. Code does not open the record to check it is the right document or that it is current.
- "Superseded" and the role of a date (application deadline or something else) come from the model. Code only checks consistency: a superseded date needs a current one of the same role, and two current application deadlines on different days are shown as conflicting. A model that marks nothing as superseded produces a conflict for a person to resolve, not a wrong date.
- A numeric date is read only when one reading is possible or the notice states its format in words. Notices that use `03/04/2027` without saying which way round will need a person every time.
- Dates the model writes in its own words are removed when they are not in the source. Dates without a year, or written as words ("the end of next June"), are not caught.

## Known rough edges

- The planner's ten-week window starts at the Monday of "today"; tasks outside it are listed below the calendar, not scrollable into view.
- "Compared with the plan first built for ..." never resets: the baseline is the date the plan started from.
- A full-page Playwright capture restarts the landing entrance animation, so full-page evidence is taken with reduced motion.
- At 320 px wide or 200% zoom the first agenda item is only partly visible before scrolling.
- Lighthouse numbers are lab figures from one machine, not field data.
- Pilot interest is capped globally (200 a day), not per sender, because no client identifier is stored.

## Not verified

Screen readers, real phones, Firefox, printing on paper, behavior under the Workers free CPU limit, D1 remote migrations.
