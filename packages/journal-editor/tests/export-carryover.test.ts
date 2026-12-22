import { expect, test } from "bun:test";
import { extractOpenCarryOverMarkdown, previewCarryOverPaste } from "../src/carryover/carryOver.ts";
import {
  escapeCsvCell,
  exportDecisionsCsv,
  exportExperimentsCsv,
  exportHistoryCsv,
  exportObservationsCsv,
} from "../src/export/csvExport.ts";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";
import { ISSUE_36_SAMPLE } from "./parser.test.ts";

test("unmodified export preserves original text byte-for-byte", () => {
  const raw = ISSUE_36_SAMPLE.replace(/\n/g, "\r\n");
  const doc = parseJournalDocument(raw);
  expect(doc.rawText).toBe(raw);
});

test("CSV escapes quotes, commas, newlines, Unicode, and formula injection prefixes", () => {
  expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
  expect(escapeCsvCell("+1+1")).toBe("'+1+1");
  expect(escapeCsvCell("-10")).toBe("'-10");
  expect(escapeCsvCell("@cmd")).toBe("'@cmd");
  expect(escapeCsvCell("\t=1")).toBe("'\t=1");
  expect(escapeCsvCell('a,"b"\n換行')).toBe('"a,""b""\n換行"');

  const doc = parseJournalDocument(ISSUE_36_SAMPLE);
  expect(exportDecisionsCsv(doc)).toContain("d-01");
  expect(exportExperimentsCsv(doc)).toContain("e-01");
  expect(exportObservationsCsv(doc)).toContain("o-01");
  expect(exportHistoryCsv(doc)).toContain("ev-01");
});

test("carry-over paste skips identical blocks, flags conflicts, and accepts new IDs", () => {
  const target = parseJournalDocument(ISSUE_36_SAMPLE);
  const openSnippet = extractOpenCarryOverMarkdown(target);
  expect(openSnippet).toContain("d-01");

  // Exact re-paste skips all 3 records without duplicating.
  const samePreview = previewCarryOverPaste(target, openSnippet);
  expect(samePreview.addCount).toBe(0);
  expect(samePreview.skipCount).toBe(3);
  expect(samePreview.conflictCount).toBe(0);

  // Modified same ID flags conflict; new ID is queued as add.
  const mixedPaste = `## 要不要採用批次處理？\n\n@type(decision) @id(d-01) @status(pending) @review(2030-05-01)\n\n不同內容。\n\n## 新年度延伸\n\n@type(review) @id(r-new) @status(active) @review(2031-01-10)\n\n新項目。\n`;
  const mixedPreview = previewCarryOverPaste(target, mixedPaste);
  expect(mixedPreview.conflictCount).toBe(1);
  expect(mixedPreview.addCount).toBe(1);
});

test("CSV formulas cannot hide behind whitespace", () => {
  expect(escapeCsvCell("   =A1")).toBe("'   =A1");
  expect(escapeCsvCell("\n+1")).toContain("'\n+1");
});

test("carry-over checks all target IDs, version, and existing references", () => {
  const target = parseJournalDocument(ISSUE_36_SAMPLE);
  const block = "## Lesson\n@type(insight) @id(i) @status(active) @ref(d-01)";
  expect(previewCarryOverPaste(target, block).items[0].reason).not.toContain("未隨附");
  const duplicated = parseJournalDocument(ISSUE_36_SAMPLE + "\n\n" + block + "\n\n" + block);
  expect(previewCarryOverPaste(duplicated, block).conflictCount).toBe(1);
  expect(previewCarryOverPaste(target, "# J\n\n@journal(2) @year(2031)\n\n" + block).conflictCount).toBe(1);
});
