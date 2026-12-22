import { monday, addDays, type Fields } from "./calendar";
import { parse, sections, type Entry, type Plan } from "./document";
import { goalLabels, weekLabels, type Detail } from "./relations";
import {
  week,
  stats,
  tag,
  checkTitle,
  siblingIndent,
  sameTitle,
} from "./tasks";

export type Edit = { start: number; end: number; text: string };
export const nl = (p: Plan) => (p.text.includes("\r\n") ? "\r\n" : "\n");
export function splice(text: string, edits: Edit[]) {
  // Offsets refer to one immutable revision. A partially applied edit list
  // never reaches the host, even when two operations touch the same line.
  let boundary = text.length;
  const parts: string[] = [];
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (edit.end > boundary || edit.start < 0 || edit.start > edit.end)
      throw Error("修改範圍重疊，請重新選取");
    parts.push(text.slice(edit.end, boundary), edit.text);
    boundary = edit.start;
  }
  return text.slice(0, boundary) + parts.reverse().join("");
}
export function checked(text: string) {
  const plan = parse(text);
  if (!plan.year || plan.errors.length)
    throw Error(
      plan.errors.map((e) => "第 " + e.line + " 行 " + e.message).join("、") ||
        "年度標頭無效",
    );
  return plan;
}
export function replaceLine(e: Entry, f: Fields, title = e.title): Edit {
  const prefix = e.raw.slice(0, e.marker);
  const at = prefix.lastIndexOf(e.title);
  const label =
    title === e.title
      ? prefix
      : e.title
        ? prefix.slice(0, at) + title + prefix.slice(at + e.title.length)
        : prefix + title + " ";
  return {
    start: e.start,
    end: e.start + e.raw.length,
    text: label + tag(e.kind, f) + e.raw.slice(e.raw.trimEnd().length),
  };
}
export function assign(original: Fields, values: Fields) {
  const result = { ...original };
  for (const [key, value] of Object.entries(values)) {
    if (!value) delete result[key];
    else {
      if (/[;=()`\r\n]/.test(value)) throw Error(key + " 含標記分隔符號");
      result[key] = value;
    }
  }
  return result;
}

// Recorded detail offsets locate the value, so the line prefix up to it is
// the child indentation the document already uses for this entry.
function detailIndent(p: Plan, detail?: Detail) {
  if (!detail) return;
  const line = p.text.slice(
    p.text.lastIndexOf("\n", detail.start - 1) + 1,
    detail.start,
  );
  return /^[ \t]*/.exec(line)?.[0];
}

export function recordEdits(
  p: Plan,
  kind: "goal" | "week",
  title: string,
  values: Fields,
  details: Fields,
  extra: string[] = [],
): Edit[] {
  const key = kind === "goal" ? values.id : values.start;
  const old = kind === "goal" ? p.goals.get(key) : p.weeks.get(key);
  const info = old && p.records.get(old);
  const indent = old
    ? p.text.slice(p.text.lastIndexOf("\n", old.start - 1) + 1, old.start)
    : siblingIndent(p, kind);
  const eol = nl(p);
  const f = assign(old?.f ?? {}, values);
  // Replace the parent's bullet with a space, retaining its padding (even
  // tabs) so the first child starts at the parent's actual content column.
  const padding = old && /^[-+*]([ \t]+)/.exec(old.raw)?.[1];
  const child =
    kind === "goal"
      ? (detailIndent(p, info?.details.values().next().value) ??
        indent + " " + (padding ?? " "))
      : indent;
  const name =
    kind === "week" && !title.trim()
      ? ""
      : old && sameTitle(old.title, title)
        ? old.title
        : checkTitle(title);
  const edits: Edit[] = [];
  const lines: string[] = [];
  for (const label of kind === "goal" ? goalLabels : weekLabels) {
    if (!(label in details)) continue;
    const value = details[label];
    if (/[\r\n]/.test(value)) throw Error("具名欄位請使用單行文字");
    const detail = info?.details.get(label);
    if (detail) {
      if (detail.value !== value)
        edits.push({ start: detail.start, end: detail.end, text: value });
    } else if (value) lines.push(label + "：" + value);
  }
  const additions = [...lines, ...extra]
    .map((line) => eol + child + "- " + line)
    .join("");
  if (old) {
    const edit = replaceLine(old, f, name);
    edit.text += additions;
    edits.push(edit);
  } else {
    const heading = kind === "week" ? p.headings.get(key) : undefined;
    const pos = heading ?? p.insert.get(kind);
    const offset = pos ?? p.insert.get("rule")!;
    const line =
      indent + "- " + (name ? name + " " : "") + tag(kind, f) + additions;
    const body =
      (kind === "week" && heading === undefined ? "### " + key + eol : "") +
      line;
    if (pos !== undefined)
      edits.push({ start: offset, end: offset, text: eol + body + eol });
    else {
      // Insert before the first required section, outside any trailing fence.
      const before = p.text.lastIndexOf("\n", offset - 1) + 1;
      edits.push({
        start: before,
        end: before,
        text: "## " + sections[kind] + eol + eol + body + eol + eol,
      });
    }
  }
  return edits;
}
export function saveRecord(
  p: Plan,
  kind: "goal" | "week",
  title: string,
  values: Fields,
  details: Fields,
  snapshot = false,
) {
  const extra: string[] = [];
  if (snapshot) {
    const s = load(p, values.start);
    extra.push(
      "已存摘要：預估 " +
        s.est +
        " 分（未估 " +
        s.unknown +
        " 項），實耗 " +
        s.actual +
        " 分，完成 " +
        s.done +
        "/" +
        s.total +
        "，移轉 " +
        s.transferred +
        " 項",
    );
  }
  const text = splice(
    p.text,
    recordEdits(p, kind, title, values, details, extra),
  );
  if (kind === "goal") {
    // A syntactically valid sibling is still a lost field. Verify ownership
    // before committing, including fields not changed by this edit.
    const next = checked(text);
    const goal = next.goals.get(values.id);
    const saved = goal && next.records.get(goal);
    const old = p.goals.get(values.id);
    const before = old && p.records.get(old);
    for (const label of goalLabels) {
      const expected =
        details[label] ?? before?.details.get(label)?.value ?? "";
      if (!saved || (saved.details.get(label)?.value ?? "") !== expected)
        throw Error("目標欄位無法保留，請檢查原文縮排：" + label);
    }
  }
  return text;
}
export function load(p: Plan, date: string, days = week(p, date)) {
  const result = stats(days);
  const record = p.weeks.get(monday(date));
  const capacity = record?.f.capacity;
  return {
    ...result,
    transferred: record ? p.records.get(record)!.transfers.length : 0,
    balance: capacity === undefined ? undefined : +capacity - result.est,
  };
}
export function balanceLabel(balance?: number) {
  return balance === undefined
    ? "未填容量"
    : balance < 0
      ? "超出 " + -balance + " 分"
      : "可再排 " + balance + " 分";
}
export function progress(f: Fields) {
  return !f.target || !f.current
    ? "未填"
    : f.current +
        " / " +
        f.target +
        " " +
        (f.unit ?? "") +
        "（" +
        Math.round((+f.current / +f.target) * 10000) / 100 +
        "%）";
}
export function overview(p: Plan) {
  const groups = Array.from({ length: 12 }, () => ({
    total: 0,
    done: 0,
    skipped: 0,
  }));
  const year = { total: 0, done: 0, skipped: 0 };
  for (
    let day = monday(p.year + "-01-01");
    day <= p.year + "-12-31";
    day = addDays(day, 7)
  ) {
    for (const d of week(p, day)) {
      const month = groups[+d.day.slice(5, 7) - 1];
      for (const t of d.tasks) {
        if (t.skipped) {
          month.skipped++;
          year.skipped++;
        } else {
          month.total++;
          year.total++;
          if (t.done) {
            month.done++;
            year.done++;
          }
        }
      }
    }
  }
  return { groups, year };
}
