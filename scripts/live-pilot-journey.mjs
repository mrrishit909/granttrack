// One scripted pilot journey through the UI, for an operator to run against a deployment.
// Usage: node scripts/live-pilot-journey.mjs <base URL> <screenshot dir> [--go]
//
// Without --go it stops BEFORE the paid step: it reports whether the live control is enabled and the exact sentence the
// page shows about live review, takes a screenshot, signs out and exits 0.
// With --go it clicks "Run the live eligibility review" exactly ONCE. That is the one paid call. It is never retried.
//
// The invite code is kept in memory only: it is never printed and never written to a file. All content below is
// invented for this script (Tidewater Youth Boatworks, Marsh Harbor Community Trust, Calloway County).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2), go = args.includes("--go");
const [base, dir] = args.filter((a) => !a.startsWith("--"));
if (!base || !dir || !/^https?:\/\/[^/]+$/.test(base)) { console.error("usage: node scripts/live-pilot-journey.mjs <base URL, no trailing slash> <screenshot dir> [--go]"); process.exit(2); }
const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base);
mkdirSync(dir, { recursive: true });

let current = "start", browser;
const step = async (name, fn) => { current = name; console.log(`-- ${name}`); return fn(); };
const fail = async (e) => { console.error(`FAILED at step: ${current}\n${String(e?.message ?? e).split("\n").slice(0, 6).join("\n")}`); await browser?.close().catch(() => {}); process.exit(1); };

/* ---------- the customer's own input: original, a little messy, with things the product should catch ---------- */
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], MO = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const day = (offset) => { const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + offset)); return { iso: d.toISOString().slice(0, 10), long: `${WD[d.getUTCDay()]}, ${MO[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`, short: `${MO[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}` }; };
// 38 days out: inside the ten-week planner window, so the workback plan has dates on both sides of today's week.
const due = day(38), loi = day(-9), webinar = day(12);
const ORG = "Tidewater Youth Boatworks (journey test)", OWNER = "Imogen Castellano";
const PROFILE = { "Entity type": "501(c)(3) public charity", "Principal office": "40 Slipway Road, Unit C, Calloway County", "Where it works": "One workshop in Calloway County; a summer dock program in Pruett County",
  "Ages served": "13 to 19", Staff: "Three staff; the director also writes grants", Summary: "Teenagers build and restore small wooden boats after school and on Saturdays." };
const EVIDENCE = [
  ["legal", "IRS determination letter (2012)", "Letter dated 9 May 2012. Tidewater Youth Boatworks is exempt under 501(c)(3) and classified as a public charity."],
  ["legal", "Workshop lease, 40 Slipway Road", "Five-year lease signed 2023 for Unit C, 40 Slipway Road, Calloway County. Names the organization as tenant and this address as its principal office."],
  ["finance", "Form 990 for fiscal year 2024", "Filed return for the year ended 31 December 2024. Total expenses $412,600."],
  ["program", "Enrollment roster, fall session", "61 participants enrolled, aged 13 to 19 at enrollment. 48 live in Calloway County, 13 in Pruett County."],
];
// Things to catch: a sentence that restricts who may apply ("Only ..."), a match with no stated basis, an insurance
// requirement with no evidence on file, a letter-of-intent date already in the past, and a 990 that may be a year stale.
const GUIDANCE = `MARSH HARBOR COMMUNITY TRUST
Working Waterfront Youth Grants: guidance for applicants (rev. B)

About these grants
The Trust makes grants of up to $35,000 for hands-on programs that teach young people a waterfront trade. Grants run for twelve months. We expect to make six to eight awards this round.

Who may apply
Applicants must be 501(c)(3) public charities. Only organizations whose principal office is in Calloway County or Pruett County may apply. Programs must serve young people aged 12 to 20. Applicants must carry general liability insurance of at least $1 million per occurrence. Organizations that received a Working Waterfront grant in the last cycle may not apply this round.

Match
A 25% cash match is required. In-kind contributions are welcome but do not count toward the match.

What to send
Send a narrative of no more than five pages, a project budget, your IRS determination letter, your most recent Form 990, a certificate of insurance, and one letter from a partner school or marina.

Dates
Letters of intent were due ${loi.short} (optional, and now closed). An information session will be held on ${webinar.short}. Applications are due ${due.long}. Awards will be announced in the spring.

Questions
Write to the program officer. Please do not telephone the Trust office about this program.`;
const NOTICE = { title: "Working Waterfront Youth Grants", funder: "Marsh Harbor Community Trust", award: "Up to $35,000 over twelve months", amount: "35000" };

try {
  /* ---------- create the pilot workspace; the invite code never leaves this process ---------- */
  const { ws, code } = await step("create the pilot workspace", () => {
    const out = execFileSync("node", ["scripts/create-pilot.mjs", ORG, OWNER, "--tz", "America/New_York", ...(local ? [] : ["--remote"])], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const w = /Workspace ID:\s+(\S+)/.exec(out)?.[1], c = /Invite code:\s+(\S+)/.exec(out)?.[1];
    if (!w || !c) throw new Error("create-pilot.mjs did not report a workspace ID and an invite code");
    return { ws: w, code: c };
  });
  console.log(`workspace ID: ${ws}  (${local ? "local" : "REMOTE"} database)`);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const shot = (name, fullPage = false) => page.screenshot({ path: join(dir, name), fullPage });
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ").trim();

  await step("sign in", async () => {
    await page.goto(`${base}/login`);
    await page.getByLabel("Workspace ID").fill(ws);
    await page.getByLabel("Invite code").fill(code);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/organization$/);
    await page.getByText(`Signed in as ${OWNER}`).waitFor();
  });

  await step("fill the organization profile", async () => {
    for (const [label, value] of Object.entries(PROFILE)) await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.locator("[data-msg]").filter({ hasText: "Profile saved" }).waitFor();
  });

  await step("add evidence records", async () => {
    const form = page.getByRole("form", { name: "Add an evidence record" });
    for (const [n, [kind, title, body]] of EVIDENCE.entries()) {
      await form.getByLabel("Kind").selectOption(kind);
      await form.getByLabel("Title").fill(title);
      await form.getByLabel("What it shows, in a sentence or two").fill(body);
      await form.getByRole("button", { name: "Add record" }).click();
      await page.locator("[data-evidence]").nth(n).waitFor();
    }
    await shot("01-organization.png", true);
  });

  const id = await step("paste the funding notice", async () => {
    await page.getByRole("link", { name: "Notices", exact: true }).click();
    const form = page.getByRole("form", { name: "Paste a funding notice" });
    await form.getByLabel("Notice title").fill(NOTICE.title);
    await form.getByLabel("Funder", { exact: true }).fill(NOTICE.funder);
    await form.getByLabel("Award as the notice describes it (optional)").fill(NOTICE.award);
    await form.getByLabel("Amount you would request (USD)").fill(NOTICE.amount);
    await form.getByLabel("Application deadline, date only (optional)").fill(due.iso);
    await form.getByLabel(/The funder has published this date/).check();
    await form.getByLabel("Guidance text").fill(GUIDANCE);
    await form.getByRole("button", { name: "Store this notice" }).click();
    await page.waitForURL(/\/notices\?id=/);
    await page.locator(".guidance h3").filter({ hasText: NOTICE.title }).waitFor();
    return new URL(page.url()).searchParams.get("id");
  });
  console.log(`notice ID: ${id}; guidance ${GUIDANCE.length} characters in ${await page.locator(".sections h4").count()} sections; deadline ${due.iso}`);

  const review = page.locator(".review .opp");
  const run = review.getByRole("button", { name: "Run the live eligibility review" });
  const enabled = await step("read the live control", async () => {
    await run.waitFor();
    const on = await run.isEnabled();
    console.log(`live control enabled: ${on}`);
    console.log(`page says (band): ${await text("[data-band]")}`);
    console.log(`page says (beside the control): ${await text("[data-live]")}`);
    await run.scrollIntoViewIfNeeded();
    await shot("02-before-live.png");
    return on;
  });

  const signOut = () => step("sign out", async () => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?$`));
    const status = (await ctx.request.get(`${base}/api/session`)).status();
    console.log(`/api/session after sign out: ${status}`);
    if (status !== 401) throw new Error(`expected 401 after sign out, got ${status}`);
  });

  if (!go) {
    console.log("Stopped before the paid step (no --go). Nothing was sent to a model.");
    await signOut();
    await browser.close();
    process.exit(0);
  }

  /* ---------- the one paid call ---------- */
  if (!enabled) { current = "the live control must be enabled"; throw new Error("the live control is off, so the paid step cannot run. See the sentence printed above."); }
  await step("click the live control ONCE (the paid call)", async () => { await run.click(); });

  const job = await step("wait for the job to finish (up to 120 s)", async () => {
    const until = Date.now() + 120_000;
    for (;;) {
      const r = await ctx.request.get(`${base}/api/opportunities/${id}`);
      const j = r.ok() ? (await r.json()).jobs?.[0] : null;
      if (j && !["queued", "running"].includes(j.status)) return j;
      if (Date.now() > until) throw new Error(`no finished job after 120 s (last status: ${j?.status ?? "none"})`);
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  });
  console.log(`job status: ${job.status}; mode: ${job.mode}${job.error ? `; error: ${job.error}` : ""}`);
  if (job.status !== "reviewable") {
    await page.waitForTimeout(1500);
    await shot("03-failed.png", true);
    const full = await (await ctx.request.get(`${base}/api/jobs/${job.id}`)).json();
    throw new Error(`the review did not produce a result: ${job.error}. ${full.job?.next_action ?? ""}`);
  }

  await step("read the result as the page shows it", async () => {
    await review.locator(".rule").first().waitFor();
    const view = await (await ctx.request.get(`${base}/api/opportunities/${id}`)).json();
    console.log(`model: ${view.review.model}; prompt version: ${view.review.prompt_version}; review mode: ${view.review.mode}`);
    console.log(`label on the page: ${await review.locator(".recorded").first().innerText()}`);
    console.log(`"Recorded example" anywhere on the page: ${await page.getByText("Recorded example").count() > 0}`);
    console.log("conditions as shown:");
    for (const r of await review.locator(".rule").all()) console.log("  * " + (await r.innerText()).replace(/\s+/g, " ").trim().slice(0, 520));
    console.log(`  eligibility: ${await text(".review [data-eligibility]")}`);
    console.log(`  ${await text(".review [data-match-read]")}`);
    if (await review.locator("[data-deadline-check]").count()) console.log(`  deadline check: ${await text(".review [data-deadline-check]")}`);
    for (const d of await review.locator("details").all()) { await d.locator("summary").click(); console.log("  + " + (await d.innerText()).replace(/\s+/g, " ").trim().slice(0, 900)); }
    await review.scrollIntoViewIfNeeded();
    await shot("03-result-1440x900.png");
    await shot("03-result-1440x900-full.png", true);
    await page.setViewportSize({ width: 390, height: 844 });
    await review.scrollIntoViewIfNeeded();
    await shot("03-result-390x844.png");
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step("human review: confirm a restricting condition and record the decision", async () => {
    const held = review.locator("[data-restricts]").filter({ has: page.getByRole("button", { name: "Confirm met" }) });
    const n = await held.count();
    console.log(`conditions held for a person's confirmation: ${n}`);
    if (n) {
      console.log(`  confirming: ${(await held.first().locator("xpath=ancestor::div[contains(@class,'rule')]").innerText()).replace(/\s+/g, " ").trim().slice(0, 240)}`);
      await held.first().getByRole("button", { name: "Confirm met" }).click();
      await review.getByText(`Confirmed as met by ${OWNER}`).first().waitFor();
    }
    const pursue = review.getByRole("radio", { name: "Pursue" });
    const choice = (await pursue.count()) && (await pursue.isEnabled()) ? "Pursue" : "Pass";
    await review.getByRole("radio", { name: choice }).check();
    await review.getByRole("button", { name: "Record decision" }).click();
    await review.locator("[data-last]").waitFor();
    console.log(`decision: ${await text(".review [data-last]")}`);
    const toList = review.getByRole("button", { name: "Add the verified materials to the checklist" });
    if (await toList.count()) {
      await toList.click();
      await page.getByText(/added to the checklist|already on the checklist/).first().waitFor();
      console.log(`checklist: ${(await page.getByText(/added to the checklist|already on the checklist/).first().innerText()).trim()}`);
    }
    await shot("04-decided.png", true);
  });

  await step("deadline, workback plan and export", async () => {
    await page.getByRole("link", { name: "Season", exact: true }).click();
    await page.locator(".dl legend").waitFor();
    console.log(`deadline control: ${await text(".dl legend")}; counts: ${await text(".sum")}`);
    console.log(`tasks on the calendar: ${await page.locator(".cal button.chip").count()}`);
    await shot("05-season.png");
    await page.getByRole("button", { name: "Create export" }).click();
    await page.locator("[data-export]").first().waitFor();
    for (const [name, ext] of [["Download calendar (.ics)", "ics"], ["Download checklist (.csv)", "csv"]]) {
      const [d] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name }).first().click()]);
      const to = join(dir, `export.${ext}`);
      await d.saveAs(to);
      console.log(`saved ${to} (${d.suggestedFilename()})`);
    }
  });

  await signOut();
  writeFileSync(join(dir, "RUN.txt"), `workspace ${ws}\nnotice ${id}\nbase ${base}\njob ${job.id} ${job.status} ${job.mode}\n`);
  console.log(`Done. One live review was run. To remove the workspace afterwards, see docs/DEPLOYMENT.md, "Pilot workspaces" (workspace ID ${ws}).`);
  await browser.close();
} catch (e) { await fail(e); }
