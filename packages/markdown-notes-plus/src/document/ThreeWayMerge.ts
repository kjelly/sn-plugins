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

/** The changes of one side against the base. `endings[i]` is the separator that side gave the line keeping the text of base line `i`, or undefined when that side keeps no line with this text. */
interface LineDiff {
  chunks: DiffChunk[];
  endings: (string | undefined)[];
}

/** The lines of a text, each keeping its own separator. A text that ends with a separator ends with an empty line that stands for it and has no separator of its own. */
interface Lines {
  lines: string[];
  texts: string[];
}

const MAX_DIFF_EDIT_DISTANCE = 2048;
const MAX_DIFF_WORK = 4_000_000;

/** Finds the lines two texts share. Returns, for each line of `a`, the index of the line of `b` it is matched with, or -1, or null when the diff exceeds its budget. Only the common start is trimmed. */
function matchLinesForward(a: string[], b: string[]): Int32Array | null {
  const matches = new Int32Array(a.length).fill(-1);

  let prefixLen = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefixLen < minLen && a[prefixLen] === b[prefixLen]) {
    matches[prefixLen] = prefixLen;
    prefixLen++;
  }

  const aStart = prefixLen;
  const bStart = prefixLen;
  const n = a.length - aStart;
  const m = b.length - bStart;
  if (n === 0 || m === 0) return matches;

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

      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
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
      x--;
      y--;
      matches[aStart + x] = bStart + y;
    }

    if (x === prevX) {
      y--;
    } else {
      x--;
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    matches[aStart + x] = bStart + y;
  }

  return matches;
}

/** Aligns by the earliest matches, or by the latest ones when `latest` is set. A repeated line, or lines that could swap places, can be aligned in more than one way with the same number of matches. */
function matchLines(a: string[], b: string[], latest: boolean): Int32Array | null {
  if (!latest) return matchLinesForward(a, b);
  const reversed = matchLinesForward([...a].reverse(), [...b].reverse());
  if (reversed === null) return null;
  const matches = new Int32Array(a.length).fill(-1);
  for (let i = 0; i < a.length; i++) {
    const j = reversed[a.length - 1 - i];
    if (j >= 0) matches[i] = b.length - 1 - j;
  }
  return matches;
}

/** Finds the changes by line text, or null when the diff exceeds its budget. Separators take no part in it, so they never turn an untouched line into a changed one. */
function diffLines(base: Lines, target: Lines, latest: boolean): LineDiff | null {
  const matches = matchLines(base.texts, target.texts, latest);
  if (matches === null) return null;

  const endings: (string | undefined)[] = new Array(base.lines.length).fill(undefined);
  const chunks: DiffChunk[] = [];
  let baseNext = 0;
  let targetNext = 0;

  // A change is whatever lies between two matched lines; the end is matched with the lines past the texts.
  for (let i = 0; i <= base.lines.length; i++) {
    const j = i < base.lines.length ? matches[i] : target.lines.length;
    if (j < 0) continue;
    if (i > baseNext || j > targetNext) {
      chunks.push({ baseStart: baseNext, baseCount: i - baseNext, lines: target.lines.slice(targetNext, j) });
    }
    if (i < base.lines.length) endings[i] = lineEnding(target.lines[j]);
    baseNext = i + 1;
    targetNext = j + 1;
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
  return { lines, texts: lines.map(stripLineEnding) };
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

function mergeAligned(base: Lines, localDiff: LineDiff, remoteDiff: LineDiff): MergeResult {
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
    // A terminal empty line aligned with an internal blank now carries a separator.
    if (line === "" && !localSeparator && !remoteSeparator) {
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
    const count = chunk.lines.filter((line) => line !== "").length;
    if (chunk.lines.length > count) trailing = true;
    // Each replacement line stands on the base line at its own offset, or on the last replaced one when it runs past them. The last line always stands on the last replaced line.
    for (let k = 0; k < count; k++) {
      const line = chunk.lines[k];
      if (replaced === 0) {
        // A line put in place of the final empty line, which the other side kept as an internal blank, takes the separator that blank holds.
        const kept = chunk.baseCount > 0 && k === count - 1 && lineEnding(line) === "" ? (isLocal ? remoteDiff : localDiff).endings[chunk.baseStart] : undefined;
        emit(kept ? line + kept : line, -1);
        continue;
      }
      const index = chunk.baseStart + (k === count - 1 ? replaced - 1 : Math.min(k, replaced - 1));
      const own = lineEnding(line);
      const kept = (isLocal ? remoteDiff : localDiff).endings[index];
      emit(line, index, isLocal ? own : kept, isLocal ? kept : own, isLocal ? "local" : "remote");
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
          return { success: false, reason: "conflict", conflicts: [{ base: base.texts.slice(lChunk.baseStart, lEnd), local: lChunk.lines.map(stripLineEnding), remote: rChunk.lines.map(stripLineEnding) }] };
        }
        const separator = own === baseSeparator ? other : own;
        lines.push(stripLineEnding(lChunk.lines[k]) + separator);
      }
      applyChunk({ ...lChunk, lines }, true);
      lIdx++;
      rIdx++;
      continue;
    }

    // Insertions at the same gap must agree (handled above). An insertion
    // at either edge of a replacement is independent, even for repeated text.
    const bothPureInsert = lChunk.baseCount === 0 && rChunk.baseCount === 0;
    const lBeforeR = bothPureInsert ? lChunk.baseStart < rChunk.baseStart : lEnd <= rChunk.baseStart;
    const rBeforeL = bothPureInsert ? rChunk.baseStart < lChunk.baseStart : rEnd <= lChunk.baseStart;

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
      reason: "conflict",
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
    return { success: false, reason: "conflict", conflicts: [{ base: lines, local: lines, remote: lines }] };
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

/**
 * Merges two changes of a text by line. Lines are matched and merged by their text alone, and a final separator is an empty line of its own, so that lines added after it and its removal are ordinary insertions and deletions.
 * Each line keeps its own separator. The separator after a merged line comes from the side that changed it, or from the base when neither side did. Two sides that give a line different separators conflict, as do a side that removed the final separator and a side that changed it.
 * Replacements occupy half-open base ranges. Insertions occupy a gap between lines.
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
  const local = splitLines(localText);
  const remote = splitLines(remoteText);

  // Which of several equal alignments a diff picks is arbitrary, and a merge that depends on it can drop an edit without a conflict. So merge under both the earliest and the latest alignment and accept only a result both agree on.
  const results: MergeResult[] = [];
  for (const latest of [false, true]) {
    const localDiff = diffLines(base, local, latest);
    const remoteDiff = localDiff === null ? null : diffLines(base, remote, latest);
    if (localDiff === null || remoteDiff === null) {
      // Too large to align within budget: keep both sides whole for the user to resolve.
      return {
        success: false,
        reason: "budget-exceeded",
        conflicts: [{ base: base.texts, local: local.texts, remote: remote.texts }],
      };
    }
    results.push(mergeAligned(base, localDiff, remoteDiff));
  }

  const [byEarliest, byLatest] = results;
  if (byEarliest.success && byLatest.success && byEarliest.text === byLatest.text) return byEarliest;
  // A conflict of either alignment stands. Two different merges are a conflict over the whole text.
  return (
    results.find((result) => !result.success) ?? {
      success: false,
      reason: "conflict",
      conflicts: [{ base: base.texts, local: local.texts, remote: remote.texts }],
    }
  );
}

