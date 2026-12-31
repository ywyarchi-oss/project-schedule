// 金額：規劃設計費、監造費、各階段價金、各期請款金額、違約金。
// 規則：四捨五入至元；請款比例合計 100% 時，差額由最後一期吸收。
// 規劃設計費、監造費可在案件頁修改（values.feeDesign、values.feeSupervise）；沒改就由 contract.fee × 階段比率算出。

const DESIGN_STAGES = ["study", "plan", "design", "other"];
const num = v => (v === "" || v == null || !isFinite(Number(v))) ? null : Math.round(Number(v));

/** 規劃設計費、監造費、合計 */
export function fees(c, values = {}) {
  const st = c.contract?.stages || {}, fee = c.contract?.fee;
  // 契約沒有分階段價金（只有一個總價）：整筆放在 design，畫面顯示「服務費（未分階段）」
  const undivided = !Object.keys(st).length;
  const dShare = undivided ? 100 : DESIGN_STAGES.reduce((s, k) => s + (st[k] || 0), 0);
  const sShare = st.supervise || 0;
  const defD = fee > 0 ? Math.round(fee * dShare / 100) : null;
  const defS = fee > 0 ? fee - defD : null;
  const design = num(values.feeDesign) ?? defD;
  const supervise = sShare ? (num(values.feeSupervise) ?? defS) : 0;
  const total = design == null && !supervise ? null : (design || 0) + (supervise || 0);
  return { design, supervise, total, dShare, sShare, undivided, defDesign: defD, defSupervise: sShare ? defS : 0,
    edited: num(values.feeDesign) != null || num(values.feeSupervise) != null };
}

/** 各階段價金：規劃設計費依階段比率分給可行性研究／規劃／設計，監造費歸監造 */
export function stageAmounts(c, values = {}) {
  const f = fees(c, values), st = c.contract?.stages || {};
  if (f.total == null) return null;
  const out = {};
  const ds = DESIGN_STAGES.filter(k => st[k]);
  let left = f.design || 0;
  ds.forEach((k, i) => { const v = i === ds.length - 1 ? left : Math.round((f.design || 0) * st[k] / f.dShare); out[k] = v; left -= v; });
  if (st.supervise) out.supervise = f.supervise || 0;
  return out;
}

/** 各期請款金額。pay.group = "supervise" 用監造費，其他用規劃設計費；pct 為占全部服務費的比例 */
export function payAmounts(c, values = {}) {
  const f = fees(c, values), pays = c.pays || [];
  if (f.total == null) return pays.map(() => null);
  const amt = pays.map(p => p.group === "supervise"
    ? (f.sShare ? Math.round((f.supervise || 0) * p.pct / f.sShare) : 0)
    : (f.dShare ? Math.round((f.design || 0) * p.pct / f.dShare) : 0));
  const pct = pays.reduce((s, p) => s + p.pct, 0);
  if (Math.abs(pct - 100) < 0.001 && amt.length) amt[amt.length - 1] += f.total - amt.reduce((a, b) => a + b, 0);
  return amt;
}

/** 逾期違約金規則。
 *  base "total"：每日＝契約價金總額 × rate%；base "stage"：每日＝逾期工作所屬階段價金 × rate%（perStage）。
 *  上限：caps.overdue.pctOfStage（各階段價金 × %）或 pctOfTotal（契約價金總額 × %）。 */
export function overdueRule(c, values = {}) {
  const f = fees(c, values), d = c.penalties?.daily;
  if (!(f.total > 0) || !d) return null;
  const st = stageAmounts(c, values) || {};
  const byStage = d.base === "stage";
  const perStage = {};
  if (byStage) for (const [k, v] of Object.entries(st)) perStage[k] = Math.round(v * d.rate / 100);
  const perDay = byStage ? null : Math.round(f.total * d.rate / 100);
  const cap = c.penalties?.caps?.overdue || {};
  const caps = {};
  if (cap.pctOfStage) for (const [k, v] of Object.entries(st)) caps[k] = Math.round(v * cap.pctOfStage / 100);
  const capTotal = cap.pctOfTotal ? Math.round(f.total * cap.pctOfTotal / 100) : null;
  return { perDay, perStage, byStage, caps, capTotal };
}

/** 逾期 days 天、屬於 stages 階段時的違約金（不超過上限） */
export function overdueAmount(c, days, stages, values = {}) {
  const r = overdueRule(c, values);
  if (!r || days <= 0) return 0;
  const ss = [].concat(stages || []);
  let perDay = r.perDay;
  if (r.byStage) {
    const vals = ss.map(s => r.perStage[s]).filter(x => x != null);
    perDay = vals.length ? vals.reduce((a, b) => a + b, 0) : Object.values(r.perStage).reduce((a, b) => a + b, 0);
  }
  let amt = perDay * days;
  const caps = ss.map(s => r.caps[s]).filter(x => x != null);
  if (caps.length) amt = Math.min(amt, caps.reduce((a, b) => a + b, 0));
  if (r.capTotal != null) amt = Math.min(amt, r.capTotal);
  return amt;
}

export function money(n) { return n == null ? "—" : Math.round(n).toLocaleString("en-US"); }
