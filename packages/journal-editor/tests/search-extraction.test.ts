import { DEFAULT_FILTERS, matchesFilters } from "../src/ui/filterHelpers.tsx";
import { previewCarryOverPaste } from "../src/carryover/carryOver.ts";
import { expect, test } from "bun:test";
import { applyMinimalEdit, buildCreateRecordCommand, buildArchiveRecordCommand, buildExtractKnowledgeCommand, buildUpdateRecordCommand } from "../src/commands/documentCommands.ts";
import { JournalDocumentStore } from "../src/document/JournalDocumentStore.ts";
import {
  buildExtractionMarkdown,
  extractionCodeOf,
  findExtractionEvents,
  isOpenRecord,
} from "../src/extraction/knowledgeExtraction.ts";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";
import { emptyBlockSearch, searchBlocks } from "../src/search/blockSearch.ts";
import { isStaleSourceDraft } from "../src/ui/SourceView.tsx";
import {
  EMPTY_RECORD_DRAFT,
  commitRecordDraftSave,
  isRecordDraftConflict,
  markRecordDraftField,
  shouldResetRecordDraft,
} from "../src/ui/recordDraftState.ts";
import { ISSUE_36_SAMPLE } from "./parser.test.ts";

const SEARCH_SAMPLE = `# 2030 年度日誌

@journal(1) @year(2030)

## Re\u0301sume\u0301 工作

@type(decision) @id(d-01) @status(pending)

### 理由

Cafe\u0301 流程

## 同名標題

@type(decision) @id(d-02) @status(pending)

### 理由

同名內容

## 同名標題

@type(decision) @id(d-03) @status(pending)

### 理由

同名內容

## 無 ID 紀錄

@type(decision) @status(pending)

### 理由

未編號內容
`;

test("block search matches exact ID, normalized body text, and AND-ed filters", () => {
  const doc = parseJournalDocument(SEARCH_SAMPLE);
  expect(doc.kind).toBe("journal");

  expect(searchBlocks(doc, emptyBlockSearch())).toHaveLength(0);
  expect(searchBlocks(doc, { id: "d-01", text: "", type: "all" }).map((r) => r.record.id)).toEqual(["d-01"]);
  expect(searchBlocks(doc, { id: "d-0", text: "", type: "all" })).toHaveLength(0);
  expect(searchBlocks(doc, { id: "D-01", text: "", type: "all" })).toHaveLength(0);

  expect(searchBlocks(doc, { id: "", text: "CAFÉ", type: "all" }).map((r) => r.record.id)).toEqual(["d-01"]);
  expect(searchBlocks(doc, { id: "", text: "同名內容", type: "all" }).map((r) => r.record.id)).toEqual([
    "d-02",
    "d-03",
  ]);
  expect(searchBlocks(doc, { id: "d-02", text: "同名內容", type: "all" }).map((r) => r.record.id)).toEqual([
    "d-02",
  ]);
  expect(searchBlocks(doc, { id: "d-02", text: "Café", type: "all" })).toHaveLength(0);
  expect(searchBlocks(doc, { id: "", text: "同名", type: "review" })).toHaveLength(0);

  const snippet = searchBlocks(doc, { id: "", text: "Café", type: "all" })[0]?.snippet ?? "";
  expect(snippet).toContain("café");

  const withoutId = doc.records.find((r) => !r.hasExplicitId);
  expect(withoutId).toBeDefined();
  expect(withoutId!.id).toBe("");
  expect(withoutId!.parseKey).toContain("missing:");
  expect(searchBlocks(doc, { id: withoutId!.parseKey, text: "", type: "all" })).toHaveLength(0);
});

test("extraction Markdown is standalone and marks open sources for validation", () => {
  const doc = parseJournalDocument(ISSUE_36_SAMPLE);
  const record = doc.recordsById.get("d-01");
  expect(record).toBeDefined();
  expect(isOpenRecord(record!)).toBe(true);

  const result = buildExtractionMarkdown(
    record!,
    2030,
    {
      title: "批次處理原則",
      coreClaim: "每週批次處理可降低重複操作。",
      nextStep: "再觀察兩週。",
    },
    "2030-04-10",
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.markdown).toContain("# 批次處理原則");
  expect(result.markdown).toContain("## 核心主張");
  expect(result.markdown).toContain("## 適用條件與限制");
  expect(result.markdown).toContain("## 證據摘要");
  expect(result.markdown).toContain("## 來源");
  expect(result.markdown).toContain("2030 年日誌");
  expect(result.markdown).toContain("ID d-01");
  expect(result.markdown).toContain("待驗證");
  expect(result.markdown).not.toContain("初次提交");
  expect(result.markdown).not.toContain("比較兩種整理流程");
  expect(result.markdown).not.toContain("@event");

  expect(buildExtractionMarkdown(record!, 2030, { title: "", coreClaim: "x" }, "2030-04-10").ok).toBe(false);
  expect(buildExtractionMarkdown(record!, 2030, { title: "x", coreClaim: " " }, "2030-04-10").ok).toBe(false);
  expect(buildExtractionMarkdown(record!, 2030, { title: "x", coreClaim: "y" }, "no-date").ok).toBe(false);
});

test("recording an extraction appends one history event and leaves source facts untouched", () => {
  const doc = parseJournalDocument(ISSUE_36_SAMPLE);
  const before = doc.recordsById.get("d-01")!;
  const command = buildExtractKnowledgeCommand(doc, "d-01", {
    knowledgeCode: "K-batch-01",
    extractionTitle: "批次處理原則",
    today: "2030-04-10",
    eventId: "ev-extract-01",
    now: new Date("2030-04-10T09:00:00Z"),
  });
  expect(command.ok).toBe(true);
  if (!command.ok) return;

  const updatedText = applyMinimalEdit(ISSUE_36_SAMPLE, command.edit);
  const updated = parseJournalDocument(updatedText);
  const after = updated.recordsById.get("d-01")!;
  const events = findExtractionEvents(after);
  expect(events).toHaveLength(1);
  expect(events[0].id).toBe("ev-extract-01");
  expect(events[0].date).toBe("2030-04-10");
  expect(extractionCodeOf(events[0])).toBe("K-batch-01");
  expect(events[0].fields.title).toBe("批次處理原則");
  expect(after.status).toBe(before.status);
  expect(after.reviewDate).toBe(before.reviewDate);
  expect(after.prediction?.confidence).toBe(before.prediction?.confidence);
  expect(after.sections.get("預期結果")?.body).toBe(before.sections.get("預期結果")?.body);
  expect(updated.recordsById.get("e-01")?.rawText).toBe(doc.recordsById.get("e-01")?.rawText);

  const duplicate = buildExtractKnowledgeCommand(updated, "d-01", {
    knowledgeCode: "K-batch-01",
    today: "2030-04-11",
  });
  expect(duplicate.ok).toBe(true);
  expect(duplicate.ok && duplicate.noop).toBe(true);

  const sameEvent = buildExtractKnowledgeCommand(updated, "d-01", {
    knowledgeCode: "K-other",
    today: "2030-04-10",
    eventId: "ev-extract-01",
    now: new Date("2030-04-10T09:00:00Z"),
  });
  expect(sameEvent.ok).toBe(true);
  expect(sameEvent.ok && sameEvent.noop).toBe(true);

  const secondCode = buildExtractKnowledgeCommand(updated, "d-01", {
    knowledgeCode: "K-batch-02",
    today: "2030-04-11",
  });
  expect(secondCode.ok).toBe(true);
  if (!secondCode.ok) return;
  expect(secondCode.noop).not.toBe(true);
});

test("extraction command rejects invalid codes and dates", () => {
  const doc = parseJournalDocument(ISSUE_36_SAMPLE);
  expect(buildExtractKnowledgeCommand(doc, "d-01", { knowledgeCode: "  ", today: "2030-04-10" }).ok).toBe(false);
  expect(buildExtractKnowledgeCommand(doc, "d-01", { knowledgeCode: "K\n1", today: "2030-04-10" }).ok).toBe(false);
  expect(buildExtractKnowledgeCommand(doc, "d-01", { knowledgeCode: "K-1", today: "not-a-date" }).ok).toBe(false);
  expect(buildExtractKnowledgeCommand(doc, "missing", { knowledgeCode: "K-1", today: "2030-04-10" }).ok).toBe(false);
});

test("a record form draft conflicts only when its own record changed", () => {
  const base = { parseKey: "d-01", rawText: "## A\n@type(decision) @id(d-01)\n" };
  const dirty = markRecordDraftField(EMPTY_RECORD_DRAFT, base, "form");
  expect(isRecordDraftConflict(dirty, base)).toBe(false);
  expect(isRecordDraftConflict(dirty, { parseKey: "d-01", rawText: `${base.rawText}\nremote` })).toBe(true);
  expect(isRecordDraftConflict(dirty, { parseKey: "d-02", rawText: `${base.rawText}\nother` })).toBe(false);
  expect(isRecordDraftConflict(EMPTY_RECORD_DRAFT, base)).toBe(false);
  expect(isRecordDraftConflict(dirty, undefined)).toBe(false);
});

test("a partial save keeps unsaved review fields dirty and out of conflict", () => {
  const record = { parseKey: "d-01", rawText: "## A\n@type(decision) @id(d-01)\n" };
  let draft = markRecordDraftField(EMPTY_RECORD_DRAFT, record, "reviewEvidence");
  draft = markRecordDraftField(draft, record, "form");

  const savedText = `${record.rawText}\n### 理由\n\n修正後的理由\n`;
  draft = commitRecordDraftSave(draft, record.parseKey, savedText);
  const savedRecord = { ...record, rawText: savedText };

  expect(draft.dirtyFields.has("reviewEvidence")).toBe(true);
  expect(draft.dirtyFields.has("form")).toBe(false);
  expect(isRecordDraftConflict(draft, savedRecord)).toBe(false);
  expect(shouldResetRecordDraft(draft, savedRecord)).toBe(false);
  expect(isRecordDraftConflict(draft, { ...savedRecord, rawText: `${savedText}\nremote` })).toBe(true);
  expect(shouldResetRecordDraft(draft, { parseKey: "d-02" })).toBe(true);

  const consumed = commitRecordDraftSave(draft, savedRecord.parseKey, savedText, ["reviewEvidence"]);
  expect(consumed.dirtyFields.size).toBe(0);
  expect(consumed.baseline).toBeNull();
});

test("saving a record re-baselines the draft to the saved block", () => {
  const store = new JournalDocumentStore();
  store.initialize("note-1", ISSUE_36_SAMPLE, false);
  const selected = store.getSnapshot().parsed.records.find((record) => record.id === "d-01");
  expect(selected).toBeDefined();
  if (!selected) return;

  let draft = markRecordDraftField(EMPTY_RECORD_DRAFT, selected, "reviewEvidence");
  draft = markRecordDraftField(draft, selected, "form");

  const command = buildUpdateRecordCommand(store.getSnapshot().parsed, selected.id, {
    sections: { 理由: "修正後的理由" },
  });
  expect(command.ok).toBe(true);
  if (!command.ok) return;
  expect(
    store.applyCommand(
      { noteUuid: "note-1", revision: store.getSnapshot().revision },
      command.edit,
    ).ok,
  ).toBe(true);

  const saved = store.getSnapshot().parsed.records.find((record) => record.id === selected.id);
  expect(saved).toBeDefined();
  if (!saved) return;
  expect(saved.rawText).not.toBe(selected.rawText);

  draft = commitRecordDraftSave(draft, saved.parseKey, saved.rawText);
  expect(isRecordDraftConflict(draft, saved)).toBe(false);
  expect(shouldResetRecordDraft(draft, saved)).toBe(false);
  expect(draft.dirtyFields.has("reviewEvidence")).toBe(true);
});

test("a captured source draft becomes stale after a note switch or remote update", () => {
  expect(isStaleSourceDraft({ noteUuid: "note-1", revision: 2 }, { noteUuid: "note-1", revision: 2 })).toBe(false);
  expect(isStaleSourceDraft({ noteUuid: "note-1", revision: 2 }, { noteUuid: "note-1", revision: 3 })).toBe(true);
  expect(isStaleSourceDraft({ noteUuid: "note-1", revision: 2 }, { noteUuid: "note-2", revision: 2 })).toBe(true);

  const store = new JournalDocumentStore();
  store.initialize("note-1", ISSUE_36_SAMPLE, false);
  const first = store.getSnapshot();
  const command = buildExtractKnowledgeCommand(first.parsed, "d-01", {
    knowledgeCode: "K-stale",
    today: "2030-04-10",
  });
  expect(command.ok).toBe(true);
  if (!command.ok) return;

  expect(store.receiveRemote(`${ISSUE_36_SAMPLE}\n`)).toBe("accepted");
  const applied = store.applyCommand({ noteUuid: first.noteUuid, revision: first.revision }, command.edit);
  expect(applied.ok).toBe(false);

  store.initialize("note-2", ISSUE_36_SAMPLE, false);
  const second = store.getSnapshot();
  const switched = store.applyCommand({ noteUuid: first.noteUuid, revision: second.revision }, command.edit);
  expect(switched.ok).toBe(false);
});

test("a block tracks explicit changes, intersects tags and hides archived matches by default", () => {
  const doc = parseJournalDocument(SEARCH_SAMPLE);
  expect(doc.recordsById.get("d-01")?.createdDate).toBeUndefined();
  const create = buildCreateRecordCommand(doc, {
    id: "r-test", type: "review", title: "new review", tags: ["a", "b"],
    freeBody: "evidence line\n@updated(2000-01-01)",
  }, new Date(2030, 3, 10));
  if (!create.ok) throw new Error(create.error);
  const created = parseJournalDocument(applyMinimalEdit(SEARCH_SAMPLE, create.edit));
  const record = created.recordsById.get("r-test")!;
  expect(record.createdDate).toBe("2030-04-10");
  expect(searchBlocks(created, { id: "r-test", text: "2030-04-10" })).toHaveLength(1);
  expect(matchesFilters(record, { ...DEFAULT_FILTERS, tags: ["b", "a"] })).toBe(true);
  expect(matchesFilters(record, { ...DEFAULT_FILTERS, tags: ["b", "c"] })).toBe(false);
  const archive = buildArchiveRecordCommand(created, "r-test", { today: "2030-04-11" });
  if (!archive.ok) throw new Error(archive.error);
  const archived = parseJournalDocument(applyMinimalEdit(created.rawText, archive.edit));
  const query = { id: "r-test", text: "evidence" };
  expect(searchBlocks(archived, query)).toHaveLength(0);
  const [match] = searchBlocks(archived, { ...query, includeArchived: true });
  expect(match.record.updatedDate).toBe("2030-04-11");
  expect(match.record.createdDate).toBe("2030-04-10");
  expect(match.record.rawText).toContain("@updated(2000-01-01)");
  expect(archived.rawText.split("\n")[match.line - 1]).toBe("evidence line");
});

test("carry-over warns about absent references even if the target contains the same ID", () => {
  const paste = "## Principle\n\n@type(insight) @id(i-1) @status(active) @ref(d-01)";
  const preview = previewCarryOverPaste(parseJournalDocument(SEARCH_SAMPLE), paste);
  expect(preview.items[0].reason).toContain("人工核對");
  expect(preview.items[0].reason).toContain("d-01");
});
