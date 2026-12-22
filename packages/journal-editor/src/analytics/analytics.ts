import { compareDates } from "../model/dates.ts";
import type { JournalRecord, MetricDirection } from "../model/types.ts";

export interface AnalyticsFilters {
  dateFrom?: string;
  dateTo?: string;
  tag?: string;
}

export interface CalibrationBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  avgPredicted: number;
  actualRate: number;
  /** actualRate - avgPredicted (percentage points, -100..100). */
  gap: number;
}

export interface CalibrationEntry {
  recordId: string;
  title: string;
  confidence: number;
  result: "true" | "false";
  date: string;
}

export interface DecisionCalibrationReport {
  includedCount: number;
  excludedUnresolved: number;
  excludedMissingSnapshot: number;
  excludedMissingPrediction: number;
  overallAvgPredicted: number;
  overallActualRate: number;
  overallGap: number;
  buckets: CalibrationBucket[];
  entries: CalibrationEntry[];
}

function matchesTag(record: JournalRecord, tag?: string): boolean {
  if (!tag) return true;
  return record.tags.includes(tag);
}

function matchesDateRange(date: string | undefined, from?: string, to?: string): boolean {
  if (!from && !to) return true;
  if (!date) return false;
  if (from && compareDates(date, from) < 0) return false;
  if (to && compareDates(date, to) > 0) return false;
  return true;
}

function extractFrozenConfidence(record: JournalRecord): { confidence: number; date: string } | undefined {
  // Look for the earliest `submit` event carrying a frozen confidence snapshot.
  const submitEvents = record.events.filter((ev) => ev.action === "submit");
  if (submitEvents.length === 0) return undefined;
  const firstSubmit = submitEvents[0];
  const rawFromField = firstSubmit.fields.confidence ?? firstSubmit.fields.predictionConfidence;
  if (rawFromField !== undefined) {
    const cleaned = rawFromField.replace(/%$/, "").trim();
    const num = /^\d+$/.test(cleaned) ? Number(cleaned) : NaN;
    if (Number.isInteger(num) && num >= 0 && num <= 100) {
      return { confidence: num, date: firstSubmit.date };
    }
  }
  const inlineMatch = /@confidence\((\d+)\)/.exec(firstSubmit.rawText);
  if (inlineMatch) {
    const num = Number(inlineMatch[1]);
    if (Number.isInteger(num) && num >= 0 && num <= 100) {
      return { confidence: num, date: firstSubmit.date };
    }
  }
  // Fall back to the record's prediction confidence only if the submit event confirms a prediction snapshot existed.
  if (firstSubmit.rawText.includes("預測") && record.prediction?.confidence !== undefined) {
    return { confidence: record.prediction.confidence, date: firstSubmit.date };
  }
  return undefined;
}

function extractLatestResolvedResult(record: JournalRecord): { result: "true" | "false"; date: string } | undefined {
  // Walk events backwards for the latest explicit predictionResult resolution; fall back to current field.
  for (let i = record.events.length - 1; i >= 0; i -= 1) {
    const ev = record.events[i];
    if (ev.action === "review" || ev.action === "resolve-prediction" || ev.action === "complete") {
      const fieldVal = ev.fields.predictionResult;
      if (fieldVal === "true" || fieldVal === "false") {
        return { result: fieldVal, date: ev.date };
      }
      if (fieldVal === "unresolved") {
        return undefined;
      }
    }
  }
  if (record.predictionResult === "true" || record.predictionResult === "false") {
    return {
      result: record.predictionResult,
      date: record.reviewDate ?? record.prediction?.deadline ?? "",
    };
  }
  return undefined;
}

export function computeDecisionCalibration(
  records: JournalRecord[],
  filters: AnalyticsFilters = {},
): DecisionCalibrationReport {
  const seenIds = new Set<string>();
  const entries: CalibrationEntry[] = [];
  let excludedUnresolved = 0;
  let excludedMissingSnapshot = 0;
  let excludedMissingPrediction = 0;

  for (const record of records) {
    if (record.type !== "decision") continue;
    if (!matchesTag(record, filters.tag)) continue;

    // Deduplicate reopened/repeated IDs — each decision ID counts at most once.
    if (record.id && seenIds.has(record.id)) continue;
    if (record.id) seenIds.add(record.id);

    const snapshot = extractFrozenConfidence(record);
    const resolved = extractLatestResolvedResult(record);
    const refDate = resolved?.date || snapshot?.date || record.reviewDate;
    if (!matchesDateRange(refDate, filters.dateFrom, filters.dateTo)) continue;
    const hasPrediction = record.prediction !== undefined || record.predictionResult !== undefined;
    if (!hasPrediction) {
      excludedMissingPrediction += 1;
      continue;
    }

    if (!snapshot) {
      excludedMissingSnapshot += 1;
      continue;
    }

    if (!resolved) {
      excludedUnresolved += 1;
      continue;
    }

    entries.push({
      recordId: record.id,
      title: record.title,
      confidence: snapshot.confidence,
      result: resolved.result,
      date: refDate ?? "",
    });
  }

  // 10-pp buckets: 0-9, 10-19, ..., 80-89, 90-100 (100% included in last bucket).
  const buckets: CalibrationBucket[] = Array.from({ length: 10 }, (_, idx) => {
    const min = idx * 10;
    const max = idx === 9 ? 100 : min + 9;
    return {
      label: `${min}–${max}%`,
      min,
      max,
      count: 0,
      avgPredicted: 0,
      actualRate: 0,
      gap: 0,
    };
  });

  const bucketSums = buckets.map(() => ({ predicted: 0, actual: 0 }));
  let totalPredicted = 0;
  let totalActual = 0;

  for (const entry of entries) {
    const idx = entry.confidence === 100 ? 9 : Math.floor(entry.confidence / 10);
    buckets[idx].count += 1;
    bucketSums[idx].predicted += entry.confidence;
    const hit = entry.result === "true" ? 100 : 0;
    bucketSums[idx].actual += hit;
    totalPredicted += entry.confidence;
    totalActual += hit;
  }

  for (let i = 0; i < buckets.length; i += 1) {
    const count = buckets[i].count;
    if (count > 0) {
      const avgPredicted = bucketSums[i].predicted / count;
      const actualRate = bucketSums[i].actual / count;
      buckets[i].avgPredicted = round1(avgPredicted);
      buckets[i].actualRate = round1(actualRate);
      buckets[i].gap = round1(actualRate - avgPredicted);
    }
  }

  const includedCount = entries.length;
  const overallAvgPredicted = includedCount > 0 ? round1(totalPredicted / includedCount) : 0;
  const overallActualRate = includedCount > 0 ? round1(totalActual / includedCount) : 0;

  return {
    includedCount,
    excludedUnresolved,
    excludedMissingSnapshot,
    excludedMissingPrediction,
    overallAvgPredicted,
    overallActualRate,
    overallGap: includedCount > 0 ? round1(overallActualRate - overallAvgPredicted) : 0,
    buckets,
    entries,
  };
}

export interface ExperimentMetricPoint {
  date: string;
  obsId: string;
  experimentId: string;
  group?: string;
  value: number;
}

export interface ExperimentMetricGroup {
  key: string;
  metric: string;
  unit: string;
  direction?: MetricDirection;
  count: number;
  average: number;
  latest: number;
  baseline: number | null;
  /** (latest - baseline) / |baseline|, or null when baseline is missing or zero. */
  changeRate: number | null;
  changeLabel: string;
  trendStatus: "improved" | "regressed" | "unchanged" | "neutral";
  trendLabel: string;
  points: ExperimentMetricPoint[];
  mixedUnitWarning: boolean;
}

export interface ExperimentAnalyticsReport {
  groups: ExperimentMetricGroup[];
  skippedMissingValue: number;
  mixedUnitMetrics: string[];
}

function parseBaselineNumber(raw: string | undefined, metric: string, unit: string, defaultUnit: string, single: boolean): number | null {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const metricMatch = new RegExp(`@metric\\(${escapeRegExp(metric)}\\)`).test(trimmed);
    const valMatch = /@value\(([+-]?\d+(?:\.\d+)?)\)/.exec(trimmed);
    const baselineUnit = /@unit\(([^)]+)\)/.exec(trimmed)?.[1].trim() ?? defaultUnit;
    if (metricMatch && valMatch && baselineUnit === unit) {
      const n = Number(valMatch[1]);
      if (Number.isFinite(n)) return n;
    }
  }
  if (!single) return null;
  const simpleMatch = /^([+-]?\d+(?:\.\d+)?)\s*([\p{L}%µ°][\p{L}\d%µ°/]*)?$/u.exec(raw.trim());
  if (simpleMatch && (simpleMatch[2] ?? defaultUnit) === unit) {
    const n = Number(simpleMatch[1]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function computeExperimentMetrics(
  records: JournalRecord[],
  filters: AnalyticsFilters = {},
): ExperimentAnalyticsReport {
  let skippedMissingValue = 0;
  const unitsByMetric = new Map<string, Set<string>>();
  const directionsByMetric = new Map<string, MetricDirection | undefined>();
  const baselineByMetric = new Map<string, number | null>();

  const grouped = new Map<string, {
    metric: string;
    unit: string;
    points: ExperimentMetricPoint[];
  }>();

  for (const record of records) {
    if (record.type !== "experiment") continue;
    if (!matchesTag(record, filters.tag)) continue;

    for (const [metricName, def] of record.metricDefs) {
      if (def.direction && !directionsByMetric.has(metricName)) {
        directionsByMetric.set(metricName, def.direction);
      }
    }

    const metrics = new Set([...record.metricDefs.keys(), ...record.observations.map(o => o.metric).filter(Boolean)]);
    for (const obs of record.observations) {
      if (!matchesDateRange(obs.observedAt, filters.dateFrom, filters.dateTo)) continue;
      if (obs.value === undefined || !Number.isFinite(obs.value) || !obs.metric) {
        skippedMissingValue += 1;
        continue;
      }
      const defaultUnit = record.metricDefs.get(obs.metric)?.unit ?? "(無單位)";
      const unit = obs.unit ?? defaultUnit;
      const unitSet = unitsByMetric.get(obs.metric) ?? new Set<string>();
      unitSet.add(unit);
      unitsByMetric.set(obs.metric, unitSet);

      const key = `${obs.metric}::${unit}`;
      const bucket = grouped.get(key) ?? { metric: obs.metric, unit, points: [] };
      bucket.points.push({
        date: obs.observedAt,
        obsId: obs.id,
        experimentId: record.id,
        group: obs.group,
        value: obs.value,
      });
      grouped.set(key, bucket);

      if (!baselineByMetric.has(key)) {
        const parsed = parseBaselineNumber(record.sections.get("基準")?.body, obs.metric, unit, defaultUnit, metrics.size === 1);
        if (parsed !== null) baselineByMetric.set(key, parsed);
      }
    }
  }

  const mixedUnitMetrics = Array.from(unitsByMetric.entries())
    .filter(([, units]) => units.size > 1)
    .map(([metric]) => metric)
    .sort();
  const mixedSet = new Set(mixedUnitMetrics);

  const groups: ExperimentMetricGroup[] = [];
  for (const [key, data] of grouped) {
    const sorted = data.points.slice().sort((a, b) => {
      const cmp = compareDates(a.date, b.date);
      if (cmp !== 0) return cmp;
      return a.obsId < b.obsId ? -1 : a.obsId > b.obsId ? 1 : 0;
    });
    const sum = sorted.reduce((acc, p) => acc + p.value, 0);
    const average = Math.round((sum / sorted.length) * 100) / 100;
    const latest = sorted[sorted.length - 1].value;

    const explicitBaseline = baselineByMetric.get(data.metric + "::" + data.unit) ?? null;
    const groupAPoint = sorted.find((p) => p.group === "A" || p.group === "baseline");
    const baseline = explicitBaseline !== null
      ? explicitBaseline
      : groupAPoint
        ? groupAPoint.value
        : sorted[0].value;

    let changeRate: number | null = null;
    let changeLabel = "無法計算";
    if (baseline !== null && baseline !== 0) {
      changeRate = (latest - baseline) / Math.abs(baseline);
      const pct = Math.round(changeRate * 1000) / 10;
      changeLabel = `${pct > 0 ? "+" : ""}${pct}%`;
    }

    const direction = directionsByMetric.get(data.metric);
    let trendStatus: ExperimentMetricGroup["trendStatus"] = "neutral";
    let trendLabel = "未指定方向";
    if (direction && changeRate !== null) {
      if (Math.abs(changeRate) < 1e-12) {
        trendStatus = "unchanged";
        trendLabel = "持平";
      } else if ((direction === "up" && changeRate > 0) || (direction === "down" && changeRate < 0)) {
        trendStatus = "improved";
        trendLabel = "改善";
      } else {
        trendStatus = "regressed";
        trendLabel = "退步";
      }
    } else if (direction && baseline === 0) {
      trendStatus = "neutral";
      trendLabel = "基準為零，無法計算";
    }

    groups.push({
      key,
      metric: data.metric,
      unit: data.unit,
      direction,
      count: sorted.length,
      average,
      latest,
      baseline,
      changeRate,
      changeLabel,
      trendStatus,
      trendLabel,
      points: sorted,
      mixedUnitWarning: mixedSet.has(data.metric),
    });
  }

  groups.sort((a, b) => a.key.localeCompare(b.key));

  return {
    groups,
    skippedMissingValue,
    mixedUnitMetrics,
  };
}
