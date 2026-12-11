// 金額：各階段價金、各期請款金額、違約金。
// 規則：四捨五入至元；請款比例合計 100% 時，差額由最後一期吸收。

export function stageAmounts(c) {
  const fee = c.contract?.fee, st = c.contract?.stages || {};
  if (!(fee > 0)) return null;
  const out = {};
  for (const [k, v] of Object.entries(st)) out[k] = Math.round(fee * v / 100);
  return out;
}

export function payAmounts(c) {
  const fee = c.contract?.fee;
  const pays = c.pays || [];
  if (!(fee > 0)) return pays.map(() => null);
  const amt = pays.map(p => Math.round(fee * p.pct / 100));
  const pct = pays.reduce((s, p) => s + p.pct, 0);
  if (Math.abs(pct - 100) < 0.001 && amt.length) amt[amt.length - 1] += fee - amt.reduce((a, b) => a + b, 0);
  return amt;
}

/** 逾期違約金：每日金額與各階段上限 */
export function overdueRule(c) {
  const fee = c.contract?.fee, d = c.penalties?.daily;
  if (!(fee > 0) || !d) return null;
  const perDay = Math.round(fee * d.rate / 100);
  const st = stageAmounts(c) || {};
  const pctCap = c.penalties?.caps?.overdue?.pctOfStage;
  const caps = {};
  if (pctCap) for (const [k, v] of Object.entries(st)) caps[k] = Math.round(v * pctCap / 100);
  return { perDay, caps };
}

/** 逾期 days 天、屬於 stages 階段時的違約金（以上限中最小者為準） */
export function overdueAmount(c, days, stages) {
  const r = overdueRule(c);
  if (!r || days <= 0) return 0;
  let amt = r.perDay * days;
  const caps = [].concat(stages || []).map(s => r.caps[s]).filter(x => x != null);
  if (caps.length) amt = Math.min(amt, caps.reduce((a, b) => a + b, 0));
  return amt;
}

export function money(n) { return n == null ? "—" : Math.round(n).toLocaleString("en-US"); }
