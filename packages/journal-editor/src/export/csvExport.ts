import type { ParsedDocument } from "../model/types.ts";

const FORMULA_PREFIX_PATTERN = /^(?:[\t\r\n]|[ \t\r\n]*[=+\-@])/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and applies RFC 4180 quoting.
 */
export function escapeCsvCell(raw: string | number | undefined | null): string {
  if (raw === undefined || raw === null) return "";
  let text = String(raw);
  if (FORMULA_PREFIX_PATTERN.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(headers: string[], rows: Array<Array<string | number | undefined | null>>): string {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

export function exportDecisionsCsv(doc: ParsedDocument): string {
  const headers = [
    "id",
    "title",
    "status",
    "reviewDate",
    "snoozeDate",
    "outcome",
    "predictionResult",
    "confidence",
    "deadline",
    "tags",
    "choice",
    "rationale",
    "expectedOutcome",
    "actualResult",
    "archivedDate",
  ];
  const rows = doc.records
    .filter((r) => r.type === "decision")
    .map((r) => [
      r.id,
      r.title,
      r.status,
      r.reviewDate,
      r.snoozeDate,
      r.outcome,
      r.predictionResult,
      r.prediction?.confidence,
      r.prediction?.deadline,
      r.tags.join(" "),
      r.sections.get("選擇")?.body,
      r.sections.get("理由")?.body,
      r.sections.get("預期結果")?.body,
      r.sections.get("實際結果")?.body,
      r.archivedDate,
    ]);
  return toCsv(headers, rows);
}

export function exportExperimentsCsv(doc: ParsedDocument): string {
  const headers = [
    "id",
    "title",
    "status",
    "startDate",
    "endDate",
    "reviewDate",
    "snoozeDate",
    "conclusion",
    "tags",
    "hypothesis",
    "successCriteria",
    "conclusionText",
    "archivedDate",
  ];
  const rows = doc.records
    .filter((r) => r.type === "experiment")
    .map((r) => [
      r.id,
      r.title,
      r.status,
      r.startDate,
      r.endDate,
      r.reviewDate,
      r.snoozeDate,
      r.conclusion,
      r.tags.join(" "),
      r.sections.get("假設")?.body,
      r.sections.get("成功條件")?.body,
      r.sections.get("結論")?.body,
      r.archivedDate,
    ]);
  return toCsv(headers, rows);
}

export function exportObservationsCsv(doc: ParsedDocument): string {
  const headers = [
    "experimentId",
    "obsId",
    "observedAt",
    "group",
    "metric",
    "value",
    "unit",
    "note",
  ];
  const rows: Array<Array<string | number | undefined>> = [];
  for (const r of doc.records) {
    if (r.type !== "experiment") continue;
    for (const obs of r.observations) {
      rows.push([
        r.id,
        obs.id,
        obs.observedAt,
        obs.group,
        obs.metric,
        obs.value ?? obs.rawValue,
        obs.unit,
        obs.note,
      ]);
    }
  }
  return toCsv(headers, rows);
}

export function exportHistoryCsv(doc: ParsedDocument): string {
  const headers = [
    "recordId",
    "recordType",
    "eventId",
    "date",
    "at",
    "action",
    "summary",
    "details",
  ];
  const rows: Array<Array<string | undefined>> = [];
  for (const r of doc.records) {
    for (const ev of r.events) {
      rows.push([
        r.id,
        r.type,
        ev.id,
        ev.date,
        ev.at,
        ev.action,
        ev.summary,
        ev.details.join(" | "),
      ]);
    }
  }
  return toCsv(headers, rows);
}
