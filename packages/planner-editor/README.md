# Planner Editor 0.1

一篇 Standard Notes 筆記管理一個公曆年。只有目前筆記的 `content.text` 會被讀寫。規則、任務和例外都是可以手寫的 Markdown。與 Journal Editor、Markdown Notes+ 各自安裝、建置及執行。

## 安裝及使用

1. 發布到 GitHub Pages 後，將 `https://kjelly.github.io/sn-plugins/entries/planner-editor.json` 加到 Standard Notes 的外部套件。本機建置的 manifest 在 `dist-pages/entries/planner-editor.json`，須搭配同一次建置的 runtime。
2. 新增筆記，選擇 Planner Editor。填入年度和 IANA 時區，預覽並確認。一般 Markdown 會先進入 Source，只有明確確認才會插入規劃區。建議先在合成資料試用。
3. 點任一格的「＋」排程，點名稱編輯、複製、刪除或改期。窄螢幕預設單日。點星期標題可切到當日。非本年度日期唯讀。
4. 建立循環規則時選頻率、間隔、起訖日期及星期或月份日期。沒有該日的月份會略過。點卡片只改本次，修改整條規則請用 Source。原文預覽確認後整篇套用。若變更使既有例外失效，須先手動修復再回排程。
5. 「復原」和「重做」在目前筆記的編輯工作階段內有效，最多保留 50 筆操作。重新開啟或採用外部版本會清除舊歷史。「已送出」只表示已呼叫宿主儲存介面，無法確認同步結果。

新增與編輯任務的表單、建立計畫的年度與時區只暫存在目前編輯器的記憶體，依筆記分開。切換筆記、定位原文、鎖定或處理原文衝突後，返回排程會重新顯示任務草稿。原文已更新時，新增任務需再次確認，編輯舊任務則須先複製要保留的欄位，取消後重新選取。儲存套用到本地計畫或主動取消後會清除任務表單。送出失敗時可重試本地計畫。關閉或重新載入編輯器會清除未套用的草稿。

## 純文字速查與離線範例

~~~~markdown
> sn-yearly-planner:v1 year=2030 timezone=Asia/Taipei week-start=MO

# 2030 年度計畫

## 固定任務規則
- 校對 `@yp-rule(id=r_proof;freq=WEEKLY;interval=1;byday=MO,WE;slot=AM;anchor=2030-01-07;from=2030-01-07;est=30)`

## 單次任務
- [ ] 大綱 `@yp-once(id=o_index;date=2030-01-08;slot=PM;est=45)`
  - 保留附註

## 實例狀態與例外
- `@yp-occ(rule=r_proof;on=2030-01-07;state=done;completed=2030-01-07;actual=25)`
~~~~

- 第一區塊為唯一版本標頭。年份 1900–2100。三個保留 H2 各一次。受管項目使用頂層無序清單，標記放在首行末尾。欄位不可重複，順序自由。ID 以 `o_` 或 `r_` 起頭，接 1–64 個英數、底線或連字號。普通清單、子項、程式碼和引用不排程。
- `slot` 可填 AM、PM、EVENING。`est` 與 `actual` 為非負整數分鐘。手動改成 `[x]` 或 `[X]` 可省略 `completed`，此時完成日未知。取消勾選時也要移除完成日。
- `from` 與選填的 `until` 含當日。`anchor` 決定週期相位。DAILY 間隔 1–365 天。WEEKLY 間隔 1–104 週，從週一算起，`byday` 可用 MO,TU,WE,TH,FR,SA,SU。MONTHLY 間隔 1–120 月，從月初算起，`bymonthday` 可用 1–31 或 -1（月底）。
- `rule` 與原定日 `on` 唯一識別實例。改期填 `moveTo` 和／或 `moveSlot`，保留原定日。`state=done` 要有 `completed`，`state=skipped` 不可填完成日。省略狀態表示待辦。改名寫在例外標記前。
- 上例定位至 2030-01-07，可見完成 1/3、預估 105、待做 75、實耗 25 分。改 `MO,WE` 為 `MO,FR`，再勾選大綱，應顯示週五校對及大綱完成日未知。例外若仍指向已取消的星期，請在 Source 核對日期，保留歷史再修復。

## 往返、衝突及回退

可切到純文字編輯器離線修改，返回時依宿主提供的最新文字重建。獨立 .md 副本需整篇貼入 Source，預覽兩版後確認或取消。沒有檔案自動同步。筆記明文和剪貼簿可能含敏感內容，請妥善保管。

無效日期（如 `2030-02-30`）、重複 ID、未知版本、遺失章節或孤立例外會阻止排程寫入。點診斷定位原文，修好後預覽並套用。Source 可明確儲存尚未修好的原文。未套用草稿只留在記憶體，關閉前請先保存。若收到相異外部版本，先複製本地內容，核對兩版後採用外部或人工合併。人工合併內容在後續外部更新或鎖定變更時保留，套用前請重新核對外部版本。筆記鎖定期間無法寫入。送出失敗可以重試。回退時切回一般純文字編輯器，必要時貼回先前備份。

## #37 分期

| 版本 | 範圍 |
| --- | --- |
| 0.1 | 獨立套件、原文與宿主保護、週／日排程、三種循環、單次例外、基本週統計 |
| 0.2 | 規則切分與停止、批次移轉與歷史、跨年草稿、目標與依賴管理、容量、週回顧 |
| 0.3 | 區塊搜尋、匯出、提煉素材、標籤與變更追蹤 |

0.1 使用表單移動任務。尚無拖放、年度概覽或全年度效能報告。目標、週回顧與其他自由段落可在 Source 保留及編輯。

## 驗證

從儲存庫根目錄依序執行 `mise install`、`mise run deps`、`mise run typecheck`、`mise run lint`、`mise run test:unit`、`mise run test:integration`、`mise run test:e2e:planner`、`mise run build`。Chromium 測試使用合成筆記與模擬宿主。正式建置排除測試宿主。

實機另行驗證，請記錄版本及結果。Web 需已啟動的 Standard Notes 測試站，設定 `E2E_STANDARDNOTES_WEB_URL` 並執行 `E2E_EDITOR=planner-editor mise run test:e2e:standardnotes-web`。Android 使用專用測試模擬器及 Appium，執行 `E2E_EDITOR=planner-editor mise run test:e2e:android-app`。Desktop 手動安裝 manifest，執行上例、切換編輯器、鎖定並重開筆記。只使用合成資料。

### 本機驗收紀錄（2026-12-22）

- 三套編輯器的型別、lint、單元與整合測試均通過。Planner 自身通過 8 項單元測試、5 項宿主整合測試與 3 項 Chromium 測試，涵蓋 21 格、窄螢幕單日、改期、復原、衝突與惡意原文預覽。
- Standard Notes Web 3.202.1 離線測試工作區通過。從外部套件安裝，新增單次任務，切換筆記再重開，原文逐字相同。切到 Plain Text 手動改為 `[x]` 並加入未排程核取項，切回顯示完成日未知，原文沒有補值。宿主禁止編輯後 Source 唯讀。測試使用本機開發版 Web，缺少的圖示由相同 checkout 臨時建置，樣式直接引用該 checkout 的原始碼。
- `mise run build` 產生五個外掛。核對 Planner 的 manifest、目錄、ZIP 雜湊和各 runtime 檔案一致，ZIP 不包含測試宿主。未部署 GitHub Pages。
- Standard Notes Android 官方 APK 3.202.1（Android 13、320 × 640、唯讀模擬器）以合成筆記通過安裝、啟用、建立任務、返回清單、重開和 Source 核對。重開時觀察到空白「新增任務」對話框，取消後原任務和 `@yp-once` 標記仍在。自動測試只會取消標題為空的新增表單。尚未確認人工觸控能否重現。冷啟動曾發生系統介面無回應，通過時使用 4 核心、3 GiB RAM 並等待桌面就緒。
- Desktop 未驗證。瀏覽器窄螢幕測試不代表實體觸控裝置驗收。
