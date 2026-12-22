import { addDays, monday, occurs, today, type Fields } from "./calendar";
import { occurrenceKey, parse, type Entry, type Plan, type Kind } from "./document";

export type Task = {
  key: string;
  base: Entry;
  exception?: Entry;
  on: string;
  date: string;
  slot: string;
  title: string;
  done: boolean;
  skipped: boolean;
  completed?: string;
  est?: number;
  actual?: number;
};
export type TaskSelection = {
  date: string;
  slot: string;
  task?: Task;
};
export function createTaskDraft(plan: Plan, { date, slot, task }: TaskSelection) {
  return {
    plan,
    task,
    date,
    slot,
    title: task?.title ?? "",
    est: task?.est?.toString() ?? "",
    actual: task?.actual?.toString() ?? "",
    freq: "",
    interval: "1",
    until: "",
    days: undefined as string[] | undefined,
    monthDay: "",
    goal: task?.base.f.goal ?? "",
    priority: task?.base.f.priority ?? "",
    depends: task?.base.f.depends?.split(",") ?? [],
  };
}
export type TaskDraft = ReturnType<typeof createTaskDraft>;

function project(base: Entry, on: string, exception?: Entry): Task {
  const f = base.f,
    ex = exception?.f;
  const actual = ex?.actual ?? f.actual;
  return {
    base,
    exception,
    on,
    key: base.kind === "once" ? f.id : occurrenceKey(f.id, on),
    title: exception?.title || base.title,
    date: ex?.moveTo ?? on,
    slot: ex?.moveSlot ?? f.slot,
    done: base.done || ex?.state === "done",
    skipped: ex?.state === "skipped",
    completed: ex?.completed ?? f.completed,
    est: f.est ? +f.est : undefined,
    actual: actual ? +actual : undefined,
  };
}
export function week(plan: Plan, date: string) {
  const start = monday(date);
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(start, i);
    const tasks: Task[] = [];
    if (day.startsWith(plan.year) && !plan.errors.length) {
      for (const item of plan.scheduled.get(day) ?? [])
        tasks.push(project(item, day));
      for (const rule of plan.rules.values()) {
        if (!occurs(rule.f, day)) continue;
        const ex = plan.exceptions.get(occurrenceKey(rule.f.id, day));
        if (!ex?.f.moveTo || ex.f.moveTo === day)
          tasks.push(project(rule, day, ex));
      }
      for (const ex of plan.moved.get(day) ?? [])
        tasks.push(project(plan.rules.get(ex.f.rule)!, ex.f.on, ex));
    }
    return { day, tasks };
  });
}
export function stats(days: ReturnType<typeof week>) {
  const tasks = days.flatMap((d) => d.tasks);
  const active = tasks.filter((t) => !t.skipped);
  return {
    total: active.length,
    done: active.filter((t) => t.done).length,
    skipped: tasks.length - active.length,
    est: active.reduce((n, t) => n + (t.est ?? 0), 0),
    remaining: active.reduce((n, t) => n + (t.done ? 0 : (t.est ?? 0)), 0),
    unknown: active.filter((t) => t.est === undefined).length,
    actual: active.reduce((n, t) => n + (t.actual ?? 0), 0),
  };
}

// Android's emulator gateway can serve the editor outside a secure context.
export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}
export function tag(kind: Kind, f: Fields) {
  return (
    "`@yp-" +
    kind +
    "(" +
    Object.entries(f)
      .map(([k, v]) => k + "=" + v)
      .join(";") +
    ")`"
  );
}
// Match the section's first list item when prepending. The section end
// fallback cannot absorb indented blocks into the new item.
function listIndent(text: string, pos: number) {
  return (
    /^(?:[ \t]*\r?\n)*([ ]{0,3})[-+*][ \t]+\S/.exec(text.slice(pos))?.[1] ?? ""
  );
}
function safe(
  plan: Plan,
  kind: Kind,
  f: Fields,
  text: string,
  start: number,
  indent: string,
  line: string,
) {
  const parsed = parse(text);
  const index =
    kind === "once"
      ? parsed.once
      : kind === "rule"
        ? parsed.rules
        : parsed.exceptions;
  const added = index.get(
    kind === "occ" ? occurrenceKey(f.rule!, f.on!) : f.id!,
  );
  if (!added) return false;
  const counts = [plan.once.size, plan.rules.size, plan.exceptions.size];
  counts[kind === "once" ? 0 : kind === "rule" ? 1 : 2]++;
  return (
    parsed.errors.length === plan.errors.length &&
    added.start === start + indent.length &&
    added.end === start + indent.length + line.length &&
    remove(text, added) === plan.text &&
    [parsed.once.size, parsed.rules.size, parsed.exceptions.size].every(
      (n, i) => n === counts[i],
    )
  );
}
export function siblingIndent(plan: Plan, kind: Kind) {
  const entries =
    kind === "once"
      ? plan.once
      : kind === "goal"
        ? plan.goals
        : kind === "week"
          ? plan.weeks
          : kind === "rule"
            ? plan.rules
            : plan.exceptions;
  const first = entries.values().next().value as Entry | undefined;
  if (!first) return "";
  return plan.text.slice(
    plan.text.lastIndexOf("\n", first.start - 1) + 1,
    first.start,
  );
}
function insert(plan: Plan, kind: Kind, title: string, f: Fields) {
  const nl = plan.text.includes("\r\n") ? "\r\n" : "\n";
  const line =
    "- " +
    (kind === "once" ? "[ ] " : "") +
    (title ? title + " " : "") +
    tag(kind, f);
  const heading = plan.insert.get(kind)!;
  const indent = listIndent(plan.text, heading);
  const head =
    plan.text.slice(0, heading) + nl + indent + line + plan.text.slice(heading);
  if (safe(plan, kind, f, head, heading + nl.length, indent, line)) return head;
  const end = plan.ends.get(kind)!;
  const before = plan.text.slice(0, end);
  const after = plan.text.slice(end);
  const lead = before.endsWith("\n") ? "" : nl;
  // At EOF, preserve whether the note ended with a newline so deleting the
  // inserted entry restores the original text byte-for-byte.
  const trail = after || before.endsWith("\n") ? nl : "";
  const tail = before + lead + line + trail + after;
  if (safe(plan, kind, f, tail, end + lead.length, "", line)) return tail;
  throw Error("無法在不影響既有內容的情況下新增任務");
}
export function checkTitle(value: string) {
  if (!value.trim() || /[\r\n`]/.test(value))
    throw Error("請輸入單行名稱，避免反引號");
  // A rule or exception title starts a Markdown list paragraph. A new
  // block here would hide the trailing marker from the next parse.
  if (/^(?:[>#<]|(?:[-*+]|\d+[.)])(?:\s|$)|~~~)/.test(value.trim()))
    throw Error("名稱開頭請避免 Markdown 區塊語法");
  return value.trim();
}
// A parsed title may contain Markdown block syntax or backticks that the
// editor rejects as new input. Compare through one predicate so every write
// path treats an unchanged parsed title the same way.
export function sameTitle(parsed: string, input: string) {
  return input.trim() === parsed;
}
export function addTask(
  plan: Plan,
  kind: "once" | "rule",
  title: string,
  f: Fields,
) {
  return insert(plan, kind, checkTitle(title), {
    id: (kind === "once" ? "o_" : "r_") + newId(),
    ...f,
  });
}
function remove(text: string, e: Entry) {
  const after = text.slice(e.end);
  // Remove the whole line including its indentation. e.start points at the
  // list marker, not at the whitespace before it.
  const start = text.lastIndexOf("\n", e.start - 1) + 1;
  const before = text.slice(0, start);
  // Remove the separator before the line, not the one after it. The latter
  // belongs to the following block, and at EOF there is no following newline
  // to absorb the removal.
  if (before.endsWith("\r\n")) return before.slice(0, -2) + after;
  if (before.endsWith("\n")) return before.slice(0, -1) + after;
  return before + after.replace(/^\r?\n/, "");
}
export type Change =
  | { type: "toggle" | "skip" | "delete" | "copy" }
  | {
      type: "edit";
      title: string;
      date: string;
      slot: string;
      est: string;
      actual: string;
      links?: Fields;
    };
function put(f: Fields, key: string, value?: string) {
  if (value) f[key] = value;
  else delete f[key];
}
export function change(plan: Plan, t: Task, action: Change) {
  const once = t.base.kind === "once";
  const e = once ? t.base : t.exception;
  if (
    (once ? plan.once : plan.rules).get(t.base.f.id) !== t.base ||
    (!once && plan.exceptions.get(t.key) !== t.exception)
  )
    throw Error("任務已變更，請重新選取");
  const f: Fields = e ? { ...e.f } : { rule: t.base.f.id, on: t.on };
  let title = e?.title ?? "";
  let done = t.done;
  switch (action.type) {
    case "delete":
      if (!once) throw Error("循環任務請使用略過");
      if (
        [...plan.once.values()].some((item) =>
          item.f.depends?.split(",").includes(f.id),
        )
      )
        throw Error("有其他任務依賴此項目");
      return remove(plan.text, t.base);
    case "copy": {
      if (!once) throw Error("僅能複製單次任務");
      const copy = plan.text
        .slice(t.base.start, t.base.end)
        .replace(/^([-+*]\s+)\[[xX]\]/, "$1[ ]");
      f.id = "o_" + newId();
      delete f.completed;
      delete f.actual;
      const nl = plan.text.includes("\r\n") ? "\r\n" : "\n";
      const indent = plan.text.slice(
        plan.text.lastIndexOf("\n", t.base.start - 1) + 1,
        t.base.start,
      );
      return (
        plan.text.slice(0, t.base.end) +
        nl +
        indent +
        copy.slice(0, t.base.marker) +
        tag("once", f) +
        copy.slice(t.base.raw.trimEnd().length) +
        plan.text.slice(t.base.end)
      );
    }
    case "toggle":
      if (t.skipped) throw Error("請先恢復任務");
      done = !done;
      if (
        once &&
        done &&
        f.depends?.split(",").some((id) => !plan.once.get(id)?.done)
      )
        throw Error("請先完成前置任務");
      put(f, "completed", done ? today(plan.zone) : undefined);
      if (!once) put(f, "state", done ? "done" : undefined);
      break;
    case "skip":
      if (once || done) throw Error("完成後不可略過");
      put(f, "state", t.skipped ? undefined : "skipped");
      break;
    case "edit":
      title = sameTitle(t.title, action.title)
        ? title
        : checkTitle(action.title);
      if (once) {
        f.date = action.date;
        f.slot = action.slot;
        put(f, "est", action.est);
        if (action.links)
          for (const k of ["goal", "depends", "priority"])
            put(f, k, action.links[k]);
      } else {
        if (title === t.base.title) title = "";
        put(f, "moveTo", action.date === t.on ? undefined : action.date);
        put(
          f,
          "moveSlot",
          action.slot === t.base.f.slot ? undefined : action.slot,
        );
      }
      put(f, "actual", action.actual);
  }
  if (!once && !title && Object.keys(f).length === 2) {
    if (e && e.end > e.start + e.raw.length)
      throw Error("例外含附註，請在 Source 手動保留附註並移除標記");
    return e ? remove(plan.text, e) : plan.text;
  }
  if (!e) return insert(plan, "occ", title, f);
  let prefix = e.raw.slice(0, e.marker);
  if (once && done !== t.done)
    prefix = prefix.replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
  if (title !== e.title) {
    const at = prefix.lastIndexOf(e.title);
    prefix = e.title
      ? prefix.slice(0, at) + title + prefix.slice(at + e.title.length)
      : prefix + title + " ";
  }
  const line = prefix + tag(e.kind, f) + e.raw.slice(e.raw.trimEnd().length);
  return (
    plan.text.slice(0, e.start) + line + plan.text.slice(e.start + e.raw.length)
  );
}
