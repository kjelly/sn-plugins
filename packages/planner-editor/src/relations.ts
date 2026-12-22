import { addDays, monday, validDate } from "./calendar";
import type { Entry, Plan } from "./document";

export const goalLabels = ["成功條件", "資源", "方法"];
export const weekLabels = [
  "方法",
  "資源",
  "實際成果",
  "落差原因",
  "下週調整",
  "回顧",
];
export type Detail = { start: number; end: number; value: string };
export type RecordInfo = {
  details: Map<string, Detail>;
  transfers: string[];
  snapshots: string[];
};
export function recordInfo(): RecordInfo {
  return { details: new Map(), transfers: [], snapshots: [] };
}
export function refs(entry: Entry) {
  return entry.f.depends?.split(",") ?? [];
}
export function blocked(plan: Plan, entry: Entry) {
  return refs(entry).filter((id) => !plan.once.get(id)?.done);
}

function months(period: string) {
  const suffix = period.slice(5);
  if (!suffix) return [1, 12];
  if (suffix.startsWith("Q")) return [+suffix[1] * 3 - 2, +suffix[1] * 3];
  return [+suffix, +suffix];
}
export function validateRecord(entry: Entry, year: string) {
  const { f, kind, title } = entry;
  if (kind === "week") {
    if (
      !validDate(f.start) ||
      monday(f.start) !== f.start ||
      f.start > year + "-12-31" ||
      addDays(f.start, 6) < year + "-01-01"
    )
      return "start 必須是與本年相交的週一";
    if (
      f.capacity &&
      (!/^\d+$/.test(f.capacity) || !Number.isSafeInteger(+f.capacity))
    )
      return "容量必須是非負整數";
    return;
  }
  if (!title || !f.id || !/^[\w-]{1,64}$/.test(f.id))
    return "請填寫目標名稱及唯一 ID";
  if (
    !f.period ||
    !f.period.startsWith(year) ||
    !/^\d{4}(-Q[1-4]|-0[1-9]|-1[0-2])?$/.test(f.period)
  )
    return "目標期間應為本年、季或月";
  for (const k of ["current", "target"]) {
    if (f[k] && (!/^-?\d+(\.\d+)?$/.test(f[k]) || !Number.isFinite(+f[k])))
      return k + " 必須是數字";
  }
  if (f.target && +f.target <= 0) return "target 必須大於零";
}

export function validateRelations(plan: Plan) {
  const { goals, weeks, rules, once } = plan;
  const issue = (entry: Entry, message: string) =>
    plan.errors.push({ line: entry.line, message });
  for (const e of [...once.values(), ...rules.values(), ...weeks.values()]) {
    if (e.f.goal && !goals.has(e.f.goal)) issue(e, "找不到目標 " + e.f.goal);
  }
  for (const e of goals.values()) {
    if (once.has(e.f.id) || rules.has(e.f.id)) issue(e, "重複 ID " + e.f.id);
    const parent = goals.get(e.f.parent);
    if (parent) {
      const [a, b] = months(parent.f.period),
        [c, d] = months(e.f.period);
      if (a > c || b < d) issue(e, "上層目標未涵蓋子目標期間");
    }
  }
  // Explicit stack keeps long, hand-edited dependency chains safe.
  function graph(
    index: Map<string, Entry>,
    edges: (e: Entry) => string[],
    label: string,
  ) {
    const visiting = new Set<string>(),
      finished = new Set<string>();
    for (const root of index.values()) {
      const stack = [{ e: root, exit: false }];
      while (stack.length) {
        const { e, exit } = stack.pop()!,
          id = e.f.id;
        if (exit) {
          visiting.delete(id);
          finished.add(id);
          continue;
        }
        if (finished.has(id)) continue;
        visiting.add(id);
        stack.push({ e, exit: true });
        const ids = edges(e);
        if (new Set(ids).size !== ids.length) issue(e, label + "重複");
        for (const key of ids) {
          const next = index.get(key);
          if (!next) issue(e, label + "失效 " + key);
          else if (visiting.has(key)) issue(e, label + "循環 " + key);
          else if (!finished.has(key)) stack.push({ e: next, exit: false });
        }
      }
    }
  }
  graph(goals, (e) => (e.f.parent ? [e.f.parent] : []), "上層目標");
  graph(once, refs, "前置任務");
  for (const e of once.values()) {
    if (e.done && blocked(plan, e).length)
      plan.warnings.push({
        line: e.line,
        message: e.title + " 已勾選，但仍有未完成的前置任務",
      });
  }
}
