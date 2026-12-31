// 案件設定檔檢查：匯入前、Claude 轉換契約後都要跑。
// 回傳 { errors: [...], warnings: [...] }；errors 不是空的就不能匯入。
import { dayOf, Calendar } from "./calendar.js";
import { compute, requiredDates } from "./engine.js";

export const FORMAT = "schedule-case/1";
const KINDS = ["milestone", "task", "cycle", "periodic"];
const UNITS = ["calendar", "work"];
const WHO = ["乙方", "甲方", "外部", "雙方"];
const STAGES = ["study", "plan", "design", "supervise", "other"];
const TAGS = ["契約", "假設", "待確認"];

export function validateCase(c, calData) {
  const errors = [], warnings = [];
  const E = m => errors.push(m), W = m => warnings.push(m);
  if (!c || typeof c !== "object") return { errors: ["不是 JSON 物件"], warnings };
  if (c.format !== FORMAT) E(`format 應為 "${FORMAT}"`);
  if (!c.case?.name) E("缺少 case.name（案名）");
  if (!c.case?.owner) W("缺少 case.owner（甲方）");
  if (!c.contract?.title) W("缺少 contract.title（契約名稱）");
  if (c.contract && c.contract.fee != null && !(c.contract.fee >= 0)) E("contract.fee 必須是數字");
  if (c.contract?.stages) {
    const s = Object.values(c.contract.stages).reduce((a, b) => a + b, 0);
    if (Math.abs(s - 100) > 0.001) E(`contract.stages 各階段比率合計 ${s}%，應為 100%`);
  }

  // 參數
  const params = new Map();
  for (const p of c.params || []) {
    if (!p.k) { E("參數缺少 k"); continue; }
    if (params.has(p.k)) E(`參數 ${p.k} 重複`);
    params.set(p.k, p);
    if (p.type === "date") {
      if (p.default != null) E(`日期參數 ${p.k} 不可有預設值（日期一律由使用者填，避免誤用其他日期）`);
      if (p.fallback && !(p.fallback.ref || p.fallback.max || p.fallback.min)) E(`日期參數 ${p.k}：fallback 要寫成點（例 { "ref": "$sign" }）`);
      if (p.fallback?.ref === "$" + p.k) E(`日期參數 ${p.k}：fallback 不可參照自己`);
    }
    else if (p.type !== "bool" && typeof p.default !== "number") E(`參數 ${p.k} 的預設值應為數字`);
    if (p.tag && !TAGS.includes(p.tag)) W(`參數 ${p.k} 的 tag「${p.tag}」不是 契約／假設／待確認`);
  }
  if (!params.has("sign") || params.get("sign").type !== "date") E("必須有日期參數 sign（簽約日）");
  if (!params.has("award") || params.get("award").type !== "date") W("建議有日期參數 award（決標日），沒有用到也可留作紀錄");

  // 工項
  const ids = new Set();
  for (const it of c.items || []) {
    if (!it.id) { E("有工項缺少 id"); continue; }
    if (ids.has(it.id)) E(`工項 id ${it.id} 重複`);
    ids.add(it.id);
  }
  const where = it => `工項 ${it.id}（${it.name || "未命名"}）`;
  function chkTerm(t, w) {
    if (t == null || typeof t === "number") return;
    if (typeof t === "string") { if (!t.startsWith("$") || !params.has(t.slice(1))) E(`${w}：參數 ${t} 不存在`); return; }
    if (Array.isArray(t)) return t.forEach(x => chkTerm(x, w));
    if (t.neg != null) return chkTerm(t.neg, w);
    if (t.p != null) { if (!params.has(t.p)) E(`${w}：參數 ${t.p} 不存在`); return; }
    E(`${w}：無法解讀的天數 ${JSON.stringify(t)}`);
  }
  function chkPoint(s, w) {
    if (!s || typeof s !== "object") return E(`${w}：缺少日期參照`);
    if (s.max || s.min) return (s.max || s.min).forEach(x => chkPoint(x, w));
    if (!s.ref) return E(`${w}：日期參照缺少 ref`);
    if (s.ref.startsWith("$")) { const p = params.get(s.ref.slice(1)); if (!p || p.type !== "date") E(`${w}：${s.ref} 不是日期參數`); }
    else if (!ids.has(s.ref)) E(`${w}：參照的工項 ${s.ref} 不存在`);
    if (s.at && !["start", "end"].includes(s.at)) E(`${w}：at 應為 start 或 end`);
    chkTerm(s.offset, w);
  }
  function chkLen(L, w) {
    if (!L || typeof L !== "object") return E(`${w}：缺少天數規則`);
    chkTerm(L.n, w);
    if (L.unit && !UNITS.includes(L.unit)) E(`${w}：unit 應為 calendar 或 work`);
  }
  const penaltyKeys = new Set(Object.keys(c.penalties || {}));
  for (const it of c.items || []) {
    const w = where(it);
    if (!it.name) E(`${w}：缺少名稱`);
    if (!it.phase) W(`${w}：缺少 phase（階段標題）`);
    if (!KINDS.includes(it.kind)) { E(`${w}：kind 應為 ${KINDS.join("／")}`); continue; }
    if (it.flag != null && it.flag !== "survey") E(`${w}：flag 只能是 survey（測量／鑽探資料）`);
    if (it.flag === "survey" && !["task", "milestone"].includes(it.kind)) E(`${w}：測量／鑽探資料要用 task 或 milestone`);
    if (it.who && !WHO.includes(it.who)) W(`${w}：who「${it.who}」不是 ${WHO.join("／")}`);
    for (const s of [].concat(it.stage || [])) if (!STAGES.includes(s)) E(`${w}：stage「${s}」應為 ${STAGES.join("／")}`);
    if (it.penalty && !penaltyKeys.has(it.penalty)) E(`${w}：penalty「${it.penalty}」在 penalties 裡沒有定義`);
    if (!it.basis) W(`${w}：缺少契約依據 basis`);
    if (it.kind === "milestone") chkPoint(it.at, w);
    if (it.kind === "task") { chkPoint(it.start, w); if (it.end) chkPoint(it.end, w); else chkLen(it.length, w); }
    if (it.kind === "cycle") { chkPoint(it.start, w); chkTerm(it.rounds, w); chkLen(it.review, w); chkLen(it.fix, w); }
    if (it.kind === "periodic") { chkPoint(it.start, w); chkPoint(it.end, w); if (!(it.monthDay >= 1 && it.monthDay <= 28)) E(`${w}：monthDay 應為 1～28`); }
  }

  // 請款
  let pct = 0;
  for (const p of c.pays || []) {
    const w = `請款 ${p.name || p.id}`;
    if (!(typeof p.pct === "number")) E(`${w}：pct 必須是數字`); else pct += p.pct;
    chkPoint(p.at, w);
    (p.receive || []).forEach(L => chkLen(L, w));
    if (p.group && !["design", "supervise"].includes(p.group)) E(`${w}：group 應為 design（規劃設計費）或 supervise（監造費）`);
  }
  if (c.pays?.length && Math.abs(pct - 100) > 0.001) W(`請款比例合計 ${pct}%，不是 100%（若有另案請款或不分期，請確認）`);

  // 罰則
  const pen = c.penalties || {};
  for (const [k, v] of Object.entries(pen)) {
    if (k === "caps") continue;
    if (!v.type) E(`罰則 ${k}：缺少 type`);
    if (v.type === "dailyRate" && !(v.rate > 0)) E(`罰則 ${k}：rate 必須大於 0`);
    if (v.type === "doc" && !(v.perTime >= 0)) E(`罰則 ${k}：perTime 必須是數字`);
    if (v.type === "dailyFixed" && !(v.amount > 0)) E(`罰則 ${k}：amount 必須大於 0`);
    if (v.type === "dailyRate" && v.base && !["total", "stage"].includes(v.base)) E(`罰則 ${k}：base 只能是 total 或 stage`);
  }

  for (const p of c.pending || []) if (!p.text) E("待確認項目缺少 text");

  // 試算一次，確認沒有循環參照或其他錯誤
  if (!errors.length) {
    try {
      const trial = Object.fromEntries(requiredDates(c).map(k => [k, "2027-03-01"])); // 試算用的假日期
      const r = compute(c, trial, new Calendar(calData, { mode: c.calendar?.mode || "full" }));
      for (const it of r.items) if (it.end < it.start - 1) W(`工項 ${it.id} 結束日早於開始日`);
    } catch (e) { E("試算失敗：" + e.message); }
  }
  return { errors, warnings };
}
