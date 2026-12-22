export interface DraftBaseline {
  parseKey: string;
  rawText: string;
}

export interface RecordDraftState {
  baseline: DraftBaseline | null;
  dirtyFields: ReadonlySet<string>;
}

export const EMPTY_RECORD_DRAFT: RecordDraftState = {
  baseline: null,
  dirtyFields: new Set(),
};

/** The main edit form; every unnamed input in a record form marks this field. */
export const MAIN_FORM_FIELD = "form";

/** True while the main edit form has changes that are not saved yet. */
export function isMainFormDirty(state: RecordDraftState): boolean {
  return state.dirtyFields.has(MAIN_FORM_FIELD);
}

/**
 * A draft conflicts only while it is dirty. Dirty fields are recorded by name,
 * so a partial save can keep unsaved transition fields dirty.
 */
export function isRecordDraftConflict(
  state: RecordDraftState,
  selected: { parseKey: string; rawText: string } | undefined,
): boolean {
  const { baseline } = state;
  return Boolean(
    state.dirtyFields.size > 0 &&
      baseline &&
      selected &&
      baseline.parseKey === selected.parseKey &&
      baseline.rawText !== selected.rawText,
  );
}

/**
 * A dirty draft for the current record is never reset by a document update.
 * Record identity changes and clean drafts may load the selected record.
 */
export function shouldResetRecordDraft(
  state: RecordDraftState,
  selected: { parseKey: string } | undefined,
): boolean {
  if (!selected) return true;
  if (state.dirtyFields.size === 0) return true;
  return state.baseline === null || state.baseline.parseKey !== selected.parseKey;
}

export function markRecordDraftField(
  state: RecordDraftState,
  selected: { parseKey: string; rawText: string },
  field: string,
): RecordDraftState {
  const dirtyFields = new Set(state.dirtyFields);
  dirtyFields.add(field);
  return {
    baseline: state.baseline ?? { parseKey: selected.parseKey, rawText: selected.rawText },
    dirtyFields,
  };
}

/**
 * A successful write consumes only the fields whose values it handled. Other
 * fields keep their values and dirty guard until their own action succeeds or
 * the user discards the draft.
 */
export function commitRecordDraftSave(
  state: RecordDraftState,
  parseKey: string,
  newRawText: string,
  consumedFields: readonly string[] = [MAIN_FORM_FIELD],
): RecordDraftState {
  const dirtyFields = new Set(state.dirtyFields);
  for (const field of consumedFields) dirtyFields.delete(field);
  if (dirtyFields.size === 0) {
    return { baseline: null, dirtyFields };
  }
  return { baseline: { parseKey, rawText: newRawText }, dirtyFields };
}
