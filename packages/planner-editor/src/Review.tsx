import { useMemo, useState } from "react";
import { monday, type Fields } from "./calendar";
import type { Entry, Plan } from "./document";
import { GoalChoice, Priority, values } from "./Fields";
import { goalLabels, weekLabels } from "./relations";
import { balanceLabel, load, overview, progress, saveRecord } from "./records";
import { newId } from "./tasks";

export function completion(s: {
  total: number;
  done: number;
  skipped: number;
}) {
  return (
    (s.total
      ? "完成 " +
        s.done +
        " / " +
        s.total +
        "（" +
        Math.round((100 * s.done) / s.total) +
        "%）"
      : "無排程") +
    " · 略過 " +
    s.skipped
  );
}
export function Annual({
  plan,
  go,
}: {
  plan: Plan;
  go: (date: string) => void;
}) {
  const data = useMemo(() => overview(plan), [plan]);
  return (
    <>
      <h3>全年 · {completion(data.year)}</h3>
      <div className="months">
        {data.groups.map((m, i) => (
          <button
            key={i}
            onClick={() =>
              go(plan.year + "-" + String(i + 1).padStart(2, "0") + "-01")
            }
          >
            <b>{i + 1} 月</b>
            <br />
            {completion(m)}
          </button>
        ))}
      </div>
      <h3>目標進度</h3>
      {[...plan.goals.values()].map((g) => (
        <p key={g.f.id}>
          {g.f.period} · {g.title} · {progress(g.f)}
        </p>
      ))}
      {!plan.goals.size && <p>尚未建立目標</p>}
    </>
  );
}
type EditorProps = {
  plan: Plan;
  save: (produce: () => string, done?: () => void) => void;
};
function Details({
  plan,
  entry,
  labels,
  draft,
  edit,
}: {
  plan: Plan;
  entry?: Entry;
  labels: string[];
  draft?: Fields;
  edit?: (name: string, value: string) => void;
}) {
  const fields = entry && plan.records.get(entry)?.details;
  return (
    <div className="pairs">
      {labels.map((k) => (
        <label key={k}>
          {k}
          <input
            name={k}
            defaultValue={edit ? undefined : fields?.get(k)?.value}
            value={edit ? (draft?.[k] ?? fields?.get(k)?.value ?? "") : undefined}
            onChange={edit ? (e) => edit(k, e.target.value) : undefined}
          />
        </label>
      ))}
    </div>
  );
}

export function Goals({ plan, save }: EditorProps) {
  const [id, setId] = useState("");
  const entry = plan.goals.get(id),
    f = entry?.f;
  const periods = [
    plan.year,
    ...[1, 2, 3, 4].map((q) => plan.year + "-Q" + q),
    ...Array.from(
      { length: 12 },
      (_, i) => plan.year + "-" + String(i + 1).padStart(2, "0"),
    ),
  ];
  return (
    <>
      <label>
        選擇目標
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">建立目標</option>
          {[...plan.goals.values()].map((g) => (
            <option key={g.f.id} value={g.f.id}>
              {g.f.period} · {g.title} · {progress(g.f)}
            </option>
          ))}
        </select>
      </label>
      <form
        key={id}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          save(() =>
            saveRecord(
              plan,
              "goal",
              String(data.get("title")),
              {
                id: id || "g_" + newId(),
                ...values(data, [
                  "period",
                  "parent",
                  "target",
                  "current",
                  "unit",
                ]),
              },
              values(data, goalLabels),
            ),
          );
        }}
      >
        {f && (
          <p>
            {f.id} · 量化進度 {progress(f)}
          </p>
        )}
        <label>
          目標名稱
          <input required name="title" defaultValue={entry?.title} />
        </label>
        <div className="pairs">
          <label>
            期間
            <select name="period" defaultValue={f?.period}>
              {periods.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <GoalChoice parent plan={plan} fields={f} />
        </div>
        <Details plan={plan} entry={entry} labels={goalLabels} />
        <div className="bar">
          <label>
            目標值
            <input
              type="number"
              step="any"
              min="0"
              name="target"
              defaultValue={f?.target}
            />
          </label>
          <label>
            目前值
            <input
              type="number"
              step="any"
              name="current"
              defaultValue={f?.current}
            />
          </label>
          <label>
            單位
            <input name="unit" defaultValue={f?.unit} />
          </label>
        </div>
        <button className="primary">儲存目標</button>
      </form>
    </>
  );
}

// Typed review input belongs to the note, not to one mounted panel: keep it
// with the session so a remote edit, lock change or note switch restores it.
export type WeekDraft = {
  start: string;
  values: Fields;
  snapshot: boolean;
};
export function Review({
  plan,
  save,
  date,
  draft,
  update,
}: EditorProps & {
  date: string;
  draft?: WeekDraft;
  update: (draft?: WeekDraft) => void;
}) {
  const start = monday(date);
  const record = plan.weeks.get(start);
  const info = record && plan.records.get(record);
  const s = load(plan, date);
  const kept: WeekDraft =
    draft?.start === start ? draft : { start, values: {}, snapshot: false };
  const value = (name: string, of = "") => kept.values[name] ?? of;
  const edit = (name: string, v: string) =>
    update({ ...kept, values: { ...kept.values, [name]: v } });
  const fields = {
    ...record?.f,
    goal: value("goal", record?.f.goal),
    priority: value("priority", record?.f.priority),
  };
  const capacity = value("capacity", record?.f.capacity);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        save(
          () =>
            saveRecord(
              plan,
              "week",
              String(data.get("title")),
              { start, ...values(data, ["capacity", "priority", "goal"]) },
              values(data, weekLabels),
              data.has("snapshot"),
            ),
          () => update(undefined),
        );
      }}
    >
      <h3>
        {start} · {completion(s)}
      </h3>
      <p>
        預估 {s.est} 分 · 未估 {s.unknown} 項 · 待做 {s.remaining} 分 · 實耗{" "}
        {s.actual} 分 · 移轉 {s.transferred} 項
      </p>
      <div className="bar">
        <label>
          容量（分鐘）
          <input
            name="capacity"
            min="0"
            type="number"
            value={capacity}
            onChange={(e) => edit("capacity", e.target.value)}
          />
        </label>
        <b>{balanceLabel(capacity ? +capacity - s.est : undefined)}</b>
        <GoalChoice
          plan={plan}
          fields={fields}
          onChange={(goal) => edit("goal", goal)}
        />
        <Priority
          fields={fields}
          onChange={(priority) => edit("priority", priority)}
        />
      </div>
      <label>
        本週預期成果
        <input
          name="title"
          value={value("title", record?.title)}
          onChange={(e) => edit("title", e.target.value)}
        />
      </label>
      <Details
        plan={plan}
        entry={record}
        labels={weekLabels}
        draft={kept.values}
        edit={edit}
      />
      <label>
        <input
          type="checkbox"
          name="snapshot"
          checked={kept.snapshot}
          onChange={(e) => update({ ...kept, snapshot: e.target.checked })}
        />
        另存本週統計快照
      </label>
      <button className="primary">儲存週回顧</button>
      {info?.snapshots.map((s, i) => (
        <p key={i}>已存摘要：{s}</p>
      ))}
      {info?.transfers.map((s, i) => (
        <p key={i}>移轉明細：{s}</p>
      ))}
    </form>
  );
}
