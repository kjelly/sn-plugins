import type { Fields } from "./calendar";
import type { Plan } from "./document";

export function GoalChoice({
  plan,
  fields = {},
  parent = false,
  onChange,
}: {
  plan: Plan;
  fields?: Fields;
  parent?: boolean;
  onChange?: (value: string) => void;
}) {
  const key = parent ? "parent" : "goal";
  return (
    <label>
      {parent ? "上層目標" : "關聯目標"}
      <select
        name={key}
        defaultValue={onChange ? undefined : (fields[key] ?? "")}
        value={onChange ? (fields[key] ?? "") : undefined}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="">無</option>
        {[...plan.goals.values()]
          .filter((e) => !parent || e.f.id !== fields.id)
          .map((e) => (
            <option key={e.f.id} value={e.f.id}>
              {e.title} · {e.f.id}
            </option>
          ))}
      </select>
    </label>
  );
}
export function Priority({
  fields,
  onChange,
}: {
  fields?: Fields;
  onChange?: (value: string) => void;
}) {
  return (
    <label>
      優先順序
      <select
        name="priority"
        defaultValue={onChange ? undefined : (fields?.priority ?? "")}
        value={onChange ? (fields?.priority ?? "") : undefined}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="">未指定</option>
        <option value="1">1 高</option>
        <option value="2">2 中</option>
        <option value="3">3 低</option>
      </select>
    </label>
  );
}
