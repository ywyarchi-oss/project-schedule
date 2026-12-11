// 資料儲存：雲端（Firebase Firestore）或單機試用（瀏覽器 localStorage）。
// 案件文件格式見 reminders.js 開頭說明。
import { FIREBASE, ALLOWED_EMAIL } from "./firebase-config.js";

const FB = "https://www.gstatic.com/firebasejs/10.12.2/";

export async function createStore() {
  if (FIREBASE && FIREBASE.projectId) return new CloudStore();
  return new LocalStore();
}

function newId() { return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function clean(o) { return JSON.parse(JSON.stringify(o)); } // Firestore 不接受 undefined

/* ---------- 單機試用 ---------- */
class LocalStore {
  constructor() { this.mode = "local"; this.KEY = "ps-cases-v1"; this.TEAM = "ps-team-v1"; this.subs = []; this.tsubs = []; }
  _read() { try { return JSON.parse(localStorage.getItem(this.KEY) || "[]"); } catch { return []; } }
  _write(a) { localStorage.setItem(this.KEY, JSON.stringify(a)); this.subs.forEach(f => f(a)); }
  onAuth(cb) { cb({ email: "單機試用", local: true }); }
  async signIn() {} async signOut() {}
  subscribe(cb) { this.subs.push(cb); cb(this._read()); }
  async saveCase(doc) {
    const a = this._read(); doc = clean(doc);
    if (!doc.id) doc.id = newId();
    doc.updatedAt = new Date().toISOString();
    const i = a.findIndex(x => x.id === doc.id);
    if (i >= 0) a[i] = doc; else a.push(doc);
    this._write(a); return doc.id;
  }
  async deleteCase(id) { this._write(this._read().filter(x => x.id !== id)); }
  subscribeTeam(cb) { this.tsubs.push(cb); try { cb(JSON.parse(localStorage.getItem(this.TEAM) || "[]")); } catch { cb([]); } }
  async saveTeam(list) { localStorage.setItem(this.TEAM, JSON.stringify(list)); this.tsubs.forEach(f => f(list)); }
  _settings() { try { return JSON.parse(localStorage.getItem("ps-settings-v1") || "{}"); } catch { return {}; } }
  subscribeSettings(cb) { this.ssubs = (this.ssubs || []).concat(cb); cb(this._settings()); }
  async saveSettings(patch) { const v = Object.assign(this._settings(), patch); localStorage.setItem("ps-settings-v1", JSON.stringify(v)); (this.ssubs || []).forEach(f => f(v)); }
}

/* ---------- 雲端（Firebase） ---------- */
class CloudStore {
  constructor() { this.mode = "cloud"; this.ready = this._init(); }
  async _init() {
    const [app, auth, fs] = await Promise.all([
      import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-firestore.js"),
    ]);
    this.app = app.initializeApp(FIREBASE);
    this.A = auth; this.F = fs;
    this.auth = auth.getAuth(this.app);
    this.db = fs.getFirestore(this.app);
  }
  onAuth(cb) {
    this.ready.then(() => this.A.onAuthStateChanged(this.auth, async u => {
      if (u && ALLOWED_EMAIL && u.email.toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
        await this.A.signOut(this.auth);
        cb(null, `${u.email} 沒有使用權限，請改用事務所共用的帳號登入。`);
        return;
      }
      cb(u ? { email: u.email } : null);
    }));
  }
  async signIn() {
    await this.ready;
    const p = new this.A.GoogleAuthProvider();
    p.setCustomParameters({ prompt: "select_account" });
    await this.A.signInWithPopup(this.auth, p);
  }
  async signOut() { await this.ready; await this.A.signOut(this.auth); }
  subscribe(cb, onErr) {
    this.ready.then(() => {
      this.F.onSnapshot(this.F.collection(this.db, "cases"),
        snap => cb(snap.docs.map(d => Object.assign({}, d.data(), { id: d.id }))),
        e => onErr && onErr(e));
    });
  }
  async saveCase(doc) {
    await this.ready;
    doc = clean(doc);
    const id = doc.id || newId();
    delete doc.id;
    doc.updatedAt = new Date().toISOString();
    await this.F.setDoc(this.F.doc(this.db, "cases", id), doc);
    return id;
  }
  async deleteCase(id) { await this.ready; await this.F.deleteDoc(this.F.doc(this.db, "cases", id)); }
  subscribeTeam(cb) {
    this.ready.then(() => this.F.onSnapshot(this.F.doc(this.db, "settings", "team"), s => cb((s.exists() && s.data().members) || [])));
  }
  async saveTeam(list) { await this.ready; await this.F.setDoc(this.F.doc(this.db, "settings", "team"), { members: list }); }
  subscribeSettings(cb) {
    this.ready.then(() => this.F.onSnapshot(this.F.doc(this.db, "settings", "general"), s => cb((s.exists() && s.data()) || {})));
  }
  async saveSettings(patch) { await this.ready; await this.F.setDoc(this.F.doc(this.db, "settings", "general"), patch, { merge: true }); }
}
