# Visual design

Source: the approved brief and prototype (`design/granttrack/` in the coordinator repo) and review items 1 and 4. The product is a funding-season planner: the first thing on screen is one funding notice sitting on the ten-week calendar it produces.

## Tokens (`src/styles.css`, `:root`)

| Token | Value | Role |
|---|---|---|
| `--ink` | `#1F1B4D` | All primary text and solid borders |
| `--indigo` | `#3D348B` | Links, focus ring, checked controls |
| `--quiet` | `#55507A` | Secondary text, dotted "was here" marks |
| `--paper` | `#FBF8F1` | Page ground (cream; kept for this product by review item 1) |
| `--white` | `#FFFFFF` | Chips, inputs, cards |
| `--marigold` | `#E9A100` | Deadlines only, always under ink text |
| `--wash` | `#FFF1CC` | The deadline's week column, card offsets |
| `--brick` | `#A3271F` | Flags and "not met", always with words |
| `--line` | `#D6D0E6` | Hairlines |

Contrast figures in the brief were computed by the designer (ink on paper 15.0:1, quiet on paper 7.0:1, ink on marigold 7.2:1). This build's check is the axe scan, which reports no contrast violations.

## Type

- **DM Serif Text 400:** page titles, section titles, week dates, counts, quoted guidance.
- **Work Sans 400, 500, 600 (and 400 italic for "was here" marks):** everything else.
- Fallbacks: Georgia; system-ui. Both families are self-hosted Latin subsets.
- Scale (px/line): 12.5/16 chip, 13/20 note, 16/24 body, 20/24, 24/28, 28/32 page title, 32/36 landing headline (28/32 on a phone).

## Status is never colour alone

| State | Border | Word |
|---|---|---|
| Confirmed | 2px solid | "Confirmed" |
| Tentative | 2px dashed | "Tentative" |
| Old position | 1px dotted, italic | "Was here: ..." or "Moved 7 days earlier, from ..." |
| Over capacity | diagonal hatch | "over capacity" |
| Flag | brick text with "!" | the reason in words |

## Layout

- Max width 1440, 32px margins (24 below 1100, 16 on a phone), 12 columns with 24px gutters.
- **1440:** notice beside headline; deadline control beside the title; calendar is a table with a 138px lane column and ten week columns, no scroll; eligibility in two columns beside the match panel. Notices is two panes.
- **1024:** header stacks; the calendar still fits; Notices stays two panes.
- **768:** the calendar scrolls inside its own labeled region; Notices is one column.
- **390 and 360:** agenda by default; the deadline control is a fixed bar at the bottom (date, status, four step buttons, "More"); the sample bar is one line with a menu; tables become stacked rows; the task sheet rises from the bottom.
- Short windows (under 560px tall, which includes 200% zoom on a laptop): the deadline bar is not fixed.

## Controls

44px minimum targets on a phone. Focus is a 3px indigo outline with 2px offset on every control. Disabled controls get a dotted border and a sentence saying why. No images are used; the sample object is live DOM.

## What changed from the prototype

Ghosts show for one lane at a time or the task under pointer or focus (review item 4). The phone deadline bar went from about 170px to about 112px. The agenda says where a task moved from in words.
