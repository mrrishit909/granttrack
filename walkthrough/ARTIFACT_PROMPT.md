# Prompt to recreate the GrantTrack walkthrough as a Claude.ai Artifact

Paste the prompt below into Claude.ai. Attach `walkthrough/standalone.html` if you want the exact sample data; the prompt also works without it. The native Artifact has not been created yet: this file and `standalone.html` are what exists.

---

Build a single self-contained HTML artifact (inline CSS and JavaScript, no external requests, no storage) called "What moves when the funder moves the deadline".

Scenario, all fictional and labeled as such: Lanternworks, a two-person youth arts nonprofit, is weighing an $80,000 grant from the Riverbend Community Foundation. Published deadline Friday 22 January 2027, date only with no time. The sample "today" is Wednesday 9 December 2026.

Part 1, move the deadline.
- Keep about 30 workback tasks as data. Each is either an offset (days before the deadline; a negative number means after it) or a fixed date. Four are fixed: a board meeting on 15 Dec 2026, an install on 8 Jan 2027, a funder webinar on 12 Jan 2027 marked tentative, payroll on 19 Jan 2027. Each task has hours and an owner: Ngozi Okafor-Bell (10 hours a week), Mateus Villanueva-Reyes (6 hours a week), or nobody. Both have reduced hours in the week of 21 Dec and zero in the week of 28 Dec.
- Five buttons: 7 days earlier, 1 day earlier, 1 day later, 7 days later, back to published date. Clamp to 10 Dec 2026 through 12 Feb 2027.
- On every change recompute each offset task as deadline minus offset. Fixed dates never move.
- Show four counts: moved, fixed and stayed, in the past (before today), in an over-capacity week (the owner's hours that Monday-to-Sunday week exceed their capacity).
- Announce one sentence in an `aria-live="polite"` region, for example: "Deadline moved 7 days earlier to Fri 15 Jan 2027, Tentative until confirmed. 29 tasks moved, 4 fixed dates stayed. 5 tasks in the past, 8 in an over-capacity week."
- Below, a chronological agenda grouped by week. Each row: date, title, owner, the word Confirmed or Tentative, hours, and flags in words. A moved task says "Moved 7 days earlier, from Wed 16 Dec" in words, not only struck through.
- Status is never colour alone: Confirmed is a solid 2px border plus the word; Tentative is a dashed 2px border plus the word. The deadline is Confirmed only when it equals the published date.
- Dates are calendar days. Never display or compute a time of day.

Part 2, read the match rule both ways.
- The guidance says "A 20% match is required." and does not name the basis.
- Three radio buttons: nothing yet, 20% of total project cost, 20% of the grant amount.
- Arithmetic in integer cents, rounding a fraction of a cent up. Percent of total project cost: match = grant x p / (1 - p), so $20,000 on a $100,000 project. Percent of the grant: match = grant x p, so $16,000 on a $96,000 project.
- With "nothing yet" show both readings with dashed borders and the words "Pending clarification"; with a basis chosen show one reading with a solid border.

Style: cream paper `#FBF8F1`, indigo text `#1F1B4D`, marigold `#E9A100` only behind the deadline, brick `#A3271F` only for flags and always with words. A serif for headings, a plain sans for text. One column, readable at 360 px wide, 44 px touch targets, visible 3 px focus outline, every control reachable by keyboard, no animation under `prefers-reduced-motion`.

Do not add customers, logos, testimonials or performance numbers.
