// Writes real screenshots of the built app into evidence/. Chromium only.
// Viewport shots keep motion on. Full-page shots are taken with reduced motion, because a full-page capture restarts CSS entrance animations mid-frame.
import { expect, test } from "@playwright/test";

test.skip(({ browserName }) => browserName !== "chromium", "screenshots are taken once");

for (const [w, h] of [[1440, 900], [1024, 768], [768, 1024], [390, 844]] as const) {
  test(`screenshots at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1800); // let the chips settle in workback order
    await page.screenshot({ path: `evidence/landing-${w}x${h}.png` });
    await page.goto("/season");
    await page.getByRole("button", { name: "Start the sample" }).click();
    await expect(page.locator(".dl legend")).toContainText("Fri 22 Jan 2027");
    await expect(page.locator("[data-opp] [aria-busy]")).toHaveCount(0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `evidence/season-${w}x${h}.png` });
    await page.getByRole("button", { name: "Check for updates" }).click();
    await page.getByRole("button", { name: "Use the amended date" }).click();
    await expect(page.locator(".sum")).toContainText("29moved");
    await page.waitForTimeout(500); // let the slide finish
    await page.screenshot({ path: `evidence/season-moved-${w}x${h}.png` });
    if (w === 1440 || w === 390) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator('[data-opp="TCAT-NSG-2027"]').getByRole("button", { name: "Run the recorded eligibility review" }).click();
      await expect(page.locator('[data-opp="TCAT-NSG-2027"] .opp-msg')).toContainText("Recorded review finished");
      await page.getByRole("button", { name: "Create export" }).click();
      await expect(page.locator("[data-export]")).toHaveCount(1);
      await page.screenshot({ path: `evidence/season-full-${w}x${h}.png`, fullPage: true });
      await page.locator('[data-opp="TCAT-NSG-2027"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `evidence/season-desk-${w}x${h}.png` });
      await page.evaluate(() => scrollTo(0, 0));
      await page.getByRole("button", { name: /Request letter of support: Eastgate/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.screenshot({ path: `evidence/task-sheet-${w}x${h}.png` });
      await page.keyboard.press("Escape");
      for (const p of ["notices", "checklist", "records"]) {
        await page.goto(`/${p}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("main [aria-busy]")).toHaveCount(0);
        await page.screenshot({ path: `evidence/${p}-${w}x${h}.png`, fullPage: true });
      }
      await page.goto("/checklist");
      await page.getByRole("link", { name: "Open printable checklist" }).click();
      await expect(page.locator("tbody tr")).toHaveCount(10);
      await page.screenshot({ path: `evidence/print-${w}x${h}.png`, fullPage: true });
      await page.goto("/no-such-page");
      await page.screenshot({ path: `evidence/404-${w}x${h}.png` });
    }
  });
}
