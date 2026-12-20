import { threeWayMerge } from "../src/document/ThreeWayMerge.ts";

function buildRows(prefix, count) {
  const rows = new Array(count);
  for (let i = 0; i < count; i += 1) {
    rows[i] = `${prefix}${i}`;
  }
  return rows;
}

function makeHeadTailScenario(lineCount) {
  const base = buildRows("row", lineCount).join("\n");
  return {
    name: `head-tail-${lineCount}`,
    lines: lineCount,
    base,
    local: `L\n${base}`,
    remote: `${base}\nR`,
  };
}

function makeMiddleScatteredScenario(lineCount) {
  const baseLines = buildRows("row", lineCount);
  const localLines = [...baseLines];
  const remoteLines = [...baseLines];
  for (const idx of [100, 2000, 4000, 6000, 8000]) {
    localLines[idx] = `${localLines[idx]} (local)`;
  }
  for (const idx of [150, 2500, 4500, 6500, 9000]) {
    remoteLines[idx] = `${remoteLines[idx]} (remote)`;
  }
  return {
    name: `middle-scattered-${lineCount}`,
    lines: lineCount,
    base: baseLines.join("\n"),
    local: localLines.join("\n"),
    remote: remoteLines.join("\n"),
  };
}

function makeBudgetExceededScenario(lineCount) {
  return {
    name: `budget-exceeded-${lineCount}`,
    lines: lineCount,
    base: buildRows("b", lineCount).join("\n"),
    local: buildRows("l", lineCount).join("\n"),
    remote: buildRows("r", lineCount).join("\n"),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function forceGc() {
  if (typeof Bun !== "undefined" && typeof Bun.gc === "function") {
    Bun.gc(true);
  }
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function runScenario(scenario, warmups = 1, runs = 5) {
  for (let i = 0; i < warmups; i += 1) {
    threeWayMerge(scenario.base, scenario.local, scenario.remote);
  }

  const durationsMs = [];
  const heapDeltas = [];
  const rssDeltas = [];
  let lastResult = null;

  for (let i = 0; i < runs; i += 1) {
    forceGc();
    const memBefore = process.memoryUsage();
    const start = performance.now();
    lastResult = threeWayMerge(scenario.base, scenario.local, scenario.remote);
    const elapsed = performance.now() - start;
    const memAfter = process.memoryUsage();

    durationsMs.push(elapsed);
    heapDeltas.push(memAfter.heapUsed - memBefore.heapUsed);
    rssDeltas.push(memAfter.rss - memBefore.rss);
  }

  const sortedDurations = [...durationsMs].sort((a, b) => a - b);
  return {
    name: scenario.name,
    lines: scenario.lines,
    medianMs: median(durationsMs),
    minMs: sortedDurations[0],
    maxMs: sortedDurations[sortedDurations.length - 1],
    medianHeapDeltaBytes: median(heapDeltas),
    peakHeapDeltaBytes: Math.max(...heapDeltas),
    peakRssDeltaBytes: Math.max(...rssDeltas),
    success: lastResult?.success ?? false,
    reason: lastResult?.reason ?? (lastResult?.success ? "merged" : "conflict"),
  };
}

const scenarios = [
  makeHeadTailScenario(500),
  makeHeadTailScenario(1000),
  makeHeadTailScenario(2000),
  makeHeadTailScenario(10000),
  makeMiddleScatteredScenario(10000),
  makeBudgetExceededScenario(3000),
];

const bunVersion = typeof Bun !== "undefined" ? Bun.version : "node";
console.log(`Environment: Bun ${bunVersion} (${process.platform}/${process.arch})`);
console.log(`Warmups: 1, Runs: 5`);
console.log("");
console.log(
  [
    "Scenario".padEnd(24),
    "Median ms".padStart(10),
    "Min ms".padStart(9),
    "Max ms".padStart(9),
    "Med Heap Δ".padStart(12),
    "Peak Heap Δ".padStart(12),
    "Peak RSS Δ".padStart(12),
    "Outcome".padStart(18),
  ].join(" | "),
);
console.log("-".repeat(122));

for (const scenario of scenarios) {
  const row = runScenario(scenario);
  const outcome = `${row.success ? "ok" : "fail"}(${row.reason})`;
  console.log(
    [
      row.name.padEnd(24),
      row.medianMs.toFixed(2).padStart(10),
      row.minMs.toFixed(2).padStart(9),
      row.maxMs.toFixed(2).padStart(9),
      formatMb(row.medianHeapDeltaBytes).padStart(12),
      formatMb(row.peakHeapDeltaBytes).padStart(12),
      formatMb(row.peakRssDeltaBytes).padStart(12),
      outcome.padStart(18),
    ].join(" | "),
  );
}
