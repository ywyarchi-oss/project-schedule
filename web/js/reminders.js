// 到期提醒：把一個案件算成「應交期限」清單，供首頁與案件頁使用。
// 案件文件（存在資料庫）：
//   { id, setup: 設定檔, values: {參數覆寫}, owner: 負責同仁, status: "active"|"closed",
//     done: { 期限key: "YYYY-MM-DD" 實際完成日 }, notices: [修正通知], updatedAt }
import { Calendar, dayOf, isoOf } from "./calendar.js";
import { compute } from "./engine.js";
import { overdueAmount, overdueRule } from "./money.js";

/** 修正通知類型：契約設定的類型，再加上內建的「測量／鑽探資料」（每案都有，標 flag: "survey"） */
export const SURVEY_NOTICE = { k: "survey", name: "測量／鑽探資料", unit: "calendar", flag: "survey", basis: "依甲方通知所載期限（甲方要求補充測量、鑽探等資料）" };
export function noticeTypesOf(setup) {
  const list = (setup.noticeTypes || [{ k: "other", name: "其他" }]).slice();
  if (!list.some(t => t.flag === "survey" || t.k === "survey")) {
    const i = list.findIndex(t => t.k === "other");
    list.splice(i < 0 ? list.length : i, 0, SURVEY_NOTICE);
  }
  return list;
}

export function calendarFor(setup, calData) {
  return new Calendar(calData, { mode: setup.calendar?.mode || "full" });
}

/** 已填的實際日期（done 裡屬於工項 id 的部分） */
export function actualDates(doc) {
  const ids = new Set((doc.setup.items || []).map(i => i.id));
  return Object.fromEntries(Object.entries(doc.done || {}).filter(([k, v]) => ids.has(k) && v));
}

/** 依實際日期重算（r），並另算一份完全不含實際日期的原訂進度（base） */
export function computeCase(doc, calData, withBase = false) {
  const cal = calendarFor(doc.setup, calData);
  const r = compute(doc.setup, doc.values || {}, cal, actualDates(doc));
  return withBase ? { cal, r, base: compute(doc.setup, doc.values || {}, cal) } : { cal, r };
}

/** 修正通知的應交日：通知送達次日起算 N 日（或工作天），末日遇休息日順延 */
export function noticeDue(n, setup, cal) {
  const t = noticeTypesOf(setup).find(x => x.k === n.type) || {};
  const start = dayOf(n.notice) + 1;
  const days = Math.max(1, Math.round(Number(n.days) || 1));
  let due = (n.unit || t.unit) === "work" ? cal.addWorkdays(start, days) : start + days - 1;
  // 末日遇休息日是否順延：通知自訂 > 類型設定 > 契約（contract.roll: false＝契約沒有順延條文）
  if ((n.roll ?? t.roll ?? setup.contract?.roll) !== false) due = cal.roll(due);
  return due;
}

/** 全部期限（含已完成）。每筆：{ key, label, due, kind, penalty, stages, done, basis } */
export function deadlines(doc, calData) {
  const { cal, r } = computeCase(doc, calData);
  const done = doc.done || {};
  const out = [];
  const push = (o) => out.push(Object.assign({ done: done[o.key] || null }, o));
  for (const it of r.items) {
    const survey = it.flag === "survey";
    // 測量、鑽探資料提送：不論有沒有設 remind 都列入，里程碑也列
    if ((it.remind || survey) && it.kind === "task") push({ key: it.id, label: it.name, due: it.planEnd ?? it.end, kind: "item", penalty: it.penalty, stages: it.stage, basis: it.basis, flag: it.flag });
    if (survey && it.kind === "milestone") push({ key: it.id, label: it.name, due: it.planEnd ?? it.date, kind: "item", penalty: it.penalty, stages: it.stage, basis: it.basis, flag: it.flag });
    if (it.remind && it.kind === "periodic") it.ticks.forEach(t => push({ key: it.id + "@" + isoOf(t).slice(0, 7), label: it.name.replace(/（每月.*）/, "") + "（" + isoOf(t).slice(0, 7).replace("-", "/") + "）", due: t, kind: "periodic", penalty: it.penalty, stages: it.stage, basis: it.basis }));
    if (it.remindFix && it.kind === "cycle") it.segs.filter(s => s.who === "乙方").forEach((s, i) => push({ key: it.id + "#fix" + (i + 1), label: `${it.name}：第 ${i + 1} 次修正（預估）`, due: s.end, kind: "item", penalty: it.penalty, stages: it.stage, basis: it.basis, estimate: true }));
  }
  for (const n of doc.notices || []) {
    const t = noticeTypesOf(doc.setup).find(x => x.k === n.type) || {};
    out.push({ flag: t.flag, key: "notice:" + n.id, label: (n.name || t.name || "修正通知") + (n.label ? "（" + n.label + "）" : ""), due: noticeDue(n, doc.setup, cal), kind: "notice", penalty: t.penalty, stages: t.stage, basis: t.basis, done: n.submittedOn || null, notice: n });
  }
  for (const p of r.pays) out.push({ key: "pay:" + p.id, label: p.name + " 可請款", due: p.date, kind: "pay", basis: p.cond, done: done["pay:" + p.id] || null });
  out.sort((a, b) => a.due - b.due);
  return { list: out, r, cal };
}

/** 逾期試算：dailyRate → 依天數與上限；dailyFixed → 每日定額；doc → 每次定額（催告後另計） */
export function penaltyFor(doc, d, today) {
  const late = today - d.due;
  if (late <= 0 || d.done || !d.penalty) return null;
  const p = doc.setup.penalties?.[d.penalty];
  if (!p) return null;
  if (p.type === "dailyRate") return { amount: overdueAmount(doc.setup, late, d.stages, doc.values || {}), text: `每日 ${p.rate}%` };
  if (p.type === "dailyFixed") {
    // capOverdue：併入逾期違約金上限（例：「逾期違約金總額（含逾期未改正之違約金）以契約價金總額 20% 為上限」）
    let amount = p.amount * late;
    const cap = p.capOverdue ? overdueRule(doc.setup, doc.values || {})?.capTotal : null;
    if (cap != null) amount = Math.min(amount, cap);
    return { amount, text: `每日 ${p.amount.toLocaleString("en-US")} 元` };
  }
  if (p.type === "doc") return { amount: p.perTime, text: `每次 ${p.perTime.toLocaleString("en-US")} 元，催告後每日 ${(p.afterNoticePerDay || 0).toLocaleString("en-US")} 元` };
  return null;
}

/** 首頁提醒：未完成、已逾期或 withinDays 天內到期（請款節點只在到期當天前後顯示）；測量／鑽探資料（flag: "survey"）不論多久以後都列出 */
export function upcoming(doc, calData, today, withinDays = 7) {
  const { list } = deadlines(doc, calData);
  return list.filter(d => !d.done && (d.due <= today + withinDays || d.flag === "survey") && (d.kind !== "pay" || d.due >= today - 30))
    .map(d => Object.assign(d, { left: d.due - today, penaltyNow: penaltyFor(doc, d, today) }));
}

/** 下一個未完成的乙方期限（不含請款） */
export function nextDeadline(doc, calData, today) {
  const { list } = deadlines(doc, calData);
  const open = list.filter(d => !d.done && d.kind !== "pay");
  return open.find(d => d.due < today) || open.find(d => d.due >= today) || null;
}

/**
 * 頁面上方的繳交提醒：所有進行中案件裡，到期日前 days 天起（含當天）及已逾期、尚未完成的繳交項目。
 * 請款節點不算（不是要繳交的東西）。回傳依到期日排序：[{ c 案件, d 期限 }]
 */
export function submitAlerts(cases, calData, today, days = 2) {
  const out = [];
  for (const c of cases) {
    if ((c.status || "active") !== "active") continue;
    let list;
    try { list = upcoming(c, calData, today, days); } catch { continue; }
    for (const d of list) if (d.kind !== "pay" && d.due <= today + days) out.push({ c, d });
  }
  return out.sort((a, b) => a.d.due - b.d.due);
}

export function todayDay(now = new Date()) {
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
}
