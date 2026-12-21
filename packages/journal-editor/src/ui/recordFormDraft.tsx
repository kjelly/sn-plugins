import React, { useState } from "react";
import type { JournalRecord } from "../model/types.ts";

interface DraftBaseline {
  parseKey: string;
  rawText: string;
}

export function isRecordDraftConflict(
  baseline: DraftBaseline | null,
  selected: { parseKey: string; rawText: string } | undefined,
): boolean {
  return Boolean(
    baseline &&
      selected &&
      baseline.parseKey === selected.parseKey &&
      baseline.rawText !== selected.rawText,
  );
}

/**
 * Binds a structured form draft to the record version it was started from.
 * A remote update to the same record reports a conflict instead of silently
 * resetting the draft; the caller keeps its field state until the user
 * explicitly reloads the latest version.
 */
export function useRecordFormDraft(
  selected: JournalRecord | undefined,
  onDirtyChange: (dirty: boolean) => void,
) {
  const [baseline, setBaseline] = useState<DraftBaseline | null>(null);
  const conflict = isRecordDraftConflict(baseline, selected);

  const markDirty = () => {
    if (!selected || conflict) return;
    setBaseline((current) => current ?? { parseKey: selected.parseKey, rawText: selected.rawText });
    onDirtyChange(true);
  };

  const clearDraft = () => {
    setBaseline(null);
    onDirtyChange(false);
  };

  // Any field change inside this container marks the draft dirty, including
  // action-specific fields added later, so none can be lost to a reload.
  const formProps = { onChange: markDirty };

  return { conflict, clearDraft, formProps };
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
