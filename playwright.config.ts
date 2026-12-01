import { defineConfig, devices } from "@playwright/test";

// Runs against the production build served by the real Worker with local D1. Fixture mode only: no API key is ever set here.
// Port 8791 is GrantTrack's; stop `npm run preview` before running this, because the server is never reused.
const PORT = 8791;
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  timeout: 45_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
  // E2E_BASE_URL points the same tests at a deployed site (no local server is started).
  webServer: process.env.E2E_BASE_URL ? undefined : {
    // Start from an empty local database: repeated runs otherwise fill the 400 sample-workspace cap and every demo start is refused.
    command: `rm -rf .wrangler/state && node scripts/ensure-dev-vars.mjs && npm run build && npm run migrate:local && wrangler dev --port ${PORT} --inspector-port 9241`,
    url: `http://localhost:${PORT}/`, reuseExistingServer: false, timeout: 120_000,
  },
});
