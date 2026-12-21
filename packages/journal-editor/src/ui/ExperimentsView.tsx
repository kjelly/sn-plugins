import React, { useEffect, useState } from "react";
import type { ExperimentConclusion, JournalRecord } from "../model/types.ts";
import { getLocalToday } from "../model/dates.ts";
import { HistoryTimeline } from "./DecisionsView.tsx";
import {
  CONCLUSION_LABELS,
  FilterBar,
  hasActiveFilters,
  matchesFilters,
  STATUS_LABELS,
  type FilterState,
} from "./filterHelpers.tsx";
import {
  RecordDraftConflictBanner,
  RecordDraftPendingMainBanner,
  useRecordFormDraft,
} from "./recordFormDraft.tsx";

export function ExperimentsView({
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
  onStart,
  onPause,
  onResume,
  onStageReview,
  onAddObservation,
  onCorrectObservation,
  onComplete,
  onAbandon,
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
  onCreate: (title: string, startDate: string, reviewDate: string, tags: string[]) => void;
  onSaveEdit: (recordId: string, patch: {
    title: string;
    startDate: string;
    endDate: string;
    reviewDate: string;
    tags: string[];
    sections: Record<string, string>;
  }) => string | null;
  onStart: (recordId: string) => string | null;
  onPause: (recordId: string, reason: string) => string | null;
  onResume: (recordId: string, nextReviewDate: string, reason: string) => string | null;
  onStageReview: (recordId: string, progressNote: string, nextReviewDate: string) => string | null;
  onAddObservation: (recordId: string, input: { observedAt: string; group: string; metric: string; value?: number; unit: string; note: string }) => string | null;
  onCorrectObservation: (recordId: string, input: { obsId: string; newValue?: number; reason: string }) => string | null;
  onComplete: (recordId: string, input: { endDate: string; conclusion: ExperimentConclusion; conclusionText: string; nextStep: string }) => string | null;
  onAbandon: (recordId: string, reason: string) => string | null;
  onArchive: (recordId: string) => string | null;
  onRestore: (recordId: string) => string | null;
  onJumpToSource: (line: number) => void;
  onPreviewBlock: (record: JournalRecord) => void;
  onExtractKnowledge: (record: JournalRecord) => void;
  onBack: () => void;
  showBack: boolean;
}) {
  const experiments = records.filter((r) => r.type === "experiment");
  const filtered = experiments.filter((r) => matchesFilters(r, filters));
  const selected = selectedId ? experiments.find((r) => r.id === selectedId) : undefined;

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newStart, setNewStart] = useState(getLocalToday());
  const [newReview, setNewReview] = useState("");
  const [newTags, setNewTags] = useState("");

  const [title, setTitle] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [controlled, setControlled] = useState("");
  const [independent, setIndependent] = useState("");
  const [baseline, setBaseline] = useState("");
  const [metricsText, setMetricsText] = useState("");
  const [successCriteria, setSuccessCriteria] = useState("");
  const [conclusionText, setConclusionText] = useState("");
  const [nextStep, setNextStep] = useState("");

  // Observation form
  const [obsDate, setObsDate] = useState(getLocalToday());
  const [obsGroup, setObsGroup] = useState("");
  const [obsMetric, setObsMetric] = useState("");
  const [obsValue, setObsValue] = useState("");
  const [obsUnit, setObsUnit] = useState("");
  const [obsNote, setObsNote] = useState("");
  const [correctingObsId, setCorrectingObsId] = useState<string | null>(null);
  const [correctVal, setCorrectVal] = useState("");
  const [correctReason, setCorrectReason] = useState("");

  // Lifecycle controls
  const [stageNote, setStageNote] = useState("");
  const [stageNextDate, setStageNextDate] = useState("");
  const [pauseReason, setPauseReason] = useState("");
  const [resumeDate, setResumeDate] = useState("");
  const [completeEndDate, setCompleteEndDate] = useState(getLocalToday());
  const [completeConclusion, setCompleteConclusion] = useState<ExperimentConclusion>("supported");
  const [completeText, setCompleteText] = useState("");
  const [abandonReason, setAbandonReason] = useState("");
  const { conflict, shouldReset, clearDraft, commitSaved, commitAction, mainDirty, formProps } =
    useRecordFormDraft(selected, onDirtyChange);

  useEffect(() => {
    if (!selected) {
      clearDraft();
      return;
    }
    if (conflict || !shouldReset) return;
    setTitle(selected.title);
    setStartDate(selected.startDate ?? "");
    setEndDate(selected.endDate ?? "");
    setReviewDate(selected.reviewDate ?? "");
    setTagsText(selected.tags.join(" "));
    setHypothesis(selected.sections.get("假設")?.body ?? "");
    setControlled(selected.sections.get("控制變因")?.body ?? "");
    setIndependent(selected.sections.get("自變因")?.body ?? "");
    setBaseline(selected.sections.get("基準")?.body ?? "");
    setMetricsText(selected.sections.get("指標")?.body ?? "");
    setSuccessCriteria(selected.sections.get("成功條件")?.body ?? "");
    setConclusionText(selected.sections.get("結論")?.body ?? "");
    setNextStep(selected.sections.get("下一步")?.body ?? "");
    setCompleteEndDate(selected.endDate ?? getLocalToday());
    setCompleteConclusion(selected.conclusion ?? "supported");
    setCompleteText(selected.sections.get("結論")?.body ?? "");
    clearDraft();
  }, [selected?.parseKey, selected?.rawText, conflict, shouldReset]);

  const blocked = readOnly || Boolean(selected?.hasBlockingError) || conflict;
  // State actions rewrite the saved block, so unsaved main edits must win first.
  const actionsBlocked = blocked || mainDirty;
  const sortedObservations = selected
    ? selected.observations.slice().sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id))
    : [];

  return (
    <section className="je-section" aria-label="實驗">
      <div className="je-toolbar-row">
        <div className="je-actions">
          {showBack && (
            <button type="button" className="je-btn je-btn-ghost" onClick={onBack}>← 返回</button>
          )}
          <h2 className="je-subtitle">實驗紀錄（{filtered.length}/{experiments.length}）</h2>
        </div>
        <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => setCreating((v) => !v)}>
          + 新增實驗
        </button>
      </div>

      {creating && (
        <div className="je-panel je-form">
          <div className="je-form-grid">
            <label>標題<input className="je-input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="例：比較兩種整理流程" /></label>
            <label>開始日<input type="date" className="je-input" value={newStart} onChange={(e) => setNewStart(e.target.value)} /></label>
            <label>回顧日<input type="date" className="je-input" value={newReview} onChange={(e) => setNewReview(e.target.value)} /></label>
            <label>標籤<input className="je-input" value={newTags} onChange={(e) => setNewTags(e.target.value)} /></label>
          </div>
          <div className="je-actions">
            <button
              type="button"
              className="je-btn je-btn-primary"
              disabled={!newTitle.trim() || readOnly}
              onClick={() => {
                onCreate(newTitle, newStart, newReview, newTags.split(/\s+/).filter(Boolean));
                setNewTitle("");
                setNewReview("");
                setNewTags("");
                setCreating(false);
              }}
            >
              建立規劃中實驗
            </button>
            <button type="button" className="je-btn je-btn-ghost" onClick={() => setCreating(false)}>取消</button>
          </div>
        </div>
      )}

      <FilterBar
        filters={filters}
        onChange={onFiltersChange}
        allTags={allTags}
        statuses={["planned", "running", "paused", "completed", "abandoned"]}
      />

      <div className="je-split">
        <div className="je-panel je-list-pane">
          {experiments.length === 0 ? (
            <p className="je-empty">尚無資料。點選「+ 新增實驗」建立第一筆。</p>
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
                      {rec.archivedDate && <span className="je-badge">已封存</span>}
                    </div>
                    <div className="je-muted">
                      {rec.id || "(無 ID)"} · {STATUS_LABELS[rec.status] ?? rec.status}
                      {rec.reviewDate ? ` · 回顧 ${rec.reviewDate}` : ""}
                      {` · ${rec.observations.length} 筆觀察`}
                      {rec.conclusion ? ` · ${CONCLUSION_LABELS[rec.conclusion]}` : ""}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="je-panel je-detail-pane">
          {!selected ? (
            <p className="je-empty">從左側選擇一筆實驗以檢視或編輯。</p>
          ) : (
            <div className="je-detail" {...formProps}>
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

              {selected.hasBlockingError && (
                <div className="je-banner je-banner-error">
                  此紀錄包含阻斷性格式錯誤，已停用結構化編輯，請跳至原文修復。
                </div>
              )}

              {conflict && <RecordDraftConflictBanner onReload={clearDraft} />}
              {!blocked && mainDirty && <RecordDraftPendingMainBanner />}

              <div className="je-form">
                <div className="je-form-grid">
                  <label>標題<input className="je-input" disabled={blocked} value={title} onChange={(e) => { setTitle(e.target.value); }} /></label>
                  <label>開始日<input type="date" className="je-input" disabled={blocked} value={startDate} onChange={(e) => { setStartDate(e.target.value); }} /></label>
                  <label>結束日<input type="date" className="je-input" disabled={blocked} value={endDate} onChange={(e) => { setEndDate(e.target.value); }} /></label>
                  <label>回顧日<input type="date" className="je-input" disabled={blocked} value={reviewDate} onChange={(e) => { setReviewDate(e.target.value); }} /></label>
                  <label className="je-span-all">標籤<input className="je-input" disabled={blocked} value={tagsText} onChange={(e) => { setTagsText(e.target.value); }} /></label>
                </div>
                <label>假設（開始必填）<textarea className="je-textarea" disabled={blocked} value={hypothesis} onChange={(e) => { setHypothesis(e.target.value); }} /></label>
                <label>控制變因<textarea className="je-textarea" disabled={blocked} value={controlled} onChange={(e) => { setControlled(e.target.value); }} /></label>
                <label>自變因<textarea className="je-textarea" disabled={blocked} value={independent} onChange={(e) => { setIndependent(e.target.value); }} /></label>
                <label>基準（例：- @metric(duration) @value(20) @unit(min)）<textarea className="je-textarea" disabled={blocked} value={baseline} onChange={(e) => { setBaseline(e.target.value); }} /></label>
                <label>指標定義（例：- @metric(duration) @unit(min) @direction(down)）<textarea className="je-textarea" disabled={blocked} value={metricsText} onChange={(e) => { setMetricsText(e.target.value); }} /></label>
                <label>成功條件（開始必填）<textarea className="je-textarea" disabled={blocked} value={successCriteria} onChange={(e) => { setSuccessCriteria(e.target.value); }} /></label>
                <label>下一步<textarea className="je-textarea" disabled={blocked} value={nextStep} onChange={(e) => { setNextStep(e.target.value); }} /></label>

                <div className="je-actions">
                  <button
                    type="button"
                    className="je-btn je-btn-primary"
                    disabled={blocked}
                    onClick={() => {
                      const newText = onSaveEdit(selected.id, {
                        title,
                        startDate,
                        endDate,
                        reviewDate,
                        tags: tagsText.split(/\s+/).filter(Boolean),
                        sections: {
                          假設: hypothesis,
                          控制變因: controlled,
                          自變因: independent,
                          基準: baseline,
                          指標: metricsText,
                          成功條件: successCriteria,
                          結論: conclusionText,
                          下一步: nextStep,
                        },
                      });
                      if (newText !== null) commitSaved(newText);
                    }}
                  >
                    儲存設計欄位
                  </button>
                  {selected.status === "planned" && (
                    <button
                      type="button"
                      className="je-btn"
                      disabled={actionsBlocked}
                      onClick={() => {
                        const newText = onStart(selected.id);
                        if (newText !== null) commitAction(newText, []);
                      }}
                    >
                      開始實驗（凍結設計）
                    </button>
                  )}
                </div>
              </div>

              <div className="je-subpanel">
                <h4 className="je-subtitle">觀察紀錄（{sortedObservations.length}）</h4>
                {sortedObservations.length === 0 ? (
                  <p className="je-empty">尚無觀察紀錄。</p>
                ) : (
                  <div className="je-table-wrap">
                    <table className="je-table">
                      <thead>
                        <tr>
                          <th>日期</th>
                          <th>ID</th>
                          <th>組別</th>
                          <th>指標</th>
                          <th>數值</th>
                          <th>備註</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortedObservations.map((obs) => (
                          <tr key={obs.id}>
                            <td>{obs.observedAt}</td>
                            <td className="je-muted">{obs.id}</td>
                            <td>{obs.group ?? "—"}</td>
                            <td>{obs.metric ?? "—"}</td>
                            <td>{obs.value !== undefined ? `${obs.value} ${obs.unit ?? ""}`.trim() : "（無數值）"}</td>
                            <td>{obs.note}</td>
                            <td>
                              <button
                                type="button"
                                className="je-btn je-btn-ghost"
                                disabled={blocked}
                                onClick={() => {
                                  setCorrectingObsId(obs.id);
                                  setCorrectVal(obs.value !== undefined ? String(obs.value) : "");
                                  setCorrectReason("");
                                }}
                              >
                                更正
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {correctingObsId && (
                  <div className="je-inline-form">
                    <span>更正 {correctingObsId}：</span>
                    <input name="correctVal" className="je-input je-input-num" placeholder="新數值" disabled={blocked} value={correctVal} onChange={(e) => setCorrectVal(e.target.value)} />
                    <input name="correctReason" className="je-input" placeholder="更正理由（必填）" disabled={blocked} value={correctReason} onChange={(e) => setCorrectReason(e.target.value)} />
                    <button
                      type="button"
                      className="je-btn je-btn-primary"
                      disabled={actionsBlocked || !correctReason.trim()}
                      onClick={() => {
                        const parsedNum = correctVal.trim() === "" ? undefined : Number(correctVal);
                        const newText = onCorrectObservation(selected.id, { obsId: correctingObsId, newValue: parsedNum, reason: correctReason });
                        if (newText !== null) {
                          setCorrectingObsId(null);
                          commitAction(newText, ["correctVal", "correctReason"]);
                        }
                      }}
                    >
                      確認更正
                    </button>
                    <button type="button" className="je-btn je-btn-ghost" onClick={() => setCorrectingObsId(null)}>取消</button>
                  </div>
                )}

                <div className="je-form-grid je-obs-add">
                  <label>日期（可補登）<input type="date" name="obsDate" className="je-input" disabled={blocked} value={obsDate} onChange={(e) => setObsDate(e.target.value)} /></label>
                  <label>組別<input name="obsGroup" className="je-input" disabled={blocked} value={obsGroup} onChange={(e) => setObsGroup(e.target.value)} placeholder="A / B" /></label>
                  <label>指標代碼<input name="obsMetric" className="je-input" disabled={blocked} value={obsMetric} onChange={(e) => setObsMetric(e.target.value)} placeholder="duration" /></label>
                  <label>數值（選填）<input type="text" name="obsValue" className="je-input" disabled={blocked} value={obsValue} onChange={(e) => setObsValue(e.target.value)} placeholder="17" /></label>
                  <label>單位<input name="obsUnit" className="je-input" disabled={blocked} value={obsUnit} onChange={(e) => setObsUnit(e.target.value)} placeholder="min" /></label>
                  <label>備註<input name="obsNote" className="je-input" disabled={blocked} value={obsNote} onChange={(e) => setObsNote(e.target.value)} placeholder="純文字說明" /></label>
                </div>
                <button
                  type="button"
                  className="je-btn"
                  disabled={actionsBlocked}
                  onClick={() => {
                    const num = obsValue.trim() === "" ? undefined : Number(obsValue.trim());
                    const newText = onAddObservation(selected.id, {
                      observedAt: obsDate,
                      group: obsGroup,
                      metric: obsMetric,
                      value: num,
                      unit: obsUnit,
                      note: obsNote,
                    });
                    if (newText !== null) {
                      setObsValue("");
                      setObsNote("");
                      commitAction(newText, ["obsDate", "obsGroup", "obsMetric", "obsValue", "obsUnit", "obsNote"]);
                    }
                  }}
                >
                  + 新增觀察
                </button>
              </div>

              {(selected.status === "running" || selected.status === "paused") && (
                <div className="je-subpanel">
                  <h4 className="je-subtitle">階段回顧（不結束實驗）</h4>
                  <div className="je-form-grid">
                    <label>進度說明<input name="stageNote" className="je-input" disabled={blocked} value={stageNote} onChange={(e) => setStageNote(e.target.value)} /></label>
                    <label>下次檢視日<input type="date" name="stageNextDate" className="je-input" disabled={blocked} value={stageNextDate} onChange={(e) => setStageNextDate(e.target.value)} /></label>
                  </div>
                  <button
                    type="button"
                    className="je-btn"
                    disabled={actionsBlocked}
                    onClick={() => {
                      const newText = onStageReview(selected.id, stageNote, stageNextDate);
                      if (newText !== null) {
                        setStageNote("");
                        setStageNextDate("");
                        commitAction(newText, ["stageNote", "stageNextDate"]);
                      }
                    }}
                  >
                    記錄階段回顧
                  </button>
                </div>
              )}

              {selected.status === "running" && (
                <div className="je-subpanel">
                  <h4 className="je-subtitle">暫停或結案</h4>
                  <div className="je-inline-form">
                    <input name="pauseReason" className="je-input" placeholder="暫停理由（選填）" disabled={blocked} value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} />
                    <button
                      type="button"
                      className="je-btn"
                      disabled={actionsBlocked}
                      onClick={() => {
                        const newText = onPause(selected.id, pauseReason);
                        if (newText !== null) commitAction(newText, ["pauseReason"]);
                      }}
                    >
                      暫停實驗
                    </button>
                  </div>
                  <div className="je-form-grid">
                    <label>結束日<input type="date" name="completeEndDate" className="je-input" disabled={blocked} value={completeEndDate} onChange={(e) => setCompleteEndDate(e.target.value)} /></label>
                    <label>
                      結論分類
                      <select name="completeConclusion" className="je-select" disabled={blocked} value={completeConclusion} onChange={(e) => setCompleteConclusion(e.target.value as ExperimentConclusion)}>
                        <option value="supported">supported（支持假設）</option>
                        <option value="refuted">refuted（反駁假設）</option>
                        <option value="inconclusive">inconclusive（資料不足）</option>
                      </select>
                    </label>
                    <label className="je-span-all">結論說明<textarea name="completeText" className="je-textarea" disabled={blocked} value={completeText} onChange={(e) => setCompleteText(e.target.value)} /></label>
                  </div>
                  <button
                    type="button"
                    className="je-btn je-btn-primary"
                    disabled={actionsBlocked}
                    onClick={() => {
                      const newText = onComplete(selected.id, { endDate: completeEndDate, conclusion: completeConclusion, conclusionText: completeText, nextStep });
                      if (newText !== null) {
                        commitAction(newText, ["completeEndDate", "completeConclusion", "completeText"]);
                      }
                    }}
                  >
                    結案實驗
                  </button>
                </div>
              )}

              {selected.status === "paused" && (
                <div className="je-subpanel">
                  <h4 className="je-subtitle">恢復實驗</h4>
                  <div className="je-inline-form">
                    <input type="date" name="resumeDate" className="je-input" disabled={blocked} value={resumeDate} onChange={(e) => setResumeDate(e.target.value)} />
                    <button
                      type="button"
                      className="je-btn je-btn-primary"
                      disabled={actionsBlocked}
                      onClick={() => {
                        const newText = onResume(selected.id, resumeDate, "");
                        if (newText !== null) commitAction(newText, ["resumeDate"]);
                      }}
                    >
                      恢復實驗
                    </button>
                  </div>
                </div>
              )}

              {selected.status !== "completed" && selected.status !== "abandoned" && (
                <div className="je-subpanel">
                  <h4 className="je-subtitle">中止實驗</h4>
                  <div className="je-inline-form">
                    <input name="abandonReason" className="je-input" placeholder="中止理由（必填）" disabled={blocked} value={abandonReason} onChange={(e) => setAbandonReason(e.target.value)} />
                    <button
                      type="button"
                      className="je-btn je-btn-danger"
                      disabled={actionsBlocked}
                      onClick={() => {
                        const newText = onAbandon(selected.id, abandonReason);
                        if (newText !== null) commitAction(newText, ["abandonReason"]);
                      }}
                    >
                      中止
                    </button>
                  </div>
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
