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
