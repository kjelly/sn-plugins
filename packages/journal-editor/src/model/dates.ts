export type IntervalUnit = "d" | "w" | "m" | "y";

export interface ParsedInterval {
  count: number;
  unit: IntervalUnit;
  raw: string;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const INTERVAL_PATTERN = /^([1-9]\d*)([dwmy])$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function parseLocalDate(raw: string): { year: number; month: number; day: number } | undefined {
  const match = DATE_PATTERN.exec(raw.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return undefined;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return undefined;
  return { year, month, day };
}

export function isValidLocalDate(raw: string): boolean {
  return parseLocalDate(raw) !== undefined;
}

export function formatLocalDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function getLocalToday(now: Date = new Date()): string {
  return formatLocalDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Lexicographic compare works for validated YYYY-MM-DD strings. */
export function compareDates(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function addDays(dateStr: string, days: number): string {
  const parsed = parseLocalDate(dateStr);
  if (!parsed) throw new Error(`Invalid date: ${dateStr}`);
  const utc = Date.UTC(parsed.year, parsed.month - 1, parsed.day) + days * 86_400_000;
  const d = new Date(utc);
  return formatLocalDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function diffDays(fromDate: string, toDate: string): number {
  const a = parseLocalDate(fromDate);
  const b = parseLocalDate(toDate);
  if (!a || !b) throw new Error(`Invalid date range: ${fromDate}..${toDate}`);
  const utcA = Date.UTC(a.year, a.month - 1, a.day);
  const utcB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((utcB - utcA) / 86_400_000);
}

export function parseInterval(raw: string): ParsedInterval | undefined {
  const trimmed = raw.trim();
  const match = INTERVAL_PATTERN.exec(trimmed);
  if (!match) return undefined;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count < 1) return undefined;
  return { count, unit: match[2] as IntervalUnit, raw: trimmed };
}

/**
 * Adds one interval step to a validated YYYY-MM-DD date.
 * For `m` and `y`, preserves `anchorDay` (clamped to the target month's last valid day).
 */
export function addInterval(dateStr: string, interval: ParsedInterval, anchorDay?: number): string {
  const parsed = parseLocalDate(dateStr);
  if (!parsed) throw new Error(`Invalid date: ${dateStr}`);
  if (interval.unit === "d") return addDays(dateStr, interval.count);
  if (interval.unit === "w") return addDays(dateStr, interval.count * 7);

  const desiredDay = anchorDay ?? parsed.day;
  if (interval.unit === "m") {
    const totalMonths = parsed.year * 12 + (parsed.month - 1) + interval.count;
    const nextYear = Math.floor(totalMonths / 12);
    const nextMonth = (totalMonths % 12) + 1;
    const nextDay = Math.min(desiredDay, daysInMonth(nextYear, nextMonth));
    return formatLocalDate(nextYear, nextMonth, nextDay);
  }

  const nextYear = parsed.year + interval.count;
  const nextMonth = parsed.month;
  const nextDay = Math.min(desiredDay, daysInMonth(nextYear, nextMonth));
  return formatLocalDate(nextYear, nextMonth, nextDay);
}

export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
  return Math.max(1000, next.getTime() - now.getTime());
}

export function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
