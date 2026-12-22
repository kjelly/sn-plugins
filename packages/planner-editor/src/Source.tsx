import { useEffect, useRef, useState } from "react";
import { parse, template } from "./document";
import { today } from "./calendar";
import type { PlannerHostBridge } from "./standardnotes/PlannerHostBridge";

export type Props = {
  bridge: PlannerHostBridge;
  rev: number;
  run: (fn: () => void) => void;
};
export function Conflict({ bridge, rev, run }: Props) {
  const s = bridge.current!;
  const local = s.source ?? s.plan.text;
  const merged = s.merged ?? local;
  return (
    <section>
      <h2>版本衝突 · 已暫停寫入</h2>
      <div className="compare">
        <label>
          本地版本
          <textarea readOnly value={local} />
        </label>
        <label>
          外部版本
          <textarea readOnly value={s.remote} />
        </label>
      </div>
      <label>
        人工合併
        <textarea
          readOnly={s.locked}
          value={merged}
          onChange={(e) => bridge.editMerge(rev, e.target.value)}
        />
      </label>
      <button
        disabled={s.locked}
        onClick={() =>
          run(() => {
            if (confirm("捨棄本地修改並採用外部版本？")) bridge.resolve(rev);
          })
        }
      >
        採用外部版本
      </button>
      <button
        disabled={s.locked}
        onClick={() =>
          run(() => {
            if (confirm("以合併內容取代外部版本？"))
              bridge.resolve(rev, merged);
          })
        }
      >
        套用合併
      </button>
    </section>
  );
}
export default function Source({
  bridge,
  rev,
  run,
  close,
  line,
}: Props & { close: () => void; line: number }) {
  const { plan, locked, source, forms } = bridge.current!;
  const { year, zone } = forms.setup ?? {
    year: String(new Date().getFullYear()),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const [preview, setPreview] = useState<{ rev: number; text: string }>();
  const [query, setQuery] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const active = preview?.rev === rev ? preview : undefined;
  const text = source ?? plan.text;
  function jump(row: number) {
    const el = editor.current!;
    const start = el.value
      .split("\n")
      .slice(0, row - 1)
      .reduce((sum, s) => sum + s.length + 1, 0);
    el.focus();
    el.setSelectionRange(start, el.value.split("\n")[row - 1]?.length + start);
    el.scrollTop = Math.max(0, (row - 3) * 22);
  }
  useEffect(() => {
    if (line > 0) jump(line);
  }, [line]);
  return (
    <section>
      {!plan.year && !plan.errors.length && !active && source === undefined && (
        <fieldset disabled={locked}>
          <legend>
            {plan.text.trim() ? "保留原文並加入規劃區" : "建立年度計畫"}
          </legend>
          <label>
            年度
            <input
              type="number"
              min="1900"
              max="2100"
              value={year}
              onChange={(e) =>
                bridge.editForms(rev, { setup: { year: e.target.value, zone } })
              }
            />
          </label>
          <label>
            IANA 時區
            <input
              value={zone}
              onChange={(e) =>
                bridge.editForms(rev, { setup: { year, zone: e.target.value } })
              }
            />
          </label>
          <button
            onClick={() =>
              run(() => {
                try {
                  today(zone);
                } catch {
                  throw Error("請輸入有效時區，例如 Asia/Taipei");
                }
                const next = template(year, zone, plan.text);
                const doc = parse(next);
                if (!doc.year || doc.errors.length)
                  throw Error("請確認年度 1900–2100、時區及原文的保留章節");
                setPreview({ rev, text: next });
              })
            }
          >
            預覽建立
          </button>
        </fieldset>
      )}
      <div className="bar">
        <h2>Source</h2>
        <input
          aria-label="搜尋原文"
          placeholder="搜尋原文"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          disabled={!query}
          onClick={() =>
            run(() => {
              const el = editor.current!;
              let i = el.value.indexOf(query, el.selectionEnd);
              if (i < 0) i = el.value.indexOf(query);
              if (i < 0) throw Error("找不到文字");
              el.focus();
              el.setSelectionRange(i, i + query.length);
              el.scrollTop = Math.max(
                0,
                (el.value.slice(0, i).split("\n").length - 3) * 22,
              );
            })
          }
        >
          下一筆
        </button>
        {line > 0 && (
          <button onClick={() => jump(line)}>前往第 {line} 行</button>
        )}
      </div>
      {plan.errors.map((d, i) => (
        <button key={i} onClick={() => jump(d.line)}>
          第 {d.line} 行 · {d.message}
        </button>
      ))}
      <div className={active ? "compare" : ""}>
        <label>
          {active ? "原文" : "Markdown 原文"}
          <div className="code">
            <pre aria-hidden="true">
              {(active ? plan.text : text)
                .split("\n")
                .map((_, i) => i + 1)
                .join("\n")}
            </pre>
            <textarea
              ref={editor}
              wrap="off"
              spellCheck={false}
              aria-label="Markdown 原文"
              readOnly={locked || !!active}
              value={active ? plan.text : text}
              onScroll={(e) => {
                e.currentTarget.previousElementSibling!.scrollTop =
                  e.currentTarget.scrollTop;
              }}
              onChange={(e) =>
                bridge.draft(
                  rev,
                  plan.text.includes("\r\n")
                    ? e.target.value.replace(/\n/g, "\r\n")
                    : e.target.value,
                )
              }
            />
          </div>
        </label>
        {active && (
          <label>
            套用後預覽
            <textarea readOnly value={active.text} />
          </label>
        )}
      </div>
      {active ? (
        <>
          <button onClick={() => setPreview(undefined)}>取消預覽</button>
          <button
            className="primary"
            disabled={locked}
            onClick={() =>
              run(() => {
                bridge.commit(rev, active.text, true);
                setPreview(undefined);
                close();
              })
            }
          >
            確認套用
          </button>
        </>
      ) : (
        <>
          <button
            disabled={locked || source === undefined}
            onClick={() =>
              run(() => {
                if (confirm("捨棄尚未套用的原文修改？")) bridge.draft(rev);
              })
            }
          >
            捨棄草稿
          </button>
          <button
            disabled={locked || source === undefined}
            onClick={() => setPreview({ rev, text })}
          >
            預覽變更
          </button>
          {plan.year && !plan.errors.length && (
            <button disabled={source !== undefined} onClick={close}>
              返回排程
            </button>
          )}
        </>
      )}
    </section>
  );
}
