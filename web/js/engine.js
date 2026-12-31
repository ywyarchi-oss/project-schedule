// 規則計算引擎：把「案件設定檔」裡的工項規則算成日期。
// 所有日期以日數（見 calendar.js）表示；輸出時再轉成文字。
//
// 設定檔重點（完整說明見 docs/設定檔格式.md）：
//   params : [{ k, label, default, unit, tag, min, max, type }]
//   items  : 工項，依 kind 分：
//     milestone : { at: 點 }
//     task      : { start: 點, length: 長度 } 或 { start: 點, end: 點 }
//     cycle     : { start: 點, rounds: 項, review: 長度, fix: 長度 }   甲方審查＋乙方修正循環
//     periodic  : { start: 點, end: 點, monthDay: 5, roll }           每月固定日（如月報）
//   pays   : [{ id, name, cond, pct, at: 點, monthly, receive: [長度,...] }]
//
//   點   = { ref: "工項id" | "$參數", at: "start"|"end", offset: 項 }
//        | { max: [點,...] } | { min: [點,...] }
//   長度 = { n: 項, unit: "calendar"|"work", roll: true|false, min }
//   項   = 數字 | "$參數" | { p: "參數", min, max } | { neg: 項 } | [項, 項, ...]（相加）

import { dayOf, isoOf, fmt } from "./calendar.js";

export function normalizeParams(defs, values = {}) {
  const p = {};
  for (const d of defs) {
    let v = values[d.k] ?? d.default;
    if (d.type === "date") {
      // 日期一律由使用者填；沒填或格式錯 → null（用到時會提示要填）
      try { dayOf(v); } catch { v = null; }
      p[d.k] = v;
      continue;
    }
    if (d.type === "bool") { p[d.k] = !!v; continue; }
    let n = Math.round(Number(v));
    if (!isFinite(n)) n = 0;
    if (d.min != null) n = Math.max(d.min, n);
    if (d.max != null) n = Math.min(d.max, n);
    p[d.k] = n;
  }
  return p;
}

/** 每案固定有的日期欄位：舊設定檔沒有時補上（放在簽約日後面） */
export const STD_DATES = [
  { k: "sign", label: "簽約日", type: "date", default: null, tag: "契約", hint: "使用者填" },
  { k: "award", label: "決標日", type: "date", default: null, tag: "契約", hint: "本契約沒有從決標日起算的期限，僅供紀錄" },
];
export function paramsWithStd(tpl) {
  const ps = (tpl.params || []).slice();
  STD_DATES.forEach((d, i) => { if (!ps.some(p => p.k === d.k)) ps.splice(Math.min(i, ps.length), 0, d); });
  return ps;
}

/** 設定檔裡被規則用到的日期參數（例如 sign、award），匯入時必填 */
export function requiredDates(tpl) {
  const used = new Set();
  const ps = (tpl.params || []).filter(p => p.type === "date");
  const dates = new Set(ps.map(p => p.k));
  const optional = new Set(ps.filter(p => p.fallback).map(p => p.k)); // 有 fallback 的日期可不填
  JSON.stringify([tpl.items, tpl.pays, ps.map(p => p.fallback)], (k, v) => { if (k === "ref" && typeof v === "string" && v.startsWith("$") && dates.has(v.slice(1))) used.add(v.slice(1)); return v; });
  return [...used].filter(k => !optional.has(k));
}

/** 沒填、改用 fallback 估計的日期參數：[{ k, label, hint }] */
export function fallbackDates(tpl, values = {}) {
  const P = normalizeParams(tpl.params || [], values);
  return (tpl.params || []).filter(p => p.type === "date" && p.fallback && !P[p.k]).map(p => ({ k: p.k, label: p.label, hint: p.fallbackText || "" }));
}

export class MissingDate extends Error {
  constructor(param) { super(`請先填「${param.label || param.k}」`); this.param = param.k; }
}

/**
 * @param actual { 工項id: "YYYY-MM-DD" } 實際日期：里程碑＝實際發生日（如核定日），工項＝實際完成日。
 *               有填的工項以實際日期為準，參照它的後續工項跟著重算；原本算出的日期留在 planEnd。
 */
export function compute(tpl, values, cal, actual = {}) {
  const P = normalizeParams(tpl.params || [], values);
  const pdef = Object.fromEntries((tpl.params || []).map(d => [d.k, d]));
  const items = tpl.items || [];
  const byId = Object.fromEntries(items.map(it => [it.id, it]));
  const res = {};      // id → 計算結果
  const busy = new Set();
  const notes = [];    // 末日順延等說明

  function term(t) {
    if (t == null) return 0;
    if (typeof t === "number") return t;
    if (typeof t === "string") {
      if (!t.startsWith("$")) throw new Error("無法解讀：" + t);
      const k = t.slice(1);
      if (!(k in P)) throw new Error("找不到參數：" + k);
      return P[k];
    }
    if (Array.isArray(t)) return t.reduce((s, x) => s + term(x), 0);
    if (t.neg != null) return -term(t.neg);
    if (t.p != null) {
      let v = term("$" + t.p);
      if (t.min != null) v = Math.max(t.min, v);
      if (t.max != null) v = Math.min(t.max, v);
      return v;
    }
    throw new Error("無法解讀：" + JSON.stringify(t));
  }

  function point(s) {
    if (s.max) return Math.max(...s.max.map(point));
    if (s.min) return Math.min(...s.min.map(point));
    let base;
    if (s.ref.startsWith("$")) {
      const k = s.ref.slice(1);
      if (!P[k] && pdef[k]?.fallback) base = point(pdef[k].fallback); // 選填日期沒填：用估計
      else if (!P[k]) throw new MissingDate(pdef[k] || { k });
      else base = dayOf(P[k]);
    }
    else {
      const r = get(s.ref);
      base = (s.at === "start") ? r.start : r.end;
    }
    return base + term(s.offset);
  }

  // 依長度規則算末日；回傳 { end, rolledFrom }
  function span(start, L, label) {
    let n = term(L.n);
    if (L.min != null) n = Math.max(L.min, n);
    if (n <= 0) return { end: start - 1, n: 0 };
    let end = L.unit === "work" ? cal.addWorkdays(start, n) : start + n - 1;
    let rolledFrom = null;
    if (L.roll) {
      const r = cal.roll(end);
      if (r !== end) {
        rolledFrom = end;
        notes.push({ item: label, from: end, to: r, reason: cal.restName(end) });
        end = r;
      }
    }
    return { end, n, rolledFrom };
  }

  function get(id) {
    if (res[id]) return res[id];
    const it = byId[id];
    if (!it) throw new Error("找不到工項：" + id);
    if (busy.has(id)) throw new Error("工項互相參照：" + id);
    busy.add(id);
    let r;
    switch (it.kind) {
      case "milestone": {
        const d = point(it.at);
        r = { start: d, end: d, date: d };
        break;
      }
      case "task": {
        const s = point(it.start);
        if (it.end) r = { start: s, end: Math.max(s, point(it.end)) };
        else { const sp = span(s, it.length, it.name); r = { start: s, end: sp.end, rolledFrom: sp.rolledFrom }; }
        break;
      }
      case "cycle": {
        const segs = [];
        let cur = point(it.start);
        const rounds = term(it.rounds);
        const push = (L, who, nm) => {
          const sp = span(cur, L, it.name + "：" + nm);
          segs.push({ start: cur, end: sp.end, who, name: nm, rolledFrom: sp.rolledFrom });
          cur = sp.end + 1;
        };
        for (let i = 0; i < rounds; i++) { push(it.review, "甲方", "審查"); push(it.fix, "乙方", "修正"); }
        push(it.review, "甲方", "審查");
        r = { start: segs[0].start, end: cur - 1, segs };
        break;
      }
      case "periodic": {
        const s = point(it.start), e = point(it.end);
        const ticks = [];
        const t0 = new Date(s * 86400000);
        let y = t0.getUTCFullYear(), m = t0.getUTCMonth();
        for (let g = 0; g < 240; g++) {
          const d = Math.round(Date.UTC(y, m, it.monthDay) / 86400000);
          if (d > e) break;
          if (d > s) {
            const due = it.roll ? cal.roll(d) : d;
            if (due !== d) notes.push({ item: it.name, from: d, to: due, reason: cal.restName(d) });
            ticks.push(due);
          }
          m++; if (m > 11) { m = 0; y++; }
        }
        r = { start: s, end: e, ticks };
        break;
      }
      default: throw new Error("未知的工項類型：" + it.kind);
    }
    const act = actual && actual[id];
    if (act && it.kind !== "periodic") {
      let d = null; try { d = dayOf(act); } catch {}
      if (d != null) {
        r.planEnd = r.end; r.actual = true;
        if (it.kind === "milestone") { r.start = r.end = r.date = d; }
        else { r.end = d; if (r.start > d) r.start = d; }
      }
    }
    busy.delete(id);
    res[id] = r;
    return r;
  }

  const out = items.map(it => Object.assign({}, it, get(it.id)));

  const pays = (tpl.pays || []).map(py => {
    const d = point(py.at);
    let recv = d;
    for (const L of py.receive || []) recv = span(recv + 1, L, py.name + "入帳").end;
    return Object.assign({}, py, { date: d, receiveDate: recv });
  });

  return {
    params: P,
    sign: P.sign ? dayOf(P.sign) : Math.min(...out.map(x => x.start)),
    items: out,
    byId: Object.fromEntries(out.map(x => [x.id, x])),
    pays,
    notes,
    missingYears: [...cal.missing].sort(),
  };
}

/** 工項表（給「複製到 Excel」與測試用） */
export function toRows(r) {
  return r.items.map(it => ({
    id: it.id, phase: it.phase, name: it.name, kind: it.kind, who: it.who || "",
    start: isoOf(it.start), end: isoOf(it.end),
    days: it.kind === "milestone" ? 0 : it.end - it.start + 1,
    basis: it.basis || "",
  }));
}

export { fmt, isoOf };
