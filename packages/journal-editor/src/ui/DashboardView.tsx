import React from "react";
import type { JournalRecord, RecordType } from "../model/types.ts";
import type { ReviewQueueResult } from "../scheduler/reviewQueue.ts";
import { RECORD_TYPE_LABELS, STATUS_LABELS } from "./filterHelpers.tsx";

export type NavTab =
  | "dashboard"
  | "queue"
  | "decisions"
  | "experiments"
  | "reviews"
  | "knowledge"
  | "analytics"
  | "source";

export function DashboardView({
  queue,
  totalRecords,
  onNavigateQueue,
  onNavigateDecisions,
  onNavigateExperiments,
  onOpenRecord,
  onQuickCreate,
  readOnly,
}: {
  queue: ReviewQueueResult;
  totalRecords: number;
  onNavigateQueue: (focus: "overdue" | "today" | "all") => void;
  onNavigateDecisions: (statusFilter: string) => void;
  onNavigateExperiments: (statusFilter: string) => void;
  onOpenRecord: (record: JournalRecord) => void;
  onQuickCreate: (type: RecordType) => void;
  readOnly: boolean;
}) {
  const previewItems = [...queue.overdue, ...queue.todayItems, ...queue.upcoming].slice(0, 8);

  return (
    <section className="je-section" aria-label="總覽">
      <div className="je-cards">
        <button type="button" className="je-card je-card-overdue" onClick={() => onNavigateQueue("overdue")}>
          <span className="je-card-label">逾期</span>
          <span className="je-card-num">{queue.overdue.length}</span>
        </button>
        <button type="button" className="je-card je-card-today" onClick={() => onNavigateQueue("today")}>
          <span className="je-card-label">今日到期</span>
          <span className="je-card-num">{queue.todayItems.length}</span>
        </button>
        <button type="button" className="je-card" onClick={() => onNavigateDecisions("pending")}>
          <span className="je-card-label">待驗證決策</span>
          <span className="je-card-num">{queue.pendingDecisionCount}</span>
        </button>
        <button type="button" className="je-card" onClick={() => onNavigateExperiments("running")}>
          <span className="je-card-label">進行中實驗</span>
          <span className="je-card-num">{queue.runningExperimentCount}</span>
        </button>
      </div>

      <div className="je-toolbar-row">
        <h2 className="je-subtitle">快速新增</h2>
        <div className="je-actions">
          <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => onQuickCreate("decision")}>
            + 決策
          </button>
          <button type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => onQuickCreate("experiment")}>
            + 實驗
          </button>
          <button type="button" className="je-btn" disabled={readOnly} onClick={() => onQuickCreate("review")}>
            + 一般回顧
          </button>
        </div>
      </div>

      <div className="je-panel">
        <div className="je-panel-head">
          <h2 className="je-subtitle">待處理優先清單（基準日 {queue.today}）</h2>
          <button type="button" className="je-btn je-btn-ghost" onClick={() => onNavigateQueue("all")}>
            查看完整佇列
          </button>
        </div>
        {totalRecords === 0 ? (
          <p className="je-empty">尚無資料。點選上方「+ 決策」「+ 實驗」或「+ 一般回顧」建立第一筆紀錄。</p>
        ) : previewItems.length === 0 ? (
          <p className="je-empty">目前沒有排程中的待回顧項目。</p>
        ) : (
          <ul className="je-list">
            {previewItems.map((item) => (
              <li key={item.record.parseKey} className={`je-list-item je-bucket-${item.bucket}`}>
                <div className="je-list-main">
                  <span className={`je-badge je-badge-${item.bucket}`}>
                    {item.bucket === "overdue" ? "逾期" : item.bucket === "today" ? "今天" : "未來"}
                  </span>
                  <span className="je-badge">{RECORD_TYPE_LABELS[item.record.type]}</span>
                  <button type="button" className="je-link-btn" onClick={() => onOpenRecord(item.record)}>
                    {item.record.title}
                  </button>
                  <span className="je-muted">{item.record.id}</span>
                </div>
                <div className="je-list-meta">
                  <span>{item.effectiveDate}{item.snoozed ? `（原 ${item.reviewDate}）` : ""}</span>
                  <span className="je-muted">{STATUS_LABELS[item.record.status] ?? item.record.status}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {(queue.unscheduled.length > 0 || queue.invalid.length > 0) && (
        <div className="je-panel je-panel-warn">
          <h3 className="je-subtitle">需要留意</h3>
          <p className="je-muted">
            未排程：{queue.unscheduled.length} 筆 · 格式異常：{queue.invalid.length} 筆
          </p>
          <button type="button" className="je-btn" onClick={() => onNavigateQueue("all")}>
            前往佇列檢視與修復
          </button>
        </div>
      )}
    </section>
  );
}
