import type { JournalRecord, ParsedDocument } from "../model/types.ts";
import { parseJournalDocument } from "../parser/markdownParser.ts";

export interface CarryOverPreviewItem {
  id: string;
  type: string;
  title: string;
  action: "add" | "skip" | "conflict";
  reason: string;
  rawBlock: string;
  existingBlock?: string;
}

export interface CarryOverPreview {
  items: CarryOverPreviewItem[];
  addCount: number;
  skipCount: number;
  conflictCount: number;
}

function isClosedRecord(record: JournalRecord): boolean {
  if (record.archivedDate) return true;
  if (record.type === "decision" && (record.status === "reviewed" || record.status === "cancelled")) return true;
  if (record.type === "experiment" && (record.status === "completed" || record.status === "abandoned")) return true;
  if (record.type === "review" && (record.status === "completed" || record.status === "cancelled")) return true;
  return false;
}

function normalizeForCompare(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim();
}

export function extractOpenCarryOverMarkdown(doc: ParsedDocument): string {
  const openBlocks = doc.records
    .filter((r) => !isClosedRecord(r))
    .map((r) => r.rawText.trimEnd());
  return openBlocks.join(doc.lineEnding + doc.lineEnding);
}

/**
 * Parses pasted H2 record blocks against `targetDoc` and classifies each as:
 * - `skip`: same ID and identical content
 * - `conflict`: same ID with different content
 * - `add`: new ID not present in targetDoc
 */
export function previewCarryOverPaste(targetDoc: ParsedDocument, pastedText: string): CarryOverPreview {
  const trimmed = pastedText.trim();
  if (!trimmed) {
    return { items: [], addCount: 0, skipCount: 0, conflictCount: 0 };
  }

  // Wrap with a synthetic v1 header if the pasted snippet contains bare H2 blocks.
  const synthetic = /^#\s+/m.test(trimmed) && /@journal\(/.test(trimmed)
    ? trimmed
    : `# Carry-Over\n\n@journal(1) @year(2000)\n\n${trimmed}`;
  const parsedPaste = parseJournalDocument(synthetic);

  const items: CarryOverPreviewItem[] = [];
  const seenInPaste = new Map<string, string>();
  let addCount = 0;
  let skipCount = 0;
  let conflictCount = 0;

  for (const rec of parsedPaste.records) {
    const rawBlock = rec.rawText.trimEnd();
    const norm = normalizeForCompare(rawBlock);

    if (!rec.hasExplicitId) {
      conflictCount += 1;
      items.push({
        id: "(無 ID)",
        type: rec.type,
        title: rec.title,
        action: "conflict",
        reason: "貼上區塊缺少 @id(...)，請補齊後再匯入",
        rawBlock,
      });
      continue;
    }

    const existing = targetDoc.recordsById.get(rec.id);
    if (existing) {
      if (normalizeForCompare(existing.rawText) === norm) {
        skipCount += 1;
        items.push({
          id: rec.id,
          type: rec.type,
          title: rec.title,
          action: "skip",
          reason: "相同 ID 且內容完全一致，已自動略過",
          rawBlock,
          existingBlock: existing.rawText.trimEnd(),
        });
      } else {
        conflictCount += 1;
        items.push({
          id: rec.id,
          type: rec.type,
          title: rec.title,
          action: "conflict",
          reason: "相同 ID 但內容不同，請人工確認或取消",
          rawBlock,
          existingBlock: existing.rawText.trimEnd(),
        });
      }
      continue;
    }

    const dupInPaste = seenInPaste.get(rec.id);
    if (dupInPaste !== undefined) {
      if (dupInPaste === norm) {
        skipCount += 1;
        items.push({
          id: rec.id,
          type: rec.type,
          title: rec.title,
          action: "skip",
          reason: "貼上內容中重複且完全一致，已自動略過",
          rawBlock,
        });
      } else {
        conflictCount += 1;
        items.push({
          id: rec.id,
          type: rec.type,
          title: rec.title,
          action: "conflict",
          reason: "貼上內容中出現相同 ID 但內容不同",
          rawBlock,
        });
      }
      continue;
    }

    const missingRefs = rec.refs.filter(id => !parsedPaste.recordsById.has(id));
    seenInPaste.set(rec.id, norm);
    addCount += 1;
    items.push({
      id: rec.id,
      type: rec.type,
      title: rec.title,
      action: "add",
      reason: missingRefs.length
        ? `未隨附引用 ${missingRefs.join("、")}，請人工核對新年度的同名 ID`
        : "將新增至本年度日誌末尾",
      rawBlock,
    });
  }

  return { items, addCount, skipCount, conflictCount };
}
