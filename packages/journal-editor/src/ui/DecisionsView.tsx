import React, { useEffect, useState } from "react";
import type {
  DecisionOutcome,
  JournalRecord,
  PredictionResult,
} from "../model/types.ts";
import {
  FilterBar,
  hasActiveFilters,
  matchesFilters,
  OUTCOME_LABELS,
  PREDICTION_LABELS,
  STATUS_LABELS,
  type FilterState,
} from "./filterHelpers.tsx";
import { SafeMarkdownPreview } from "./safeMarkdown.tsx";
import {
  RecordDraftConflictBanner,
  RecordDraftPendingMainBanner,
  useRecordFormDraft,
} from "./recordFormDraft.tsx";

export function HistoryTimeline({ record }: { record: JournalRecord }) {
  if (record.events.length === 0) {
    return <p className="je-empty">尚無歷史事件</p>;
  }
  return (
    <ul className="je-timeline">
      {record.events.map((ev) => (
        <li key={`${ev.id}-${ev.line}`} className="je-timeline-item">
          <div className="je-timeline-head">
            <strong>{ev.date}</strong>
            <span className="je-badge">{ev.action}</span>
            <span className="je-muted">{ev.id}</span>
          </div>
          <div>{ev.summary}</div>
          {ev.details.length > 0 && (
            <ul className="je-timeline-details">
              {ev.details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export function DecisionsView({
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
  onSubmit,
  onCompleteReview,
  onReopen,
  onCancel,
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
  onCreate: (title: string, reviewDate: string, tags: string[]) => void;
  onSaveEdit: (recordId: string, patch: {
    title: string;
    reviewDate: string;
    tags: string[];
    sections: Record<string, string>;
    prediction: { confidence?: number; deadline?: string; proposition: string; criteria: string; bodyText: string } | null;
  }) => string | null;
  onSubmit: (recordId: string) => string | null;
  onCompleteReview: (recordId: string, input: {
    actualResult: string;
    outcome: DecisionOutcome;
    predictionResult?: PredictionResult;
    evidence: string;
    lessons: string;
    nextStep: string;
  }) => string | null;
  onReopen: (recordId: string, newReviewDate: string, reason: string) => string | null;
  onCancel: (recordId: string, reason: string) => string | null;
  onArchive: (recordId: string) => string | null;
  onRestore: (recordId: string) => string | null;
  onJumpToSource: (line: number) => void;
  onPreviewBlock: (record: JournalRecord) => void;
  onExtractKnowledge: (record: JournalRecord) => void;
  onBack: () => void;
  showBack: boolean;
}) {
  const decisions = records.filter((r) => r.type === "decision");
  const filtered = decisions.filter((r) => matchesFilters(r, filters));
  const selected = selectedId ? decisions.find((r) => r.id === selectedId) : undefined;

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newReviewDate, setNewReviewDate] = useState("");
  const [newTags, setNewTags] = useState("");

  // Edit form state
  const [title, setTitle] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [background, setBackground] = useState("");
  const [options, setOptions] = useState("");
  const [choice, setChoice] = useState("");
  const [rationale, setRationale] = useState("");
  const [expected, setExpected] = useState("");
  const [invalidation, setInvalidation] = useState("");
  const [predEnabled, setPredEnabled] = useState(false);
  const [predConfidence, setPredConfidence] = useState("70");
  const [predDeadline, setPredDeadline] = useState("");
  const [predProp, setPredProp] = useState("");
  const [predCriteria, setPredCriteria] = useState("");
  const [previewMode, setPreviewMode] = useState(false);

  // Transition forms
  const [reviewActual, setReviewActual] = useState("");
  const [reviewOutcome, setReviewOutcome] = useState<DecisionOutcome>("success");
  const [reviewPredResult, setReviewPredResult] = useState<PredictionResult>("unresolved");
  const [reviewEvidence, setReviewEvidence] = useState("");
  const [reviewLessons, setReviewLessons] = useState("");
  const [reviewNextStep, setReviewNextStep] = useState("");
  const [reopenDate, setReopenDate] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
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
    setTagsText(selected.tags.join(" "));
    setBackground(selected.sections.get("背景")?.body ?? "");
    setOptions(selected.sections.get("候選方案")?.body ?? "");
    setChoice(selected.sections.get("選擇")?.body ?? "");
    setRationale(selected.sections.get("理由")?.body ?? "");
    setExpected(selected.sections.get("預期結果")?.body ?? "");
    setInvalidation(selected.sections.get("失效條件")?.body ?? "");
    const pred = selected.prediction;
    setPredEnabled(Boolean(pred));
    // An existing prediction without @confidence shows an empty field instead
    // of the creation default, so saving other fields cannot invent the token.
    setPredConfidence(
      pred ? (pred.rawConfidence ?? (pred.confidence !== undefined ? String(pred.confidence) : "")) : "70",
    );
    setPredDeadline(pred?.deadline ?? "");
    setPredProp(pred?.proposition ?? "");
    setPredCriteria(pred?.criteria ?? "");
    setReviewActual(selected.sections.get("實際結果")?.body ?? "");
    setReviewOutcome(selected.outcome ?? "success");
    setReviewPredResult(selected.predictionResult ?? "unresolved");
    setReviewEvidence(selected.sections.get("證據")?.body ?? "");
    setReviewLessons(selected.sections.get("教訓")?.body ?? "");
    setReviewNextStep(selected.sections.get("下一步")?.body ?? "");
    setReopenDate("");
    setReopenReason("");
    setCancelReason("");
    clearDraft();
  }, [selected?.parseKey, selected?.rawText, conflict, shouldReset]);

  const blocked = readOnly || Boolean(selected?.hasBlockingError) || conflict;
  // State actions rewrite the saved block, so unsaved main edits must win first.
  const actionsBlocked = blocked || mainDirty;

  return (
    <section className="je-section" aria-label="決策">
      <div className="je-toolbar-row">
        <div className="je-actions">
          {showBack && (
            <button type="button" className="je-btn je-btn-ghost" onClick={onBack}>
              ← 返回
            </button>
          )}
          <h2 className="je-subtitle">決策紀錄（{filtered.length}/{decisions.length}）</h2>
        </div>
        <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => setCreating((v) => !v)}>
          + 新增決策
        </button>
      </div>

      {creating && (
        <div className="je-panel je-form">
          <div className="je-form-grid">
            <label>
              標題
              <input className="je-input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="例：要不要採用批次處理？" />
            </label>
            <label>
              回顧日
              <input type="date" className="je-input" value={newReviewDate} onChange={(e) => setNewReviewDate(e.target.value)} />
            </label>
            <label>
              標籤（空白分隔）
              <input className="je-input" value={newTags} onChange={(e) => setNewTags(e.target.value)} placeholder="workflow planning" />
            </label>
          </div>
          <div className="je-actions">
            <button
              type="button"
              className="je-btn je-btn-primary"
              disabled={!newTitle.trim() || readOnly}
              onClick={() => {
                onCreate(newTitle, newReviewDate, newTags.split(/\s+/).filter(Boolean));
                setNewTitle("");
                setNewReviewDate("");
                setNewTags("");
                setCreating(false);
              }}
            >
              建立草稿
            </button>
            <button type="button" className="je-btn je-btn-ghost" onClick={() => setCreating(false)}>取消</button>
          </div>
        </div>
      )}

      <FilterBar
        filters={filters}
        onChange={onFiltersChange}
        allTags={allTags}
        statuses={["draft", "pending", "reviewed", "cancelled"]}
        showConfidence
      />

      <div className="je-split">
        <div className="je-panel je-list-pane">
          {decisions.length === 0 ? (
            <p className="je-empty">尚無資料。點選「+ 新增決策」建立第一筆。</p>
          ) : filtered.length === 0 ? (
            <p className="je-empty">無符合結果{hasActiveFilters(filters) ? "，請調整或清除篩選條件" : ""}。</p>
          ) : (
            <ul className="je-list">
              {filtered.map((rec) => (
                <li key={rec.parseKey} className={`je-list-item ${selectedId === rec.id ? "selected" : ""}`}>
                  <button type="button" className="je-list-select" onClick={() => onSelect(rec.id)}>
                    <div className="je-list-main">
                      <strong>{rec.title}</strong>
                      {rec.hasBlockingError && <span className="je-badge je-badge-overdue">錯誤</span>}
                      {rec.unverifiedHistory && <span className="je-badge je-badge-today">未驗證歷史</span>}
                      {rec.archivedDate && <span className="je-badge">已封存</span>}
                    </div>
                    <div className="je-muted">
                      {rec.id || "(無 ID)"} · {STATUS_LABELS[rec.status] ?? rec.status}
                      {rec.reviewDate ? ` · 回顧 ${rec.reviewDate}` : ""}
                      {rec.prediction?.confidence !== undefined ? ` · 信心 ${rec.prediction.confidence}%` : ""}
                      {rec.outcome ? ` · 結果 ${OUTCOME_LABELS[rec.outcome]}` : ""}
                      {rec.predictionResult ? ` · 預測 ${PREDICTION_LABELS[rec.predictionResult]}` : ""}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="je-panel je-detail-pane">
          {!selected ? (
            <p className="je-empty">從左側選擇一筆決策以檢視或編輯。</p>
          ) : (
            <div className="je-detail">
              <div className="je-panel-head">
                <div>
                  <span className="je-badge">{STATUS_LABELS[selected.status] ?? selected.status}</span>{" "}
                  <span className="je-muted">{selected.id}</span>
                </div>
                <div className="je-actions">
                  <button type="button" className="je-btn je-btn-ghost" onClick={() => setPreviewMode((v) => !v)}>
                    {previewMode ? "編輯表單" : "安全預覽"}
                  </button>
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

              {selected.hasBlockingError && (
                <div className="je-banner je-banner-error">
                  此紀錄包含阻斷性格式錯誤，已停用結構化編輯，請跳至原文修復。
                </div>
              )}

              {conflict && <RecordDraftConflictBanner onReload={clearDraft} />}
              {!blocked && mainDirty && <RecordDraftPendingMainBanner />}

              {previewMode ? (
                <div className="je-preview-stack">
                  <h3>{selected.title}</h3>
                  {Array.from(selected.sections.entries()).map(([k, v]) => (
                    k === "回顧歷史" ? null : (
                      <div key={k}>
                        <h4>{k}</h4>
                        <SafeMarkdownPreview text={v.body} />
                      </div>
                    )
                  ))}
                </div>
              ) : (
                <div className="je-form" {...formProps}>
                  <div className="je-form-grid">
                    <label>
                      標題
                      <input className="je-input" disabled={blocked} value={title} onChange={(e) => { setTitle(e.target.value); }} />
                    </label>
                    <label>
                      回顧日
                      <input type="date" className="je-input" disabled={blocked} value={reviewDate} onChange={(e) => { setReviewDate(e.target.value); }} />
                    </label>
                    <label>
                      標籤
                      <input className="je-input" disabled={blocked} value={tagsText} onChange={(e) => { setTagsText(e.target.value); }} />
                    </label>
                  </div>
                  <label>背景<textarea className="je-textarea" disabled={blocked} value={background} onChange={(e) => { setBackground(e.target.value); }} /></label>
                  <label>候選方案<textarea className="je-textarea" disabled={blocked} value={options} onChange={(e) => { setOptions(e.target.value); }} /></label>
                  <label>選擇（提交必填）<textarea className="je-textarea" disabled={blocked} value={choice} onChange={(e) => { setChoice(e.target.value); }} /></label>
                  <label>理由（提交必填）<textarea className="je-textarea" disabled={blocked} value={rationale} onChange={(e) => { setRationale(e.target.value); }} /></label>
                  <label>預期結果（提交必填）<textarea className="je-textarea" disabled={blocked} value={expected} onChange={(e) => { setExpected(e.target.value); }} /></label>
                  <label>失效條件<textarea className="je-textarea" disabled={blocked} value={invalidation} onChange={(e) => { setInvalidation(e.target.value); }} /></label>

                  <div className="je-subpanel">
                    <label className="je-checkbox">
                      <input type="checkbox" disabled={blocked} checked={predEnabled} onChange={(e) => { setPredEnabled(e.target.checked); }} />
                      包含二元預測（提交時凍結快照）
                    </label>
                    {predEnabled && (
                      <div className="je-form-grid">
                        <label>
                          成立機率（0–100 整數）
                          <input type="number" min={0} max={100} className="je-input" disabled={blocked} value={predConfidence} onChange={(e) => { setPredConfidence(e.target.value); }} />
                        </label>
                        <label>
                          截止日
                          <input type="date" className="je-input" disabled={blocked} value={predDeadline} onChange={(e) => { setPredDeadline(e.target.value); }} />
                        </label>
                        <label className="je-span-all">
                          命題
                          <input className="je-input" disabled={blocked} value={predProp} onChange={(e) => { setPredProp(e.target.value); }} />
                        </label>
                        <label className="je-span-all">
                          判定標準
                          <input className="je-input" disabled={blocked} value={predCriteria} onChange={(e) => { setPredCriteria(e.target.value); }} />
                        </label>
                      </div>
                    )}
                  </div>

                  <div className="je-actions">
                    <button
                      type="button"
                      className="je-btn je-btn-primary"
                      disabled={blocked}
                      onClick={() => {
                        const newText = onSaveEdit(selected.id, {
                          title,
                          reviewDate,
                          tags: tagsText.split(/\s+/).filter(Boolean),
                          sections: {
                            背景: background,
                            候選方案: options,
                            選擇: choice,
                            理由: rationale,
                            預期結果: expected,
                            失效條件: invalidation,
                          },
                          prediction: predEnabled
                            ? {
                                confidence: /^\d+$/.test(predConfidence.trim()) ? Number(predConfidence.trim()) : undefined,
                                deadline: predDeadline || undefined,
                                proposition: predProp,
                                criteria: predCriteria,
                                bodyText: `${predProp}\n${predCriteria}`,
                              }
                            : null,
                        });
                        if (newText !== null) commitSaved(newText);
                      }}
                    >
                      儲存欄位變更
                    </button>
                    {selected.status === "draft" && (
                      <button
                        type="button"
                        className="je-btn"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onSubmit(selected.id);
                          if (newText !== null) commitAction(newText, []);
                        }}
                      >
                        提交決策（凍結快照）
                      </button>
                    )}
                  </div>

                  {selected.status === "pending" && (
                    <div className="je-subpanel">
                      <h4 className="je-subtitle">完成回顧</h4>
                      <label>實際結果（必填）<textarea name="reviewActual" className="je-textarea" disabled={blocked} value={reviewActual} onChange={(e) => setReviewActual(e.target.value)} /></label>
                      <div className="je-form-grid">
                        <label>
                          決策結果 (outcome)
                          <select name="reviewOutcome" className="je-select" disabled={blocked} value={reviewOutcome} onChange={(e) => setReviewOutcome(e.target.value as DecisionOutcome)}>
                            <option value="success">success（成功）</option>
                            <option value="partial">partial（部分達成）</option>
                            <option value="failure">failure（失敗）</option>
                            <option value="unknown">unknown（無法判定）</option>
                          </select>
                        </label>
                        <label>
                          預測結果 (predictionResult)
                          <select name="reviewPredResult" className="je-select" disabled={blocked} value={reviewPredResult} onChange={(e) => setReviewPredResult(e.target.value as PredictionResult)}>
                            <option value="unresolved">unresolved（未判定）</option>
                            <option value="true">true（成立）</option>
                            <option value="false">false（不成立）</option>
                          </select>
                        </label>
                      </div>
                      <label>證據<textarea name="reviewEvidence" className="je-textarea" disabled={blocked} value={reviewEvidence} onChange={(e) => setReviewEvidence(e.target.value)} /></label>
                      <label>教訓<textarea name="reviewLessons" className="je-textarea" disabled={blocked} value={reviewLessons} onChange={(e) => setReviewLessons(e.target.value)} /></label>
                      <label>下一步<textarea name="reviewNextStep" className="je-textarea" disabled={blocked} value={reviewNextStep} onChange={(e) => setReviewNextStep(e.target.value)} /></label>
                      <button
                        type="button"
                        className="je-btn je-btn-primary"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onCompleteReview(selected.id, {
                            actualResult: reviewActual,
                            outcome: reviewOutcome,
                            predictionResult: predEnabled || selected.prediction ? reviewPredResult : undefined,
                            evidence: reviewEvidence,
                            lessons: reviewLessons,
                            nextStep: reviewNextStep,
                          });
                          if (newText !== null) {
                            commitAction(newText, [
                              "reviewActual",
                              "reviewOutcome",
                              "reviewPredResult",
                              "reviewEvidence",
                              "reviewLessons",
                              "reviewNextStep",
                            ]);
                          }
                        }}
                      >
                        完成回顧
                      </button>
                    </div>
                  )}

                  {selected.status === "reviewed" && (
                    <div className="je-subpanel">
                      <h4 className="je-subtitle">重開決策（保留首次預測）</h4>
                      <div className="je-form-grid">
                        <label>
                          新回顧日
                          <input type="date" name="reopenDate" className="je-input" disabled={blocked} value={reopenDate} onChange={(e) => setReopenDate(e.target.value)} />
                        </label>
                        <label>
                          重開原因
                          <input name="reopenReason" className="je-input" disabled={blocked} value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} />
                        </label>
                      </div>
                      <button
                        type="button"
                        className="je-btn"
                        disabled={actionsBlocked}
                        onClick={() => {
                          const newText = onReopen(selected.id, reopenDate, reopenReason);
                          if (newText !== null) commitAction(newText, ["reopenDate", "reopenReason"]);
                        }}
                      >
                        重開至待驗證
                      </button>
                    </div>
                  )}

                  {(selected.status === "draft" || selected.status === "pending") && (
                    <div className="je-subpanel">
                      <h4 className="je-subtitle">取消決策</h4>
                      <div className="je-inline-form">
                        <input name="cancelReason" className="je-input" placeholder="取消理由（選填）" disabled={blocked} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                        <button
                          type="button"
                          className="je-btn je-btn-danger"
                          disabled={actionsBlocked}
                          onClick={() => {
                            const newText = onCancel(selected.id, cancelReason);
                            if (newText !== null) commitAction(newText, ["cancelReason"]);
                          }}
                        >
                          取消決策
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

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
