import React, { useMemo, useState } from "react";
import { extractOpenCarryOverMarkdown, previewCarryOverPaste } from "../carryover/carryOver.ts";
import {
  exportDecisionsCsv,
  exportExperimentsCsv,
  exportHistoryCsv,
  exportObservationsCsv,
} from "../export/csvExport.ts";
import type { ParsedDocument } from "../model/types.ts";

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
  onClose,
  onNotify,
}: {
  doc: ParsedDocument;
  rawText: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const year = doc.header?.year ?? "journal";

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      onNotify("已複製完整 Markdown 原文");
    } catch {
      onNotify("無法存取剪貼簿，請改用下載 .md");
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
          <button
            type="button"
            className="je-btn je-btn-primary"
            onClick={() => triggerDownload(`journal-${year}.md`, rawText, "text/markdown;charset=utf-8")}
          >
            下載完整原文 .md
          </button>
          <button type="button" className="je-btn" onClick={() => void copyMarkdown()}>
            複製完整原文
          </button>
        </div>
        <hr className="je-divider" />
        <h3 className="je-subtitle">分表匯出 CSV</h3>
        <div className="je-actions je-actions-wrap">
          <button type="button" className="je-btn" onClick={() => triggerDownload(`journal-${year}-decisions.csv`, exportDecisionsCsv(doc), "text/csv;charset=utf-8")}>
            決策表 CSV
          </button>
          <button type="button" className="je-btn" onClick={() => triggerDownload(`journal-${year}-experiments.csv`, exportExperimentsCsv(doc), "text/csv;charset=utf-8")}>
            實驗表 CSV
          </button>
          <button type="button" className="je-btn" onClick={() => triggerDownload(`journal-${year}-observations.csv`, exportObservationsCsv(doc), "text/csv;charset=utf-8")}>
            觀察表 CSV
          </button>
          <button type="button" className="je-btn" onClick={() => triggerDownload(`journal-${year}-history.csv`, exportHistoryCsv(doc), "text/csv;charset=utf-8")}>
            歷史表 CSV
          </button>
        </div>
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
