import {
  addDays,
  addInterval,
  compareDates,
  isValidLocalDate,
  parseInterval,
  parseLocalDate,
} from "../model/dates.ts";
import type { JournalRecord, ParsedDocument } from "../model/types.ts";

export type QueueBucket = "overdue" | "today" | "upcoming";

export interface QueueItem {
  record: JournalRecord;
  effectiveDate: string;
  reviewDate: string;
  snoozed: boolean;
  bucket: QueueBucket;
}

export interface ReviewQueueResult {
  today: string;
  overdue: QueueItem[];
  todayItems: QueueItem[];
  upcoming: QueueItem[];
  unscheduled: JournalRecord[];
  invalid: JournalRecord[];
  pendingDecisionCount: number;
  runningExperimentCount: number;
}

export function isQueueCandidateTypeAndStatus(record: JournalRecord): boolean {
  if (record.type === "decision" && record.status === "pending") return true;
  if (record.type === "experiment" && (record.status === "running" || record.status === "paused")) return true;
  if (record.type === "review" && record.status === "active") return true;
  return false;
}

function sortQueueItems(items: QueueItem[]): QueueItem[] {
  return items.sort((a, b) => {
    const cmp = compareDates(a.effectiveDate, b.effectiveDate);
    if (cmp !== 0) return cmp;
    if (a.record.id === b.record.id) return 0;
    return a.record.id < b.record.id ? -1 : 1;
  });
}

export function computeReviewQueue(doc: ParsedDocument, today: string): ReviewQueueResult {
  const overdue: QueueItem[] = [];
  const todayItems: QueueItem[] = [];
  const upcoming: QueueItem[] = [];
  const unscheduled: JournalRecord[] = [];
  const invalid: JournalRecord[] = [];
  let pendingDecisionCount = 0;
  let runningExperimentCount = 0;

  for (const record of doc.records) {
    if (record.archivedDate) continue;

    if (record.hasBlockingError) {
      invalid.push(record);
      continue;
    }

    if (record.type === "decision" && record.status === "pending") {
      pendingDecisionCount += 1;
    }
    if (record.type === "experiment" && record.status === "running") {
      runningExperimentCount += 1;
    }

    if (!isQueueCandidateTypeAndStatus(record)) continue;

    if (!record.reviewDate) {
      unscheduled.push(record);
      continue;
    }

    const validSnooze = record.snoozeDate && compareDates(record.snoozeDate, record.reviewDate) > 0
      ? record.snoozeDate
      : undefined;
    const effectiveDate = validSnooze ?? record.reviewDate;
    const cmp = compareDates(effectiveDate, today);
    const bucket: QueueBucket = cmp < 0 ? "overdue" : cmp === 0 ? "today" : "upcoming";

    const item: QueueItem = {
      record,
      effectiveDate,
      reviewDate: record.reviewDate,
      snoozed: validSnooze !== undefined,
      bucket,
    };

    if (bucket === "overdue") overdue.push(item);
    else if (bucket === "today") todayItems.push(item);
    else upcoming.push(item);
  }

  return {
    today,
    overdue: sortQueueItems(overdue),
    todayItems: sortQueueItems(todayItems),
    upcoming: sortQueueItems(upcoming),
    unscheduled,
    invalid,
    pendingDecisionCount,
    runningExperimentCount,
  };
}

/**
 * Computes a valid snooze date strictly later than both `today` and `reviewDate`.
 * If `targetOrDays` is a number, it adds that many days to `max(today, currentEffectiveDate)`.
 */
export function computeSnoozeDate(
  reviewDate: string,
  currentEffectiveDate: string,
  today: string,
  targetOrDays: number | string,
): { ok: true; date: string } | { ok: false; error: string } {
  let target: string;
  if (typeof targetOrDays === "number") {
    if (!Number.isInteger(targetOrDays) || targetOrDays < 1) {
      return { ok: false, error: "延後天數必須為正整數" };
    }
    const base = compareDates(currentEffectiveDate, today) >= 0 ? currentEffectiveDate : today;
    if (!isValidLocalDate(base)) return { ok: false, error: "無效的延後基準日" };
    target = addDays(base, targetOrDays);
    if (!isValidLocalDate(target)) return { ok: false, error: "延後日期超出範圍" };
  } else {
    if (!isValidLocalDate(targetOrDays)) {
      return { ok: false, error: `無效的延後日期：${targetOrDays}` };
    }
    target = targetOrDays.trim();
  }

  if (compareDates(target, today) <= 0) {
    return { ok: false, error: `延後日期 (${target}) 必須晚於今天 (${today})` };
  }
  if (compareDates(target, reviewDate) <= 0) {
    return { ok: false, error: `延後日期 (${target}) 必須晚於原回顧日 (${reviewDate})` };
  }

  return { ok: true, date: target };
}

export interface NextRecurringResult {
  nextDate: string;
  skippedPeriods: number;
  anchorDate: string;
}

/**
 * Advances a recurring review date from `reviewDate` by `interval` until the result
 * is strictly after both `today` and `reviewDate`. Preserves the original anchor day
 * across month-end clamping and leap days.
 */
export function computeNextRecurringDate(
  reviewDate: string,
  intervalRaw: string,
  today: string,
  existingAnchorDate?: string,
): { ok: true; result: NextRecurringResult } | { ok: false; error: string } {
  const interval = parseInterval(intervalRaw);
  if (!interval) {
    return { ok: false, error: `無效的週期格式：${intervalRaw}` };
  }
  if (!isValidLocalDate(reviewDate)) {
    return { ok: false, error: `無效的原回顧日：${reviewDate}` };
  }
  const anchorDate = existingAnchorDate && isValidLocalDate(existingAnchorDate)
    ? existingAnchorDate
    : reviewDate;
  const anchorParsed = parseLocalDate(anchorDate);
  if (!anchorParsed) {
    return { ok: false, error: `無效的基準日：${anchorDate}` };
  }

  let candidate = reviewDate;
  let steps = 0;
  const maxSteps = 10_000;

  while (steps < maxSteps) {
    candidate = addInterval(candidate, interval, anchorParsed.day);
    if (!isValidLocalDate(candidate)) return { ok: false, error: "週期日期超出範圍" };
    steps += 1;
    if (compareDates(candidate, reviewDate) > 0 && compareDates(candidate, today) > 0) {
      return {
        ok: true,
        result: {
          nextDate: candidate,
          skippedPeriods: Math.max(0, steps - 1),
          anchorDate,
        },
      };
    }
  }

  return { ok: false, error: "週期推算超出上限" };
}
