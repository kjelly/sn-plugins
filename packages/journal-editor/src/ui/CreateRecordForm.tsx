import { useEffect, useState } from "react";
import type { CreateRecordInput } from "../commands/documentCommands.ts";
import { getLocalToday } from "../model/dates.ts";
import type { RecordType } from "../model/types.ts";
import { RECORD_TYPE_LABELS } from "./filterHelpers.tsx";

const createLabels = {
  decision: "新增決策", experiment: "新增實驗", review: "新增回顧", mistake: "錯誤與教訓", insight: "可重用原則",
};

const submitLabels = {
  decision: "建立草稿", experiment: "建立規劃中實驗", review: "建立回顧", mistake: "建立", insight: "建立",
};

export function CreateRecordForm({ types, readOnly, onDirtyChange, onCreate }: {
  types: RecordType[];
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onCreate: (input: CreateRecordInput) => boolean;
}) {
  const [type, setType] = useState<RecordType | null>(null);
  const [title, setTitle] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  function close() {
    setType(null);
    setTitle("");
    setDirty(false);
    onDirtyChange(false);
  }

  if (!type) return (
    <div className="je-actions">
      {types.map(kind => (
        <button key={kind} type="button" className="je-btn je-btn-primary" disabled={readOnly} onClick={() => setType(kind)}>
          + {createLabels[kind]}
        </button>
      ))}
    </div>
  );

  const knowledge = type === "mistake" || type === "insight";
  return (
    <form className="je-panel je-form"
      onChange={() => { setDirty(true); onDirtyChange(true); }}
      onSubmit={event => {
        event.preventDefault();
        if (readOnly || !title.trim()) return;
        const data = new FormData(event.currentTarget);
        const value = (name: string) => String(data.get(name) ?? "");
        const words = (name: string) => value(name).split(/\s+/).filter(Boolean);
        if (onCreate({
          type, title, tags: words("tags"), refs: words("refs"),
          startDate: value("start") || undefined, reviewDate: value("review") || undefined,
          interval: value("interval") || undefined, freeBody: value("body") || undefined,
        })) close();
      }}
    >
      <h3 className="je-subtitle">新增{RECORD_TYPE_LABELS[type]}</h3>
      <fieldset className="je-form-grid" disabled={readOnly}>
        <label>標題<input className="je-input" value={title} onChange={e => setTitle(e.target.value)} /></label>
        {type === "experiment" && <label>開始日<input type="date" name="start" className="je-input" defaultValue={getLocalToday()} /></label>}
        {!knowledge && <label>回顧日<input type="date" name="review" className="je-input" /></label>}
        {knowledge && <label>引用 ID（空白分隔）<input name="refs" className="je-input" placeholder="d-01 e-01" /></label>}
        {type === "review" && <label>週期（選填，如 1m / 2w / 7d / 1y）<input name="interval" className="je-input" /></label>}
        <label>標籤<input name="tags" className="je-input" /></label>
        {type === "review" && <label className="je-span-all">說明<textarea name="body" className="je-textarea" /></label>}
      </fieldset>
      <div className="je-actions">
        <button type="submit" className="je-btn je-btn-primary" disabled={!title.trim() || readOnly}>{submitLabels[type]}</button>
        <button type="button" className="je-btn je-btn-ghost" onClick={() => {
          if (!dirty || window.confirm("確定捨棄尚未建立的紀錄嗎？")) close();
        }}>取消</button>
      </div>
    </form>
  );
}
