import React, { useState } from "react";
import type { JournalRecord } from "../model/types.ts";
import type { QueueItem, ReviewQueueResult } from "../scheduler/reviewQueue.ts";
import { RECORD_TYPE_LABELS, STATUS_LABELS } from "./filterHelpers.tsx";

export function QueueView({
  queue,
  focus,
  onChangeFocus,
  readOnly,
  onOpenRecord,
  onJumpToSource,
  onSnooze,
  onReschedule,
  onCompleteReview,
  onSkipReview,
}: {
  queue: ReviewQueueResult;
  focus: "all" | "overdue" | "today" | "upcoming";
  onChangeFocus: (f: "all" | "overdue" | "today" | "upcoming") => void;
  readOnly: boolean;
  onOpenRecord: (record: JournalRecord) => void;
  onJumpToSource: (line: number) => void;
  onSnooze: (record: JournalRecord, daysOrDate: number | string) => void;
  onReschedule: (record: JournalRecord, newDate: string) => void;
  onCompleteReview: (record: JournalRecord) => void;
  onSkipReview: (record: JournalRecord) => void;
}) {
  const [customDateFor, setCustomDateFor] = useState<string | null>(null);
  const [customDateMode, setCustomDateMode] = useState<"snooze" | "reschedule">("snooze");
  const [customDateValue, setCustomDateValue] = useState("");

  const renderGroup = (title: string, items: QueueItem[], bucket: "overdue" | "today" | "upcoming") => (
    <div className="je-panel" key={bucket}>
      <h3 className="je-subtitle">{title}（{items.length}）</h3>
      {items.length === 0 ? (
        <p className="je-empty">無符合項目</p>
      ) : (
        <ul className="je-list">
          {items.map((item) => {
            const rec = item.record;
            const isRecurringReview = rec.type === "review" && Boolean(rec.interval);
            const showCustom = customDateFor === rec.parseKey;
            return (
              <li key={rec.parseKey} className={`je-list-item je-list-item-col je-bucket-${bucket}`}>
                <div className="je-list-top">
                  <div className="je-list-main">
                    <span className="je-badge">{RECORD_TYPE_LABELS[rec.type]}</span>
                    <button type="button" className="je-link-btn" onClick={() => onOpenRecord(rec)}>
                      {rec.title}
                    </button>
                    <span className="je-muted">{rec.id} · {STATUS_LABELS[rec.status] ?? rec.status}</span>
                    {rec.interval && <span className="je-badge">週期 {rec.interval}</span>}
                  </div>
                  <div className="je-list-meta">
                    <strong>{item.effectiveDate}</strong>
                    {item.snoozed && <span className="je-muted">原定 {item.reviewDate}</span>}
                  </div>
                </div>
                <div className="je-actions je-actions-wrap">
                  <button type="button" className="je-btn je-btn-primary" onClick={() => onOpenRecord(rec)}>
                    立即回顧
                  </button>
                  <button type="button" className="je-btn" disabled={readOnly} onClick={() => onSnooze(rec, 1)}>
                    延後 1 天
                  </button>
                  <button type="button" className="je-btn" disabled={readOnly} onClick={() => onSnooze(rec, 3)}>
                    +3 天
                  </button>
                  <button type="button" className="je-btn" disabled={readOnly} onClick={() => onSnooze(rec, 7)}>
                    +7 天
                  </button>
                  <button
                    type="button"
                    className="je-btn"
                    disabled={readOnly}
                    onClick={() => {
                      setCustomDateFor(rec.parseKey);
                      setCustomDateMode("snooze");
                      setCustomDateValue(item.effectiveDate);
                    }}
                  >
                    自訂延後
                  </button>
                  <button
                    type="button"
                    className="je-btn"
                    disabled={readOnly}
                    onClick={() => {
                      setCustomDateFor(rec.parseKey);
                      setCustomDateMode("reschedule");
                      setCustomDateValue(item.reviewDate);
                    }}
                  >
                    改期
                  </button>
                  {rec.type === "review" && (
                    <button type="button" className="je-btn" disabled={readOnly} onClick={() => onCompleteReview(rec)}>
                      完成
                    </button>
                  )}
                  {isRecurringReview && (
                    <button type="button" className="je-btn" disabled={readOnly} onClick={() => onSkipReview(rec)}>
                      跳過本期
                    </button>
                  )}
                  <button type="button" className="je-btn je-btn-ghost" onClick={() => onJumpToSource(rec.headingLine)}>
                    跳至原文 L{rec.headingLine}
                  </button>
                </div>
                {showCustom && (
                  <div className="je-inline-form">
                    <label className="je-muted">
                      {customDateMode === "snooze" ? "延後至（須晚於今天及原日期）：" : "改期至（清除延後）："}
                    </label>
                    <input
                      type="date"
                      className="je-input"
                      value={customDateValue}
                      onChange={(e) => setCustomDateValue(e.target.value)}
                    />
                    <button
                      type="button"
                      className="je-btn je-btn-primary"
                      disabled={readOnly || !customDateValue}
                      onClick={() => {
                        if (customDateMode === "snooze") onSnooze(rec, customDateValue);
                        else onReschedule(rec, customDateValue);
                        setCustomDateFor(null);
                      }}
                    >
                      確認
                    </button>
                    <button type="button" className="je-btn je-btn-ghost" onClick={() => setCustomDateFor(null)}>
                      取消
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <section className="je-section" aria-label="回顧佇列">
      <div className="je-toolbar-row">
        <div className="je-segmented" role="tablist" aria-label="佇列篩選">
          {([
            ["all", `全部 (${queue.overdue.length + queue.todayItems.length + queue.upcoming.length})`],
            ["overdue", `逾期 (${queue.overdue.length})`],
            ["today", `今天 (${queue.todayItems.length})`],
            ["upcoming", `未來 (${queue.upcoming.length})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={focus === key}
              className={`je-seg-btn ${focus === key ? "active" : ""}`}
              onClick={() => onChangeFocus(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="je-muted">當地基準日：{queue.today}</span>
      </div>

      {(focus === "all" || focus === "overdue") && renderGroup("逾期", queue.overdue, "overdue")}
      {(focus === "all" || focus === "today") && renderGroup("今天", queue.todayItems, "today")}
      {(focus === "all" || focus === "upcoming") && renderGroup("未來", queue.upcoming, "upcoming")}

      {queue.unscheduled.length > 0 && (
        <div className="je-panel">
          <h3 className="je-subtitle">未排程（{queue.unscheduled.length}）</h3>
          <ul className="je-list">
            {queue.unscheduled.map((rec) => (
              <li key={rec.parseKey} className="je-list-item">
                <div className="je-list-main">
                  <span className="je-badge">{RECORD_TYPE_LABELS[rec.type]}</span>
                  <button type="button" className="je-link-btn" onClick={() => onOpenRecord(rec)}>
                    {rec.title}
                  </button>
                  <span className="je-muted">{rec.id}</span>
                </div>
                <button type="button" className="je-btn je-btn-ghost" onClick={() => onJumpToSource(rec.headingLine)}>
                  原文 L{rec.headingLine}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {queue.invalid.length > 0 && (
        <div className="je-panel je-panel-warn">
          <h3 className="je-subtitle">格式異常（{queue.invalid.length}）</h3>
          <ul className="je-list">
            {queue.invalid.map((rec) => (
              <li key={rec.parseKey} className="je-list-item je-list-item-col">
                <div className="je-list-top">
                  <div className="je-list-main">
                    <span className="je-badge je-badge-overdue">阻斷</span>
                    <strong>{rec.title}</strong>
                    <span className="je-muted">{rec.id || "(無 ID)"}</span>
                  </div>
                  <button type="button" className="je-btn" onClick={() => onJumpToSource(rec.headingLine)}>
                    跳至原文 L{rec.headingLine} 修復
                  </button>
                </div>
                <ul className="je-diag-list">
                  {rec.diagnostics.filter((d) => d.blocking).map((d, idx) => (
                    <li key={idx}>L{d.line}: {d.message}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
