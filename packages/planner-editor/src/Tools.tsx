import { useEffect, useRef, useState } from "react";
import type { Plan, Entry } from "./document";
import {
  addDays,
  inYear,
  monday,
  slots,
  weekday,
  weekdays,
  type Fields,
} from "./calendar";
import { drop, merged, typed, withDraft, type Draft } from "./draft";
import { GoalChoice, Priority } from "./Fields";
import { occurrences, splitRule, transfer, type Preview } from "./schedule";
import { Annual, Goals, Overlap, Review } from "./Review";
import { carry } from "./carry";
import { week } from "./tasks";
import type { Props } from "./Source";

export const tools = [
  "年度概覽",
  "目標管理",
  "週回顧",
  "規則管理",
  "待移轉",
  "跨年草稿",
] as const;
export type Tool = (typeof tools)[number];
type Batch = {
  run: Props["run"];
  plan: Plan;
  date: string;
  // A confirmed batch may clear the draft of the record it was built from.
  preview: (result: Preview, done?: () => void) => void;
};

export type RuleDraft = Draft & { id: string; cut: string };
export type RuleDrafts = Record<string, RuleDraft>;
const ruleNames: Record<string, string> = {
  title: "規則名稱",
  slot: "時段",
  est: "預估分鐘",
  goal: "關聯目標",
  priority: "優先順序",
  freq: "重複",
  interval: "間隔",
  until: "截止日",
  byday: "星期",
  bymonthday: "每月日期",
};

function Rules({
  plan,
  date,
  preview,
  run,
  drafts,
  update,
}: Batch & {
  drafts?: RuleDrafts;
  update: (id: string, draft?: RuleDraft) => void;
}) {
  const [id, setId] = useState(() => {
    const drafted = Object.keys(drafts ?? {}).find((k) => plan.rules.has(k));
    return drafted ?? plan.rules.keys().next().value ?? "";
  });
  const entry = plan.rules.get(id);
  if (!entry) return <p>尚無循環規則。新增任務時可設定重複頻率。</p>;
  return (
    <>
      <label>
        選擇規則
        <select value={id} onChange={(e) => setId(e.target.value)}>
          {[...plan.rules.values()].map((e) => (
            <option value={e.f.id} key={e.f.id}>
              {e.title} · {e.f.id}
            </option>
          ))}
        </select>
      </label>
      <RuleEditor
        run={run}
        key={id}
        plan={plan}
        rule={entry}
        date={date}
        preview={preview}
        draft={drafts?.[id]}
        update={(draft) => update(id, draft)}
      />
    </>
  );
}
function RuleEditor({
  plan,
  rule,
  date,
  preview,
  run,
  draft,
  update,
}: Batch & {
  rule: Entry;
  draft?: RuleDraft;
  update: (draft?: RuleDraft) => void;
}) {
  const f = rule.f;
  const dates = occurrences(plan, f);
  const kept: RuleDraft = draft ?? {
    id: f.id,
    cut: dates.find((d) => d >= date) ?? dates[dates.length - 1] ?? "",
    values: {},
    base: {},
  };
  // A removed occurrence must not silently move a split or stop to another day.
  const cut = dates.includes(kept.cut) ? kept.cut : "";
  const history = [...plan.exceptions.values()]
    .filter((e) => e.f.rule === f.id)
    .sort((a, b) => a.f.on.localeCompare(b.f.on));
  const current: Fields = { ...f, title: rule.title };
  const { values: fields, conflicts } = merged(current, kept);
  const edit = (name: string, value: string) =>
    update(typed(kept, current, name, value));
  const freq = fields.freq || f.freq;
  const byday =
    freq === "WEEKLY"
      ? fields.byday ||
        // Unchecking every day must not bring the default day back.
        ("byday" in kept.values || !cut ? "" : weekdays[weekday(cut)])
      : "";
  const bymonthday =
    freq === "MONTHLY"
      ? fields.bymonthday || (cut ? String(+cut.slice(8)) : "")
      : "";
  return (
    <>
      <p>
        {f.from} — {f.until ?? plan.year + "-12-31"} · {dates.length} 次 · 起點{" "}
        {f.anchor}
        {f.parent && " · 來源 " + f.parent}
      </p>
      <details>
        <summary>例外紀錄（{history.length}）</summary>
        {history.map((e) => (
          <p key={e.f.on}>
            {e.f.on} {e.title}{" "}
            {e.f.state === "done"
              ? "已完成"
              : e.f.state === "skipped"
                ? "略過"
                : "待辦"}{" "}
            {e.f.moveTo && "→ " + e.f.moveTo} {e.f.moveSlot}
          </p>
        ))}
      </details>
      {!dates.length ? (
        <p>本年度無發生日，可在 Source 檢查週期。</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(() => {
              if (conflicts.length)
                throw Error(
                  "外部變更尚未確認：" +
                    conflicts.map((k) => ruleNames[k] ?? k).join("、"),
                );
              preview(
                splitRule(plan, rule, cut, {
                  title: fields.title ?? "",
                  fields: {
                    goal: fields.goal ?? "",
                    priority: fields.priority ?? "",
                    slot: fields.slot ?? "",
                    est: fields.est ?? "",
                    until: fields.until ?? "",
                    freq,
                    interval: fields.interval ?? "1",
                    anchor:
                      f.freq === freq && f.interval === fields.interval
                        ? f.anchor
                        : freq === "WEEKLY"
                          ? monday(cut)
                          : freq === "MONTHLY"
                            ? cut.slice(0, 8) + "01"
                            : cut,
                    byday,
                    bymonthday,
                  },
                }),
                () => update(undefined),
              );
            });
          }}
        >
          <label>
            從原定日開始
            <select
              required
              value={cut}
              onChange={(e) => update({ ...kept, cut: e.target.value })}
            >
              {!cut && (
                <option value="" disabled>
                  原定日已變更，請重新選擇
                </option>
              )}
              {dates.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <label>
            規則名稱
            <input
              required
              value={fields.title ?? ""}
              onChange={(e) => edit("title", e.target.value)}
            />
          </label>
          <div className="bar">
            <label>
              時段
              <select
                value={fields.slot ?? ""}
                onChange={(e) => edit("slot", e.target.value)}
              >
                {slots.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              預估分鐘
              <input
                type="number"
                min="0"
                value={fields.est ?? ""}
                onChange={(e) => edit("est", e.target.value)}
              />
            </label>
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
            重複
            <select value={freq} onChange={(e) => edit("freq", e.target.value)}>
              <option value="DAILY">每日</option>
              <option value="WEEKLY">每週</option>
              <option value="MONTHLY">每月</option>
            </select>
          </label>
          <fieldset>
            <label>
              間隔
              <input
                type="number"
                min="1"
                max={freq === "DAILY" ? 365 : freq === "WEEKLY" ? 104 : 120}
                required
                value={fields.interval ?? "1"}
                onChange={(e) => edit("interval", e.target.value)}
              />
            </label>
            <label>
              截止日（含）
              <input
                type="date"
                min={cut}
                max={plan.year + "-12-31"}
                value={fields.until ?? ""}
                onChange={(e) => edit("until", e.target.value)}
              />
            </label>
            {freq === "WEEKLY" &&
              weekdays.map((day, i) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={byday.split(",").includes(day)}
                    onChange={(e) =>
                      edit(
                        "byday",
                        weekdays
                          .filter((d) =>
                            d === day
                              ? e.target.checked
                              : byday.split(",").includes(d),
                          )
                          .join(","),
                      )
                    }
                  />
                  {"一二三四五六日"[i]}
                </label>
              ))}
            {freq === "MONTHLY" && (
              <label>
                每月
                <select
                  value={bymonthday}
                  onChange={(e) => edit("bymonthday", e.target.value)}
                >
                  {Array.from({ length: 31 }, (_, i) => (
                    <option key={i} value={String(i + 1)}>
                      {i + 1}
                    </option>
                  ))}
                  <option value="-1">月底</option>
                </select>
              </label>
            )}
          </fieldset>
          <Overlap
            external={current}
            conflicts={conflicts}
            labels={ruleNames}
            adopt={(name) => update(drop(kept, name))}
          />
          <div className="bar">
            <button className="primary" disabled={!cut}>
              預覽本次及未來
            </button>
            <button
              type="button"
              disabled={!cut}
              onClick={() =>
                run(() =>
                  preview(splitRule(plan, rule, cut), () => update(undefined)),
                )
              }
            >
              預覽停止規則
            </button>
          </div>
        </form>
      )}
    </>
  );
}
function Transfer({ plan, date, preview, run }: Batch) {
  const pending = week(plan, date)
    .flatMap((d) => d.tasks)
    .filter((t) => !t.done && !t.skipped);
  if (!pending.length) return <p>本週沒有待移轉項目。</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const selected = new Set(data.getAll("task"));
        run(() =>
          preview(
            transfer(
              plan,
              date,
              pending.filter((t) => selected.has(t.key)),
              String(data.get("date")),
              String(data.get("slot")),
            ),
          ),
        );
      }}
    >
      <p>選取本週未完成項目。移轉後會在原週留下明細。</p>
      <div className="choices">
        {pending.map((t) => (
          <label key={t.key}>
            <input name="task" type="checkbox" value={t.key} />
            {t.date} {t.slot} · {t.title} <small>{t.key}</small>
          </label>
        ))}
      </div>
      <div className="bar">
        <label>
          目標日期
          <input
            type="date"
            name="date"
            required
            min={plan.year + "-01-01"}
            max={plan.year + "-12-31"}
            defaultValue={inYear(plan.year, addDays(monday(date), 7))}
          />
        </label>
        <label>
          目標時段
          <select name="slot">
            {slots.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <button className="primary">預覽移轉</button>
      </div>
    </form>
  );
}

function Carry({ plan, run }: Props & { plan: Plan }) {
  const [result, setResult] = useState<ReturnType<typeof carry>>();
  const [status, setStatus] = useState("");
  return (
    <>
      <form
        hidden={!!result}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          run(() => setResult(carry(plan, data.getAll("id").map(String))));
        }}
      >
        <p>
          選擇延續到 {+plan.year + 1}{" "}
          年的規則與未完成單次任務。相關目標和上層目標一併複製，量化進度清空。歷史留在原篇。
        </p>
        <div className="choices">
          {[...plan.rules.values(), ...plan.once.values()]
            .filter((e) => !e.done)
            .map((e) => (
              <label key={e.f.id}>
                <input type="checkbox" name="id" value={e.f.id} />
                {e.kind === "rule" ? "規則" : e.f.date} · {e.title}
                <small>{e.f.id}</small>
              </label>
            ))}
        </div>
        <button className="primary">產生跨年草稿</button>
      </form>
      {result && (
        <>
          <h3>ID 對照</h3>
          <ul>
            {[...result.mapping].map(([a, b]) => (
              <li key={a}>
                {a} → {b}
              </li>
            ))}
          </ul>
          <label>
            下一年度 Markdown
            <textarea
              readOnly
              value={result.text}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <p>剪貼簿含明文，請自行建立新筆記貼入，原篇保持不變。</p>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(result.text);
                setStatus("已複製");
              } catch {
                setStatus("請選取上方文字手動複製");
              }
            }}
          >
            複製草稿
          </button>
          <button
            onClick={() => {
              setResult(undefined);
              setStatus("");
            }}
          >
            重新選取
          </button>
          <span role="status">{status}</span>
        </>
      )}
    </>
  );
}

export function Panel({
  tool,
  date,
  close,
  go,
  ...props
}: Props & {
  tool: Tool;
  date: string;
  close: () => void;
  go: (d: string) => void;
}) {
  const { bridge, rev } = props;
  const { plan, locked, forms } = bridge.current!;
  const [pending, preview] = useState<{
    rev: number;
    result: Preview;
    done?: () => void;
  }>();
  const result = pending?.rev === rev ? pending.result : undefined;
  const [message, error] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  function run(fn: () => void) {
    error("");
    try {
      fn();
    } catch (e) {
      error(e instanceof Error ? e.message : "無法套用");
    }
  }
  // Input handlers use the rendered revision. Only cleanup after a successful
  // commit (update with no draft) needs the revision advanced by commit().
  const save = (produce: () => string, done?: () => void) =>
    run(() => {
      bridge.commit(rev, produce());
      done?.();
      close();
    });
  const batch = {
    plan,
    date,
    preview: (result: Preview, done?: () => void) => {
      preview({ rev, result, done });
    },
  };
  return (
    <dialog className="panel" ref={dialog} aria-label={tool} onCancel={close}>
      <div className="bar">
        <h2>{tool}</h2>
        <button className="close" onClick={close}>
          關閉
        </button>
      </div>
      {message && <p role="alert">{message}</p>}
      <fieldset
        className="panel-body"
        disabled={locked && tool !== "年度概覽"}
        hidden={!!result}
      >
        {tool === "年度概覽" && (
          <Annual
            plan={plan}
            go={(d) => {
              go(d);
              close();
            }}
          />
        )}
        {tool === "跨年草稿" && <Carry {...props} plan={plan} run={run} />}
        {tool === "目標管理" && (
          <Goals
            plan={plan}
            locked={locked}
            save={save}
            drafts={forms.goals}
            update={(id, goal) =>
              bridge.editForms(goal ? rev : bridge.revision, {
                goals: withDraft(bridge.current!.forms.goals, id, goal),
              })
            }
          />
        )}
        {tool === "週回顧" && (
          <Review
            plan={plan}
            locked={locked}
            date={date}
            save={save}
            drafts={forms.weeks}
            update={(start, week) =>
              bridge.editForms(week ? rev : bridge.revision, {
                weeks: withDraft(bridge.current!.forms.weeks, start, week),
              })
            }
          />
        )}
        {tool === "待移轉" && <Transfer {...batch} run={run} />}
        {tool === "規則管理" && (
          <Rules
            {...batch}
            run={run}
            drafts={forms.rules}
            update={(id, rule) =>
              bridge.editForms(rule ? rev : bridge.revision, {
                rules: withDraft(bridge.current!.forms.rules, id, rule),
              })
            }
          />
        )}
      </fieldset>
      {result && (
        <>
          <h3>{result.summary}</h3>
          <ul>
            {result.details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
          <details>
            <summary>核對套用後原文</summary>
            <textarea readOnly value={result.text} />
          </details>
          <button onClick={() => preview(undefined)}>返回修改</button>
          <button
            className="primary"
            disabled={locked}
            onClick={() => save(() => result.text, pending?.done)}
          >
            確認套用
          </button>
        </>
      )}
    </dialog>
  );
}
