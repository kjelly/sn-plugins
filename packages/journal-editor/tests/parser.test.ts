import { expect, test } from "bun:test";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";
import { computeReviewQueue } from "../src/scheduler/reviewQueue.ts";

export const ISSUE_36_SAMPLE = `# 2030 年度日誌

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

試行第一週操作次數是否低於 10 次？依工作紀錄計數。

### 回顧歷史
- 2030-04-01 @event(ev-01) @action(submit) 初次提交，預期第一週少於 10 次，成立機率 70%。

## 比較兩種整理流程

@type(experiment) @id(e-01) @status(running) @start(2030-04-01) @review(2030-04-08)

### 假設
先分類可減少整理時間。

### 成功條件
每批平均時間降低至少 10%。

### 觀察
- 2030-04-01 @obs(o-01) @group(A) @metric(duration) @value(20) @unit(min) 原流程
- 2030-04-02 @obs(o-02) @group(B) @metric(duration) @value(17) @unit(min) 新流程

## 每月檢查流程

@type(review) @id(r-01) @status(active) @review(2030-04-30) @interval(1m)

確認哪些步驟可以省略。
`;

test("classifies empty, plain-markdown, journal, and unknown-version documents", () => {
  expect(parseJournalDocument("").kind).toBe("empty");
  expect(parseJournalDocument("   \n\n  ").kind).toBe("empty");
  expect(parseJournalDocument("# Just notes\n\nHello world.\n").kind).toBe("plain-markdown");

  const journal = parseJournalDocument(ISSUE_36_SAMPLE);
  expect(journal.kind).toBe("journal");
  expect(journal.header?.version).toBe(1);
  expect(journal.header?.year).toBe(2030);
  expect(journal.records.length).toBe(3);

  const unknown = parseJournalDocument("# 2035\n\n@journal(99) @year(2035)\n");
  expect(unknown.kind).toBe("unknown-version");
  expect(unknown.diagnostics.some((d) => d.code === "unknown-version" && d.blocking)).toBe(true);
});

test("ignores pseudo-headings inside fenced code, blockquotes, HTML, and lists", () => {
  const docText = `# 2030 年度日誌

@journal(1) @year(2030)

\`\`\`markdown
## 假紀錄
@type(decision) @id(fake-1) @status(pending)
\`\`\`

> ## 引用內假紀錄
> @type(decision) @id(fake-2) @status(pending)

<div>
## HTML 內假紀錄
@type(decision) @id(fake-3) @status(pending)
</div>

- 清單項目
  ## 清單內假紀錄
  @type(decision) @id(fake-4) @status(pending)

## 一般自由章節

不含 @type 的章節不納入紀錄。

## 真紀錄

@type(review) @id(real-1) @status(active) @review(2030-04-20)

真實內文。
`;
  const doc = parseJournalDocument(docText);
  expect(doc.records.map((r) => r.id)).toEqual(["real-1"]);
  expect(doc.freeSections.length).toBeGreaterThanOrEqual(1);
});

test("reports duplicate IDs, invalid dates, truncated metadata, duplicate keys, and duplicate H3", () => {
  const broken = `# 2030 年度日誌

@journal(1) @year(2030)

## 第一筆

@type(decision) @id(dup-1) @status(draft) @review(2030-02-30) @status(pending)

### 選擇
A

### 選擇
B

## 第二筆

@type(decision) @id(dup-1) @status(draft) @review(2030-04-10

## 正常紀錄

@type(review) @id(ok-1) @status(active) @review(2030-04-15)

不受其他損壞紀錄影響。
`;
  const doc = parseJournalDocument(broken);
  const codes = new Set(doc.diagnostics.map((d) => d.code));
  expect(codes.has("duplicate-id")).toBe(true);
  expect(codes.has("invalid-date")).toBe(true);
  expect(codes.has("duplicate-key")).toBe(true);
  expect(codes.has("duplicate-h3")).toBe(true);
  expect(codes.has("truncated-metadata")).toBe(true);

  const okRec = doc.recordsById.get("ok-1");
  expect(okRec).toBeDefined();
  expect(okRec?.hasBlockingError).toBe(false);
});

test("plain-text offline round-trip updates details, counts, and queue", () => {
  // Simulate external plain-text editor modifying d-01 review date, adding obs, adding review, and free paragraph.
  const modified = ISSUE_36_SAMPLE
    .replace("@review(2030-04-10)", "@review(2030-04-15)")
    .replace(
      "- 2030-04-02 @obs(o-02) @group(B) @metric(duration) @value(17) @unit(min) 新流程",
      "- 2030-04-02 @obs(o-02) @group(B) @metric(duration) @value(17) @unit(min) 新流程\n- 2030-04-03 @obs(o-03) @group(B) @metric(duration) @value(15) @unit(min) 補記",
    )
    + `\n## 自由段落筆記\n\n離線新增的純文字段落。\n\n## 手寫新增回顧\n\n@type(review) @id(manual-r-02) @status(active) @review(2030-04-09)\n\n檢查新增流程。\n`;

  const doc = parseJournalDocument(modified);
  expect(doc.kind).toBe("journal");
  expect(doc.recordsById.get("d-01")?.reviewDate).toBe("2030-04-15");
  expect(doc.recordsById.get("e-01")?.observations.length).toBe(3);
  expect(doc.recordsById.get("manual-r-02")?.title).toBe("手寫新增回顧");

  const queue = computeReviewQueue(doc, "2030-04-09");
  expect(queue.overdue.map((i) => i.record.id)).toEqual(["e-01"]);
  expect(queue.todayItems.map((i) => i.record.id)).toEqual(["manual-r-02"]);
  expect(queue.upcoming.map((i) => i.record.id)).toEqual(["d-01", "r-01"]);
});

test("explicit record keys stay stable when a preceding record gains lines", () => {
  const before = parseJournalDocument(ISSUE_36_SAMPLE);
  const expanded = ISSUE_36_SAMPLE.replace("### 選擇\n先試行批次處理。", "### 選擇\n先試行批次處理。\n新增一行。");
  const after = parseJournalDocument(expanded);
  expect(after.recordsById.get("e-01")?.headingLine).toBeGreaterThan(
    before.recordsById.get("e-01")!.headingLine,
  );
  expect(after.recordsById.get("e-01")?.parseKey).toBe(before.recordsById.get("e-01")?.parseKey);
  expect(after.recordsById.get("d-01")?.parseKey).toBe("id:d-01");
});

test("detects unit mismatch and non-finite numeric observation values", () => {
  const docText = `# 2030 年度日誌

@journal(1) @year(2030)

## 實驗單位檢查

@type(experiment) @id(e-u) @status(running) @start(2030-04-01) @review(2030-04-10)

### 觀察
- 2030-04-01 @obs(o-1) @metric(duration) @value(10) @unit(min) first
- 2030-04-02 @obs(o-2) @metric(duration) @value(1) @unit(hour) wrong unit
- 2030-04-03 @obs(o-3) @metric(duration) @value(Infinity) @unit(min) bad num
`;
  const doc = parseJournalDocument(docText);
  const codes = doc.diagnostics.map((d) => d.code);
  expect(codes).toContain("unit-mismatch");
  expect(codes).toContain("invalid-number");
});

test("list boundaries, HTML comments and prediction diagnostics use physical source lines", () => {
  const text = "# J\n\n@journal(1) @year(2030)\n\n<!--\n\n## fake\n@type(review) @id(fake)\n-->\n- list\n## real\n@type(decision) @id(d) @status(draft)\n\n### 二元預測\n\n@confidence(150)\n\n### 回顧歷史\n- 2030-02-30 @event(bad) @action(test)\n- 2030-02-01 @event(a b) @action(test)\n";
  const doc = parseJournalDocument(text);
  expect(doc.records.map(r => r.id)).toEqual(["d"]);
  expect(doc.diagnostics.find(d => d.code === "invalid-confidence")?.line).toBe(16);
  expect(doc.records[0].events).toHaveLength(0);
  expect(doc.diagnostics.map(d => d.code)).toContain("invalid-id");
});

test("backticks in fence info leave inline code as prose, while valid fences hide sample records", () => {
  const text = [
    "# J", "", "@journal(1) @year(2030)", "",
    "```a ` b```", "## Visible", "@type(review) @id(first) @status(active)", "",
    "````markdown", "```", "## Hidden", "@type(review) @id(fake) @status(active)", "````",
    "~~~example `code`", "## Hidden", "@type(review) @id(also-fake) @status(active)", "~~~",
    "## Next", "@type(review) @id(second) @status(active)",
  ].join("\n");
  expect(parseJournalDocument(text).records.map(r => r.id)).toEqual(["first", "second"]);
});

test("trimmed and legacy event blank lines preserve fields without absorbing separators", () => {
  for (const blank of ["", "    "]) {
    const text = [
      "# J", "", "@journal(1) @year(2030)", "", "## Decision", "@type(decision) @id(d) @status(pending)",
      "", "### 回顧歷史", "- 2030-01-01 @event(a) @action(submit) first",
      "  rationale: one", blank, blank, "    ## still a detail", "  confidence: 70",
      "", "- 2030-01-02 @event(b) @action(review) second", "  evidence: two", "", "free prose",
    ].join("\n");
    const events = parseJournalDocument(text).records[0].events;
    expect(events).toHaveLength(2);
    expect(events[0].fields.rationale).toBe("one\n\n\n## still a detail");
    expect(events[0].details[0]).toBe("rationale: one\n\n\n## still a detail");
    expect(events[0].fields.confidence).toBe("70");
    expect(events[0].rawText).toEndWith("confidence: 70");
    expect(events[1].rawText).toEndWith("evidence: two");
  }
});
