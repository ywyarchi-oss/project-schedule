// 原甘特圖的算法：只避開週六日、乙方修正不順延、技師簽證以 7 日曆天估、入帳 +42 日、監造費每月請款
export function compatCase(CASE) {
  const c = structuredClone(CASE);
  c.calendar.mode = "weekend";
  const by = Object.fromEntries(c.items.map(i => [i.id, i]));
  by.plan_fix.length.roll = false;
  by.design_review.fix.roll = false;
  by.cert.start.offset = 1; by.cert.length = { n: 7, unit: "calendar" };
  by.asbuilt.length.roll = false;
  by.site_report.roll = false;
  by.monthly_report.roll = false;
  for (const p of c.pays) p.receive = [{ n: 42, unit: "calendar" }];
  const sup = c.pays.find(p => p.id === "pay_sup");
  sup.at = { ref: "start_work" }; sup.monthly = true;
  return c;
}
