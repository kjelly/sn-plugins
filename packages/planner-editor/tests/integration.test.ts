import { test, expect } from "bun:test";
import {
  PlannerHostBridge,
  type HostNote,
} from "../src/standardnotes/PlannerHostBridge";
import { template } from "../src/document";
import { sample } from "./sample";
import { transfer } from "../src/schedule";
import { addTask, createTaskDraft, week } from "../src/tasks";

const base = template("2030", "Etc/UTC");
function setup() {
  const saves: HostNote[] = [];
  const bridge = new PlannerHostBridge(() => {});
  let fail = false;
  bridge.start(() => ({
    saveItemWithPresave(note, presave) {
      if (fail) throw Error("offline");
      presave?.();
      saves.push(note);
    },
  }));
  const receive = (text: string, id = "a", locked = false) =>
    bridge.receive({
      uuid: id,
      content: { text, appData: { "org.standardnotes.sn": { locked } } },
    });
  receive(base);
  return {
    bridge,
    receive,
    saves,
    failure: (value: boolean) => {
      fail = value;
    },
  };
}
test("guard writes, undo/redo, note switch, external edits and lock", () => {
  const { bridge: b, receive, saves } = setup();
  const old = b.revision;
  b.commit(old, base);
  expect(saves.length).toBe(0);
  const edited = addTask(b.current!.plan, "once", "工作", {
    slot: "PM",
    date: "2030-01-02",
  });
  b.commit(old, edited);
  b.history(b.revision, "undo");
  b.history(b.revision, "redo");
  expect(saves.map((n) => n.content?.text)).toEqual([edited, base, edited]);
  receive(edited.replace("[ ]", "[X]"));
  expect([...b.current!.plan.once.values()][0].done).toBe(true);
  const rev = b.revision;
  receive(base, "b");
  expect(() => b.commit(rev, edited)).toThrow();
  receive(base, "b", true);
  expect(() => b.commit(b.revision, edited)).toThrow();
  expect(saves.length).toBe(3);
  b.dispose();
  receive(base, "c");
  expect(b.current?.id).toBe("b");
});
test("draft, remote conflict, second remote, stale merge and recovery", () => {
  const { bridge: b, receive, saves } = setup();
  b.draft(b.revision, "local");
  receive("remote");
  const rev = b.revision;
  expect(() => b.commit(rev, base, true)).toThrow();
  receive("new");
  expect(() => b.resolve(rev, "stale")).toThrow();
  expect(b.current?.source).toBe("local");
  expect(saves).toHaveLength(0);
  b.resolve(b.revision, "merged");
  expect(saves[0].content?.text).toBe("merged");
  b.history(b.revision, "undo");
  expect(b.current?.plan.text).toBe("new");
});
test("failed send stays bound to original note, retry only when unlocked", () => {
  const { bridge: b, receive, saves, failure } = setup();
  failure(true);
  b.commit(b.revision, "local", true);
  expect(b.current?.status).toBe("error");
  receive("other", "b");
  failure(false);
  receive(base, "a");
  expect(b.current?.remote).toBe(base);
  b.resolve(b.revision, "local");
  expect(saves[0].uuid).toBe("a");
  failure(true);
  b.commit(b.revision, "retry", true);
  failure(false);
  b.retry(b.revision);
  expect(saves[1].content?.text).toBe("retry");
  expect(b.current?.status).toBe("sent");
});

test("lock and note changes invalidate old previews while preserving drafts", () => {
  const { bridge: b, receive, saves } = setup();
  const preview = b.revision;
  b.draft(preview, "draft");
  receive(base, "a", true);
  expect(() => b.commit(preview, "draft", true)).toThrow();
  receive(base, "a", false);
  expect(() => b.commit(preview, "draft", true)).toThrow();
  receive("other", "b");
  expect(b.current?.source).toBeUndefined();
  receive(base, "a");
  expect(b.current?.source).toBe("draft");
  expect(saves).toHaveLength(0);
});

test("invalid structured changes are atomic and Source can repair them", () => {
  const { bridge: b, saves } = setup();
  const bad = base.replace("## 單次任務", "## 遺失");
  const plan = b.current?.plan;
  expect(() => b.commit(b.revision, bad)).toThrow();
  expect(b.current?.plan).toBe(plan);
  expect(saves).toHaveLength(0);
  b.commit(b.revision, bad, true);
  expect(b.current?.plan.errors).toHaveLength(1);
  expect(() => b.commit(b.revision, base)).toThrow();
  b.commit(b.revision, base, true);
  expect(b.current?.plan.errors).toEqual([]);
});

test("late form callbacks cannot replace another draft or bypass lock and revision guards", () => {
  const { bridge: b, receive, saves } = setup();
  const fields = { slot: "AM", date: "2030-01-01" };
  const a = { ...createTaskDraft(b.current!.plan, fields), title: "A" };
  const rev = b.revision;
  b.editForms(rev, { task: a });
  const text = addTask(a.plan, "once", a.title, fields);
  receive(base, "b");
  const other = { ...createTaskDraft(b.current!.plan, fields), title: "B" };
  b.editForms(b.revision, { task: other });
  b.editForms(rev, { task: undefined });
  expect(() => b.commitTask(rev, text)).toThrow();
  expect(b.current!.forms.task?.title).toBe("B");
  receive(base, "a", true);
  expect(() => b.commitTask(b.revision, text)).toThrow();
  receive(base);
  expect(() => b.commitTask(rev, text)).toThrow();
  expect(() => b.commitTask(b.revision, "invalid")).toThrow();
  expect(b.current!.forms.task?.title).toBe("A");
  expect(saves).toHaveLength(0);
  b.commitTask(b.revision, text);
  expect(b.current!.forms.task).toBeUndefined();
  expect(saves.map((n) => n.uuid)).toEqual(["a"]);
  receive(base, "b");
  expect(b.current!.forms.task?.title).toBe("B");
  b.dispose();
  expect(b.current!.forms.task).toBeUndefined();
});

test("a failed task send retries the local plan exactly once without duplicating the task", () => {
  const { bridge: b, saves, failure } = setup();
  const fields = { slot: "PM", date: "2030-02-01" };
  const task = { ...createTaskDraft(b.current!.plan, fields), title: "離線" };
  b.editForms(b.revision, { task });
  const text = addTask(task.plan, "once", task.title, fields);
  failure(true);
  b.commitTask(b.revision, text);
  expect(b.current!.status).toBe("error");
  expect(b.current!.plan.text).toBe(text);
  expect(b.current!.forms.task).toBeUndefined();
  failure(false);
  b.retry(b.revision);
  b.retry(b.revision);
  expect(saves.map((n) => n.content?.text)).toEqual([text]);
});

test("batch preview is revision-bound and enters history once", () => {
  const { bridge: b, receive, saves } = setup();
  receive(sample);
  const rev = b.revision;
  const plan = b.current!.plan;
  const date = "2030-01-07";
  const items = week(plan, date)
    .flatMap((d) => d.tasks)
    .filter((t) => !t.done);
  const next = transfer(plan, date, items, "2030-01-15", "PM");
  expect(saves).toHaveLength(0);
  b.commit(rev, next.text);
  expect(() => b.commit(rev, next.text)).toThrow();
  expect(saves).toHaveLength(1);
  b.history(b.revision, "undo");
  expect(b.current!.plan.text).toBe(sample);
  b.history(b.revision, "redo");
  expect(b.current!.plan.text).toBe(next.text);
  const locked = b.revision;
  receive(next.text, "a", true);
  expect(() => b.commit(locked, sample)).toThrow();
  receive(next.text);
  b.draft(b.revision, "unsent");
  receive(sample);
  expect(() => b.commit(b.revision, next.text)).toThrow();
  expect(saves).toHaveLength(3);
});

test("panel and review drafts follow the note without writing it", () => {
  const { bridge: b, receive, saves } = setup();
  receive(sample);
  const week = {
    start: "2030-01-07",
    values: { 實際成果: "完成兩章" },
    base: { 實際成果: "待填寫" },
    snapshot: false,
  };
  const nextWeek = {
    start: "2030-01-14",
    values: { 實際成果: "完成三章" },
    base: {},
    snapshot: false,
  };
  const goal = { id: "g1", values: { current: "3" }, base: { current: "0" } };
  const rule = {
    id: "r1",
    cut: "2030-01-09",
    values: { est: "45" },
    base: { est: "30" },
  };
  b.editForms(b.revision, {
    panel: { tool: "週回顧", date: "2030-01-07" },
    goals: { g1: goal },
    weeks: { "2030-01-07": week, "2030-01-14": nextWeek },
    rules: { r1: rule },
  });
  const remote = sample.replace("回顧：待填寫", "回顧：待補");
  expect(remote).not.toBe(sample);
  receive(remote);
  expect(b.current!.forms.weeks).toEqual({
    "2030-01-07": week,
    "2030-01-14": nextWeek,
  });
  receive(remote, "a", true);
  expect(b.current!.forms.panel).toEqual({
    tool: "週回顧",
    date: "2030-01-07",
  });
  receive(base, "b");
  expect(b.current!.forms.weeks).toBeUndefined();
  receive(remote);
  expect(b.current!.forms.weeks).toEqual({
    "2030-01-07": week,
    "2030-01-14": nextWeek,
  });
  expect(b.current!.forms.goals).toEqual({ g1: goal });
  expect(b.current!.forms.rules).toEqual({ r1: rule });
  expect(b.current!.forms.panel?.tool).toBe("週回顧");
  expect(b.current!.plan.text).toBe(remote);
  expect(saves).toHaveLength(0);
});
