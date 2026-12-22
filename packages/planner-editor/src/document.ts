import {
  goalLabels,
  weekLabels,
  recordInfo,
  validateRecord,
  validateRelations,
  type RecordInfo,
} from "./relations";
import { scan, items } from "./lists";
import {
  occurs,
  slots,
  today,
  validDate,
  validRule,
  type Fields,
} from "./calendar";

export const sections = {
  rule: "固定任務規則",
  once: "單次任務",
  occ: "實例狀態與例外",
  goal: "年度目標",
  week: "週計畫",
};
const required = ["rule", "once", "occ"] as const;
export type Kind = keyof typeof sections;
export type Entry = {
  kind: Kind;
  f: Fields;
  title: string;
  done: boolean;
  start: number;
  end: number;
  line: number;
  raw: string;
  marker: number;
};
export type Diagnostic = { line: number; message: string };
export const occurrenceKey = (rule: string, on: string) => rule + "/" + on;
export function template(year: string, zone: string, original = "") {
  const nl = original.includes("\r\n") ? "\r\n" : "\n";
  return (
    [
      "> sn-yearly-planner:v1 year=" +
        year +
        " timezone=" +
        zone +
        " week-start=MO",
      "# " + year + " 年度計畫",
      ...required.map((k) => "## " + sections[k]),
      "",
    ].join(nl + nl) + (original ? "## 原筆記" + nl + nl + original : "")
  );
}
function fields(source: string): Fields | undefined {
  const result: Fields = Object.create(null);
  for (const pair of source.split(";")) {
    const match = /^([a-zA-Z][\w-]*)=([^=;()`\r\n]+)$/.exec(pair);
    if (!match || match[2].trim() !== match[2] || match[1] in result) return;
    result[match[1]] = match[2];
  }
  return result;
}
function invalid(e: Entry, year: string) {
  const { kind, f, done, title } = e;
  const date = (d: string) => validDate(d) && d.startsWith(year);
  for (const k of ["actual", "est"])
    if (f[k] && (!/^\d+$/.test(f[k]) || !Number.isSafeInteger(+f[k])))
      return k + " 須為非負整數";
  if (f.priority && !/^[123]$/.test(f.priority)) return "priority 須為 1–3";
  if (kind !== "once" && f.depends) return "只有單次任務可設定 depends";
  if (kind === "goal" || kind === "week") return validateRecord(e, year);
  if (f.completed && !validDate(f.completed)) return "完成日期無效";
  if (kind === "occ") {
    if (f.id || f.date || f.slot || f.freq || f.anchor)
      return "例外請使用 rule、on、moveTo、moveSlot";
    if (
      !f.rule ||
      !date(f.on) ||
      (f.moveTo && !date(f.moveTo)) ||
      (f.moveSlot && !slots.includes(f.moveSlot))
    )
      return "請檢查 rule、on、moveTo 與 moveSlot";
    if (
      (f.state && !["done", "skipped"].includes(f.state)) ||
      (f.state === "done") !== !!f.completed
    )
      return "狀態與完成日不一致";
  } else {
    if (f.state || f.moveTo || f.moveSlot || f.on || f.rule)
      return "只有例外可設定實例狀態";
    if (kind === "rule" && (f.date || f.completed || f.actual))
      return "請將完成日與實耗記在例外";
    if (
      kind === "once" &&
      (f.freq ||
        f.byday ||
        f.bymonthday ||
        f.anchor ||
        f.interval ||
        f.from ||
        f.until)
    )
      return "單次任務不支援循環欄位";
    if (!title || !slots.includes(f.slot)) return "請填入名稱與有效時段";
    if (
      !f.id ||
      !(kind === "once" ? /^o_[\w-]{1,64}$/ : /^r_[\w-]{1,64}$/).test(f.id)
    )
      return "請填入有效的唯一 ID";
    if (kind === "rule" && (!validRule(f, year) || /^\[[ xX]\]/.test(title)))
      return "請檢查頻率、起點、間隔與生效日期";
    if (kind === "once" && (!date(f.date) || (!done && f.completed)))
      return "請檢查年度、日期、勾選與完成日";
  }
}
function group(map: Map<string, Entry[]>, key: string, entry: Entry) {
  const list = map.get(key) ?? [];
  list.push(entry);
  map.set(key, list);
}
export function parse(text: string) {
  const errors: Diagnostic[] = [];
  const error = (line: number, message: string) =>
    errors.push({ line, message });
  const rules = new Map<string, Entry>(),
    once = new Map<string, Entry>(),
    exceptions = new Map<string, Entry>();
  const moved = new Map<string, Entry[]>(),
    scheduled = new Map<string, Entry[]>();
  const insert = new Map<Kind, number>();
  const ends = new Map<Kind, number>();
  const goals = new Map<string, Entry>(),
    weeks = new Map<string, Entry>();
  const records = new Map<Entry, RecordInfo>();
  const headings = new Map<string, number>();
  const warnings: Diagnostic[] = [];
  const doc = {
    goals,
    weeks,
    records,
    headings,
    warnings,
    text,
    year: "",
    zone: "",
    errors,
    rules,
    once,
    exceptions,
    moved,
    scheduled,
    insert,
    ends,
  };
  const { blocks, runs } = scan(text);
  const headers = blocks.filter(
    (b) =>
      b.type === "blockquote" &&
      /^>\s*sn-yearly-planner:/.test(
        text.slice(b.position!.start.offset!, b.position!.end.offset!),
      ),
  );
  if (!headers.length) {
    if (/^\s*>?\s*sn-yearly-planner\b/.test(text))
      error(1, "請修復年度計畫標頭");
    return doc;
  }
  const header = headers[0].position!;
  const match =
    /^> sn-yearly-planner:v1 year=(19\d\d|20\d\d|2100) timezone=([A-Za-z0-9_+./-]+) week-start=MO[ \t]*$/.exec(
      text.slice(header.start.offset, header.end.offset),
    );
  if (!match || headers.length !== 1 || headers[0] !== blocks[0]) {
    error(
      header.start.line,
      "第一個區塊必須為唯一的 v1 標頭，請檢查版本、年度與時區",
    );
    return doc;
  }
  doc.year = match[1];
  doc.zone = match[2];
  try {
    today(doc.zone);
  } catch {
    error(header.start.line, "請使用有效的 IANA 時區");
  }
  let kind: Kind | undefined;
  let open: Kind | undefined;
  let weekHeading: string | undefined;
  let info: RecordInfo | undefined;
  function detail(
    record: RecordInfo,
    raw: string,
    at: number,
    line: number,
    labels: string[],
  ) {
    const m = /^[-*+]\s+([^：:]+)[：:][ \t]*(.*)$/.exec(raw);
    if (!m) return;
    const [, name, value] = m;
    if (name === "移轉明細") record.transfers.push(value);
    if (name === "已存摘要") record.snapshots.push(value);
    if (!labels.includes(name)) return;
    if (record.details.has(name)) error(line, "重複欄位 " + name);
    record.details.set(name, {
      start: at + raw.length - value.length,
      end: at + raw.length,
      value,
    });
  }
  for (const block of blocks) {
    const pos = block.position!;
    if (block.type === "heading") {
      if (block.depth <= 2 && open && !ends.has(open))
        ends.set(open, pos.start.offset!);
      const heading = text.slice(pos.start.offset, pos.end.offset).trim();
      info = undefined;
      if (kind === "week" && block.depth === 3) {
        weekHeading = heading.slice(4).trim();
        if (headings.has(weekHeading)) error(pos.start.line, "重複週標題");
        headings.set(weekHeading, pos.end.offset!);
        continue;
      }
      // Only an H2 or H1 ends a section; nested headings keep its context.
      if (block.depth > 2) continue;
      weekHeading = undefined;
      kind =
        block.depth === 2
          ? (Object.keys(sections) as Kind[]).find(
              (k) => heading === "## " + sections[k],
            )
          : undefined;
      if (kind) {
        if (insert.has(kind))
          error(pos.start.line, "重複的章節 " + sections[kind]);
        insert.set(kind, pos.end.offset!);
      }
      if (block.depth <= 2) open = kind;
      continue;
    }
    if (!kind || block.type !== "list") continue;
    for (const { item, start, end } of items(text, block, runs)) {
      const content = text.slice(start.offset, end.offset);
      const raw = content.split(/\r?\n/, 1)[0];
      let marker = raw.indexOf("`"); // Plain rows have a single code span.
      if (item) {
        const para = item.children[0];
        if (para?.type !== "paragraph") continue;
        const code = para.children.find(
          (n) =>
            n.type === "inlineCode" &&
            n.position?.start.line === start.line &&
            n.position?.end.line === start.line &&
            raw.slice(n.position.end.offset! - start.offset!).trim() === "",
        );
        if (
          !code ||
          code.type !== "inlineCode" ||
          !code.value.startsWith("@yp-")
        ) {
          if (kind === "week" && info)
            detail(info, raw, start.offset!, start.line, weekLabels);
          if (/`@yp-(once|rule|occ|goal|week)\([^`]*$/.test(raw))
            error(start.line, "請補齊行尾標記");
          continue;
        }
        marker = code.position!.start.offset! - start.offset!;
      }
      const tag = /^`@yp-(once|rule|occ|goal|week)\((.*)\)`[ \t]*$/.exec(
        raw.slice(marker),
      );
      const f = tag && fields(tag[2]);
      const prefix = raw.slice(0, marker);
      const label =
        kind === "once"
          ? /^[-+*]\s+\[([ xX])\]\s+(.+?)\s+$/.exec(prefix)
          : /^[-+*]\s+()(?:(.+?)\s+)?$/.exec(prefix);
      if (!tag || tag[1] !== kind || !f || !label) {
        error(start.line, "請檢查清單、所屬章節、標記格式或重複欄位");
        continue;
      }
      // CommonMark includes lazy continuation paragraphs in a list item.
      // Copy/delete owns only indented children, never adjacent free prose.
      const freeText = content.search(/\r?\n(?=[^\s])/);
      const entry: Entry = {
        kind,
        f,
        title: label[2]?.trim() ?? "",
        done: !!label[1].trim(),
        line: start.line,
        start: start.offset!,
        end: freeText < 0 ? end.offset! : start.offset! + freeText,
        raw,
        marker,
      };
      const problem = invalid(entry, doc.year);
      if (problem) {
        error(start.line, problem);
        continue;
      }
      if (kind === "week" || kind === "goal") {
        const record = recordInfo();
        records.set(entry, record);
        if (kind === "week") {
          if (weekHeading !== f.start)
            error(entry.line, "請將週紀錄放在 ### " + f.start + " 下");
          if (weeks.has(f.start)) error(entry.line, "重複週紀錄 " + f.start);
          weeks.set(f.start, entry);
          info = record;
        } else {
          if (goals.has(f.id)) error(entry.line, "重複 ID " + f.id);
          goals.set(f.id, entry);
          for (const child of item?.children ?? []) {
            if (child.type !== "list") continue;
            for (const detailItem of child.children) {
              const pos = detailItem.position!;
              detail(
                record,
                text
                  .slice(pos.start.offset, pos.end.offset)
                  .split(/\r?\n/, 1)[0],
                pos.start.offset!,
                pos.start.line,
                goalLabels,
              );
            }
          }
        }
        continue;
      }
      const key = kind === "occ" ? occurrenceKey(f.rule, f.on) : f.id;
      const index =
        kind === "once" ? once : kind === "rule" ? rules : exceptions;
      if (index.has(key)) error(start.line, "重複 ID 或原始鍵 " + key);
      index.set(key, entry);
      if (kind === "once") group(scheduled, f.date, entry);
      if (kind === "occ" && f.moveTo && f.moveTo !== f.on)
        group(moved, f.moveTo, entry);
    }
  }
  if (open && !ends.has(open)) ends.set(open, text.length);
  validateRelations(doc);
  for (const k of required)
    if (!insert.has(k)) error(1, "缺少 ## " + sections[k]);
  for (const { f, line } of exceptions.values()) {
    const rule = rules.get(f.rule);
    if (!rule || !occurs(rule.f, f.on))
      error(line, "原規則未在 on 當日發生，請檢查 rule 與 on");
  }
  return doc;
}
export type Plan = ReturnType<typeof parse>;
