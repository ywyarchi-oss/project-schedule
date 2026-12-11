// Firebase 設定：使用者在 Firebase 主控台建立專案後，把「網頁應用程式」的設定貼到 FIREBASE。
// 保持 null 時，系統以「單機試用」模式執行（資料只存在這台電腦的瀏覽器）。
// 這些值本來就會出現在網頁上，不是密碼；真正的保護是 firestore.rules 只允許 ALLOWED_EMAIL 登入讀寫。
export const FIREBASE = null;
// 例：
// export const FIREBASE = {
//   apiKey: "AIza...",
//   authDomain: "xxx.firebaseapp.com",
//   projectId: "xxx",
//   appId: "1:...:web:...",
// };

// 允許登入的 Google 帳號（團隊共用的那一組），須與 firestore.rules 相同
export const ALLOWED_EMAIL = "";
