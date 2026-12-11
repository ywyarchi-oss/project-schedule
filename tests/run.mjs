// 自動測試：node tests/run.mjs
// 1. 工作日曆   2. 與原甘特圖（tests/fixtures/original-gantt.html）逐項比對   3. 依契約模式的檢查
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { Calendar, dayOf, isoOf } from "../web/js/calendar.js";
import { compute } from "../web/js/engine.js";
import { validateCase } from "../web/js/validate.js";
import { payAmounts, overdueRule, overdueAmount } from "../web/js/money.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJSON = p => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const CAL = readJSON("web/data/calendar/tw-gov.json");
const CASE = readJSON("web/data/cases/dacun.json");

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.log("  ✗ " + msg); } }
function eq(a, b, msg) { ok(a === b, msg + `（得到 ${a}，應為 ${b}）`); }
function section(t) { console.log("■ " + t); }

/* ---------- 1. 工作日曆 ---------- */
section("工作日曆");
{
  const cal = new Calendar(CAL, { mode: "full" });
  for (const [y, v] of Object.entries(CAL.years)) {
    let off = 0;
    for (let d = dayOf(`${y}-01-01`); d <= dayOf(`${y}-12-31`); d++) if (cal.isRest(d)) off++;
    eq(off, v.totalDaysOff, `${y} 年全年放假日數`);
    for (const [iso] of v.holidays) { const w = new Date(iso).getUTCDay(); ok(w >= 1 && w <= 5, `${iso} 應為週一至週五`); }
  }
  eq(isoOf(cal.roll(dayOf("2026-10-09"))), "2026-10-12", "2026/10/09（國慶補假）末日順延到週一");
  eq(isoOf(cal.roll(dayOf("2027-02-04"))), "2027-02-11", "2027 春節期間末日順延到 2/11");
  eq(isoOf(cal.addWorkdays(dayOf("2027-02-03"), 2)), "2027-02-11", "工作天跳過春節");
  const wk = new Calendar(CAL, { mode: "weekend" });
  eq(isoOf(wk.roll(dayOf("2026-10-09"))), "2026-10-09", "只算週六日模式不理會國定假日");
  ok(!cal.missing.has(2026), "2026 已有辦公日曆");
  cal.isRest(dayOf("2028-03-01"));
  ok(cal.missing.has(2028), "用到 2028 會記錄為尚未匯入");
}

/* ---------- 2. 與原甘特圖比對 ---------- */
import { compatCase as _cc } from "./compat.mjs";
const compatCase = () => _cc(CASE);

const HTML = fs.readFileSync(path.join(root, "tests/fixtures/original-gantt.html"), "utf8");
function runOriginal(state) {
  const dom = new JSDOM(HTML, {
    runScripts: "dangerously", url: "https://example.test/",
    beforeParse(w) { w.localStorage.setItem("dacun-gantt-v1", JSON.stringify(state)); },
  });
  const r = dom.window.__last;
  const out = JSON.parse(JSON.stringify({ base: r.base, rows: r.rows, pays: r.pays }));
  dom.window.close();
  return out;
}

const DAYMS = 86400000;
function compare(state, label) {
  const o = runOriginal(state);
  const base = Math.round(o.base / DAYMS);
  const tpl = compatCase();
  const cal = new Calendar(CAL, { mode: "weekend" });
  const values = Object.assign({}, state);
  const r = compute(tpl, values, cal);
  const orows = o.rows.filter(x => !x.phase);
  let bad = 0;
  const chk = (a, b, m) => { if (a !== b) { bad++; if (bad <= 5) console.log(`  ✗ [${label}] ${m}：系統 ${isoOf(a)}，原圖 ${isoOf(b)}`); } };
  if (orows.length !== r.items.length) { bad++; console.log(`  ✗ [${label}] 工項數 ${r.items.length} ≠ ${orows.length}`); }
  orows.forEach((x, i) => {
    const it = r.items[i]; if (!it) return;
    if (x.name.replace(/（\d 回）/, "") !== it.name) { bad++; console.log(`  ✗ [${label}] 第 ${i + 1} 項名稱：${it.name} ≠ ${x.name}`); }
    if (x.ms != null) { chk(it.date, base + x.ms, it.name); return; }
    chk(it.start, base + x.s, it.name + " 開始");
    chk(it.end, base + x.e - 1, it.name + " 結束");
    if (x.segs) x.segs.forEach((sg, k) => { chk(it.segs[k].start, base + sg.s, it.name + ` 第${k + 1}段開始`); chk(it.segs[k].end, base + sg.e - 1, it.name + ` 第${k + 1}段結束`); });
    if (x.ticks) {
      if (x.ticks.length !== it.ticks.length) { bad++; console.log(`  ✗ [${label}] ${it.name} 次數 ${it.ticks.length} ≠ ${x.ticks.length}`); }
      x.ticks.forEach((t, k) => chk(it.ticks[k], base + t, it.name + ` 第${k + 1}次`));
    }
  });
  o.pays.forEach((p, i) => { const q = r.pays[i]; chk(q.date, base + p.day, p.n + " 請款日"); if (!p.monthly) chk(q.receiveDate, base + p.day + 42, p.n + " 入帳日"); });
  ok(bad === 0, `[${label}] 與原甘特圖所有日期一致`);
}

section("與原甘特圖比對（只避開週六日的舊算法）");
const DEF = Object.fromEntries(CASE.params.map(p => [p.k, p.default]));
compare(DEF, "預設參數");
// 刻意挑末日落在週末、證照晚於決標等情況
const fixed = [
  { sign: "2026-11-05" }, { sign: "2026-11-07" }, { sign: "2026-11-08" },
  { sign: "2027-01-29", rounds: 3, fix: 5 }, { sign: "2026-12-31", permit: 200, bid: 30 },
  { sign: "2027-03-01", review: 0, fix: 0, planRev: 0 }, { sign: "2026-11-02", build: 0, accept: 0, lic: 0, final: 0 },
  { sign: "2028-02-29", permit: 0, bid: 0, toStart: 0 }, { sign: "2026-11-02", bid: 200 },
];
fixed.forEach((f, i) => compare(Object.assign({}, DEF, f), "固定案例 " + (i + 1)));
// 隨機 200 組
let seed = 20261211;
const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
for (let i = 0; i < 200; i++) {
  const s = isoOf(dayOf("2026-01-01") + rnd(900));
  compare({
    sign: s, planRev: rnd(15), review: rnd(30), fix: rnd(12), rounds: 1 + rnd(6), permit: rnd(300), bid: rnd(250),
    toStart: rnd(60), build: rnd(600), accept: rnd(120), lic: rnd(120), final: rnd(150),
    planDays: 14, designDays: 30, insExtra: 90,
  }, "隨機 " + (i + 1));
}

/* ---------- 3. 依契約模式 ---------- */
section("依契約模式（完整辦公日曆）");
{
  const cal = new Calendar(CAL, { mode: "full" });
  const r = compute(CASE, {}, cal);
  const g = id => r.byId[id];
  eq(isoOf(g("plan_submit").end), "2026-11-16", "服務實施計畫書提送期限");
  eq(isoOf(g("design").end), "2026-12-02", "規劃設計完成期限");
  eq(isoOf(g("approve").date), "2027-01-18", "預算書圖核定");
  ok(r.pays.find(p => p.id === "pay_sup").date === g("final_pay").date, "監造費在第 3 期請款");
  // 每個需順延的末日都不是休息日
  for (const it of r.items) {
    if (it.kind === "task" && it.length && it.length.roll) ok(!cal.isRest(it.end), `${it.name} 末日不是休息日`);
    if (it.kind === "periodic" && it.roll) it.ticks.forEach(t => ok(!cal.isRest(t), `${it.name} ${isoOf(t)} 不是休息日`));
  }
  // 技師簽證：5 個工作天，起訖之間恰好 5 個上班日
  const c = g("cert"); let n = 0; for (let d = c.start; d <= c.end; d++) if (!cal.isRest(d)) n++;
  eq(n, 5, "技師簽證執行計畫 5 工作天");
  // 入帳：請款後 30 個工作天
  const p1 = r.pays[0]; n = 0; for (let d = p1.date + 1; d <= p1.receiveDate; d++) if (!cal.isRest(d)) n++;
  eq(n, 30, "第 1 期入帳 30 個工作天");
}

/* ---------- 4. 設定檔檢查 ---------- */
section("設定檔檢查");
{
  const v = validateCase(CASE, CAL);
  eq(v.errors.length, 0, "大村鄉設定檔沒有錯誤：" + v.errors.join("；"));
  eq(v.warnings.length, 0, "大村鄉設定檔沒有提醒：" + v.warnings.join("；"));
  const bad = (mut, want, msg) => { const c = structuredClone(CASE); mut(c); const r = validateCase(c, CAL); ok(r.errors.some(e => e.includes(want)), msg + "（錯誤訊息：" + r.errors.join("；") + "）"); };
  bad(c => c.format = "x", "format", "格式版本錯誤");
  bad(c => c.items.find(i => i.id === "approve").at.ref = "nope", "nope", "參照不存在的工項");
  bad(c => c.items.find(i => i.id === "design").length.n = "$nope", "$nope", "參照不存在的參數");
  bad(c => c.items.push(structuredClone(c.items[0])), "重複", "工項 id 重複");
  bad(c => c.params = c.params.filter(p => p.k !== "sign"), "sign", "缺少簽約日");
  bad(c => { c.items.find(i => i.id === "design").start = { ref: "approve" }; }, "互相參照", "循環參照");
  bad(c => c.items.find(i => i.id === "design").penalty = "zzz", "zzz", "未定義的罰則");
  bad(c => c.contract.stages.plan = 20, "100%", "階段比率合計不是 100%");
  bad(c => c.items.find(i => i.id === "design").length.unit = "day", "unit", "天數單位錯誤");
  const c2 = structuredClone(CASE); c2.pays[0].pct = 10;
  ok(validateCase(c2, CAL).warnings.some(w => w.includes("請款比例")), "請款比例合計不是 100% 會提醒");
}

/* ---------- 5. 金額 ---------- */
section("金額");
{
  const a = payAmounts(CASE);
  eq(a.join(","), "571557,571557,762076,1558790", "各期請款金額（差額由最後一期吸收）");
  eq(a.reduce((x, y) => x + y, 0), 3463980, "請款合計＝服務費");
  const o = overdueRule(CASE);
  eq(o.perDay, 3464, "每日逾期違約金");
  eq([o.caps.plan, o.caps.design, o.caps.supervise].join(","), "69280,311758,311758", "各階段上限");
  eq(overdueAmount(CASE, 8, ["plan", "design"]), 27712, "規劃設計逾期 8 日");
  eq(overdueAmount(CASE, 200, ["design"]), 311758, "逾期金額不超過上限");
}

console.log(`\n結果：${pass} 項通過，${fail} 項失敗`);
process.exit(fail ? 1 : 0);
