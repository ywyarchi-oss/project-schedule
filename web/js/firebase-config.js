// Firebase 設定（2026-12-11 使用者提供）。這些值本來就會出現在網頁上，不是密碼；
// 真正的保護是 Firestore 規則只允許共用帳號讀寫。
// 改成 null 會回到「單機試用」模式（資料只存在瀏覽器）。
export const FIREBASE = {
  apiKey: "AIzaSyBlst6peI40d_NrXSlw5v2e0uWAZw70y_c",
  authDomain: "project-schedule-ff191.firebaseapp.com",
  projectId: "project-schedule-ff191",
  storageBucket: "project-schedule-ff191.firebasestorage.app",
  messagingSenderId: "170875214025",
  appId: "1:170875214025:web:1d01a8498acdad4f9d5518",
};

// 只允許共用帳號：由 Firebase 主控台的 Firestore 規則把關（規則含 Email，不放進公開的儲存庫）。
// 這裡留空：其他帳號仍可按登入，但讀不到任何資料，畫面會提示改用共用帳號。
export const ALLOWED_EMAIL = "";