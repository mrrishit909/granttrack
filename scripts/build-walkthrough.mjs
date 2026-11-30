// Writes walkthrough/standalone.html: the /walkthrough interaction as one file with no network requests.
// Data comes from fixtures/synthetic-case.json; the arithmetic mirrors worker/rules.ts (e2e checks both give the same counts).
// Run: node scripts/build-walkthrough.mjs
import { readFileSync, writeFileSync } from "node:fs";
const f = JSON.parse(readFileSync(new URL("../fixtures/synthetic-case.json", import.meta.url), "utf8"));
const A = f.ids.riverbend, notice = f.opportunities.find((o) => o.external_id === A && o.version === 2);
const data = {
  today: f.workspace.today_date, published: notice.deadline_date, min: "2026-12-10", max: "2027-02-12", grant_cents: 8_000_000, bp: notice.match_percent_bp,
  lanes: f.members.filter((m) => m.weekly_hours != null).map((m) => ({ id: m.id, name: m.display_name, hours: m.weekly_hours, ex: m.hours_exceptions })),
  tasks: f.tasks.filter((t) => t.external_id === A).map((t) => ({ t: t.title, off: t.offset_days, fixed: t.fixed_date, st: t.fixed_status, before: t.must_precede_deadline, h: t.hours, o: t.owner_id })),
};
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GrantTrack walkthrough: what moves when the deadline does</title>
<style>
:root{--ink:#1F1B4D;--indigo:#3D348B;--quiet:#55507A;--paper:#FBF8F1;--white:#fff;--marigold:#E9A100;--wash:#FFF1CC;--brick:#A3271F;--line:#D6D0E6}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/24px system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 64px}
h1,h2,h3{font-family:Georgia,"Times New Roman",serif;font-weight:400;margin:0}
h1{font-size:30px;line-height:36px}h2{font-size:24px;line-height:28px;margin-top:36px;padding-top:20px;border-top:2px solid var(--ink)}
h3{font-size:20px;line-height:24px;padding:16px 0 6px;border-bottom:1px solid var(--line);margin-bottom:8px}
p{margin:8px 0 0}.small{font-size:13px;line-height:20px}.quiet{color:var(--quiet)}
:focus-visible{outline:3px solid var(--indigo);outline-offset:2px}
fieldset{margin:12px 0 0;padding:12px 16px;background:var(--white);border:2px solid var(--ink);border-radius:3px;min-width:0}
legend{font-weight:600;padding:0 4px}
button{font:inherit;color:inherit;min-height:44px;padding:8px 14px;background:var(--white);border:2px solid var(--ink);border-radius:3px;cursor:pointer;font-weight:500}
button:hover{background:var(--ink);color:var(--white)}
.row{display:flex;flex-wrap:wrap;gap:8px}
.tag{display:inline-block;background:var(--marigold);padding:1px 8px;border-radius:3px;font-weight:600}
.confirmed{border:2px solid var(--ink)}.tentative{border:2px dashed var(--ink)}
.sum{display:flex;flex-wrap:wrap;gap:4px 20px;margin-top:10px}.sum b{font:400 22px/22px Georgia,serif;margin-right:4px}.bad,.bad b{color:var(--brick)}
ol{list-style:none;margin:0;padding:0}
.box{max-height:480px;overflow:auto;margin-top:12px;padding:0 12px 12px;border:1px solid var(--line);border-radius:3px;background:var(--white)}
.chip{display:grid;grid-template-columns:96px 1fr;gap:12px;background:var(--white);border-radius:3px;padding:8px 10px;margin:0 0 6px;font-size:15px;line-height:20px}
.chip b{font-weight:600}.meta{display:block;color:var(--quiet);font-size:13px}
.moved{display:block;width:fit-content;margin:2px 0;padding:0 6px;border:1px dotted var(--quiet);border-radius:3px;font-size:13px;color:var(--quiet);font-style:italic}
.flag{display:block;color:var(--brick);font-weight:600;font-size:13px}.flag::before{content:"! "}
.dlrow{background:var(--marigold);border-radius:3px;padding:10px;margin-bottom:6px;font-weight:600}
label{display:inline-flex;align-items:center;gap:6px;min-height:44px;margin-right:16px}
input[type=radio]{width:20px;height:20px;accent-color:var(--indigo)}
.readings{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0 24px}
.reading{margin-top:12px;padding:10px 12px;background:var(--white);border-radius:3px}
.reading h4{margin:0;font-size:14px}.reading dl{display:grid;grid-template-columns:1fr auto;margin:4px 0 0}.reading dd{margin:0;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
q{font-family:Georgia,serif}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<main>
<p class="small quiet">GrantTrack walkthrough on fictional sample data. This file makes no network requests and stores nothing.</p>
<h1>What moves when the funder moves the deadline</h1>
<p>Lanternworks, a two-person youth arts team, is weighing an $80,000 grant from the Riverbend Community Foundation. The plan is <span id="total"></span> dated steps worked back from the deadline. Sample today is Wed 9 Dec 2026.</p>
<h2>1. Move the deadline</h2>
<fieldset>
<legend>Funder deadline: <span id="dl" class="tag"></span> <span id="st"></span><span class="quiet small">, date only</span></legend>
<div class="row"><button data-n="-7">7 days earlier</button><button data-n="-1">1 day earlier</button><button data-n="1">1 day later</button><button data-n="7">7 days later</button><button id="reset">Back to published date</button></div>
<p class="sum" id="sum"></p>
<p class="small" role="status" aria-live="polite" id="sentence"></p>
</fieldset>
<p class="small quiet">Every task is stored as a number of days before the deadline, so one change moves them all. Four dates are fixed and stay put. A date you moved yourself is Tentative, with a dashed border, until the funder confirms it.</p>
<div class="box" id="agenda" role="region" aria-label="Agenda for the current deadline" tabindex="0"></div>
<h2>2. Read the match rule both ways</h2>
<p>The guidance says <q>A 20% match is required.</q> It does not say 20% of what. Both readings are worked out in whole cents; nobody guesses.</p>
<fieldset><legend>What has the funder told you?</legend>
<label><input type="radio" name="basis" value="unconfirmed" checked> Nothing yet</label>
<label><input type="radio" name="basis" value="total"> 20% of total project cost</label>
<label><input type="radio" name="basis" value="grant"> 20% of the grant amount</label>
</fieldset>
<div class="readings" id="readings" aria-live="polite"></div>
<p class="small" id="match"></p>
</main>
<script>
"use strict";
const D = ${JSON.stringify(data)};
const WD = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"], MO = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
// A date is a 'YYYY-MM-DD' string. Day numbers at UTC midnight are used only to add and subtract days.
const toDay = (s) => Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10)) / 864e5, fromDay = (n) => new Date(n*864e5).toISOString().slice(0,10);
const add = (d, n) => fromDay(toDay(d)+n), diff = (a, b) => toDay(a)-toDay(b);
const monday = (d) => add(d, -((new Date(toDay(d)*864e5).getUTCDay()+6)%7));
const fmt = (d, y) => { const x = new Date(toDay(d)*864e5); return WD[x.getUTCDay()]+" "+x.getUTCDate()+" "+MO[x.getUTCMonth()]+(y ? " "+x.getUTCFullYear() : ""); };
const pl = (n, w) => n+" "+w+(n === 1 ? "" : "s"), usd = (c) => "$"+(c/100).toLocaleString("en-US");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
const $ = (id) => document.getElementById(id);
let deadline = D.published, basis = "unconfirmed";

function build() {
  const confirmed = deadline === D.published, load = {}, lanes = Object.fromEntries(D.lanes.map((l) => [l.id, l]));
  const items = D.tasks.map((t) => {
    const date = t.fixed || add(deadline, -t.off), old = t.fixed || add(D.published, -t.off), week = monday(date);
    if (t.o && lanes[t.o]) load[t.o+"|"+week] = (load[t.o+"|"+week] || 0) + t.h;
    return { t, date, week, was: old === date ? null : old, status: t.fixed ? t.st : confirmed ? "confirmed" : "tentative", flags: [] };
  });
  const c = { total: items.length, moved: 0, fixed: 0, past: 0, over: 0, after: 0 };
  for (const i of items) {
    const lane = lanes[i.t.o];
    if (i.was) c.moved++;
    if (i.t.fixed) c.fixed++;
    if (i.date < D.today) { c.past++; i.flags.push("In the past"); }
    if (lane && load[lane.id+"|"+i.week] > (lane.ex[i.week] ?? lane.hours)) { c.over++; i.flags.push("Over-capacity week"); }
    if (i.t.before && i.date > deadline) { c.after++; i.flags.push("Falls after the deadline"); }
    if (!i.t.o) i.flags.push("No owner");
  }
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.t.h - a.t.h));
  return { items, c, confirmed, lanes };
}
function render() {
  const p = build(), c = p.c, n = diff(deadline, D.published), word = p.confirmed ? "Confirmed" : "Tentative";
  $("total").textContent = c.total;
  $("dl").textContent = fmt(deadline, 1); $("dl").className = "tag " + word.toLowerCase(); $("st").textContent = word;
  $("sum").innerHTML = "<span><b>"+c.moved+"</b>moved</span><span><b>"+c.fixed+"</b>fixed, stayed</span><span"+(c.past ? ' class="bad"' : "")+"><b>"+c.past+"</b>in the past</span><span"+(c.over ? ' class="bad"' : "")+"><b>"+c.over+"</b>over capacity</span>";
  const tail = pl(c.past, "task")+" in the past, "+c.over+" in an over-capacity week"+(c.after ? ", "+pl(c.after, "fixed date")+" now after the deadline" : "")+".";
  $("sentence").textContent = n === 0 ? "Deadline "+fmt(deadline, 1)+", Confirmed. No tasks moved. "+tail
    : "Deadline moved "+pl(Math.abs(n), "day")+" "+(n < 0 ? "earlier" : "later")+" to "+fmt(deadline, 1)+", Tentative until confirmed. "+pl(c.moved, "task")+" moved, "+pl(c.fixed, "fixed date")+" stayed. "+tail;
  const rows = p.items.map((i) => ({ d: i.date, k: 1, h: '<li class="chip '+i.status+'"><b>'+fmt(i.date)+"</b><span>"+esc(i.t.t)
    + (i.was ? '<span class="moved">Moved '+pl(Math.abs(diff(i.date, i.was)), "day")+" "+(diff(i.date, i.was) < 0 ? "earlier" : "later")+", from "+fmt(i.was)+"</span>" : "")
    + '<span class="meta">'+esc(i.t.o ? p.lanes[i.t.o].name : "Unassigned")+" · <b>"+(i.status === "confirmed" ? "Confirmed" : "Tentative")+"</b> · "+i.t.h+" h"+(i.t.fixed ? ", fixed date" : "")+"</span>"
    + i.flags.map((f) => '<span class="flag">'+f+"</span>").join("")+"</span></li>" }));
  rows.push({ d: deadline, k: 0, h: '<li class="dlrow '+word.toLowerCase()+'">'+fmt(deadline, 1)+": funder deadline. "+word+". Date only, no time published.</li>" });
  rows.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.k - b.k));
  let out = "", cur = null;
  for (const r of rows) { const w = monday(r.d); if (w !== cur) { out += (cur ? "</ol>" : "")+"<h3>Week of "+fmt(w).slice(4)+"</h3><ol>"; cur = w; } out += r.h; }
  $("agenda").innerHTML = out + "</ol>";
  // Match: integer cents, a fraction of a cent rounds up. Percent of total: grant * p / (1 - p). Percent of grant: grant * p.
  const ceil = (a, b) => (a - a % b) / b + (a % b ? 1 : 0), g = D.grant_cents, bp = D.bp;
  const total = { name: "total project cost", match: ceil(g*bp, 10000-bp) }, grant = { name: "the grant amount", match: ceil(g*bp, 10000) };
  const shown = basis === "unconfirmed" ? [total, grant] : [basis === "total" ? total : grant];
  $("readings").innerHTML = shown.map((r, i) => '<div class="reading '+(shown.length === 1 ? "confirmed" : "tentative")+'"><h4>'+(shown.length === 2 ? "Reading "+"AB"[i]+": " : "")+(bp/100)+"% of "+r.name+"</h4><dl><dt>Total project cost</dt><dd>"+usd(g+r.match)+"</dd><dt>Match you must raise</dt><dd>"+usd(r.match)+"</dd></dl></div>").join("");
  $("match").innerHTML = shown.length === 1 ? "<strong>Basis confirmed.</strong> One figure, because a person confirmed the basis." : "<strong>Pending clarification.</strong> The readings differ by "+usd(Math.abs(total.match-grant.match))+". Both stay on screen until the funder answers.";
}
const clamp = (d) => (d < D.min ? D.min : d > D.max ? D.max : d);
document.querySelectorAll("[data-n]").forEach((b) => b.addEventListener("click", () => { deadline = clamp(add(deadline, +b.dataset.n)); render(); }));
$("reset").addEventListener("click", () => { deadline = D.published; render(); });
document.querySelectorAll("[name=basis]").forEach((r) => r.addEventListener("change", () => { basis = r.value; render(); }));
render();
</script>
</body>
</html>
`;
writeFileSync(new URL("../walkthrough/standalone.html", import.meta.url), html);
console.log(`wrote walkthrough/standalone.html (${html.length} bytes, ${data.tasks.length} tasks)`);
