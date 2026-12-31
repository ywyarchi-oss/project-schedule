#!/usr/bin/env node
// 檢查案件設定檔並印出核對摘要（Markdown）
// 用法：node tools/check-case.mjs <設定檔.json> [--compare 範本.json] [--sign YYYY-MM-DD] [--award YYYY-MM-DD]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Calendar, fmt } from "../web/js/calendar.js";
import { compute, requiredDates } from "../web/js/engine.js";
import { validateCase } from "../web/js/validate.js";
import { fees, stageAmounts, payAmounts, overdueRule, money } from "../web/js/money.js";

const STAGE = { study: "可行性研究", plan: "規劃", design: "設計", supervise: "監造", other: "其他" };
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf("--" + k); return i >= 0 ? args[i + 1] : null; };
const file = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!file) { console.error("用法：node tools/check-case.mjs <設定檔.json> [--compare 範本.json]"); process.exit(2); }
const ci = args.indexOf("--compare");
const cmpFile = ci >= 0 ? args[ci + 1] : path.join(root, "web/data/cases/dacun.json");

const CAL = JSON.parse(fs.readFileSync(path.join(root, "web/data/calendar/tw-gov.json"), "utf8"));
let c;
try { c = JSON.parse(fs.readFileSync(file, "utf8")); }
catch (e) { console.log("❌ 讀不到或不是 JSON：" + e.message); process.exit(1); }

const L = [];
const { errors, warnings } = validateCase(c, CAL);
L.push(`# 核對摘要：${c.case?.name || "（未命名）"}`, "");
L.push(`- 甲方：${c.case?.owner || "—"}`, `- 契約：${c.contract?.title || "—"}（${c.contract?.version || "版本未載"}）`, `- 來源檔：${c.contract?.file || "—"}`, "");
if (errors.length) {
  L.push("## ❌ 格式錯誤（必須修正才能匯入）", ...errors.map(e => "- " + e), "");
}
if (warnings.length) L.push("## ⚠ 提醒", ...warnings.map(e => "- " + e), "");
if (errors.length) { console.log(L.join("\n")); process.exit(1); }

const cal = new Calendar(CAL, { mode: c.calendar?.mode || "full" });
const vals = {}, guessed = [];
for (const k of requiredDates(c)) { if (opt(k)) vals[k] = opt(k); else { vals[k] = new Date().toISOString().slice(0, 10); guessed.push(k); } }
if (opt("sign")) vals.sign = opt("sign"); if (opt("award")) vals.award = opt("award");
const r = compute(c, vals, cal);
const plabel = k => (c.params.find(p => p.k === k) || {}).label || k;

L.push("## 關鍵日期", `試算日期：${Object.entries(vals).map(([k, v]) => `${plabel(k)} ${v}`).join("、")}${guessed.length ? `（${guessed.map(plabel).join("、")}未提供，暫用今天，**正式日期請使用者匯入時填**）` : ""}`, "", "| 項目 | 日期 | 依據 |", "|---|---|---|");
for (const it of r.items) {
  if (it.kind === "milestone") L.push(`| ${it.name} | ${fmt(it.date)} | ${it.basis || ""} |`);
  else if (it.counts && it.who === "乙方" && it.kind === "task" && it.length) L.push(`| ${it.name}（期限） | ${fmt(it.end)} | ${it.basis || ""} |`);
}
L.push("");

if (r.notes.length) {
  L.push("## 末日遇休息日順延", ...r.notes.map(n => `- ${n.item}：${fmt(n.from)} ${n.reason} → ${fmt(n.to)}`), "");
}

const amt = payAmounts(c), st = stageAmounts(c);
L.push("## 請款", "| 期別 | 條件 | 比例 | 金額（元） | 預估請款 | 預估入帳 |", "|---|---|---|---|---|---|");
r.pays.forEach((p, i) => L.push(`| ${p.name} | ${p.cond} | ${p.pct}% | ${money(amt[i])} | ${fmt(p.date)}${p.monthly ? " 起每月" : ""} | ${p.monthly ? "—" : fmt(p.receiveDate)} |`));
if (!(c.contract?.fee > 0)) L.push("", "服務費（contract.fee）未填，金額無法計算（使用者可在系統案件頁填規劃設計費、監造費）。");
else { const f = fees(c); L.push("", f.undivided ? `服務費 ${money(f.total)}（契約未分階段價金）` : `規劃設計費 ${money(f.design)}、監造費 ${money(f.supervise)}（依階段比率試算，使用者可在系統修改）`); }
L.push("");

L.push("## 違約金");
const od = overdueRule(c);
if (od) {
  L.push(od.byStage ? `- 逾期：每日 ${Object.entries(od.perStage).map(([k, v]) => `${STAGE[k] || k}逾期 ${money(v)}`).join("、")} 元（依逾期部分的階段價金）` : `- 逾期：每日 ${money(od.perDay)} 元`);
  if (st && Object.keys(st).length) L.push(`- 階段價金：${Object.entries(st).map(([k, v]) => `${STAGE[k] || k} ${money(v)}`).join("、")} 元`);
  if (od.capTotal != null) L.push(`- 逾期違約金上限：全案合計 ${money(od.capTotal)} 元`);
  if (Object.keys(od.caps).length) L.push(`- 逾期違約金上限：${Object.entries(od.caps).map(([k, v]) => `${STAGE[k] || k} ${money(v)}`).join("、")} 元`);
}
const pen = c.penalties || {};
for (const [k, x] of Object.entries(pen)) if (x?.type === "dailyFixed") L.push(`- ${x.label}：每日 ${money(x.amount)} 元（${x.basis}）`);
if (pen.doc) L.push(`- ${pen.doc.label}：每次 ${money(pen.doc.perTime)} 元${pen.doc.afterNoticePerDay ? `，催告後每日 ${money(pen.doc.afterNoticePerDay)} 元` : ""}（${pen.doc.basis}）`);
for (const x of pen.punitive?.items || []) L.push(`- ${x.label}：每${x.unit} ${money(x.amount)} 元（${x.basis}）`);
L.push("");

if (c.pending?.length) L.push("## 契約空白、需向甲方確認", ...c.pending.map(p => `- ${p.clause ? p.clause + "：" : ""}${p.text}`), "");
if (c.struck?.length) L.push("## 刪除線（甲方刪除、不適用）", ...c.struck.map(p => `- ${p.clause ? p.clause + "：" : ""}${p.text}`), "");
if (c.changes?.length) L.push("## 與工程會範本不同之處", ...c.changes.map(p => `- ${p.clause ? p.clause + "：" : ""}${p.text}`), "");

// 與範本比對規則差異
if (cmpFile && path.resolve(cmpFile) !== path.resolve(file) && fs.existsSync(cmpFile)) {
  const b = JSON.parse(fs.readFileSync(cmpFile, "utf8"));
  const diffs = [];
  const bp = Object.fromEntries((b.params || []).map(p => [p.k, p]));
  for (const p of c.params || []) {
    const q = bp[p.k];
    if (!q) diffs.push(`新增參數「${p.label}」= ${p.default}`);
    else if (p.default !== q.default && p.k !== "sign") diffs.push(`「${p.label}」${q.default} → ${p.default}`);
  }
  const bi = Object.fromEntries((b.items || []).map(i => [i.id, i]));
  const strip = i => JSON.stringify(Object.assign({}, i, { basis: undefined, phase: undefined }));
  for (const it of c.items || []) {
    const q = bi[it.id];
    if (!q) diffs.push(`新增工項「${it.name}」`);
    else if (strip(it) !== strip(q)) diffs.push(`工項「${it.name}」規則不同`);
  }
  for (const q of b.items || []) if (!(c.items || []).some(i => i.id === q.id)) diffs.push(`少了工項「${q.name}」`);
  const bpay = Object.fromEntries((b.pays || []).map(p => [p.id, p]));
  for (const p of c.pays || []) { const q = bpay[p.id]; if (!q) diffs.push(`新增請款「${p.name}」${p.pct}%`); else if (q.pct !== p.pct || JSON.stringify(q.at) !== JSON.stringify(p.at)) diffs.push(`請款「${p.name}」比例或時點不同`); }
  L.push(`## 與比對範本（${path.basename(cmpFile)}）的規則差異`, ...(diffs.length ? diffs.map(d => "- " + d) : ["- 無"]), "");
}

if (r.missingYears.length) L.push(`⚠ 尚未匯入 ${r.missingYears.join("、")} 年辦公日曆，這些年份只避開週六、日。`, "");
L.push("✅ 格式檢查通過，可以匯入。");
console.log(L.join("\n"));

