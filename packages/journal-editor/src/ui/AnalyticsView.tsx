import React, { useMemo, useState } from "react";
import { computeDecisionCalibration, computeExperimentMetrics } from "../analytics/analytics.ts";
import type { ParsedDocument } from "../model/types.ts";

export function AnalyticsView({ doc }: { doc: ParsedDocument }) {
  const [tag, setTag] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const filters = useMemo(
    () => ({ tag: tag || undefined, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined }),
    [tag, dateFrom, dateTo],
  );

  // Computed on demand only while this tab is mounted.
  const calibration = useMemo(() => computeDecisionCalibration(doc.records, filters), [doc, filters]);
  const expReport = useMemo(() => computeExperimentMetrics(doc.records, filters), [doc, filters]);

  return (
    <section className="je-section" aria-label="分析">
      <div className="je-filter-bar">
        <select className="je-select" aria-label="分析標籤篩選" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">全部標籤</option>
          {doc.allTags.map((t) => <option key={t} value={t}>#{t}</option>)}
        </select>
        <input type="date" className="je-input" aria-label="分析起始日期" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        <input type="date" className="je-input" aria-label="分析結束日期" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        {(tag || dateFrom || dateTo) && (
          <button type="button" className="je-btn je-btn-ghost" onClick={() => { setTag(""); setDateFrom(""); setDateTo(""); }}>
            清除條件
          </button>
        )}
      </div>

      <div className="je-panel">
        <h2 className="je-subtitle">決策預測校準（僅統計目前筆記）</h2>
        <p className="je-muted">
          納入：{calibration.includedCount} 筆 · 排除未判定：{calibration.excludedUnresolved} 筆 · 排除缺提交快照：{calibration.excludedMissingSnapshot} 筆 · 無二元預測：{calibration.excludedMissingPrediction} 筆
        </p>
        {calibration.includedCount > 0 && (
          <p>
            整體平均預測機率：<strong>{calibration.overallAvgPredicted}%</strong> · 實際成立率：<strong>{calibration.overallActualRate}%</strong> · 差距（實際 − 預測）：<strong>{calibration.overallGap > 0 ? `+${calibration.overallGap}` : calibration.overallGap} 個百分點</strong>
          </p>
        )}
        <div className="je-table-wrap">
          <table className="je-table">
            <thead>
              <tr>
                <th>信心區間</th>
                <th>樣本數</th>
                <th>平均預測機率</th>
                <th>實際成立率</th>
                <th>差距（百分點）</th>
              </tr>
            </thead>
            <tbody>
              {calibration.buckets.map((b) => (
                <tr key={b.label}>
                  <td>{b.label}</td>
                  <td>{b.count}</td>
                  <td>{b.count > 0 ? `${b.avgPredicted}%` : "—"}</td>
                  <td>{b.count > 0 ? `${b.actualRate}%` : "—"}</td>
                  <td>{b.count > 0 ? `${b.gap > 0 ? `+${b.gap}` : b.gap}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="je-panel">
        <h2 className="je-subtitle">實驗指標趨勢與比較（按指標＋單位分組）</h2>
        <p className="je-muted">已略過缺值或無指標觀察：{expReport.skippedMissingValue} 筆</p>
        {expReport.mixedUnitMetrics.length > 0 && (
          <div className="je-banner je-banner-warn">
            偵測到混合單位指標：{expReport.mixedUnitMetrics.join(", ")}（已分開計算，未強行合併）
          </div>
        )}
        {expReport.groups.length === 0 ? (
          <p className="je-empty">尚無符合條件的數值觀察紀錄。</p>
        ) : (
          <div className="je-table-wrap">
            <table className="je-table">
              <thead>
                <tr>
                  <th>指標</th>
                  <th>單位</th>
                  <th>樣本數</th>
                  <th>平均值</th>
                  <th>基準值</th>
                  <th>最新值</th>
                  <th>變化率 (新−基)/|基|</th>
                  <th>判定</th>
                </tr>
              </thead>
              <tbody>
                {expReport.groups.map((g) => (
                  <tr key={g.key}>
                    <td>
                      {g.metric}
                      {g.mixedUnitWarning && <span className="je-badge je-badge-today"> 混合單位</span>}
                    </td>
                    <td>{g.unit}</td>
                    <td>{g.count}</td>
                    <td>{g.average}</td>
                    <td>{g.baseline ?? "—"}</td>
                    <td>{g.latest}</td>
                    <td>{g.changeLabel}</td>
                    <td>{g.trendLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
