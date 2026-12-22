import { useEffect, useRef, useState } from "react";
import { monday, slots, weekday, weekdays, type Fields } from "./calendar";
import { addTask, change, type Task } from "./tasks";
import type { Props } from "./Source";

export type Selection = {
  date: string;
  slot: string;
  task?: Task;
};
export function TaskForm({
  bridge,
  rev,
  run,
  selection,
  close,
  locate,
  error,
}: Props & {
  error: string;
  selection: Selection;
  close: () => void;
  locate: (line: number) => void;
}) {
  const { task } = selection;
  const { plan, locked } = bridge.current!;
  const [date, setDate] = useState(selection.date);
  const [freq, setFreq] = useState("");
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
          const data = new FormData(e.currentTarget);
          const get = (k: string) => String(data.get(k) ?? "");
          run(() => {
            const title = get("title"),
              slot = get("slot"),
              est = get("est"),
              actual = get("actual");
            if (task)
              bridge.commit(
                rev,
                change(plan, task, {
                  type: "edit",
                  title,
                  date,
                  slot,
                  est,
                  actual,
                }),
              );
            else {
              const f: Fields = { slot };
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
                f.interval = get("interval");
                if (get("until")) f.until = get("until");
                if (freq === "WEEKLY") f.byday = data.getAll("day").join(",");
                if (freq === "MONTHLY") f.bymonthday = get("day");
              }
              bridge.commit(
                rev,
                addTask(plan, freq ? "rule" : "once", title, f),
              );
            }
            close();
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
          <input name="title" required autoFocus defaultValue={task?.title} />
        </label>
        <div className="bar">
          <label>
            {freq ? "生效日" : "日期"}
            <input
              type="date"
              required
              value={date}
              min={min}
              max={max}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label>
            時段
            <select name="slot" defaultValue={selection.slot}>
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
                defaultValue={task?.est}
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
                defaultValue={task.actual}
              />
            </label>
          )}
        </div>
        {!task && (
          <label>
            重複
            <select value={freq} onChange={(e) => setFreq(e.target.value)}>
              <option value="">單次</option>
              <option value="DAILY">每日</option>
              <option value="WEEKLY">每週</option>
              <option value="MONTHLY">每月</option>
            </select>
          </label>
        )}
        {freq && (
          <fieldset>
            <label>
              間隔
              <input
                name="interval"
                type="number"
                min="1"
                max={freq === "DAILY" ? 365 : freq === "WEEKLY" ? 104 : 120}
                required
                defaultValue="1"
              />
            </label>
            <label>
              截止日（含）
              <input name="until" type="date" min={date} max={max} />
            </label>
            {freq === "WEEKLY" &&
              weekdays.map((day, i) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    name="day"
                    defaultChecked={weekday(date) === i}
                    value={day}
                  />
                  {"一二三四五六日"[i]}
                </label>
              ))}
            {freq === "MONTHLY" && (
              <label>
                每月
                <select name="day" defaultValue={+date.slice(8)}>
                  {Array.from({ length: 31 }, (_, i) => (
                    <option key={i}>{i + 1}</option>
                  ))}
                  <option value="-1">月底</option>
                </select>
              </label>
            )}
          </fieldset>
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
                    bridge.commit(rev, change(plan, task, { type: "copy" }));
                    close();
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
                      bridge.commit(
                        rev,
                        change(plan, task, { type: "delete" }),
                      );
                      close();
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
