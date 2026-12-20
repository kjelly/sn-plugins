export interface MergeConflictHunk {
  base: string[];
  local: string[];
  remote: string[];
}

export interface MergeResult {
  success: boolean;
  text?: string;
  conflicts?: MergeConflictHunk[];
  reason?: "conflict" | "budget-exceeded";
}

interface DiffChunk {
  baseStart: number;
  baseCount: number;
  lines: string[];
}

const MAX_DIFF_EDIT_DISTANCE = 2048;
const MAX_DIFF_WORK = 4_000_000;

// Diffs the reversed sequences so duplicate lines align to the latest match,
// as the previous LCS backtrack did. Forward Myers would match the earliest
// duplicate and could hide an overlap between two edits.
function diffLines(baseLines: string[], targetLines: string[]): DiffChunk[] | null {
  const reversed = diffLinesForward([...baseLines].reverse(), [...targetLines].reverse());
  if (reversed === null) return null;
  return reversed
    .map((chunk) => ({
      baseStart: baseLines.length - chunk.baseStart - chunk.baseCount,
      baseCount: chunk.baseCount,
      lines: chunk.lines.reverse(),
    }))
    .reverse();
}

function diffLinesForward(baseLines: string[], targetLines: string[]): DiffChunk[] | null {
  let prefixLen = 0;
  const minLen = Math.min(baseLines.length, targetLines.length);
  while (prefixLen < minLen && baseLines[prefixLen] === targetLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    baseLines[baseLines.length - 1 - suffixLen] === targetLines[targetLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const baseStart = prefixLen;
  const baseEnd = baseLines.length - suffixLen;
  const n = baseEnd - baseStart;

  const targetStart = prefixLen;
  const targetEnd = targetLines.length - suffixLen;
  const m = targetEnd - targetStart;

  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return [{ baseStart, baseCount: 0, lines: targetLines.slice(targetStart, targetEnd) }];
  }
  if (m === 0) {
    return [{ baseStart, baseCount: n, lines: [] }];
  }

  const maxD = Math.min(n + m, MAX_DIFF_EDIT_DISTANCE);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let workSteps = 0;
  let dFound = -1;

  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (d === 0) {
        x = 0;
      } else if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
        x = v[k + 1 + offset];
      } else {
        x = v[k - 1 + offset] + 1;
      }
      let y = x - k;

      while (x < n && y < m && baseLines[baseStart + x] === targetLines[targetStart + y]) {
        x++;
        y++;
        workSteps++;
        if (workSteps > MAX_DIFF_WORK) return null;
      }

      v[k + offset] = x;
      workSteps++;
      if (workSteps > MAX_DIFF_WORK) return null;

      if (x === n && y === m) {
        dFound = d;
        break;
      }
    }

    if (dFound !== -1) break;

    if (d < maxD) {
      const snap = new Int32Array(d + 1);
      for (let idx = 0, k = -d; k <= d; k += 2, idx++) {
        snap[idx] = v[k + offset];
      }
      trace.push(snap);
    }
  }

  if (dFound === -1) return null;

  type DiffOp = { type: "equal" | "delete" | "insert"; baseIdx: number; line: string };
  const ops: DiffOp[] = [];
  let x = n;
  let y = m;

  for (let d = dFound; d >= 1; d--) {
    const prevV = trace[d - 1];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prevV[(k - 1 + d - 1) >> 1] < prevV[(k + 1 + d - 1) >> 1]) ? k + 1 : k - 1;
    const prevX = prevV[(prevK + d - 1) >> 1];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      ops.push({ type: "equal", baseIdx: baseStart + x - 1, line: baseLines[baseStart + x - 1] });
      x--;
      y--;
    }

    if (x === prevX) {
      ops.push({ type: "insert", baseIdx: baseStart + x, line: targetLines[targetStart + y - 1] });
      y--;
    } else {
      ops.push({ type: "delete", baseIdx: baseStart + x - 1, line: baseLines[baseStart + x - 1] });
      x--;
    }
  }

  while (x > 0 && y > 0) {
    ops.push({ type: "equal", baseIdx: baseStart + x - 1, line: baseLines[baseStart + x - 1] });
    x--;
    y--;
  }

  ops.reverse();

  const chunks: DiffChunk[] = [];
  let currentBase = baseStart;
  let idx = 0;

  while (idx < ops.length) {
    const op = ops[idx];
    if (op.type === "equal") {
      currentBase = op.baseIdx + 1;
      idx++;
      continue;
    }

    const chunkBaseStart = currentBase;
    let baseCount = 0;
    const lines: string[] = [];

    while (idx < ops.length && ops[idx].type !== "equal") {
      const cur = ops[idx];
      if (cur.type === "delete") {
        baseCount++;
        currentBase = cur.baseIdx + 1;
      } else if (cur.type === "insert") {
        lines.push(cur.line);
      }
      idx++;
    }

    chunks.push({
      baseStart: chunkBaseStart,
      baseCount,
      lines,
    });
  }

  return chunks;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function threeWayMerge(base: string, local: string, remote: string): MergeResult {
  if (local === remote) {
    return { success: true, text: local };
  }
  if (local === base) {
    return { success: true, text: remote };
  }
  if (remote === base) {
    return { success: true, text: local };
  }

  const newline = base.includes("\r\n") || local.includes("\r\n") || remote.includes("\r\n") ? "\r\n" : "\n";
  const baseLines = base.length === 0 ? [] : base.split(/\r?\n/);
  const localLines = local.length === 0 ? [] : local.split(/\r?\n/);
  const remoteLines = remote.length === 0 ? [] : remote.split(/\r?\n/);

  const localChunks = diffLines(baseLines, localLines);
  const remoteChunks = localChunks === null ? null : diffLines(baseLines, remoteLines);
  if (localChunks === null || remoteChunks === null) {
    return {
      success: false,
      reason: "budget-exceeded",
      conflicts: [{ base: baseLines, local: localLines, remote: remoteLines }],
    };
  }

  const mergedLines: string[] = [];
  const conflicts: MergeConflictHunk[] = [];

  let baseCursor = 0;
  let lIdx = 0;
  let rIdx = 0;

  const applyChunk = (chunk: DiffChunk): void => {
    while (baseCursor < chunk.baseStart) {
      mergedLines.push(baseLines[baseCursor++]);
    }
    mergedLines.push(...chunk.lines);
    baseCursor = chunk.baseStart + chunk.baseCount;
  };

  while (lIdx < localChunks.length || rIdx < remoteChunks.length) {
    const lChunk = localChunks[lIdx];
    const rChunk = remoteChunks[rIdx];

    if (lChunk && !rChunk) {
      applyChunk(lChunk);
      lIdx++;
      continue;
    }

    if (!lChunk && rChunk) {
      applyChunk(rChunk);
      rIdx++;
      continue;
    }

    const lEnd = lChunk.baseStart + lChunk.baseCount;
    const rEnd = rChunk.baseStart + rChunk.baseCount;

    if (
      lChunk.baseStart === rChunk.baseStart &&
      lChunk.baseCount === rChunk.baseCount &&
      arraysEqual(lChunk.lines, rChunk.lines)
    ) {
      applyChunk(lChunk);
      lIdx++;
      rIdx++;
      continue;
    }

    const bothPureInsert = lChunk.baseCount === 0 && rChunk.baseCount === 0;
    const lBeforeR = bothPureInsert ? lChunk.baseStart < rChunk.baseStart : lEnd <= rChunk.baseStart;
    const rBeforeL = bothPureInsert ? rChunk.baseStart < lChunk.baseStart : rEnd <= lChunk.baseStart;

    if (lBeforeR) {
      applyChunk(lChunk);
      lIdx++;
      continue;
    }

    if (rBeforeL) {
      applyChunk(rChunk);
      rIdx++;
      continue;
    }

    const overlapBaseStart = Math.min(lChunk.baseStart, rChunk.baseStart);
    const overlapBaseEnd = Math.max(lEnd, rEnd);
    const conflictBase = baseLines.slice(overlapBaseStart, overlapBaseEnd);
    conflicts.push({
      base: conflictBase,
      local: lChunk.lines,
      remote: rChunk.lines,
    });
    return { success: false, reason: "conflict", conflicts };
  }

  while (baseCursor < baseLines.length) {
    mergedLines.push(baseLines[baseCursor++]);
  }

  return {
    success: true,
    text: mergedLines.join(newline),
  };
}
