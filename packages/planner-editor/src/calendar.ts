export const slots = ["AM", "PM", "EVENING"];
export const weekdays = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
export type Fields = Record<string, string>;

const dayMs = 86400000;
export function validDate(date: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  );
}
export function addDays(date: string, n: number) {
  return new Date(Date.parse(date) + n * dayMs).toISOString().slice(0, 10);
}
export function weekday(date: string) {
  return (new Date(date).getUTCDay() + 6) % 7;
}
export function monday(date: string) {
  return addDays(date, -weekday(date));
}
export function today(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"]
    .map((k) => parts.find((p) => p.type === k)?.value)
    .join("-");
}
export function inYear(year: string, date: string) {
  if (date < year + "-01-01") return year + "-01-01";
  if (date > year + "-12-31") return year + "-12-31";
  return date;
}

export function validRule(f: Fields, year: string) {
  const { anchor, from, until, interval, freq, byday, bymonthday } = f;
  if (
    !validDate(anchor) ||
    !validDate(from) ||
    !from.startsWith(year) ||
    anchor > from ||
    // Long cycles may have no equivalent anchor in the preceding year.
    (Number(anchor.slice(0, 4)) < Number(year) - 1 &&
      !(
        (freq === "MONTHLY" && +interval > 12) ||
        (freq === "WEEKLY" && +interval > 52)
      )) ||
    (until && (!validDate(until) || !until.startsWith(year) || until < from)) ||
    !/^[1-9]\d*$/.test(interval)
  )
    return false;
  switch (freq) {
    case "DAILY":
      return +interval <= 365 && !byday && !bymonthday;
    case "WEEKLY": {
      const days = byday?.split(",");
      return (
        +interval <= 104 &&
        weekday(anchor) === 0 &&
        !bymonthday &&
        !!days &&
        days.every((day) => weekdays.includes(day)) &&
        new Set(days).size === days.length
      );
    }
    case "MONTHLY":
      return (
        +interval <= 120 &&
        anchor.endsWith("-01") &&
        !byday &&
        /^(-1|[1-9]|[12]\d|3[01])$/.test(bymonthday)
      );
    default:
      return false;
  }
}

// Calendar dates are civil days. Only "today" uses the note's timezone.
export function occurs(f: Fields, date: string) {
  if (date < f.from || (f.until && date > f.until)) return false;
  const days = (Date.parse(date) - Date.parse(f.anchor)) / dayMs;
  if (f.freq === "DAILY") return days % +f.interval === 0;
  if (f.freq === "WEEKLY")
    return (
      Math.floor(days / 7) % +f.interval === 0 &&
      f.byday.split(",").includes(weekdays[weekday(date)])
    );
  const month = (d: string) => +d.slice(0, 4) * 12 + +d.slice(5, 7);
  return (
    (month(date) - month(f.anchor)) % +f.interval === 0 &&
    (f.bymonthday === "-1"
      ? addDays(date, 1).endsWith("-01")
      : +date.slice(8) === +f.bymonthday)
  );
}
