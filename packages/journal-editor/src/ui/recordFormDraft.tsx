import React, { useState } from "react";
import type { JournalRecord } from "../model/types.ts";
import {
  EMPTY_RECORD_DRAFT,
  MAIN_FORM_FIELD,
  commitRecordDraftSave,
  isMainFormDirty,
  isRecordDraftConflict,
  markRecordDraftField,
  shouldResetRecordDraft,
} from "./recordDraftState.ts";

/**
 * Binds a structured form draft to the record version it was started from.
 * Dirty fields are recorded by name: a remote update to the same record reports
 * a conflict instead of silently resetting the draft, and a partial save keeps
 * transition-only fields (review evidence, observation notes, ...) dirty until
 * their own action consumes them.
 */
export function useRecordFormDraft(
  selected: JournalRecord | undefined,
  onDirtyChange: (dirty: boolean) => void,
) {
  const [draft, setDraft] = useState(EMPTY_RECORD_DRAFT);
  const conflict = isRecordDraftConflict(draft, selected);
  const shouldReset = shouldResetRecordDraft(draft, selected);

  const markDirty = (event: React.FormEvent<HTMLDivElement>) => {
    if (!selected || conflict) return;
    const target = event.target as unknown as { name?: string };
    const field = target.name || MAIN_FORM_FIELD;
    setDraft((current) => markRecordDraftField(current, selected, field));
    onDirtyChange(true);
  };

  const clearDraft = () => {
    setDraft(EMPTY_RECORD_DRAFT);
    onDirtyChange(false);
  };

  /**
   * Call after a successful state action with the fields the action wrote.
   * Everything typed elsewhere stays dirty, so a reload cannot drop it.
   */
  const commitAction = (newRecordRawText: string, consumedFields: readonly string[]) => {
    if (!selected) return;
    const next = commitRecordDraftSave(draft, selected.parseKey, newRecordRawText, consumedFields);
    setDraft(next);
    onDirtyChange(next.dirtyFields.size > 0);
  };

  /**
   * Call after a successful save of the main edit form. `newRecordRawText` is
   * the saved record block, so the remaining dirty fields are not mistaken for
   * a remote update.
   */
  const commitSaved = (newRecordRawText: string) => commitAction(newRecordRawText, [MAIN_FORM_FIELD]);

  // Any field change inside this container marks the draft dirty, including
  // action-specific fields added later, so none can be lost to a reload.
  const formProps = { onChange: markDirty };

  return {
    conflict,
    shouldReset,
    clearDraft,
    dropDirtyFields: (fields: string[]) => {
      const dirtyFields = new Set(draft.dirtyFields);
      for (const field of fields) dirtyFields.delete(field);
      setDraft(dirtyFields.size ? { ...draft, dirtyFields } : EMPTY_RECORD_DRAFT);
      onDirtyChange(dirtyFields.size > 0);
    },
    commitSaved,
    commitAction,
    mainDirty: isMainFormDirty(draft),
    formProps,
  };
}

/**
 * State actions write the saved record, so they stay disabled until main edits
 * are saved; otherwise the action would overwrite those edits.
 */
export function RecordDraftPendingMainBanner() {
  return (
    <div className="je-banner je-banner-warn" role="status">
      主表單尚有未儲存的變更；請先儲存，再執行狀態操作，以免這些修正被覆蓋。
    </div>
  );
}

export function RecordDraftConflictBanner({ onReload }: { onReload: () => void }) {
  return (
    <div className="je-banner je-banner-warn" role="alert">
      <div>此紀錄已在其他位置更新；目前表單草稿仍保留，但儲存與狀態操作已停用。</div>
      <div className="je-actions">
        <button type="button" className="je-btn je-btn-ghost" onClick={onReload}>
          捨棄草稿並載入最新版本
        </button>
      </div>
    </div>
  );
}
