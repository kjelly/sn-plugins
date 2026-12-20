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

test("ThreeWayMerge - returns budget-exceeded with both sides preserved when diff budget is exceeded", () => {
  const baseLines = Array.from({ length: 1600 }, (_, i) => `base-${i}`);
  const rewrittenLines = Array.from({ length: 1600 }, (_, i) => `rewritten-${i}`);
  const smallEditLines = [...baseLines];
  smallEditLines[1599] = "small-edit-tail";

  const base = baseLines.join("\n");
  const rewritten = rewrittenLines.join("\n");
  const smallEdit = smallEditLines.join("\n");

  const localExceeds = threeWayMerge(base, rewritten, smallEdit);
  assertEquals(localExceeds.success, false);
  assertEquals(localExceeds.reason, "budget-exceeded");
  assertEquals(localExceeds.text, undefined);
  assertEquals(localExceeds.conflicts?.length, 1);
  assertEquals(localExceeds.conflicts?.[0]?.base.length, 1600);
  assertEquals(localExceeds.conflicts?.[0]?.local, rewrittenLines);
  assertEquals(localExceeds.conflicts?.[0]?.remote, smallEditLines);

  const remoteExceeds = threeWayMerge(base, smallEdit, rewritten);
  assertEquals(remoteExceeds.success, false);
  assertEquals(remoteExceeds.reason, "budget-exceeded");
  assertEquals(remoteExceeds.text, undefined);
  assertEquals(remoteExceeds.conflicts?.length, 1);
  assertEquals(remoteExceeds.conflicts?.[0]?.base.length, 1600);
  assertEquals(remoteExceeds.conflicts?.[0]?.local, smallEditLines);
  assertEquals(remoteExceeds.conflicts?.[0]?.remote, rewrittenLines);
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
