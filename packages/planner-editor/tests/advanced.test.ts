import { test, expect } from "bun:test";
import { sample } from "./sample";
import { parse, template } from "../src/document";
import { checked, load, overview, progress, saveRecord } from "../src/records";
import { change, week } from "../src/tasks";
import { transfer, splitRule, occurrences } from "../src/schedule";
import { carry } from "../src/carry";
import { blocked } from "../src/relations";
import { occurs } from "../src/calendar";
const start = "2030-01-07";
test("weekly load, independent goal progress and immutable summary", () => {
  const p = checked(sample.replace("target=12", "target=12;current=3"));
  expect(progress(p.goals.get("g1")!.f)).toContain("25%");
  expect(load(p, start)).toMatchObject({
    balance: 15,
    total: 3,
    done: 1,
    est: 105,
    remaining: 75,
    actual: 25,
  });
  const snap = checked(
    saveRecord(
      p,
      "week",
      "第一節",
      { start, capacity: "90" },
      { 實際成果: "已完成", 方法: "校對" },
      true,
    ),
  );
  expect(load(snap, start).balance).toBe(-15);
  const t = week(snap, start)[2].tasks[0];
  const preview = transfer(snap, start, [t], "2030-01-15", "PM");
  expect(preview.details.join("\n")).toContain("容量 90 分，可再排 15 分");
  const moved = checked(preview.text);
  expect(moved.text).toContain("已存摘要：預估 105 分");
  expect(moved.text).toContain("方法：校對");
  expect(load(moved, start)).toMatchObject({
    total: 2,
    est: 75,
    transferred: 1,
  });
  expect(load(moved, "2030-01-15").total).toBe(3);
  expect(() => transfer(moved, start, [t], "2030-01-15", "PM")).toThrow();
  expect(overview(moved).year.total).toBe(overview(p).year.total);
});
test("create optional sections, keep unrelated text and update only named fields", () => {
  const raw = template("2030", "UTC", "附註").replaceAll("\n", "\r\n");
  const p = checked(
    saveRecord(
      checked(raw),
      "goal",
      "手冊",
      { id: "g1", period: "2030-Q1", target: "4", current: "5" },
      { 成功條件: "四章", 資源: "時間" },
    ),
  );
  expect(progress(p.goals.get("g1")!.f)).toContain("125%");
  const edit = checked(
    saveRecord(p, "goal", "手冊", { id: "g1" }, { 資源: "精力" }),
  );
  expect(edit.text).toBe(p.text.replace("時間", "精力"));
  const w = checked(
    saveRecord(
      edit,
      "week",
      "開工",
      { start: "2029-12-31", capacity: "0" },
      { 方法: "先排程" },
    ),
  );
  expect(load(w, "2030-01-01").balance).toBe(0);
  expect(w.text.endsWith("附註")).toBe(true);
  expect(w.text).not.toMatch(/(?<!\r)\n/);
  expect(() =>
    checked(
      saveRecord(
        w,
        "goal",
        "錯誤",
        { id: "g2", period: "2030-04", parent: "g1" },
        {},
      ),
    ),
  ).toThrow();
});
const pair = template("2030", "UTC").replace(
  "## 單次任務",
  "## 單次任務\n- [ ] 一 `@yp-once(id=o_a;slot=AM;date=2030-01-07)`\n  - 子清單\n- [ ] 二 `@yp-once(id=o_b;slot=PM;date=2030-01-07;depends=o_a)`",
);
test("dependency graph, manual warning, transfer with no existing week", () => {
  const p = checked(pair);
  const tasks = week(p, start)[0].tasks;
  expect(blocked(p, tasks[1].base)).toEqual(["o_a"]);
  expect(() => change(p, tasks[1], { type: "toggle" })).toThrow();
  expect(() => change(p, tasks[0], { type: "delete" })).toThrow();
  expect(checked(pair.replace("[ ] 二", "[x] 二")).warnings).toHaveLength(1);
  for (const invalid of [
    pair.replace("o_a;slot", "o_a;depends=o_b;slot"),
    pair.replace("depends=o_a", "depends=o_b"),
    pair.replace("depends=o_a", "depends=o_c"),
    pair.replace("depends=o_a", "depends=o_a,o_a"),
  ])
    expect(parse(invalid).errors[0].line).toBeGreaterThan(1);
  const moved = checked(
    transfer(p, start, tasks, "2030-01-14", "EVENING").text,
  );
  expect(moved.text).toContain("  - 子清單");
  expect(load(moved, start).transferred).toBe(2);
  expect(load(moved, "2030-01-14").unknown).toBe(2);
  expect(moved.text).toContain("depends=o_a");
});
test("split uses original date and rejects incompatible future exceptions", () => {
  const initial = checked(sample);
  const p = checked(
    change(initial, week(initial, start)[2].tasks[0], { type: "skip" }),
  );
  const rule = [...p.rules.values()][0];
  const cut = "2030-01-09";
  expect(() =>
    splitRule(p, rule, cut, { title: "改", fields: { byday: "FR" } }),
  ).toThrow(/01-09/);
  expect(() => splitRule(p, rule, cut)).toThrow(/01-09/);
  const next = checked(
    splitRule(p, rule, cut, { title: "新規則", fields: { byday: "WE,FR" } })
      .text,
  );
  expect(next.rules.get(rule.f.id)?.f.until).toBe("2030-01-08");
  expect(week(next, start)[0].tasks[0].done).toBe(true);
  const t = week(next, start)[2].tasks[0];
  expect(t.skipped).toBe(true);
  expect(t.base.f.parent).toBe(rule.f.id);
  expect(t.base.f.id).not.toBe(rule.f.id);
  const stop = checked(splitRule(next, t.base, "2030-01-11").text);
  expect(occurrences(stop, stop.rules.get(t.base.f.id)!.f)).toEqual([cut]);
});
test("carry remaps internal references and keeps phase over multiple years", () => {
  const p = checked(pair);
  expect(() => carry(p, ["o_b"])).toThrow(/o_a/);
  const c = carry(p, ["o_a", "o_b"]);
  expect(checked(c.text).once.get(c.mapping.get("o_b")!)?.f.depends).toBe(
    c.mapping.get("o_a"),
  );
  expect(c.text).toContain("子清單");
  for (const spec of [
    "freq=WEEKLY;interval=2;byday=MO;anchor=2029-12-24",
    "freq=WEEKLY;interval=104;byday=WE;anchor=2029-12-24",
    "freq=MONTHLY;interval=37;bymonthday=-1;anchor=2029-12-01",
    "freq=DAILY;interval=3;anchor=2029-12-31",
  ]) {
    let plan = checked(
      template("2030", "UTC").replace(
        "## 固定任務規則",
        "## 固定任務規則\n- 跨年 `@yp-rule(id=r_x;slot=PM;from=2030-01-01;" +
          spec +
          ")`",
      ),
    );
    const original = plan.rules.get("r_x")!.f;
    for (let year = 2031; year <= 2036; year++) {
      plan = checked(carry(plan, [...plan.rules.keys()]).text);
      const f = [...plan.rules.values()][0].f;
      for (
        let d = Date.parse(year + "-01-01");
        d < Date.parse(year + 1 + "-01-01");
        d += 86400000
      ) {
        const date = new Date(d).toISOString().slice(0, 10);
        expect(occurs(f, date)).toBe(occurs(original, date));
      }
    }
  }
});

test("dense exception lists preserve offsets, nested text and fenced examples", () => {
  const row = sample.split("\n").find((s) => s.startsWith("- `@yp-occ"))!;
  const rows = ["07", "09", "14", "16", "21", "23"]
    .map((d) => row.replaceAll("01-07", "01-" + d))
    .join("\n");
  const text = sample
    .replace(row, rows + "\n  - note\n\n```md\n" + rows + "\n```")
    .replaceAll("\n", "\r\n");
  const p = checked(text);
  expect(p.exceptions.size).toBe(6);
  for (const e of p.exceptions.values()) {
    expect(text.slice(e.start, e.start + e.raw.length)).toBe(e.raw);
    expect(e.line).toBe(text.slice(0, e.start).split("\n").length);
  }
  expect([...p.exceptions.values()][5].end).toBe(text.indexOf("note\r\n") + 4);
  const plain = checked(sample.replace(row, rows).replaceAll("\n", "\r\n"));
  expect(plain.exceptions.size).toBe(6);
  const mid = [...plain.exceptions.values()][3];
  expect(mid.raw).toContain("01-16");
  const task = week(plain, "2030-01-16")[2].tasks[0];
  expect(change(plain, task, { type: "toggle" })).toBe(
    plain.text.replace(";state=done;completed=2030-01-16", ""),
  );
});

test("carry preserves rule notes, parent goals and leap-day singles", () => {
  const p = checked(
    sample
      .replace(
        "## 週計畫",
        "- 子目標 `@yp-goal(id=g2;parent=g1;period=2030-Q1)`\n\n## 週計畫",
      )
      .replace("goal=g1;est=30)`", "goal=g2;est=30)`\n  - 規則補充"),
  );
  const rule = [...p.rules.values()][0];
  const draft = carry(p, [rule.f.id]);
  const copy = checked(draft.text);
  expect(copy.goals.get(draft.mapping.get("g2")!)!.f.parent).toBe(
    draft.mapping.get("g1")!,
  );
  expect([...copy.rules.values()][0].f.goal).toBe(draft.mapping.get("g2")!);
  expect(copy.text).toContain("  - 規則補充");
  expect(copy.exceptions.size).toBe(0);
  const leap = checked(
    pair.replaceAll("2030", "2032").replaceAll("01-07", "02-29"),
  );
  expect(carry(leap, ["o_a"]).text).toContain("2033-02-28");
});

test("plain list optimization preserves Unicode titles, duplicate diagnostics and sibling edits", () => {
  const rows = Array.from(
    { length: 8 },
    (_, i) =>
      "- [ ] 任務 " + i + " `@yp-once(id=o_" + i + ";date=2030-01-07;slot=AM)`",
  ).join("\n");
  const text = template("2030", "UTC").replace(
    "## 單次任務",
    "## 單次任務\n" + rows,
  );
  const p = checked(text);
  expect(p.once.size).toBe(8);
  const t = week(p, start)[0].tasks[3];
  expect(t.title).toBe("任務 3");
  expect(change(p, t, { type: "delete" })).toBe(
    text.replace(rows.split("\n")[3] + "\n", ""),
  );
  const dup = parse(text.replace("id=o_3", "id=o_2"));
  expect(dup.errors[0].line).toBe(t.base.line);
});

test("nested headings keep week context and unchanged titles skip validation", () => {
  const raw = sample.replace(
    "## 固定任務規則",
    "#### Meeting notes\n- 討論重點\n\n### 2030-01-14\n" +
      "- Run `npm test` `@yp-week(start=2030-01-14;capacity=330)`\n\n" +
      "## 固定任務規則",
  );
  const p = checked(raw);
  expect([...p.weeks.keys()]).toEqual(["2030-01-07", "2030-01-14"]);
  expect(load(p, "2030-01-14").balance).toBe(270);
  const saved = checked(
    saveRecord(
      p,
      "week",
      "Run `npm test`",
      { start: "2030-01-14", capacity: "330" },
      {},
      true,
    ),
  );
  expect(saved.text.match(/@yp-week\(start=2030-01-14/g)).toHaveLength(1);
  expect(load(saved, "2030-01-14").balance).toBe(270);
  expect(() =>
    saveRecord(p, "week", "new `title`", { start: "2030-01-14" }, {}),
  ).toThrow("避免反引號");
});

test("goal details reuse the child indentation already in the document", () => {
  const raw = sample
    .replace("  - 方法：每月完成一章", "    - 方法：每月完成一章")
    .replace("  - 資源：每週可用兩小時", "    - 資源：每週可用兩小時");
  const p = checked(raw);
  const saved = checked(
    saveRecord(p, "goal", "發布操作手冊", { id: "g1" }, { 成功條件: "四章" }),
  );
  const details = saved.records.get(saved.goals.get("g1")!)!.details;
  expect([...details.keys()]).toEqual(["成功條件", "方法", "資源"]);
  expect(saved.text).toContain("    - 成功條件：四章");
  const again = checked(
    saveRecord(saved, "goal", "發布操作手冊", { id: "g1" }, { 成功條件: "五章" }),
  );
  expect(again.text).toBe(saved.text.replace("四章", "五章"));
});

test("rule splits accept an unchanged parsed title", () => {
  for (const title of ["Run `npm test`", "#工作 校對"]) {
    const p = checked(sample.replace("校對草稿", title));
    const rule = [...p.rules.values()][0];
    const next = checked(
      splitRule(p, rule, "2030-01-09", {
        title: rule.title,
        fields: { slot: "PM", byday: rule.f.byday },
      }).text,
    );
    expect(next.rules.get(rule.f.id)?.f.until).toBe("2030-01-08");
    expect(
      [...next.rules.values()].some(
        (r) =>
          r.title === title &&
          r.f.slot === "PM" &&
          r.f.from === "2030-01-09",
      ),
    ).toBe(true);
  }
});

test("first goal detail stays under its parent through edits and carry", () => {
  for (const prefix of ["-   ", "  *    ", " +\t", "- "]) {
    const raw = sample
      .replace("- 發布操作手冊", prefix + "發布操作手冊")
      .replace("  - 方法：每月完成一章\n  - 資源：每週可用兩小時\n", "")
      .replaceAll("\n", "\r\n");
    const save = (text: string, method: string) =>
      saveRecord(
        checked(text),
        "goal",
        "發布操作手冊",
        { id: "g1" },
        { 方法: method },
      );
    const text = save(raw, "初稿");
    const saved = checked(text);
    const goal = saved.goals.get("g1")!;
    expect(saved.records.get(goal)!.details.get("方法")?.value).toBe("初稿");
    expect(save(text, "初稿")).toBe(text);
    expect(save(text, "校訂")).toBe(text.replace("初稿", "校訂"));
    expect(text.replace(/\r\n[ \t]+- 方法：初稿/, "")).toBe(raw);
    const copy = carry(saved, [...saved.rules.keys()]);
    const next = checked(copy.text);
    const copied = next.goals.get(copy.mapping.get("g1")!)!;
    expect(next.records.get(copied)!.details.get("方法")?.value).toBe("初稿");
  }
});
