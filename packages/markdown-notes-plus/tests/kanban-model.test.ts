import { test } from "bun:test";

function assert(condition: unknown, message = "assertion failed"): asserts condition { if (!condition) throw new Error(message); }
function assertEquals<T>(actual: T, expected: T): void { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`); }
import { analyzeMarkdown } from "../src/markdown/analysis.ts";
import { analyzeKanban, isKanbanSuitable } from "../src/kanban/KanbanModel.ts";
import { scanMarkdownStructure, splitMarkdownLines, splitPhysicalLines } from "../src/markdown/structureScanner.ts";

const boardMarkdown = `# Board
## Backlog
- [ ] Parent
  - [x] Child

## Doing
- [ ] Doing task
## Review
## Done
`;

test("Kanban model uses direct named headings and keeps nested tasks with their root card", () => {
  const analysis = analyzeMarkdown(boardMarkdown);
  const model = analyzeKanban(boardMarkdown, analysis);
  assertEquals(model.candidates.length, 1);
  assertEquals(model.candidates[0].columns.map((column) => column.name), ["Backlog", "Doing", "Review", "Done"]);
  assertEquals(model.candidates[0].columns[0].cards.map((card) => card.text), ["Parent"]);
  assertEquals(analysis.movableTaskSubtrees.find((fact) => fact.rootTaskFrom === boardMarkdown.indexOf("  - [x] Child"))?.movable, false);
});

test("Kanban rejects non-portable task candidates and stops legacy itemEnd at headings", () => {
  const source = "- [ ] LF task\n## Heading\n- [ ] next\r- [ ] bare CR\n- [ ] unterminated";
  const analysis = analyzeMarkdown(source);
  assertEquals(analysis.tasks[0].itemEnd, source.indexOf("## Heading"));
  assertEquals(analysis.movableTaskSubtrees[0].movable, true);
  assertEquals(analysis.physicalLines.find((line) => line.text === "- [ ] next")?.eolKind, "CR");
  assertEquals(analysis.movableTaskSubtrees.at(-1)?.movable, false);
  assert(!analysis.movableTaskSubtrees.some((fact) => fact.movable && fact.payload?.eolKind === "CR"));
});

test("Kanban requires exactly one direct heading for each destination", () => {
  const source = `# Board
## Backlog
### Doing
## Review
## Done
`;
  const model = analyzeKanban(source);
  assertEquals(model.candidates.length, 0);
  assertEquals(model.boards.length, 1);
  assertEquals(model.boards[0].sourceOnly, true);
});

test("Any heading below a direct column makes the parent source-only, while a nested board remains independent", () => {
  const source = `# Parent
## Backlog
### Detail
- [ ] leaked parent task
### Child board
#### Backlog
- [ ] nested card
#### Doing
#### Review
#### Done
## Doing
## Review
## Done
`;
  const model = analyzeKanban(source);
  assertEquals(model.boards.length, 2);
  assertEquals(model.boards[0].valid, false);
  assertEquals(model.boards[0].reason, "A Kanban column contains a descendant heading; this board is source-only.");
  assertEquals(model.boards[0].columns.every((column) => column.cards.length === 0 && !column.dropAllowed), true);
  assertEquals(model.candidates.map((board) => board.title), ["Child board"]);
  assertEquals(model.candidates[0].columns[0].cards.map((card) => card.text), ["nested card"]);
});

test("Physical lines recognize bare CR without changing the legacy Markdown line contract", () => {
  const source = "alpha\rbeta\n";
  assertEquals(splitPhysicalLines(source).map((line) => ({ start: line.start, contentTo: line.contentTo, eolTo: line.eolTo, eolKind: line.eolKind, text: line.text })), [
    { start: 0, contentTo: 5, eolTo: 6, eolKind: "CR", text: "alpha" },
    { start: 6, contentTo: 10, eolTo: 11, eolKind: "LF", text: "beta" },
  ]);
  assertEquals(splitMarkdownLines(source), [{ start: 0, contentEnd: 10, end: 11, text: source.slice(0, 10) }]);
  assertEquals(scanMarkdownStructure("- [ ] one\r- [ ] two\n").lines.length, 1);
  assertEquals(analyzeMarkdown("- [ ] one\r- [ ] two\n").tasks.length, 0);
});

test("Kanban model accepts boards with arbitrary column names and column counts >= 2", () => {
  const source = `# 專案看板
## 待辦事項
- [ ] 任務一
## 進行中
- [ ] 任務二
## 已完成
- [x] 任務三
`;
  const model = analyzeKanban(source);
  assertEquals(model.candidates.length, 1);
  assertEquals(model.candidates[0].columns.map((column) => column.name), ["待辦事項", "進行中", "已完成"]);
  assertEquals(model.candidates[0].columns[0].cards.map((card) => card.text), ["任務一"]);
  assertEquals(model.candidates[0].columns[1].cards.map((card) => card.text), ["任務二"]);
  assertEquals(model.candidates[0].columns[2].cards.map((card) => card.text), ["任務三"]);
});

test("Kanban model rejects boards with duplicate column names or fewer than 2 columns", () => {
  const duplicateSource = `# Duplicate
## Doing
## Doing
`;
  const duplicateModel = analyzeKanban(duplicateSource);
  assertEquals(duplicateModel.candidates.length, 0);
  assertEquals(duplicateModel.boards.length, 1);
  assertEquals(duplicateModel.boards[0].sourceOnly, true);
  assert(duplicateModel.boards[0].reason?.includes("unique names"));

  const singleColSource = `# Single
## OnlyOne
- [ ] Task
`;
  const singleColModel = analyzeKanban(singleColSource);
  assertEquals(singleColModel.candidates.length, 0);
  assertEquals(singleColModel.boards.length, 0);
});

test("isKanbanSuitable detects board eligibility without touching task arrays or sectionAt", () => {
  const validAnalysis = analyzeMarkdown(boardMarkdown);
  const guarded = {
    ...validAnalysis,
    get tasks(): never {
      throw new Error("isKanbanSuitable must not read tasks");
    },
    get movableTaskSubtrees(): never {
      throw new Error("isKanbanSuitable must not read movableTaskSubtrees");
    },
    sectionAt(): never {
      throw new Error("isKanbanSuitable must not call sectionAt");
    },
  };
  assertEquals(isKanbanSuitable(guarded), true);

  const nestedValid = analyzeMarkdown(`# Parent
## Backlog
### Detail
- [ ] leaked parent task
### Child board
#### Backlog
- [ ] nested card
#### Doing
## Doing
`);
  assertEquals(isKanbanSuitable(nestedValid), true);

  assertEquals(isKanbanSuitable(analyzeMarkdown("# Title\n## OnlyOne\n- [ ] Task\n")), false);
  assertEquals(isKanbanSuitable(analyzeMarkdown("# Duplicate\n## Doing\n## Doing\n")), false);
  assertEquals(isKanbanSuitable(analyzeMarkdown("# Board\n## Backlog\n### Sub\n## Doing\n")), false);
});

test("analyzeKanban preserves card ordering, nested tasks, source-only cards, and multiple boards", () => {
  const source = `# First
## Todo
- [ ] T1
  - [ ] Nested 1
- [ ] T2
## Done
- [x] D1
- [ ] Unterminated source-only`;
  const model = analyzeKanban(source);
  assertEquals(model.candidates.length, 1);
  assertEquals(model.candidates[0].columns[0].cards.map((card) => card.text), ["T1", "T2"]);
  assertEquals(model.candidates[0].columns[0].cards.every((card) => card.movable), true);
  assertEquals(model.candidates[0].columns[1].cards.map((card) => card.text), ["D1", "Unterminated source-only"]);
  assertEquals(model.candidates[0].columns[1].cards.map((card) => card.movable), [true, false]);

  const multiBoard = `# Board A
## Left
- [ ] A1
## Right
- [ ] A2
# Source Only
## Col 1
### Nested
- [ ] skipped
### Nested Board
#### N1
- [ ] N card
#### N2
## Col 2
# Board B
## Open
- [ ] B1
## Closed
- [x] B2
`;
  const multiModel = analyzeKanban(multiBoard);
  assertEquals(multiModel.boards.map((board) => [board.title, board.valid]), [
    ["Board A", true],
    ["Source Only", false],
    ["Nested Board", true],
    ["Board B", true],
  ]);
  assertEquals(multiModel.candidates.map((board) => board.title), ["Board A", "Nested Board", "Board B"]);
  assertEquals(multiModel.candidates[0].columns.map((col) => col.cards.map((c) => c.text)), [["A1"], ["A2"]]);
  assertEquals(multiModel.candidates[1].columns.map((col) => col.cards.map((c) => c.text)), [["N card"], []]);
  assertEquals(multiModel.candidates[2].columns.map((col) => col.cards.map((c) => c.text)), [["B1"], ["B2"]]);
});

