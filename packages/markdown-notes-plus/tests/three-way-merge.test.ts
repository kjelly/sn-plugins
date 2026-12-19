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
