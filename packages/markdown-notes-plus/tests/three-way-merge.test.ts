import { test } from "bun:test";

function assertEquals<T>(actual: T, expected: T, message = "values are not equal"): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
}

import { threeWayMerge } from "../src/document/ThreeWayMerge.ts";

test("ThreeWayMerge - identical documents", () => {
  const base = "# Title\n\nHello world\n";
  const result = threeWayMerge(base, base, base);
  assertEquals(result.success, true);
  assertEquals(result.text, base);
});

test("ThreeWayMerge - non-overlapping edits in different sections", () => {
  const base = "# Title\n\nSection 1\n\nSection 2\n";
  const local = "# Title\n\nSection 1 (local edit)\n\nSection 2\n";
  const remote = "# Title\n\nSection 1\n\nSection 2 (remote edit)\n";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, true);
  assertEquals(result.text, "# Title\n\nSection 1 (local edit)\n\nSection 2 (remote edit)\n");
});

test("ThreeWayMerge - identical concurrent edits", () => {
  const base = "- [ ] Task 1\n- [ ] Task 2\n";
  const local = "- [x] Task 1\n- [ ] Task 2\n";
  const remote = "- [x] Task 1\n- [ ] Task 2\n";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, true);
  assertEquals(result.text, "- [x] Task 1\n- [ ] Task 2\n");
});

test("ThreeWayMerge - independent additions at head and tail", () => {
  const base = "Middle content\n";
  const local = "Header note\n\nMiddle content\n";
  const remote = "Middle content\n\nFooter note\n";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, true);
  assertEquals(result.text, "Header note\n\nMiddle content\n\nFooter note\n");
});

test("ThreeWayMerge - line deletion in one section and edit in another", () => {
  const base = "Line 1\nLine 2\nLine 3\nLine 4\n";
  const local = "Line 1\nLine 4\n"; // deleted Line 2 and Line 3
  const remote = "Line 1 (remote)\nLine 2\nLine 3\nLine 4\n";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, true);
  assertEquals(result.text, "Line 1 (remote)\nLine 4\n");
});

test("ThreeWayMerge - multiple non-consecutive non-overlapping edits", () => {
  const base = "P1\nP2\nP3\nP4\nP5\n";
  const local = "P1 (loc)\nP2\nP3 (loc)\nP4\nP5\n";
  const remote = "P1\nP2 (rem)\nP3\nP4 (rem)\nP5\n";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, true);
  assertEquals(result.text, "P1 (loc)\nP2 (rem)\nP3 (loc)\nP4 (rem)\nP5\n");
});

test("ThreeWayMerge - conflicting edit on the same line", () => {
  const base = "# Original Title\n\nContent";
  const local = "# Local Title\n\nContent";
  const remote = "# Remote Title\n\nContent";
  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, false);
  assertEquals(result.text, undefined);
  assertEquals(result.conflicts?.length, 1);
});

function assertSymmetricConflict(base: string, local: string, remote: string, expectedBase: string[]): void {
  for (const [lhs, rhs] of [[local, remote], [remote, local]] as const) {
    const result = threeWayMerge(base, lhs, rhs);
    assertEquals(result.success, false);
    assertEquals(result.text, undefined);
    assertEquals(result.conflicts?.length, 1);
    assertEquals(result.conflicts?.[0]?.base, expectedBase);
  }
}

test("ThreeWayMerge - detects conflict for different-start overlapping edits (issue #1)", () => {
  assertSymmetricConflict("a\nb\nc\nd", "a\nL\nd", "a\nb\nR\nd", ["b", "c"]);
});

test("ThreeWayMerge - detects conflict for partially overlapping multi-line edits", () => {
  assertSymmetricConflict("a\nb\nc\nd\ne", "a\nL\nd\ne", "a\nb\nR\ne", ["b", "c", "d"]);
});

test("ThreeWayMerge - detects conflict when one edit contains the other", () => {
  assertSymmetricConflict("a\nb\nc\nd\ne", "a\nL\ne", "a\nb\nR\nd\ne", ["b", "c", "d"]);
});

test("ThreeWayMerge - detects conflict when deletion overlaps modification or insertion", () => {
  // Deletion overlaps modification of the second deleted line
  assertSymmetricConflict("a\nb\nc\nd", "a\nd", "a\nb\nR\nd", ["b", "c"]);
  // Deletion overlaps modification of the first deleted line
  assertSymmetricConflict("a\nb\nc\nd", "a\nd", "a\nR\nc\nd", ["b", "c"]);
  // Deletion spans across a pure insertion inside the deleted range
  assertSymmetricConflict("a\nb\nc\nd", "a\nd", "a\nb\nR\nc\nd", ["b", "c"]);
});

test("ThreeWayMerge - detects conflict for different pure insertions at the same position", () => {
  assertSymmetricConflict("a\nb", "a\nL\nb", "a\nR\nb", []);
});

test("ThreeWayMerge - applies identical edit once alongside another non-overlapping edit", () => {
  const baseEdit = "a\nb\nc\nd";
  const localEdit = "A\nb\nX\nd";
  const remoteEdit = "a\nb\nX\nd";
  for (const [lhs, rhs] of [[localEdit, remoteEdit], [remoteEdit, localEdit]] as const) {
    const result = threeWayMerge(baseEdit, lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, "A\nb\nX\nd");
  }

  const baseInsert = "a\nb\nc";
  const localInsert = "A\nb\nX\nc";
  const remoteInsert = "a\nb\nX\nc";
  for (const [lhs, rhs] of [[localInsert, remoteInsert], [remoteInsert, localInsert]] as const) {
    const result = threeWayMerge(baseInsert, lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, "A\nb\nX\nc");
  }
});

test("ThreeWayMerge - merges adjacent non-overlapping edits symmetrically", () => {
  // Adjacent replacements
  for (const [lhs, rhs] of [["a\nL\nc\nd", "a\nb\nR\nd"], ["a\nb\nR\nd", "a\nL\nc\nd"]] as const) {
    const result = threeWayMerge("a\nb\nc\nd", lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, "a\nL\nR\nd");
  }

  // Adjacent delete + edit
  for (const [lhs, rhs] of [["a\nc\nd", "a\nb\nR\nd"], ["a\nb\nR\nd", "a\nc\nd"]] as const) {
    const result = threeWayMerge("a\nb\nc\nd", lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, "a\nR\nd");
  }

  // Pure insertion adjacent to edit
  for (const [lhs, rhs] of [["a\nL\nb\nc", "a\nR\nc"], ["a\nR\nc", "a\nL\nb\nc"]] as const) {
    const result = threeWayMerge("a\nb\nc", lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, "a\nL\nR\nc");
  }
});

test("ThreeWayMerge - merges 10,000-line documents with non-overlapping head/tail and scattered middle edits", () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => `row${i}`);
  const base = rows.join("\n");

  const headTail = threeWayMerge(base, `L\n${base}`, `${base}\nR`);
  assertEquals(headTail.success, true);
  assertEquals(headTail.text, `L\n${base}\nR`);

  const localLines = [...rows];
  const remoteLines = [...rows];
  const expectedLines = [...rows];
  for (const idx of [100, 2000, 4000]) {
    localLines[idx] = `${rows[idx]} (local)`;
    expectedLines[idx] = `${rows[idx]} (local)`;
  }
  for (const idx of [150, 2500, 4500]) {
    remoteLines[idx] = `${rows[idx]} (remote)`;
    expectedLines[idx] = `${rows[idx]} (remote)`;
  }

  const scattered = threeWayMerge(base, localLines.join("\n"), remoteLines.join("\n"));
  assertEquals(scattered.success, true);
  assertEquals(scattered.text, expectedLines.join("\n"));
});

test("ThreeWayMerge - detects overlapping conflict inside long document with shared prefix and suffix", () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => `row${i}`);
  const localLines = [...rows];
  const remoteLines = [...rows];

  localLines.splice(5000, 2, "local-a");
  remoteLines.splice(5001, 1, "remote-b");

  const result = threeWayMerge(rows.join("\n"), localLines.join("\n"), remoteLines.join("\n"));
  assertEquals(result.success, false);
  assertEquals(result.reason, "conflict");
  assertEquals(result.text, undefined);
  assertEquals(result.conflicts?.length, 1);
  assertEquals(result.conflicts?.[0]?.base, ["row5000", "row5001"]);
});

test("ThreeWayMerge - handles duplicate lines accurately for non-overlapping, conflicting, and blank-line edits", () => {
  const dupBase = ["- [ ] item", "sep", "- [ ] item", "sep", "- [ ] item"].join("\n");
  const dupLocal = ["- [x] item", "sep", "- [ ] item", "sep", "- [ ] item"].join("\n");
  const dupRemote = ["- [ ] item", "sep", "- [ ] item", "sep", "- [x] item"].join("\n");
  const nonOverlapping = threeWayMerge(dupBase, dupLocal, dupRemote);
  assertEquals(nonOverlapping.success, true);
  assertEquals(nonOverlapping.text, ["- [x] item", "sep", "- [ ] item", "sep", "- [x] item"].join("\n"));

  const dupConflict = threeWayMerge(
    dupBase,
    ["- [x] item", "sep", "- [ ] item", "sep", "- [ ] item"].join("\n"),
    ["- [~] item", "sep", "- [ ] item", "sep", "- [ ] item"].join("\n"),
  );
  assertEquals(dupConflict.success, false);
  assertEquals(dupConflict.reason, "conflict");
  assertEquals(dupConflict.conflicts?.[0]?.base, ["- [ ] item"]);

  const blankBase = "a\n\nb\n\nc";
  const blankLocal = "a\n\n\nb\n\nc";
  const blankRemote = "a\n\nb\nc";
  const blankMerged = threeWayMerge(blankBase, blankLocal, blankRemote);
  assertEquals(blankMerged.success, true);
  assertEquals(blankMerged.text, "a\n\n\nb\nc");
});

test("ThreeWayMerge - preserves LF, CRLF, mixed line endings, trailing newlines, and empty base semantics", () => {
  // LF preserved
  const lf = threeWayMerge("a\nb\nc\n", "a1\nb\nc\n", "a\nb\nc1\n");
  assertEquals(lf.success, true);
  assertEquals(lf.text, "a1\nb\nc1\n");

  // CRLF preserved
  const crlf = threeWayMerge("a\r\nb\r\nc\r\n", "L\r\na\r\nb\r\nc\r\n", "a\r\nb\r\nc\r\nR\r\n");
  assertEquals(crlf.success, true);
  assertEquals(crlf.text, "L\r\na\r\nb\r\nc\r\nR\r\n");

  // Mixed LF / CRLF merges non-overlapping edits cleanly without false conflicts using CRLF
  const mixed = threeWayMerge("a\nb\nc", "a1\nb\nc", "a\r\nb\r\nc1");
  assertEquals(mixed.success, true);
  assertEquals(mixed.text, "a1\r\nb\r\nc1");

  // Trailing newline vs no trailing newline
  const noTrailing = threeWayMerge("a\nb\nc", "a1\nb\nc", "a\nb\nc1");
  assertEquals(noTrailing.success, true);
  assertEquals(noTrailing.text, "a1\nb\nc1");

  const trailingAddedOnRemote = threeWayMerge("a\nb", "a1\nb", "a\nb\n");
  assertEquals(trailingAddedOnRemote.success, true);
  assertEquals(trailingAddedOnRemote.text, "a1\nb\n");

  // Empty base with non-empty local/remote
  const emptyBaseSame = threeWayMerge("", "same\nline", "same\nline");
  assertEquals(emptyBaseSame.success, true);
  assertEquals(emptyBaseSame.text, "same\nline");

  const emptyBaseConflict = threeWayMerge("", "local\nline", "remote\nline");
  assertEquals(emptyBaseConflict.success, false);
  assertEquals(emptyBaseConflict.reason, "conflict");
});

// Every other line is blank, so lines repeat and the alignment of two large texts is not unique.
function rowsWithBlanks(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => (i % 2 === 0 ? `${prefix}-${i}` : ""));
}

test("ThreeWayMerge - returns budget-exceeded with both sides preserved when a large alignment is not unique", () => {
  const baseLines = rowsWithBlanks("base", 2500);
  const rewrittenLines = rowsWithBlanks("rewritten", 2500);
  const smallEditLines = [...baseLines];
  smallEditLines[2498] = "small-edit-tail";

  const base = baseLines.join("\n");
  const rewritten = rewrittenLines.join("\n");
  const smallEdit = smallEditLines.join("\n");

  for (const [local, remote, localLines, remoteLines] of [
    [rewritten, smallEdit, rewrittenLines, smallEditLines],
    [smallEdit, rewritten, smallEditLines, rewrittenLines],
  ] as const) {
    const result = threeWayMerge(base, local, remote);
    assertEquals(result.success, false);
    assertEquals(result.reason, "budget-exceeded");
    assertEquals(result.text, undefined);
    assertEquals(result.conflicts?.length, 1);
    assertEquals(result.conflicts?.[0]?.base, baseLines);
    assertEquals(result.conflicts?.[0]?.local, localLines);
    assertEquals(result.conflicts?.[0]?.remote, remoteLines);
  }
});

test("ThreeWayMerge - merges large texts exactly when their lines are unique or their alignment is small", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => `row-${i}`);
  const base = rows.join("\n");
  const local = rows.map((row, i) => (i === 100 || i === 4900 ? `${row} local` : row)).join("\n");
  const remote = rows.map((row, i) => (i === 2500 ? `${row} remote` : row)).join("\n");
  const expected = rows.map((row, i) => (i === 100 || i === 4900 ? `${row} local` : i === 2500 ? `${row} remote` : row)).join("\n");
  assertEquals(threeWayMerge(base, local, remote).text, expected);

  // Blank lines repeat, but the changed part is small enough to align exactly.
  const paragraphs = rowsWithBlanks("p", 5000);
  const tailEdit = [...paragraphs];
  tailEdit[4996] = "tail edit";
  const headEdit = [...paragraphs];
  headEdit[0] = "head edit";
  const merged = [...tailEdit];
  merged[0] = "head edit";
  assertEquals(threeWayMerge(paragraphs.join("\n"), tailEdit.join("\n"), headEdit.join("\n")).text, merged.join("\n"));
});

test("ThreeWayMerge - keeps overlap when aligning duplicate lines", () => {
  const base = "- [ ] task\n- [ ] task";
  const local = "- [x] task\n- [ ] task\n- [ ] new";
  const remote = "- [ ] urgent\n- [ ] task";

  const result = threeWayMerge(base, local, remote);
  assertEquals(result.success, false);
  assertEquals(result.reason, "conflict");
  assertEquals(result.text, undefined);
});

function assertSymmetricMerge(base: string, local: string, remote: string, expected: string): void {
  for (const [lhs, rhs] of [[local, remote], [remote, local]] as const) {
    const result = threeWayMerge(base, lhs, rhs);
    assertEquals(result.success, true);
    assertEquals(result.text, expected);
  }
}

test("ThreeWayMerge - preserves untouched LF when another line uses CRLF (issue #9)", () => {
  assertSymmetricMerge("a\r\nb\nc", "A\r\nb\nc", "a\r\nb\nC", "A\r\nb\nC");
});

test("ThreeWayMerge - preserves pure LF and pure CRLF with and without trailing newline", () => {
  // Pure LF with trailing newline
  assertSymmetricMerge("a\nb\nc\n", "A\nb\nc\n", "a\nb\nC\n", "A\nb\nC\n");
  // Pure LF without trailing newline
  assertSymmetricMerge("a\nb\nc", "A\nb\nc", "a\nb\nC", "A\nb\nC");
  // Pure CRLF with trailing newline
  assertSymmetricMerge("a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n", "A\r\nb\r\nC\r\n");
  // Pure CRLF without trailing newline
  assertSymmetricMerge("a\r\nb\r\nc", "A\r\nb\r\nc", "a\r\nb\r\nC", "A\r\nb\r\nC");
});

test("ThreeWayMerge - preserves mixed line endings, inserted lines, blank lines, and trailing newlines", () => {
  // Mixed LF/CRLF untouched lines + insertions at head, middle, and tail (base with trailing newline)
  assertSymmetricMerge(
    "head\r\nmid\nlast\r\n",
    "new-head\nhead\r\nmid\nlast\r\n",
    "head\r\nnew-mid\r\nmid\nlast\r\nnew-tail\n",
    "new-head\nhead\r\nnew-mid\r\nmid\nlast\r\nnew-tail\n",
  );

  // Insertions at head, middle, and tail when base has no trailing newline
  assertSymmetricMerge(
    "head\r\nmid\nlast",
    "new-head\r\nhead\r\nmid\nlast",
    "head\r\nnew-mid\nmid\nlast-updated",
    "new-head\r\nhead\r\nnew-mid\nmid\nlast-updated",
  );
  assertSymmetricMerge(
    "head\r\nmid\nlast",
    "new-head\nhead\r\nmid\nlast",
    "head\r\nmid\nlast\nnew-tail",
    "new-head\nhead\r\nmid\nlast\nnew-tail",
  );

  // Blank lines (\n and \r\n) preserved untouched and when inserted
  assertSymmetricMerge(
    "a\r\n\r\nb\n\nc\r\n",
    "A\r\n\r\n\nb\n\nc\r\n",
    "a\r\n\r\nb\n\n\r\nC\r\n",
    "A\r\n\r\n\nb\n\n\r\nC\r\n",
  );

  // Adding or removing a trailing newline on one side while editing an earlier line on the other side
  assertSymmetricMerge("a\r\nb\nc", "A\r\nb\nc", "a\r\nb\nc\n", "A\r\nb\nc\n");
  assertSymmetricMerge("a\r\nb\nc\r\n", "A\r\nb\nc\r\n", "a\r\nb\nc", "A\r\nb\nc");

  // Removing the trailing newline at EOF while the other side appends a new line merges: the appended line ends the text without a separator
  assertSymmetricMerge("a\nb\n", "a\nb", "a\nb\nc\n", "a\nb\nc");
});

test("ThreeWayMerge - handles line-ending-only edits explicitly without dropping changes", () => {
  // EOL-only change on one line + text edit on a different line merges cleanly
  assertSymmetricMerge("a\r\nb\nc\n", "a\nb\nc\n", "a\r\nb\nC\n", "a\nb\nC\n");
  assertSymmetricMerge("a\nb\r\nc", "a\r\nb\r\nc", "a\nb\r\nC", "a\r\nb\r\nC");

  // EOL-only change on the SAME line as a text edit keeps both: the edited text with the changed separator
  assertSymmetricMerge("a\r\nb\n", "a\nb\n", "A\r\nb\n", "A\nb\n");
  assertSymmetricMerge("a\nb\n", "a\r\nb\n", "A\nb\n", "A\r\nb\n");

  // Whole-file LF -> CRLF conversion and a text edit of one line keep both
  assertSymmetricMerge("a\nb\nc\n", "a\r\nb\r\nc\r\n", "a\nb\nC\n", "a\r\nb\r\nC\r\n");

  // Same EOL-only edit on one line alongside a separate text edit merges cleanly
  assertSymmetricMerge("a\r\nb\nc\n", "a\nb\nc\n", "a\nb\nC\n", "a\nb\nC\n");

  // Different trailing newline additions at EOF conflict symmetrically
  assertSymmetricConflict("a\nb", "a\nb\n", "a\nb\r\n", ["b"]);
});

test("ThreeWayMerge - merges the separators of each line of an equal-length replacement", () => {
  assertSymmetricMerge("a\nb\nc\n", "a\r\nb\r\nc\r\n", "A\nB\nc\n", "A\r\nB\r\nc\r\n");
  assertSymmetricMerge("a\nb\nc", "a\r\nb\r\nc", "A\nB\nc", "A\r\nB\r\nc");
  assertSymmetricMerge("a\nb\nc\n", "a\nb\r\nc\n", "A\nB\nC\n", "A\nB\r\nC\n");
});

test("ThreeWayMerge - keeps a separator conversion across the lines of an unequal-length replacement", () => {
  assertSymmetricMerge("- [ ] one\n- [ ] two\n- [ ] three\n", "- [ ] one\r\n- [ ] two\r\n- [ ] three\r\n", "- [x] one\n- [x] two\n", "- [x] one\r\n- [x] two\r\n");
  assertSymmetricMerge("a\nb\n", "a\r\nb\r\n", "A\nB\nC\n", "A\r\nB\r\nC\r\n");
  // The unterminated last base line had no separator to convert
  assertSymmetricMerge("a\nb\nc", "a\r\nb\r\nc", "X\nY\nZ\nW", "X\r\nY\r\nZ\nW");
});

test("ThreeWayMerge - merges the same text change of both sides with a separator change of one side", () => {
  assertSymmetricMerge("- [ ] task\nnext\n", "- [x] task\nnext\n", "- [x] task\r\nnext\r\n", "- [x] task\r\nnext\r\n");
  assertSymmetricMerge("a\nb\n", "A\nb\n", "A\r\nb\n", "A\r\nb\n");
  // Identical changes including the separator
  assertSymmetricMerge("a\nb\n", "A\r\nb\n", "A\r\nb\n", "A\r\nb\n");
  // The same inserted text with different separators has no base separator to decide by
  assertSymmetricConflict("a\nb\n", "a\nX\nb\n", "a\nX\r\nb\n", []);
});

test("ThreeWayMerge - merges deleting the last line with its preceding separator and a text edit of the retained line", () => {
  assertSymmetricMerge("a\nb", "a", "A\nb", "A");
  assertSymmetricMerge("a\r\nb", "a", "A\r\nb", "A");
  assertSymmetricMerge("a\nb\nc", "a\nb", "A\nb\nc", "A\nb");
});

test("ThreeWayMerge - merges a line appended after an unterminated last line with a text edit of that line", () => {
  // Appended separator and line on one side, text edit of the last line on the other side
  assertSymmetricMerge("a\nb", "a\nB", "a\nb\nc", "a\nB\nc");
  // Several appended lines
  assertSymmetricMerge("a\nb", "a\nB", "a\nb\nc\nd", "a\nB\nc\nd");
  // A replacement occupies the last base line, the insertion follows it.
  assertSymmetricMerge("a\nb", "a\nc", "a\nb\nc", "a\nc\nc");
  // Appended CRLF separator
  assertSymmetricMerge("a\nb", "a\nB", "a\nb\r\nc", "a\nB\r\nc");
  // Appended separator only
  assertSymmetricMerge("a\nb", "a\nB", "a\nb\n", "a\nB\n");
  // Text change that already added the same separator
  assertSymmetricMerge("a\nb", "a\nB\n", "a\nb\nc", "a\nB\nc");
  // Text change that also replaces earlier lines
  assertSymmetricMerge("a\nb", "A\nB", "a\nb\nc", "A\nB\nc");
  // Same appended line on both sides alongside a text edit of the last line
  assertSymmetricMerge("a\nb", "A\nb\nc", "a\nb\nc", "A\nb\nc");
  // Line inserted before the last line in the same change as its text edit
  assertSymmetricMerge("a\nb", "a\nq\nB", "a\nb\nc", "a\nq\nB\nc");
  // Line inserted before the last line by the other side
  assertSymmetricMerge("a\nb", "a\nB", "a\nq\nb\nc", "a\nq\nB\nc");
  // Same line inserted by both sides, one of them with a separator appended after the last line
  assertSymmetricMerge("b", "d\nb\n", "d\nb", "d\nb\n");
  // Line of its own appended in the same change as the text edit
  assertSymmetricMerge("a\nb", "a\nB\nc", "a\nb\ne", "a\nB\nc\ne");
  // Appending after an earlier line was replaced
  assertSymmetricMerge("x\nb\nc", "X\nb\nc\nd", "x\nb\nC", "X\nb\nC\nd");
});

test("ThreeWayMerge - keeps conflicts around the unterminated last line", () => {
  // Deleted last line and a line appended after it
  assertSymmetricMerge("a\nb", "a\n", "a\nb\nc", "a\nc");
  // A replacement and an adjacent insertion occupy different base positions, as on main.
  assertSymmetricMerge("a\nb", "a\nB\nc", "a\nb\nc", "a\nB\nc\nc");
  assertSymmetricMerge("a\nb", "a\nB\nc\nd", "a\nb\nc", "a\nB\nc\nd\nc");
  // Text change that added a different separator
  assertSymmetricConflict("a\nb", "a\nB\r\n", "a\nb\nc", ["b"]);
  // Different lines appended after the last line
  assertSymmetricConflict("a\nb", "a\nb\nc", "a\nb\nd", []);
  // Different lines inserted at the same position before the last line
  assertSymmetricConflict("b", "d\nb\n", "c\nd\nb", []);
});

test("ThreeWayMerge - repeated lines inside a replacement are independent of boundary insertions", () => {
  assertSymmetricMerge("# Plan\nIntro\n", "# Plan\n\nIntro\n", "# Goals\n\nDetails\nIntro\n", "# Goals\n\nDetails\n\nIntro\n");
  for (const line of ["", "repeat"]) {
    const replacement = `x\r\n${line}\ny\r\nb`;
    assertSymmetricMerge("a\r\nb", `a\r\n${line}\nb`, replacement, `x\r\n${line}\ny\r\n${line}\nb`);
    assertSymmetricMerge("a\r\nb", `${line}\na\r\nb`, replacement, `${line}\nx\r\n${line}\ny\r\nb`);
  }
});

test("ThreeWayMerge - an unterminated insertion that becomes internal keeps the boundary separator", () => {
  assertSymmetricMerge("# Tasks\n", "# Tasks\n- [ ] milk", "# Tasks\n\n- [ ] bread", "# Tasks\n- [ ] milk\n- [ ] bread");
  assertSymmetricMerge("# Tasks\r\n", "# Tasks\r\n- [ ] milk", "# Tasks\r\n\r\n- [ ] bread", "# Tasks\r\n- [ ] milk\r\n- [ ] bread");
});

test("ThreeWayMerge - deleting adjacent lines around a blank keeps the retained text", () => {
  assertSymmetricMerge("a\n\nb", "a\n", "a\nb", "a");
  assertSymmetricMerge("a\n\nb", "a\n", "a\nX\nb", "a\nX");
});

test("ThreeWayMerge - same-gap insertions are applied once or conflict in either order", () => {
  assertSymmetricMerge("a\nb\nc", "a\nx\nb\nc", "a\nx\nb\nC", "a\nx\nb\nC");
  assertSymmetricConflict("a\nb", "a\nx\nb", "a\ny\nb", []);
  assertSymmetricConflict("a\nb", "a\nx\nb", "a\nx\r\nb", []);
});

test("ThreeWayMerge - independent edits preserve each line's own separator", () => {
  for (const first of ["\n", "\r\n"]) {
    for (const second of ["\n", "\r\n"]) {
      for (const end of ["", "\n", "\r\n"]) {
        const base = "a" + first + "b" + second + "tail" + end;
        for (const repeated of ["", "x", "Y"]) {
          const insert = repeated + second;
          const replace = "X" + first + repeated + second + "Y" + first;
          for (const left of ["", replace, insert + "a" + first]) {
            for (const right of ["", "B" + second, insert + "b" + second]) {
              assertSymmetricMerge(base, left + "b" + second + "tail" + end,
                "a" + first + right + "tail" + end, left + right + "tail" + end);
            }
          }
        }
      }
    }
  }
});

test("ThreeWayMerge - a terminal empty line can become an internal blank line", () => {
  assertSymmetricMerge("a\n", "a\n\nb", "A\n", "A\n\nb");
  assertSymmetricMerge("a\n", "a\n\r\nb", "A\n", "A\n\r\nb");
});

test("ThreeWayMerge - keeps an edit/delete conflict when a repeated line aligns ambiguously", () => {
  const base = "- [ ] Backup\n- [ ] Review";
  const local = "- [x] Backup\n- [ ] Review\n- [ ] Backup";
  const remote = "- [ ] Review";

  for (const [lhs, rhs] of [[local, remote], [remote, local]] as const) {
    const result = threeWayMerge(base, lhs, rhs);
    assertEquals(result.success, false);
    assertEquals(result.reason, "conflict");
    assertEquals(result.text, undefined);
  }
});

test("ThreeWayMerge - keeps an edit/delete conflict when a new copy of a line sits between repeated lines", () => {
  for (const end of ["", "\n"]) {
    const base = `- [ ] Backup\n- [ ] Review\n- [ ] Review${end}`;
    const local = `- [x] Backup\n- [ ] Review\n- [ ] Backup\n- [ ] Review${end}`;
    const remote = `- [ ] Review\n- [ ] Review${end}`;

    for (const [lhs, rhs] of [[local, remote], [remote, local]] as const) {
      const result = threeWayMerge(base, lhs, rhs);
      assertEquals(result.success, false);
      assertEquals(result.reason, "conflict");
      assertEquals(result.text, undefined);
    }
  }
});

test("ThreeWayMerge - pairs repeated lines exactly as a longest common subsequence from the end", () => {
  // Two lines can pair with the repeated one; the later base line takes it, so the edit of the first is its own change.
  const result = threeWayMerge("a\nb\nc\nb", "a\nb\nb", "a\nx\nb\nc\nb");
  assertEquals(result.success, true);
  assertEquals(result.text, "a\nx\nb\nb");
});

test("ThreeWayMerge - keeps an edit near the end of a long text with repeated lines", () => {
  const rows = Array.from({ length: 6000 }, (_, i) => (i % 3 === 2 ? "" : `row-${i}`));
  const tailEdit = [...rows];
  tailEdit[5997] = "tail edit";
  const headEdit = [...rows];
  headEdit[0] = "head edit";
  const merged = [...tailEdit];
  merged[0] = "head edit";
  const result = threeWayMerge(rows.join("\n"), tailEdit.join("\n"), headEdit.join("\n"));
  assertEquals(result.text, merged.join("\n"));
});

test("ThreeWayMerge - merges an edit with a large deletion or insertion on the other side", () => {
  const rows = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  const base = rows.join("\n");
  const firstFive = rows.slice(0, 5).join("\n");
  const edited = ["edited", ...rows.slice(1)].join("\n");
  const grown = [...rows, ...Array.from({ length: 300 }, (_, i) => `added ${i}`)].join("\n");

  for (const end of ["", "\n"]) {
    for (const [lhs, rhs] of [[firstFive, edited], [edited, firstFive]] as const) {
      const result = threeWayMerge(base + end, lhs + end, rhs + end);
      assertEquals(result.success, true);
      assertEquals(result.text, ["edited", ...rows.slice(1, 5)].join("\n") + end);
    }
    for (const [lhs, rhs] of [[grown, edited], [edited, grown]] as const) {
      const result = threeWayMerge(base + end, lhs + end, rhs + end);
      assertEquals(result.success, true);
      assertEquals(result.text, ["edited", ...rows.slice(1), ...Array.from({ length: 300 }, (_, i) => `added ${i}`)].join("\n") + end);
    }
  }
});

test("ThreeWayMerge - keeps both sides instead of throwing when the alignment table would be huge", () => {
  const rows = Array.from({ length: 40_000 }, (_, i) => `row${i}`);
  const added = Array.from({ length: 40_000 }, (_, i) => `added${i}`);
  const base = rows.join("\n");
  const prepended = ["edited", ...rows].join("\n");
  const appended = [...rows, ...added].join("\n");

  for (const [local, remote] of [[prepended, appended], [appended, prepended]] as const) {
    const result = threeWayMerge(base, local, remote);
    assertEquals(result.success, false);
    assertEquals(result.reason, "budget-exceeded");
    assertEquals(result.conflicts?.[0]?.local.length, local.split("\n").length);
    assertEquals(result.conflicts?.[0]?.remote.length, remote.split("\n").length);
  }
});

test("ThreeWayMerge - never throws for lopsided or very long texts", () => {
  const lines = (count: number, prefix: string): string => Array.from({ length: count }, (_, i) => (i % 3 === 2 ? "" : `${prefix}${i % 7}`)).join("\n");
  for (const [base, local, remote] of [[1, 50_000, 3], [50_000, 1, 3], [80_000, 40_000, 5], [40_000, 80_000, 5], [3, 70_000, 70_000], [70_000, 3, 70_000], [0, 10, 70_000]]) {
    const result = threeWayMerge(lines(base, "b"), lines(local, "l"), lines(remote, "r"));
    assertEquals(result.success || result.reason === "conflict" || result.reason === "budget-exceeded", true);
  }
});
