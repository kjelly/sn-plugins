import { analyzeMarkdown, type MarkdownAnalysis, type MovableTaskSubtree, type SectionInfo } from "../markdown/analysis.ts";

export const KANBAN_COLUMN_NAMES = ["Backlog", "Doing", "Review", "Done"] as const;
export type KanbanColumnName = typeof KANBAN_COLUMN_NAMES[number] | string;

export type KanbanCardRef = { boardAnchor: number; cardAnchor: number };
export type KanbanDropTarget = {
  boardAnchor: number;
  columnAnchor: number;
  beforeCardAnchor?: number;
  index?: number;
};

export type KanbanCard = KanbanCardRef & {
  columnAnchor: number;
  text: string;
  checked: boolean;
  rootTaskFrom: number;
  movable: boolean;
  payload?: MovableTaskSubtree["payload"];
  reason?: string;
};

export type KanbanColumn = {
  anchor: number;
  name: string;
  section: SectionInfo;
  cards: KanbanCard[];
  dropAllowed: boolean;
  reason?: string;
};

export type KanbanBoard = {
  anchor: number;
  title: string;
  section: SectionInfo;
  columns: KanbanColumn[];
  valid: boolean;
  sourceOnly: boolean;
  reason?: string;
};

export type KanbanModel = {
  markdown: string;
  analysis: MarkdownAnalysis;
  boards: KanbanBoard[];
  candidates: KanbanBoard[];
};

type SectionHierarchyIndex = {
  directChildrenByParent: Map<number, SectionInfo[]>;
  sectionsWithAnyChild: Set<number>;
};

type BoardColumnsValidation = {
  valid: boolean;
  sourceOnly: boolean;
  reason?: string;
};

type ValidColumnEntry = {
  boardAnchor: number;
  column: KanbanColumn;
};

function buildSectionHierarchyIndex(analysis: MarkdownAnalysis): SectionHierarchyIndex {
  const directChildrenByParent = new Map<number, SectionInfo[]>();
  const sectionsWithAnyChild = new Set<number>();
  for (const section of analysis.sections) {
    if (section.parentAnchor === undefined) continue;
    sectionsWithAnyChild.add(section.parentAnchor);
    const parent = analysis.sectionByAnchor(section.parentAnchor);
    if (!parent || section.level !== parent.level + 1) continue;
    let children = directChildrenByParent.get(section.parentAnchor);
    if (!children) {
      children = [];
      directChildrenByParent.set(section.parentAnchor, children);
    }
    children.push(section);
  }
  return { directChildrenByParent, sectionsWithAnyChild };
}

function validateBoardColumns(
  directChildren: SectionInfo[],
  sectionsWithAnyChild: Set<number>,
): BoardColumnsValidation {
  const columnHasDescendantHeading = directChildren.some((column) =>
    sectionsWithAnyChild.has(column.anchor)
  );
  const seenNames = new Set<string>();
  const duplicateNames: string[] = [];
  for (const child of directChildren) {
    const name = child.text.trim();
    if (seenNames.has(name)) duplicateNames.push(name);
    else seenNames.add(name);
  }
  const hasTooFewColumns = directChildren.length < 2;
  const sourceOnly = columnHasDescendantHeading || hasTooFewColumns || duplicateNames.length > 0;
  const reason = columnHasDescendantHeading
    ? "A Kanban column contains a descendant heading; this board is source-only."
    : hasTooFewColumns
    ? "Board requires at least two column headings."
    : duplicateNames.length > 0
    ? `Board columns must have unique names; duplicate: ${[...new Set(duplicateNames)].join(", ")}.`
    : undefined;
  return { valid: !sourceOnly && directChildren.length >= 2, sourceOnly, ...(reason ? { reason } : {}) };
}

function buildBoardColumns(
  directChildren: SectionInfo[],
  validation: BoardColumnsValidation,
): KanbanColumn[] {
  const { sourceOnly, reason } = validation;
  return directChildren.map((section) => ({
    anchor: section.anchor,
    name: section.text.trim() || "Untitled",
    section,
    cards: [],
    dropAllowed: !sourceOnly,
    ...(sourceOnly && reason ? { reason } : {}),
  }));
}

function findValidColumnEntry(
  validColumns: ValidColumnEntry[],
  offset: number,
  cursor: number,
): { entry?: ValidColumnEntry; cursor: number } {
  while (cursor < validColumns.length && validColumns[cursor].column.section.to <= offset) {
    cursor += 1;
  }
  if (cursor < validColumns.length) {
    const candidate = validColumns[cursor];
    if (offset >= candidate.column.section.from) {
      return { entry: candidate, cursor };
    }
  }
  if (cursor > 0 && offset < validColumns[cursor - 1].column.section.to) {
    let low = 0;
    let high = validColumns.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const section = validColumns[mid].column.section;
      if (offset < section.from) high = mid - 1;
      else if (offset >= section.to) low = mid + 1;
      else return { entry: validColumns[mid], cursor };
    }
  }
  return { cursor };
}

/** Check whether the analyzed Markdown contains at least one valid Kanban board without constructing cards. */
export function isKanbanSuitable(analysis: MarkdownAnalysis): boolean {
  if (analysis.sections.length < 3) return false;
  const { directChildrenByParent, sectionsWithAnyChild } = buildSectionHierarchyIndex(analysis);
  const registeredColumnAnchors = new Set<number>();
  for (const section of analysis.sections) {
    if (registeredColumnAnchors.has(section.anchor)) continue;
    const directChildren = directChildrenByParent.get(section.anchor);
    if (!directChildren || directChildren.length < 2) continue;
    const validation = validateBoardColumns(directChildren, sectionsWithAnyChild);
    if (validation.valid) return true;
    if (validation.sourceOnly) {
      for (const col of directChildren) {
        registeredColumnAnchors.add(col.anchor);
      }
    }
  }
  return false;
}

export function analyzeKanban(markdown: string, analysis: MarkdownAnalysis = analyzeMarkdown(markdown)): KanbanModel {
  if (analysis.sections.length < 3) {
    return { markdown, analysis, boards: [], candidates: [] };
  }
  const { directChildrenByParent, sectionsWithAnyChild } = buildSectionHierarchyIndex(analysis);
  const boards: KanbanBoard[] = [];
  const validColumns: ValidColumnEntry[] = [];
  const registeredColumnAnchors = new Set<number>();
  for (const section of analysis.sections) {
    if (registeredColumnAnchors.has(section.anchor)) continue;
    const directChildren = directChildrenByParent.get(section.anchor);
    if (!directChildren || directChildren.length < 2) continue;
    const validation = validateBoardColumns(directChildren, sectionsWithAnyChild);
    const hasBoardShape = validation.valid || validation.sourceOnly;
    if (!hasBoardShape) continue;
    const columns = buildBoardColumns(directChildren, validation);
    for (const col of columns) {
      registeredColumnAnchors.add(col.anchor);
      if (validation.valid) {
        validColumns.push({ boardAnchor: section.anchor, column: col });
      }
    }
    boards.push({
      anchor: section.anchor,
      title: section.text.trim(),
      section,
      columns,
      valid: validation.valid,
      sourceOnly: validation.sourceOnly,
      ...(validation.reason ? { reason: validation.reason } : {}),
    });
  }

  if (validColumns.length > 0 && analysis.tasks.length > 0) {
    validColumns.sort((left, right) => left.column.section.from - right.column.section.from);
    const factByRootTaskFrom = new Map<number, MovableTaskSubtree>();
    for (const fact of analysis.movableTaskSubtrees) {
      if (!factByRootTaskFrom.has(fact.rootTaskFrom)) {
        factByRootTaskFrom.set(fact.rootTaskFrom, fact);
      }
    }
    let cursor = 0;
    for (const task of analysis.tasks) {
      if (task.depth !== 0) continue;
      const match = findValidColumnEntry(validColumns, task.from, cursor);
      cursor = match.cursor;
      if (!match.entry) continue;
      const fact = factByRootTaskFrom.get(task.from);
      if (!fact) continue;
      const { boardAnchor, column } = match.entry;
      const card: KanbanCard = {
        boardAnchor,
        cardAnchor: task.from,
        columnAnchor: column.anchor,
        text: task.text,
        checked: task.checked,
        rootTaskFrom: task.from,
        movable: fact.movable,
        ...(fact.payload ? { payload: fact.payload } : {}),
        ...(fact.reason ? { reason: fact.reason } : {}),
      };
      column.cards.push(card);
    }
  }

  return { markdown, analysis, boards, candidates: boards.filter((board) => board.valid) };
}
