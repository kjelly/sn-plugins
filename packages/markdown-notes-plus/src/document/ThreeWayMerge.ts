export interface MergeConflictHunk {
  base: string[];
  local: string[];
  remote: string[];
}

export interface MergeResult {
  success: boolean;
  text?: string;
  conflicts?: MergeConflictHunk[];
}

interface DiffChunk {
  baseStart: number;
  baseCount: number;
  lines: string[];
}

function computeLcsTable(a: string[], b: string[]): number[][] {
  const matrix: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (a[i] === b[j]) {
        matrix[i + 1][j + 1] = matrix[i][j] + 1;
      } else {
        matrix[i + 1][j + 1] = Math.max(matrix[i + 1][j], matrix[i][j + 1]);
      }
    }
  }
  return matrix;
}

function diffLines(baseLines: string[], targetLines: string[]): DiffChunk[] {
  const lcs = computeLcsTable(baseLines, targetLines);
  let i = baseLines.length;
  let j = targetLines.length;

  type DiffOp = { type: "equal" | "delete" | "insert"; baseIdx: number; line: string };
  const ops: DiffOp[] = [];

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && baseLines[i - 1] === targetLines[j - 1]) {
      ops.push({ type: "equal", baseIdx: i - 1, line: baseLines[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || lcs[i][j - 1] >= lcs[i - 1][j])) {
      ops.push({ type: "insert", baseIdx: i, line: targetLines[j - 1] });
      j--;
    } else if (i > 0 && (j === 0 || lcs[i][j - 1] < lcs[i - 1][j])) {
      ops.push({ type: "delete", baseIdx: i - 1, line: baseLines[i - 1] });
      i--;
    }
  }
  ops.reverse();

  const chunks: DiffChunk[] = [];
  let currentBase = 0;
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

/** Splits text into lines while keeping each line's trailing LF or CRLF separator attached. */
function splitLinesWithEndings(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function stripLineEnding(line: string): string {
  if (line.endsWith("\r\n")) return line.slice(0, -2);
  if (line.endsWith("\n")) return line.slice(0, -1);
  return line;
}

function endsWithoutNewline(chunk: DiffChunk): boolean {
  return chunk.lines.length > 0 && !chunk.lines[chunk.lines.length - 1].endsWith("\n");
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

  const baseLines = splitLinesWithEndings(base);
  const localLines = splitLinesWithEndings(local);
  const remoteLines = splitLinesWithEndings(remote);

  const localChunks = diffLines(baseLines, localLines);
  const remoteChunks = diffLines(baseLines, remoteLines);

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
    // Do not place a chunk that ends without a newline before a later chunk, or the adjacent lines would be glued together.
    const lBeforeR =
      !endsWithoutNewline(lChunk) &&
      (bothPureInsert ? lChunk.baseStart < rChunk.baseStart : lEnd <= rChunk.baseStart);
    const rBeforeL =
      !endsWithoutNewline(rChunk) &&
      (bothPureInsert ? rChunk.baseStart < lChunk.baseStart : rEnd <= lChunk.baseStart);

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
    const conflictBase = baseLines.slice(overlapBaseStart, overlapBaseEnd).map(stripLineEnding);
    conflicts.push({
      base: conflictBase,
      local: lChunk.lines.map(stripLineEnding),
      remote: rChunk.lines.map(stripLineEnding),
    });
    return { success: false, conflicts };
  }

  while (baseCursor < baseLines.length) {
    mergedLines.push(baseLines[baseCursor++]);
  }

  return {
    success: true,
    text: mergedLines.join(""),
  };
}
