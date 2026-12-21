import React, { useEffect, useState } from "react";
import type { JournalRecord } from "../model/types.ts";
import { HistoryTimeline } from "./DecisionsView.tsx";
import { FilterBar, hasActiveFilters, matchesFilters, STATUS_LABELS, type FilterState } from "./filterHelpers.tsx";
import {
  RecordDraftConflictBanner,
  RecordDraftPendingMainBanner,
  useRecordFormDraft,
} from "./recordFormDraft.tsx";

export function ReviewsView({
  records,
  allTags,
  filters,
  onFiltersChange,
  selectedId,
  onSelect,
  readOnly,
  onDirtyChange,
  onCreate,
  onSaveEdit,
  onComplete,
  onSkip,
  onCancel,
  onReopen,
  onArchive,
  onRestore,
  onJumpToSource,
  onPreviewBlock,
  onExtractKnowledge,
  onBack,
  showBack,
}: {
  records: JournalRecord[];
  allTags: string[];
  filters: FilterState;
  onFiltersChange: (next: FilterState) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onCreate: (title: string, reviewDate: string, interval: string, body: string, tags: string[]) => void;
  onSaveEdit: (recordId: string, patch: { title: string; reviewDate: string; interval: string; tags: string[]; freeBody: string }) => string | null;
  onComplete: (recordId: string, note: string) => string | null;
  onSkip: (recordId: string, reason: string) => string | null;
  onCancel: (recordId: string, reason: string) => string | null;
  onReopen: (recordId: string, newDate: string) => string | null;
  onArchive: (recordId: string) => string | null;
  onRestore: (recordId: string) => string | null;
  onJumpToSource: (line: number) => void;
  onPreviewBlock: (record: JournalRecord) => void;
  onExtractKnowledge: (record: JournalRecord) => void;
  onBack: () => void;
  showBack: boolean;
}) {
  const reviews = records.filter((r) => r.type === "review");
  const filtered = reviews.filter((r) => matchesFilters(r, filters));
  const selected = selectedId ? reviews.find((r) => r.id === selectedId) : undefined;

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newInterval, setNewInterval] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newTags, setNewTags] = useState("");

  const [title, setTitle] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [interval, setInterval] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [body, setBody] = useState("");
  const [actionNote, setActionNote] = useState("");
  const [reopenDate, setReopenDate] = useState("");
  const { conflict, shouldReset, clearDraft, commitSaved, commitAction, mainDirty, formProps } =
    useRecordFormDraft(selected, onDirtyChange);

  useEffect(() => {
    if (!selected) {
      clearDraft();
      return;
    }
    if (conflict || !shouldReset) return;
    setTitle(selected.title);
    setReviewDate(selected.reviewDate ?? "");
    setInterval(selected.interval ?? "");
    setTagsText(selected.tags.join(" "));
    setBody(selected.freeBody);
    setActionNote("");
    setReopenDate("");
    clearDraft();
  }, [selected?.parseKey, selected?.rawText, conflict, shouldReset]);

  const blocked = readOnly || Boolean(selected?.hasBlockingError) || conflict;
  // State actions rewrite the saved block, so unsaved main edits must win first.
  const actionsBlocked = blocked || mainDirty;

  return (
    <section className="je-section" aria-label="一般回顧">
      <div className="je-toolbar-row">
        <div className="je-actions">
          {showBack && <button type="button" className="je-btn je-btn-ghost" onClick={onBack}>← 返回</button>}
          <h2 className="je-subtitle">一般回顧（{filtered.length}/{reviews.length}）</h2>
        </div>
        <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => setCreating((v) => !v)}>
          + 新增回顧
        </button>
      </div>

      {creating && (
        <div className="je-panel je-form">
          <div className="je-form-grid">
            <label>標題<input className="je-input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="例：每月檢查流程" /></label>
            <label>回顧日<input type="date" className="je-input" value={newDate} onChange={(e) => setNewDate(e.target.value)} /></label>
            <label>週期（選填，如 1m / 2w / 7d / 1y）<input className="je-input" value={newInterval} onChange={(e) => setNewInterval(e.target.value)} /></label>
            <label>標籤<input className="je-input" value={newTags} onChange={(e) => setNewTags(e.target.value)} /></label>
            <label className="je-span-all">說明<textarea className="je-textarea" value={newBody} onChange={(e) => setNewBody(e.target.value)} /></label>
          </div>
          <div className="je-actions">
            <button
              type="button"
              className="je-btn je-btn-primary"
              disabled={!newTitle.trim() || readOnly}
              onClick={() => {
                onCreate(newTitle, newDate, newInterval, newBody, newTags.split(/\s+/).filter(Boolean));
                setNewTitle("");
                setNewDate("");
                setNewInterval("");
                setNewBody("");
                setNewTags("");
                setCreating(false);
              }}
            >
              建立回顧
            </button>
            <button type="button" className="je-btn je-btn-ghost" onClick={() => setCreating(false)}>取消</button>
          </div>
        </div>
      )}

      <FilterBar filters={filters} onChange={onFiltersChange} allTags={allTags} statuses={["active", "completed", "cancelled"]} />

      <div className="je-split">
        <div className="je-panel je-list-pane">
          {reviews.length === 0 ? (
            <p className="je-empty">尚無資料。點選「+ 新增回顧」建立第一筆。</p>
          ) : filtered.length === 0 ? (
            <p className="je-empty">無符合結果{hasActiveFilters(filters) ? "，請清除篩選條件" : ""}。</p>
          ) : (
            <ul className="je-list">
              {filtered.map((rec) => (
                <li key={rec.parseKey} className={`je-list-item ${selectedId === rec.id ? "selected" : ""}`}>
                  <button type="button" className="je-list-select" onClick={() => onSelect(rec.id)}>
                    <div className="je-list-main">
                      <strong>{rec.title}</strong>
                      {rec.interval && <span className="je-badge">{rec.interval}</span>}
                      {rec.archivedDate && <span className="je-badge">已封存</span>}
                    </div>
                    <div className="je-muted">
                      {rec.id} · {STATUS_LABELS[rec.status] ?? rec.status}
                      {rec.reviewDate ? ` · 回顧 ${rec.reviewDate}` : ""}
                      {rec.anchorDate ? ` · 基準 ${rec.anchorDate}` : ""}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="je-panel je-detail-pane">
          {!selected ? (
            <p className="je-empty">從左側選擇一筆回顧項目。</p>
          ) : (
            <div className="je-detail">
              <div className="je-panel-head">
                <div>
                  <span className="je-badge">{STATUS_LABELS[selected.status] ?? selected.status}</span>{" "}
                  <span className="je-muted">{selected.id}</span>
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
                  <label>回顧日<input type="date" className="je-input" disabled={blocked} value={reviewDate} onChange={(e) => { setReviewDate(e.target.value); }} /></label>
                  <label>週期（如 1m）<input className="je-input" disabled={blocked} value={interval} onChange={(e) => { setInterval(e.target.value); }} /></label>
                  <label>標籤<input className="je-input" disabled={blocked} value={tagsText} onChange={(e) => { setTagsText(e.target.value); }} /></label>
                </div>
                <label>內容<textarea className="je-textarea" disabled={blocked} value={body} onChange={(e) => { setBody(e.target.value); }} /></label>
                <div className="je-actions">
                  <button
                    type="button"
                    className="je-btn je-btn-primary"
                    disabled={blocked}
                    onClick={() => {
                      const newText = onSaveEdit(selected.id, { title, reviewDate, interval, tags: tagsText.split(/\s+/).filter(Boolean), freeBody: body });
                      if (newText !== null) commitSaved(newText);
                    }}
                  >
                    儲存變更
                  </button>
                </div>

                {selected.status === "active" && (
                  <div className="je-subpanel">
                    <input name="actionNote" className="je-input" placeholder="備註或跳過理由（選填）" disabled={blocked} value={actionNote} onChange={(e) => setActionNote(e.target.value)} />
                    <div className="je-actions">
                      <button
                        type="button"
                        className="je-btn je-btn-primary"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onComplete(selected.id, actionNote);
                          if (newText !== null) commitAction(newText, ["actionNote"]);
                        }}
                      >
                        {selected.interval ? "完成本期並推進" : "完成回顧"}
                      </button>
                      {selected.interval && (
                        <button
                          type="button"
                          className="je-btn"
                          disabled={actionsBlocked}
                          onClick={() => {
                            const newText = onSkip(selected.id, actionNote);
                            if (newText !== null) commitAction(newText, ["actionNote"]);
                          }}
                        >
                          跳過本期
                        </button>
                      )}
                      <button
                        type="button"
                        className="je-btn je-btn-danger"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onCancel(selected.id, actionNote);
                          if (newText !== null) commitAction(newText, ["actionNote"]);
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {selected.status !== "active" && (
                  <div className="je-subpanel">
                    <div className="je-inline-form">
                      <input type="date" name="reopenDate" className="je-input" disabled={blocked} value={reopenDate} onChange={(e) => setReopenDate(e.target.value)} />
                      <button
                        type="button"
                        className="je-btn"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onReopen(selected.id, reopenDate);
                          if (newText !== null) commitAction(newText, ["reopenDate"]);
                        }}
                      >
                        重開回顧
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="je-subpanel">
                <h4 className="je-subtitle">回顧歷史</h4>
                <HistoryTimeline record={selected} />
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
