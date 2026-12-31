// 工程時程管理系統：畫面
import { fmt, isoOf, dayOf } from "./calendar.js";
import { toRows, requiredDates, MissingDate, paramsWithStd, fallbackDates } from "./engine.js";
import { validateCase } from "./validate.js";
import { fees, payAmounts, overdueRule, stageAmounts, money } from "./money.js";
import { calendarFor, computeCase, deadlines, upcoming, nextDeadline, penaltyFor, noticeDue, todayDay, submitAlerts, noticeTypesOf } from "./reminders.js";
import { renderGantt } from "./gantt.js";
import { createStore } from "./store.js";
import { KEEP_DAYS, isTrashed, toTrash, restore, daysLeft, expired } from "./trash.js";
import { ALLOWED_EMAIL } from "./firebase-config.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const S = { remindDays: 2, alertOpen: true, store: null, user: null, cases: [], team: [], CAL: null, ppd: 3, loaded: false, caseId: null, draft: null };
const STAGE = { study: "可行性研究", plan: "規劃", design: "設計", supervise: "監造", other: "其他" };
const TAG = { "契約": "c", "假設": "a", "待確認": "q" };
const today = () => todayDay();
const todayIso = () => isoOf(today());

const when = l => l < 0 ? `逾期 ${-l} 天` : l === 0 ? "今天到期" : l === 1 ? "明天到期" : l === 2 ? "後天到期" : `${l} 天後`;
// 要處理的事：上面日期（含星期），下面剩幾天
const whenBox = (due, l, cls, pay) => `<span class="todo-when ${cls}"><span class="tw-d">${fmt(due).slice(5)}</span>${pay ? "" : `<span class="tw-l">${when(l)}</span>`}</span>`;
// 里程碑就是使用者填的日期（簽約日、決標日、甲方通知指定日…）本身：不必再填實際日期
const isFixedDateMs = it => it.kind === "milestone" && it.at && typeof it.at.ref === "string" && it.at.ref.startsWith("$") && !it.at.offset;
// 「要處理的事」列出多少天內的期限
const TODO_DAYS = 30;
const whenCls = (l, soon = 3) => l < 0 ? "left-late" : l <= soon ? "left-soon" : "left-ok";
function toast(t) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2600); }
function leftText(left, done) {
  if (done) return `<span class="left-done">已完成 ${esc(done.slice(5).replace("-", "/"))}</span>`;
  if (left < 0) return `<span class="left-late">逾期 ${-left} 天</span>`;
  if (left === 0) return `<span class="left-late">今天到期</span>`;
  if (left <= 3) return `<span class="left-soon">剩 ${left} 天</span>`;
  return `<span class="left-ok">剩 ${left} 天</span>`;
}
const kindTag = (k, flag) => flag === "survey" ? '<span class="kind survey">測量／鑽探</span>' : ({ item: '<span class="kind">期限</span>', periodic: '<span class="kind">月報</span>', notice: '<span class="kind notice">修正通知</span>', pay: '<span class="kind pay">請款</span>' }[k] || "");
const byId = id => S.cases.find(c => c.id === id);

/* ---------------- 啟動 ---------------- */
async function boot() {
  S.CAL = await (await fetch("data/calendar/tw-gov.json")).json();
  S.store = await createStore();
  if (S.store.ready) S.store.ready.catch(e => { S.fatal = true; showError({ message: "無法連到 Firebase（" + e.message + "）。請檢查網路後重新整理頁面" }); });
  S.store.onAuth((u, err) => {
    S.user = u;
    if (err) toast(err);
    renderWho();
    if (u && !S.subscribed) {
      S.subscribed = true;
      S.store.subscribe(list => { S.cases = list; S.loaded = true; purgeExpired(); navTrash(); route(true); }, e => showError(e));
      S.store.subscribeTeam(t => { S.team = t; if (location.hash.startsWith("#/settings")) route(); });
      S.store.subscribeSettings(v => { S.remindDays = Number.isFinite(v.remindDays) ? v.remindDays : 2; renderAlert(); if (location.hash.startsWith("#/settings")) route(); });
    }
    route();
  });
  window.addEventListener("hashchange", () => { window.scrollTo(0, 0); route(); });
}
function showError(e) {
  $("#app").innerHTML = `<div class="warn"><b>無法讀取資料</b><span>${esc(e.code || e.message)}。請確認是用事務所共用帳號登入，或重新整理頁面。</span></div>`;
}
function renderWho() {
  const w = $("#who");
  if (!S.store) return;
  if (S.store.mode === "local") w.innerHTML = `<span class="badge local" title="資料只存在這台電腦的瀏覽器">單機試用</span>`;
  else if (S.user) w.innerHTML = `<span class="badge cloud">雲端</span><span>${esc(S.user.email)}</span><button class="mini" id="logout">登出</button>`;
  else w.innerHTML = "";
  const lo = $("#logout"); if (lo) lo.onclick = () => S.store.signOut();
}

/* ---------------- 路由 ---------------- */
function route(fromData) {
  if (S.fatal) return;
  if (!(location.hash || "").startsWith("#/print/")) { document.body.classList.remove("printmode"); document.documentElement.classList.remove("printmode"); S.printed = null; }
  renderAlert();
  const h = location.hash || "#/";
  document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", h === "#/" ? a.dataset.r === "home" : h.startsWith("#/" + a.dataset.r)));
  if (!S.user) return renderLogin();
  if (!S.loaded) { $("#app").innerHTML = '<p class="muted">讀取資料中…</p>'; return; }
  const m = h.match(/^#\/case\/([^/]+)(?:\/(\w+))?/);
  if (m) return renderCase(m[1], m[2], fromData);
  S.caseId = null;
  if (h.startsWith("#/new")) { if (!fromData) renderNew(); return; }
  if (h.startsWith("#/settings")) return renderSettings();
  if (h.startsWith("#/trash")) return renderTrash();
  const pm = h.match(/^#\/print\/([^?]+)(?:\?size=(A3|A4))?/);
  if (pm) return renderPrint(pm[1], pm[2] || "A3", fromData);
  renderHome();
}

/* ---------------- 垃圾桶 ---------------- */
function navTrash() {
  const n = S.cases.filter(isTrashed).length;
  $("#navTrash").textContent = n ? `垃圾桶（${n}）` : "垃圾桶";
}
function purgeExpired() {
  if (S.purging) return;
  const ids = expired(S.cases, today());
  if (!ids.length) return;
  S.purging = true;
  Promise.all(ids.map(id => S.store.deleteCase(id))).catch(() => {}).finally(() => { S.purging = false; });
}
async function trashCase(id) {
  try { await S.store.saveCase(toTrash(byId(id))); toast("已移到垃圾桶，" + KEEP_DAYS + " 天內可以還原"); location.hash = "#/"; }
  catch (e) { toast("移到垃圾桶失敗：" + (e.code || e.message) + "。請確認是用共用帳號登入。"); }
}
async function restoreCase(id, go) {
  try { await S.store.saveCase(restore(byId(id))); toast("已還原"); if (go) location.hash = "#/case/" + id; }
  catch (e) { toast("還原失敗：" + (e.code || e.message)); }
}
function purgeButton(b, id) {
  if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定永久刪除？再按一次"; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ""; b.textContent = "永久刪除"; } }, 4000); return; }
  b.disabled = true;
  S.store.deleteCase(id).then(() => toast("已永久刪除"), e => { b.disabled = false; toast("刪除失敗：" + (e.code || e.message)); });
}
function renderTrash() {
  const t = today();
  const list = S.cases.filter(isTrashed).sort((a, b) => (b.trashedAt || "").localeCompare(a.trashedAt || ""));
  let h = `<h1>垃圾桶</h1><p class="sub">刪除的案件會先放在這裡，${KEEP_DAYS} 天內可以還原；放滿 ${KEEP_DAYS} 天會自動永久刪除。垃圾桶裡的案件不會出現在總覽與提醒。</p><section class="card">`;
  if (!list.length) h += `<p class="empty">垃圾桶是空的。</p>`;
  else {
    h += `<div class="tablewrap"><table class="stack"><thead><tr><th>案名</th><th>甲方</th><th>移到垃圾桶</th><th>自動刪除</th><th></th></tr></thead><tbody>`;
    for (const c of list) {
      const left = daysLeft(c, t);
      h += `<tr><td data-l="案名"><a href="#/case/${c.id}">${esc(c.setup.case.name)}</a></td><td data-l="甲方">${esc(c.setup.case.owner || "")}</td>
        <td data-l="移入" class="num nowrap">${c.trashedAt ? fmt(Math.floor(Date.parse(c.trashedAt) / 86400000)) : "—"}</td>
        <td data-l="自動刪除" class="nowrap">${left <= 1 ? '<span class="left-late">今天</span>' : `<span class="${left <= 7 ? "left-soon" : "left-ok"}">${left} 天後</span>`}</td>
        <td data-l="" class="nowrap"><button class="mini primary" data-restore="${c.id}">還原</button> <button class="mini danger" data-purge="${c.id}">永久刪除</button></td></tr>`;
    }
    h += `</tbody></table></div>`;
  }
  $("#app").innerHTML = h + `</section>`;
  $("#app").querySelectorAll("[data-restore]").forEach(b => b.onclick = () => { b.disabled = true; restoreCase(b.dataset.restore); });
  $("#app").querySelectorAll("[data-purge]").forEach(b => b.onclick = () => purgeButton(b, b.dataset.purge));
}

/* ---------------- 繳交提醒：導覽列件數＋分頁標題 ---------------- */
function renderAlert() {
  const badge = $("#navBadge");
  $("#alert").innerHTML = "";
  if (!S.user || !S.loaded || !S.CAL) { badge.hidden = true; document.title = "工程時程管理系統"; return; }
  const list = submitAlerts(S.cases, S.CAL, today(), S.remindDays);
  const late = list.filter(x => x.d.due < today()).length;
  document.title = (list.length ? `(${list.length}) ` : "") + "工程時程管理系統";
  badge.hidden = !list.length;
  badge.textContent = list.length;
  badge.classList.toggle("late", late > 0);
  badge.title = list.length ? `${list.length} 項要繳交（${late} 項已逾期），到期前 ${S.remindDays} 天起提醒` : "";
}

function renderLogin() {
  $("#app").innerHTML = `<div class="card login"><h1>工程時程管理系統</h1>
    <p class="sub">請用事務所共用的 Google 帳號登入${ALLOWED_EMAIL ? `（${esc(ALLOWED_EMAIL)}）` : ""}。</p>
    <p><button class="primary" id="login">以 Google 帳號登入</button></p></div>`;
  $("#login").onclick = () => S.store.signIn().catch(e => toast("登入失敗：" + (e.code || e.message)));
}

/* ---------------- 總覽 ---------------- */
function caseProgress(c, t) {
  try {
    const { r } = computeCase(c, S.CAL), act = c.done || {};
    const ms = r.items.filter(i => i.kind === "milestone");
    const n = ms.filter(m => act[m.id] || m.date < t).length;
    return { n, total: ms.length };
  } catch { return null; }
}
function renderHome() {
  const t = today();
  const fOwner = S.fOwner || "", fStatus = S.fStatus || "active";
  const cases = S.cases.filter(c => !isTrashed(c) && (fStatus === "all" || (c.status || "active") === fStatus) && (!fOwner || c.owner === fOwner))
    .sort((a, b) => (a.setup.case.name || "").localeCompare(b.setup.case.name || "", "zh-Hant"));
  const groups = [];
  const missing = new Set();
  for (const c of cases) {
    if ((c.status || "active") !== "active") continue;
    try {
      const items = upcoming(c, S.CAL, t, TODO_DAYS).sort((a, b) => a.due - b.due);
      if (items.length) groups.push({ c, items, first: items[0].due });
      computeCase(c, S.CAL).r.missingYears.forEach(y => missing.add(y));
    } catch (e) { groups.push({ c, err: e.message, first: -1e9 }); }
  }
  groups.sort((a, b) => a.first - b.first);
  const owners = [...new Set([...S.team, ...S.cases.map(c => c.owner).filter(Boolean)])];
  const nAll = groups.reduce((s, g) => s + (g.items?.filter(d => d.kind !== "pay").length || 0), 0);
  const nLate = groups.reduce((s, g) => s + (g.items?.filter(d => d.kind !== "pay" && d.left < 0).length || 0), 0);

  let h = `<div class="row2"><div><h1>總覽</h1><p class="sub">今天 ${fmt(t)}・進行中 ${S.cases.filter(c => !isTrashed(c) && (c.status || "active") === "active").length} 案</p></div><span class="spacer"></span>
    <select id="fOwner" aria-label="負責"><option value="">全部負責同仁</option>${owners.map(o => `<option ${o === fOwner ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>
    <select id="fStatus" aria-label="狀態"><option value="active" ${fStatus === "active" ? "selected" : ""}>進行中</option><option value="closed" ${fStatus === "closed" ? "selected" : ""}>已結案</option><option value="all" ${fStatus === "all" ? "selected" : ""}>全部</option></select></div>`;
  if (S.store.mode === "local") h += `<div class="warn note"><b>單機試用</b><span>目前資料只存在這台電腦的瀏覽器，換電腦或清除瀏覽器資料就看不到。</span></div>`;

  h += `<section class="card"><div class="row2"><h2 style="margin:0">要處理的事</h2><span class="small muted">已逾期與 1 個月內${nAll ? `・共 ${nAll} 項${nLate ? `，<span class="left-late">${nLate} 項逾期</span>` : ""}` : ""}</span></div>`;
  if (!S.cases.length) h += `<p class="empty">還沒有案件。把新案契約交給 Claude 轉成設定檔，再到「新增案件」匯入。</p>`;
  else if (!groups.length) h += `<p class="empty">1 個月內沒有要處理的事。</p>`;
  else for (const g of groups) {
    h += `<div class="grp"><div class="grp-h"><a href="#/case/${g.c.id}">${esc(g.c.setup.case.name)}</a><span class="muted small">${esc(g.c.owner || "")}</span></div>`;
    if (g.err) { h += `<div class="todo-row late"><span class="todo-what">${esc(g.err)}，請到案件的「設定與契約」填入。</span></div></div>`; continue; }
    for (const d of g.items) {
      const pay = d.kind === "pay";
      h += `<div class="todo-row${d.left < 0 && !pay ? " late" : ""}${d.flag === "survey" ? " survey" : ""}">${whenBox(d.due, d.left, pay ? "left-ok" : whenCls(d.left, S.remindDays), pay)}
        <span class="todo-what" title="${esc(d.basis || "")}">${kindTag(d.kind, d.flag)} ${esc(d.label)}${d.penaltyNow ? `<span class="left-late small num">　違約金試算 ${money(d.penaltyNow.amount)} 元</span>` : ""}</span>
        <button class="mini" data-done="${g.c.id}|${esc(d.key)}">${pay ? "已請款" : "已交件"}</button></div>`;
    }
    h += `</div>`;
  }
  h += `</section>`;

  h += `<section class="card"><h2>案件</h2>`;
  if (!cases.length) h += `<p class="empty">沒有符合條件的案件。</p>`;
  else {
    h += `<div class="tablewrap"><table class="stack"><thead><tr><th>案名</th><th>負責</th><th>進度</th><th>下一個期限</th><th class="r">服務費</th></tr></thead><tbody>`;
    for (const c of cases) {
      let nd = null; try { nd = nextDeadline(c, S.CAL, t); } catch {}
      const pg = caseProgress(c, t);
      h += `<tr class="click" data-go="${c.id}"><td data-l="案名"><div><b>${esc(c.setup.case.name)}</b><div class="tbasis" style="display:block">${esc(c.setup.case.owner || "")}${(c.status || "active") === "closed" ? "・已結案" : ""}</div></div></td><td data-l="負責">${esc(c.owner || "—")}</td>
        <td data-l="進度">${pg ? `<div class="pbar" title="里程碑 ${pg.n} / ${pg.total}"><i style="width:${Math.round(pg.n / pg.total * 100)}%"></i></div><span class="small muted num">${pg.n} / ${pg.total}</span>` : "—"}</td>
        <td data-l="下一個期限">${nd ? "<div>" + esc(nd.label) + `<div class="tmeta">${fmt(nd.due)}・<span class="${whenCls(nd.due - t)}">${when(nd.due - t)}</span></div></div>` : "—"}</td>
        <td data-l="服務費" class="r num">${money(fees(c.setup, c.values).total)}</td></tr>`;
    }
    h += `</tbody></table></div>`;
  }
  h += `</section>`;
  if (missing.size) h += `<p class="small muted">尚未匯入 ${[...missing].sort().join("、")} 年的政府辦公日曆，這些年份只避開週六、日；人事總處公告後請 Claude 更新。</p>`;
  $("#app").innerHTML = h;
  $("#fOwner").onchange = e => { S.fOwner = e.target.value; renderHome(); };
  $("#fStatus").onchange = e => { S.fStatus = e.target.value; renderHome(); };
  $("#app").querySelectorAll("[data-go]").forEach(tr => tr.onclick = () => location.hash = "#/case/" + tr.dataset.go);
  $("#app").querySelectorAll("[data-done]").forEach(b => b.onclick = () => { b.disabled = true; const [id, key] = b.dataset.done.split("|"); markDone(id, key, todayIso()); });
}

async function markDone(id, key, iso) {
  const c = structuredClone(byId(id)); if (!c) return;
  if (key.startsWith("notice:")) {
    const n = (c.notices || []).find(x => "notice:" + x.id === key); if (n) n.submittedOn = iso || "";
  } else {
    c.done = c.done || {};
    if (iso) c.done[key] = iso; else delete c.done[key];
  }
  await save(c);
}
async function save(c) {
  try { await S.store.saveCase(c); }
  catch (e) { toast("儲存失敗：" + (e.code || e.message)); }
}

/* ---------------- 新增案件（匯入） ---------------- */
function renderNew() {
  S.draft = null;
  $("#app").innerHTML = `<h1>新增案件</h1>
  <p class="sub">把契約交給 Claude，Claude 會產生一個設定檔（.json）。在這裡匯入就會建立案件。</p>
  <section class="card"><h2>1. 選擇設定檔</h2>
    <div class="drop" id="drop">把 .json 檔拖到這裡，或 <input type="file" id="file" accept=".json,application/json"></div>
    <p class="small muted">沒有設定檔？<button class="mini" id="sample">載入大村鄉範例</button>（試用用）</p>
  </section>
  <section id="preview"></section>`;
  const read = txt => { try { preview(JSON.parse(txt)); } catch (e) { $("#preview").innerHTML = `<div class="warn"><b>檔案錯誤</b><span>不是正確的 JSON 檔：${esc(e.message)}</span></div>`; } };
  $("#file").onchange = e => { const f = e.target.files[0]; if (f) f.text().then(read); };
  const drop = $("#drop");
  drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) f.text().then(read); };
  $("#sample").onclick = () => fetch("data/cases/dacun.json").then(r => r.text()).then(read);
}

function preview(setup) {
  const { errors, warnings } = validateCase(setup, S.CAL);
  if (errors.length) {
    $("#preview").innerHTML = `<div class="warn"><b>無法匯入</b><span>設定檔有錯誤，請把以下訊息交給 Claude 修正：<ul>${errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul></span></div>`;
    return;
  }
  S.draft = setup;
  const dup = S.cases.find(c => !isTrashed(c) && c.setup.case.name === setup.case.name);
  const need = requiredDates(setup);
  const dates = paramsWithStd(setup).filter(p => p.type === "date");
  const amt = payAmounts(setup);
  let h = `<section class="card"><h2>2. 確認內容</h2>`;
  if (dup) h += `<div class="warn note"><b>同名案件</b><span>已經有「${esc(dup.setup.case.name)}」。可以選擇取代它（保留原本的日期、完成紀錄與修正通知），或另建一案。</span></div>`;
  if (warnings.length) h += `<div class="warn note"><b>提醒</b><span>${warnings.map(esc).join("<br>")}</span></div>`;
  h += `<table><tbody>
    <tr><th>案名</th><td>${esc(setup.case.name)}</td></tr>
    <tr><th>甲方</th><td>${esc(setup.case.owner || "")}</td></tr>
    <tr><th>契約</th><td>${esc(setup.contract?.title || "")}（${esc(setup.contract?.version || "")}）· ${esc(setup.contract?.file || "")}</td></tr>
    <tr><th>服務費</th><td class="num">${money(setup.contract?.fee)} 元</td></tr>
    <tr><th>工項</th><td>${setup.items.length} 項 · 請款 ${setup.pays?.length || 0} 期 · 待確認 ${setup.pending?.length || 0} 項</td></tr>
    <tr><th>起算日</th><td>${need.map(k => esc(dates.find(p => p.k === k)?.label || k)).join("、")}（契約的期限從這${need.length > 1 ? "些" : "個"}日期起算）</td></tr>
  </tbody></table>
  ${setup.pending?.length ? `<h2 style="margin-top:14px">契約空白、需向甲方確認</h2><ul>${setup.pending.map(p => `<li>${esc(p.clause ? p.clause + "：" : "")}${esc(p.text)}</li>`).join("")}</ul>` : ""}
  </section>
  <section class="card"><h2>3. 填日期並建立</h2>
    <p class="small muted">日期請照實際狀況填，系統不會自動帶入。標 * 的是契約期限的起算日，一定要填。${dates.some(p => p.fallback) ? `標「可不填」的還不知道可以先空著：${dates.filter(p => p.fallback).map(p => `${esc(p.label)}${p.fallbackText ? "，" + esc(p.fallbackText) : ""}`).join("；")}。` : ""}</p>
    <div class="row2">
    ${dates.map(p => `<label${p.fallback ? ` title="${esc(p.fallbackText || "可不填，先用估計日期")}"` : ""}>${esc(p.label)}${need.includes(p.k) ? ' <b class="left-late">*</b>' : p.fallback ? ' <span class="small muted">（可不填）</span>' : ""} <input type="date" class="nDate" data-k="${esc(p.k)}" value="${esc(dup?.values?.[p.k] || "")}"></label>`).join("")}
    <label>負責同仁 <select id="nOwner"><option value="">（未指定）</option>${S.team.map(t => `<option ${dup?.owner === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
    ${dup ? `<label><input type="checkbox" id="nReplace" checked> 取代原案</label>` : ""}
    <button class="primary" id="create">建立案件</button></div>
    <div id="nKeys" style="margin-top:12px"></div>
    <p class="small muted">日期、假設天數建立後都還能在案件頁修改。</p></section>`;
  $("#preview").innerHTML = h;
  const vals = () => Object.fromEntries([...document.querySelectorAll(".nDate")].filter(i => i.value).map(i => [i.dataset.k, i.value]));
  const missing = () => need.filter(k => !vals()[k]).map(k => dates.find(p => p.k === k)?.label || k);
  const showKeys = () => {
    const m = missing();
    if (m.length) { $("#nKeys").innerHTML = `<p class="small muted">填好${m.map(esc).join("、")}後，這裡會顯示關鍵日期與請款時間。</p>`; return; }
    try {
      const { r } = computeCase({ setup, values: vals() }, S.CAL);
      $("#nKeys").innerHTML = `<div class="tablewrap"><table><thead><tr><th>關鍵日期</th><th>日期</th><th class="r">請款金額</th></tr></thead><tbody>
        ${r.items.filter(i => i.kind === "milestone").map(i => { const a = r.pays.reduce((s, p, k) => s + (p.date === i.date && i.pay ? (amt[k] || 0) : 0), 0); return `<tr><td>${esc(i.name)}</td><td class="num nowrap">${fmt(i.date)}</td><td class="r num">${a ? money(a) : ""}</td></tr>`; }).join("")}
        </tbody></table></div>`;
    } catch (e) { $("#nKeys").innerHTML = `<div class="warn"><b>無法試算</b><span>${esc(e.message)}</span></div>`; }
  };
  document.querySelectorAll(".nDate").forEach(i => i.oninput = showKeys);
  showKeys();
  $("#create").onclick = async () => {
    const m = missing();
    if (m.length) { toast("請填" + m.join("、")); return; }
    const v = vals();
    const replace = dup && $("#nReplace")?.checked;
    const doc = replace ? Object.assign(structuredClone(dup), { setup, values: Object.assign({}, dup.values, v), owner: $("#nOwner").value || dup.owner })
      : { setup, values: v, owner: $("#nOwner").value, status: "active", done: {}, notices: [], createdAt: new Date().toISOString() };
    $("#create").disabled = true;
    try { const id = await S.store.saveCase(doc); toast(replace ? "已更新案件" : "已建立案件"); location.hash = "#/case/" + id; }
    catch (e) { $("#create").disabled = false; toast("建立失敗：" + (e.code || e.message)); }
  };
}

/* ---------------- 案件頁（頁籤） ---------------- */
const TABS = [["overview", "概況"], ["progress", "進度與期限"], ["gantt", "甘特圖"], ["notices", "修正通知"], ["pay", "請款"], ["settings", "設定與契約"]];

function caseCtx(c) {
  const t = today();
  const { list, r } = deadlines(c, S.CAL);
  const { base } = computeCase(c, S.CAL, true);
  return { t, list, r, base, amt: payAmounts(c.setup, c.values) };
}

function renderCase(id, tab, fromData) {
  const c = byId(id);
  if (!c) { $("#app").innerHTML = `<div class="warn"><b>找不到案件</b><span>可能已被永久刪除。<a href="#/">回總覽</a>・<a href="#/trash">看垃圾桶</a></span></div>`; return; }
  tab = TABS.some(x => x[0] === tab) ? tab : "overview";
  if (fromData && S.caseId === id && S.caseTab === tab && S.caseStatus === c.status) {
    if (document.activeElement?.closest?.("#tabBody input, #tabBody select, #tabBody textarea")) return updateHeader(); // 正在輸入，不重畫
    return updateCase();
  }
  if (S.caseId !== id) { S.progAll = false; S.progDone = false; S.progMonthly = false; S.ppd = 3; }
  S.caseId = id; S.caseTab = tab; S.caseStatus = c.status;
  const s = c.setup, trashed = isTrashed(c);
  $("#app").innerHTML = `
  <div class="casehead">
    <div class="ch-main"><h1>${esc(s.case.name)}</h1>
      <div class="sub">${esc(s.case.owner || "")}<span id="chSign"></span>・負責 <select id="cOwner" class="inline"><option value="">（未指定）</option>${[...new Set([...S.team, c.owner].filter(Boolean))].map(o => `<option ${o === c.owner ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></div></div>
    <div class="ch-chips" id="chips"></div>
    <details class="menu"><summary aria-label="更多動作" title="更多動作">⋯</summary><div class="menu-pop">
      <button type="button" id="mCopy">複製工項表（貼到 Excel）</button>
      <button type="button" id="mJson">下載設定檔</button>
      ${trashed ? "" : `<button type="button" id="mClose">${(c.status || "active") === "active" ? "結案" : "重新開啟"}</button>
      <button type="button" class="danger" id="mTrash">移到垃圾桶</button>`}
    </div></details>
  </div>
  ${trashed ? `<div class="warn note"><b>在垃圾桶</b><span>這個案件在垃圾桶裡，不會出現在總覽與提醒；${Math.max(0, daysLeft(c, today()))} 天後自動永久刪除。 <button class="mini primary" id="tRestore">還原</button> <button class="mini danger" id="tPurge">永久刪除</button></span></div>` : ""}
  ${(c.status || "active") === "closed" ? `<div class="warn note"><b>已結案</b><span>這個案件已結案，不會出現在提醒。</span></div>` : ""}
  <nav class="tabs" id="tabs">${TABS.map(([k, n]) => `<a href="#/case/${id}/${k}" data-tab="${k}" class="${k === tab ? "on" : ""}">${n}<span class="tcount" id="tc-${k}"></span></a>`).join("")}</nav>
  <div id="tabBody"></div>`;
  bindHead(c);
  updateCase();
}

function bindHead(c) {
  const id = c.id;
  $("#cOwner").onchange = e => { const x = structuredClone(byId(id)); x.owner = e.target.value; save(x); };
  const closeMenu = () => { const m = $("details.menu"); if (m) m.open = false; };
  $("#mCopy").onclick = () => {
    closeMenu();
    let r; try { ({ r } = computeCase(byId(id), S.CAL)); } catch (e) { return toast(e.message); }
    const lines = [["階段", "工項", "負責", "開始日", "結束日", "天數", "契約依據"].join("\t")].concat(toRows(r).map(x => [x.phase, x.name, x.kind === "milestone" ? "里程碑" : x.who, x.start, x.end, x.days, x.basis].join("\t")));
    navigator.clipboard.writeText(lines.join("\n")).then(() => toast("已複製，可直接貼到 Excel"), () => toast("瀏覽器不允許複製"));
  };
  $("#mJson").onclick = () => {
    closeMenu();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(byId(id).setup, null, 2)], { type: "application/json" }));
    a.download = (byId(id).setup.case.name || "案件").replace(/[\\/:*?"<>|]/g, "") + ".json"; a.click();
  };
  const cl = $("#mClose"); if (cl) cl.onclick = () => { closeMenu(); const x = structuredClone(byId(id)); x.status = (x.status || "active") === "active" ? "closed" : "active"; save(x).then(() => renderCase(id, S.caseTab)); };
  const del = $("#mTrash"); if (del) del.onclick = () => { closeMenu(); trashCase(id); };
  const tr = $("#tRestore"); if (tr) tr.onclick = () => { tr.disabled = true; restoreCase(id).then(() => renderCase(id, S.caseTab)); };
  const tp = $("#tPurge"); if (tp) tp.onclick = () => purgeButton(tp, id);
  document.addEventListener("click", S.menuCloser || (S.menuCloser = e => { const m = $("details.menu"); if (m && m.open && !m.contains(e.target)) m.open = false; }));
}

/** 頂端：簽約日、狀態標籤、頁籤上的件數 */
function updateHeader(ctx) {
  const c = byId(S.caseId); if (!c) return;
  const v = c.values || {};
  $("#chSign").textContent = v.sign ? `・簽約 ${v.sign.replace(/-/g, "/")}` : "・簽約日未填";
  if (!ctx) { try { ctx = caseCtx(c); } catch { $("#chips").innerHTML = `<span class="chipx warn">缺少日期</span>`; return; } }
  const open = ctx.list.filter(d => !d.done && d.kind !== "pay");
  const late = open.filter(d => d.due < ctx.t).length, soon = open.filter(d => d.due >= ctx.t && d.due - ctx.t <= 3).length;
  $("#chips").innerHTML = (late ? `<span class="chipx late">逾期 ${late} 項</span>` : "") + (soon ? `<span class="chipx soon">3 天內 ${soon} 項</span>` : "") + (!late && !soon ? `<span class="chipx ok">近期無到期</span>` : "");
  const nOpen = ctx.list.filter(d => d.kind === "notice" && !d.done).length;
  $("#tc-notices").textContent = nOpen ? ` ${nOpen}` : "";
  $("#tc-progress").textContent = late ? ` ${late}` : "";
  $("#tc-progress").className = "tcount" + (late ? " late" : "");
  $("#tc-notices").className = "tcount" + (ctx.list.some(d => d.kind === "notice" && !d.done && d.due < ctx.t) ? " late" : "");
}

function updateCase() {
  const c = byId(S.caseId); if (!c) return;
  const tab = S.caseTab, body = $("#tabBody");
  let ctx = null, err = null;
  try { ctx = caseCtx(c); } catch (e) { err = e; }
  updateHeader(ctx);
  if (err && tab !== "settings") {
    const miss = err instanceof MissingDate;
    body.innerHTML = `<div class="warn"><b>${miss ? "缺少日期" : "計算錯誤"}</b><span>${esc(err.message)}${miss ? `。請到 <a href="#/case/${c.id}/settings">設定與契約</a> 填入，期限才算得出來。` : ""}</span></div>`;
    return;
  }
  ({ overview: tabOverview, progress: tabProgress, gantt: tabGantt, notices: tabNotices, pay: tabPay, settings: tabSettings })[tab](c, ctx, body);
}

/* ----- 概況 ----- */
function tabOverview(c, x, body) {
  const { t, list, r, amt } = x;
  const ms = r.items.filter(i => i.kind === "milestone");
  const act = c.done || {};
  const passed = ms.filter(m => act[m.id] || m.date < t).length;
  const nextMs = ms.find(m => !act[m.id] && m.date >= t);
  const nd = list.filter(d => !d.done && d.kind !== "pay").find(d => d.due < t) || list.find(d => !d.done && d.kind !== "pay" && d.due >= t);
  const pi = r.pays.findIndex(p => !act["pay:" + p.id]);
  const np = pi >= 0 ? r.pays[pi] : null;
  const npAmt = np ? r.pays.reduce((s, p, k) => s + (p.date === np.date && !act["pay:" + p.id] ? (amt[k] || 0) : 0), 0) : 0;
  const lateItems = list.filter(d => !d.done && d.kind !== "pay" && d.due < t);
  const penSum = lateItems.reduce((s, d) => s + (penaltyFor(c, d, t)?.amount || 0), 0);
  let h = `<div class="metrics">
    <div class="metric"><div class="ml">下一個期限</div>${nd ? `<div class="mv">${esc(nd.label)}</div><div class="msub ${whenCls(nd.due - t)}">${fmt(nd.due, false).slice(5)}・${when(nd.due - t)}</div>` : `<div class="mv">無</div><div class="msub">所有期限都已完成</div>`}</div>
    <div class="metric"><div class="ml">目前階段</div><div class="mv">${esc(nextMs ? nextMs.phase : "全部完成")}</div><div class="msub">里程碑 ${passed} / ${ms.length}</div></div>
    <div class="metric"><div class="ml">下次請款</div>${np ? `<div class="mv num">${money(npAmt)} 元</div><div class="msub">${esc(np.cond)}・預估 ${fmt(np.date, false).slice(5)}</div>` : (c.setup.pays || []).length ? `<div class="mv">已全部請款</div><div class="msub">&nbsp;</div>` : `<div class="mv">未訂請款期程</div><div class="msub">契約沒有寫分期付款</div>`}</div>
    <div class="metric"><div class="ml">違約金試算</div><div class="mv num ${penSum ? "left-late" : ""}">${money(penSum)} 元</div><div class="msub">${lateItems.length ? `逾期 ${lateItems.length} 項` : "目前沒有逾期"}</div></div>
  </div>`;
  // 要處理的事：1 個月內與逾期的期限、請款；已過但還沒填實際日期的里程碑
  const todo = list.filter(d => !d.done && (d.due <= t + TODO_DAYS || d.flag === "survey") && (d.kind !== "pay" || d.due >= t - 60)).map(d => ({ d, due: d.due }));
  for (const m of ms) if (!act[m.id] && m.date <= t && m.id !== ms[0].id && !isFixedDateMs(m) && m.flag !== "survey") todo.push({ m, due: m.date });
  todo.sort((a, b) => a.due - b.due);
  h += `<h2 class="sect">要處理的事</h2>`;
  if (!todo.length) h += `<p class="empty">1 個月內沒有要處理的事。</p>`;
  else {
    h += `<div class="todo">`;
    for (const it of todo) {
      if (it.m) { h += `<div class="todo-row"><span class="todo-when left-ok"><span class="tw-d">${fmt(it.m.date).slice(5)}</span><span class="tw-l">預估日</span></span><span class="todo-what">${esc(it.m.name)}<span class="muted small">　已過預估日，請填實際日期</span></span><input type="date" class="actDate" data-key="${esc(it.m.id)}" aria-label="${esc(it.m.name)} 實際日期"></div>`; continue; }
      const d = it.d, l = d.due - t, p = penaltyFor(c, d, t);
      h += `<div class="todo-row${l < 0 ? " late" : ""}${d.flag === "survey" ? " survey" : ""}">${whenBox(d.due, l, d.kind === "pay" ? "left-ok" : whenCls(l, S.remindDays), d.kind === "pay")}
        <span class="todo-what" title="${esc(d.basis || "")}">${kindTag(d.kind, d.flag)} ${esc(d.label)}${p ? `<span class="left-late small num">　違約金試算 ${money(p.amount)} 元</span>` : ""}</span>
        <button class="mini" data-done="${esc(d.key)}">${d.kind === "pay" ? "已請款" : "已交件"}</button></div>`;
    }
    h += `</div>`;
  }
  // 里程碑時間軸
  h += `<h2 class="sect">里程碑</h2><div class="mstrip">${ms.map(m => {
    const done = act[m.id] || m.date < t, isNext = nextMs && m.id === nextMs.id;
    return `<div class="mstep${done ? " done" : ""}${isNext ? " next" : ""}" title="${esc(m.basis || "")}"><div class="mname">${esc(m.name)}</div><div class="mdate num">${fmt(m.date, false)}${act[m.id] ? " ✓" : ""}</div></div>`;
  }).join("")}</div>`;
  // 其他提醒
  const notes = [];
  if (r.missingYears.length) notes.push(`尚未匯入 ${r.missingYears.join("、")} 年的政府辦公日曆，這些年份只避開週六、日。`);
  for (const it of r.items) if (it.riskIf && r.params[it.riskIf.param] > it.riskIf.gt) notes.push(`${esc(it.name)}預估 ${r.params[it.riskIf.param]} 天，超過 ${it.riskIf.gt} 天：${esc(it.basis || "")}`);
  const od = overdueRule(c.setup, c.values);
  if (od) {
    const per = od.byStage ? Object.entries(od.perStage).map(([k, v]) => `${STAGE[k] || k}逾期 ${money(v)}`).join("、") : money(od.perDay);
    const cap = od.capTotal != null ? `全案合計 ${money(od.capTotal)}` : Object.entries(od.caps).map(([k, v]) => `${STAGE[k] || k} ${money(v)}`).join("、");
    notes.push(`逾期違約金每日 ${per} 元${cap ? `；上限 ${cap} 元` : ""}。`);
  }
  for (const f of fallbackDates(c.setup, c.values)) notes.unshift(`<b class="left-soon">「${esc(f.label)}」還沒填</b>，${esc(f.hint || "暫以估計日期計算")}；知道後到 <a href="#/case/${c.id}/settings">設定與契約</a> 填入。`);
  if (c.setup.pending?.length) notes.push(`契約有 ${c.setup.pending.length} 項空白待確認，見 <a href="#/case/${c.id}/settings">設定與契約</a>。`);
  if (notes.length) h += `<ul class="notes">${notes.map(n => `<li>${n}</li>`).join("")}</ul>`;
  body.innerHTML = h;
  body.querySelectorAll("[data-done]").forEach(b => b.onclick = () => { b.disabled = true; markDone(c.id, b.dataset.done, todayIso()); });
  body.querySelectorAll(".actDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));
}

/* ----- 進度與期限（合併表） ----- */
function tabProgress(c, x, body) {
  const { t, list, r, base } = x;
  const act = c.done || {};
  const byKey = Object.fromEntries(list.map(d => [d.key, d]));
  const at = it => it.kind === "milestone" ? it.date : it.end;
  const rows = [];   // { phase, html, done, hiddenKind }
  const diffTxt = d => d === 0 ? "" : d > 0 ? `<span class="left-late">晚 ${d} 天</span>` : `<span class="left-done">早 ${-d} 天</span>`;
  const row = (o) => `<tr class="${o.cls || ""}"><td data-l="項目" title="${esc(o.basis || "")}">${o.name}</td>
    <td data-l="${o.dueLabel || "契約期限"}" class="num nowrap">${o.due}</td><td data-l="目前預估" class="num nowrap">${o.est}</td>
    <td data-l="狀態" class="nowrap">${o.state}</td>
    <td data-l="實際日期" class="nowrap"><input type="date" class="actDate" data-key="${esc(o.key)}" value="${esc(o.val || "")}" aria-label="實際日期"></td></tr>`;
  for (const it of r.items) {
    const b = base.byId[it.id], whoTag = it.who ? ` <span class="tag${it.who === "乙方" ? "" : " o"}">${it.who}</span>` : "";
    if (it.kind === "periodic") {
      if (!it.remind) continue;
      for (const tk of it.ticks) {
        const k = it.id + "@" + isoOf(tk).slice(0, 7), d = byKey[k]; if (!d) continue;
        const near = tk <= t + 30;
        rows.push({ phase: it.phase, done: !!d.done, monthly: !near && !d.done, html: row({ key: k, name: esc(d.label), basis: it.basis, due: fmt(d.due), est: "", state: stateOf(c, d, t), val: d.done, cls: d.done ? "doneRow" : d.due < t ? "late" : "" }) });
      }
      continue;
    }
    const isDeliv = it.remind && it.kind === "task";
    const other = !isDeliv && it.kind === "task";
    if (isDeliv) {
      const d = byKey[it.id];
      rows.push({ phase: it.phase, done: !!d.done, html: row({ key: it.id, name: esc(it.name) + whoTag, basis: it.basis, due: fmt(d.due), est: d.done ? "" : (it.end !== d.due ? fmt(it.end) : ""), state: stateOf(c, d, t), val: d.done, cls: d.done ? "doneRow" : d.due < t ? "late" : "" }) });
    } else {
      const cur = at(it), plan = at(b), a = act[it.id];
      const fixedDate = isFixedDateMs(it); // 簽約日、決標日等使用者填的日期本身
      const nm = (it.kind === "milestone" ? `<b>${esc(it.name)}</b>` : esc(it.name)) + whoTag;
      if (fixedDate) { rows.push({ phase: it.phase, done: true, html: `<tr class="doneRow"><td data-l="項目" title="${esc(it.basis || "")}">${nm}</td><td data-l="日期" class="num nowrap">${fmt(cur)}</td><td data-l="目前預估"></td><td data-l="狀態"><span class="left-done">已發生</span></td><td data-l="實際日期" class="small muted">在「設定與契約」修改</td></tr>` }); continue; }
      rows.push({ phase: it.phase, done: !!a, other, html: row({ key: it.id, name: nm, basis: it.basis, dueLabel: "原訂", due: fmt(plan), est: a || cur === plan ? "" : fmt(cur), state: a ? `<span class="left-done">已發生</span> ${diffTxt(cur - plan)}` : (diffTxt(cur - plan) || '<span class="muted">—</span>'), val: a, cls: a ? "doneRow" : "" }) });
    }
    if (it.kind === "cycle" && it.remindFix) for (const [i] of it.segs.filter(s => s.who === "乙方").entries()) {
      const d = byKey[it.id + "#fix" + (i + 1)]; if (!d) continue;
      rows.push({ phase: it.phase, done: !!d.done, html: row({ key: d.key, name: `<span class="indent">${esc(d.label.replace(it.name + "：", ""))}</span>`, basis: it.basis, due: fmt(d.due), est: "", state: stateOf(c, d, t), val: d.done, cls: d.done ? "doneRow" : d.due < t ? "late" : "" }) });
    }
  }
  const visible = rows.filter(o => (S.progDone || !o.done) && (S.progAll || !o.other) && (S.progMonthly || !o.monthly));
  const hidDone = rows.filter(o => o.done).length, hidOther = rows.filter(o => o.other).length, hidMonthly = rows.filter(o => o.monthly).length;
  let h = `<div class="toolbar">
    <label class="chk"><input type="checkbox" id="fDone" ${S.progDone ? "checked" : ""}> 顯示已完成（${hidDone}）</label>
    <label class="chk"><input type="checkbox" id="fOther" ${S.progAll ? "checked" : ""}> 顯示其他工項（${hidOther}）</label>
    <label class="chk"><input type="checkbox" id="fMonthly" ${S.progMonthly ? "checked" : ""}> 顯示 30 天後的月報（${hidMonthly}）</label>
    <span class="spacer"></span><span class="small muted">填實際日期後，後面的工項從實際日期重新推算；滑鼠移到項目上可看契約依據。</span></div>`;
  h += `<div class="tablewrap"><table class="stack prog"><thead><tr><th>項目</th><th>契約期限／原訂</th><th>目前預估</th><th>狀態</th><th>實際日期</th></tr></thead><tbody>`;
  let ph = null;
  for (const o of visible) {
    if (o.phase !== ph) { ph = o.phase; h += `<tr class="phrow"><td colspan="5">${esc(ph)}</td></tr>`; }
    h += o.html;
  }
  if (!visible.length) h += `<tr><td colspan="5" class="empty">沒有未完成的項目。</td></tr>`;
  body.innerHTML = h + `</tbody></table></div>`;
  $("#fDone").onchange = e => { S.progDone = e.target.checked; updateCase(); };
  $("#fOther").onchange = e => { S.progAll = e.target.checked; updateCase(); };
  $("#fMonthly").onchange = e => { S.progMonthly = e.target.checked; updateCase(); };
  body.querySelectorAll(".actDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));
}
function stateOf(c, d, t) {
  if (d.done) return `<span class="left-done">已完成</span>`;
  const p = penaltyFor(c, d, t);
  return `<span class="${whenCls(d.due - t)}">${when(d.due - t)}</span>${p ? `<div class="small left-late num">違約金 ${money(p.amount)}</div>` : ""}`;
}

/* ----- 甘特圖 ----- */
function tabGantt(c, x, body) {
  body.innerHTML = `<div class="toolbar">
      <label class="small muted" for="zoom">比例</label>
      <select id="zoom"><option value="5" ${S.ppd === 5 ? "selected" : ""}>細（週）</option><option value="3" ${S.ppd === 3 ? "selected" : ""}>標準</option><option value="1.6" ${S.ppd === 1.6 ? "selected" : ""}>總覽（全期）</option></select>
      <span class="spacer"></span>
      <select id="pdfSize" aria-label="紙張"><option value="A3">A3 橫式</option><option value="A4">A4 橫式</option></select>
      <button id="pdf">匯出 PDF</button></div>
    <div class="legend">
      <span><i class="sw b"></i>乙方工作</span><span><i class="sw l"></i>乙方持續性／視需要</span><span><i class="sw o"></i>甲方審查／外部機關</span>
      <span><i class="sw r"></i>時程風險</span><span><i class="dm"></i>里程碑</span><span><i class="dm p"></i>請款節點</span><span>紅線：今天</span></div>
    <div class="gwrap" id="gantt"></div>`;
  renderGantt($("#gantt"), x.r, { ppd: S.ppd, today: x.t, done: c.done || {} });
  $("#zoom").onchange = e => { S.ppd = Number(e.target.value) || 3; updateCase(); };
  $("#pdf").onclick = () => window.open(location.pathname + "#/print/" + c.id + "?size=" + $("#pdfSize").value, "_blank");
}

/* ----- 修正通知 ----- */
function tabNotices(c, x, body) {
  const s = c.setup, t = x.t, id = c.id;
  body.innerHTML = `<p class="small muted">收到甲方要求修改的通知時記在這裡，系統依契約算出應交日（通知送達次日起算，${s.contract?.roll === false ? "契約沒有假日順延規定，末日遇假日不順延" : "末日遇休息日順延"}）。</p>
    <form class="nform" id="nform" autocomplete="off">
      <div><label for="nType">送審資料</label><select id="nType">${noticeTypesOf(s).map(n => `<option value="${esc(n.k)}">${esc(n.name)}${n.days ? `（${n.days} 日）` : "（依甲方期限）"}</option>`).join("")}</select></div>
      <div><label for="nLabel">說明／甲方文號（選填）</label><input id="nLabel" maxlength="80" placeholder="大鄉建字第 1150001234 號"></div>
      <div><label for="nDate">通知送達日</label><input id="nDate" type="date" required value="${todayIso()}"></div>
      <div><label for="nDays">期限（日）</label><input id="nDays" type="number" min="1" step="1" required></div>
      <div><button class="primary" type="submit">新增</button></div>
      <div class="basis"><span id="nBasis"></span> · 應交日 <b class="num" id="nPreview">—</b></div>
    </form>
    <div class="tablewrap" id="ntbl" style="margin-top:14px"></div>`;
  const ns = x.list.filter(d => d.kind === "notice").sort((a, b) => (!!a.done - !!b.done) || a.due - b.due);
  if (!ns.length) $("#ntbl").innerHTML = `<p class="empty">尚無修正通知。</p>`;
  else {
    let n = `<table class="stack"><thead><tr><th>送審資料</th><th>通知送達日</th><th class="r">期限</th><th>應交日</th><th>狀態</th><th>交件日</th><th></th></tr></thead><tbody>`;
    for (const d of ns) n += `<tr class="${d.done ? "doneRow" : d.due < t ? "late" : ""}"><td data-l="送審資料" title="${esc(d.basis || "")}">${esc(d.notice.name)}${d.notice.label ? `<div class="tbasis">${esc(d.notice.label)}</div>` : ""}</td>
      <td data-l="送達日" class="num nowrap">${fmt(dayOf(d.notice.notice))}</td><td data-l="期限" class="r num">${esc(d.notice.days)} 日</td><td data-l="應交日" class="num nowrap"><b>${fmt(d.due)}</b></td><td data-l="狀態" class="nowrap">${stateOf(c, d, t)}</td>
      <td data-l="交件日" class="nowrap"><input type="date" class="actDate" data-key="${esc(d.key)}" value="${esc(d.done || "")}" aria-label="交件日"></td>
      <td data-l="" class="nowrap"><button class="mini danger" data-ndel="${esc(d.notice.id)}">刪除</button></td></tr>`;
    $("#ntbl").innerHTML = n + "</tbody></table>";
    $("#ntbl").querySelectorAll(".actDate").forEach(i => i.onchange = () => markDone(id, i.dataset.key, i.value));
    $("#ntbl").querySelectorAll("[data-ndel]").forEach(b => b.onclick = () => {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定？"; return; }
      const y = structuredClone(byId(id)); y.notices = y.notices.filter(q => q.id !== b.dataset.ndel); save(y);
    });
  }
  const sel = $("#nType"), nDate = $("#nDate"), nDays = $("#nDays");
  const sync = fromSel => {
    const tp = noticeTypesOf(byId(id).setup).find(q => q.k === sel.value) || {};
    if (fromSel) { nDays.value = tp.days || ""; nDays.placeholder = tp.days ? "" : "依通知填寫"; }
    $("#nBasis").textContent = tp.basis || "";
    const d = Number(nDays.value);
    let pv = "—";
    if (nDate.value && d > 0) { const cal = calendarFor(byId(id).setup, S.CAL); pv = fmt(noticeDue({ type: sel.value, notice: nDate.value, days: d }, byId(id).setup, cal)); }
    $("#nPreview").textContent = pv;
  };
  sel.onchange = () => sync(true); nDate.oninput = () => sync(false); nDays.oninput = () => sync(false); sync(true);
  $("#nform").onsubmit = ev => {
    ev.preventDefault();
    const d = Math.round(Number(nDays.value));
    if (!nDate.value) return toast("請填通知送達日");
    if (!(d >= 1)) { nDays.focus(); return toast("請依甲方通知填入期限天數"); }
    const y = structuredClone(byId(id)); y.notices = y.notices || [];
    const tp = noticeTypesOf(y.setup).find(q => q.k === sel.value) || {};
    y.notices.push({ id: "n" + Date.now().toString(36), type: sel.value, name: tp.name || "修正通知", label: $("#nLabel").value.trim().slice(0, 80), notice: nDate.value, days: d, submittedOn: "", created: new Date().toISOString() });
    document.activeElement?.blur?.();
    save(y).then(() => toast("已新增修正通知"));
  };
}

/* ----- 請款 ----- */
function tabPay(c, x, body) {
  const { r, amt } = x, act = c.done || {};
  const fe = fees(c.setup, c.values);
  let got = 0;
  let p = `<div class="tablewrap"><table class="stack"><thead><tr><th>期別</th><th>請款條件</th><th class="r">比例</th><th class="r">金額（元）</th><th>預估請款日</th><th>預估入帳日</th><th>實際請款日</th></tr></thead><tbody>`;
  r.pays.forEach((y, i) => {
    const k = "pay:" + y.id, dn = act[k];
    if (dn) got += amt[i] || 0;
    p += `<tr class="${dn ? "doneRow" : ""}"><td data-l="期別" class="nowrap" title="${esc(y.basis || "")}">${esc(y.name)}</td><td data-l="條件">${esc(y.cond)}</td><td data-l="比例" class="r num">${y.pct}%</td><td data-l="金額" class="r num">${money(amt[i])}</td>
      <td data-l="預估請款" class="num nowrap">${fmt(y.date)}${y.monthly ? " 起每月" : ""}</td><td data-l="預估入帳" class="num nowrap">${y.monthly ? "—" : fmt(y.receiveDate)}</td>
      <td data-l="實際請款" class="nowrap"><input type="date" class="actDate" data-key="${k}" value="${esc(dn || "")}" aria-label="實際請款日"></td></tr>`;
  });
  p += `</tbody></table></div>`;
  if (!r.pays.length) p = `<p class="empty">這份契約沒有寫分幾期付款、每期多少，所以沒有排請款。確認付款方式後，請 Claude 補進設定檔再「取代原案」匯入。</p>`;
  body.innerHTML = `<div class="metrics">
      <div class="metric"><div class="ml">服務費合計</div><div class="mv num">${money(fe.total)} 元</div><div class="msub">${fe.undivided ? "契約未分階段價金" : `規劃設計 ${money(fe.design)}・監造 ${money(fe.supervise)}`}</div></div>
      <div class="metric"><div class="ml">已請款</div><div class="mv num">${money(got)} 元</div><div class="msub">${fe.total ? Math.round(got / fe.total * 100) : 0}%</div></div>
      <div class="metric"><div class="ml">未請款</div><div class="mv num">${money((fe.total || 0) - got)} 元</div><div class="msub">金額在「設定與契約」修改</div></div>
    </div>` + p;
  body.querySelectorAll(".actDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));
}

/* ----- 設定與契約 ----- */
function tabSettings(c, x, body) {
  const s = c.setup;
  const part = (tt, a) => a?.length ? `<h3>${tt}</h3><ul>${a.map(y => `<li>${esc(y.clause ? y.clause + "：" : "")}${esc(y.text)}</li>`).join("")}</ul>` : "";
  body.innerHTML = `<h2 class="sect">金額</h2><div class="params" id="fees"></div>
    <h2 class="sect">日期與天數</h2><p class="small muted">改了會自動儲存，所有日期立即重算。標籤：契約＝條文規定、假設＝預估值、待確認＝契約空白。</p><div class="params" id="params"></div>
    <h2 class="sect">契約</h2><div class="memo"><p>${esc(s.contract?.title || "")}（${esc(s.contract?.version || "")}）・契約檔：${esc(s.contract?.file || "—")}${s.contract?.convertedOn ? `・轉換日 ${esc(s.contract.convertedOn)}` : ""}</p>
    ${(part("契約空白、需向甲方確認", s.pending) + part("刪除線（甲方刪除、不適用）", s.struck) + part("與工程會範本不同之處", s.changes)) || `<p class="empty">無備註</p>`}</div>`;
  renderFees(c);
  renderParams(c);
}

function renderFees(c) {
  const box = $("#fees"); if (!box) return;
  const f = fees(c.setup, c.values);
  const field = (k, label, v, def, show) => show ? `<div class="param"><label for="f-${k}"><span>${label}（元）</span></label>
    <input id="f-${k}" type="number" min="0" step="1" inputmode="numeric" value="${v ?? ""}" placeholder="${def ?? ""}">
    <div class="hint">${def != null ? `依契約試算 ${money(def)}` : "請填金額"}${v !== def && def != null && v != null ? "・已修改" : ""}</div></div>` : "";
  box.innerHTML = field("feeDesign", f.undivided ? "服務費（契約未分階段）" : "規劃設計費", f.design, f.defDesign, true) + field("feeSupervise", "監造費", f.supervise, f.defSupervise, f.sShare > 0) +
    `<div class="param"><label><span>服務費合計（元）</span></label><div class="num" id="feeTotal" style="font-size:16px;padding:6px 0">${money(f.total)}</div><div class="hint">請款金額、違約金依此計算</div></div>`;
  box.querySelectorAll("input").forEach(i => i.addEventListener("input", ev => {
    const cur = byId(S.caseId); cur.values = cur.values || {};
    const k = ev.target.id.slice(2);
    if (ev.target.value === "") delete cur.values[k]; else cur.values[k] = Math.max(0, Math.round(Number(ev.target.value)));
    $("#feeTotal").textContent = money(fees(cur.setup, cur.values).total);
    updateHeader();
    clearTimeout(S.pt); S.pt = setTimeout(() => save(byId(S.caseId)), 700);
  }));
}

function renderParams(c) {
  const box = $("#params"); if (!box) return; box.innerHTML = "";
  for (const f of paramsWithStd(c.setup)) {
    const v = (c.values || {})[f.k] ?? f.default ?? "";
    const w = document.createElement("div"); w.className = "param";
    const unit = f.type === "date" ? "" : f.unit || (f.k === "rounds" ? "（回）" : "（日）");
    w.innerHTML = `<label for="p-${f.k}"><span>${esc(f.label)}${unit}</span><span class="chip ${TAG[f.tag] || "a"}">${esc(f.tag || "假設")}</span></label>
      <input id="p-${f.k}" type="${f.type === "date" ? "date" : "number"}" ${f.type === "date" ? "" : `min="${f.min ?? 0}" ${f.max != null ? `max="${f.max}"` : ""} step="1" inputmode="numeric"`} value="${esc(v)}">
      <div class="hint">${esc(f.hint || "")}${f.type !== "date" && v !== f.default ? ` · 契約預設 ${esc(f.default)}` : ""}</div>`;
    box.appendChild(w);
    w.querySelector("input").addEventListener("input", ev => {
      const cur = byId(S.caseId); cur.values = cur.values || {};
      cur.values[f.k] = f.type === "date" ? ev.target.value : Number(ev.target.value);
      updateHeader();
      clearTimeout(S.pt); S.pt = setTimeout(() => save(byId(S.caseId)), 700);
    });
  }
}

/* ---------------- 甘特圖列印（另存 PDF） ---------------- */
const PAPER = { A3: { w: 420, h: 297 }, A4: { w: 297, h: 210 } }; // 橫式 mm
function renderPrint(id, size, fromData) {
  if (fromData && S.printed === id) return; // 資料更新時不重畫、不重複跳列印
  const c = byId(id);
  if (!c) { $("#app").innerHTML = `<div class="warn"><b>找不到案件</b><span><a href="#/">回總覽</a></span></div>`; return; }
  document.body.classList.add("printmode");
  document.documentElement.classList.add("printmode");
  $("#alert").innerHTML = "";
  let st = document.getElementById("pageSize");
  if (!st) { st = document.createElement("style"); st.id = "pageSize"; document.head.appendChild(st); }
  st.textContent = `@page { size: ${size} landscape; margin: 10mm; }`;
  const mm = PAPER[size], widthPx = Math.floor((mm.w - 20) / 25.4 * 96);
  let r;
  try { ({ r } = computeCase(c, S.CAL)); }
  catch (e) { $("#app").innerHTML = `<div class="warn"><b>無法產生甘特圖</b><span>${esc(e.message)}</span></div>`; return; }
  const s = c.setup, v = c.values || {};
  $("#app").innerHTML = `
  <div class="noprint row2" style="margin-bottom:8px"><button class="primary" id="doPrint">列印／另存 PDF</button>
    <label class="small"><input type="checkbox" id="onePage" ${S.onePage === false ? "" : "checked"}> 縮成一頁</label>
    <span class="small muted">在列印視窗的「目的地」選「另存為 PDF」。紙張 ${size} 橫式；若頁面被裁切，請把「縮放」設為「預設」或「符合頁面」，並勾選「背景圖形」。</span>
    <span class="spacer"></span><a href="#/case/${id}">回案件頁</a></div>
  <div class="printsheet" style="width:${widthPx}px">
    <div class="printhead"><div><h1>${esc(s.case.name)}　甘特圖</h1>
      <div class="small">甲方：${esc(s.case.owner || "")}・${esc(s.contract?.title || "")}（${esc(s.contract?.version || "")}）</div></div>
      <div class="small r">簽約日 ${v.sign ? fmt(dayOf(v.sign)) : "—"}${v.award ? `・決標日 ${fmt(dayOf(v.award))}` : ""}<br>列印日期 ${fmt(today())}</div></div>
    <div class="legend">
      <span><i class="sw b"></i>乙方工作</span><span><i class="sw l"></i>乙方持續性／視需要</span><span><i class="sw o"></i>甲方審查／外部機關</span>
      <span><i class="sw r"></i>時程風險</span><span><i class="dm"></i>里程碑</span><span><i class="dm p"></i>請款節點</span><span>紅線：列印當天</span></div>
    <div class="gwrap printg" id="pgantt"></div>
    <div class="small muted" style="margin-top:6px">依契約試算，實際以甲方核定為準。已填實際日期的工項以實際日期顯示。</div>
  </div>`;
  // 縮成一頁：超過一頁高度時等比縮小，並把畫布加寬到「縮小後剛好等於紙寬」，避免右邊留白
  const sheet = $(".printsheet"), availH = Math.floor((mm.h - 20) / 25.4 * 96 * 0.95);
  const draw = w => { sheet.style.width = w + "px"; renderGantt($("#pgantt"), r, { today: today(), done: c.done || {}, leftW: "250px", fitWidth: w - 2 }); };
  const fit = () => {
    sheet.style.zoom = ""; draw(widthPx);
    const hgt = sheet.scrollHeight;
    if (!$("#onePage").checked || hgt <= availH) return;
    const z = availH / hgt;
    draw(Math.floor(widthPx / z));
    sheet.style.zoom = String(availH / sheet.scrollHeight);
  };
  fit();
  $("#onePage").onchange = () => { S.onePage = $("#onePage").checked; fit(); };
  $("#doPrint").onclick = () => window.print();
  if (S.printed !== id) { S.printed = id; setTimeout(() => window.print(), 600); }
}

/* ---------------- 設定 ---------------- */
function renderSettings() {
  const local = S.store.mode === "local";
  $("#app").innerHTML = `<h1>設定</h1>
  <section class="card"><h2>團隊成員（負責同仁名單）</h2>
    <p class="small muted">大家共用同一個帳號登入，系統分不出是誰操作，所以用這份名單指定每案的負責同仁。</p>
    <div class="row2"><input id="tName" placeholder="姓名" maxlength="20"><button class="primary" id="tAdd">新增</button></div>
    <ul id="tList">${S.team.map((t, i) => `<li>${esc(t)} <button class="mini danger" data-tdel="${i}">移除</button></li>`).join("") || '<li class="muted">尚無成員</li>'}</ul></section>
  <section class="card"><h2>繳交提醒</h2>
    <p class="small muted">要繳交的項目（送件期限、修正、月報、修正通知）從到期前幾天開始，在上方「總覽」旁顯示件數（紅色＝有逾期），瀏覽器分頁標題也會顯示。全團隊共用這個設定。</p>
    <div class="row2"><label>到期前 <input type="number" id="rDays" min="0" max="30" step="1" value="${S.remindDays}" style="width:70px"> 天開始提醒</label><button class="primary" id="rSave">儲存</button></div></section>
  <section class="card"><h2>資料儲存</h2>
    ${local ? `<p>目前是<b>單機試用</b>：資料只存在這台電腦的瀏覽器。要讓團隊共用，請照 Claude 提供的步驟建立 Firebase，再把設定交給 Claude 更新系統。</p>
      <p><button id="exp">匯出全部資料（備份）</button> <label class="small">匯入備份 <input type="file" id="imp" accept=".json"></label></p>`
      : `<p>資料存在雲端（Firebase），只有 ${esc(ALLOWED_EMAIL || "共用帳號")} 可以讀寫。</p><p><button id="exp">匯出全部資料（備份）</button></p>`}
  </section>
  <section class="card"><h2>政府辦公日曆</h2><p>已匯入：${Object.keys(S.CAL.years).map(y => `${y} 年（民國 ${S.CAL.years[y].roc} 年，放假 ${S.CAL.years[y].totalDaysOff} 天）`).join("、")}。</p>
    <p class="small muted">人事總處每年約 5～6 月公告下一年度，公告後請 Claude 更新。</p></section>`;
  $("#rSave").onclick = () => { const n = Math.round(Number($("#rDays").value)); if (!(n >= 0 && n <= 30)) return toast("請填 0～30"); S.store.saveSettings({ remindDays: n }).then(() => toast("已儲存")); };
  $("#tAdd").onclick = () => { const v = $("#tName").value.trim(); if (!v || S.team.includes(v)) return; S.store.saveTeam(S.team.concat(v)); };
  $("#app").querySelectorAll("[data-tdel]").forEach(b => b.onclick = () => S.store.saveTeam(S.team.filter((_, i) => i !== +b.dataset.tdel)));
  $("#exp").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ exported: new Date().toISOString(), team: S.team, cases: S.cases }, null, 2)], { type: "application/json" }));
    a.download = `工程時程備份-${todayIso()}.json`; a.click();
  };
  const imp = $("#imp");
  if (imp) imp.onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const d = JSON.parse(await f.text()); for (const c of d.cases || []) await S.store.saveCase(c); if (d.team) await S.store.saveTeam(d.team); toast(`已匯入 ${(d.cases || []).length} 案`); }
    catch (er) { toast("匯入失敗：" + er.message); }
  };
}

boot().catch(e => { $("#app").innerHTML = `<div class="warn"><b>系統載入失敗</b><span>${esc(e.message)}</span></div>`; });
