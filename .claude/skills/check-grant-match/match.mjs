#!/usr/bin/env node
// Exact match arithmetic in integer cents. No dependencies, no network.
// Usage: node match.mjs <grant in dollars> <percent> [total|grant|ambiguous]
// A fraction of a cent rounds up, because a match is a minimum.
const [grantArg, pctArg, basis = "ambiguous"] = process.argv.slice(2);
const cents = (s) => { if (!/^\d+(\.\d{1,2})?$/.test(s ?? "")) throw new Error("grant: dollars with at most two decimals, for example 80000 or 80000.50"); const [d, c = ""] = s.split("."); return Number(d) * 100 + Number(c.padEnd(2, "0")); };
const bps = (s) => { if (!/^\d+(\.\d{1,2})?$/.test(s ?? "")) throw new Error("percent: a number with at most two decimals, for example 20 or 33.33"); const [d, c = ""] = s.split("."); return Number(d) * 100 + Number(c.padEnd(2, "0")); };
try {
  const g = cents(grantArg), bp = bps(pctArg);
  if (bp > 50000) throw new Error("percent must be 500 or less");
  if (bp >= 10000 && basis === "total") throw new Error("a match measured on total project cost must be under 100 percent; 100 percent or more only makes sense as a percent of the grant amount");
  if (g > 100_000_000_000) throw new Error("grant must be 1 billion dollars or less");
  if (!["total", "grant", "ambiguous"].includes(basis)) throw new Error("basis: total, grant or ambiguous");
  const ceil = (a, b) => (a - (a % b)) / b + (a % b ? 1 : 0);
  const usd = (c) => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const readings = { total: { name: "percent of total project cost", match: bp < 10000 ? ceil(g * bp, 10000 - bp) : null }, grant: { name: "percent of the grant amount", match: ceil(g * bp, 10000) } };
  // At 100 percent or more only the grant reading exists (1:1 is 100 percent of the grant).
  const show = basis === "ambiguous" ? (bp < 10000 ? ["total", "grant"] : ["grant"]) : [basis];
  console.log(`grant ${usd(g)}, match ${bp / 100}%, basis ${basis}`);
  for (const k of show) console.log(`${readings[k].name}: match ${usd(readings[k].match)}, total project cost ${usd(g + readings[k].match)} (${readings[k].match} cents)`);
  if (show.length === 2) console.log(`difference between the readings: ${usd(Math.abs(readings.total.match - readings.grant.match))}. Status: pending clarification.`);
} catch (e) { console.error(e.message); process.exit(1); }
