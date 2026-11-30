# Lighthouse: lab, emulated

These are **lab measurements on one laptop with simulated throttling**. They are not field data and say nothing about real users or the deployed site (nothing is deployed).

- Date: 2026-11-30 (UTC)
- Lighthouse 13.6.0, mobile form factor, simulated throttling (150 ms RTT, 4x CPU slowdown), headless Chromium (Playwright's Chrome for Testing build 1255)
- Target: `http://localhost:8791/`, the public entry route, production build (`npm run build`) served by `wrangler dev` with local D1, as `npm run preview` does
- One run each; no median of several runs was taken

Command:

```
CHROME_PATH="$(node -e "console.log(require('@playwright/test').chromium.executablePath())")" \
npx lighthouse http://localhost:8791/ --form-factor=mobile \
  --only-categories=performance,accessibility --chrome-flags="--headless=new" \
  --output=json --output-path=lh.json --quiet
```

| | Performance | Accessibility | LCP | CLS | FCP | TBT |
|---|---:|---:|---:|---:|---:|---:|
| Before | 100 | 98 | 0.8 s | 0 | 0.8 s | 0 ms |
| After | 100 | 100 | 0.8 s | 0 | 0.8 s | 0 ms |

Targets were performance 90 or more, accessibility 95 or more, LCP 2.5 s or less, CLS 0.1 or less. All were met before any change.

**What changed between the runs.** The one failing accessibility audit was `heading-order`: the notice card's title was an `h2` placed before the page's `h1`, and the phone agenda's week headings were `h3` with no `h2` above them. The card title is now a styled paragraph and the agenda has a visually hidden `h2`.

Lighthouse also listed, without affecting the score: about 58 KiB of unused JavaScript (one bundle serves every route; not split) and a render-blocking stylesheet estimated at 160 ms.

## Zoom and reflow (Playwright, Chromium)

Checked on the two main screens with `evidence/zoom200-*.png` and `evidence/reflow320-*.png`.

| Check | Viewport in CSS px | Landing | Season |
|---|---|---|---|
| 200% zoom of a 1440x900 window | 720x450 at device scale 2 | no horizontal overflow | no horizontal overflow |
| 320 px reflow (WCAG 1.4.10) | 320x640 | no horizontal overflow | no horizontal overflow |

Two things were found and fixed:

1. At 200% zoom the window is only 450 CSS px tall, and the fixed deadline bar plus the header left no agenda row visible. Below 560 px of height the bar is now part of the page flow instead of fixed.
2. At 320 px the fifth navigation link ("Profile") was 14 px off the edge of the nav row. Links are tighter at 340 px and below; the row no longer scrolls.

Still true at 320x640: the first agenda row is only partly visible above the fixed bar before scrolling.
