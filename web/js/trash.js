// 垃圾桶：刪除案件先移到垃圾桶（status: "trashed"），可還原；放滿 KEEP_DAYS 天自動永久刪除。
export const KEEP_DAYS = 30;

const dayOfIso = iso => Math.floor(Date.parse(iso) / 86400000);

export function isTrashed(c) { return c.status === "trashed"; }

/** 移到垃圾桶：記下原本狀態與時間 */
export function toTrash(c, now = new Date()) {
  const x = structuredClone(c);
  if (x.status !== "trashed") x.prevStatus = x.status || "active";
  x.status = "trashed";
  x.trashedAt = now.toISOString();
  return x;
}

/** 從垃圾桶還原到原本的狀態（進行中或已結案） */
export function restore(c) {
  const x = structuredClone(c);
  x.status = x.prevStatus === "closed" ? "closed" : "active";
  delete x.prevStatus; delete x.trashedAt;
  return x;
}

/** 還剩幾天會被自動永久刪除 */
export function daysLeft(c, today) {
  if (!isTrashed(c) || !c.trashedAt) return KEEP_DAYS;
  return KEEP_DAYS - (today - dayOfIso(c.trashedAt));
}

/** 已放滿 KEEP_DAYS 天、該永久刪除的案件 id */
export function expired(cases, today) {
  return cases.filter(c => isTrashed(c) && c.trashedAt && daysLeft(c, today) <= 0).map(c => c.id);
}
