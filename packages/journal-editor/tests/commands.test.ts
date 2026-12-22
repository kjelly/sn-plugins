import { expect, test } from "bun:test";
import {
  applyMinimalEdit, buildCreateRecordCommand, buildArchiveRecordCommand, buildRestoreRecordCommand, buildFillMissingIdCommand, buildRescheduleCommand, buildCancelReviewCommand, buildReopenReviewCommand,
  buildAddObservationCommand,
  buildCompleteDecisionReviewCommand,
  buildCompleteExperimentCommand,
  buildCorrectObservationCommand,
  buildExperimentStageReviewCommand,
  buildPauseExperimentCommand,
  buildReopenDecisionCommand,
  buildResumeExperimentCommand,
  buildSkipReviewCommand,
  buildStartExperimentCommand,
  buildSubmitDecisionCommand,
  buildUpdateRecordCommand,
} from "../src/commands/documentCommands.ts";
import { JournalDocumentStore } from "../src/document/JournalDocumentStore.ts";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";

test("minimal-range edit preserves CRLF, Unicode, unknown syntax, code blocks, and atomic undo", () => {
  const raw =
    "# 2030 年度日誌\r\n"
    + "\r\n"
    + "@journal(1) @year(2030)\r\n"
    + "\r\n"
    + "## 決策 A 🚀\r\n"
    + "\r\n"
    + "@type(decision) @id(d-a) @status(draft) @custom(keep-me) @review(2030-05-01)\r\n"
    + "\r\n"
    + "### 選擇\r\n方案甲\r\n\r\n"
    + "### 理由\r\n理由甲\r\n\r\n"
    + "### 預期結果\r\n預期甲\r\n\r\n"
    + "### 未知自訂區塊\r\n<!-- keep comment -->\r\n```js\r\nconst x = 1;\r\n```\r\n\r\n"
    + "## 決策 B（範圍外）\r\n"
    + "\r\n"
    + "@type(decision) @id(d-b) @status(draft) @review(2030-06-01)\r\n"
    + "\r\n"
    + "原文不動。\r\n";

  const store = new JournalDocumentStore();
  store.initialize("n-1", raw, false);
  const snap0 = store.getSnapshot();
  const cmd = buildUpdateRecordCommand(snap0.parsed, "d-a", { sections: { 理由: "更新後理由" } });
  expect(cmd.ok).toBe(true);
  if (!cmd.ok) return;

  const applied = store.applyCommand({ noteUuid: "n-1", revision: snap0.revision }, cmd.edit);
  expect(applied.ok).toBe(true);
  const after = store.getSnapshot().text;
  expect(after).toContain("@custom(keep-me)");
  expect(after).toContain("<!-- keep comment -->");
  expect(after).toContain("const x = 1;");
  expect(after).toContain("更新後理由");
  expect(after.slice(after.indexOf("## 決策 B"))).toBe(raw.slice(raw.indexOf("## 決策 B")));
  expect(after.includes("\r\n")).toBe(true);

  expect(store.undo()).toBe(true);
  expect(store.getSnapshot().text).toBe(raw);
});

test("decision lifecycle: submit -> review -> reopen preserves first prediction; illegal transitions rejected", () => {
  const initial = `# 2030 年度日誌

@journal(1) @year(2030)

## 是否採用工具 X

@type(decision) @id(d-10) @status(draft) @review(2030-05-01)

### 選擇
試行工具 X

### 理由
省時

### 預期結果
節省 20% 時間

### 二元預測
@confidence(70) @deadline(2030-05-01)

一個月內節省是否達 20%？
判定標準：比對時間表。
`;
  const store = new JournalDocumentStore();
  store.initialize("n-2", initial, false);

  // Illegal: cannot review a draft decision.
  const illegal = buildCompleteDecisionReviewCommand(store.getParsed(), "d-10", {
    actualResult: "too early",
    outcome: "success",
  });
  expect(illegal.ok).toBe(false);

  // Submit with idempotent eventId.
  const sub = buildSubmitDecisionCommand(store.getParsed(), "d-10", { eventId: "ev-sub-1" });
  expect(sub.ok).toBe(true);
  if (!sub.ok) return;
  store.applyCommand({ noteUuid: "n-2", revision: store.getSnapshot().revision }, sub.edit);
  expect(store.getParsed().recordsById.get("d-10")?.status).toBe("pending");

  // Duplicate eventId is a no-op.
  const subDup = buildSubmitDecisionCommand(store.getParsed(), "d-10", { eventId: "ev-sub-1" });
  expect(subDup.ok).toBe(true);
  if (subDup.ok) expect(subDup.noop).toBe(true);

  // Complete review with separate outcome vs predictionResult.
  const rev = buildCompleteDecisionReviewCommand(store.getParsed(), "d-10", {
    actualResult: "實際節省 12%",
    outcome: "partial",
    predictionResult: "false",
    eventId: "ev-rev-1",
  });
  expect(rev.ok).toBe(true);
  if (!rev.ok) return;
  store.applyCommand({ noteUuid: "n-2", revision: store.getSnapshot().revision }, rev.edit);
  expect(store.getParsed().recordsById.get("d-10")?.outcome).toBe("partial");
  expect(store.getParsed().recordsById.get("d-10")?.predictionResult).toBe("false");

  // Reopen preserves original confidence (70) and history.
  const reopen = buildReopenDecisionCommand(store.getParsed(), "d-10", {
    newReviewDate: "2030-06-01",
    reason: "補充樣本",
    eventId: "ev-reopen-1",
  });
  expect(reopen.ok).toBe(true);
  if (!reopen.ok) return;
  store.applyCommand({ noteUuid: "n-2", revision: store.getSnapshot().revision }, reopen.edit);
  const rec = store.getParsed().recordsById.get("d-10")!;
  expect(rec.status).toBe("pending");
  expect(rec.prediction?.confidence).toBe(70);
  expect(rec.events.some((e) => e.id === "ev-sub-1")).toBe(true);
  expect(rec.events.some((e) => e.id === "ev-rev-1")).toBe(true);
  expect(rec.events.some((e) => e.id === "ev-reopen-1")).toBe(true);
});

test("prediction saves preserve unknown metadata tokens and keep unchanged prediction bytes", () => {
  const initial = `# 2030 年度日誌

@journal(1) @year(2030)

## 有來源的預測

@type(decision) @id(d-src) @status(draft) @review(2030-05-01)

### 理由
省時

### 二元預測
@confidence(70) @deadline(2030-12-31) @source(survey)

一個月內節省是否達 20%？
判定標準：比對時間表。

## 無信心值的預測

@type(decision) @id(d-noconf) @status(draft) @review(2030-05-02)

### 理由
相容

### 二元預測
@deadline(2030-12-31) @source(訪談)

下週是否仍使用既有範本？
判定標準：檢查筆記數。

## 沒有預測

@type(decision) @id(d-plain) @status(draft) @review(2030-05-03)

### 理由
維持現狀
`;
  const store = new JournalDocumentStore();
  store.initialize("n-src", initial, false);
  const original = (id: string) => store.getParsed().recordsById.get(id)!.rawText;
  const applyUpdate = (recordId: string, patch: Parameters<typeof buildUpdateRecordCommand>[2]) => {
    const result = buildUpdateRecordCommand(store.getParsed(), recordId, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const applied = store.applyCommand({ noteUuid: "n-src", revision: store.getSnapshot().revision }, result.edit);
    expect(applied.ok).toBe(true);
  };
  const payload = (id: string) => {
    const pred = store.getParsed().recordsById.get(id)!.prediction!;
    return {
      confidence: pred.confidence,
      deadline: pred.deadline,
      proposition: pred.proposition,
      criteria: pred.criteria,
      bodyText: `${pred.proposition}\n${pred.criteria}`,
    };
  };

  const srcBlock = original("d-src");
  applyUpdate("d-src", { sections: { 理由: "更新後理由" }, prediction: payload("d-src") });
  const afterReason = original("d-src");
  expect(afterReason).toBe(srcBlock.replace("省時", "更新後理由"));

  applyUpdate("d-src", { sections: { 理由: "更新後理由" }, prediction: { ...payload("d-src"), confidence: 85 } });
  expect(original("d-src")).toBe(
    afterReason.replace("@confidence(70)", "@confidence(85)"),
  );

  const noConfBlock = original("d-noconf");
  const noConfBefore = store.getParsed().recordsById.get("d-noconf")!.prediction!;
  expect(noConfBefore.confidence).toBeUndefined();
  applyUpdate("d-noconf", { sections: { 理由: "更新後相容" }, prediction: payload("d-noconf") });
  expect(original("d-noconf")).toBe(noConfBlock.replace("相容", "更新後相容"));

  const plainBlock = original("d-plain");
  applyUpdate("d-plain", { sections: { 理由: "維持現狀，不新增預測。" }, prediction: null });
  expect(store.getParsed().recordsById.get("d-plain")!.sections.has("二元預測")).toBe(false);
  expect(original("d-plain")).toBe(plainBlock.replace("維持現狀", "維持現狀，不新增預測。"));
});

test("experiment lifecycle: start -> obs -> correct -> pause -> resume -> stage-review -> complete", () => {
  const initial = `# 2030 年度日誌

@journal(1) @year(2030)

## 實驗流程 A

@type(experiment) @id(e-10) @status(planned) @start(2030-04-01) @review(2030-04-08)

### 假設
縮短單次工作時間可提升專注。

### 成功條件
平均專注達 40 分鐘。

### 指標
- @metric(focus) @unit(min) @direction(up)
`;
  const store = new JournalDocumentStore();
  store.initialize("n-3", initial, false);

  const apply = (res: ReturnType<typeof buildStartExperimentCommand>) => {
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    const out = store.applyCommand({ noteUuid: "n-3", revision: store.getSnapshot().revision }, res.edit);
    expect(out.ok).toBe(true);
  };

  apply(buildStartExperimentCommand(store.getParsed(), "e-10", { eventId: "ev-st" }));
  apply(buildAddObservationCommand(store.getParsed(), "e-10", {
    observedAt: "2030-04-02",
    group: "A",
    metric: "focus",
    value: 35,
    unit: "min",
    note: "初測",
    obsId: "o-10",
  }));
  // Reject unit mismatch on add.
  const badUnit = buildAddObservationCommand(store.getParsed(), "e-10", {
    observedAt: "2030-04-03",
    metric: "focus",
    value: 1,
    unit: "hour",
    note: "bad",
  });
  expect(badUnit.ok).toBe(false);

  apply(buildCorrectObservationCommand(store.getParsed(), "e-10", {
    obsId: "o-10",
    newValue: 38,
    reason: "補計 3 分鐘",
    eventId: "ev-corr",
  }));
  apply(buildPauseExperimentCommand(store.getParsed(), "e-10", { reason: "出差", eventId: "ev-p" }));
  apply(buildResumeExperimentCommand(store.getParsed(), "e-10", { nextReviewDate: "2030-04-15", eventId: "ev-r" }));
  apply(buildExperimentStageReviewCommand(store.getParsed(), "e-10", {
    progressNote: "趨勢向上",
    nextReviewDate: "2030-04-22",
    eventId: "ev-sr",
  }));

  // Reject end date earlier than start date.
  const badEnd = buildCompleteExperimentCommand(store.getParsed(), "e-10", {
    endDate: "2030-03-01",
    conclusion: "supported",
    conclusionText: "invalid",
  });
  expect(badEnd.ok).toBe(false);

  apply(buildCompleteExperimentCommand(store.getParsed(), "e-10", {
    endDate: "2030-04-22",
    conclusion: "inconclusive",
    conclusionText: "樣本不足",
    eventId: "ev-done",
  }));

  const finalRec = store.getParsed().recordsById.get("e-10")!;
  expect(finalRec.status).toBe("completed");
  expect(finalRec.conclusion).toBe("inconclusive");
  expect(finalRec.observations[0].value).toBe(38);
  expect(finalRec.events.some((e) => e.action === "correct-obs" && e.fields.oldValue === "35")).toBe(true);
});

test("rejects stale revision, wrong noteUuid, locked store, and skipping one-time review", () => {
  const docText = `# 2030 年度日誌\n\n@journal(1) @year(2030)\n\n## 單次回顧\n\n@type(review) @id(r-once) @status(active) @review(2030-04-10)\n\n內容\n`;
  const doc = parseJournalDocument(docText);
  const skip = buildSkipReviewCommand(doc, "r-once", { today: "2030-04-10" });
  expect(skip.ok).toBe(false);

  const store = new JournalDocumentStore();
  store.initialize("n-a", docText, false);
  const edit = { startOffset: 0, endOffset: 0, expectedSlice: "", replacement: " ", description: "test" };

  expect(store.applyCommand({ noteUuid: "n-b", revision: store.getSnapshot().revision }, edit).ok).toBe(false);
  expect(store.applyCommand({ noteUuid: "n-a", revision: store.getSnapshot().revision - 1 }, edit).ok).toBe(false);

  store.setLocked(true);
  expect(store.applyCommand({ noteUuid: "n-a", revision: store.getSnapshot().revision }, edit).ok).toBe(false);
});

const header = "# Annual\n\n@journal(1) @year(2030)\n\n";
const decision = "## Decide\n\n@type(decision) @id(d)\n@status(draft) @review(2030-04-12)\n\n";

test("multiline snapshots keep following fields, list boundaries, and CRLF", () => {
  const raw = (header + decision + "### 選擇\nA\n### 理由\nwhy\n\n- low\n- fast\n### 預期結果\nok\n### 二元預測\n\n@confidence(70) @deadline(2030-04-10)\n\nworks\n判定標準：yes\n").replace(/\n/g, "\r\n");
  const cmd = buildSubmitDecisionCommand(parseJournalDocument(raw), "d", { eventId: "submit" });
  if (!cmd.ok) throw Error(cmd.error);
  const text = applyMinimalEdit(raw, cmd.edit);
  expect(text).not.toMatch(/(?<!\r)\n/);
  const event = parseJournalDocument(text).records[0].events[0];
  expect(event.fields.rationale).toBe("why\n\n- low\n- fast");
  expect(event.fields.confidence).toBe("70");
  expect(event.fields.proposition).toBe("works");
});

test("reject invalid form values before patching and preserve multiline metadata", () => {
  const doc = parseJournalDocument(header + decision + "### 理由\nold\n");
  for (const patch of [{ title: " " }, { title: "a\n## b" }, { tags: ["Q1 (draft)"] }, { refs: ["x\ny"] }]) {
    expect(buildUpdateRecordCommand(doc, "d", patch).ok).toBe(false);
  }
  const prediction = { proposition: "p", criteria: "c", bodyText: "" };
  for (const value of [{ confidence: 150 }, { confidence: 70.5 }, { deadline: "2030-02-30" }]) {
    expect(buildCreateRecordCommand(doc, { type: "decision", title: "D", prediction: { ...prediction, ...value } }).ok).toBe(false);
  }
  const cmd = buildUpdateRecordCommand(doc, "d", { sections: { 理由: "new" }, prediction: { ...prediction, deadline: "" } });
  if (!cmd.ok) throw Error(cmd.error);
  expect(cmd.edit.replacement).toStartWith(decision);
  expect(cmd.edit.replacement).not.toContain("@deadline()");
});

test("correct only the observation range, preserving unknown tokens, dollar signs and fenced examples", () => {
  const line = "- 2030-01-01 @obs(o) @metric(time) @value(1) @unit(ms) @source(x) old";
  const raw = header + "## X\n@type(experiment) @id(e) @status(running)\n\n### 假設\n" + line +
    "\n~~~~\n~~~\n### 觀察\n" + line + "\n~~~~\n### 觀察\n" + line + "\n";
  const doc = parseJournalDocument(raw);
  expect(doc.records[0].observations).toHaveLength(1);
  const input = { obsId: "o", reason: "fix\n\n## new\n### other" };
  expect(buildCorrectObservationCommand(doc, "e", { ...input, newUnit: "s" }).ok).toBe(false);
  const cmd = buildCorrectObservationCommand(doc, "e", { ...input, newValue: 2, newNote: "$& $$50" });
  if (!cmd.ok) throw Error(cmd.error);
  const next = parseJournalDocument(applyMinimalEdit(raw, cmd.edit));
  expect(next.records).toHaveLength(1);
  expect(next.rawText).toContain("### 假設\n" + line);
  expect(next.records[0].observations[0].rawLine).toEndWith("@value(2) @unit(ms) @source(x) $& $$50");
  expect(next.records[0].events[0].fields.reason).toBe(input.reason);
  expect(next.rawText).toContain("  reason: fix\n\n    ## new");
  expect(buildAddObservationCommand(doc, "e", { observedAt: "2030-01-01", group: "a)", note: "" }).ok).toBe(false);
});

test("reject duplicate IDs and unsupported repairs, deduplicate events across records", () => {
  const raw = header + decision + "## R\n@type(review) @id(r) @status(active)\n";
  expect(buildCreateRecordCommand(parseJournalDocument(raw + decision), { id: "d", type: "decision", title: "D" }).ok).toBe(false);
  const unknown = parseJournalDocument(raw.replace("@journal(1)", "@journal(2)").replace("@id(d)", ""));
  expect(buildFillMissingIdCommand(unknown, unknown.records[0]?.parseKey ?? "").ok).toBe(false);
  const options = { eventId: "once", today: "2030-02-01" };
  const archive = buildArchiveRecordCommand(parseJournalDocument(raw), "r", options);
  if (!archive.ok) throw Error(archive.error);
  const doc = parseJournalDocument(applyMinimalEdit(raw, archive.edit));
  for (const action of [buildCancelReviewCommand, buildReopenReviewCommand, buildArchiveRecordCommand, buildRestoreRecordCommand]) {
    expect(action(doc, "d", options)).toMatchObject({ ok: true, noop: true });
  }
  expect(buildRescheduleCommand(doc, "r", { today: options.today, newReviewDate: "2030-04-02" }).ok).toBe(false);
});
