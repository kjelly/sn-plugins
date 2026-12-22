import type { JournalRecord, ParsedDocument, RecordType } from "../model/types.ts";

export interface BlockSearchQuery {
  /** Exact record ID match; empty means any ID. */
  id: string;
  /** Case-insensitive, NFC-normalized body substring; empty means any body. */
  text: string;
  includeArchived?: boolean;
  type?: RecordType | "all";
}

export interface BlockSearchResult {
  record: JournalRecord;
  line: number;
  /** Short excerpt around the first body match, or the title for ID-only matches. */
  snippet: string;
}

export function normalizeBlockSearchText(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

function bodyFields(record: JournalRecord): string[] {
  const fields = [record.title, record.freeBody, record.tags.join(" "), record.status];
  if (record.createdDate) fields.push(record.createdDate);
  if (record.updatedDate) fields.push(record.updatedDate);
  if (record.archivedDate) fields.push(record.archivedDate);
  if (record.reviewDate) fields.push(record.reviewDate);
  if (record.startDate) fields.push(record.startDate);
  if (record.endDate) fields.push(record.endDate);
  for (const [name, section] of record.sections) {
    fields.push(name);
    fields.push(section.body);
  }
  return fields.filter((f) => f.trim().length > 0);
}

function makeSnippet(fields: string[], query: string): string {
  for (const field of fields) {
    const normalized = normalizeBlockSearchText(field);
    const at = normalized.indexOf(query);
    if (at === -1) continue;
    const start = Math.max(0, at - 24);
    const end = Math.min(normalized.length, at + query.length + 36);
    const snippet = normalized.slice(start, end).replace(/\s+/g, " ").trim();
    return `${start > 0 ? "…" : ""}${snippet}${end < normalized.length ? "…" : ""}`;
  }
  return "";
}

export function searchBlocks(doc: ParsedDocument, query: BlockSearchQuery): BlockSearchResult[] {
  if (doc.kind !== "journal") return [];
  const idQuery = query.id.trim();
  const textQuery = normalizeBlockSearchText(query.text.trim());
  if (!idQuery && !textQuery) return [];
  const type = query.type ?? "all";

  const results: BlockSearchResult[] = [];
  for (const record of doc.records) {
    if (record.archivedDate && !query.includeArchived) continue;
    if (type !== "all" && record.type !== type) continue;
    if (idQuery && (!record.hasExplicitId || record.id !== idQuery)) continue;
    const fields = bodyFields(record);
    if (textQuery && !fields.some((field) => normalizeBlockSearchText(field).includes(textQuery))) {
      continue;
    }
    const offset = textQuery ? record.rawText.split(/\r?\n/).findIndex(line =>
      normalizeBlockSearchText(line).includes(textQuery)) : 0;
    results.push({
      record,
      line: record.headingLine + Math.max(0, offset),
      snippet: textQuery ? makeSnippet(fields, textQuery) || record.title : record.title,
    });
  }
  return results.sort((a, b) => a.record.headingLine - b.record.headingLine);
}

export interface BlockSearchState {
  includeArchived?: boolean;
  id: string;
  text: string;
  type: RecordType | "all";
}

export function emptyBlockSearch(): BlockSearchState {
  return { id: "", text: "", type: "all" };
}
