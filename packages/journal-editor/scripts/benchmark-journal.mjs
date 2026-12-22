import os from "node:os";
import { performance } from "node:perf_hooks";
import { parseJournalDocument } from "../src/parser/markdownParser.ts";
import { computeReviewQueue } from "../src/scheduler/reviewQueue.ts";
import { matchesFilters, DEFAULT_FILTERS } from "../src/ui/filterHelpers.tsx";

const RECORD_COUNT = 1000;
const EVENT_COUNT = 5000;

function generateLargeJournal(recordCount, eventCount) {
  const lines = ["# 2030 年度日誌", "", "@journal(1) @year(2030)", ""];
  const baseEvents = Math.floor(eventCount / recordCount);
  const extraEvents = eventCount % recordCount;
  let evSeq = 1;

  for (let i = 1; i <= recordCount; i += 1) {
    const id = `d-${String(i).padStart(4, "0")}`;
    const month = String(((i - 1) % 12) + 1).padStart(2, "0");
    const day = String(((i - 1) % 28) + 1).padStart(2, "0");
    const status = i % 3 === 0 ? "reviewed" : i % 3 === 1 ? "pending" : "draft";
    const tag = i % 5 === 0 ? "alpha" : "beta";
    lines.push(`## 合成決策紀錄 #${i}`);
    lines.push("");
    lines.push(`@type(decision) @id(${id}) @status(${status}) @review(2030-${month}-${day}) @tag(${tag})`);
    lines.push("");
    lines.push("### 選擇");
    lines.push(`方案 ${i}`);
    lines.push("");
    lines.push("### 理由");
    lines.push("合成測試資料用於量測解析、列表與篩選效能。");
    lines.push("");
    lines.push("### 回顧歷史");
    const nEv = baseEvents + (i <= extraEvents ? 1 : 0);
    for (let e = 0; e < nEv; e += 1) {
      const evId = `ev-${String(evSeq).padStart(5, "0")}`;
      const action = e === 0 ? "submit" : "note";
      lines.push(`- 2030-${month}-${day} @event(${evId}) @action(${action}) 事件 ${evSeq}`);
      if (e === 0) {
        lines.push("  confidence: 70");
      }
      evSeq += 1;
    }
    lines.push("");
  }
  return lines.join("\n");
}

const raw = generateLargeJournal(RECORD_COUNT, EVENT_COUNT);

const tParseStart = performance.now();
const parsed = parseJournalDocument(raw);
const parseMs = performance.now() - tParseStart;

const tQueueStart = performance.now();
const queue = computeReviewQueue(parsed, "2030-06-15");
const queueMs = performance.now() - tQueueStart;

const tFilterStart = performance.now();
const filtered = parsed.records.filter((r) =>
  matchesFilters(r, { ...DEFAULT_FILTERS, query: "方案 50", tag: "alpha", status: "pending" }),
);
const filterMs = performance.now() - tFilterStart;

const totalEvents = parsed.records.reduce((acc, r) => acc + r.events.length, 0);
if (parsed.records.length !== RECORD_COUNT) {
  throw new Error(`Expected ${RECORD_COUNT} records, got ${parsed.records.length}`);
}
if (totalEvents !== EVENT_COUNT) {
  throw new Error(`Expected ${EVENT_COUNT} events, got ${totalEvents}`);
}
if (parsed.rawText !== raw) {
  throw new Error("Parse mutated source text!");
}

const report = {
  environment: {
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    runtime: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`,
  },
  dataset: {
    bytes: Buffer.byteLength(raw, "utf8"),
    records: parsed.records.length,
    events: totalEvents,
    queueOverdue: queue.overdue.length,
    queueToday: queue.todayItems.length,
    queueUpcoming: queue.upcoming.length,
    filteredMatches: filtered.length,
  },
  timingsMs: {
    parse: Number(parseMs.toFixed(2)),
    queueProjection: Number(queueMs.toFixed(2)),
    filter: Number(filterMs.toFixed(2)),
  },
  budgetsMs: {
    parse: 500,
    queueProjection: 100,
    filter: 50,
  },
};

console.log(JSON.stringify(report, null, 2));
if (parseMs > report.budgetsMs.parse || queueMs > report.budgetsMs.queueProjection || filterMs > report.budgetsMs.filter) {
  process.exitCode = 1;
}
