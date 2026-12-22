import { expect, test } from "bun:test";
import { applyMinimalEdit, buildSnoozeCommand } from "../src/commands/documentCommands.ts";
import { getLocalToday } from "../src/model/dates.ts";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";
import { computeSnoozeDate, computeNextRecurringDate, computeReviewQueue } from "../src/scheduler/reviewQueue.ts";
import { ISSUE_36_SAMPLE } from "./parser.test.ts";

test("fixed 2030-04-09 sample yields 1 overdue, 0 today, 2 upcoming; snooze +1d shifts next day", () => {
  const doc = parseJournalDocument(ISSUE_36_SAMPLE);
  const q1 = computeReviewQueue(doc, "2030-04-09");
  expect(q1.overdue.length).toBe(1);
  expect(q1.overdue[0].record.id).toBe("e-01");
  expect(q1.todayItems.length).toBe(0);
  expect(q1.upcoming.length).toBe(2);
  expect(q1.upcoming.map((i) => i.record.id)).toEqual(["d-01", "r-01"]);

  // Snooze overdue e-01 by 1 day from today (2030-04-09 -> 2030-04-10).
  const cmd = buildSnoozeCommand(doc, "e-01", { daysOrDate: 1, today: "2030-04-09", eventId: "ev-snooze-1" });
  expect(cmd.ok).toBe(true);
  if (!cmd.ok) return;
  const updatedText = applyMinimalEdit(doc.rawText, cmd.edit);
  const updatedDoc = parseJournalDocument(updatedText);

  // Next day 2030-04-10: both d-01 and e-01 are due today, 0 overdue.
  const q2 = computeReviewQueue(updatedDoc, "2030-04-10");
  expect(q2.overdue.length).toBe(0);
  expect(q2.todayItems.length).toBe(2);
  expect(q2.todayItems.map((i) => i.record.id)).toEqual(["d-01", "e-01"]);
  expect(q2.upcoming.map((i) => i.record.id)).toEqual(["r-01"]);
});

test("recurring month-end anchor preservation: 1/31 -> 2/28 -> 3/31", () => {
  const step1 = computeNextRecurringDate("2030-01-31", "1m", "2030-01-31");
  expect(step1.ok).toBe(true);
  if (!step1.ok) return;
  expect(step1.result.nextDate).toBe("2030-02-28");
  expect(step1.result.anchorDate).toBe("2030-01-31");
  expect(step1.result.skippedPeriods).toBe(0);

  const step2 = computeNextRecurringDate(step1.result.nextDate, "1m", "2030-02-28", step1.result.anchorDate);
  expect(step2.ok).toBe(true);
  if (!step2.ok) return;
  expect(step2.result.nextDate).toBe("2030-03-31");
  expect(step2.result.anchorDate).toBe("2030-01-31");
});

test("leap-year recurring advancement: 2028-02-29 -> 2029-02-28 -> ... -> 2032-02-29", () => {
  const s1 = computeNextRecurringDate("2028-02-29", "1y", "2028-02-29");
  expect(s1.ok).toBe(true);
  if (!s1.ok) return;
  expect(s1.result.nextDate).toBe("2029-02-28");
  expect(s1.result.anchorDate).toBe("2028-02-29");

  const multi = computeNextRecurringDate("2028-02-29", "1y", "2031-05-01", "2028-02-29");
  expect(multi.ok).toBe(true);
  if (!multi.ok) return;
  expect(multi.result.nextDate).toBe("2032-02-29");
  expect(multi.result.skippedPeriods).toBe(3);
});

test("cross-year and multi-period overdue skip counts", () => {
  const res = computeNextRecurringDate("2029-12-28", "7d", "2030-01-15");
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  // 2030-01-04 (skip), 2030-01-11 (skip), 2030-01-18 (> 2030-01-15)
  expect(res.result.nextDate).toBe("2030-01-18");
  expect(res.result.skippedPeriods).toBe(2);
});

test("getLocalToday formats local calendar date regardless of UTC offset", () => {
  const d = new Date(2030, 0, 1, 0, 15, 0);
  expect(getLocalToday(d)).toBe("2030-01-01");
});

test("date overflow is a command error", () => {
  const end = "9999-12-31";
  for (const step of ["1d", "1m", "1y"]) expect(computeNextRecurringDate(end, step, end).ok).toBe(false);
  for (const days of [1, Number.MAX_SAFE_INTEGER]) expect(computeSnoozeDate(end, end, end, days).ok).toBe(false);
});
