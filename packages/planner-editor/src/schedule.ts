import {
  addDays,
  monday,
  occurs,
  slots,
  validDate,
  validRule,
  type Fields,
} from "./calendar";
import { occurrenceKey, type Entry, type Plan } from "./document";
import {
  assign,
  checked,
  load,
  balanceLabel,
  nl,
  recordEdits,
  replaceLine,
  splice,
  type Edit,
} from "./records";
import {
  checkTitle,
  newId,
  siblingIndent,
  sameTitle,
  tag,
  week,
  type Task,
} from "./tasks";

export type Preview = { text: string; summary: string; details: string[] };
export function occurrences(p: Plan, f: Fields) {
  const dates: string[] = [];
  for (let d = f.from; d <= (f.until || p.year + "-12-31"); d = addDays(d, 1)) {
    if (occurs(f, d)) dates.push(d);
  }
  return dates;
}
export function splitRule(
  p: Plan,
  rule: Entry,
  on: string,
  replacement?: { title: string; fields: Fields },
): Preview {
  const old = rule.f;
  if (
    p.rules.get(old.id) !== rule ||
    !validDate(on) ||
    !on.startsWith(p.year) ||
    !occurs(old, on)
  )
    throw Error("請從規則原始發生日選擇切點");
  const oldDays = occurrences(p, old);
  const future = [...p.exceptions.values()].filter(
    (e) => e.f.rule === old.id && e.f.on >= on,
  );
  const first = oldDays[0] === on;
  const edits: Edit[] = [];
  const details = ["原排程：" + oldDays.filter((d) => d >= on).join("、")];
  if (!first) {
    edits.push(replaceLine(rule, { ...old, until: addDays(on, -1) }));
  }
  if (replacement) {
    const title = sameTitle(rule.title, replacement.title)
      ? rule.title
      : checkTitle(replacement.title);
    const f = assign(old, {
      byday: "",
      bymonthday: "",
      ...replacement.fields,
      from: on,
    });
    f.id = first ? old.id : "r_" + newId();
    if (!first) f.parent = old.id;
    if (!validRule(f, p.year)) throw Error("請檢查頻率、間隔、起點與截止日");
    const days = occurrences(p, f);
    if (!days.length) throw Error("新規則在生效期間沒有排程");
    details.push("新排程：" + days.join("、"));
    if (first) edits.push(replaceLine(rule, f, title));
    else {
      const pos = p.insert.get("rule")!;
      edits.push({
        start: pos,
        end: pos,
        text:
          nl(p) +
          siblingIndent(p, "rule") +
          "- " +
          title +
          " " +
          tag("rule", f),
      });
    }
    const conflicts = future.filter(
      (e) =>
        !occurs(f, e.f.on) ||
        (!first && p.exceptions.has(occurrenceKey(f.id, e.f.on))),
    );
    if (conflicts.length)
      throw Error(
        "例外無法移轉：" +
          conflicts.map((e) => e.f.on + "（第 " + e.line + " 行）").join("、"),
      );
    if (!first)
      for (const e of future)
        edits.push(replaceLine(e, { ...e.f, rule: f.id }));
  } else {
    if (future.length)
      throw Error(
        "停止會使例外失效：" +
          future.map((e) => e.f.on + "（第 " + e.line + " 行）").join("、"),
      );
    if (first) {
      if (rule.end > rule.start + rule.raw.length)
        throw Error("規則含附註，請先在 Source 保留附註");
      if ([...p.rules.values()].some((e) => e.f.parent === old.id))
        throw Error("後續規則仍引用此規則，請保留歷史");
      const start = p.text.lastIndexOf("\n", rule.start - 1) + 1;
      edits.push({ start, end: rule.start + rule.raw.length, text: "" });
    }
  }
  details.push(
    "涉及例外：" +
      (future.map((e) => e.f.on + " " + (e.f.state ?? "待辦")).join("、") ||
        "無"),
  );
  const next = checked(splice(p.text, edits));
  return {
    text: next.text,
    summary: rule.title + " · 自 " + on + (replacement ? " 起變更" : " 起停止"),
    details,
  };
}

export function transfer(
  p: Plan,
  source: string,
  selected: Task[],
  date: string,
  slot: string,
): Preview {
  if (!validDate(date) || !date.startsWith(p.year) || !slots.includes(slot))
    throw Error("請選擇本年度目標日期與時段");
  if (!selected.length) throw Error("請選取待移轉項目");
  const start = monday(source);
  const current = new Map(
    week(p, start).flatMap((d) => d.tasks.map((t) => [t.key, t] as const)),
  );
  const edits: Edit[] = [],
    created: string[] = [],
    log: string[] = [],
    conflicts: string[] = [];
  for (const t of selected) {
    const item = current.get(t.key);
    current.delete(t.key);
    if (
      !item ||
      item.base !== t.base ||
      item.exception !== t.exception ||
      item.done ||
      item.skipped ||
      (item.date === date && item.slot === slot)
    ) {
      conflicts.push(t.key + " 已移動、重複、非待辦或位置未變");
      continue;
    }
    const f = item.base.f;
    if (item.base.kind === "once")
      edits.push(replaceLine(item.base, { ...f, date, slot }));
    else {
      const ex = item.exception;
      const fields = assign(ex?.f ?? { rule: f.id, on: item.on }, {
        moveTo: date === item.on ? "" : date,
        moveSlot: slot === f.slot ? "" : slot,
      });
      if (!ex)
        created.push(siblingIndent(p, "occ") + "- " + tag("occ", fields));
      else if (!ex.title && Object.keys(fields).length === 2) {
        if (ex.end > ex.start + ex.raw.length) {
          conflicts.push(t.key + " 例外有附註，請先處理");
          continue;
        }
        edits.push({
          start: p.text.lastIndexOf("\n", ex.start - 1) + 1,
          end: ex.end,
          text: "",
        });
      } else edits.push(replaceLine(ex, fields));
    }
    log.push(
      "移轉明細：" +
        item.key +
        " · " +
        item.date +
        " " +
        item.slot +
        " → " +
        date +
        " " +
        slot,
    );
  }
  if (conflicts.length) throw Error(conflicts.join("、"));
  if (created.length) {
    const pos = p.insert.get("occ")!;
    edits.push({ start: pos, end: pos, text: nl(p) + created.join(nl(p)) });
  }
  const original = p.weeks.get(start);
  edits.push(
    ...recordEdits(p, "week", original?.title ?? "", { start }, {}, log),
  );
  const next = checked(splice(p.text, edits));
  const details = [...log];
  for (const d of new Set([start, monday(date)])) {
    const after = load(next, d);
    const capacity = next.weeks.get(d)?.f.capacity;
    const limit = capacity === undefined ? "" : `容量 ${capacity} 分，`;
    details.push(
      `${d} 當週預估 ${load(p, d).est} → ${after.est} 分，` +
        `${limit}${balanceLabel(after.balance)}，未估 ${after.unknown} 項`,
    );
  }
  return {
    text: next.text,
    summary: "移轉 " + selected.length + " 項 · 無衝突",
    details,
  };
}
