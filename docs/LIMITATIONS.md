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

- Self-serve accounts. A pilot workspace is created by an operator and signed in to with an invite code (see "Pilot workspaces" below).
- Any connection to Grants.gov or another funding source. The importer seam exists; no fetcher does.
- File uploads and stored attachments. A checklist item points at an evidence record's text, not a file.
- Editing an evidence record (a pilot can add and delete them; the sample cannot), editing funders or people, changing capacity hours.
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

## A "met" row can rest on a sentence that needs reading

- "Met" needs two things from code: a verified quote, and an evidence record that exists and that the model named. Code does not judge whether the record really shows what the sentence asks. Read the sentence and the record before relying on a "met".
- **The rule for sentences that limit or exclude.** When a verified quote contains one of these words or phrases, the condition is marked "This sentence limits or excludes": only, solely, exclusively, may not, must not, shall not, cannot, not eligible or ineligible, except, unless, excluded, prohibited, limited to or restricted to, no more than, other than. If the review read such a condition as met, it is shown as Unknown, not Met, until a named person presses "Confirm met" or "It excludes us". "Confirm met" still requires a cited evidence record. The confirmation is logged and is dropped when the review is run again.
- **False alarms of that rule, kept on purpose.** "Not only X but also Y"; "only one application per organization"; an "unless" or "except" clause about something other than the applicant; limits on what funds may be used for. Each costs one confirmation.
- **What the rule misses.** A restriction written without any of those words ("applicants located outside the county should apply to the regional fund"); a restriction in a different sentence from the one quoted; a plain sentence whose evidence does not actually support it. The word list is English only.
- The held-out evaluation found one false "met" of this kind in 17 on the model now in use. The case was still blocked by another rule. The rule above was written without looking at that case, so it is not known whether it would have caught it.

## Deferred, on record

- **Finding 7a: a match rule extracted as a condition counts toward the eligibility state.** `eligibility()` counts every condition kind, so a notice whose only open item is "match: unknown" reads "unresolved" instead of "clear". It never opens the pursue gate wrongly (only a "not met" blocks, and an unknown never unblocks), so it errs toward asking. Changing it alters what "clear" means and the evaluation's gold labels accept both states; it is left for a decision by the owner.
- **Finding 7b:** a sentence that appears twice inside one section cannot be verified. It is shown as unverified with the reason.

## Pilot workspaces

- One owner per workspace, created by an operator with a script. No sign-up, no password reset, no second member, no way to change the owner's name or weekly hours in the app.
- A notice comes in as pasted text only, up to 60,000 characters, cut into sections at blank lines. No PDF or file upload, no fetch from a funder's site. A pasted notice cannot be amended to a new version or deleted in the app.
- Evidence records are a title and a sentence or two that you type. The review reads that text; it cannot open a document, so it cannot tell whether what you typed is true.
- The plan for a pasted notice starts from ten generic tasks, all assigned to the owner. The planner shows ten weeks from the current Monday: a deadline further out is listed under "outside these ten weeks", and the deadline control cannot move a date beyond that window.
- A live review is awaited inside the request that starts it, so the page waits (6 to 13 seconds on the evaluation runs) and gets a finished job back: a result, or a failure with a next action. The call times out at 60 seconds and the job at 90. If the worker is stopped mid-run anyway, the job is closed as "stalled" the next time it is read, 150 seconds after its last update, and any reservation it left is held as unknown. This path is tested with a replaced SDK, not observed on the deployed site.
- A live review is one paid call each time it is run, including re-runs. Nothing warns before the second run of the same notice.

## Known rough edges

- The planner's ten-week window starts at the Monday of "today"; tasks outside it are listed below the calendar, not scrollable into view.
- "Compared with the plan first built for ..." never resets: the baseline is the date the plan started from.
- A full-page Playwright capture restarts the landing entrance animation, so full-page evidence is taken with reduced motion.
- At 320 px wide or 200% zoom the first agenda item is only partly visible before scrolling.
- Lighthouse numbers are lab figures from one machine, not field data.
- Pilot interest is capped globally (200 a day), not per sender, because no client identifier is stored.

## Not verified

Screen readers, real phones, Firefox, printing on paper, behavior under the Workers free CPU limit, D1 remote migrations.
