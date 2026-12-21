import React, { useEffect, useRef, useState } from "react";
import type { Diagnostic, ParsedDocument } from "../model/types.ts";

export function SourceView({
  text,
  parsed,
  readOnly,
  jumpToLine,
  onJumpHandled,
  onApplySource,
  onFillMissingId,
  onDownloadMarkdown,
}: {
  text: string;
  parsed: ParsedDocument;
  readOnly: boolean;
  jumpToLine: number | null;
  onJumpHandled: () => void;
  onApplySource: (nextText: string) => boolean;
  onFillMissingId: (parseKey: string) => void;
  onDownloadMarkdown: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [dirty, setDirty] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!dirty) {
      setDraft(text);
    }
  }, [text, dirty]);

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

  const lineCount = draft.split("\n").length;
  const lineNumbers = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
  const missingIdRecords = parsed.records.filter((r) => !r.hasExplicitId);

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
          <button type="button" className="je-btn" onClick={onDownloadMarkdown}>下載 .md</button>
          <button
            type="button"
            className="je-btn je-btn-primary"
            disabled={readOnly || !dirty}
            onClick={() => {
              if (onApplySource(draft)) setDirty(false);
            }}
          >
            套用原文變更
          </button>
          {dirty && (
            <button type="button" className="je-btn je-btn-ghost" onClick={() => { setDraft(text); setDirty(false); }}>
              捨棄變更
            </button>
          )}
        </div>
      </div>

      {readOnly && (
        <div className="je-banner je-banner-warn">目前為鎖定唯讀模式，原文不可編輯。</div>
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
          onChange={(e) => {
            setDraft(e.target.value);
            setDirty(e.target.value !== text);
          }}
        />
      </div>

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
        </div>
      )}
    </section>
  );
}
