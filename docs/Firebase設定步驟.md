# Firebase 設定步驟（只需做一次）

做完後，把第 6 步複製的設定和「共用 Google 帳號的 Email」交給 Claude，Claude 會更新系統，之後全團隊就能用那個帳號登入、共用資料。費用：免費方案（Spark），不用綁信用卡。

**請用事務所共用的那個 Google 帳號操作。**

1. **建立專案**：打開 https://console.firebase.google.com → 「建立專案」→ 名稱輸入 `project-schedule` → Google Analytics 可以關掉 → 建立。
2. **開啟 Google 登入**：左邊選單「建構（Build）」→「Authentication」→「開始使用」→「登入方式（Sign-in method）」→ 選「Google」→ 打開「啟用」→「專案支援電子郵件」選共用帳號 →「儲存」。
3. **允許網站使用登入**：同一頁上方「設定（Settings）」→「已授權網域（Authorized domains）」→「新增網域」→ 輸入 `ywyarchi-oss.github.io` → 新增。
4. **建立資料庫**：左邊「建構」→「Firestore Database」→「建立資料庫」→ 位置選 `asia-east1 (Taiwan)` → 選「以正式版模式啟動（production mode）」→ 建立。
5. **設定權限**：Firestore 頁面上方「規則（Rules）」→ 把全部內容換成 Claude 提供的規則（儲存庫的 `firestore.rules`，Email 已改好）→「發布」。（這一步可以等 Claude 改好規則再做。）
6. **取得網頁設定**：左上齒輪「專案設定」→「一般」頁往下到「你的應用程式」→ 點 `</>`（網頁）→ 應用程式暱稱輸入 `web` →「註冊應用程式」→ 畫面會出現一段 `const firebaseConfig = { apiKey: ..., authDomain: ..., projectId: ..., ... }`，整段複製交給 Claude。

這段設定會出現在網頁原始碼裡，不是密碼；真正擋住外人的是第 5 步的規則（只有共用帳號能讀寫）。
