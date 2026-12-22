import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Diagnostic, JournalRecord, ParsedDocument, RecordType } from "../model/types.ts";
import { searchBlocks, type BlockSearchState } from "../search/blockSearch.ts";
import { RECORD_TYPE_LABELS } from "./filterHelpers.tsx";

export interface SourceDraftGuard {
  noteUuid: string | undefined;
  revision: number;
}

export function isStaleSourceDraft(guard: SourceDraftGuard, current: SourceDraftGuard): boolean {
  return guard.noteUuid !== current.noteUuid || guard.revision !== current.revision;
}

export function SourceView({
  text,
  parsed,
  readOnly,
  noteUuid,
  revision,
  jumpToLine,
  onJumpHandled,
  onApplySource,
  onFillMissingId,
  onDownloadMarkdown,
  blockSearch,
  onBlockSearchChange,
  onOpenRecord,
  onPreviewBlock,
  initialScrollTop,
  onScrollPosition,
  onDirtyChange,
}: {
  text: string;
  parsed: ParsedDocument;
  readOnly: boolean;
  noteUuid: string | undefined;
  revision: number;
  jumpToLine: number | null;
  onJumpHandled: () => void;
  /** Applies a draft against the note/version it was authored on. */
  onApplySource: (nextText: string, guard: SourceDraftGuard) => boolean;
  onFillMissingId: (parseKey: string) => void;
  onDownloadMarkdown?: () => void;
  blockSearch: BlockSearchState;
  onBlockSearchChange: (next: BlockSearchState) => void;
  onOpenRecord: (record: JournalRecord) => void;
  onPreviewBlock: (record: JournalRecord) => void;
  initialScrollTop: number;
  onScrollPosition: (top: number) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(text);
  const [dirty, setDirty] = useState(false);
  const [draftGuard, setDraftGuard] = useState<SourceDraftGuard | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const initialScrollRef = useRef(initialScrollTop);

  const currentGuard: SourceDraftGuard = { noteUuid, revision };
  const stale = dirty && draftGuard !== null && isStaleSourceDraft(draftGuard, currentGuard);

  useEffect(() => {
    if (!dirty) {
      setDraft(text);
      setDraftGuard(null);
    }
  }, [text, dirty]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (textareaRef.current) textareaRef.current.scrollTop = initialScrollRef.current;
  }, []);

  const scrollToLine = (lineNumber: number) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const lines = draft.split(/\r?\n/);
    const target = Math.max(0, Math.min(lineNumber - 1, lines.length - 1));
    let offset = 0;
    for (let i = 0; i < target; i += 1) {
      offset += lines[i].length + 1;
    }
    ta.focus();
    ta.setSelectionRange(offset, offset + (lines[target]?.length ?? 0));
    const approxLineHeight = 20;
    ta.scrollTop = Math.max(0, (target - 3) * approxLineHeight);
  };

  useEffect(() => {
    if (jumpToLine !== null) {
      scrollToLine(jumpToLine);
      onJumpHandled();
    }
  }, [jumpToLine]);

  const handleSearch = () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchStatus("");
      return;
    }
    const ta = textareaRef.current;
    const start = ta ? ta.selectionEnd : 0;
    let idx = draft.indexOf(q, start);
    if (idx === -1) idx = draft.indexOf(q, 0);
    if (idx === -1) {
      setSearchStatus("找不到符合文字");
      return;
    }
    const lineNum = draft.slice(0, idx).split(/\r?\n/).length;
    setSearchStatus(`第 ${lineNum} 行`);
    if (ta) {
      ta.focus();
      ta.setSelectionRange(idx, idx + q.length);
      ta.scrollTop = Math.max(0, (lineNum - 4) * 20);
    }
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopyStatus("已複製草稿文字");
    } catch {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        ta.select();
      }
      setCopyStatus("無法存取剪貼簿，已選取草稿文字供手動複製");
    }
  };

  const discardDraft = () => {
    setDraft(text);
    setDirty(false);
    setDraftGuard(null);
    setCopyStatus("");
  };

  const applyDraft = () => {
    if (!draftGuard || stale) return;
    if (onApplySource(draft, draftGuard)) {
      setDirty(false);
      setDraftGuard(null);
      setCopyStatus("");
    }
  };

  const lineCount = draft.split("\n").length;
  const lineNumbers = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
  const missingIdRecords = parsed.records.filter((r) => !r.hasExplicitId);
  const searchResults = useMemo(
    () => (parsed.kind === "journal" ? searchBlocks(parsed, blockSearch) : []),
    [parsed, blockSearch],
  );
  const hasBlockQuery = blockSearch.id.trim() !== "" || blockSearch.text.trim() !== "";

  return (
    <section className="je-section" aria-label="原文編輯">
      <div className="je-toolbar-row">
        <div className="je-inline-form">
          <input
            type="search"
            className="je-input"
            placeholder="在原文搜尋..."
            aria-label="在原文搜尋"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") handleSearch(); }}
          />
          <button type="button" className="je-btn" onClick={handleSearch}>尋找下一個</button>
          {searchStatus && <span className="je-muted">{searchStatus}</span>}
        </div>
        <div className="je-actions">
          {onDownloadMarkdown && <button type="button" className="je-btn" onClick={onDownloadMarkdown}>下載明文 .md</button>}
          <button
            type="button"
            className="je-btn je-btn-primary"
            disabled={readOnly || !dirty || stale}
            onClick={applyDraft}
          >
            套用原文變更
          </button>
          {dirty && (
            <button type="button" className="je-btn je-btn-ghost" onClick={discardDraft}>
              捨棄變更
            </button>
          )}
        </div>
      </div>

      {readOnly && (
        <div className="je-banner je-banner-warn">目前為鎖定唯讀模式，原文不可編輯。</div>
      )}

      {stale && (
        <div className="je-banner je-banner-error" role="alert">
          <div>
            <strong>草稿版本已過期：</strong>
            筆記已切換或文件已由其他位置更新，已停止套用，避免覆寫最新內容。請先複製草稿，再載入最新內容重做。
          </div>
          <div className="je-actions je-actions-wrap">
            <button type="button" className="je-btn" onClick={() => void copyDraft()}>
              複製草稿
            </button>
            <button type="button" className="je-btn je-btn-danger" onClick={discardDraft}>
              捨棄草稿並載入最新
            </button>
            {copyStatus && <span className="je-muted">{copyStatus}</span>}
          </div>
        </div>
      )}

      <div className="je-source-editor">
        <pre className="je-line-numbers" aria-hidden="true">{lineNumbers}</pre>
        <textarea
          ref={textareaRef}
          className="je-source-textarea"
          aria-label="Markdown 原文"
          readOnly={readOnly}
          spellCheck={false}
          value={draft}
          onScroll={(e) => onScrollPosition(e.currentTarget.scrollTop)}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            if (next === text) {
              setDirty(false);
              setDraftGuard(null);
            } else {
              setDirty(true);
              setDraftGuard((prev) => prev ?? currentGuard);
            }
          }}
        />
      </div>

      {parsed.kind === "journal" && (
        <div className="je-panel">
          <h3 className="je-subtitle">區塊搜尋與匯出</h3>
          <p className="je-muted">
            以 ID 精確定位或依正文關鍵字（不分大小寫、NFC 正規化）尋找單一區塊，再預覽、複製或查看詳情。
          </p>
          <div className="je-form-grid">
            <label>
              ID（精確比對）
              <input
                className="je-input"
                value={blockSearch.id}
                onChange={(e) => onBlockSearchChange({ ...blockSearch, id: e.target.value })}
                placeholder="例：d-01"
              />
            </label>
            <label>
              正文關鍵字
              <input
                className="je-input"
                value={blockSearch.text}
                onChange={(e) => onBlockSearchChange({ ...blockSearch, text: e.target.value })}
                placeholder="標題、正文、標籤、狀態或日期"
              />
            </label>
            <label>
              類型
              <select
                className="je-input"
                value={blockSearch.type}
                onChange={(e) => onBlockSearchChange({ ...blockSearch, type: e.target.value as RecordType | "all" })}
              >
                <option value="all">全部</option>
                {(Object.keys(RECORD_TYPE_LABELS) as RecordType[]).map((type) => (
                  <option key={type} value={type}>{RECORD_TYPE_LABELS[type]}</option>
                ))}
              </select>
            </label>
          </div>
          <label><input type="checkbox" checked={blockSearch.includeArchived ?? false}
            onChange={e => onBlockSearchChange({ ...blockSearch, includeArchived: e.target.checked })} />含封存區塊</label>
          {dirty && <p className="je-muted">草稿尚未套用；搜尋結果以目前已解析的文件版本為準。</p>}
          {hasBlockQuery && (
            searchResults.length === 0 ? (
              <p className="je-empty">無符合的區塊。</p>
            ) : (
              <ul className="je-list">
                {searchResults.map(({ record, snippet, line }) => (
                  <li key={record.parseKey} className="je-list-item">
                    <div>
                      <span className="je-badge">{RECORD_TYPE_LABELS[record.type]}</span>{" "}
                      <span className="je-muted">{parsed.header?.year} · {record.id}</span>{" "}
                      <strong>{record.title}</strong>
                      <div className="je-muted">{snippet}</div>
                    </div>
                    <div className="je-actions">
                      <button type="button" className="je-btn je-btn-ghost" onClick={() => scrollToLine(line)}>
                        原文 L{line}
                      </button>
                      <button type="button" className="je-btn je-btn-ghost" onClick={() => onPreviewBlock(record)}>
                        預覽區塊
                      </button>
                      <button type="button" className="je-btn je-btn-ghost" onClick={() => onOpenRecord(record)}>
                        查看詳情
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}

      {parsed.diagnostics.length > 0 && (
        <div className="je-panel je-panel-warn">
          <h3 className="je-subtitle">診斷問題（{parsed.diagnostics.length}）</h3>
          <ul className="je-diag-list">
            {parsed.diagnostics.map((d: Diagnostic, idx: number) => (
              <li key={`${d.code}-${d.line}-${idx}`}>
                <button type="button" className="je-link-btn" onClick={() => scrollToLine(d.line)}>
                  L{d.line}
                </button>{" "}
                <span className={`je-badge ${d.blocking ? "je-badge-overdue" : "je-badge-today"}`}>
                  {d.blocking ? "阻斷" : "提示"}
                </span>{" "}
                {d.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {missingIdRecords.length > 0 && !readOnly && (
        <div className="je-actions">
          {missingIdRecords.map((rec) => (
            <button
              key={rec.parseKey}
              type="button"
              className="je-btn"
              onClick={() => onFillMissingId(rec.parseKey)}
            >
              補齊「{rec.title}」的 ID
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
