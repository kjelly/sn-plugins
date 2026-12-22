import { useMemo, useState } from "react";
import { monday, type Fields } from "./calendar";
import type { Plan } from "./document";
import { GoalChoice, Priority } from "./Fields";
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
  locked: boolean;
  save: (produce: () => string, done?: () => void) => void;
};

// A panel edit keeps the value the note had when typing began, so a remote
// change to the same field is reported instead of silently overwritten.
export type Draft = { values: Fields; base: Fields };

function typed<T extends Draft>(
  draft: T,
  current: Fields,
  name: string,
  value: string,
): T {
  return {
    ...draft,
    values: { ...draft.values, [name]: value },
    base: { ...draft.base, [name]: draft.base[name] ?? current[name] ?? "" },
  };
}
function drop<T extends Draft>(draft: T, name: string): T {
  const values = { ...draft.values };
  const base = { ...draft.base };
  delete values[name];
  delete base[name];
  return { ...draft, values, base };
}
function merged(current: Fields, draft: Draft) {
  return {
    values: { ...current, ...draft.values },
    conflicts: Object.keys(draft.values).filter(
      (k) =>
        draft.values[k] !== (current[k] ?? "") &&
        (draft.base[k] ?? "") !== (current[k] ?? ""),
    ),
  };
}
const trimmed = (fields: Fields, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, (fields[k] ?? "").trim()]));
const goalNames: Record<string, string> = {
  title: "目標名稱",
  period: "期間",
  parent: "上層目標",
  target: "目標值",
  current: "目前值",
  unit: "單位",
};
const weekNames: Record<string, string> = {
  title: "本週預期成果",
  capacity: "容量",
  goal: "關聯目標",
  priority: "優先順序",
};
function Overlap({
  external,
  conflicts,
  labels,
  adopt,
}: {
  external: Fields;
  conflicts: string[];
  labels: Record<string, string>;
  adopt: (name: string) => void;
}) {
  if (!conflicts.length) return null;
  return (
    <p role="alert">
      以下欄位已在外部變更，請先確認：
      {conflicts.map((k) => (
        <button key={k} type="button" onClick={() => adopt(k)}>
          採用外部{labels[k] ?? k}「{external[k] || "空白"}」
        </button>
      ))}
    </p>
  );
}
function Details({
  labels,
  fields,
  edit,
}: {
  labels: string[];
  fields: Fields;
  edit: (name: string, value: string) => void;
}) {
  return (
    <div className="pairs">
      {labels.map((k) => (
        <label key={k}>
          {k}
          <input
            name={k}
            value={fields[k] ?? ""}
            onChange={(e) => edit(k, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

export type GoalDraft = Draft & { id: string };
export function Goals({
  plan,
  locked,
  save,
  draft,
  update,
}: EditorProps & {
  draft?: GoalDraft;
  update: (draft?: GoalDraft) => void;
}) {
  const [id, setId] = useState(draft?.id ?? "");
  const kept: GoalDraft =
    draft?.id === id ? draft : { id, values: {}, base: {} };
  const entry = plan.goals.get(id),
    f = entry?.f;
  const info = entry && plan.records.get(entry);
  const current: Fields = {
    ...f,
    title: entry?.title ?? "",
    ...Object.fromEntries(
      goalLabels.map((k) => [k, info?.details.get(k)?.value ?? ""]),
    ),
  };
  const { values: fields, conflicts } = merged(current, kept);
  const edit = (name: string, value: string) =>
    update(typed(kept, current, name, value));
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
        onSubmit={(e) => {
          e.preventDefault();
          save(
            () => {
              if (conflicts.length)
                throw Error(
                  "外部變更尚未確認：" +
                    conflicts.map((k) => goalNames[k] ?? k).join("、"),
                );
              return saveRecord(
                plan,
                "goal",
                fields.title ?? "",
                {
                  ...trimmed(fields, ["parent", "target", "current", "unit"]),
                  id: id || "g_" + newId(),
                  period: fields.period || plan.year,
                },
                trimmed(fields, goalLabels),
              );
            },
            () => update(undefined),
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
          <input
            required
            name="title"
            value={fields.title ?? ""}
            onChange={(e) => edit("title", e.target.value)}
          />
        </label>
        <div className="pairs">
          <label>
            期間
            <select
              name="period"
              value={fields.period || plan.year}
              onChange={(e) => edit("period", e.target.value)}
            >
              {periods.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <GoalChoice
            parent
            plan={plan}
            fields={fields}
            onChange={(parent) => edit("parent", parent)}
          />
        </div>
        <Details labels={goalLabels} fields={fields} edit={edit} />
        <div className="bar">
          <label>
            目標值
            <input
              type="number"
              step="any"
              min="0"
              name="target"
              value={fields.target ?? ""}
              onChange={(e) => edit("target", e.target.value)}
            />
          </label>
          <label>
            目前值
            <input
              type="number"
              step="any"
              name="current"
              value={fields.current ?? ""}
              onChange={(e) => edit("current", e.target.value)}
            />
          </label>
          <label>
            單位
            <input
              name="unit"
              value={fields.unit ?? ""}
              onChange={(e) => edit("unit", e.target.value)}
            />
          </label>
        </div>
        <Overlap
          external={current}
          conflicts={conflicts}
          labels={goalNames}
          adopt={(name) => update(drop(kept, name))}
        />
        <button className="primary" disabled={locked}>
          儲存目標
        </button>
      </form>
    </>
  );
}

// Typed review input belongs to the note, not to one mounted panel: keep it
// with the session so a remote edit, lock change or note switch restores it.
export type WeekDraft = Draft & {
  start: string;
  snapshot: boolean;
};
export function Review({
  plan,
  locked,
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
    draft?.start === start
      ? draft
      : { start, values: {}, base: {}, snapshot: false };
  const current: Fields = {
    ...record?.f,
    title: record?.title ?? "",
    ...Object.fromEntries(
      weekLabels.map((k) => [k, info?.details.get(k)?.value ?? ""]),
    ),
  };
  const { values: fields, conflicts } = merged(current, kept);
  const edit = (name: string, v: string) =>
    update(typed(kept, current, name, v));
  const capacity = fields.capacity ?? "";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(
          () => {
            if (conflicts.length)
              throw Error(
                "外部變更尚未確認：" +
                  conflicts.map((k) => weekNames[k] ?? k).join("、"),
              );
            return saveRecord(
              plan,
              "week",
              fields.title ?? "",
              { start, ...trimmed(fields, ["capacity", "priority", "goal"]) },
              trimmed(fields, weekLabels),
              kept.snapshot,
            );
          },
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
          value={fields.title ?? ""}
          onChange={(e) => edit("title", e.target.value)}
        />
      </label>
      <Details labels={weekLabels} fields={fields} edit={edit} />
      <label>
        <input
          type="checkbox"
          name="snapshot"
          checked={kept.snapshot}
          onChange={(e) => update({ ...kept, snapshot: e.target.checked })}
        />
        另存本週統計快照
      </label>
      <Overlap
        external={current}
        conflicts={conflicts}
        labels={weekNames}
        adopt={(name) => update(drop(kept, name))}
      />
      <button className="primary" disabled={locked}>
        儲存週回顧
      </button>
      {info?.snapshots.map((s, i) => (
        <p key={i}>已存摘要：{s}</p>
      ))}
      {info?.transfers.map((s, i) => (
        <p key={i}>移轉明細：{s}</p>
      ))}
    </form>
  );
}
