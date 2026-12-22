# Journal Editor

獨立的 Standard Notes 年度日誌編輯器外掛（`identifier: journal-editor`），整合：

- **決策日誌（Decisions）**：記錄背景、選擇、理由、預期、可選二元預測與信心快照、結果與回顧歷史。
- **實驗追蹤（Experiments）**：假設、變因、基準、指標定義、成功條件、時間序觀察、階段回顧與結案。
- **一般回顧與回顧佇列（Review Queue）**：單次或定期（`Nd`/`Nw`/`Nm`/`Ny`，支援 `@anchor` 月底/閏日保留）排程、延後、改期、跳過與異常修復入口。
- **P1 錯誤與教訓 / 可重用原則**：`@type(mistake)`、`@type(insight)`、`@ref(ID)` 同篇連結與反向查詢、封存/還原。
- **P1 分析（Analytics）**：決策二元預測校準（10pp 分組，含 100%，去重、排除統計）與實驗指標趨勢/比較表（基準、變化率、混合單位分組、方向判定）。

所有資料皆以**單一 UTF-8 `.md` 純文字**儲存於 Standard Notes 的 `content.text`。不需要 JSON、隱藏區塊、索引檔或本外掛即可用任何純文字編輯器閱讀、修改與恢復。

## 安裝

```text
https://kjelly.github.io/sn-plugins/entries/journal-editor.json
```

於 Standard Notes 的外部外掛安裝欄位貼上以上 manifest URL。外掛僅宣告 `note_type: "markdown"`、`file_type: "md"`、`interchangeable: true`，不會自動接管一般 Markdown 筆記。

## 純文字語法速查

### 文件標頭

```markdown
# 2030 年度日誌

@journal(1) @year(2030)
```

- 空白筆記開啟時會顯示年份選擇與「建立日誌」，須明確確認才寫入。
- 一般 Markdown 筆記保留於原文編輯，不會自動轉換；可預覽後確認插入標頭。
- 未知版本（如 `@journal(2)`）僅提供原文閱讀、編輯與複製，停用結構化寫入。

### 紀錄區塊（頂層 H2）

| 欄位 | 用途 | 適用類型 |
| --- | --- | --- |
| `@type(value)` | `decision` / `experiment` / `review` / `mistake` / `insight` | 全部（必填） |
| `@id(value)` | 文內唯一 ID（英數、底線、連字號） | 全部（必填） |
| `@status(value)` | 狀態機欄位 | 全部（必填） |
| `@review(YYYY-MM-DD)` | 原回顧日 | 決策、實驗、回顧 |
| `@snooze(YYYY-MM-DD)` | 延後日期（不覆寫原週期基準） | 決策、實驗、回顧 |
| `@interval(Nd/Nw/Nm/Ny)` | 循環週期 | 一般回顧 |
| `@anchor(YYYY-MM-DD)` | 月底/閏日週期原始日序基準 | 循環回顧 |
| `@start(YYYY-MM-DD)` / `@end(YYYY-MM-DD)` | 起訖日 | 實驗 |
| `@outcome(value)` | `success` / `partial` / `failure` / `unknown` | 決策 |
| `@predictionResult(value)` | `true` / `false` / `unresolved` | 決策 |
| `@conclusion(value)` | `supported` / `refuted` / `inconclusive` | 實驗 |
| `@created(YYYY-MM-DD)`、`@updated(YYYY-MM-DD)` | 建立與最後修改日期，缺值顯示未知 | 新增時寫入，舊資料不回填 |
| `@tag(code)` | 標籤（可重複） | 全部 |
| `@ref(id)` | 同篇引用連結（可重複） | 全部（主要用於 P1） |
| `@archived(YYYY-MM-DD)` | 封存日期 | 全部 |

### 狀態機

- **decision**：`draft` → `pending` → `reviewed`（可重開回 `pending`）；`draft` / `pending` 可轉 `cancelled`。
- **experiment**：`planned` → `running` ↔ `paused`；`running` → `completed`；未完成可轉 `abandoned`。
- **review**：`active` → `completed` / `cancelled`（可重開回 `active`）。
- **mistake / insight**：`active`，封存使用 `@archived(YYYY-MM-DD)`。

### 受管 H3 欄名

- **decision**：`背景`、`候選方案`、`選擇`、`理由`、`預期結果`、`失效條件`、`二元預測`、`實際結果`、`證據`、`教訓`、`下一步`、`回顧歷史`
- **experiment**：`假設`、`控制變因`、`自變因`、`基準`、`指標`、`成功條件`、`觀察`、`結論`、`下一步`、`回顧歷史`
- **review**：自由內文 + `回顧歷史`
- **mistake**：`現象`、`初判`、`根因`、`修正`、`預防`、`回顧歷史`
- **insight**：`適用情境`、`行動`、`限制`、`反例`、`回顧歷史`

### 觀察與回顧歷史格式

```markdown
### 觀察
- 2030-04-01 @obs(o-01) @group(A) @metric(duration) @value(20) @unit(min) 原流程

### 回顧歷史
- 2030-04-01 @event(ev-01) @action(submit) 初次提交
  confidence: 70
  deadline: 2030-04-10
```

## 完整合成範例

```markdown
# 2030 年度日誌

@journal(1) @year(2030)

## 要不要採用批次處理？

@type(decision) @id(d-01) @status(pending) @review(2030-04-10)

### 選擇
先試行批次處理。

### 理由
減少重複操作。

### 預期結果
每週操作次數低於 10 次。

### 二元預測
@confidence(70) @deadline(2030-04-10)

試行第一週操作次數是否低於 10 次？
判定標準：依工作紀錄計數。

### 回顧歷史
- 2030-04-01 @event(ev-01) @action(submit) 初次提交，預期第一週少於 10 次，成立機率 70%。
  confidence: 70
  deadline: 2030-04-10

## 比較兩種整理流程

@type(experiment) @id(e-01) @status(running) @start(2030-04-01) @review(2030-04-08)

### 假設
先分類可減少整理時間。

### 成功條件
每批平均時間降低至少 10%。

### 指標
- @metric(duration) @unit(min) @direction(down)

### 觀察
- 2030-04-01 @obs(o-01) @group(A) @metric(duration) @value(20) @unit(min) 原流程
- 2030-04-02 @obs(o-02) @group(B) @metric(duration) @value(17) @unit(min) 新流程

## 每月檢查流程

@type(review) @id(r-01) @status(active) @review(2030-04-30) @interval(1m)

確認哪些步驟可以省略。
```

## 格式修復指南

當出現重複 ID、無效日期、截斷中繼資料、重複單值欄位或重複受管 H3 時：

1. 該紀錄在佇列與詳情中會標記「阻斷」，停用結構化寫入（其他正常紀錄不受影響）。
2. 點選「跳至原文 L...」開啟 Source 視圖。
3. 依據診斷清單顯示的行號直接修改純文字（缺漏 ID 可使用一鍵補齊）。
4. 點選「套用原文變更」，解析器會自動重新檢查並恢復結構化操作。

## 新增、搜尋與提煉

- 新增表單和既有紀錄的修改各自保留。切換分頁前可取消或捨棄新增草稿。宿主直接切換筆記時，會清除未提交的表單和原文草稿，請先儲存或複製。主欄位有變動時，先儲存再提交或變更狀態。
- 逐次選取標籤可取交集。原文分頁的區塊搜尋可依 ID 精確查找，也可組合正文與類型條件。封存紀錄預設隱藏。預覽提供完整 H2 原文及可單獨複製的來源。
- 在詳情選「提煉知識」，填寫主張、適用條件、限制和證據摘要。複製預覽後自行另存新筆記。勾選已另存並輸入知識代碼後，才可在來源追加 `@action(extract)`。事件採用預覽中確認的提煉日期。相同來源與代碼只記錄一次，不會同步兩篇筆記。
- 匯出是明文。剪貼簿受限時請選取預覽文字。已驗證的 Chromium Web 環境另有下載按鈕。修改日期只描述編輯器記錄的操作，無法追蹤外部手改。

## 跨年移轉

1. 在舊年度日誌點擊「跨年移轉」→「複製全部未結案」。
2. 建立新年度空白筆記並確認產生 `@journal(1) @year(YYYY)`。
3. 在新年度日誌點擊「跨年移轉」，貼上區塊並檢視預覽（相同 ID 且內容完全相同者自動略過；同 ID 但內容不同者標示衝突並阻止匯入）。
4. 確認匯入後，可自行回舊年度筆記手動封存。本工具不會自動刪改舊年度筆記。

## 主要 TypeScript 型別

詳見 [`src/model/types.ts`](src/model/types.ts)，包含 `ParsedDocument`、`JournalRecord`、`Diagnostic`、`BinaryPrediction`、`ParsedObservation`、`ParsedEvent`、`MetricDefinition`。

## 開發與驗證

```bash
mise run typecheck
mise run lint
mise run test:unit
mise run test:integration
mise exec -- bun run packages/journal-editor/scripts/benchmark-journal.mjs
mise run build
```

使用 [Standard Notes 宿主測試環境](../markdown-notes-plus/README.md#selecting-the-editor-for-host-tests) 與虛構資料測試本機版本。

```bash
E2E_EDITOR=journal-editor E2E_STANDARDNOTES_WEB_URL=http://127.0.0.1:3001 mise run test:e2e:standardnotes-web
E2E_EDITOR=journal-editor mise run test:e2e:android-app
```

## 限制與非目標

- 不進行全庫掃描或跨筆記自動同步，所有統計僅涵蓋目前開啟的單篇筆記。
- 不提供外掛離線安裝/Service Worker 快取；離線編輯請直接使用其他純文字編輯器編輯已快取的 Markdown 原文。
- `@standardnotes/component-relay` 不提供宿主儲存確認 ACK，因此介面僅顯示「已送出（未獲宿主確認）」。
- 不包含 AI、背景推播通知、外部服務或間隔記憶演算法。
