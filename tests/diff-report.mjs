// 產生「原甘特圖算法 vs 依契約」日期差異表：node tests/diff-report.mjs
import fs from "node:fs";
import { Calendar, fmt } from "../web/js/calendar.js";
import { compute } from "../web/js/engine.js";
const CAL = JSON.parse(fs.readFileSync(new URL("../web/data/calendar/tw-gov.json", import.meta.url)));
const CASE = JSON.parse(fs.readFileSync(new URL("../web/data/cases/dacun.json", import.meta.url)));
const { compatCase } = await import("./compat.mjs");
const V = { sign: "2026-11-02" };
const a = compute(compatCase(CASE), V, new Calendar(CAL, { mode: "weekend" }));
const b = compute(CASE, V, new Calendar(CAL, { mode: "full" }));
const why = id => b.notes.filter(n => n.item.startsWith(b.byId[id].name)).map(n => `${fmt(n.from,false).slice(5)} ${n.reason}→${fmt(n.to,false).slice(5)}`).join("；");
const lines = ["| 工項 | 原甘特圖 | 依契約 | 差 | 原因 |", "|---|---|---|---|---|"];
for (const it of b.items) {
  const o = a.byId[it.id];
  const key = it.kind === "milestone" ? "date" : "end";
  if (it.kind === "periodic") {
    const diff = it.ticks.map((t, i) => [o.ticks[i], t]).filter(([x, y]) => x !== y);
    if (diff.length) lines.push(`| ${it.name} | | | ${diff.length} 次 | ${b.notes.filter(n=>n.item===it.name).map(n=>`${fmt(n.from,false).slice(5)} ${n.reason}→${fmt(n.to,false).slice(5)}`).join("；")} |`);
    continue;
  }
  if (o[key] !== it[key] || o.start !== it.start) lines.push(`| ${it.name}${it.kind==="milestone"?"":"（結束）"} | ${fmt(o[key])} | ${fmt(it[key])} | ${it[key]-o[key]>0?"+":""}${it[key]-o[key]} 天 | ${why(it.id) || (JSON.stringify(compatCase(CASE).items.find(x=>x.id===it.id)) !== JSON.stringify(CASE.items.find(x=>x.id===it.id)) ? "改依契約規則（"+it.basis+"）" : "前面工項順延")} |`);
}
lines.push("", "| 請款 | 原甘特圖請款 | 依契約請款 | 原甘特圖入帳 | 依契約入帳 |", "|---|---|---|---|---|");
b.pays.forEach((p, i) => { const o = a.pays[i]; lines.push(`| ${p.name} | ${fmt(o.date)}${o.monthly?" 起每月":""} | ${fmt(p.date)} | ${o.monthly?"—":fmt(o.receiveDate)} | ${fmt(p.receiveDate)} |`); });
if (b.missingYears.length) lines.push("", `⚠ 尚未匯入 ${b.missingYears.join("、")} 年辦公日曆，這些年份只避開週六、日。`);
console.log(lines.join("\n"));
