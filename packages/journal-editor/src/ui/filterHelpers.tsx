import type { JournalRecord, RecordType } from "../model/types.ts";

export interface FilterState {
  query: string;
  tags: string[];
  status: string;
  dateFrom: string;
  dateTo: string;
  confidenceMin: string;
  confidenceMax: string;
  includeArchived: boolean;
}

export const DEFAULT_FILTERS: FilterState = {
  query: "",
  tags: [],
  status: "",
  dateFrom: "",
  dateTo: "",
  confidenceMin: "",
  confidenceMax: "",
  includeArchived: false,
};

export function hasActiveFilters(filters: FilterState): boolean {
  return Boolean(
    filters.query.trim()
    || filters.tags.length
    || filters.status
    || filters.dateFrom
    || filters.dateTo
    || filters.confidenceMin
    || filters.confidenceMax
    || filters.includeArchived,
  );
}

export function matchesFilters(record: JournalRecord, filters: FilterState): boolean {
  if (!filters.includeArchived && record.archivedDate) return false;
  if (!filters.tags.every(tag => record.tags.includes(tag))) return false;
  if (filters.status && record.status !== filters.status) return false;

  const refDate = record.snoozeDate ?? record.reviewDate ?? record.startDate;
  if (filters.dateFrom && (!refDate || refDate < filters.dateFrom)) return false;
  if (filters.dateTo && (!refDate || refDate > filters.dateTo)) return false;

  if (filters.confidenceMin !== "") {
    const min = Number(filters.confidenceMin);
    const conf = record.prediction?.confidence;
    if (conf === undefined || !Number.isFinite(min) || conf < min) return false;
  }
  if (filters.confidenceMax !== "") {
    const max = Number(filters.confidenceMax);
    const conf = record.prediction?.confidence;
    if (conf === undefined || !Number.isFinite(max) || conf > max) return false;
  }

  const q = filters.query.trim().toLowerCase();
  if (q) {
    const haystack = [
      record.id,
      record.title,
      record.tags.join(" "),
      record.freeBody,
      ...Array.from(record.sections.values()).map((s) => s.body),
    ]
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }

  return true;
}

export const RECORD_TYPE_LABELS: Record<RecordType, string> = {
  decision: "決策",
  experiment: "實驗",
  review: "一般回顧",
  mistake: "錯誤與教訓",
  insight: "可重用原則",
};

export const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pending: "待驗證",
  reviewed: "已回顧",
  cancelled: "已取消",
  planned: "規劃中",
  running: "進行中",
  paused: "已暫停",
  completed: "已完成",
  abandoned: "已中止",
  active: "啟用中",
};

export const OUTCOME_LABELS: Record<string, string> = {
  success: "成功",
  partial: "部分達成",
  failure: "失敗",
  unknown: "無法判定",
};

export const PREDICTION_LABELS: Record<string, string> = {
  true: "成立",
  false: "不成立",
  unresolved: "未判定",
};

export const CONCLUSION_LABELS: Record<string, string> = {
  supported: "支持假設",
  refuted: "反駁假設",
  inconclusive: "資料不足",
};

export function FilterBar({
  filters,
  onChange,
  allTags,
  statuses,
  showConfidence,
}: {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  allTags: string[];
  statuses: string[];
  showConfidence?: boolean;
}) {
  return (
    <div className="je-filter-bar" role="search" aria-label="篩選條件">
      <input
        type="search"
        className="je-input"
        placeholder="搜尋標題、ID、內容..."
        aria-label="搜尋關鍵字"
        value={filters.query}
        onChange={(e) => onChange({ ...filters, query: e.target.value })}
      />
      <select
        className="je-select"
        aria-label="標籤篩選"
        value=""
        onChange={(e) => onChange({ ...filters, tags: e.target.value ? [...filters.tags, e.target.value] : [] })}
      >
        <option value="">{filters.tags.length ? "再加標籤（須全部符合）" : "全部標籤"}</option>
        {allTags.filter(tag => !filters.tags.includes(tag)).map((tag) => (
          <option key={tag} value={tag}>#{tag}</option>
        ))}
      </select>
      {filters.tags.map(tag => (
        <button key={tag} type="button" className="je-btn" aria-label={`移除標籤篩選 ${tag}`}
          onClick={() => onChange({ ...filters, tags: filters.tags.filter(t => t !== tag) })}>#{tag} ×</button>
      ))}
      <select
        className="je-select"
        aria-label="狀態篩選"
        value={filters.status}
        onChange={(e) => onChange({ ...filters, status: e.target.value })}
      >
        <option value="">全部狀態</option>
        {statuses.map((s) => (
          <option key={s} value={s}>{STATUS_LABELS[s] ?? s}</option>
        ))}
      </select>
      <input
        type="date"
        className="je-input"
        aria-label="起始日期"
        value={filters.dateFrom}
        onChange={(e) => onChange({ ...filters, dateFrom: e.target.value })}
      />
      <input
        type="date"
        className="je-input"
        aria-label="結束日期"
        value={filters.dateTo}
        onChange={(e) => onChange({ ...filters, dateTo: e.target.value })}
      />
      {showConfidence && (
        <>
          <input
            type="number"
            min={0}
            max={100}
            className="je-input je-input-num"
            placeholder="信心≥"
            aria-label="最低信心百分比"
            value={filters.confidenceMin}
            onChange={(e) => onChange({ ...filters, confidenceMin: e.target.value })}
          />
          <input
            type="number"
            min={0}
            max={100}
            className="je-input je-input-num"
            placeholder="信心≤"
            aria-label="最高信心百分比"
            value={filters.confidenceMax}
            onChange={(e) => onChange({ ...filters, confidenceMax: e.target.value })}
          />
        </>
      )}
      <label className="je-checkbox">
        <input
          type="checkbox"
          checked={filters.includeArchived}
          onChange={(e) => onChange({ ...filters, includeArchived: e.target.checked })}
        />
        含已封存
      </label>
      {hasActiveFilters(filters) && (
        <button
          type="button"
          className="je-btn je-btn-ghost"
          onClick={() => onChange(DEFAULT_FILTERS)}
        >
          清除條件
        </button>
      )}
    </div>
  );
}
