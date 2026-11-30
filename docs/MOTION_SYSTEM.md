# Motion system

Motion is used in three places, each to explain a change of state. Everything else is still.

| Where | What moves | Why | Timing |
|---|---|---|---|
| Season, after the deadline changes | Every task chip that moved, and the deadline flag in the funding-window row, slides 28px in from the side it came from and fades from 20% | Shows which tasks moved and in which direction; fixed dates do not animate, so they read as having stayed | 280ms ease-out, once per move (`.arrive`) |
| Overview, on first load | Calendar chips settle in workback order, nearest the deadline first; the funding-window bar draws left to right | Shows that the plan is built backward from the deadline | chips 300ms each with a 28ms stagger after 250ms; bar 500ms (`.compact`) |
| Task sheet | The native `<dialog>` opens as a modal; on a phone it is anchored to the bottom edge | Keeps the list in view behind it; focus returns to the task that opened it | browser default, no custom animation |

How the slide is triggered: each chip is keyed by task ID plus deadline, so a deadline change remounts it and the CSS animation runs once. The direction comes from the sign of the move and is cleared after 400ms so later re-renders (assigning an owner, hovering) do not replay it.

## Reduced motion

`@media (prefers-reduced-motion: reduce)` sets `animation: none` and `transition: none` on everything. Nothing is lost, because the change is always also stated without motion:

- the count line (moved, fixed, in the past, over capacity),
- the sentence in the `aria-live` region,
- "was ..." on each moved chip, "Moved N days earlier, from ..." in the agenda,
- dotted "Was here" ghosts in the old week for the chosen lane,
- "Was Fri 22 Jan" under the funding-window bar.

The axe scan and the walkthrough test run with reduced motion; the demo journey runs with motion on.

## Not animated on purpose

Page changes, the match readings, status changes, the sample menu, validation messages. No scroll-linked effects, no parallax, no cursor effects, no looping animation.

## Frame pacing

Not measured. The animations are transform and opacity on at most 34 small elements.
