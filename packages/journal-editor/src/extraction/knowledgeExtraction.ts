import { isValidLocalDate } from "../model/dates.ts";
import type { JournalRecord, ParsedEvent, RecordType } from "../model/types.ts";

export interface ExtractionContent {
  title: string;
  coreClaim: string;
  conditions?: string;
  evidence?: string;
  nextStep?: string;
}

export type ExtractionMarkdownResult =
  | { ok: true; markdown: string }
  | { ok: false; error: string };

const TYPE_LABELS: Record<RecordType, string> = {
  decision: "決策",
  experiment: "實驗",
  review: "一般回顧",
  mistake: "錯誤",
  insight: "原則",
};

export function extractionTypeLabel(type: RecordType): string {
  return TYPE_LABELS[type];
}

export function isOpenRecord(record: JournalRecord): boolean {
  switch (record.type) {
    case "decision":
      return record.status === "draft" || record.status === "pending";
    case "experiment":
      return record.status === "planned" || record.status === "running" || record.status === "paused";
    case "review":
      return record.status === "active";
    default:
      return false;
  }
}

export function extractionCodeOf(event: ParsedEvent): string {
  return (event.fields.knowledge ?? "").trim();
}

export function findExtractionEvents(record: JournalRecord): ParsedEvent[] {
  return record.events.filter((event) => event.action === "extract");
}

/**
 * Builds the standalone Markdown note for one extraction. Only the selected record's
 * title/claim/conditions/evidence feed the output; history, links and adjacent records
 * never leak into it.
 */
export function buildExtractionMarkdown(
  record: JournalRecord,
  year: number | undefined,
  content: ExtractionContent,
  extractionDate: string,
): ExtractionMarkdownResult {
  const title = content.title.trim();
  const coreClaim = content.coreClaim.trim();
  if (!title) return { ok: false, error: "提煉筆記需要標題" };
  if (!coreClaim) return { ok: false, error: "提煉筆記需要核心主張" };
  if (!isValidLocalDate(extractionDate)) {
    return { ok: false, error: `無效的提煉日期：${extractionDate}` };
  }

  if (!record.hasExplicitId || !year) return { ok: false, error: "提煉需要來源年度與紀錄 ID" };
  if (Object.values(content).some(value => /@(journal|review|snooze|interval|anchor)\(/i.test(value ?? ""))) {
    return { ok: false, error: "請移除日誌宣告與排程標記後再提煉" };
  }
  const open = isOpenRecord(record);
  const conditions = content.conditions?.trim() || (open ? "待驗證（來源尚未結案）" : "（未填寫）");
  const evidence = content.evidence?.trim() || (open ? "待驗證（來源尚未結案，證據待補）" : "（未填寫）");
  const nextStep = content.nextStep?.trim() || "（未填寫）";
  const yearLabel = `${year} 年日誌`;
  const sourceLine = `${yearLabel}，${extractionTypeLabel(record.type)} ID ${record.id}`;
  const statusLine = open ? "\n- 來源狀態：尚未結案，保留待驗證與限制" : !content.evidence?.trim() ? "\n- 待驗證：尚未提供證據，請保留限制。" : "";

  const markdown = [
    `# ${title}`,
    "",
    "## 核心主張",
    "",
    coreClaim,
    "",
    "## 適用條件與限制",
    "",
    conditions,
    "",
    "## 證據摘要",
    "",
    evidence,
    "",
    "## 下一步",
    "",
    nextStep,
    "",
    "## 來源",
    "",
    `- ${sourceLine}`,
    `- 提煉日期 ${extractionDate}${statusLine}`,
    "",
  ].join("\n");

  return { ok: true, markdown };
}
