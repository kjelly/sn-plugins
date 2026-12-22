import { expect, test } from "bun:test";
import { computeDecisionCalibration, computeExperimentMetrics } from "../src/analytics/analytics.ts";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";

test("P1 @ref links, backlinks, and broken-ref warnings", () => {
  const raw = `# 2030 年度日誌

@journal(1) @year(2030)

## 決策來源

@type(decision) @id(d-src) @status(reviewed) @outcome(failure)

## 錯誤紀錄

@type(mistake) @id(m-01) @status(active) @ref(d-src) @ref(missing-id)

### 現象
預估不足。

### 根因
忽略前置依賴。

## 原則提煉

@type(insight) @id(i-01) @status(active) @ref(m-01)

### 適用情境
排程估算。
`;
  const doc = parseJournalDocument(raw);
  expect(doc.backlinks.get("d-src")).toEqual(["m-01"]);
  expect(doc.backlinks.get("m-01")).toEqual(["i-01"]);
  expect(doc.diagnostics.some((d) => d.code === "broken-ref" && d.message.includes("missing-id"))).toBe(true);
});

test("P1 calibration: two 70% predictions (1 true, 1 false) -> 50% actual, -20 pp gap; 100% bucket; dedup & exclusions", () => {
  const raw = `# 2030 年度日誌

@journal(1) @year(2030)

## 預測 A（成立）

@type(decision) @id(d-1) @status(reviewed) @outcome(success) @predictionResult(true)

### 二元預測
@confidence(70) @deadline(2030-04-10)
命題 A？
判定標準：指標。

### 回顧歷史
- 2030-04-01 @event(e-1) @action(submit) 提交
  confidence: 70
- 2030-04-10 @event(e-2) @action(review) 回顧
  predictionResult: true

## 預測 B（不成立，重開過）

@type(decision) @id(d-2) @status(reviewed) @outcome(partial) @predictionResult(false)

### 二元預測
@confidence(70) @deadline(2030-04-12)
命題 B？
判定標準：指標。

### 回顧歷史
- 2030-04-01 @event(e-3) @action(submit) 提交
  confidence: 70
- 2030-04-12 @event(e-4) @action(review) 初次回顧
  predictionResult: true
- 2030-04-13 @event(e-5) @action(reopen) 重開
  reason: 補數據
- 2030-04-20 @event(e-6) @action(review) 再次回顧
  predictionResult: false

## 預測 C（100% 分組）

@type(decision) @id(d-3) @status(reviewed) @outcome(success) @predictionResult(true)

### 二元預測
@confidence(100) @deadline(2030-04-15)
命題 C？
判定標準：確認。

### 回顧歷史
- 2030-04-01 @event(e-7) @action(submit) 提交
  confidence: 100
- 2030-04-15 @event(e-8) @action(review) 完成
  predictionResult: true

## 預測 D（未判定，應排除）

@type(decision) @id(d-4) @status(pending) @predictionResult(unresolved)

### 二元預測
@confidence(80) @deadline(2030-05-01)
命題 D？
判定標準：觀察。

### 回顧歷史
- 2030-04-01 @event(e-9) @action(submit) 提交
  confidence: 80

## 預測 E（缺提交快照，應排除）

@type(decision) @id(d-5) @status(reviewed) @predictionResult(true)

### 二元預測
@confidence(60) @deadline(2030-04-10)
命題 E？
判定標準：觀察。
`;
  const doc = parseJournalDocument(raw);
  const report = computeDecisionCalibration(doc.records);

  expect(report.includedCount).toBe(3);
  expect(report.excludedUnresolved).toBe(1);
  expect(report.excludedMissingSnapshot).toBe(1);

  const b70 = report.buckets.find((b) => b.min === 70)!;
  expect(b70.count).toBe(2);
  expect(b70.avgPredicted).toBe(70);
  expect(b70.actualRate).toBe(50);
  expect(b70.gap).toBe(-20);

  const b90 = report.buckets.find((b) => b.min === 90)!;
  expect(b90.max).toBe(100);
  expect(b90.count).toBe(1);
  expect(b90.avgPredicted).toBe(100);
  expect(b90.actualRate).toBe(100);
  expect(b90.gap).toBe(0);
});

test("P1 experiment analytics: zero baseline, mixed units, and explicit direction-only labels", () => {
  const raw = `# 2030 年度日誌

@journal(1) @year(2030)

## 實驗一（零基準）

@type(experiment) @id(e-zero) @status(running) @start(2030-04-01) @review(2030-04-10)

### 基準
0

### 指標
- @metric(errors) @unit(count) @direction(down)

### 觀察
- 2030-04-01 @obs(o-z1) @metric(errors) @value(2) @unit(count) day 1

## 實驗二（混合單位）

@type(experiment) @id(e-mix) @status(running) @start(2030-04-01) @review(2030-04-10)

### 指標
- @metric(latency) @unit(ms) @direction(down)

### 觀察
- 2030-04-01 @obs(o-m1) @metric(latency) @value(100) @unit(ms) base
- 2030-04-02 @obs(o-m2) @metric(latency) @value(80) @unit(ms) improved
- 2030-04-03 @obs(o-m3) @metric(latency) @value(1) @unit(s) mixed unit

## 實驗三（無指定方向）

@type(experiment) @id(e-nodir) @status(running) @start(2030-04-01) @review(2030-04-10)

### 觀察
- 2030-04-01 @obs(o-n1) @metric(notes) @value(10) @unit(items) a
- 2030-04-02 @obs(o-n2) @metric(notes) @value(15) @unit(items) b
`;
  const doc = parseJournalDocument(raw);
  const report = computeExperimentMetrics(doc.records);

  const zeroGroup = report.groups.find((g) => g.metric === "errors")!;
  expect(zeroGroup.changeRate).toBeNull();
  expect(zeroGroup.changeLabel).toBe("無法計算");

  expect(report.mixedUnitMetrics).toContain("latency");
  const msGroup = report.groups.find((g) => g.metric === "latency" && g.unit === "ms")!;
  expect(msGroup.trendStatus).toBe("improved");
  expect(msGroup.changeLabel).toBe("-20%");

  const noDirGroup = report.groups.find((g) => g.metric === "notes")!;
  expect(noDirGroup.trendStatus).toBe("neutral");
  expect(noDirGroup.trendLabel).toBe("未指定方向");
});

test("baselines respect declared units and ignore dates and list prefixes", () => {
  const report = (baseline: string) => computeExperimentMetrics(parseJournalDocument(
    "# J\n\n@journal(1) @year(2030)\n\n## E\n@type(experiment) @id(e) @status(running)\n\n### 基準\n" +
    baseline + "\n\n### 指標\n- @metric(time) @unit(ms)\n\n### 觀察\n" +
    "- 2030-01-01 @obs(a) @metric(time) @value(5)\n- 2030-01-02 @obs(b) @metric(time) @value(1) @unit(s)\n",
  ).records).groups;
  for (const baseline of ["2030-01-01", "1. previous run"]) {
    expect(report(baseline).find(g => g.unit === "ms")?.baseline).toBe(5);
  }
  const groups = report("10 ms");
  expect(groups.find(g => g.unit === "ms")?.baseline).toBe(10);
  expect(groups.find(g => g.unit === "s")?.baseline).toBe(1);
});
