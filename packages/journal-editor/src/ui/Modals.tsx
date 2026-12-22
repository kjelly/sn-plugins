import React, { useMemo, useRef, useState } from "react";
import { extractOpenCarryOverMarkdown, previewCarryOverPaste } from "../carryover/carryOver.ts";
import {
  exportDecisionsCsv,
  exportExperimentsCsv,
  exportHistoryCsv,
  exportObservationsCsv,
} from "../export/csvExport.ts";
import type { JournalRecord, ParsedDocument } from "../model/types.ts";
import {
  buildExtractionMarkdown,
  extractionCodeOf,
  extractionTypeLabel,
  findExtractionEvents,
  isOpenRecord,
} from "../extraction/knowledgeExtraction.ts";
import { SafeMarkdownPreview } from "./safeMarkdown.tsx";

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ExportModal({
  doc,
  rawText,
  supportsDownloads,
  onClose,
  onNotify,
}: {
  doc: ParsedDocument;
  rawText: string;
  supportsDownloads: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const year = doc.header?.year ?? "journal";
  const [preview, setPreview] = useState<{ label: string; content: string } | null>(null);

  const showCsv = (label: string, content: string) => {
    setPreview({ label, content });
    void (async () => {
      try {
        await navigator.clipboard.writeText(content);
        onNotify(`已複製${label}，文字同時顯示於下方`);
      } catch {
        onNotify(`無法存取剪貼簿，${label}已顯示於下方，可直接選取複製`);
      }
    })();
  };

  const copyMarkdown = async () => {
    setPreview({ label: "完整 Markdown 原文", content: rawText });
    try {
      await navigator.clipboard.writeText(rawText);
      onNotify("已複製完整 Markdown 原文");
    } catch {
      onNotify("無法存取剪貼簿，請選取下方原文手動複製");
    }
  };

  return (
    <div className="je-modal-backdrop" role="dialog" aria-modal="true" aria-label="匯出">
      <div className="je-modal">
        <div className="je-panel-head">
          <h2 className="je-subtitle">匯出資料</h2>
          <button type="button" className="je-btn je-btn-ghost" onClick={onClose}>關閉</button>
        </div>
        <div className="je-banner je-banner-warn">
          注意：匯出的 .md 與 CSV 檔案皆為明文格式，請妥善保存。CSV 已自動防範試算表公式注入。
        </div>
        <div className="je-actions je-actions-wrap">
          {supportsDownloads && <button
            type="button"
            className="je-btn je-btn-primary"
            onClick={() => triggerDownload(`journal-${year}.md`, rawText, "text/markdown;charset=utf-8")}
          >
            下載完整原文 .md
          </button>}
          <button type="button" className="je-btn" onClick={() => void copyMarkdown()}>
            複製完整原文
          </button>
        </div>
        <hr className="je-divider" />
        <h3 className="je-subtitle">分表匯出 CSV</h3>
        <div className="je-actions je-actions-wrap">
          {([
            ["決策表 CSV", "decisions", exportDecisionsCsv(doc)],
            ["實驗表 CSV", "experiments", exportExperimentsCsv(doc)],
            ["觀察表 CSV", "observations", exportObservationsCsv(doc)],
            ["歷史表 CSV", "history", exportHistoryCsv(doc)],
          ] as Array<[string, string, string]>).map(([label, key, content]) => (
            <span key={key} className="je-inline-form">
              {supportsDownloads && <button
                type="button"
                className="je-btn"
                onClick={() => triggerDownload(`journal-${year}-${key}.csv`, content, "text/csv;charset=utf-8")}
              >
                下載{label}
              </button>}
              <button type="button" className="je-btn je-btn-ghost" onClick={() => showCsv(label, content)}>
                複製{label}
              </button>
            </span>
          ))}
        </div>
        {preview && (
          <div className="je-subpanel">
            <div className="je-panel-head">
              <h3 className="je-subtitle">已載入{preview.label}</h3>
              <button type="button" className="je-btn je-btn-ghost" onClick={() => setPreview(null)}>清除</button>
            </div>
            <textarea className="je-textarea je-mono" readOnly value={preview.content} aria-label={preview.label} />
          </div>
        )}
      </div>
    </div>
  );
}

export function CarryOverModal({
  doc,
  readOnly,
  onApplyPaste,
  onClose,
  onNotify,
}: {
  doc: ParsedDocument;
  readOnly: boolean;
  onApplyPaste: (pastedText: string) => boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const [pasteText, setPasteText] = useState("");
  const openMarkdown = useMemo(() => extractOpenCarryOverMarkdown(doc), [doc]);
  const preview = useMemo(() => previewCarryOverPaste(doc, pasteText), [doc, pasteText]);

  const copyOpen = async () => {
    try {
      await navigator.clipboard.writeText(openMarkdown);
      onNotify("已複製未結案紀錄區塊，可貼至新年度日誌");
    } catch {
      onNotify("無法存取剪貼簿，請手動選取下方內容複製");
    }
  };

  return (
    <div className="je-modal-backdrop" role="dialog" aria-modal="true" aria-label="跨年移轉">
      <div className="je-modal je-modal-wide">
        <div className="je-panel-head">
          <h2 className="je-subtitle">跨年移轉（手動複製與貼上預覽）</h2>
          <button type="button" className="je-btn je-btn-ghost" onClick={onClose}>關閉</button>
        </div>
        <p className="je-muted">
          本工具不會自動刪改上一年度筆記。請先複製未結案區塊，再到新年度筆記貼上並核對。核對完成後可回原筆記手動封存。
        </p>

        <div className="je-subpanel">
          <div className="je-panel-head">
            <h3 className="je-subtitle">1. 複製本篇未結案區塊</h3>
            <button type="button" className="je-btn" disabled={!openMarkdown} onClick={() => void copyOpen()}>
              複製全部未結案
            </button>
          </div>
          <textarea className="je-textarea je-mono" readOnly value={openMarkdown} placeholder="目前沒有未結案紀錄" />
        </div>

        <div className="je-subpanel">
          <h3 className="je-subtitle">2. 貼上來自舊年度的區塊（預覽）</h3>
          <textarea
            className="je-textarea je-mono"
            placeholder="在此貼上 H2 紀錄區塊..."
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
          />
          {preview.items.length > 0 && (
            <>
              <p className="je-muted">
                將新增：{preview.addCount} · 略過重複：{preview.skipCount} · 衝突：{preview.conflictCount}
              </p>
              <ul className="je-list">
                {preview.items.map((item, idx) => (
                  <li key={`${item.id}-${idx}`} className="je-list-item">
                    <div className="je-list-main">
                      <span className={`je-badge ${item.action === "conflict" ? "je-badge-overdue" : item.action === "skip" ? "je-badge-today" : ""}`}>
                        {item.action === "add" ? "新增" : item.action === "skip" ? "略過" : "衝突"}
                      </span>
                      <strong>{item.title}</strong>
                      <span className="je-muted">{item.id}</span>
                    </div>
                    <span className="je-muted">{item.reason}</span>
                  </li>
                ))}
              </ul>
              <div className="je-actions">
                <button
                  type="button"
                  className="je-btn je-btn-primary"
                  disabled={readOnly || preview.conflictCount > 0 || preview.addCount === 0}
                  onClick={() => {
                    if (onApplyPaste(pasteText)) {
                      setPasteText("");
                      onClose();
                    }
                  }}
                >
                  確認匯入 {preview.addCount} 筆新增項目
                </button>
                <button type="button" className="je-btn je-btn-ghost" onClick={onClose}>取消</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function BlockPreviewModal({
  year,
  record,
  onClose,
  onNotify,
}: {
  year?: number;
  record: JournalRecord;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const block = record.rawText;
  const source = `${year ?? "未知"} 年日誌，${extractionTypeLabel(record.type)} ID ${record.id || record.parseKey}`;
  const copyBlock = async () => {
    try {
      await navigator.clipboard.writeText(block);
      onNotify("已複製區塊 Markdown");
    } catch {
      textareaRef.current?.focus();
      textareaRef.current?.select();
      onNotify("無法存取剪貼簿，已選取區塊文字供手動複製");
    }
  };

  return (
    <div className="je-modal-backdrop" role="dialog" aria-modal="true" aria-label="區塊預覽">
      <div className="je-modal je-modal-wide">
        <div className="je-panel-head">
          <h2 className="je-subtitle">區塊預覽：{record.title}</h2>
          <button type="button" className="je-btn je-btn-ghost" onClick={onClose}>關閉</button>
        </div>
        <p className="je-muted">
          {source} · 原文 L{record.range.startLine}–L{record.range.endLine}
        </p>
        <div className="je-actions">
          <button type="button" className="je-btn je-btn-primary" onClick={() => void copyBlock()}>
            複製區塊 Markdown
          </button>
        </div>
        <p className="je-muted">建立 {record.createdDate ?? "未知"} · 修改 {record.updatedDate ?? "未知"}</p>
        <label>純文字來源<input className="je-input" readOnly value={source} onFocus={e => e.target.select()} /></label>
        <h3 className="je-subtitle">閱讀預覽</h3>
        <div className="je-preview">
          <SafeMarkdownPreview text={block} />
        </div>
        <h3 className="je-subtitle">精確原文</h3>
        <textarea ref={textareaRef} className="je-textarea je-mono" readOnly value={block} aria-label="區塊原文" />
      </div>
    </div>
  );
}

export function ExtractKnowledgeModal({
  record,
  year,
  today,
  readOnly,
  onClose,
  onNotify,
  onRecord,
}: {
  record: JournalRecord;
  year?: number;
  today: string;
  readOnly: boolean;
  onClose: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
  onRecord: (input: { knowledgeCode: string; extractionTitle?: string; extractionDate: string }) => boolean;
}) {
  const [title, setTitle] = useState(record.title);
  const [coreClaim, setCoreClaim] = useState("");
  const [conditions, setConditions] = useState("");
  const [evidence, setEvidence] = useState("");
  const [nextStep, setNextStep] = useState("");
  const evidenceSource = useRef<HTMLTextAreaElement>(null);
  const [confirmedMarkdown, setConfirmedMarkdown] = useState<string | null>(null);
  const [knowledgeCode, setKnowledgeCode] = useState("");
  const [extractionDate, setExtractionDate] = useState(today);
  const [recordedCodes, setRecordedCodes] = useState<string[]>(() =>
    findExtractionEvents(record).map(extractionCodeOf).filter((code) => code.length > 0),
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const existing = findExtractionEvents(record);
  const open = isOpenRecord(record);
  const generated = useMemo(
    () =>
      buildExtractionMarkdown(
        record,
        year,
        { title, coreClaim, conditions, evidence, nextStep },
        extractionDate,
      ),
    [record, year, title, coreClaim, conditions, evidence, nextStep, extractionDate],
  );
  const code = knowledgeCode.trim();
  const duplicate = code.length > 0 && recordedCodes.includes(code);

  const copyExtraction = async () => {
    if (!generated.ok) return;
    try {
      await navigator.clipboard.writeText(generated.markdown);
      onNotify("已複製提煉後的 Markdown");
    } catch {
      textareaRef.current?.focus();
      textareaRef.current?.select();
      onNotify("無法存取剪貼簿，已選取提煉文字供手動複製", "error");
    }
  };

  const draftSignature = JSON.stringify([
    title,
    coreClaim,
    conditions,
    evidence,
    nextStep,
    knowledgeCode,
    extractionDate,
  ]);
  const savedSignatureRef = useRef(draftSignature);

  const recordExtraction = () => {
    if (!generated.ok || readOnly || !code || duplicate) return;
    if (confirmedMarkdown !== generated.markdown) return;
    if (onRecord({ knowledgeCode: code, extractionDate, extractionTitle: title.trim() })) {
      setRecordedCodes((prev) => (prev.includes(code) ? prev : [...prev, code]));
      savedSignatureRef.current = draftSignature;
    }
  };

  // Both exits discard the local extraction form; keep the prompt for input
  // that has not been written back yet.
  const requestClose = () => {
    if (savedSignatureRef.current !== draftSignature && !window.confirm("提煉內容尚未記錄，確定關閉並捨棄嗎？")) {
      return;
    }
    onClose();
  };

  return (
    <div className="je-modal-backdrop" role="dialog" aria-modal="true" aria-label="提煉知識">
      <div className="je-modal je-modal-wide">
        <div className="je-panel-head">
          <h2 className="je-subtitle">提煉知識：{record.title}</h2>
          <button type="button" className="je-btn je-btn-ghost" onClick={requestClose}>關閉</button>
        </div>
        <p className="je-muted">
          來源：{extractionTypeLabel(record.type)} ID {record.id}
          {open ? "（尚未結案，輸出會標示待驗證與限制）" : ""}
        </p>
        {readOnly && <div className="je-banner je-banner-warn">目前為唯讀模式，仍可產生並複製 Markdown，但不會回寫來源。</div>}
        <details>
          <summary>從本區塊選取證據</summary>
          <textarea ref={evidenceSource} className="je-textarea" aria-label="證據來源" readOnly value={record.rawText} />
          <button type="button" className="je-btn" onClick={() => {
            const source = evidenceSource.current;
            if (!source || source.selectionStart === source.selectionEnd) return;
            const excerpt = source.value.slice(source.selectionStart, source.selectionEnd);
            setEvidence(previous => previous ? previous + "\n" + excerpt : excerpt);
          }}>加入選取文字至證據摘要</button>
        </details>
        <div className="je-form-grid">
          <label>
            提煉筆記標題*
            <input className="je-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            知識代碼*
            <input
              className="je-input"
              value={knowledgeCode}
              onChange={(e) => setKnowledgeCode(e.target.value)}
              placeholder="例：K-batch-01"
            />
          </label>
          <label>
            提煉日期
            <input type="date" className="je-input" value={extractionDate} onChange={(e) => setExtractionDate(e.target.value)} />
          </label>
          <label>
            核心主張*
            <textarea className="je-textarea" value={coreClaim} onChange={(e) => setCoreClaim(e.target.value)} />
          </label>
          <label>
            適用條件與限制
            <textarea className="je-textarea" value={conditions} onChange={(e) => setConditions(e.target.value)} />
          </label>
          <label>
            證據摘要
            <textarea className="je-textarea" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </label>
          <label>
            下一步
            <textarea className="je-textarea" value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
          </label>
        </div>
        {!generated.ok && <div className="je-banner je-banner-error" role="alert">{generated.error}</div>}
        {duplicate && (
          <div className="je-banner je-banner-warn">
            知識代碼「{code}」已在此來源記錄，仍可複製輸出，但不會重複寫入回顧歷史。
          </div>
        )}

        <h3 className="je-subtitle">獨立 Markdown 預覽</h3>
        {generated.ok ? (
          <textarea ref={textareaRef} className="je-textarea je-mono" readOnly value={generated.markdown} aria-label="提煉筆記預覽" />
        ) : (
          <p className="je-empty">補齊必填欄位後即可預覽。</p>
        )}
        {generated.ok && !readOnly && (
          <label><input type="checkbox" checked={confirmedMarkdown === generated.markdown}
            onChange={e => setConfirmedMarkdown(e.target.checked ? generated.markdown : null)} />
            我已另存這份獨立筆記，可在來源記錄提煉
          </label>
        )}
        <div className="je-actions je-actions-wrap">
          <button type="button" className="je-btn" disabled={!generated.ok} onClick={() => void copyExtraction()}>
            複製提煉筆記
          </button>
          <button
            type="button"
            className="je-btn je-btn-primary"
            disabled={!generated.ok || confirmedMarkdown !== generated.markdown || readOnly || code.length === 0 || duplicate}
            onClick={recordExtraction}
          >
            記錄提煉
          </button>
          <button type="button" className="je-btn je-btn-ghost" onClick={requestClose}>取消</button>
        </div>

        <h3 className="je-subtitle">既有提煉紀錄（{existing.length}）</h3>
        {existing.length === 0 ? (
          <p className="je-empty">此來源尚未有提煉紀錄。</p>
        ) : (
          <ul className="je-list">
            {existing.map((event) => {
              const existingCode = extractionCodeOf(event);
              return (
                <li key={event.id} className="je-list-item">
                  <div>
                    <span className="je-muted">{event.date}</span>{" "}
                    <strong>{existingCode || "（無代碼）"}</strong>
                    {event.fields.title ? <span className="je-muted"> · {event.fields.title}</span> : null}
                  </div>
                  <button
                    type="button"
                    className="je-btn je-btn-ghost"
                    onClick={() => setKnowledgeCode(existingCode)}
                  >
                    載入此代碼
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
