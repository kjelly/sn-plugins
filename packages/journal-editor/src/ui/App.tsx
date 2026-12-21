import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  buildAbandonExperimentCommand,
  buildAddObservationCommand,
  buildApplyCarryOverCommand,
  buildArchiveRecordCommand,
  buildCancelDecisionCommand,
  buildCancelReviewCommand,
  buildCompleteDecisionReviewCommand,
  buildCompleteExperimentCommand,
  buildCompleteReviewCommand,
  buildCorrectObservationCommand,
  buildCreateRecordCommand,
  buildExperimentStageReviewCommand,
  buildExtractKnowledgeCommand,
  buildFillMissingIdCommand,
  buildPauseExperimentCommand,
  buildReopenDecisionCommand,
  buildReopenReviewCommand,
  buildRescheduleCommand,
  buildRestoreRecordCommand,
  buildResumeExperimentCommand,
  buildSkipReviewCommand,
  buildSnoozeCommand,
  buildStartExperimentCommand,
  buildSubmitDecisionCommand,
  buildUpdateRecordCommand,
  createJournalDocument,
  previewInsertJournalHeader,
  type CommandResult,
  type UpdateRecordPatch,
} from "../commands/documentCommands.ts";
import { JournalDocumentStore, type StoreSnapshot } from "../document/JournalDocumentStore.ts";
import { getLocalToday, msUntilNextLocalMidnight } from "../model/dates.ts";
import type {
  DecisionOutcome,
  ExperimentConclusion,
  JournalRecord,
  PredictionResult,
  RecordType,
} from "../model/types.ts";
import { computeReviewQueue } from "../scheduler/reviewQueue.ts";
import { createEditorKit } from "../standardnotes/EditorKitRuntime.ts";
import { JournalHostBridge, type HostBridgeState } from "../standardnotes/JournalHostBridge.ts";
import { installThemeBridge } from "../theme/theme.ts";
import { AnalyticsView } from "./AnalyticsView.tsx";
import { DashboardView, type NavTab } from "./DashboardView.tsx";
import { DecisionsView } from "./DecisionsView.tsx";
import { ExperimentsView } from "./ExperimentsView.tsx";
import { DEFAULT_FILTERS, type FilterState } from "./filterHelpers.tsx";
import { KnowledgeView } from "./KnowledgeView.tsx";
import { BlockPreviewModal, CarryOverModal, ExportModal, ExtractKnowledgeModal } from "./Modals.tsx";
import { QueueView } from "./QueueView.tsx";
import { ReviewsView } from "./ReviewsView.tsx";
import { SourceView, type SourceDraftGuard } from "./SourceView.tsx";
import { emptyBlockSearch, type BlockSearchState } from "../search/blockSearch.ts";

function downloadMarkdown(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function App() {
  const storeRef = useRef<JournalDocumentStore>();
  if (!storeRef.current) storeRef.current = new JournalDocumentStore();
  const store = storeRef.current;

  const bridgeRef = useRef<JournalHostBridge>();
  const [snap, setSnap] = useState<StoreSnapshot>(() => store.getSnapshot());
  const [bridgeState, setBridgeState] = useState<HostBridgeState>({
    saveStatus: "idle",
    saveCount: 0,
    hostConfirmed: false,
  });
  const [themeTick, setThemeTick] = useState(0);
  const [today, setToday] = useState(() => getLocalToday());
  const [tab, setTab] = useState<NavTab>("dashboard");
  const [queueFocus, setQueueFocus] = useState<"all" | "overdue" | "today" | "upcoming">("all");
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [returnToQueue, setReturnToQueue] = useState(false);
  const savedQueueScrollRef = useRef<number>(0);
  const [jumpToLine, setJumpToLine] = useState<number | null>(null);
  const [formDirty, setFormDirty] = useState(false);
  const [sourceDirty, setSourceDirty] = useState(false);
  const sourceScrollRef = useRef(0);
  const [blockSearch, setBlockSearch] = useState<BlockSearchState>(emptyBlockSearch);
  const [previewBlock, setPreviewBlock] = useState<JournalRecord | null>(null);
  const [extractRecordId, setExtractRecordId] = useState<string | null>(null);
  const extractGuardRef = useRef<SourceDraftGuard | null>(null);
  const [toast, setToast] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [newYear, setNewYear] = useState(() => new Date().getFullYear());
  const [headerPreviewOpen, setHeaderPreviewOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [carryOverOpen, setCarryOverOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeDraft, setMergeDraft] = useState("");
  const mergeRevisionRef = useRef<number | null>(null);
  const lastNoteUuidRef = useRef<string | undefined>(undefined);

  const notify = (text: string, kind: "info" | "error" = "info") => {
    setToast({ kind, text });
  };

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Mount store subscription, host bridge, and theme bridge.
  useEffect(() => {
    const unsub = store.subscribe((next) => {
      if (next.noteUuid !== lastNoteUuidRef.current) {
        lastNoteUuidRef.current = next.noteUuid;
        setSelectedId(null);
        setFormDirty(false);
        setSourceDirty(false);
        sourceScrollRef.current = 0;
        setBlockSearch(emptyBlockSearch());
        setPreviewBlock(null);
        setExtractRecordId(null);
        extractGuardRef.current = null;
        setReturnToQueue(false);
        setHeaderPreviewOpen(false);
        setMergeOpen(false);
        mergeRevisionRef.current = null;
        // A pasted carry-over preview belongs to the note it was opened on.
        setCarryOverOpen(false);
      }
      setSnap(next);
    });

    const bridge = new JournalHostBridge(store, createEditorKit, () => {
      setBridgeState(bridge.getState());
    });
    bridgeRef.current = bridge;
    bridge.start();

    const unsubTheme = installThemeBridge(() => {
      // Theme changes never trigger a save.
      setThemeTick((v) => v + 1);
    });

    return () => {
      unsub();
      unsubTheme();
      bridge.dispose();
    };
  }, [store]);

  // Recompute local `today` at midnight and when returning to foreground (never writes back).
  useEffect(() => {
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(() => {
        const next = getLocalToday();
        setToday((prev) => (prev === next ? prev : next));
        schedule();
      }, msUntilNextLocalMidnight());
    };
    schedule();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        const next = getLocalToday();
        setToday((prev) => (prev === next ? prev : next));
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const doc = snap.parsed;
  const queue = useMemo(() => computeReviewQueue(doc, today), [doc, today]);
  const readOnly = snap.locked || snap.pendingRemote !== undefined;
  const structuredDisabled = readOnly || doc.kind !== "journal";

  const commitCommand = (result: CommandResult, recordId?: string): boolean => {
    if (!result.ok) {
      notify(result.error, "error");
      return false;
    }
    if (result.noop) {
      notify(result.edit.description || "無變更");
      return true;
    }
    const applied = store.applyCommand(
      { noteUuid: snap.noteUuid, revision: snap.revision, recordId },
      result.edit,
    );
    if (!applied.ok) {
      notify(applied.error, "error");
      return false;
    }
    bridgeRef.current?.scheduleSave(applied.text);
    notify(result.edit.description);
    return true;
  };

  const saveRecordEdit = (recordId: string, patch: UpdateRecordPatch): string | null => {
    if (!commitCommand(buildUpdateRecordCommand(doc, recordId, patch), recordId)) return null;
    return store.getSnapshot().parsed.records.find((record) => record.id === recordId)?.rawText ?? null;
  };

  /**
   * Applies a state action and returns the written record block. `null` means
   * the action did not write, so the caller must keep its unsaved draft fields.
   */
  const commitRecordAction = (result: CommandResult, recordId: string): string | null => {
    if (result.ok && result.noop) {
      notify(result.edit.description || "無變更");
      return null;
    }
    if (!commitCommand(result, recordId)) return null;
    return store.getSnapshot().parsed.records.find((record) => record.id === recordId)?.rawText ?? null;
  };

  const archiveRecord = (recordId: string): string | null =>
    commitRecordAction(buildArchiveRecordCommand(doc, recordId, { today }), recordId);

  const restoreRecord = (recordId: string): string | null =>
    commitRecordAction(buildRestoreRecordCommand(doc, recordId, { today }), recordId);

  const applyFullText = (
    nextText: string,
    guard: SourceDraftGuard = { noteUuid: snap.noteUuid, revision: snap.revision },
  ): boolean => {
    const applied = store.applyFullText(guard, nextText);
    if (!applied.ok) {
      notify(applied.error, "error");
      return false;
    }
    bridgeRef.current?.scheduleSave(applied.text);
    setSourceDirty(false);
    notify("已套用原文變更");
    return true;
  };

  const handleUndo = () => {
    if (store.undo()) {
      bridgeRef.current?.scheduleSave(store.getSnapshot().text);
      notify("已復原上一步");
    }
  };

  const handleRedo = () => {
    if (store.redo()) {
      bridgeRef.current?.scheduleSave(store.getSnapshot().text);
      notify("已重做");
    }
  };

  const confirmDiscardDrafts = (message: string): boolean => {
    if (!formDirty && !sourceDirty) return true;
    if (!window.confirm(message)) return false;
    setFormDirty(false);
    setSourceDirty(false);
    return true;
  };

  const switchTab = (next: NavTab) => {
    if (next === tab) return;
    if (!confirmDiscardDrafts("尚有未儲存的表單或原文草稿變更，確定捨棄並切換分頁嗎？")) return;
    setReturnToQueue(false);
    setTab(next);
  };

  const selectRecord = (recordId: string | null) => {
    if (recordId === selectedId) return;
    if (!confirmDiscardDrafts("尚有未儲存的表單或原文草稿變更，確定捨棄並切換紀錄嗎？")) return;
    setSelectedId(recordId);
  };

  const openRecord = (record: JournalRecord, fromQueue = false) => {
    if (!confirmDiscardDrafts("尚有未儲存的表單或原文草稿變更，確定捨棄並切換紀錄嗎？")) return;
    if (fromQueue) {
      savedQueueScrollRef.current = window.scrollY;
      setReturnToQueue(true);
    }
    setSelectedId(record.id);
    if (record.type === "decision") setTab("decisions");
    else if (record.type === "experiment") setTab("experiments");
    else if (record.type === "review") setTab("reviews");
    else setTab("knowledge");
  };

  const openBlockPreview = (record: JournalRecord) => {
    setPreviewBlock(record);
  };

  const openExtraction = (record: JournalRecord) => {
    extractGuardRef.current = { noteUuid: snap.noteUuid, revision: snap.revision };
    setExtractRecordId(record.id);
  };

  const recordExtraction = (
    recordId: string,
    input: { knowledgeCode: string; extractionTitle?: string },
  ): boolean => {
    const guard = extractGuardRef.current;
    if (!guard) return false;
    if (guard.noteUuid !== snap.noteUuid || guard.revision !== snap.revision) {
      notify("來源或文件版本已變更，已停止回寫；請複製提煉內容後關閉視窗。", "error");
      return false;
    }
    const result = buildExtractKnowledgeCommand(doc, recordId, { ...input, today });
    if (!result.ok) {
      notify(result.error, "error");
      return false;
    }
    if (result.noop) {
      notify(result.edit.description || "無變更");
      return true;
    }
    const applied = store.applyCommand(guard, result.edit);
    if (!applied.ok) {
      notify(applied.error, "error");
      return false;
    }
    bridgeRef.current?.scheduleSave(applied.text);
    notify(result.edit.description);
    extractGuardRef.current = { noteUuid: snap.noteUuid, revision: snap.revision + 1 };
    return true;
  };

  const handleBackToQueue = () => {
    if (!confirmDiscardDrafts("尚有未儲存的表單或原文草稿變更，確定捨棄並返回佇列嗎？")) return;
    setReturnToQueue(false);
    setTab("queue");
    requestAnimationFrame(() => window.scrollTo(0, savedQueueScrollRef.current));
  };

  const handleJumpToSource = (line: number) => {
    if (!confirmDiscardDrafts("尚有未儲存的表單或原文草稿變更，確定捨棄並前往原文嗎？")) return;
    setJumpToLine(line);
    setTab("source");
  };

  const handleQuickCreate = (type: RecordType) => {
    if (type === "decision") switchTab("decisions");
    else if (type === "experiment") switchTab("experiments");
    else if (type === "review") switchTab("reviews");
    else switchTab("knowledge");
  };

  const saveLabel = bridgeState.saveStatus === "pending"
    ? "待送出..."
    : bridgeState.saveStatus === "sent"
      ? "已送出（未獲宿主確認）"
      : bridgeState.saveStatus === "error"
        ? "儲存失敗"
        : snap.dirty
          ? "有未送出變更"
          : "未變更";

  if (!snap.initialized) {
    return (
      <main className="je-shell" data-theme-tick={themeTick}>
        <div className="je-center-card">
          <h1>Journal Editor</h1>
          <p className="je-muted">正在等待 Standard Notes 宿主提供目前筆記內容...</p>
          <p className="je-muted">（未收到內容前不會寫入任何資料。）</p>
        </div>
      </main>
    );
  }

  return (
    <div className="je-shell" data-theme-tick={themeTick}>
      <header className="je-header">
        <div className="je-brand">
          <strong>
            {doc.kind === "journal" && doc.header?.year ? `${doc.header.year} 年度日誌` : "Journal Editor"}
          </strong>
          <span className="je-scope-badge">僅統計目前筆記</span>
          {snap.locked && <span className="je-badge je-badge-overdue">已鎖定（唯讀）</span>}
        </div>
        <div className="je-header-actions">
          <span className={`je-save-badge je-save-${bridgeState.saveStatus}`} aria-live="polite">
            {saveLabel}
          </span>
          {bridgeState.saveStatus === "error" && (
            <button type="button" className="je-btn je-btn-danger" onClick={() => bridgeRef.current?.retrySave()}>
              重試儲存
            </button>
          )}
          <button type="button" className="je-btn je-btn-ghost" disabled={!snap.canUndo} onClick={handleUndo} aria-label="復原">
            復原
          </button>
          <button type="button" className="je-btn je-btn-ghost" disabled={!snap.canRedo} onClick={handleRedo} aria-label="重做">
            重做
          </button>
          {doc.kind === "journal" && (
            <button type="button" className="je-btn je-btn-ghost" onClick={() => setCarryOverOpen(true)}>
              跨年移轉
            </button>
          )}
          <button type="button" className="je-btn" onClick={() => setExportOpen(true)}>
            匯出
          </button>
        </div>
      </header>

      {toast && (
        <div className={`je-toast je-toast-${toast.kind}`} role="status" aria-live="polite">
          {toast.text}
        </div>
      )}

      {snap.pendingRemote !== undefined && (
        <div className="je-banner je-banner-error" role="alert">
          <div>
            <strong>偵測到遠端更新衝突：</strong>本機尚有未儲存變更，已停止自動覆寫。
          </div>
          <div className="je-actions je-actions-wrap">
            <button
              type="button"
              className="je-btn"
              onClick={() => {
                void navigator.clipboard?.writeText(snap.text);
                notify("已複製本機內容");
              }}
            >
              複製本機內容
            </button>
            <button
              type="button"
              className="je-btn"
              disabled={snap.locked}
              onClick={() => {
                setMergeDraft(snap.text);
                mergeRevisionRef.current = snap.revision;
                setMergeOpen(true);
              }}
            >
              檢視差異 / 人工合併
            </button>
            <button
              type="button"
              className="je-btn je-btn-danger"
              disabled={snap.locked}
              onClick={() => {
                if (store.resolveConflict("accept-remote")) notify("已採用遠端版本");
              }}
            >
              採用遠端版本
            </button>
          </div>
        </div>
      )}

      {mergeOpen && snap.pendingRemote !== undefined && mergeRevisionRef.current === snap.revision && (
        <div className="je-modal-backdrop" role="dialog" aria-modal="true" aria-label="人工合併衝突">
          <div className="je-modal je-modal-wide">
            <div className="je-panel-head">
              <h2 className="je-subtitle">版本衝突比較與人工合併</h2>
              <button type="button" className="je-btn je-btn-ghost" onClick={() => { setMergeOpen(false); mergeRevisionRef.current = null; }}>關閉</button>
            </div>
            <div className="je-diff-grid">
              <div>
                <h4 className="je-subtitle">遠端版本（唯讀）</h4>
                <textarea className="je-textarea je-mono" readOnly value={snap.pendingRemote} />
              </div>
              <div>
                <h4 className="je-subtitle">合併結果（可編輯）</h4>
                <textarea className="je-textarea je-mono" value={mergeDraft} onChange={(e) => setMergeDraft(e.target.value)} />
              </div>
            </div>
            <div className="je-actions">
              <button
                type="button"
                className="je-btn je-btn-primary"
                disabled={snap.locked}
                onClick={() => {
                  if (store.resolveConflict("apply-merged", mergeDraft, mergeRevisionRef.current ?? -1)) {
                    bridgeRef.current?.scheduleSave(mergeDraft);
                    setMergeOpen(false);
                    mergeRevisionRef.current = null;
                    notify("已套用人工合併結果");
                  } else {
                    setMergeOpen(false);
                    mergeRevisionRef.current = null;
                    notify("遠端版本已再次更新或筆記已鎖定，已取消套用；請重新開啟人工合併", "error");
                  }
                }}
              >
                套用合併結果
              </button>
              <button type="button" className="je-btn je-btn-ghost" onClick={() => { setMergeOpen(false); mergeRevisionRef.current = null; }}>取消</button>
            </div>
          </div>
        </div>
      )}

      {doc.kind === "empty" && (
        <main className="je-main">
          <div className="je-center-card">
            <h1>建立年度日誌</h1>
            <p className="je-muted">此為空白筆記。確認建立後才會寫入 Markdown 日誌標頭。</p>
            <div className="je-inline-form je-center">
              <label htmlFor="je-year-select">歸檔年份：</label>
              <input
                id="je-year-select"
                type="number"
                min={1970}
                max={2100}
                className="je-input je-input-num"
                value={newYear}
                onChange={(e) => setNewYear(Number(e.target.value) || new Date().getFullYear())}
              />
              <button
                type="button"
                className="je-btn je-btn-primary"
                disabled={readOnly}
                onClick={() => applyFullText(createJournalDocument(newYear))}
              >
                建立日誌
              </button>
            </div>
          </div>
        </main>
      )}

      {doc.kind === "plain-markdown" && (
        <main className="je-main">
          <div className="je-banner je-banner-warn">
            <span>這是一般 Markdown 筆記，不會自動轉換或覆寫。您可在下方原文直接編輯。</span>
            <button type="button" className="je-btn" disabled={readOnly} onClick={() => setHeaderPreviewOpen(true)}>
              預覽插入日誌標頭
            </button>
          </div>
          {headerPreviewOpen && (
            <div className="je-panel">
              <h3 className="je-subtitle">確認插入日誌標頭</h3>
              <div className="je-inline-form">
                <label>年份：</label>
                <input
                  type="number"
                  min={1970}
                  max={2100}
                  className="je-input je-input-num"
                  value={newYear}
                  onChange={(e) => setNewYear(Number(e.target.value) || new Date().getFullYear())}
                />
              </div>
              <pre className="je-md-code"><code>{previewInsertJournalHeader(snap.text, newYear).replacement}</code></pre>
              <div className="je-actions">
                <button
                  type="button"
                  className="je-btn je-btn-primary"
                  disabled={readOnly}
                  onClick={() => {
                    const edit = previewInsertJournalHeader(snap.text, newYear);
                    if (commitCommand({ ok: true, edit })) {
                      setHeaderPreviewOpen(false);
                    }
                  }}
                >
                  確認插入
                </button>
                <button type="button" className="je-btn je-btn-ghost" onClick={() => setHeaderPreviewOpen(false)}>取消</button>
              </div>
            </div>
          )}
          <SourceView
            text={snap.text}
            parsed={doc}
            readOnly={readOnly}
            noteUuid={snap.noteUuid}
            revision={snap.revision}
            jumpToLine={jumpToLine}
            onJumpHandled={() => setJumpToLine(null)}
            onApplySource={applyFullText}
            onFillMissingId={() => undefined}
            onDownloadMarkdown={() => downloadMarkdown("note.md", snap.text)}
            blockSearch={blockSearch}
            onBlockSearchChange={setBlockSearch}
            onOpenRecord={() => undefined}
            onPreviewBlock={() => undefined}
            initialScrollTop={sourceScrollRef.current}
            onScrollPosition={(top) => { sourceScrollRef.current = top; }}
            onDirtyChange={setSourceDirty}
          />
        </main>
      )}

      {doc.kind === "unknown-version" && (
        <main className="je-main">
          <div className="je-banner je-banner-error">
            <span>
              偵測到不支援的日誌格式版本 <code>@journal({doc.header?.rawVersion})</code>，已停用所有結構化寫入。您仍可直接閱讀、編輯或下載原文。
            </span>
          </div>
          <SourceView
            text={snap.text}
            parsed={doc}
            readOnly={readOnly}
            noteUuid={snap.noteUuid}
            revision={snap.revision}
            jumpToLine={jumpToLine}
            onJumpHandled={() => setJumpToLine(null)}
            onApplySource={applyFullText}
            onFillMissingId={() => undefined}
            onDownloadMarkdown={() => downloadMarkdown(`journal-unknown-${doc.header?.rawVersion ?? "v"}.md`, snap.text)}
            blockSearch={blockSearch}
            onBlockSearchChange={setBlockSearch}
            onOpenRecord={() => undefined}
            onPreviewBlock={() => undefined}
            initialScrollTop={sourceScrollRef.current}
            onScrollPosition={(top) => { sourceScrollRef.current = top; }}
            onDirtyChange={setSourceDirty}
          />
        </main>
      )}

      {doc.kind === "journal" && (
        <>
          <nav className="je-nav" aria-label="主導覽">
            {([
              ["dashboard", "總覽"],
              ["queue", `佇列 (${queue.overdue.length + queue.todayItems.length})`],
              ["decisions", "決策"],
              ["experiments", "實驗"],
              ["reviews", "回顧"],
              ["knowledge", "錯誤與原則"],
              ["analytics", "分析"],
              ["source", "原文"],
            ] as Array<[NavTab, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`je-nav-btn ${tab === key ? "active" : ""}`}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => switchTab(key)}
              >
                {label}
              </button>
            ))}
          </nav>

          <main className="je-main">
            {tab === "dashboard" && (
              <DashboardView
                queue={queue}
                totalRecords={doc.records.length}
                readOnly={structuredDisabled}
                onNavigateQueue={(focus) => {
                  setQueueFocus(focus);
                  switchTab("queue");
                }}
                onNavigateDecisions={(status) => {
                  setFilters({ ...DEFAULT_FILTERS, status });
                  switchTab("decisions");
                }}
                onNavigateExperiments={(status) => {
                  setFilters({ ...DEFAULT_FILTERS, status });
                  switchTab("experiments");
                }}
                onOpenRecord={(r) => openRecord(r, false)}
                onQuickCreate={handleQuickCreate}
              />
            )}

            {tab === "queue" && (
              <QueueView
                queue={queue}
                focus={queueFocus}
                onChangeFocus={setQueueFocus}
                readOnly={structuredDisabled}
                onOpenRecord={(r) => openRecord(r, true)}
                onJumpToSource={handleJumpToSource}
                onSnooze={(rec, daysOrDate) => {
                  commitCommand(buildSnoozeCommand(doc, rec.id, { daysOrDate, today }), rec.id);
                }}
                onReschedule={(rec, newDate) => {
                  commitCommand(buildRescheduleCommand(doc, rec.id, { newReviewDate: newDate, today }), rec.id);
                }}
                onCompleteReview={(rec) => {
                  commitCommand(buildCompleteReviewCommand(doc, rec.id, { today }), rec.id);
                }}
                onSkipReview={(rec) => {
                  commitCommand(buildSkipReviewCommand(doc, rec.id, { today }), rec.id);
                }}
              />
            )}

            {tab === "decisions" && (
              <DecisionsView
                records={doc.records}
                allTags={doc.allTags}
                filters={filters}
                onFiltersChange={setFilters}
                selectedId={selectedId}
                onSelect={selectRecord}
                readOnly={structuredDisabled}
                onDirtyChange={setFormDirty}
                showBack={returnToQueue}
                onBack={handleBackToQueue}
                onJumpToSource={handleJumpToSource}
                onPreviewBlock={openBlockPreview}
                onExtractKnowledge={openExtraction}
                onCreate={(title, reviewDate, tags) => {
                  const res = buildCreateRecordCommand(doc, { type: "decision", title, reviewDate: reviewDate || undefined, tags });
                  if (commitCommand(res) && res.ok && res.edit.recordId) {
                    selectRecord(res.edit.recordId);
                  }
                }}
                onSaveEdit={saveRecordEdit}
                onSubmit={(recordId) => commitRecordAction(buildSubmitDecisionCommand(doc, recordId), recordId)}
                onCompleteReview={(recordId, input: { actualResult: string; outcome: DecisionOutcome; predictionResult?: PredictionResult; evidence: string; lessons: string; nextStep: string }) =>
                  commitRecordAction(buildCompleteDecisionReviewCommand(doc, recordId, input), recordId)}
                onReopen={(recordId, newReviewDate, reason) =>
                  commitRecordAction(buildReopenDecisionCommand(doc, recordId, { newReviewDate, reason }), recordId)}
                onCancel={(recordId, reason) =>
                  commitRecordAction(buildCancelDecisionCommand(doc, recordId, { reason }), recordId)}
                onArchive={archiveRecord}
                onRestore={restoreRecord}
              />
            )}

            {tab === "experiments" && (
              <ExperimentsView
                records={doc.records}
                allTags={doc.allTags}
                filters={filters}
                onFiltersChange={setFilters}
                selectedId={selectedId}
                onSelect={selectRecord}
                readOnly={structuredDisabled}
                onDirtyChange={setFormDirty}
                showBack={returnToQueue}
                onBack={handleBackToQueue}
                onJumpToSource={handleJumpToSource}
                onPreviewBlock={openBlockPreview}
                onExtractKnowledge={openExtraction}
                onCreate={(title, startDate, reviewDate, tags) => {
                  const res = buildCreateRecordCommand(doc, {
                    type: "experiment",
                    title,
                    startDate: startDate || undefined,
                    reviewDate: reviewDate || undefined,
                    tags,
                  });
                  if (commitCommand(res) && res.ok && res.edit.recordId) {
                    selectRecord(res.edit.recordId);
                  }
                }}
                onSaveEdit={saveRecordEdit}
                onStart={(recordId) => commitRecordAction(buildStartExperimentCommand(doc, recordId), recordId)}
                onPause={(recordId, reason) => commitRecordAction(buildPauseExperimentCommand(doc, recordId, { reason }), recordId)}
                onResume={(recordId, nextReviewDate, reason) =>
                  commitRecordAction(buildResumeExperimentCommand(doc, recordId, { nextReviewDate: nextReviewDate || undefined, reason }), recordId)}
                onStageReview={(recordId, progressNote, nextReviewDate) =>
                  commitRecordAction(buildExperimentStageReviewCommand(doc, recordId, { progressNote, nextReviewDate }), recordId)}
                onAddObservation={(recordId, input) =>
                  commitRecordAction(buildAddObservationCommand(doc, recordId, input), recordId)}
                onCorrectObservation={(recordId, input) =>
                  commitRecordAction(buildCorrectObservationCommand(doc, recordId, input), recordId)}
                onComplete={(recordId, input: { endDate: string; conclusion: ExperimentConclusion; conclusionText: string; nextStep: string }) =>
                  commitRecordAction(buildCompleteExperimentCommand(doc, recordId, input), recordId)}
                onAbandon={(recordId, reason) =>
                  commitRecordAction(buildAbandonExperimentCommand(doc, recordId, { reason }), recordId)}
                onArchive={archiveRecord}
                onRestore={restoreRecord}
              />
            )}

            {tab === "reviews" && (
              <ReviewsView
                records={doc.records}
                allTags={doc.allTags}
                filters={filters}
                onFiltersChange={setFilters}
                selectedId={selectedId}
                onSelect={selectRecord}
                readOnly={structuredDisabled}
                onDirtyChange={setFormDirty}
                showBack={returnToQueue}
                onBack={handleBackToQueue}
                onJumpToSource={handleJumpToSource}
                onPreviewBlock={openBlockPreview}
                onExtractKnowledge={openExtraction}
                onCreate={(title, reviewDate, interval, freeBody, tags) => {
                  const res = buildCreateRecordCommand(doc, {
                    type: "review",
                    title,
                    reviewDate: reviewDate || undefined,
                    interval: interval || undefined,
                    freeBody,
                    tags,
                  });
                  if (commitCommand(res) && res.ok && res.edit.recordId) {
                    selectRecord(res.edit.recordId);
                  }
                }}
                onSaveEdit={saveRecordEdit}
                onComplete={(recordId, note) => commitRecordAction(buildCompleteReviewCommand(doc, recordId, { note, today }), recordId)}
                onSkip={(recordId, reason) => commitRecordAction(buildSkipReviewCommand(doc, recordId, { reason, today }), recordId)}
                onCancel={(recordId, reason) => commitRecordAction(buildCancelReviewCommand(doc, recordId, { reason, today }), recordId)}
                onReopen={(recordId, newDate) => commitRecordAction(buildReopenReviewCommand(doc, recordId, { newReviewDate: newDate || undefined, today }), recordId)}
                onArchive={archiveRecord}
                onRestore={restoreRecord}
              />
            )}

            {tab === "knowledge" && (
              <KnowledgeView
                doc={doc}
                filters={filters}
                onFiltersChange={setFilters}
                selectedId={selectedId}
                onSelect={selectRecord}
                readOnly={structuredDisabled}
                onDirtyChange={setFormDirty}
                onJumpToSource={handleJumpToSource}
                onOpenRecord={(r) => openRecord(r, false)}
                onPreviewBlock={openBlockPreview}
                onExtractKnowledge={openExtraction}
                onCreate={(type, title, refs, tags) => {
                  const res = buildCreateRecordCommand(doc, { type, title, refs, tags });
                  if (commitCommand(res) && res.ok && res.edit.recordId) {
                    selectRecord(res.edit.recordId);
                  }
                }}
                onSaveEdit={saveRecordEdit}
                onArchive={archiveRecord}
                onRestore={restoreRecord}
              />
            )}

            {tab === "analytics" && <AnalyticsView doc={doc} />}

            {tab === "source" && (
              <SourceView
                text={snap.text}
                parsed={doc}
                readOnly={readOnly}
                noteUuid={snap.noteUuid}
                revision={snap.revision}
                jumpToLine={jumpToLine}
                onJumpHandled={() => setJumpToLine(null)}
                onApplySource={applyFullText}
                onFillMissingId={(parseKey) => {
                  commitCommand(buildFillMissingIdCommand(doc, parseKey));
                }}
                onDownloadMarkdown={() => downloadMarkdown(`journal-${doc.header?.year ?? "note"}.md`, snap.text)}
                blockSearch={blockSearch}
                onBlockSearchChange={setBlockSearch}
                onOpenRecord={(record) => openRecord(record, false)}
                onPreviewBlock={openBlockPreview}
                initialScrollTop={sourceScrollRef.current}
                onScrollPosition={(top) => { sourceScrollRef.current = top; }}
                onDirtyChange={setSourceDirty}
              />
            )}
          </main>
        </>
      )}

      {exportOpen && (
        <ExportModal
          doc={doc}
          rawText={snap.text}
          onClose={() => setExportOpen(false)}
          onNotify={(m) => notify(m)}
        />
      )}

      {previewBlock && (
        <BlockPreviewModal
          record={previewBlock}
          onClose={() => setPreviewBlock(null)}
          onNotify={(m) => notify(m)}
        />
      )}

      {extractRecordId && doc.recordsById.get(extractRecordId) && (
        <ExtractKnowledgeModal
          record={doc.recordsById.get(extractRecordId)!}
          year={doc.header?.year}
          today={today}
          readOnly={structuredDisabled}
          onClose={() => {
            setExtractRecordId(null);
            extractGuardRef.current = null;
          }}
          onNotify={(m, kind) => notify(m, kind)}
          onRecord={(input) => recordExtraction(extractRecordId, input)}
        />
      )}

      {carryOverOpen && (
        <CarryOverModal
          doc={doc}
          readOnly={structuredDisabled}
          onApplyPaste={(pasted) => commitCommand(buildApplyCarryOverCommand(doc, pasted))}
          onClose={() => setCarryOverOpen(false)}
          onNotify={(m) => notify(m)}
        />
      )}
    </div>
  );
}
