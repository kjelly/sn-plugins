import { describe, expect, test } from "bun:test";
import {
  EMPTY_RECORD_DRAFT,
  commitRecordDraftSave,
  isMainFormDirty,
  isRecordDraftConflict,
  markRecordDraftField,
  shouldResetRecordDraft,
} from "../src/ui/recordDraftState.ts";

const record = (rawText: string, parseKey = "d-01@1") => ({ parseKey, rawText });

describe("record draft state", () => {
  test("a clean draft never conflicts and always reloads the record", () => {
    expect(isRecordDraftConflict(EMPTY_RECORD_DRAFT, record("new"))).toBe(false);
    expect(shouldResetRecordDraft(EMPTY_RECORD_DRAFT, record("new"))).toBe(true);
  });

  test("main edits conflict with a remote update until they are saved", () => {
    const recordA = record("saved");
    const dirty = markRecordDraftField(EMPTY_RECORD_DRAFT, recordA, "form");
    expect(isMainFormDirty(dirty)).toBe(true);
    expect(isRecordDraftConflict(dirty, recordA)).toBe(false);
    expect(isRecordDraftConflict(dirty, record("remote"))).toBe(true);
    expect(shouldResetRecordDraft(dirty, record("remote"))).toBe(false);
  });

  test("saving the main form rebaselines and keeps unsaved action fields", () => {
    const saved = record("saved");
    let draft = markRecordDraftField(EMPTY_RECORD_DRAFT, saved, "form");
    draft = markRecordDraftField(draft, saved, "reviewEvidence");
    draft = markRecordDraftField(draft, saved, "cancelReason");

    const afterSave = commitRecordDraftSave(draft, saved.parseKey, "after save");

    expect(afterSave.dirtyFields.has("form")).toBe(false);
    expect(afterSave.dirtyFields.has("reviewEvidence")).toBe(true);
    expect(afterSave.dirtyFields.has("cancelReason")).toBe(true);
    expect(isRecordDraftConflict(afterSave, record("after save"))).toBe(false);
    expect(afterSave.baseline?.rawText).toBe("after save");
  });

  test("a successful action consumes only the fields it wrote", () => {
    const saved = record("saved");
    let draft = markRecordDraftField(EMPTY_RECORD_DRAFT, saved, "form");
    draft = markRecordDraftField(draft, saved, "reviewEvidence");
    draft = markRecordDraftField(draft, saved, "cancelReason");

    const afterReview = commitRecordDraftSave(draft, saved.parseKey, "after review", [
      "reviewEvidence",
    ]);

    expect([...afterReview.dirtyFields].sort()).toEqual(["cancelReason", "form"]);
    expect(afterReview.baseline?.rawText).toBe("after review");

    const afterDiscard = commitRecordDraftSave(afterReview, saved.parseKey, "after review", [
      "form",
      "cancelReason",
    ]);
    expect(afterDiscard.dirtyFields.size).toBe(0);
    expect(afterDiscard.baseline).toBeNull();
  });

  test("a partial save keeps the draft dirty for its own record only", () => {
    const saved = record("saved");
    let draft = markRecordDraftField(EMPTY_RECORD_DRAFT, saved, "form");
    draft = commitRecordDraftSave(draft, saved.parseKey, "saved v2", ["form"]);

    expect(draft.dirtyFields.size).toBe(0);
    expect(shouldResetRecordDraft(draft, record("saved v3", "d-02@1"))).toBe(true);
  });
});
