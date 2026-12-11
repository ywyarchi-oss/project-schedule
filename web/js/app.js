// 工程時程管理系統：畫面
import { fmt, isoOf, dayOf } from "./calendar.js";
import { toRows, requiredDates, MissingDate, paramsWithStd } from "./engine.js";
import { validateCase } from "./validate.js";
import { fees, payAmounts, overdueRule, stageAmounts, money } from "./money.js";
import { calendarFor, computeCase, deadlines, upcoming, nextDeadline, penaltyFor, noticeDue, todayDay, submitAlerts } from "./reminders.js";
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

function toast(t) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2600); }
function leftText(left, done) {
  if (done) return `<span class="left-done">已完成 ${esc(done.slice(5).replace("-", "/"))}</span>`;
  if (left < 0) return `<span class="left-late">逾期 ${-left} 天</span>`;
  if (left === 0) return `<span class="left-late">今天到期</span>`;
  if (left <= 3) return `<span class="left-soon">剩 ${left} 天</span>`;
  return `<span class="left-ok">剩 ${left} 天</span>`;
}
const kindTag = k => ({ item: '<span class="kind">期限</span>', periodic: '<span class="kind">月報</span>', notice: '<span class="kind notice">修正通知</span>', pay: '<span class="kind pay">請款</span>' }[k] || "");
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
  const m = h.match(/^#\/case\/([^/]+)/);
  if (m) {
    if (fromData && S.caseId === m[1] && document.activeElement?.closest?.("#params, #fees")) return updateCase(); // 正在改參數，不重畫輸入框
    return renderCase(m[1], fromData);
  }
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

/* ---------------- 繳交提醒列（每頁上方） ---------------- */
function renderAlert() {
  const box = $("#alert");
  if (!S.user || !S.loaded || !S.CAL) { box.innerHTML = ""; document.title = "工程時程管理系統"; return; }
  const t = today(), days = S.remindDays;
  const list = submitAlerts(S.cases, S.CAL, t, days);
  document.title = (list.length ? `(${list.length}) ` : "") + "工程時程管理系統";
  if (!list.length) { box.innerHTML = ""; return; }
  const late = list.filter(x => x.d.due < t).length;
  const when = l => l < 0 ? `逾期 ${-l} 天` : l === 0 ? "今天到期" : l === 1 ? "明天到期" : l === 2 ? "後天到期" : `${l} 天後到期`;
  const MAX = 6;
  let h = `<div class="alertbar" role="alert"><div class="ah"><span>繳交提醒：${list.length} 項${late ? `（${late} 項已逾期）` : ""}</span><span class="small" style="font-weight:400">到期前 ${days} 天起顯示</span><span class="spacer"></span><button class="mini" id="alToggle">${S.alertOpen ? "收起" : "展開"}</button></div>`;
  if (S.alertOpen) {
    for (const { c, d } of list.slice(0, MAX)) {
      const cls = d.left < 0 ? "late" : d.left === 0 ? "today" : "soon";
      h += `<div class="al-row ${cls}"><span class="al-when">${when(d.left)}</span>
        <span class="al-what"><a href="#/case/${c.id}">${esc(c.setup.case.name)}</a>：${esc(d.label)}　<span class="num">${fmt(d.due)}</span>${c.owner ? `　<span class="muted small">負責 ${esc(c.owner)}</span>` : ""}
        ${d.penaltyNow ? `　<span class="left-late num">違約金試算 ${money(d.penaltyNow.amount)} 元</span>` : ""}</span>
        <button class="mini" data-aldone="${c.id}|${esc(d.key)}">已交件</button></div>`;
    }
    if (list.length > MAX) h += `<div class="al-more">還有 ${list.length - MAX} 項，請看 <a href="#/">總覽</a>。</div>`;
  }
  box.innerHTML = h + "</div>";
  $("#alToggle").onclick = () => { S.alertOpen = !S.alertOpen; renderAlert(); };
  box.querySelectorAll("[data-aldone]").forEach(b => b.onclick = () => { const [id, key] = b.dataset.aldone.split("|"); b.disabled = true; markDone(id, key, todayIso()); });
}

function renderLogin() {
  $("#app").innerHTML = `<div class="card login"><h1>工程時程管理系統</h1>
    <p class="sub">請用事務所共用的 Google 帳號登入${ALLOWED_EMAIL ? `（${esc(ALLOWED_EMAIL)}）` : ""}。</p>
    <p><button class="primary" id="login">以 Google 帳號登入</button></p></div>`;
  $("#login").onclick = () => S.store.signIn().catch(e => toast("登入失敗：" + (e.code || e.message)));
}

/* ---------------- 總覽 ---------------- */
function renderHome() {
  const t = today();
  const fOwner = S.fOwner || "", fStatus = S.fStatus || "active";
  const cases = S.cases.filter(c => !isTrashed(c) && (fStatus === "all" || (c.status || "active") === fStatus) && (!fOwner || c.owner === fOwner))
    .sort((a, b) => (a.setup.case.name || "").localeCompare(b.setup.case.name || "", "zh-Hant"));
  const rows = [];
  const missing = new Set();
  for (const c of cases) {
    if ((c.status || "active") !== "active") continue;
    try {
      for (const d of upcoming(c, S.CAL, t)) rows.push({ c, d });
      computeCase(c, S.CAL).r.missingYears.forEach(y => missing.add(y));
    } catch (e) { rows.push({ c, err: e.message }); }
  }
  rows.sort((a, b) => (a.d?.due ?? 0) - (b.d?.due ?? 0));
  const owners = [...new Set([...S.team, ...S.cases.map(c => c.owner).filter(Boolean)])];

  let h = `<div class="row2"><div><h1>總覽</h1><p class="sub">今天 ${fmt(t)} · 進行中 ${S.cases.filter(c => (c.status || "active") === "active").length} 案</p></div><span class="spacer"></span>
    <label class="small muted">負責</label><select id="fOwner"><option value="">全部</option>${owners.map(o => `<option ${o === fOwner ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>
    <select id="fStatus"><option value="active" ${fStatus === "active" ? "selected" : ""}>進行中</option><option value="closed" ${fStatus === "closed" ? "selected" : ""}>已結案</option><option value="all" ${fStatus === "all" ? "selected" : ""}>全部</option></select></div>`;
  if (S.store.mode === "local") h += `<div class="warn note"><b>單機試用</b><span>目前資料只存在這台電腦的瀏覽器，換電腦或清除瀏覽器資料就看不到。設定好 Firebase 後就會改成雲端共用（見「設定」）。</span></div>`;
  if (missing.size) h += `<div class="warn note"><b>辦公日曆</b><span>尚未匯入 ${[...missing].sort().join("、")} 年的政府辦公日曆，這些年份只避開週六、日。人事總處公告後請 Claude 更新。</span></div>`;

  h += `<section class="card"><h2>到期提醒（已逾期及 7 天內）</h2>`;
  if (!S.cases.length) h += `<p class="empty">還沒有案件。把新案契約交給 Claude 轉成設定檔，再到「新增案件」匯入。</p>`;
  else if (!rows.length) h += `<p class="empty">沒有 7 天內到期或逾期的項目。</p>`;
  else {
    h += `<div class="tablewrap"><table class="stack"><thead><tr><th>案件</th><th>項目</th><th>應交日</th><th>狀態</th><th class="r">違約金試算</th><th>負責</th><th></th></tr></thead><tbody>`;
    for (const { c, d, err } of rows) {
      if (err) { h += `<tr class="late"><td data-l="案件"><a href="#/case/${c.id}">${esc(c.setup.case.name)}</a></td><td data-l="" colspan="6">${esc(err)}，請到案件頁的「排程參數」填入。</td></tr>`; continue; }
      h += `<tr class="${d.left < 0 ? "late" : ""}"><td data-l="案件"><a href="#/case/${c.id}">${esc(c.setup.case.name)}</a></td>
        <td data-l="項目"><div>${kindTag(d.kind)} ${esc(d.label)}<div class="tbasis">${esc(d.basis || "")}</div></div></td>
        <td data-l="應交日" class="nowrap num">${fmt(d.due)}</td><td data-l="狀態" class="nowrap">${leftText(d.left)}</td>
        <td data-l="違約金" class="r num nowrap">${d.penaltyNow ? "<div>" + money(d.penaltyNow.amount) + "<div class='tbasis'>" + esc(d.penaltyNow.text) + "</div></div>" : "—"}</td>
        <td data-l="負責" class="nowrap">${esc(c.owner || "—")}</td>
        <td data-l="" class="nowrap"><button class="mini" data-done="${c.id}|${esc(d.key)}">${d.kind === "pay" ? "已請款" : "已完成"}</button></td></tr>`;
    }
    h += `</tbody></table></div>`;
  }
  h += `</section>`;

  h += `<section class="card"><h2>案件</h2>`;
  if (!cases.length) h += `<p class="empty">沒有符合條件的案件。</p>`;
  else {
    h += `<div class="tablewrap"><table class="stack"><thead><tr><th>案名</th><th>甲方</th><th>負責</th><th>下一個期限</th><th>狀態</th><th class="r">服務費</th></tr></thead><tbody>`;
    for (const c of cases) {
      let nd = null; try { nd = nextDeadline(c, S.CAL, t); } catch {}
      h += `<tr class="click" data-go="${c.id}"><td data-l="案名"><b>${esc(c.setup.case.name)}</b></td><td data-l="甲方">${esc(c.setup.case.owner || "")}</td><td data-l="負責">${esc(c.owner || "—")}</td>
        <td data-l="下一個期限">${nd ? "<div>" + esc(nd.label) + `<div class="tmeta">${fmt(nd.due)} · ${leftText(nd.due - t)}</div></div>` : "—"}</td>
        <td data-l="狀態">${(c.status || "active") === "active" ? "進行中" : "已結案"}</td><td data-l="服務費" class="r num">${money(fees(c.setup, c.values).total)}</td></tr>`;
    }
    h += `</tbody></table></div>`;
  }
  h += `</section>`;
  $("#app").innerHTML = h;
  $("#fOwner").onchange = e => { S.fOwner = e.target.value; renderHome(); };
  $("#fStatus").onchange = e => { S.fStatus = e.target.value; renderHome(); };
  $("#app").querySelectorAll("[data-go]").forEach(tr => tr.onclick = () => location.hash = "#/case/" + tr.dataset.go);
  $("#app").querySelectorAll("[data-done]").forEach(b => b.onclick = () => { const [id, key] = b.dataset.done.split("|"); markDone(id, key, todayIso()); });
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
    <p class="small muted">日期請照實際狀況填，系統不會自動帶入。標 * 的是契約期限的起算日，一定要填。</p>
    <div class="row2">
    ${dates.map(p => `<label>${esc(p.label)}${need.includes(p.k) ? ' <b class="left-late">*</b>' : ""} <input type="date" class="nDate" data-k="${esc(p.k)}" value="${esc(dup?.values?.[p.k] || "")}"></label>`).join("")}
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

/* ---------------- 案件頁 ---------------- */
function renderCase(id, fromData) {
  const c = byId(id);
  if (!c) { $("#app").innerHTML = `<div class="warn"><b>找不到案件</b><span>可能已被永久刪除。<a href="#/">回總覽</a>・<a href="#/trash">看垃圾桶</a></span></div>`; return; }
  if (fromData && S.caseId === id && S.caseStatus === c.status) return updateCase();
  S.caseId = id; S.caseStatus = c.status; S.showAll = false; S.showDone = false; S.progAll = false;
  const s = c.setup;
  $("#app").innerHTML = `
  <div class="row2"><div><h1>${esc(s.case.name)}</h1>
    <p class="sub">甲方：${esc(s.case.owner || "")} · ${esc(s.contract?.title || "")}（${esc(s.contract?.version || "")}）· 契約檔：${esc(s.contract?.file || "—")}</p></div>
    <span class="spacer"></span>
    <label class="small muted">負責</label><select id="cOwner"><option value="">（未指定）</option>${[...new Set([...S.team, c.owner].filter(Boolean))].map(t => `<option ${t === c.owner ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
    ${isTrashed(c) ? "" : `<button class="danger" id="del">移到垃圾桶</button>`}
  </div>
  ${isTrashed(c) ? `<div class="warn note"><b>在垃圾桶</b><span>這個案件在垃圾桶裡，不會出現在總覽與提醒；${Math.max(0, daysLeft(c, today()))} 天後自動永久刪除。 <button class="mini primary" id="tRestore">還原</button> <button class="mini danger" id="tPurge">永久刪除</button></span></div>` : ""}
  <section class="keys" id="keys"></section>
  <section class="warns" id="warns"></section>
  <section class="card"><h2>實際進度</h2><p class="small muted">各階段核定、完成後填上實際日期，後面的工項會從實際日期重新推算；「原訂」是完全沒填實際日期時的進度。</p><div class="tablewrap" id="prog"></div></section>
  <section class="card"><h2>期限與完成紀錄</h2><p class="small muted">完成後填上實際完成日，就不會再出現在提醒裡。預設只列已逾期與 60 天內的項目。（實際日期帶動後續工項順延，下一步會加入。）</p><div class="tablewrap" id="dl"></div></section>
  <section class="card"><h2>修正通知追蹤</h2>
    <p class="small muted">收到甲方要求修改的通知時記在這裡，系統依契約算出應交日（通知送達次日起算，末日遇休息日順延）。</p>
    <form class="nform" id="nform" autocomplete="off">
      <div><label for="nType">送審資料</label><select id="nType">${(s.noticeTypes || [{ k: "other", name: "其他" }]).map(t => `<option value="${esc(t.k)}">${esc(t.name)}${t.days ? `（${t.days} 日）` : "（依甲方期限）"}</option>`).join("")}</select></div>
      <div><label for="nLabel">說明／甲方文號（選填）</label><input id="nLabel" maxlength="80" placeholder="例：大鄉建字第 115xxxx 號"></div>
      <div><label for="nDate">通知送達日</label><input id="nDate" type="date" required value="${todayIso()}"></div>
      <div><label for="nDays">期限（日）</label><input id="nDays" type="number" min="1" step="1" required></div>
      <div><button class="primary" type="submit">新增</button></div>
      <div class="basis"><span id="nBasis"></span> · 應交日 <b class="num" id="nPreview">—</b></div>
    </form>
    <div class="tablewrap" id="ntbl" style="margin-top:10px"></div></section>
  <section class="card"><button type="button" class="foldhead" id="pToggle" aria-expanded="false" aria-controls="pBody"><span class="caret">▸</span> 排程參數 <span class="small muted" id="pSummary"></span></button>
    <div id="pBody" hidden style="margin-top:12px"><div class="params" id="fees" style="margin-bottom:14px;padding-bottom:14px;border-bottom:1px solid var(--line)"></div><div class="params" id="params"></div></div>
    <div class="row2" style="margin-top:12px">
      <label class="small muted" for="zoom">甘特圖比例</label>
      <select id="zoom"><option value="5">細（週）</option><option value="3" selected>標準</option><option value="1.6">總覽（全期）</option></select>
      <button id="copy">複製工項表（可貼到 Excel）</button>
      <select id="pdfSize" aria-label="紙張"><option value="A3">A3 橫式</option><option value="A4">A4 橫式</option></select>
      <button id="pdf">匯出甘特圖 PDF</button>
      <button id="dl-json">下載設定檔</button>
      <span class="spacer"></span>
      ${isTrashed(c) ? "" : `<button id="close">${(c.status || "active") === "active" ? "結案" : "重新開啟"}</button>`}
    </div></section>
  <section><div class="legend">
    <span><i class="sw b"></i>乙方工作</span><span><i class="sw l"></i>乙方持續性／視需要</span><span><i class="sw o"></i>甲方審查／外部機關</span>
    <span><i class="sw r"></i>時程風險</span><span><i class="dm"></i>里程碑</span><span><i class="dm p"></i>請款節點</span></div>
    <div class="gwrap" id="gantt"></div></section>
  <section class="card"><h2>請款時程</h2><div class="tablewrap" id="pay"></div></section>
  <section class="card"><h2>契約備註</h2><div id="memo"></div></section>`;
  S.ppd = 3;
  renderParams(c);
  bindCase(c);
  updateCase();
}

function renderFees(c) {
  const box = $("#fees"); if (!box) return;
  const f = fees(c.setup, c.values);
  const field = (k, label, v, def, show) => show ? `<div class="param"><label for="f-${k}"><span>${label}（元）</span><span class="chip c">契約</span></label>
    <input id="f-${k}" type="number" min="0" step="1" inputmode="numeric" value="${v ?? ""}" placeholder="${def ?? ""}">
    <div class="hint">${def != null ? `依契約試算 ${money(def)}` : "請填金額"}${v !== def && def != null && v != null ? "・已修改" : ""}</div></div>` : "";
  box.innerHTML = field("feeDesign", "規劃設計費", f.design, f.defDesign, true) + field("feeSupervise", "監造費", f.supervise, f.defSupervise, f.sShare > 0) +
    `<div class="param"><label><span>服務費合計（元）</span></label><div class="num" id="feeTotal" style="font-size:16px;padding:6px 0">${money(f.total)}</div><div class="hint">請款金額、違約金依此計算</div></div>`;
  box.querySelectorAll("input").forEach(i => i.addEventListener("input", ev => {
    const cur = byId(S.caseId); cur.values = cur.values || {};
    const k = ev.target.id.slice(2);
    if (ev.target.value === "") delete cur.values[k]; else cur.values[k] = Math.max(0, Math.round(Number(ev.target.value)));
    $("#feeTotal").textContent = money(fees(cur.setup, cur.values).total);
    updateCase();
    clearTimeout(S.pt); S.pt = setTimeout(() => save(byId(S.caseId)), 700);
  }));
}

function renderParams(c) {
  renderFees(c);
  const box = $("#params"); box.innerHTML = "";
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
      updateCase();
      clearTimeout(S.pt); S.pt = setTimeout(() => save(byId(S.caseId)), 700);
    });
  }
}

function paramsOpen(v) {
  try { if (v === undefined) return localStorage.getItem("ps-params-open") === "1"; localStorage.setItem("ps-params-open", v ? "1" : "0"); } catch {}
  return !!v;
}
function setParamsFold(open) {
  const b = $("#pToggle"); if (!b) return;
  $("#pBody").hidden = !open;
  b.setAttribute("aria-expanded", open ? "true" : "false");
  b.querySelector(".caret").textContent = open ? "▾" : "▸";
}
function paramSummary(c) {
  const el = $("#pSummary"); if (!el) return;
  const v = c.values || {}, f = fees(c.setup, v);
  const d = k => v[k] ? v[k].replace(/-/g, "/") : "未填";
  el.textContent = `簽約日 ${d("sign")}・決標日 ${d("award")}・服務費合計 ${money(f.total)} 元（點開可修改金額、日期與天數）`;
}

function bindCase(c) {
  const id = c.id;
  setParamsFold(paramsOpen());
  paramSummary(c);
  $("#pToggle").onclick = () => { const open = $("#pBody").hidden; paramsOpen(open); setParamsFold(open); };
  $("#cOwner").onchange = e => { const x = structuredClone(byId(id)); x.owner = e.target.value; save(x); };
  $("#zoom").onchange = e => { S.ppd = Number(e.target.value) || 3; updateCase(); };
  $("#copy").onclick = () => {
    let r; try { ({ r } = computeCase(byId(id), S.CAL)); } catch (e) { return toast(e.message); }
    const lines = [["階段", "工項", "負責", "開始日", "結束日", "天數", "契約依據"].join("\t")].concat(toRows(r).map(x => [x.phase, x.name, x.kind === "milestone" ? "里程碑" : x.who, x.start, x.end, x.days, x.basis].join("\t")));
    navigator.clipboard.writeText(lines.join("\n")).then(() => toast("已複製，可直接貼到 Excel"), () => toast("瀏覽器不允許複製"));
  };
  $("#dl-json").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(byId(id).setup, null, 2)], { type: "application/json" }));
    a.download = (byId(id).setup.case.name || "案件").replace(/[\\/:*?"<>|]/g, "") + ".json"; a.click();
  };
  const cl = $("#close"); if (cl) cl.onclick = () => { const x = structuredClone(byId(id)); x.status = (x.status || "active") === "active" ? "closed" : "active"; save(x).then(() => renderCase(id)); };
  $("#pdf").onclick = () => window.open(location.pathname + "#/print/" + id + "?size=" + $("#pdfSize").value, "_blank");
  const del = $("#del"); if (del) del.onclick = () => { del.disabled = true; trashCase(id); };
  const tr = $("#tRestore"); if (tr) tr.onclick = () => { tr.disabled = true; restoreCase(id).then(() => renderCase(id)); };
  const tp = $("#tPurge"); if (tp) tp.onclick = () => { purgeButton(tp, id); };
  // 修正通知
  const sel = $("#nType"), nDate = $("#nDate"), nDays = $("#nDays");
  const sync = fromSel => {
    const t = (byId(id).setup.noticeTypes || []).find(x => x.k === sel.value) || {};
    if (fromSel) { nDays.value = t.days || ""; nDays.placeholder = t.days ? "" : "依通知填寫"; }
    $("#nBasis").textContent = t.basis || "";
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
    const x = structuredClone(byId(id)); x.notices = x.notices || [];
    const t = (x.setup.noticeTypes || []).find(y => y.k === sel.value) || {};
    x.notices.push({ id: "n" + Date.now().toString(36), type: sel.value, name: t.name || "修正通知", label: $("#nLabel").value.trim().slice(0, 80), notice: nDate.value, days: d, submittedOn: "", created: new Date().toISOString() });
    $("#nLabel").value = "";
    save(x).then(() => toast("已新增修正通知"));
  };
}

function updateCase() {
  const c = byId(S.caseId); if (!c) return;
  paramSummary(c);
  const t = today();
  let r, list, cal;
  let base;
  try { ({ list, r, cal } = deadlines(c, S.CAL)); base = computeCase(c, S.CAL, true).base; }
  catch (e) {
    const miss = e instanceof MissingDate;
    $("#keys").innerHTML = ""; $("#dl").innerHTML = ""; $("#prog").innerHTML = ""; $("#gantt").innerHTML = ""; $("#pay").innerHTML = "";
    $("#warns").innerHTML = `<div class="warn"><b>${miss ? "缺少日期" : "計算錯誤"}</b><span>${esc(e.message)}${miss ? "：請在下方「排程參數」填入，期限才算得出來。" : ""}</span></div>`;
    return;
  }
  const B = id => r.byId[id];
  const amt = payAmounts(c.setup, c.values);

  // 關鍵日期
  const keys = r.items.filter(i => i.kind === "milestone").map(i => {
    const pct = i.pay ? r.pays.filter(p => p.date === i.date).reduce((a, p) => a + p.pct, 0) : 0;
    const amt2 = i.pay ? r.pays.reduce((a, p, k) => a + (p.date === i.date ? (amt[k] || 0) : 0), 0) : 0;
    return `<div class="key${i.pay ? " pay" : ""}"><div class="k">${esc(i.name)}</div><div class="v">${fmt(i.date)}</div><div class="d">${pct ? `請款 ${Math.round(pct * 10) / 10}%${amt2 ? "・" + money(amt2) + " 元" : ""}` : "簽約後第 " + (i.date - r.sign + 1) + " 天"}</div></div>`;
  });
  $("#keys").innerHTML = keys.join("");

  // 警示
  const w = [];
  for (const d of list.filter(d => !d.done && d.kind !== "pay" && d.due - t <= 3)) {
    const p = penaltyFor(c, d, t);
    w.push(`<div class="warn"><b>${d.due < t ? "逾期" : d.due === t ? "今天到期" : "即將到期"}</b><span>${esc(d.label)}：應於 ${fmt(d.due)} 前完成，${leftText(d.due - t)}${p ? `，違約金試算 <b class="num">${money(p.amount)}</b> 元（${esc(p.text)}）` : ""}。</span></div>`);
  }
  if (r.missingYears.length) w.push(`<div class="warn note"><b>辦公日曆</b><span>尚未匯入 ${r.missingYears.join("、")} 年的政府辦公日曆，這些年份只避開週六、日。</span></div>`);
  for (const it of r.items) if (it.riskIf && r.params[it.riskIf.param] > it.riskIf.gt) w.push(`<div class="warn"><b>時程風險</b><span>${esc(it.name)}預估 ${r.params[it.riskIf.param]} 天，超過 ${it.riskIf.gt} 天。${esc(it.basis || "")}</span></div>`);
  const od = overdueRule(c.setup, c.values);
  if (od) w.push(`<div class="warn info"><b>違約金</b><span>逾期每日 <b class="num">${money(od.perDay)}</b> 元；上限 ${Object.entries(od.caps).map(([k, v]) => `${STAGE[k] || k} ${money(v)}`).join("、")} 元。</span></div>`);
  $("#warns").innerHTML = w.join("");

  // 實際進度
  {
    const show = it => it.kind !== "periodic" && (S.progAll || it.kind === "milestone" || it.kind === "cycle" || it.remind);
    const at = it => it.kind === "milestone" ? it.date : it.end;
    let ph = null, rows = "", hidden = 0;
    for (const it of r.items) {
      if (it.kind === "periodic") continue;
      if (!show(it)) { hidden++; continue; }
      if (it.phase !== ph) { ph = it.phase; rows += `<tr><td colspan="5" style="background:var(--bg);font-weight:700">${esc(ph)}</td></tr>`; }
      const b = base.byId[it.id], cur = at(it), plan = at(b), diff = cur - plan;
      const act = (c.done || {})[it.id] || "";
      rows += `<tr><td data-l="項目">${it.kind === "milestone" ? "<b>" + esc(it.name) + "</b>" : esc(it.name)}${it.who ? ` <span class="tag${it.who === "乙方" ? "" : " o"}">${it.who}</span>` : ""}</td>
        <td data-l="原訂" class="num nowrap">${fmt(plan)}</td>
        <td data-l="目前預估" class="num nowrap">${act ? '<span class="left-done">已發生</span>' : fmt(cur)}</td>
        <td data-l="${it.kind === "milestone" ? "實際日期" : "實際完成日"}" class="nowrap"><input type="date" class="actDate" data-key="${esc(it.id)}" value="${esc(act)}"></td>
        <td data-l="差異" class="nowrap num">${diff === 0 ? '<span class="muted">—</span>' : diff > 0 ? `<span class="left-late">晚 ${diff} 天</span>` : `<span class="left-done">早 ${-diff} 天</span>`}</td></tr>`;
    }
    $("#prog").innerHTML = `<table class="stack"><thead><tr><th>項目</th><th>原訂</th><th>目前預估</th><th>實際日期</th><th>差異</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="row2" style="margin-top:8px"><button class="mini" id="progAll">${S.progAll ? "只顯示里程碑與繳交項目" : `顯示全部工項（另 ${hidden} 項）`}</button></div>`;
    $("#progAll").onclick = () => { S.progAll = !S.progAll; updateCase(); };
    $("#prog").querySelectorAll(".actDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));
  }

  // 期限表
  let h = `<table class="stack"><thead><tr><th>項目</th><th>應交日</th><th>狀態</th><th class="r">違約金試算</th><th>實際完成日</th></tr></thead><tbody>`;
  const open = list.filter(d => !d.done), closed = list.filter(d => d.done);
  const near = open.filter(d => S.showAll || d.due <= t + 60);
  const shown = near.concat(S.showDone ? closed : []);
  if (!shown.length) h += `<tr><td colspan="5" class="empty">60 天內沒有未完成的期限。</td></tr>`;
  for (const d of shown) {
    const p = penaltyFor(c, d, t);
    h += `<tr class="${d.done ? "doneRow" : d.due < t ? "late" : ""}"><td data-l="項目"><div>${kindTag(d.kind)} ${esc(d.label)}${d.estimate ? ' <span class="tbasis">（預估）</span>' : ""}<div class="tbasis">${esc(d.basis || "")}</div></div></td>
      <td data-l="應交日" class="nowrap num">${fmt(d.due)}</td><td data-l="狀態" class="nowrap">${leftText(d.due - t, d.done)}</td>
      <td data-l="違約金" class="r num nowrap">${p ? money(p.amount) : "—"}</td>
      <td data-l="完成日" class="nowrap"><input type="date" class="doneDate" data-key="${esc(d.key)}" value="${esc(d.done || "")}"> ${d.done ? "" : `<button class="mini" data-today="${esc(d.key)}">今天</button>`}</td></tr>`;
  }
  const more = open.length - near.length;
  h += `</tbody></table><div class="row2" style="margin-top:8px">` +
    (more > 0 ? `<button class="mini" id="showAll">顯示 60 天後的期限（${more} 項）</button>` : (S.showAll ? `<button class="mini" id="showAll">只顯示 60 天內</button>` : "")) +
    (closed.length ? `<button class="mini" id="showDone">${S.showDone ? "隱藏" : "顯示"}已完成（${closed.length} 項）</button>` : "") + `</div>`;
  $("#dl").innerHTML = h;
  const sa = $("#showAll"); if (sa) sa.onclick = () => { S.showAll = !S.showAll; updateCase(); };
  const sd = $("#showDone"); if (sd) sd.onclick = () => { S.showDone = !S.showDone; updateCase(); };
  $("#dl").querySelectorAll(".doneDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));
  $("#dl").querySelectorAll("[data-today]").forEach(b => b.onclick = () => markDone(c.id, b.dataset.today, todayIso()));

  // 修正通知表
  const ns = list.filter(d => d.kind === "notice");
  if (!ns.length) $("#ntbl").innerHTML = `<p class="empty">尚無修正通知。</p>`;
  else {
    let n = `<table><thead><tr><th>送審資料</th><th>通知送達日</th><th class="r">期限</th><th>應交日</th><th>狀態</th><th></th></tr></thead><tbody>`;
    for (const d of ns) n += `<tr class="${d.done ? "doneRow" : d.due < t ? "late" : ""}"><td>${esc(d.notice.name)}${d.notice.label ? `<div class="tbasis">${esc(d.notice.label)}</div>` : ""}</td>
      <td class="num nowrap">${fmt(dayOf(d.notice.notice))}</td><td class="r num">${esc(d.notice.days)} 日</td><td class="num nowrap"><b>${fmt(d.due)}</b></td><td class="nowrap">${leftText(d.due - t, d.done)}</td>
      <td class="nowrap"><button class="mini danger" data-ndel="${esc(d.notice.id)}">刪除</button></td></tr>`;
    $("#ntbl").innerHTML = n + "</tbody></table>";
    $("#ntbl").querySelectorAll("[data-ndel]").forEach(b => b.onclick = () => {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "確定？"; return; }
      const x = structuredClone(byId(c.id)); x.notices = x.notices.filter(n => n.id !== b.dataset.ndel); save(x);
    });
  }

  // 甘特圖
  renderGantt($("#gantt"), r, { ppd: S.ppd, today: t, done: c.done || {} });

  // 請款
  let p = `<table><thead><tr><th>期別</th><th>請款條件</th><th class="r">比例</th><th class="r">金額（元）</th><th>預估請款日</th><th>預估入帳日</th><th>實際請款</th><th>依據</th></tr></thead><tbody>`;
  r.pays.forEach((x, i) => {
    const k = "pay:" + x.id, dn = (c.done || {})[k];
    p += `<tr><td class="nowrap">${esc(x.name)}</td><td>${esc(x.cond)}</td><td class="r num">${x.pct}%</td><td class="r num">${money(amt[i])}</td>
      <td class="num nowrap">${fmt(x.date)}${x.monthly ? " 起每月" : ""}</td><td class="num nowrap">${x.monthly ? "—" : fmt(x.receiveDate)}</td>
      <td class="nowrap"><input type="date" class="doneDate" data-key="${k}" value="${esc(dn || "")}"></td><td class="tbasis">${esc(x.basis || "")}</td></tr>`;
  });
  const fe = fees(c.setup, c.values);
  p += `<tr><td colspan="3"><b>合計</b></td><td class="r num"><b>${money(fe.total)}</b></td><td colspan="4" class="tbasis">規劃設計費 ${money(fe.design)}、監造費 ${money(fe.supervise)}（${Object.entries(stageAmounts(c.setup, c.values) || {}).map(([k, v]) => `${STAGE[k] || k} ${money(v)}`).join("、")}）</td></tr>`;
  $("#pay").innerHTML = p + "</tbody></table>";
  $("#pay").querySelectorAll(".doneDate").forEach(i => i.onchange = () => markDone(c.id, i.dataset.key, i.value));

  // 契約備註
  const s = c.setup, part = (t, a) => a?.length ? `<h2 style="margin-top:8px">${t}</h2><ul>${a.map(x => `<li>${esc(x.clause ? x.clause + "：" : "")}${esc(x.text)}</li>`).join("")}</ul>` : "";
  $("#memo").innerHTML = (part("契約空白、需向甲方確認", s.pending) + part("刪除線（甲方刪除、不適用）", s.struck) + part("與工程會範本不同之處", s.changes)) || `<p class="empty">無</p>`;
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
    <p class="small muted">要繳交的項目（送件期限、修正、月報、修正通知）從到期前幾天開始，在每一頁上方顯示提醒；已逾期的會一直顯示到標記完成。全團隊共用這個設定。</p>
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
