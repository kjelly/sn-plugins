import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { addDays, inYear, slots, today } from "./calendar";
import { PlannerHostBridge } from "./standardnotes/PlannerHostBridge";
import { createEditorKit } from "./standardnotes/EditorKitRuntime";
import {
  change,
  stats,
  week,
  createTaskDraft,
  type TaskSelection,
} from "./tasks";
import { TaskForm } from "./TaskForm";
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
  const totals = stats(days);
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
            : source !== undefined || taskDraft || (setup && !plan.year)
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
            <div className="summary">
              本週{" "}
              {totals.total
                ? "完成 " +
                  totals.done +
                  " / " +
                  totals.total +
                  "（" +
                  Math.round((100 * totals.done) / totals.total) +
                  "%）"
                : "無排程"}
              {" · 略過 " +
                totals.skipped +
                " · 預估 " +
                totals.est +
                " 分 · 待做 " +
                totals.remaining +
                " 分 · 實耗 " +
                totals.actual +
                " 分 · 未估 " +
                totals.unknown +
                " 項"}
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
                    <div key={day + slot} className="cell">
                      <button
                        className="add"
                        disabled={locked || !day.startsWith(plan.year)}
                        aria-label={day + " " + slot + " 新增"}
                        onClick={() => open({ date: day, slot })}
                      >
                        {slot} ＋
                      </button>
                      {tasks
                        .filter((t) => t.slot === slot)
                        .map((t) => (
                          <article key={t.key} className={t.done ? "done" : ""}>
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
              {plan.zone} · 點選任務名稱可編輯或改期，循環規則可在 Source 修改。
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
