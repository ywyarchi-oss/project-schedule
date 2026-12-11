---
name: contract-to-schedule
description: 把公共工程技術服務契約（Word 或 PDF）轉成「工程時程管理系統」的案件設定檔（JSON）與核對摘要。使用者丟新案契約、要建案、要轉範本或要匯入系統時使用。
---

# 契約轉換：技術服務契約 → 案件設定檔

使用者是建築師事務所，不會寫程式。每個新案會把契約交給你，你產生設定檔，他匯入「工程時程管理系統」（儲存庫 ywyarchi-oss/project-schedule）。
**原則：每條規則都要有契約條號；契約沒寫、看不清楚的一律列入待確認，不可猜測。** 回覆用繁體中文、白話。

## 步驟

### 1. 準備
- 取得系統程式（已有就 `git pull`）：`git clone --depth 1 https://github.com/ywyarchi-oss/project-schedule`
- 讀 `docs/設定檔格式.md`（格式）與 `web/data/cases/dacun.json`（範例，大村鄉案，115.4.23 版契約）。`web/data/cases/` 裡若有其他案，挑契約版本最接近的當基準。
- 在 `project-schedule` 目錄跑 `npm install`（測試與檢查工具需要）。

### 2. 取出契約文字
- **Word（優先）**：`pandoc 契約.docx -t markdown --wrap=none -o contract.md`。刪除線會變成 `~~文字~~`，勾選是 `■`、未勾是 `□`。
- **PDF**：`pdftotext -layout 契約.pdf contract.txt`。勾選框、刪除線可能讀不出來 → 核對摘要要特別提醒使用者確認，並建議改給 Word 檔。掃描 PDF（抽不出文字）請使用者提供 Word。
- 用 `grep -n` 找條文，不要整份讀進來。

### 3. 逐條找規則（115.4.23 版條次；版本不同時條次可能移動，以內容為準）
| 條文 | 找什麼 | 寫到哪裡 |
|---|---|---|
| 第 2 條附件 1 | 委託項目勾選（規劃、設計、協辦招標、監造、其他） | 沒委託的階段，刪掉對應工項與請款 |
| 第 3 條、附件 1～2 | 各階段計價方式（■）、費率、建造費用、服務費、各階段分配比率 | `contract.fee`、`contract.stages`；空白→`pending` |
| 第 5 條第 17 款 | 審核、付款工作天；補助款 | `pays[].receive` |
| 第 5 條附件 1（建築）／附件 2（其他工程） | 各期給付條件與比率，**注意刪除線** | `pays`、`struck` |
| 第 7 條第 1 款（一） | 規劃設計期限、修正天數、分段進度 | `design`、`design_review.fix`、`params` |
| 第 7 條第 1 款（二） | 監造期間起訖 | `site`、`accepted` |
| 第 7 條第 1 款（四） | 不計入履約期限的期間 | 甲方審查、證照工項 `counts: false` |
| 第 7 條第 2 款 | 日曆天或工作天（■） | `contract.dayUnit`、各 `length.unit` |
| 第 7 條第 5 款 | 起算日當日算入與否、末日順延 | 起算 `offset`、`roll`、`contract.rollRule` |
| 第 8 條第 1 款 | 服務實施計畫書天數、甲方審查天數、改正天數、各階段審查天數 | `planDays`、`planRev`、`review` |
| 第 8 條第 13 款第 3 目 | 勞工名冊等提送天數 | 有天數→新增工項；空白→`pending` |
| 第 8 條第 15 款 | 技師簽證執行計畫天數 | `cert` |
| 第 8 條第 16 款 | （二）工作月報日期、（十一）監造計畫、（十三）細目編碼正確率 | `monthly_report`、`sup_plan`、`pending` |
| 第 9 條 | 估驗審查天數、到場義務 | `basis`、`penalties.punitive` |
| 第 10 條 | 保險期間 | `insurance`、`insExtra` |
| 第 12 條第 5 款 | 招標逾期可終止 | `award.basis`、`bid.riskIf` |
| 第 13 條 | 逾期違約金選項（■ 定額／階段價金％／總額％）、文書逾期、上限 | `penalties.daily`、`doc`、`caps.overdue` |
| 第 14 條 | 懲罰性違約金各款金額、上限 | `penalties.punitive`、`caps.punitive` |
| 第 15 條第 1 款 | 契約變更文件天數 | `basis`（修正通知類型用） |

讀法：
- 空白欄位寫「未載明者，為 X」→ 用 X，`basis` 註明「（空白，適用預設）」。空白又沒有預設 → `pending`。
- 兩個選項都沒勾 → `pending`。
- 甲方刪除的段落（刪除線）→ 不採用，記入 `struck`。
- 數字被機關改過（與範本預設不同）→ 照契約，記入 `changes`。

### 4. 產生設定檔
- 複製基準案的 JSON 再改。**意思相同的工項沿用同一個 id**（系統靠 id 比對差異）。
- `case`：案名、甲方從契約封面或第 1 條取；找不到就問使用者，不要編。
- `params` 的 `sign` 預設：使用者有給簽約日就用，否則用契約上的日期並在摘要提醒。
- 「假設」參數（證照、招標、施工工期、驗收、使照、結算）沿用基準案數值，`tag: "假設"`。
- `contract.convertedOn` 填今天，`contract.file` 填原檔名。

### 5. 檢查
```
node tools/check-case.mjs 新案.json --compare web/data/cases/dacun.json
```
有「格式錯誤」就修到沒有。逐項看輸出的關鍵日期是否合理（例：規劃設計期限是否等於簽約日＋天數）。

### 6. 交給使用者
- 檔名用案名簡稱，只用中英文、數字、空白、`-`、`_`，例如 `員林市民活動中心.json`，用 SendUserFile 傳送。
- 回覆內容（簡短，用表格）：
  1. 與基準契約不同的地方（最重要，放最前面）
  2. 契約空白、需向甲方確認的項目
  3. 刪除線條文
  4. 請款金額與時間、每日逾期違約金與各階段上限
  5. 用 PDF 轉換時：提醒勾選框與刪除線需人工核對
- 告訴使用者：在系統「新增案件 → 匯入契約設定」上傳這個檔。
- 不要把設定檔推到儲存庫，除非使用者要把它存成範本。
