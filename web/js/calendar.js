// 工作日曆：日期以「日數」（1970-01-01 起算的整數）運算，避免時區問題。
// mode "full"   ：週六、日＋辦公日曆表放假日為休息日（依契約）
// mode "weekend"：只有週六、日為休息日（原甘特圖的算法）

export const DAY = 86400000;
const WD = "日一二三四五六";

export function dayOf(iso) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(iso || "").trim());
  if (!m) throw new Error("日期格式錯誤：" + iso);
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY);
}
export function isoOf(d) {
  const t = new Date(d * DAY);
  return t.getUTCFullYear() + "-" + String(t.getUTCMonth() + 1).padStart(2, "0") + "-" + String(t.getUTCDate()).padStart(2, "0");
}
export function weekday(d) { return (((d + 4) % 7) + 7) % 7; } // 0=日
export function fmt(d, withWeekday = true) {
  const s = isoOf(d).replace(/-/g, "/");
  return withWeekday ? s + "（" + WD[weekday(d)] + "）" : s;
}
export function ymd(d) { const t = new Date(d * DAY); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]; }
export function dayFromYMD(y, m, dd) { return Math.round(Date.UTC(y, m - 1, dd) / DAY); }

export class Calendar {
  /**
   * @param {object} data  tw-gov.json 的內容
   * @param {object} opt   { mode: "full" | "weekend", extraHolidays: [[iso,name]], extraWorkdays: [[iso,name]] }
   */
  constructor(data = { years: {} }, opt = {}) {
    this.mode = opt.mode || "full";
    this.holidays = new Map();
    this.workdays = new Map();
    this.years = new Set();
    for (const [y, v] of Object.entries(data.years || {})) {
      this.years.add(+y);
      for (const [iso, name] of v.holidays || []) this.holidays.set(dayOf(iso), name);
      for (const [iso, name] of v.workdays || []) this.workdays.set(dayOf(iso), name);
    }
    for (const [iso, name] of opt.extraHolidays || []) this.holidays.set(dayOf(iso), name);
    for (const [iso, name] of opt.extraWorkdays || []) this.workdays.set(dayOf(iso), name);
    this.missing = new Set(); // 用到但尚未匯入辦公日曆的年份
  }
  _note(d) {
    if (this.mode !== "full") return;
    const y = ymd(d)[0];
    if (!this.years.has(y)) this.missing.add(y);
  }
  /** 是否為休息日（星期日、依法放假之紀念日或其他休息日） */
  isRest(d) {
    this._note(d);
    if (this.mode === "full") {
      if (this.workdays.has(d)) return false;
      if (this.holidays.has(d)) return true;
    }
    const w = weekday(d);
    return w === 0 || w === 6;
  }
  /** 休息日的名稱（週六、日或節日） */
  restName(d) {
    if (this.mode === "full" && this.holidays.has(d)) return this.holidays.get(d);
    const w = weekday(d);
    return w === 0 ? "星期日" : w === 6 ? "星期六" : "";
  }
  /** 末日遇休息日，以次日代之（可能連續順延） */
  roll(d) {
    let n = 0;
    while (this.isRest(d) && n < 60) { d++; n++; }
    return d;
  }
  /** 從 start（含）起數第 n 個工作天；n=0 回傳 start-1 */
  addWorkdays(start, n) {
    if (n <= 0) return start - 1;
    let d = start - 1, c = 0, guard = 0;
    while (c < n && guard < 4000) { d++; guard++; if (!this.isRest(d)) c++; }
    return d;
  }
  /** start 到 end（含）之間的休息日清單 */
  restDaysBetween(start, end) {
    const out = [];
    for (let d = start; d <= end; d++) if (this.isRest(d)) out.push(d);
    return out;
  }
}
