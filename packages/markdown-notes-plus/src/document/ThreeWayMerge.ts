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

/** The most table cells an alignment may fill. Beyond it the texts are kept whole for the user to resolve. */
const MAX_ALIGNMENT_CELLS = 4_000_000;

/**
 * Pairs the lines of two texts, in order and with equal text. Returns, for each line of `a`, the index of the line of `b` it is paired with, or -1. Returns null when the alignment does not fit the budget.
 * Repeated lines can be paired in several equally good ways, and a merge is only right if it uses the pairing the users' edits were made against. So the pairing is exact and fixed: a longest common subsequence whose ties are broken from the end, equal ends first and then an insertion over a deletion.
 * Equal ends pair first, so the common end is trimmed. The table covers only the diagonals within reach of the edit distance, which grows until the pairing is certain, so a small change costs little however long the texts are.
 */
function matchLines(a: string[], b: string[]): Int32Array | null {
  const matches = new Int32Array(a.length).fill(-1);

  let suffix = 0;
  while (suffix < a.length && suffix < b.length && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    matches[a.length - 1 - suffix] = b.length - 1 - suffix;
    suffix++;
  }
  const n = a.length - suffix;
  const m = b.length - suffix;
  if (n === 0 || m === 0) return matches;
  if (Math.min(n, m) > 0xffff) return null;

  const widest = Math.max(n, m);
  // The edit distance is at least the difference of the lengths, so the band must reach the end cell from the start.
  for (let reach = Math.max(16, Math.abs(n - m)); ; reach *= 4) {
    const band = Math.min(reach, widest);
    // Row i holds the columns within `band` of the diagonal.
    const first = (i: number): number => Math.max(0, i - band);
    // Count the cells with plain numbers, which cannot overflow, and allocate nothing until they fit the budget.
    let cells = 0;
    for (let i = 0; i <= n; i++) {
      cells += Math.min(m, i + band) - first(i) + 1;
      if (cells > MAX_ALIGNMENT_CELLS) return null;
    }
    const rowStart = new Int32Array(n + 2);
    for (let i = 0; i <= n; i++) {
      rowStart[i + 1] = rowStart[i] + Math.min(m, i + band) - first(i) + 1;
    }

    const table = new Uint16Array(rowStart[n + 1]);
    const get = (i: number, j: number): number => (j < first(i) || j > i + band ? 0 : table[rowStart[i] + j - first(i)]);
    for (let i = 1; i <= n; i++) {
      for (let j = Math.max(1, first(i)); j <= Math.min(m, i + band); j++) {
        table[rowStart[i] + j - first(i)] = a[i - 1] === b[j - 1] ? get(i - 1, j - 1) + 1 : Math.max(get(i, j - 1), get(i - 1, j));
      }
    }

    // Cells beyond the band are not computed. The pairing only reads cells next to a path of the edit distance, so it is exact when the band reaches one past it.
    if (n + m - 2 * get(n, m) + 1 > band && band < widest) continue;

    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
        matches[i - 1] = j - 1;
        i--;
        j--;
      } else if (j > 0 && (i === 0 || get(i, j - 1) >= get(i - 1, j))) {
        j--;
      } else {
        i--;
      }
    }
    return matches;
  }
}

/** Finds the changes by line text, or null when the diff exceeds its budget. Separators take no part in it, so they never turn an untouched line into a changed one. */
function diffLines(base: Lines, target: Lines): LineDiff | null {
  const matches = matchLines(base.texts, target.texts);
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
  const localDiff = diffLines(base, local);
  const remoteDiff = localDiff === null ? null : diffLines(base, remote);
  if (localDiff === null || remoteDiff === null) {
    // Too large to align exactly and not uniquely: keep both sides whole for the user to resolve.
    return {
      success: false,
      reason: "budget-exceeded",
      conflicts: [{ base: base.texts, local: local.texts, remote: remote.texts }],
    };
  }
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
