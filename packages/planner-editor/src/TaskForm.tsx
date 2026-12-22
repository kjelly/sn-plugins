import { GoalChoice, Priority } from "./Fields";
import { useEffect, useRef } from "react";
import { monday, slots, weekday, weekdays, type Fields } from "./calendar";
import { addTask, change, type TaskDraft } from "./tasks";
import type { Props } from "./Source";

export function TaskForm({
  bridge,
  rev,
  run,
  draft,
  close,
  locate,
  error,
}: Props & {
  error: string;
  draft: TaskDraft;
  close: () => void;
  locate: (line: number) => void;
}) {
  const { task, date, slot, title, est, actual, freq, interval, until } = draft;
  const { goal, priority, depends } = draft;
  const links = { goal, priority, depends: depends.join(",") };
  const days = draft.days ?? weekdays.filter((_, i) => weekday(date) === i);
  const monthDay = draft.monthDay || String(+date.slice(8) || 1);
  const update = (patch: Partial<TaskDraft>) =>
    bridge.editForms(rev, { task: { ...draft, ...patch } });
  const { plan, locked } = bridge.current!;
  const min = plan.year + "-01-01",
    max = plan.year + "-12-31";
  const recurring = task?.base.kind === "rule";
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} aria-label="任務設定">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => {
            if (task)
              bridge.commitTask(
                rev,
                change(plan, task, {
                  type: "edit",
                  title,
                  date,
                  slot,
                  est,
                  actual,
                  links,
                }),
              );
            else {
              if (
                plan !== draft.plan &&
                !confirm("筆記已變更，仍要將新任務加入目前版本嗎？")
              )
                return;
              const f: Fields = { slot };
              if (goal) f.goal = goal;
              if (priority) f.priority = priority;
              if (!freq && depends.length) f.depends = links.depends;
              if (est) f.est = est;
              if (!freq) f.date = date;
              else {
                f.from = date;
                f.anchor =
                  freq === "WEEKLY"
                    ? monday(date)
                    : freq === "MONTHLY"
                      ? date.slice(0, 8) + "01"
                      : date;
                f.freq = freq;
                f.interval = interval;
                if (until) f.until = until;
                if (freq === "WEEKLY") f.byday = days.join(",");
                if (freq === "MONTHLY") f.bymonthday = monthDay;
              }
              bridge.commitTask(
                rev,
                addTask(plan, freq ? "rule" : "once", title, f),
              );
            }
          });
        }}
      >
        {error && <p role="alert">{error}</p>}
        <h2>{task ? (recurring ? "只改本次" : "編輯任務") : "新增任務"}</h2>
        {locked && <p role="status">筆記已鎖定，解除後才能儲存。</p>}
        {recurring && (
          <p>
            原定 {task.on} · {task.base.title}
          </p>
        )}
        <label>
          名稱
          <input
            name="title"
            required
            autoFocus={!locked}
            disabled={locked}
            value={title}
            onChange={(e) => update({ title: e.target.value })}
          />
        </label>
        <div className="bar">
          <label>
            {freq ? "生效日" : "日期"}
            <input
              type="date"
              required
              disabled={locked}
              value={date}
              min={min}
              max={max}
              onChange={(e) => update({ date: e.target.value })}
            />
          </label>
          <label>
            時段
            <select
              name="slot"
              disabled={locked}
              value={slot}
              onChange={(e) => update({ slot: e.target.value })}
            >
              {slots.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          {!recurring && (
            <label>
              預估分鐘
              <input
                type="number"
                name="est"
                min="0"
                disabled={locked}
                value={est}
                onChange={(e) => update({ est: e.target.value })}
              />
            </label>
          )}
          {task && (
            <label>
              實耗分鐘
              <input
                type="number"
                name="actual"
                min="0"
                disabled={locked}
                value={actual}
                onChange={(e) => update({ actual: e.target.value })}
              />
            </label>
          )}
        </div>
        {!task && (
          <label>
            重複
            <select
              disabled={locked}
              value={freq}
              onChange={(e) => update({ freq: e.target.value })}
            >
              <option value="">單次</option>
              <option value="DAILY">每日</option>
              <option value="WEEKLY">每週</option>
              <option value="MONTHLY">每月</option>
            </select>
          </label>
        )}
        {freq && (
          <fieldset disabled={locked}>
            <label>
              間隔
              <input
                name="interval"
                type="number"
                min="1"
                max={freq === "DAILY" ? 365 : freq === "WEEKLY" ? 104 : 120}
                required
                value={interval}
                onChange={(e) => update({ interval: e.target.value })}
              />
            </label>
            <label>
              截止日（含）
              <input
                name="until"
                type="date"
                value={until}
                onChange={(e) => update({ until: e.target.value })}
                min={date}
                max={max}
              />
            </label>
            {freq === "WEEKLY" &&
              weekdays.map((day, i) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    name="day"
                    checked={days.includes(day)}
                    onChange={(e) =>
                      update({
                        days: weekdays.filter((d) =>
                          d === day ? e.target.checked : days.includes(d),
                        ),
                      })
                    }
                    value={day}
                  />
                  {"一二三四五六日"[i]}
                </label>
              ))}
            {freq === "MONTHLY" && (
              <label>
                每月
                <select
                  name="day"
                  value={monthDay}
                  onChange={(e) => update({ monthDay: e.target.value })}
                >
                  {Array.from({ length: 31 }, (_, i) => (
                    <option key={i}>{i + 1}</option>
                  ))}
                  <option value="-1">月底</option>
                </select>
              </label>
            )}
          </fieldset>
        )}
        {!recurring && (
          <fieldset className="bar" disabled={locked}>
            <GoalChoice
              plan={plan}
              fields={{ goal }}
              onChange={(goal) => update({ goal })}
            />
            <Priority
              fields={{ priority }}
              onChange={(priority) => update({ priority })}
            />
          </fieldset>
        )}
        {!recurring && !freq && plan.once.size > Number(!!task) && (
          <details>
            <summary>前置任務（{depends.length}）</summary>
            {[...plan.once.values()]
              .filter((e) => e !== task?.base)
              .map((e) => (
                <label key={e.f.id}>
                  <input
                    name="depends"
                    value={e.f.id}
                    type="checkbox"
                    disabled={locked}
                    checked={depends.includes(e.f.id)}
                    onChange={(event) =>
                      update({
                        depends: event.target.checked
                          ? [...depends, e.f.id]
                          : depends.filter((id) => id !== e.f.id),
                      })
                    }
                  />
                  {e.title} · {e.f.id} {e.done ? "已完成" : ""}
                </label>
              ))}
          </details>
        )}
        <div className="bar">
          <button type="button" onClick={close}>
            取消
          </button>
          {task && (
            <button
              type="button"
              onClick={() => locate((task.exception ?? task.base).line)}
            >
              定位原文
            </button>
          )}
          {task && !recurring && (
            <>
              <button
                type="button"
                disabled={locked}
                onClick={() =>
                  run(() => {
                    const dirty =
                      goal !== (task.base.f.goal ?? "") ||
                      priority !== (task.base.f.priority ?? "") ||
                      links.depends !== (task.base.f.depends ?? "") ||
                      title !== task.title ||
                      date !== task.date ||
                      slot !== task.slot ||
                      est !== (task.est?.toString() ?? "") ||
                      actual !== (task.actual?.toString() ?? "");
                    if (dirty && !confirm("捨棄未儲存的修改並複製原任務？"))
                      return;
                    bridge.commitTask(
                      rev,
                      change(plan, task, { type: "copy" }),
                    );
                  })
                }
              >
                複製
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() =>
                  run(() => {
                    if (confirm("刪除「" + task.title + "」及完整子清單？")) {
                      bridge.commitTask(
                        rev,
                        change(plan, task, { type: "delete" }),
                      );
                    }
                  })
                }
              >
                刪除
              </button>
            </>
          )}
          <button className="primary" disabled={locked}>
            儲存
          </button>
        </div>
      </form>
    </dialog>
  );
}
