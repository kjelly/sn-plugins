import { monday, weekday, weekdays, type Fields } from "./calendar";
import type { Plan } from "./document";
import { assign } from "./records";

export function values(data: FormData, keys: string[]): Fields {
  return Object.fromEntries(
    keys.map((k) => [k, String(data.get(k) ?? "").trim()]),
  );
}
export function scheduleFields(
  data: FormData,
  date: string,
  freq: string,
  old?: Fields,
) {
  const result = values(data, ["interval", "until"]);
  result.from = date;
  result.freq = freq;
  result.anchor =
    old && old.freq === freq && old.interval === result.interval
      ? old.anchor
      : freq === "WEEKLY"
        ? monday(date)
        : freq === "MONTHLY"
          ? date.slice(0, 8) + "01"
          : date;
  if (freq === "WEEKLY") result.byday = data.getAll("day").join(",");
  if (freq === "MONTHLY") result.bymonthday = String(data.get("day"));
  return assign({}, result);
}
export function GoalChoice({
  plan,
  fields = {},
  parent = false,
  onChange,
}: {
  plan: Plan;
  fields?: Fields;
  parent?: boolean;
  onChange?: (value: string) => void;
}) {
  const key = parent ? "parent" : "goal";
  return (
    <label>
      {parent ? "上層目標" : "關聯目標"}
      <select
        name={key}
        defaultValue={onChange ? undefined : (fields[key] ?? "")}
        value={onChange ? (fields[key] ?? "") : undefined}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="">無</option>
        {[...plan.goals.values()]
          .filter((e) => !parent || e.f.id !== fields.id)
          .map((e) => (
            <option key={e.f.id} value={e.f.id}>
              {e.title} · {e.f.id}
            </option>
          ))}
      </select>
    </label>
  );
}
export function Priority({
  fields,
  onChange,
}: {
  fields?: Fields;
  onChange?: (value: string) => void;
}) {
  return (
    <label>
      優先順序
      <select
        name="priority"
        defaultValue={onChange ? undefined : (fields?.priority ?? "")}
        value={onChange ? (fields?.priority ?? "") : undefined}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="">未指定</option>
        <option value="1">1 高</option>
        <option value="2">2 中</option>
        <option value="3">3 低</option>
      </select>
    </label>
  );
}
export function Frequency({
  freq,
  setFreq,
  date,
  year,
  fields,
}: {
  freq: string;
  setFreq: (s: string) => void;
  date: string;
  year: string;
  fields?: Fields;
}) {
  return (
    <>
      <label>
        重複
        <select value={freq} onChange={(e) => setFreq(e.target.value)}>
          {!fields && <option value="">單次</option>}
          <option value="DAILY">每日</option>
          <option value="WEEKLY">每週</option>
          <option value="MONTHLY">每月</option>
        </select>
      </label>
      {freq && (
        <fieldset>
          <label>
            間隔
            <input
              name="interval"
              type="number"
              min="1"
              max={freq === "DAILY" ? 365 : freq === "WEEKLY" ? 104 : 120}
              required
              defaultValue={fields?.interval ?? "1"}
            />
          </label>
          <label>
            截止日（含）
            <input
              name="until"
              type="date"
              min={date}
              max={year + "-12-31"}
              defaultValue={fields?.until}
            />
          </label>
          {freq === "WEEKLY" &&
            weekdays.map((day, i) => (
              <label key={day}>
                <input
                  type="checkbox"
                  name="day"
                  value={day}
                  defaultChecked={
                    fields?.byday
                      ? fields.byday.split(",").includes(day)
                      : weekday(date) === i
                  }
                />
                {"一二三四五六日"[i]}
              </label>
            ))}
          {freq === "MONTHLY" && (
            <label>
              每月
              <select
                name="day"
                defaultValue={fields?.bymonthday ?? +date.slice(8)}
              >
                {Array.from({ length: 31 }, (_, i) => (
                  <option key={i}>{i + 1}</option>
                ))}
                <option value="-1">月底</option>
              </select>
            </label>
          )}
        </fieldset>
      )}
    </>
  );
}
