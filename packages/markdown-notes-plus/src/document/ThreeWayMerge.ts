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

/** The changes of one side against the base. `endings[i]` is the separator that side gave the line keeping the text of base line `i`, or undefined when that side keeps no line with this text. */
interface LineDiff {
  chunks: DiffChunk[];
  endings: (string | undefined)[];
}

/** The lines of a text, each keeping its own separator. A text that ends with a separator ends with an empty line that stands for it and has no separator of its own. */
interface Lines {
  lines: string[];
  texts: string[];
  /** What matches lines: a line's text, or "\n" for the final separator, which no line text contains. A blank line is thus never taken for the final separator, nor the other way round. */
  keys: string[];
}

function computeLcsTable(a: string[], b: string[]): number[][] {
  const matrix: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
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

/** Finds the changes by line text. Separators take no part in it, so they never turn an untouched line into a changed one. */
function diffLines(base: Lines, target: Lines): LineDiff {
  const lcs = computeLcsTable(base.keys, target.keys);
  const endings: (string | undefined)[] = new Array(base.lines.length).fill(undefined);

  type DiffOp = { type: "equal"; baseIdx: number } | { type: "insert"; baseIdx: number; line: string } | { type: "delete"; baseIdx: number };
  const ops: DiffOp[] = [];

  let i = base.lines.length;
  let j = target.lines.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && base.keys[i - 1] === target.keys[j - 1]) {
      ops.push({ type: "equal", baseIdx: i - 1 });
      endings[i - 1] = lineEnding(target.lines[j - 1]);
      i--;
      j--;
    } else if (j > 0 && (i === 0 || lcs[i][j - 1] >= lcs[i - 1][j])) {
      ops.push({ type: "insert", baseIdx: i, line: target.lines[j - 1] });
      j--;
    } else if (i > 0 && (j === 0 || lcs[i][j - 1] < lcs[i - 1][j])) {
      ops.push({ type: "delete", baseIdx: i - 1 });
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

    while (idx < ops.length) {
      const cur = ops[idx];
      if (cur.type === "equal") break;
      if (cur.type === "delete") {
        baseCount++;
        currentBase = cur.baseIdx + 1;
      } else {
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

  return { chunks, endings };
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function splitLines(text: string): Lines {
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
  } else if (text.length > 0) {
    lines.push("");
  }
  const texts = lines.map(stripLineEnding);
  const keys = texts.map((text, index) => (text === "" && index === lines.length - 1 ? "\n" : text));
  return { lines, texts, keys };
}

function stripLineEnding(line: string): string {
  if (line.endsWith("\r\n")) return line.slice(0, -2);
  if (line.endsWith("\n")) return line.slice(0, -1);
  return line;
}

function lineEnding(line: string): string {
  if (line.endsWith("\r\n")) return "\r\n";
  if (line.endsWith("\n")) return "\n";
  return "";
}

/**
 * Merges two changes of a text by line. Lines are matched and merged by their text alone, and a final separator is an empty line of its own, so that lines added after it and its removal are ordinary insertions and deletions.
 * Each line keeps its own separator. The separator after a merged line comes from the side that changed it, or from the base when neither side did. Two sides that give a line different separators conflict, as do a side that removed the final separator and a side that changed it.
 * A change and an insertion of the other side that meet and share a line's text conflict as well, so that the line is not merged twice.
 */
export function threeWayMerge(baseText: string, localText: string, remoteText: string): MergeResult {
  if (localText === remoteText) {
    return { success: true, text: localText };
  }
  if (localText === baseText) {
    return { success: true, text: remoteText };
  }
  if (remoteText === baseText) {
    return { success: true, text: localText };
  }

  const base = splitLines(baseText);
  const localDiff = diffLines(base, splitLines(localText));
  const remoteDiff = diffLines(base, splitLines(remoteText));
  const localChunks = localDiff.chunks;
  const remoteChunks = remoteDiff.chunks;

  // Each merged line as its source holds it. A line that stands for base line `origins[k]` gets the separators local and remote give that base line's text, or undefined when a side keeps no line with it. `replacedBy[k]` names the side whose line replaced the text of that base line.
  const merged: string[] = [];
  const origins: number[] = [];
  const localSeparators: (string | undefined)[] = [];
  const remoteSeparators: (string | undefined)[] = [];
  const replacedBy: ("local" | "remote" | undefined)[] = [];
  // The merged text ends with a separator.
  let trailing = false;

  let baseCursor = 0;
  let lIdx = 0;
  let rIdx = 0;

  const emit = (
    line: string,
    origin: number,
    localSeparator?: string,
    remoteSeparator?: string,
    replaced: "local" | "remote" | undefined = undefined,
  ): void => {
    merged.push(line);
    origins.push(origin);
    localSeparators.push(localSeparator);
    remoteSeparators.push(remoteSeparator);
    replacedBy.push(replaced);
  };

  const emitBaseLine = (index: number): void => {
    const line = base.lines[index];
    const localSeparator = localDiff.endings[index];
    const remoteSeparator = remoteDiff.endings[index];
    // The final separator is an empty line of its own.
    if (line === "") {
      trailing = true;
      return;
    }
    emit(line, index, localSeparator, remoteSeparator);
  };

  const applyChunk = (chunk: DiffChunk, isLocal: boolean): void => {
    while (baseCursor < chunk.baseStart) {
      emitBaseLine(baseCursor++);
    }
    // The final separator is no line of its own: a change that removes it stands on the last real line it replaced.
    const replaced = chunk.baseCount > 0 && base.lines[chunk.baseStart + chunk.baseCount - 1] === "" ? chunk.baseCount - 1 : chunk.baseCount;
    const last = chunk.lines.length - 1;
    // A replacement with as many lines as it replaced maps each line to the base line at the same offset; otherwise only its last line stands on the last base line it replaced.
    const sameCount = replaced > 0 && chunk.lines.filter((line) => line !== "").length === replaced;
    for (let k = 0; k <= last; k++) {
      const line = chunk.lines[k];
      if (line === "") {
        trailing = true;
        continue;
      }
      if (!sameCount && (k < last || replaced === 0)) {
        emit(line, -1);
      } else {
        const index = chunk.baseStart + (sameCount ? k : replaced - 1);
        const own = lineEnding(line);
        const kept = (isLocal ? remoteDiff : localDiff).endings[index];
        emit(line, index, isLocal ? own : kept, isLocal ? kept : own, isLocal ? "local" : "remote");
      }
    }
    baseCursor = chunk.baseStart + chunk.baseCount;
  };

  while (lIdx < localChunks.length || rIdx < remoteChunks.length) {
    const lChunk = localChunks[lIdx];
    const rChunk = remoteChunks[rIdx];

    if (lChunk && !rChunk) {
      applyChunk(lChunk, true);
      lIdx++;
      continue;
    }

    if (!lChunk && rChunk) {
      applyChunk(rChunk, false);
      rIdx++;
      continue;
    }

    const lEnd = lChunk.baseStart + lChunk.baseCount;
    const rEnd = rChunk.baseStart + rChunk.baseCount;

    if (
      lChunk.baseStart === rChunk.baseStart &&
      lChunk.baseCount === rChunk.baseCount &&
      arraysEqual(lChunk.lines.map(stripLineEnding), rChunk.lines.map(stripLineEnding))
    ) {
      // The same text on both sides: reconcile each line's separators against the base line at the same offset.
      const lines: string[] = [];
      for (let k = 0; k < lChunk.lines.length; k++) {
        const own = lineEnding(lChunk.lines[k]);
        const other = lineEnding(rChunk.lines[k]);
        const baseLine = k < lChunk.baseCount ? base.lines[lChunk.baseStart + k] : undefined;
        const baseSeparator = baseLine === undefined ? undefined : lineEnding(baseLine);
        if (own !== other && own !== baseSeparator && other !== baseSeparator) {
          return { success: false, conflicts: [{ base: base.texts.slice(lChunk.baseStart, lEnd), local: lChunk.lines.map(stripLineEnding), remote: rChunk.lines.map(stripLineEnding) }] };
        }
        const separator = own === baseSeparator ? other : own;
        lines.push(stripLineEnding(lChunk.lines[k]) + separator);
      }
      applyChunk({ ...lChunk, lines }, true);
      lIdx++;
      rIdx++;
      continue;
    }

    // A change that touches a pure insertion of the other side and holds a line equal to one of the inserted lines would merge that line twice.
    const sameText = (a: string, b: string): boolean => a !== "" && b !== "" && stripLineEnding(a) === stripLineEnding(b);
    const duplicates = (chunk: DiffChunk, inserted: DiffChunk): boolean =>
      chunk.baseCount > 0 &&
      inserted.baseCount === 0 &&
      (inserted.baseStart === chunk.baseStart || inserted.baseStart === chunk.baseStart + chunk.baseCount) &&
      chunk.lines.some((line) => inserted.lines.some((added) => sameText(line, added)));
    const mergedTwice = duplicates(lChunk, rChunk) || duplicates(rChunk, lChunk);
    const bothPureInsert = lChunk.baseCount === 0 && rChunk.baseCount === 0;
    const lBeforeR = !mergedTwice && (bothPureInsert ? lChunk.baseStart < rChunk.baseStart : lEnd <= rChunk.baseStart);
    const rBeforeL = !mergedTwice && (bothPureInsert ? rChunk.baseStart < lChunk.baseStart : rEnd <= lChunk.baseStart);

    if (lBeforeR) {
      applyChunk(lChunk, true);
      lIdx++;
      continue;
    }

    if (rBeforeL) {
      applyChunk(rChunk, false);
      rIdx++;
      continue;
    }

    const overlapBaseStart = Math.min(lChunk.baseStart, rChunk.baseStart);
    const overlapBaseEnd = Math.max(lEnd, rEnd);
    return {
      success: false,
      conflicts: [
        {
          base: base.texts.slice(overlapBaseStart, overlapBaseEnd),
          local: lChunk.lines.map(stripLineEnding),
          remote: rChunk.lines.map(stripLineEnding),
        },
      ],
    };
  }

  while (baseCursor < base.lines.length) {
    emitBaseLine(baseCursor++);
  }

  const separatorConflict = (index: number): MergeResult => {
    const lines = [base.texts[index]];
    return { success: false, conflicts: [{ base: lines, local: lines, remote: lines }] };
  };

  const last = merged.length - 1;
  let text = "";
  for (let k = 0; k <= last; k++) {
    const line = merged[k];
    const own = lineEnding(line);
    const origin = origins[k];
    // Every line but the last needs a separator, and so does the last line of a text that ends with one.
    const needsSeparator = k < last || trailing;
    let separator = needsSeparator ? own : "";
    if (origin >= 0) {
      const baseSeparator = lineEnding(base.lines[origin]);
      const localSeparator = localSeparators[k];
      const remoteSeparator = remoteSeparators[k];
      if (needsSeparator) {
        // A side changes the separator after a base line when it keeps a different one there. Keeping none before a following line is no change: that separator left with lines the side deleted.
        const changed = (value: string | undefined): value is string => value !== undefined && value !== "" && value !== baseSeparator;
        if (changed(localSeparator) && changed(remoteSeparator) && localSeparator !== remoteSeparator) {
          return separatorConflict(origin);
        }
        separator = changed(localSeparator) ? localSeparator : changed(remoteSeparator) ? remoteSeparator : baseSeparator;
      } else {
        // A side that keeps no separator after the last line removed the final one. The line a side put in place of the base line carries that side's own separator, which replaced nothing.
        const changed = (value: string | undefined, side: "local" | "remote"): boolean =>
          value !== undefined && value !== baseSeparator && (value === "" || replacedBy[k] !== side);
        if (changed(localSeparator, "local") && changed(remoteSeparator, "remote") && localSeparator !== remoteSeparator) {
          return separatorConflict(origin);
        }
      }
    }
    text += separator === own ? line : stripLineEnding(line) + separator;
  }
  return { success: true, text };
}
