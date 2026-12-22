import { test, expect } from "bun:test";
import { parse, template } from "../src/document";
import { addTask, change, stats, week } from "../src/tasks";
import { today, validDate, occurs, validRule } from "../src/calendar";

const sample = `> sn-yearly-planner:v1 year=2030 timezone=Etc/UTC week-start=MO

# 2030 年度計畫

## 年度目標
- 發布操作手冊 \`@yp-goal(id=g1;period=2030;target=12;unit=章)\`
  - 方法：每月完成一章
  - 資源：每週可用兩小時

## 週計畫
### 2030-01-07
- 本週完成第一節 \`@yp-week(start=2030-01-07;capacity=120;goal=g1)\`
- 方法：先列大綱，再校對
- 資源：兩次專注時段
- 回顧：待填寫

## 固定任務規則
- 校對草稿 \`@yp-rule(id=r_11111111-1111-4111-8111-111111111111;freq=WEEKLY;interval=1;byday=MO,WE;slot=AM;anchor=2030-01-07;from=2030-01-07;goal=g1;est=30)\`

## 單次任務
- [ ] 建立大綱 \`@yp-once(id=o_22222222-2222-4222-8222-222222222222;date=2030-01-08;slot=PM;goal=g1;est=45)\`
  - 保留這段補充說明與子清單。

## 實例狀態與例外
- \`@yp-occ(rule=r_11111111-1111-4111-8111-111111111111;on=2030-01-07;state=done;completed=2030-01-07;actual=25)\`

## 年度回顧
- 保留有效的方法與下年度調整方向。`;
const start = "2030-01-07";
test("issue 37 totals, move across weeks and complete by original identity", () => {
  const p = parse(sample);
  expect(p.errors).toEqual([]);
  const days = week(p, start);
  expect(stats(days)).toEqual({
    total: 3,
    done: 1,
    est: 105,
    remaining: 75,
    actual: 25,
    unknown: 0,
    skipped: 0,
  });
  const t = days[2].tasks[0];
  const moved = parse(
    change(p, t, {
      type: "edit",
      title: t.title,
      date: "2030-01-15",
      slot: "PM",
      est: "",
      actual: "",
    }),
  );
  expect(stats(week(moved, start))).toMatchObject({ total: 2, est: 75 });
  const next = week(moved, "2030-01-15");
  expect(stats(next).total).toBe(3);
  const done = parse(change(moved, next[1].tasks[0], { type: "toggle" }));
  expect(done.exceptions.get(t.key)?.f.state).toBe("done");
  expect(week(done, "2030-01-15")[2].tasks[0].done).toBe(false);
});
test("manual edits retain unknown completion day and skip only one occurrence", () => {
  const text = sample.replace("[ ]", "[X]").replace("MO,WE", "MO,FR");
  const p = parse(text);
  const days = week(p, start);
  expect(days[1].tasks[0]).toMatchObject({ done: true, completed: undefined });
  expect(days[2].tasks).toHaveLength(0);
  const skipped = parse(change(p, days[4].tasks[0], { type: "skip" }));
  expect(stats(week(skipped, start)).skipped).toBe(1);
  expect(
    change(skipped, week(skipped, start)[4].tasks[0], { type: "skip" }),
  ).toBe(text);
});
test("CRLF, unknown fields, nested lists, fake markers and EOF", () => {
  const fake = "- [ ] fake `@yp-once(id=o_fake;date=2030-01-08;slot=PM)`";
  const text = sample
    .replace("est=45", "x-foo=🌱;est=45")
    .replace(
      "## 實例",
      "  " +
        fake +
        "\n\n~~~\n" +
        fake +
        "\n~~~\n\n> " +
        fake +
        "\n\n    " +
        fake +
        "\n\n<!--\n" +
        fake +
        "\n-->\n\n- [ ] 普通\n\n## 實例",
    )
    .replaceAll("\n", "\r\n");
  const p = parse(text);
  expect(p.text).toBe(text);
  expect(p.once.size).toBe(1);
  const t = week(p, start)[1].tasks[0];
  expect(
    change(p, t, {
      type: "edit",
      title: t.title,
      date: "2030-01-10",
      slot: "PM",
      est: "45",
      actual: "",
    }),
  ).toBe(text.replace("date=2030-01-08", "date=2030-01-10"));
  expect(parse(change(p, t, { type: "copy" })).once.size).toBe(2);
  expect(parse(change(p, t, { type: "delete" })).once.size).toBe(0);
});
test("invalid managed content blocks structured commands", () => {
  for (const text of [
    sample.replace(":v1", ":v2"),
    sample.replace("Etc/UTC", "bad/zone"),
    sample.replace("MO,WE", "WE"),
    sample.replace("est=45", "est=45;est=1"),
    sample.replace("2030-01-08", "2030-02-30"),
    sample.replace("## 單次任務", "## 單次任務\n## 單次任務"),
    sample.replace(
      "## 單次任務",
      "## 單次任務\n" + sample.split("\n").find((l) => l.includes("@yp-once")),
    ),
  ])
    expect(parse(text).errors.length).toBeGreaterThan(0);
});
test("civil day, leap centuries, DST, timezone and recurrence phase", () => {
  expect(validDate("2000-02-29")).toBe(true);
  expect(validDate("2100-02-29")).toBe(false);
  expect(today("America/New_York", new Date("2030-03-11T03:30Z"))).toBe(
    "2030-03-10",
  );
  const rule = {
    freq: "WEEKLY",
    interval: "2",
    byday: "MO",
    anchor: "2029-12-24",
    from: "2030-01-01",
  };
  expect(validRule(rule, "2030")).toBe(true);
  expect(occurs(rule, start)).toBe(true);
  expect(occurs(rule, "2030-01-14")).toBe(false);
  const month = {
    freq: "MONTHLY",
    interval: "1",
    anchor: "2030-01-01",
    from: "2030-01-01",
    bymonthday: "31",
  };
  expect(occurs(month, "2030-02-28")).toBe(false);
  expect(occurs({ ...month, bymonthday: "-1" }, "2030-02-28")).toBe(true);
  const daily = parse(
    addTask(parse(template("2030", "Asia/Taipei")), "rule", "每天", {
      freq: "DAILY",
      slot: "AM",
      anchor: start,
      from: start,
      interval: "3",
    }),
  );
  expect(stats(week(daily, start)).total).toBe(3);
});

test("same-day moved instances retain distinct keys and a move can be undone independently", () => {
  const original = parse(sample);
  const t = week(original, start)[2].tasks[0];
  const moved = parse(
    change(original, t, {
      type: "edit",
      title: "另一次",
      date: start,
      slot: "AM",
      est: "",
      actual: "",
    }),
  );
  const both = week(moved, start)[0].tasks;
  expect(both.map((task) => task.on)).toEqual([start, "2030-01-09"]);
  expect(both[0].done).toBe(true);
  expect(both[1].done).toBe(false);
  expect(() => change(moved, t, { type: "toggle" })).toThrow();
  expect(
    change(moved, both[1], {
      type: "edit",
      title: t.title,
      date: t.on,
      slot: t.slot,
      est: "",
      actual: "",
    }),
  ).toBe(sample);
});

test("date edits preserve parsed titles that start with Markdown block syntax", () => {
  const text = sample
    .replace("建立大綱", "#123 Fix login")
    .replace("校對草稿", "#工作 校對");
  const plan = parse(text);
  expect(plan.errors).toEqual([]);
  const tasks = week(plan, start).flatMap((day) => day.tasks);
  const once = tasks.find((t) => t.base.kind === "once")!;
  const rule = tasks.find((t) => t.base.kind === "rule")!;
  expect(once.title).toBe("#123 Fix login");
  expect(rule.title).toBe("#工作 校對");

  const movedOnce = parse(
    change(plan, once, {
      type: "edit",
      title: once.title,
      date: "2030-01-09",
      slot: once.slot,
      est: once.est?.toString() ?? "",
      actual: "",
    }),
  );
  expect(movedOnce.errors).toEqual([]);
  expect(
    week(movedOnce, "2030-01-09")
      .flatMap((day) => day.tasks)
      .find((t) => t.base.kind === "once"),
  ).toMatchObject({ title: "#123 Fix login", date: "2030-01-09" });

  const movedRule = parse(
    change(plan, rule, {
      type: "edit",
      title: rule.title,
      date: "2030-01-08",
      slot: rule.slot,
      est: "",
      actual: "",
    }),
  );
  expect(movedRule.errors).toEqual([]);
  expect(
    week(movedRule, "2030-01-08")
      .flatMap((day) => day.tasks)
      .find((t) => t.base.kind === "rule" && t.on === rule.on),
  ).toMatchObject({ title: "#工作 校對", date: "2030-01-08" });

  expect(() =>
    change(plan, once, {
      type: "edit",
      title: "#新名稱",
      date: "2030-01-09",
      slot: once.slot,
      est: "",
      actual: "",
    }),
  ).toThrow("名稱開頭請避免 Markdown 區塊語法");
});

test("indented section entries stay siblings across add, toggle and delete", () => {
  const text = [
    "> sn-yearly-planner:v1 year=2030 timezone=Etc/UTC week-start=MO",
    "",
    "## 固定任務規則",
    "",
    "  - 校對 `@yp-rule(id=r_11111111-1111-4111-8111-111111111111;freq=WEEKLY;interval=1;byday=MO;slot=AM;anchor=2030-01-07;from=2030-01-07)`",
    "",
    "## 單次任務",
    "",
    "  - [ ] 建立大綱 `@yp-once(id=o_22222222-2222-4222-8222-222222222222;date=2030-01-08;slot=PM)`",
    "",
    "## 實例狀態與例外",
    "",
    "  - `@yp-occ(rule=r_11111111-1111-4111-8111-111111111111;on=2030-01-07;state=done;completed=2030-01-07)`",
    "",
  ].join("\n");
  const plan = parse(text);
  expect(plan.errors).toEqual([]);
  const added = parse(
    addTask(plan, "once", "新任務", { date: "2030-01-09", slot: "AM" }),
  );
  expect(added.errors).toEqual([]);
  expect(added.once.size).toBe(2);
  expect(added.text).toContain("\n  - [ ] 新任務 ");
  const task = week(added, "2030-01-09")
    .flatMap((d) => d.tasks)
    .find((t) => t.title === "新任務")!;
  expect(change(added, task, { type: "delete" })).toBe(text);
  const ruled = parse(
    addTask(plan, "rule", "新規則", {
      freq: "WEEKLY",
      interval: "1",
      byday: "MO",
      slot: "AM",
      anchor: "2030-01-07",
      from: "2030-01-07",
    }),
  );
  expect(ruled.errors).toEqual([]);
  expect(ruled.rules.size).toBe(2);
  expect(ruled.text).toContain("\n  - 新規則 ");
  const rule = week(ruled, "2030-01-14")
    .flatMap((d) => d.tasks)
    .find((t) => t.title === "校對")!;
  const toggled = parse(change(ruled, rule, { type: "toggle" }));
  expect(toggled.errors).toEqual([]);
  expect(toggled.exceptions.size).toBe(2);
  expect(toggled.text).toContain("\n  - `@yp-occ(");
});
test("ordinary checklist keeps its indentation across add and delete", () => {
  const text = template("2030", "Etc/UTC").replace(
    "## 單次任務\n",
    "## 單次任務\n\n  - [ ] buy milk\n",
  );
  const plan = parse(text);
  expect(plan.errors).toEqual([]);
  const added = parse(
    addTask(plan, "once", "買牛奶", { date: "2030-01-02", slot: "AM" }),
  );
  expect(added.errors).toEqual([]);
  expect(added.once.size).toBe(1);
  expect(added.text).toContain("\n  - [ ] 買牛奶 ");
  expect(added.text).toContain("\n  - [ ] buy milk\n");
  const task = week(added, "2030-01-02")
    .flatMap((d) => d.tasks)
    .find((t) => t.title === "買牛奶")!;
  expect(change(added, task, { type: "delete" })).toBe(text);
});
test("insertion keeps non-bullet blocks out of the new item", () => {
  for (const block of [
    "  1. buy milk\n  2. buy eggs",
    "  prose",
    "    code",
  ]) {
    const text = template("2030", "Etc/UTC").replace(
      "## 單次任務\n",
      "## 單次任務\n\n" + block + "\n",
    );
    const plan = parse(text);
    expect(plan.errors).toEqual([]);
    const added = parse(
      addTask(plan, "once", "買牛奶", { date: "2030-01-02", slot: "AM" }),
    );
    expect(added.errors).toEqual([]);
    expect(added.once.size).toBe(1);
    expect(added.text).toContain(block);
    expect(added.text).toContain("\n- [ ] 買牛奶 ");
    expect(added.text.indexOf("- [ ] 買牛奶")).toBeGreaterThan(
      added.text.indexOf(block),
    );
    const task = week(added, "2030-01-02")
      .flatMap((d) => d.tasks)
      .find((t) => t.title === "買牛奶")!;
    expect(change(added, task, { type: "delete" })).toBe(text);
  }
});
test("entry insertion round-trips at end of file with and without a final newline", () => {
  const header =
    "> sn-yearly-planner:v1 year=2030 timezone=Etc/UTC week-start=MO";
  const exceptionsEOF = [
    header,
    "",
    "## 固定任務規則",
    "",
    "- 每日複習 `@yp-rule(id=r_11111111-1111-4111-8111-111111111111;freq=DAILY;interval=1;slot=AM;anchor=2030-01-01;from=2030-01-01)`",
    "",
    "## 單次任務",
    "",
    "## 實例狀態與例外",
  ].join("\n");
  for (const text of [exceptionsEOF, exceptionsEOF + "\n"]) {
    const plan = parse(text);
    expect(plan.errors).toEqual([]);
    const task = week(plan, "2030-01-01")
      .flatMap((day) => day.tasks)
      .find((item) => item.title === "每日複習")!;
    const done = parse(change(plan, task, { type: "toggle" }));
    expect(done.errors).toEqual([]);
    const doneTask = week(done, "2030-01-01")
      .flatMap((day) => day.tasks)
      .find((item) => item.key === task.key)!;
    expect(change(done, doneTask, { type: "toggle" })).toBe(text);

    const skipped = parse(change(plan, task, { type: "skip" }));
    expect(skipped.errors).toEqual([]);
    const skippedTask = week(skipped, "2030-01-01")
      .flatMap((day) => day.tasks)
      .find((item) => item.key === task.key)!;
    expect(change(skipped, skippedTask, { type: "skip" })).toBe(text);

    const edited = parse(
      change(plan, task, {
        type: "edit",
        title: task.title,
        date: "2030-01-02",
        slot: task.slot,
        est: "",
        actual: "",
      }),
    );
    expect(edited.errors).toEqual([]);
    const moved = week(edited, "2030-01-02")
      .flatMap((day) => day.tasks)
      .find((item) => item.key === task.key)!;
    expect(
      change(edited, moved, {
        type: "edit",
        title: task.title,
        date: task.on,
        slot: task.slot,
        est: "",
        actual: "",
      }),
    ).toBe(text);
  }

  const onceEOF = [
    header,
    "",
    "## 固定任務規則",
    "",
    "## 實例狀態與例外",
    "",
    "## 單次任務",
  ].join("\n");
  for (const text of [onceEOF, onceEOF + "\n"]) {
    const plan = parse(text);
    expect(plan.errors).toEqual([]);
    const added = parse(
      addTask(plan, "once", "買牛奶", { date: "2030-01-02", slot: "AM" }),
    );
    expect(added.errors).toEqual([]);
    expect(added.once.size).toBe(1);
    const task = week(added, "2030-01-02")
      .flatMap((day) => day.tasks)
      .find((item) => item.title === "買牛奶")!;
    expect(change(added, task, { type: "delete" })).toBe(text);
  }

  const blockedEOF = [
    header,
    "",
    "## 固定任務規則",
    "",
    "## 實例狀態與例外",
    "",
    "## 單次任務",
    "",
    "  prose",
  ].join("\n");
  for (const text of [blockedEOF, blockedEOF + "\n"]) {
    const plan = parse(text);
    expect(plan.errors).toEqual([]);
    const added = parse(
      addTask(plan, "once", "買牛奶", { date: "2030-01-02", slot: "AM" }),
    );
    expect(added.errors).toEqual([]);
    expect(added.once.size).toBe(1);
    expect(added.text).toContain("\n- [ ] 買牛奶 ");
    const task = week(added, "2030-01-02")
      .flatMap((day) => day.tasks)
      .find((item) => item.title === "買牛奶")!;
    expect(change(added, task, { type: "delete" })).toBe(text);
  }

  const ruleEOF = [
    header,
    "",
    "## 單次任務",
    "",
    "## 實例狀態與例外",
    "",
    "## 固定任務規則",
  ].join("\n");
  for (const text of [ruleEOF, ruleEOF + "\n"]) {
    const plan = parse(text);
    expect(plan.errors).toEqual([]);
    const added = parse(
      addTask(plan, "rule", "每日複習", {
        freq: "DAILY",
        interval: "1",
        slot: "AM",
        anchor: "2030-01-01",
        from: "2030-01-01",
      }),
    );
    expect(added.errors).toEqual([]);
    expect(added.rules.size).toBe(1);
    expect(added.text).toContain("\n- 每日複習 ");
  }
});

test("deleting an item preserves adjacent unindented prose, copying keeps the subtree", () => {
  const text = sample.replace("子清單。", "子清單。\n保留自由文字");
  const plan = parse(text);
  const task = week(plan, start)[1].tasks[0];
  const removed = change(plan, task, { type: "delete" });
  expect(removed).toContain("保留自由文字");
  expect(removed).not.toContain("保留這段補充說明");
  const copy = change(plan, task, { type: "copy" });
  expect(copy.match(/保留自由文字/g)).toHaveLength(1);
  expect(copy.match(/保留這段補充說明/g)).toHaveLength(2);
});

test("empty note, ordinary Markdown, yearly boundaries and malformed marker", () => {
  expect(parse("").year).toBe("");
  const plain = "# 筆記\n- [x] ordinary\n\n<!-- comment -->";
  expect(parse(plain).text).toBe(plain);
  const created = parse(template("2030", "Etc/UTC", plain));
  expect(created.text.endsWith(plain)).toBe(true);
  expect(stats(week(created, "2030-01-01")).total).toBe(0);
  expect(week(created, "2030-01-01")[0].day).toBe("2029-12-31");
  expect(
    parse(sample.replace("est=45)`", "est=45")).errors.length,
  ).toBeGreaterThan(0);
});
