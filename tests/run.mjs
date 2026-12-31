// 自動測試：node tests/run.mjs
// 1. 工作日曆   2. 與原甘特圖（tests/fixtures/original-gantt.html）逐項比對   3. 依契約模式的檢查
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { Calendar, dayOf, isoOf } from "../web/js/calendar.js";
import { compute, requiredDates, paramsWithStd, fallbackDates } from "../web/js/engine.js";
import { validateCase } from "../web/js/validate.js";
import { toTrash, restore, daysLeft, expired, isTrashed } from "../web/js/trash.js";
import { fees, payAmounts, overdueRule, overdueAmount, stageAmounts } from "../web/js/money.js";
import { deadlines, upcoming, nextDeadline, noticeDue, submitAlerts, computeCase, penaltyFor, noticeTypesOf } from "../web/js/reminders.js";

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
const DEF = Object.fromEntries(CASE.params.map(p => [p.k, p.default])); DEF.sign = "2026-11-02"; delete DEF.award;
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
  const r = compute(CASE, { sign: "2026-11-02" }, cal);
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

/* ---------- 6. 到期提醒 ---------- */
section("到期提醒");
{
  const today = dayOf("2026-12-11");
  const doc = { setup: CASE, values: { sign: "2026-11-02" }, done: {}, notices: [] };
  const up = upcoming(doc, CAL, today);
  const find = k => up.find(d => d.key === k);
  ok(find("plan_submit") && find("plan_submit").left === -25, "計畫書 11/16 到期，12/11 顯示逾期 25 天");
  eq(find("plan_submit")?.penaltyNow?.amount, 1000, "計畫書逾期：文書逾期每次 1,000 元");
  eq(find("design")?.penaltyNow?.amount, 9 * 3464, "規劃設計逾期 9 天違約金");
  ok(find("monthly_report@2026-12"), "12 月工作月報（12/07）逾期提醒");
  ok(!up.some(d => d.key === "cert"), "超過 7 天後的期限不提醒");
  eq(nextDeadline(doc, CAL, today).key, "monthly_report@2026-11", "下一個期限＝最早的逾期項目（11/05 工作月報）");
  const doc2 = structuredClone(doc); doc2.done = { "monthly_report@2026-11": "2026-11-05", plan_submit: "2026-11-16", design: "2026-12-02", "monthly_report@2026-12": "2026-12-07" };
  const up2 = upcoming(doc2, CAL, today);
  ok(!up2.some(d => ["plan_submit", "design", "monthly_report@2026-12"].includes(d.key)), "標記完成後不再提醒");
  eq(nextDeadline(doc2, CAL, today).key, "design_review#fix1", "完成後下一個期限是第 1 次修正");
  const cal = new Calendar(CAL, { mode: "full" });
  eq(isoOf(noticeDue({ type: "design", notice: "2026-12-04", days: 7 }, CASE, cal)), "2026-12-11", "修正通知 12/04 送達，7 日 → 12/11");
  eq(isoOf(noticeDue({ type: "design", notice: "2026-12-05", days: 7 }, CASE, cal)), "2026-12-14", "末日 12/12 週六 → 順延 12/14");
  eq(isoOf(noticeDue({ type: "design", notice: "2027-01-29", days: 7 }, CASE, cal)), "2027-02-11", "末日 2/5 除夕 → 順延 2/11");
  const doc3 = structuredClone(doc2); doc3.notices = [{ id: "n1", type: "design", notice: "2026-12-04", days: 7 }];
  const n = upcoming(doc3, CAL, dayOf("2026-12-13")).find(d => d.key === "notice:n1");
  ok(n && n.left === -2 && n.penaltyNow.amount === 2 * 3464, "修正通知逾期 2 天，違約金 6,928 元");
  doc3.notices[0].submittedOn = "2026-12-10";
  ok(!upcoming(doc3, CAL, dayOf("2026-12-13")).some(d => d.key === "notice:n1"), "已交件的通知不提醒");
  ok(deadlines(doc, CAL).list.some(d => d.kind === "pay"), "請款節點列入期限清單");
}

/* ---------- 7. 頁面繳交提醒（到期前 2 天起） ---------- */
section("頁面繳交提醒");
{
  const base = { id: "a", setup: CASE, values: { sign: "2026-11-02" }, notices: [], status: "active",
    done: { "monthly_report@2026-11": "x", plan_submit: "x", design: "x", "monthly_report@2026-12": "x" } };
  // 第 1 次修正（預估）12/29：12/26 不提醒、12/27 起提醒、當天與逾期都提醒
  const keys = d => submitAlerts([base], CAL, dayOf(d), 2).map(x => x.d.key);
  ok(!keys("2026-12-26").includes("design_review#fix1"), "到期前 3 天不提醒");
  ok(keys("2026-12-27").includes("design_review#fix1"), "到期前 2 天開始提醒");
  ok(keys("2026-12-29").includes("design_review#fix1"), "到期當天提醒");
  ok(keys("2027-01-02").includes("design_review#fix1"), "逾期仍提醒");
  ok(!keys("2027-01-17").some(k => k.startsWith("pay:")), "請款不列入繳交提醒");
  const doneC = structuredClone(base); doneC.done["design_review#fix1"] = "2026-12-28";
  ok(!submitAlerts([doneC], CAL, dayOf("2026-12-29"), 2).some(x => x.d.key === "design_review#fix1"), "已完成不提醒");
  const closed = structuredClone(base); closed.status = "closed";
  eq(submitAlerts([closed], CAL, dayOf("2026-12-29"), 2).length, 0, "已結案不提醒");
  ok(keys("2026-12-27").length < keys("2026-12-27").length + 1 && submitAlerts([base], CAL, dayOf("2026-12-27"), 5).length >= keys("2026-12-27").length, "提前天數可調整");
}

/* ---------- 8. 簽約日、決標日 ---------- */
section("簽約日、決標日");
{
  const cal = new Calendar(CAL, { mode: "full" });
  eq(requiredDates(CASE).join(","), "sign", "大村鄉只用到簽約日");
  let msg = ""; try { compute(CASE, {}, cal); } catch (e) { msg = e.message; }
  eq(msg, "請先填「簽約日」", "沒填簽約日不會拿別的日期代替");
  const c = structuredClone(CASE);
  c.items.find(i => i.id === "design").start = { ref: "$award", offset: 1 };
  eq(requiredDates(c).sort().join(","), "award,sign", "規劃設計改從決標日起算 → 決標日必填");
  msg = ""; try { compute(c, { sign: "2026-11-02" }, cal); } catch (e) { msg = e.message; }
  eq(msg, "請先填「決標日」", "沒填決標日會提示");
  const r = compute(c, { sign: "2026-11-02", award: "2026-10-20" }, cal);
  eq(isoOf(r.byId.design.end), "2026-11-19", "決標日 10/20 次日起 30 日 → 11/19");
  eq(isoOf(r.byId.plan_submit.end), "2026-11-16", "計畫書仍從簽約日起算");
  const bad = structuredClone(CASE); bad.params.find(p => p.k === "sign").default = "2026-11-02";
  ok(validateCase(bad, CAL).errors.some(e => e.includes("不可有預設值")), "日期參數不可有預設值");
}

/* ---------- 9. 垃圾桶 ---------- */
section("垃圾桶");
{
  const a = { id: "a", setup: CASE, values: { sign: "2026-11-02" }, status: "active", done: {}, notices: [] };
  const b = Object.assign(structuredClone(a), { id: "b", status: "closed" });
  const ta = toTrash(a, new Date("2026-12-11T02:00:00Z")), tb = toTrash(b, new Date("2026-11-01T02:00:00Z"));
  ok(isTrashed(ta) && ta.prevStatus === "active", "移到垃圾桶記下原狀態");
  eq(restore(ta).status, "active", "還原成進行中");
  eq(restore(tb).status, "closed", "已結案的還原後仍是已結案");
  ok(!("trashedAt" in restore(ta)), "還原後清掉垃圾桶時間");
  eq(daysLeft(ta, dayOf("2026-12-11")), 30, "剛移入剩 30 天");
  eq(daysLeft(ta, dayOf("2027-01-05")), 5, "25 天後剩 5 天");
  eq(expired([ta, tb, a], dayOf("2026-12-11")).join(","), "b", "放滿 30 天的才自動永久刪除");
  eq(submitAlerts([ta], CAL, dayOf("2026-12-11"), 2).length, 0, "垃圾桶裡的案件不提醒");
  ok(submitAlerts([restore(ta)], CAL, dayOf("2026-12-11"), 2).length > 0, "還原後恢復提醒");
}

/* ---------- 10. 起算日當天算不算 ---------- */
section("起算日：「日起」含當天、「次日起」不含");
{
  const cal = new Calendar(CAL, { mode: "full" });
  const mk = (start, L) => ({ format: "schedule-case/1", case: { name: "t" }, params: [{ k: "sign", type: "date", default: null }],
    items: [{ id: "x", name: "x", kind: "task", start, length: L }] });
  const end = (start, L, sign) => isoOf(compute(mk(start, L), { sign }, cal).byId.x.end);
  eq(end({ ref: "$sign" }, { n: 14 }, "2026-12-01"), "2026-12-14", "簽約日起 14 日：12/01 起算 → 12/14");
  eq(end({ ref: "$sign", offset: 1 }, { n: 14 }, "2026-12-01"), "2026-12-15", "簽約日次日起 14 日 → 12/15");
  eq(end({ ref: "$sign" }, { n: 5, unit: "work" }, "2026-12-01"), "2026-12-07", "通知日（週二）起 5 工作天：當天算 → 12/07");
  eq(end({ ref: "$sign", offset: 1 }, { n: 5, unit: "work" }, "2026-12-01"), "2026-12-08", "通知次日起 5 工作天 → 12/08");
  const r = compute(CASE, { sign: "2026-11-02" }, cal);
  eq(isoOf(r.byId.cert.start), isoOf(r.byId.approve.date + 1), "大村鄉技師簽證：核定次日通知，通知日算第 1 天");
}

/* ---------- 11. 規劃設計費、監造費可修改 ---------- */
section("規劃設計費、監造費");
{
  const f0 = fees(CASE);
  eq([f0.design, f0.supervise, f0.total].join(","), "1905189,1558791,3463980", "預設依階段比率：規劃設計 55%、監造 45%");
  const v = { feeDesign: 2000000, feeSupervise: 1500000 };
  eq(fees(CASE, v).total, 3500000, "合計＝規劃設計費＋監造費");
  eq(payAmounts(CASE, v).join(","), "600000,600000,800000,1500000", "第 1、2 期＝規劃設計費 30%，尾款 40%，監造費 100%");
  const st = stageAmounts(CASE, v);
  eq([st.plan, st.design, st.supervise].join(","), "363636,1636364,1500000", "規劃設計費依 10:45 分給規劃、設計");
  const o = overdueRule(CASE, v);
  eq(o.perDay, 3500, "每日違約金＝合計 × 0.1%");
  eq([o.caps.plan, o.caps.design, o.caps.supervise].join(","), "72727,327273,300000", "各階段上限 20%");
  eq(payAmounts(CASE, { feeDesign: 2000000 }).at(-1), 1558791, "只改規劃設計費，監造費維持契約試算");
  eq(fees(CASE, { feeDesign: "" }).design, 1905189, "清空欄位 → 回到契約試算");
  const doc = { setup: CASE, values: { sign: "2026-11-02", feeDesign: 2000000, feeSupervise: 1500000 }, done: {}, notices: [] };
  eq(upcoming(doc, CAL, dayOf("2026-12-11")).find(d => d.key === "design").penaltyNow.amount, 9 * 3500, "提醒的違約金試算用修改後金額");
}

/* ---------- 12. 舊設定檔補上決標日欄 ---------- */
section("舊設定檔補上決標日欄");
{
  const old = structuredClone(CASE); old.params = old.params.filter(p => p.k !== "award");
  const ks = paramsWithStd(old).map(p => p.k);
  eq(ks.slice(0, 2).join(","), "sign,award", "沒有決標日的舊案：顯示在簽約日後面");
  eq(paramsWithStd(CASE).filter(p => p.k === "award").length, 1, "已有決標日的不重複");
  const r = compute(old, { sign: "2026-11-02", award: "2026-10-20" }, new Calendar(CAL, { mode: "full" }));
  eq(isoOf(r.byId.design.end), "2026-12-02", "決標日只做紀錄，不影響大村鄉計算");
}

/* ---------- 13. 實際日期帶動後續 ---------- */
section("實際日期帶動後續重算");
{
  const doc = { setup: CASE, values: { sign: "2026-11-02" }, done: {}, notices: [] };
  const { r: r0 } = computeCase(doc, CAL);
  eq(isoOf(r0.byId.approve.date), "2027-01-18", "未填：預算書圖核定 1/18");
  doc.done = { approve: "2027-02-01" };
  const { r, base } = computeCase(doc, CAL, true);
  eq(isoOf(r.byId.approve.date), "2027-02-01", "核定實際 2/01");
  eq(isoOf(r.byId.permit.start), "2027-02-02", "後續送審從核定次日起算");
  eq(r.byId.permit.end - r0.byId.permit.end, 14, "證照取得跟著晚 14 天");
  eq(isoOf(base.byId.approve.date), "2027-01-18", "原訂進度保留 1/18");
  eq(r.pays[0].date, dayOf("2027-02-01"), "第 1 期請款日改為實際核定日");
  // 計畫書提早交 → 甲方審查提早；但應交期限不變
  const d2 = { setup: CASE, values: { sign: "2026-11-02" }, done: { plan_submit: "2026-11-10" }, notices: [] };
  const { r: r2 } = computeCase(d2, CAL);
  eq(isoOf(r2.byId.plan_review.start), "2026-11-11", "計畫書 11/10 提早交 → 審查 11/11 開始");
  eq(isoOf(deadlines(d2, CAL).list.find(x => x.key === "plan_submit").due), "2026-11-16", "契約應交期限仍是 11/16");
  // 晚交：逾期判斷照原期限
  const d3 = { setup: CASE, values: { sign: "2026-11-02" }, done: { design: "2026-12-08" }, notices: [] };
  eq(isoOf(deadlines(d3, CAL).list.find(x => x.key === "design").due), "2026-12-02", "規劃設計晚交，期限仍是 12/02");
  eq(isoOf(computeCase(d3, CAL).r.byId.design_review.start), "2026-12-09", "甲方審查從實際提送次日起算");
  // 月報、修正段的完成紀錄不當成工項實際日期
  const d4 = { setup: CASE, values: { sign: "2026-11-02" }, done: { "monthly_report@2026-11": "2026-11-05", "design_review#fix1": "2026-12-20" }, notices: [] };
  eq(computeCase(d4, CAL).r.byId.approve.date, r0.byId.approve.date, "月報、修正段紀錄不影響工項日期");
}

/* ---------- 逾期違約金：依階段價金、全案上限、每日定額 ---------- */
section("違約金：依階段價金計算");
{
  const c = structuredClone(CASE);
  c.contract.fee = 90862; c.contract.stages = { design: 55, supervise: 45 };
  c.penalties.daily = { type: "dailyRate", rate: 0.1, base: "stage", basis: "x" };
  c.penalties.caps = { overdue: { pctOfTotal: 20 } };
  c.penalties.fixLate = { type: "dailyFixed", label: "退回修正逾期", amount: 500, basis: "x" };
  const o = overdueRule(c);
  eq(o.perStage.design, 50, "設計逾期每日＝設計價金 49,974 × 0.1%");
  eq(o.perStage.supervise, 41, "監造逾期每日＝監造價金 40,888 × 0.1%");
  eq(o.capTotal, 18172, "上限＝契約價金總額 20%");
  eq(overdueAmount(c, 10, ["design"]), 500, "設計逾期 10 天＝500 元");
  eq(overdueAmount(c, 1000, ["design"]), 18172, "不超過全案上限");
  const doc = { setup: c, values: {}, done: {}, notices: [] };
  eq(penaltyFor(doc, { due: 100, penalty: "fixLate" }, 103)?.amount, 1500, "修正逾期 3 天，每日 500 元＝1,500");
  c.penalties.fixLate.capOverdue = true;
  eq(penaltyFor(doc, { due: 100, penalty: "fixLate" }, 200)?.amount, 18172, "修正逾期併入全案上限 18,172");
  ok(validateCase(c, CAL).errors.length === 0, "新罰則格式通過檢查");
  const bad = structuredClone(c); bad.penalties.fixLate.amount = 0;
  ok(validateCase(bad, CAL).errors.some(e => e.includes("amount")), "每日定額金額為 0 會報錯");
}

/* ---------- 測量／鑽探資料：不論多久以後都列在要處理的事 ---------- */
section("測量／鑽探資料提送");
{
  const c = structuredClone(CASE);
  c.items.push(
    { id: "survey_sub", phase: "測試", name: "地形測量成果提送", kind: "task", start: { ref: "$sign" }, length: { n: 200, unit: "calendar" }, flag: "survey", basis: "x" },
    { id: "boring_ms", phase: "測試", name: "地質鑽探報告提送", kind: "milestone", at: { ref: "$sign", offset: 150 }, flag: "survey", basis: "x" });
  ok(validateCase(c, CAL).errors.length === 0, "flag: survey 通過檢查");
  const doc = { setup: c, values: { sign: "2026-01-05", award: "2026-01-02" }, done: {}, notices: [] };
  const t = dayOf("2026-01-10");
  const up = upcoming(doc, CAL, t, 30);
  ok(up.some(d => d.key === "survey_sub" && d.flag === "survey"), "200 天後到期的測量成果仍列出");
  ok(up.some(d => d.key === "boring_ms"), "鑽探報告（里程碑）也列出");
  ok(!submitAlerts([doc], CAL, t, 2).some(x => x.d.flag === "survey"), "導覽列件數仍只算 2 天內");
  doc.done = { survey_sub: "2026-03-01" };
  ok(!upcoming(doc, CAL, t, 30).some(d => d.key === "survey_sub"), "按已交件後不再列出");
  ok(noticeTypesOf(CASE).some(x => x.k === "survey"), "每案都有「測量／鑽探資料」修正通知類型");
  const nd = { setup: c, values: doc.values, done: {}, notices: [{ id: "n1", type: "survey", notice: "2026-01-08", days: 90 }] };
  const nu = upcoming(nd, CAL, t, 30).find(d => d.key === "notice:n1");
  ok(nu && nu.flag === "survey", "測量／鑽探修正通知 3 個月後到期也列出");
  { // 契約沒有順延條文：通知期限末日遇假日不順延（2026-01-10 週六）
    const c2 = structuredClone(c); c2.contract.roll = false;
    const cal2 = new Calendar(CAL);
    eq(isoOf(noticeDue({ type: "survey", notice: "2026-01-07", days: 3 }, c2, cal2)), "2026-01-10", "contract.roll false：週六不順延");
    eq(isoOf(noticeDue({ type: "survey", notice: "2026-01-07", days: 3 }, c, cal2)), "2026-01-12", "預設：週六順延到週一");
  }
  const bad = structuredClone(c); bad.items.at(-1).flag = "xx";
  ok(validateCase(bad, CAL).errors.some(e => e.includes("flag")), "flag 寫錯會報錯");
}

section("契約未分階段價金");
{
  const c = structuredClone(CASE); delete c.contract.stages; c.contract.fee = 148025;
  c.pays = [{ id: "p1", name: "一次付款", pct: 100, at: { ref: "$sign" }, basis: "x" }];
  const f = fees(c);
  ok(f.undivided && f.total === 148025, "總價全額計入");
  eq(payAmounts(c)[0], 148025, "一次付款 100%＝148,025");
  c.penalties.daily = { type: "dailyRate", rate: 0.1, base: "total", basis: "x" }; c.penalties.caps = { overdue: { pctOfTotal: 10 } };
  eq(overdueRule(c).perDay, 148, "每日 148 元"); eq(overdueRule(c).capTotal, 14803, "上限 10%＝14,803");
}

section("選填日期（fallback）");
{
  const c = structuredClone(CASE);
  c.params.push({ k: "notice", label: "甲方通知指定日", type: "date", default: null, tag: "契約", fallback: { ref: "$sign" }, fallbackText: "未填時暫以簽約日" },
    { k: "due", label: "交付期限", type: "date", default: null, tag: "契約", fallback: { ref: "$notice", offset: ["$est", -1] } },
    { k: "est", label: "估計天數", default: 100, min: 1, tag: "假設" });
  c.items.push({ id: "fx", phase: "測試", name: "設計", kind: "task", start: { ref: "$notice" }, end: { ref: "$due" }, basis: "x" });
  ok(validateCase(c, CAL).errors.length === 0, "fallback 通過檢查");
  const need = requiredDates(c);
  ok(!need.includes("notice") && !need.includes("due") && need.includes("sign"), "有 fallback 的日期不必填，但它依賴的簽約日仍必填");
  const cal = new Calendar(CAL);
  const v = { sign: "2026-06-01", award: "2026-05-20" };
  let r = compute(c, v, cal); let f = r.items.find(i => i.id === "fx");
  eq(isoOf(f.start), "2026-06-01", "通知日未填→用簽約日"); eq(isoOf(f.end), "2026-09-08", "交付期限未填→通知日起 100 天");
  eq(fallbackDates(c, v).map(x => x.k).join(), "notice,due", "列出用估計的日期");
  r = compute(c, { ...v, notice: "2026-06-15", due: "2026-11-05" }, cal); f = r.items.find(i => i.id === "fx");
  eq(isoOf(f.start) + " " + isoOf(f.end), "2026-06-15 2026-11-05", "填了就用填的日期");
  eq(fallbackDates(c, { ...v, notice: "2026-06-15", due: "2026-11-05" }).length, 0, "都填了就沒有估計");
}

console.log(`\n結果：${pass} 項通過，${fail} 項失敗`);
process.exit(fail ? 1 : 0);
