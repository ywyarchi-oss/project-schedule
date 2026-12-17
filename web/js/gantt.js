// 甘特圖（沿用原單案甘特圖的外觀）
import { fmt, isoOf } from "./calendar.js";

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
const short = d => fmt(d, false);
const md = d => short(d).slice(5);

/**
 * @param {HTMLElement} box
 * @param {object} r      compute() 結果
 * @param {object} opt    { ppd 每日寬度, today 日數, done: {key:iso}, leftW }
 */
export function renderGantt(box, r, opt = {}) {
  let ppd = opt.ppd || 3;
  const base = r.sign, done = opt.done || {};
  const off = d => d - base;
  let last = 0;
  for (const it of r.items) last = Math.max(last, off(it.end));
  for (const p of r.pays) last = Math.max(last, off(p.date));
  last += 20;
  const leftW = opt.leftW || getComputedStyle(document.documentElement).getPropertyValue("--left").trim() || "330px";
  // 列印：整張圖縮到指定寬度（px），右側留 140 給最後一個標籤
  if (opt.fitWidth) ppd = Math.max(0.4, (opt.fitWidth - parseFloat(leftW) - 140) / last);
  const tw = opt.fitWidth ? Math.floor(opt.fitWidth - parseFloat(leftW)) : Math.ceil(last * ppd) + 220;
  box.innerHTML = "";
  const grid = el("div", "grid"); grid.style.width = `calc(${leftW} + ${tw}px)`;

  const ov = el("div", "overlay"); ov.style.left = leftW; ov.style.width = tw + "px";
  const head = el("div", "row head"); head.appendChild(el("div", "left", "工項 · 期間 · 契約依據"));
  const ht = el("div", "track"); ht.style.width = tw + "px"; head.appendChild(ht);
  const t0 = new Date(base * 86400000); let y = t0.getUTCFullYear(), m = t0.getUTCMonth();
  // 起點在月底時，第一個月太窄，省略它的標籤，改由下一個月標年份，避免字疊在一起
  const firstW = off(Math.round(Date.UTC(y, m + 1, 1) / 86400000)) * ppd;
  const skipFirst = firstW < 60;
  for (let i = 0; i < 80; i++) {
    const d = Math.round(Date.UTC(y, m, 1) / 86400000), o = off(d);
    if (o > last) break;
    const x = Math.max(0, o) * ppd;
    const ln = el("div", "mline"); ln.style.left = x + "px"; ov.appendChild(ln);
    const lab = el("div", "mlabel", (m === 0 || i === 0 || (skipFirst && i === 1)) ? `${y}/${String(m + 1).padStart(2, "0")}` : `${String(m + 1).padStart(2, "0")}月`);
    lab.style.left = x + "px";
    if (ppd < 2 && i > 0 && m % 2 === 1) lab.textContent = "";
    if (skipFirst && i === 0) lab.textContent = "";
    ht.appendChild(lab);
    m++; if (m > 11) { m = 0; y++; }
  }
  if (opt.today != null) { const to = off(opt.today); if (to >= 0 && to <= last) { const td = el("div", "today"); td.style.left = (to * ppd) + "px"; td.title = "今天"; ov.appendChild(td); } }
  grid.appendChild(ov); grid.appendChild(head);

  let phase = null;
  for (const t of r.items) {
    if (t.phase !== phase) {
      phase = t.phase;
      const pr = el("div", "row phase"); pr.appendChild(el("div", "left", esc(phase)));
      const tr0 = el("div", "track"); tr0.style.width = tw + "px"; pr.appendChild(tr0); grid.appendChild(pr);
    }
    const row = el("div", "row");
    const tagCls = t.who === "乙方" ? "tag" : "tag o";
    const isDone = done[t.id];
    const meta = t.kind === "milestone" ? fmt(t.date) : `${short(t.start)} – ${md(t.end)} · ${t.end - t.start + 1} 天`;
    const lc = el("div", "left",
      `<div class="tname">${esc(t.name)}${t.who ? `<span class="${tagCls}">${t.who}</span>` : ""}${isDone ? `<span class="tag ok">✓ ${esc(isDone.slice(5).replace("-", "/"))}</span>` : ""}</div>` +
      `<div class="tmeta">${meta}</div>`);
    if (t.basis) lc.title = t.basis; // 契約依據改成滑鼠提示，畫面比較乾淨
    row.appendChild(lc);
    const tr = el("div", "track"); tr.style.width = tw + "px";
    if (t.kind === "milestone") {
      const d = el("div", "ms" + (t.pay ? " p" : "")); d.style.left = (off(t.date) * ppd + ppd / 2 - 6) + "px"; tr.appendChild(d);
      const lb = el("div", "blabel", esc(t.name) + " " + md(t.date)); lb.style.left = (off(t.date) * ppd + ppd / 2 + 10) + "px"; tr.appendChild(lb);
    } else if (t.kind === "periodic") {
      const band = el("div", "bar light"); band.style.left = (off(t.start) * ppd) + "px"; band.style.width = ((t.end - t.start + 1) * ppd) + "px"; band.style.opacity = ".35"; tr.appendChild(band);
      t.ticks.forEach(k => { const c = el("div", "tick" + (done[t.id + "@" + isoOf(k).slice(0, 7)] ? " done" : "")); c.style.left = (off(k) * ppd - 4) + "px"; c.title = "期限 " + fmt(k); tr.appendChild(c); });
      const lb2 = el("div", "blabel", t.ticks.length + " 次"); lb2.style.left = ((off(t.end) + 1) * ppd + 8) + "px"; tr.appendChild(lb2);
    } else if (t.kind === "cycle") {
      t.segs.forEach(sg => {
        const n = sg.end - sg.start + 1; if (n <= 0) return;
        const b = el("div", "bar" + (sg.who === "甲方" ? " o" : "")); b.style.left = (off(sg.start) * ppd) + "px"; b.style.width = Math.max(2, n * ppd - 1) + "px";
        b.title = `${sg.who}${sg.name} ${short(sg.start)}–${short(sg.end)}`; if (n * ppd > 44) b.textContent = sg.name; tr.appendChild(b);
      });
      const lb3 = el("div", "blabel", (t.end - t.start + 1) + " 天"); lb3.style.left = ((off(t.end) + 1) * ppd + 8) + "px"; tr.appendChild(lb3);
    } else {
      const n = t.end - t.start + 1, w = n * ppd;
      const risk = t.riskIf && r.params[t.riskIf.param] > t.riskIf.gt;
      const b2 = el("div", "bar" + (t.who === "甲方" || t.who === "外部" ? " o" : "") + (risk ? " risk" : "") + (t.light ? " light" : "") + (isDone ? " done" : ""));
      b2.style.left = (off(t.start) * ppd) + "px"; b2.style.width = Math.max(3, w) + "px";
      const txt = esc(t.name) + " · " + n + " 天";
      if (w > txt.length * 11 + 20) { b2.innerHTML = txt; tr.appendChild(b2); }
      else { tr.appendChild(b2); const lb4 = el("div", "blabel", n + " 天" + (risk ? " · 注意期限" : "")); lb4.style.left = ((off(t.end) + 1) * ppd + 8) + "px"; if (risk) lb4.style.color = "var(--risk)"; tr.appendChild(lb4); }
    }
    row.appendChild(tr); grid.appendChild(row);
  }
  box.appendChild(grid);
}
