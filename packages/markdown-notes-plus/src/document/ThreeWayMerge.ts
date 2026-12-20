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
  // A line appended after a base that ends without a separator starts with that separator. The last base line keeps its text in a target line made of that text and a separator that follows the last target line matched by an earlier base line.
  const lastLine = baseLines[baseLines.length - 1];
  let terminatedAt = -1;
  if (lastLine !== undefined && !lastLine.endsWith("\n")) {
    const lastRow = lcs[baseLines.length];
    const shared = lastRow[targetLines.length];
    const appendedFrom = shared === 0 ? 0 : lastRow.indexOf(shared);
    terminatedAt = targetLines.findIndex(
      (line, index) => index >= appendedFrom && (line === lastLine + "\n" || line === lastLine + "\r\n"),
    );
  }

  let i = baseLines.length;
  let j = targetLines.length;

  type DiffOp = { type: "equal" | "terminate" | "delete" | "insert"; baseIdx: number; line: string };
  const ops: DiffOp[] = [];

  while (i > 0 || j > 0) {
    // Lines appended after the last base line are inserted first, so that the last base line aligns with the target line that appends a separator to it.
    if (terminatedAt >= 0 && i === baseLines.length && j === terminatedAt + 1) {
      ops.push({ type: "terminate", baseIdx: i - 1, line: targetLines[j - 1] });
      i--;
      j--;
    } else if (i > 0 && j > 0 && baseLines[i - 1] === targetLines[j - 1]) {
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

    if (op.type === "terminate") {
      // Only the separator of the last base line changed.
      chunks.push({ baseStart: op.baseIdx, baseCount: 1, lines: [op.line] });
      currentBase = op.baseIdx + 1;
      idx++;
      continue;
    }

    const chunkBaseStart = currentBase;
    let baseCount = 0;
    const lines: string[] = [];

    // An appended line follows the last base line as its own chunk.
    while (idx < ops.length && ops[idx].type !== "equal" && ops[idx].type !== "terminate") {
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

/**
 * Both sides changed the last line of a base that ends without a separator. One side kept its text and appended a separator, and with it the lines it added after the last line.
 * The other side's chunk ends with the last line's new text. Its lines are kept, the new text ends with the appended separator and the appended lines follow it.
 * `aAppended` and `bAppended` are the chunks that follow `a` and `b`.
 */
function composeLastLine(
  baseLines: string[],
  a: DiffChunk,
  aAppended: DiffChunk | undefined,
  b: DiffChunk,
  bAppended: DiffChunk | undefined,
): DiffChunk | undefined {
  const lastLine = baseLines[baseLines.length - 1];
  if (lastLine === undefined || lastLine.endsWith("\n")) return undefined;

  // A "text" chunk replaces base lines through the last one and ends with the last line's new text. A "separator" chunk keeps the text and appends a separator.
  const change = (chunk: DiffChunk): "text" | "separator" | undefined => {
    if (chunk.lines.length === 0) return undefined;
    if (chunk.baseStart === baseLines.length - 1 && chunk.baseCount === 1 && stripLineEnding(chunk.lines[0]) === lastLine) {
      return "separator";
    }
    if (chunk.baseStart + chunk.baseCount !== baseLines.length) return undefined;
    return stripLineEnding(chunk.lines[chunk.lines.length - 1]) === lastLine ? undefined : "text";
  };

  const aChange = change(a);
  const bChange = change(b);
  if (aChange === undefined || bChange === undefined || aChange === bChange) return undefined;

  const separatorChunk = aChange === "separator" ? a : b;
  const textChunk = separatorChunk === a ? b : a;
  // Lines of the text chunk may be ones its side appended after the last line. One that equals a line the other side appended would be the same line twice.
  const appended = (separatorChunk === a ? aAppended : bAppended)?.lines;
  if (
    appended !== undefined &&
    textChunk.lines.some((line) => appended.some((added) => stripLineEnding(line) === stripLineEnding(added)))
  ) {
    return undefined;
  }
  const separator = separatorChunk.lines[0].slice(lastLine.length);
  const lastText = textChunk.lines[textChunk.lines.length - 1];
  const text = stripLineEnding(lastText);
  // A separator the text change already added has to be the appended one.
  if (lastText !== text && lastText !== text + separator) return undefined;

  const lines = textChunk.lines.slice();
  lines[lines.length - 1] = text + separator;
  return { baseStart: textChunk.baseStart, baseCount: textChunk.baseCount, lines };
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

    const composed = composeLastLine(
      baseLines,
      lChunk,
      localChunks[lIdx + 1],
      rChunk,
      remoteChunks[rIdx + 1],
    );
    if (composed) {
      applyChunk(composed);
      lIdx++;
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
