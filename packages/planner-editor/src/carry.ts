import { addDays, validDate, type Fields } from "./calendar";
import { template, type Entry, type Plan } from "./document";
import { checked, nl, replaceLine } from "./records";
import { refs } from "./relations";
import { newId } from "./tasks";

// Advance by whole cycles only. For a long interval the most recent
// equivalent anchor may predate the previous year.
export function advanceAnchor(f: Fields, from: string) {
  if (f.freq === "MONTHLY") {
    const serial = (s: string) => +s.slice(0, 4) * 12 + +s.slice(5, 7) - 1;
    const month =
      serial(from) - ((serial(from) - serial(f.anchor)) % +f.interval);
    return (
      Math.floor(month / 12) +
      "-" +
      String((month % 12) + 1).padStart(2, "0") +
      "-01"
    );
  }
  const step = +f.interval * (f.freq === "WEEKLY" ? 7 : 1);
  const days = (Date.parse(from) - Date.parse(f.anchor)) / 86400000;
  return addDays(from, -(days % step));
}
export function carry(p: Plan, ids: string[]) {
  if (!ids.length) throw Error("請選取規則或未完成單次任務");
  const year = String(+p.year + 1),
    from = year + "-01-01";
  if (+year > 2100) throw Error("下一年度超出 2100");
  const selected = new Set(ids);
  const tasks: Entry[] = [],
    goals = new Set<string>(),
    missing: string[] = [];
  for (const id of selected) {
    const e = p.once.get(id) ?? p.rules.get(id);
    if (!e || e.done) throw Error("項目已變更 " + id);
    tasks.push(e);
    for (const ref of refs(e))
      if (!selected.has(ref)) missing.push(id + " → " + ref);
    let goal = e.f.goal;
    while (goal && !goals.has(goal)) {
      goals.add(goal);
      goal = p.goals.get(goal)!.f.parent;
    }
  }
  if (missing.length) throw Error("缺少前置任務：" + missing.join("、"));
  const mapping = new Map<string, string>();
  for (const id of goals) mapping.set(id, "g_" + newId());
  for (const e of tasks)
    mapping.set(e.f.id, (e.kind === "once" ? "o_" : "r_") + newId());
  const eol = nl(p);
  function copy(e: Entry) {
    const f: Fields = { ...e.f, id: mapping.get(e.f.id)! };
    if (f.goal) f.goal = mapping.get(f.goal)!;
    if (f.parent && mapping.has(f.parent)) f.parent = mapping.get(f.parent)!;
    else delete f.parent;
    delete f.actual;
    delete f.completed;
    if (e.kind === "goal") {
      f.period = year + f.period.slice(4);
      delete f.current;
    } else if (e.kind === "once") {
      if (f.depends)
        f.depends = refs(e)
          .map((id) => mapping.get(id)!)
          .join(",");
      f.date = year + f.date.slice(4);
      if (!validDate(f.date)) f.date = year + "-02-28";
    } else {
      f.anchor = advanceAnchor(f, from);
      f.from = from;
      delete f.until;
    }
    // Keep each copied item's original indentation and nested Markdown.
    const indent = p.text.slice(
      p.text.lastIndexOf("\n", e.start - 1) + 1,
      e.start,
    );
    return (
      indent +
      replaceLine(e, f).text +
      p.text.slice(e.start + e.raw.length, e.end)
    );
  }
  let text = template(year, p.zone).replaceAll("\n", eol);
  function fill(heading: string, entries: Entry[]) {
    if (entries.length)
      text = text.replace(
        "## " + heading,
        () => "## " + heading + eol + entries.map(copy).join(eol),
      );
  }
  if (goals.size) {
    text = text.replace(
      "## 固定任務規則",
      "## 年度目標" + eol + eol + "## 固定任務規則",
    );
    fill(
      "年度目標",
      [...p.goals.values()].filter((e) => goals.has(e.f.id)),
    );
  }
  fill(
    "固定任務規則",
    tasks.filter((e) => e.kind === "rule"),
  );
  fill(
    "單次任務",
    tasks.filter((e) => e.kind === "once"),
  );
  const draft = checked(text);
  if (draft.goals.size + draft.rules.size + draft.once.size !== mapping.size)
    throw Error("縮排使部分項目無法辨識，請檢查原文");
  return { text, mapping };
}
