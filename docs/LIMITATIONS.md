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
- An evaluation corpus and any measured accuracy figure.
- Billing. `/pricing` states a hypothesis and collects pilot interest only.

## Known rough edges

- The planner's ten-week window starts at the Monday of "today"; tasks outside it are listed below the calendar, not scrollable into view.
- "Compared with the plan first built for ..." never resets: the baseline is the date the plan started from.
- A full-page Playwright capture restarts the landing entrance animation, so full-page evidence is taken with reduced motion.
- At 320 px wide or 200% zoom the first agenda item is only partly visible before scrolling.
- Lighthouse numbers are lab figures from one machine, not field data.
- Pilot interest is capped globally (200 a day), not per sender, because no client identifier is stored.

## Not verified

Screen readers, real phones, Firefox, printing on paper, behavior under the Workers free CPU limit, D1 remote migrations.
