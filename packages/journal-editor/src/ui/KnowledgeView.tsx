import React, { useEffect, useState } from "react";
import type { JournalRecord, ParsedDocument } from "../model/types.ts";
import { FilterBar, hasActiveFilters, matchesFilters, RECORD_TYPE_LABELS, type FilterState } from "./filterHelpers.tsx";
import {
  RecordDraftConflictBanner,
  RecordDraftPendingMainBanner,
  useRecordFormDraft,
} from "./recordFormDraft.tsx";

export function KnowledgeView({
  doc,
  filters,
  onFiltersChange,
  selectedId,
  onSelect,
  readOnly,
  onDirtyChange,
  onCreate,
  onSaveEdit,
  onArchive,
  onRestore,
  onOpenRecord,
  onJumpToSource,
  onPreviewBlock,
  onExtractKnowledge,
}: {
  doc: ParsedDocument;
  filters: FilterState;
  onFiltersChange: (next: FilterState) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onCreate: (type: "mistake" | "insight", title: string, refs: string[], tags: string[]) => void;
  onSaveEdit: (recordId: string, patch: { title: string; refs: string[]; tags: string[]; sections: Record<string, string> }) => string | null;
  onArchive: (recordId: string) => string | null;
  onRestore: (recordId: string) => string | null;
  onOpenRecord: (record: JournalRecord) => void;
  onJumpToSource: (line: number) => void;
  onPreviewBlock: (record: JournalRecord) => void;
  onExtractKnowledge: (record: JournalRecord) => void;
}) {
  const items = doc.records.filter((r) => r.type === "mistake" || r.type === "insight");
  const filtered = items.filter((r) => matchesFilters(r, filters));
  const selected = selectedId ? items.find((r) => r.id === selectedId) : undefined;

  const [creatingType, setCreatingType] = useState<"mistake" | "insight" | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newRefs, setNewRefs] = useState("");
  const [newTags, setNewTags] = useState("");

  const [title, setTitle] = useState("");
  const [refsText, setRefsText] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const { conflict, shouldReset, clearDraft, commitSaved, commitAction, mainDirty, formProps } =
    useRecordFormDraft(selected, onDirtyChange);

  useEffect(() => {
    if (!selected) {
      clearDraft();
      return;
    }
    if (conflict || !shouldReset) return;
    setTitle(selected.title);
    setRefsText(selected.refs.join(" "));
    setTagsText(selected.tags.join(" "));
    if (selected.type === "mistake") {
      setFields({
        現象: selected.sections.get("現象")?.body ?? "",
        初判: selected.sections.get("初判")?.body ?? "",
        根因: selected.sections.get("根因")?.body ?? "",
        修正: selected.sections.get("修正")?.body ?? "",
        預防: selected.sections.get("預防")?.body ?? "",
      });
    } else {
      setFields({
        適用情境: selected.sections.get("適用情境")?.body ?? "",
        行動: selected.sections.get("行動")?.body ?? "",
        限制: selected.sections.get("限制")?.body ?? "",
        反例: selected.sections.get("反例")?.body ?? "",
      });
    }
    clearDraft();
  }, [selected?.parseKey, selected?.rawText, conflict, shouldReset]);

  const blocked = readOnly || Boolean(selected?.hasBlockingError) || conflict;
  // State actions rewrite the saved block, so unsaved main edits must win first.
  const actionsBlocked = blocked || mainDirty;
  const backlinkIds = selected?.id ? (doc.backlinks.get(selected.id) ?? []) : [];

  return (
    <section className="je-section" aria-label="錯誤與原則">
      <div className="je-toolbar-row">
        <h2 className="je-subtitle">錯誤與教訓 / 可重用原則（{filtered.length}/{items.length}）</h2>
        <div className="je-actions">
          <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => setCreatingType("mistake")}>
            + 錯誤與教訓
          </button>
          <button type="button" className="je-btn" disabled={readOnly} onClick={() => setCreatingType("insight")}>
            + 可重用原則
          </button>
        </div>
      </div>

      {creatingType && (
        <div className="je-panel je-form">
          <h3 className="je-subtitle">新增{RECORD_TYPE_LABELS[creatingType]}</h3>
          <div className="je-form-grid">
            <label>標題<input className="je-input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></label>
            <label>引用 ID（空白分隔）<input className="je-input" value={newRefs} onChange={(e) => setNewRefs(e.target.value)} placeholder="d-01 e-01" /></label>
            <label>標籤<input className="je-input" value={newTags} onChange={(e) => setNewTags(e.target.value)} /></label>
          </div>
          <div className="je-actions">
            <button
              type="button"
              className="je-btn je-btn-primary"
              disabled={!newTitle.trim() || readOnly}
              onClick={() => {
                onCreate(creatingType, newTitle, newRefs.split(/\s+/).filter(Boolean), newTags.split(/\s+/).filter(Boolean));
                setNewTitle("");
                setNewRefs("");
                setNewTags("");
                setCreatingType(null);
              }}
            >
              建立
            </button>
            <button type="button" className="je-btn je-btn-ghost" onClick={() => setCreatingType(null)}>取消</button>
          </div>
        </div>
      )}

      <FilterBar filters={filters} onChange={onFiltersChange} allTags={doc.allTags} statuses={["active"]} />

      <div className="je-split">
        <div className="je-panel je-list-pane">
          {items.length === 0 ? (
            <p className="je-empty">尚無資料。點選上方按鈕新增錯誤紀錄或原則。</p>
          ) : filtered.length === 0 ? (
            <p className="je-empty">無符合結果{hasActiveFilters(filters) ? "，請清除篩選條件" : ""}。</p>
          ) : (
            <ul className="je-list">
              {filtered.map((rec) => {
                const brokenCount = rec.refs.filter((refId) => !doc.recordsById.has(refId)).length;
                return (
                  <li key={rec.parseKey} className={`je-list-item ${selectedId === rec.id ? "selected" : ""}`}>
                    <button type="button" className="je-list-select" onClick={() => onSelect(rec.id)}>
                      <div className="je-list-main">
                        <span className="je-badge">{RECORD_TYPE_LABELS[rec.type]}</span>
                        <strong>{rec.title}</strong>
                        {rec.archivedDate && <span className="je-badge">已封存</span>}
                        {brokenCount > 0 && <span className="je-badge je-badge-overdue">失效引用 {brokenCount}</span>}
                      </div>
                      <div className="je-muted">{rec.id}{rec.refs.length > 0 ? ` · 引用 ${rec.refs.join(", ")}` : ""}</div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="je-panel je-detail-pane">
          {!selected ? (
            <p className="je-empty">從左側選擇一筆錯誤或原則紀錄。</p>
          ) : (
            <div className="je-detail">
              <div className="je-panel-head">
                <div>
                  <span className="je-badge">{RECORD_TYPE_LABELS[selected.type]}</span>{" "}
                  <span className="je-muted">{selected.id}</span>
                  {selected.archivedDate && <span className="je-muted"> · 封存於 {selected.archivedDate}</span>}
                </div>
                <div className="je-actions">
                  <button type="button" className="je-btn je-btn-ghost" onClick={() => onPreviewBlock(selected)}>
                    區塊預覽
                  </button>
                  <button type="button" className="je-btn je-btn-ghost" onClick={() => onExtractKnowledge(selected)}>
                    提煉知識
                  </button>
                  <button type="button" className="je-btn je-btn-ghost" onClick={() => onJumpToSource(selected.headingLine)}>
                    原文 L{selected.headingLine}
                  </button>
                  {selected.archivedDate ? (
                    <button type="button" className="je-btn" disabled={actionsBlocked} onClick={() => { const newText = onRestore(selected.id); if (newText !== null) commitAction(newText, []); }}>還原</button>
                  ) : (
                    <button type="button" className="je-btn" disabled={actionsBlocked} onClick={() => { const newText = onArchive(selected.id); if (newText !== null) commitAction(newText, []); }}>封存</button>
                  )}
                </div>
              </div>

              {conflict && <RecordDraftConflictBanner onReload={clearDraft} />}
              {!blocked && mainDirty && <RecordDraftPendingMainBanner />}

              <div className="je-form" {...formProps}>
                <div className="je-form-grid">
                  <label>標題<input className="je-input" disabled={blocked} value={title} onChange={(e) => { setTitle(e.target.value); }} /></label>
                  <label>引用 ID（@ref，空白分隔）<input className="je-input" disabled={blocked} value={refsText} onChange={(e) => { setRefsText(e.target.value); }} /></label>
                  <label>標籤<input className="je-input" disabled={blocked} value={tagsText} onChange={(e) => { setTagsText(e.target.value); }} /></label>
                </div>

                {Object.entries(fields).map(([label, val]) => (
                  <label key={label}>
                    {label}
                    <textarea
                      className="je-textarea"
                      disabled={blocked}
                      value={val}
                      onChange={(e) => {
                        setFields((prev) => ({ ...prev, [label]: e.target.value }));
                      }}
                    />
                  </label>
                ))}

                <button
                  type="button"
                  className="je-btn je-btn-primary"
                  disabled={blocked}
                  onClick={() => {
                    const newText = onSaveEdit(selected.id, {
                      title,
                      refs: refsText.split(/\s+/).filter(Boolean),
                      tags: tagsText.split(/\s+/).filter(Boolean),
                      sections: fields,
                    });
                    if (newText !== null) commitSaved(newText);
                  }}
                >
                  儲存變更
                </button>
              </div>

              <div className="je-subpanel">
                <h4 className="je-subtitle">同篇引用（@ref）</h4>
                {selected.refs.length === 0 ? (
                  <p className="je-empty">無引用</p>
                ) : (
                  <ul className="je-list">
                    {selected.refs.map((refId) => {
                      const target = doc.recordsById.get(refId);
                      return (
                        <li key={refId} className="je-list-item">
                          {target ? (
                            <button type="button" className="je-link-btn" onClick={() => onOpenRecord(target)}>
                              {RECORD_TYPE_LABELS[target.type]}：{target.title} ({refId})
                            </button>
                          ) : (
                            <span className="je-badge je-badge-overdue">失效引用：{refId}（本篇找不到）</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="je-subpanel">
                <h4 className="je-subtitle">反向引用（被誰引用）</h4>
                {backlinkIds.length === 0 ? (
                  <p className="je-empty">尚無其他紀錄引用此項目</p>
                ) : (
                  <ul className="je-list">
                    {backlinkIds.map((srcId) => {
                      const src = doc.recordsById.get(srcId);
                      if (!src) return null;
                      return (
                        <li key={srcId} className="je-list-item">
                          <button type="button" className="je-link-btn" onClick={() => onOpenRecord(src)}>
                            {RECORD_TYPE_LABELS[src.type]}：{src.title} ({srcId})
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
