import { lazy, Suspense, useEffect, useMemo, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { addDays, inYear, slots, today } from "./calendar";
import { PlannerHostBridge } from "./standardnotes/PlannerHostBridge";
import { createEditorKit } from "./standardnotes/EditorKitRuntime";
import {
  change,
  type Task,
  week,
  createTaskDraft,
  type TaskSelection,
} from "./tasks";
import { TaskForm } from "./TaskForm";
import { Panel, tools } from "./Tools";
import { blocked } from "./relations";
import { load, balanceLabel } from "./records";
import { completion } from "./Review";
import "./style.css";

const Source = lazy(() => import("./Source"));
const Conflict = lazy(() =>
  import("./Source").then((m) => ({ default: m.Conflict })),
);
const root = createRoot(document.getElementById("root")!);
const bridge = new PlannerHostBridge(render);
function render() {
  root.render(
    bridge.current ? (
      <App key={bridge.current.id} />
    ) : (
      <p>等待 Standard Notes 筆記…</p>
    ),
  );
}
render();
bridge.start(createEditorKit);
window.addEventListener("pagehide", (e) => {
  if (!e.persisted) bridge.dispose();
});

function App() {
  const s = bridge.current!;
  const { plan, locked, source, status } = s;
  const rev = bridge.revision;
  const [error, setError] = useState("");
  const { task: taskDraft, setup } = s.forms;
  const [focus, setFocus] = useState("");
  const [line, setLine] = useState<number>();
  const [mode, setMode] = useState<"day" | "week">(() =>
    matchMedia("(max-width: 760px)").matches ? "day" : "week",
  );
  const [theme, setTheme] = useState("auto");
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  const valid = !!plan.year && !plan.errors.length;
  const now = valid ? today(plan.zone) : "";
  const date = valid ? inYear(plan.year, focus || now) : "";
  const days = useMemo(() => (date ? week(plan, date) : []), [plan, date]);
  const totals = date ? load(plan, date, days) : undefined;
  const dragging = useRef<{ task: Task; rev: number } | null>(null);
  const [goal, setGoal] = useState("");
  const [state, setState] = useState("");
  const [filterSlot, setSlot] = useState("");
  function matches(t: Task) {
    return (
      (!goal || t.base.f.goal === goal) &&
      (!filterSlot || t.slot === filterSlot) &&
      (!state ||
        state === (t.done ? "done" : t.skipped ? "skipped" : "pending") ||
        (state === "blocked" && !t.done && blocked(plan, t.base).length > 0))
    );
  }
  function drop(day: string, slot: string) {
    const drag = dragging.current;
    dragging.current = null;
    if (!drag || drag.rev !== rev || locked || !day.startsWith(plan.year))
      return;
    const t = drag.task;
    if (t.date === day && t.slot === slot) return;
    run(() =>
      bridge.commit(
        rev,
        change(plan, t, {
          type: "edit",
          date: day,
          slot,
          title: t.title,
          est: t.base.f.est ?? "",
          actual: t.actual?.toString() ?? "",
        }),
      ),
    );
  }
  const single = mode === "day";
  const visible = single ? days.filter((d) => d.day === date) : days;
  const conflict = s.remote !== undefined;
  const sourceOpen = !valid || line !== undefined || source !== undefined;
  const run = (fn: () => void) => {
    setError("");
    try {
      fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
    }
  };
  const props = { bridge, rev, run };
  const jump = (n: number) => setFocus(inYear(plan.year, addDays(date, n)));
  const open = (next: TaskSelection) => {
    setError("");
    bridge.editForms(rev, { task: createTaskDraft(plan, next) });
  };
  return (
    <main data-theme={theme}>
      <header className="bar">
        <strong>{plan.year} 年度計畫</strong>
        <span role="status">
          {locked ? "唯讀 · " : ""}
          {conflict
            ? "版本衝突"
            : source !== undefined ||
                taskDraft ||
                s.forms.goals ||
                s.forms.weeks ||
                s.forms.rules ||
                (setup && !plan.year)
              ? "草稿未儲存"
              : status === "error"
                ? "送出失敗"
                : status === "sent"
                  ? "已送出 · 未確認同步"
                  : "無未存修改"}
        </span>
        {status === "error" && (
          <button
            disabled={locked || conflict || source !== undefined}
            onClick={() => run(() => bridge.retry(rev))}
          >
            重試
          </button>
        )}
        {(["undo", "redo"] as const).map((k) => (
          <button
            key={k}
            disabled={
              locked || conflict || source !== undefined || !s[k].length
            }
            onClick={() => run(() => bridge.history(rev, k))}
          >
            {k === "undo" ? "復原" : "重做"}
          </button>
        ))}
        <select
          aria-label="主題"
          value={theme}
          onChange={(e) => setTheme(e.target.value)}
        >
          <option value="auto">跟隨系統</option>
          <option value="light">淺色</option>
          <option value="dark">深色</option>
          <option value="ink">電子紙</option>
        </select>
        {!sourceOpen && !conflict && (
          <button onClick={() => setLine(0)}>Source</button>
        )}
      </header>
      {error && (!taskDraft || sourceOpen || conflict) && (
        <p role="alert">{error}</p>
      )}
      <Suspense fallback={<p>載入原文…</p>}>
        {conflict ? (
          <Conflict {...props} />
        ) : sourceOpen ? (
          <Source
            {...props}
            line={line ?? 0}
            close={() => setLine(undefined)}
          />
        ) : (
          <>
            <nav className="bar">
              <button
                disabled={visible[0].day <= plan.year + "-01-01"}
                onClick={() => jump(single ? -1 : -7)}
              >
                {single ? "前一天" : "上一週"}
              </button>
              <input
                aria-label="指定日期"
                type="date"
                value={date}
                min={plan.year + "-01-01"}
                max={plan.year + "-12-31"}
                onChange={(e) => {
                  if (e.target.value) setFocus(e.target.value);
                }}
              />
              <button
                disabled={
                  visible[visible.length - 1].day >= plan.year + "-12-31"
                }
                onClick={() => jump(single ? 1 : 7)}
              >
                {single ? "後一天" : "下一週"}
              </button>
              <button onClick={() => setFocus("")}>今天</button>
              <button onClick={() => setMode(single ? "week" : "day")}>
                {single ? "週檢視" : "單日檢視"}
              </button>
              <button
                className="primary"
                disabled={locked}
                onClick={() => open({ date, slot: "AM" })}
              >
                ＋ 新增任務
              </button>
            </nav>
            <nav className="bar tools" aria-label="計畫管理">
              {tools.map((tool) => (
                <button
                  key={tool}
                  disabled={locked && tool !== "年度概覽"}
                  onClick={() => {
                    setError("");
                    bridge.editForms(rev, { panel: { tool, date } });
                  }}
                >
                  {tool}
                </button>
              ))}
            </nav>
            {s.forms.panel && (
              <Panel
                key={s.forms.panel.tool}
                {...props}
                tool={s.forms.panel.tool}
                // A remote edit can move the year under an open panel.
                date={inYear(plan.year, s.forms.panel.date)}
                go={setFocus}
                // The panel's own save moves the revision on; close the live
                // session so the draft leaves no copy behind.
                close={() =>
                  bridge.editForms(bridge.revision, { panel: undefined })
                }
              />
            )}
            {totals && (
              <div className="summary">
                本週 {completion(totals)} · 預估 {totals.est} 分 · 待做{" "}
                {totals.remaining} 分 · 實耗 {totals.actual} 分 · 未估{" "}
                {totals.unknown} 項 · {balanceLabel(totals.balance)}
              </div>
            )}
            {plan.warnings.map((w) => (
              <button key={w.line} onClick={() => setLine(w.line)}>
                第 {w.line} 行 · {w.message}
              </button>
            ))}
            <div className="bar filters">
              <select
                aria-label="篩選目標"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              >
                <option value="">所有目標</option>
                {[...plan.goals.values()].map((g) => (
                  <option key={g.f.id} value={g.f.id}>
                    {g.title} · {g.f.id}
                  </option>
                ))}
              </select>
              <select
                aria-label="篩選狀態"
                value={state}
                onChange={(e) => setState(e.target.value)}
              >
                <option value="">所有狀態</option>
                <option value="pending">待辦</option>
                <option value="blocked">受阻</option>
                <option value="done">已完成</option>
                <option value="skipped">已略過</option>
              </select>
              <select
                aria-label="篩選時段"
                value={filterSlot}
                onChange={(e) => setSlot(e.target.value)}
              >
                <option value="">所有時段</option>
                {slots.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {(state || filterSlot || goal) && (
                <button
                  onClick={() => {
                    setGoal("");
                    setSlot("");
                    setState("");
                  }}
                >
                  清除篩選
                </button>
              )}
              {!visible.some((d) => d.tasks.some(matches)) && (
                <span>
                  {state || filterSlot || goal ? "篩選無結果" : "本頁無排程"}
                </span>
              )}
            </div>
            <div className="scroller">
              <div className={single ? "grid single" : "grid"}>
                {visible.map(({ day }, i) => (
                  <button
                    className="day"
                    key={day}
                    aria-current={day === now ? "date" : undefined}
                    disabled={!day.startsWith(plan.year)}
                    onClick={() => {
                      setFocus(day);
                      setMode("day");
                    }}
                  >
                    {day.slice(5)} 週
                    {
                      "一二三四五六日"[
                        single ? days.findIndex((d) => d.day === day) : i
                      ]
                    }
                    {!day.startsWith(plan.year) ? " · 唯讀" : ""}
                  </button>
                ))}
                {slots.map((slot) =>
                  visible.map(({ day, tasks }) => (
                    <div
                      key={day + slot}
                      className="cell"
                      onDragOver={(e) => {
                        if (
                          dragging.current &&
                          !locked &&
                          day.startsWith(plan.year)
                        )
                          e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        drop(day, slot);
                      }}
                    >
                      <button
                        className="add"
                        disabled={locked || !day.startsWith(plan.year)}
                        aria-label={day + " " + slot + " 新增"}
                        onClick={() => open({ date: day, slot })}
                      >
                        {slot} ＋
                      </button>
                      {tasks
                        .filter((t) => t.slot === slot && matches(t))
                        .map((t) => (
                          <article
                            key={t.key}
                            draggable={!locked}
                            onDragStart={(e) => {
                              dragging.current = { task: t, rev };
                              e.dataTransfer.setData(
                                "application/x-planner-task",
                                "move",
                              );
                              e.dataTransfer.effectAllowed = "move";
                            }}
                            onDragEnd={() => {
                              dragging.current = null;
                            }}
                            className={t.done ? "done" : ""}
                          >
                            <button
                              className="title"
                              disabled={locked}
                              onClick={() => open({ date: day, slot, task: t })}
                            >
                              {t.title}
                            </button>
                            <small>
                              {t.base.kind === "rule" ? "循環 " : ""}
                              {t.on !== day ? "原定 " + t.on + " " : ""}
                              {t.est !== undefined ? t.est + " 分 " : ""}
                              {t.done
                                ? "完成日 " + (t.completed ?? "未知")
                                : t.skipped
                                  ? "已略過"
                                  : "待辦"}
                            </small>
                            {t.base.f.goal && (
                              <small>
                                {plan.goals.get(t.base.f.goal)?.title}
                              </small>
                            )}
                            {t.base.f.priority && (
                              <small>優先 {t.base.f.priority}</small>
                            )}
                            {!t.done && blocked(plan, t.base).length > 0 && (
                              <small>
                                受阻 · 尚待{" "}
                                {blocked(plan, t.base)
                                  .map((id) => plan.once.get(id)?.title)
                                  .join("、")}
                              </small>
                            )}
                            {!t.skipped && (
                              <button
                                disabled={locked}
                                onClick={() =>
                                  run(() =>
                                    bridge.commit(
                                      rev,
                                      change(plan, t, { type: "toggle" }),
                                    ),
                                  )
                                }
                              >
                                {t.done ? "取消完成" : "完成"}
                              </button>
                            )}
                            {t.base.kind === "rule" && !t.done && (
                              <button
                                disabled={locked}
                                onClick={() =>
                                  run(() =>
                                    bridge.commit(
                                      rev,
                                      change(plan, t, { type: "skip" }),
                                    ),
                                  )
                                }
                              >
                                {t.skipped ? "恢復" : "略過"}
                              </button>
                            )}
                          </article>
                        ))}
                    </div>
                  )),
                )}
              </div>
            </div>
            <p>
              {plan.zone} · 點選任務名稱可編輯或改期，也可拖放到其他日期或時段。
            </p>
            {taskDraft && (
              <TaskForm
                {...props}
                error={error}
                draft={taskDraft}
                close={() => {
                  setError("");
                  bridge.editForms(rev, { task: undefined });
                }}
                locate={(n) => {
                  setError("");
                  setLine(n);
                }}
              />
            )}
          </>
        )}
      </Suspense>
    </main>
  );
}
