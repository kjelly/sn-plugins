// Run with mise run test:merge-diff. The reference comes from Git, never the working tree.
import { deepStrictEqual } from "node:assert";
import { threeWayMerge } from "../src/document/ThreeWayMerge.ts";

const { threeWayMerge: reference } = await import(Bun.argv[2]) as typeof import("../src/document/ThreeWayMerge.ts");

function variants(lines: string[], separator: string, end: string): string[] {
  const edits = new Set<string>();
  const replacements = [[], ["x"], [""], ["x", "y"], ["x", "", "y"], ["a"], ["", "x"], ["x", ""]];
  for (let i = 0; i <= lines.length; i++) {
    for (let count = 0; count <= Math.min(2, lines.length - i); count++) {
      for (const replacement of replacements) {
        const text = lines.toSpliced(i, count, ...replacement).join(separator) + end;
        // Keep EOF status fixed. Changing a terminal separator is covered by
        // explicit byte-for-byte expectations in three-way-merge.test.ts.
        if (text.endsWith("\n") === Boolean(end)) edits.add(text);
      }
    }
  }
  return [...edits];
}

function hasUniqueLines(text: string): boolean {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  return new Set(lines).size === lines.length;
}

let comparisons = 0;
// A uniform separator makes main a valid oracle. Mixed separators and
// separator-only changes are precisely where issue #9 changes its output.
for (const lines of [["a", "b", "c"], ["a", "", "b"], ["a", "b", "a"]]) {
  for (const separator of ["\n", "\r\n"]) {
    for (const end of ["", separator]) {
      const base = lines.join(separator) + end;
      const edits = variants(lines, separator, end);
      for (const local of edits) {
        for (const remote of edits) {
          // Which duplicate a line pairs with is a free choice of the diff, and the choices of two algorithms may differ.
          // Only texts without repeated lines have a single alignment, and so only they make main an oracle.
          if (![base, local, remote].every(hasUniqueLines)) continue;
          const expected = reference(base, local, remote);
          // `reason` is new in this change; everything else must match main.
          const { reason: _reason, ...actual } = threeWayMerge(base, local, remote);
          deepStrictEqual(actual, expected, JSON.stringify({ base, local, remote, actual, expected }));
          comparisons++;
        }
      }
    }
  }
}
console.log(`${comparisons} three-way merges match the reference, including both input orders`);
