import { analyzeMarkdown, type MarkdownAnalysis } from "../markdown/analysis.ts";
import { mapTextPosition, type TextChangeSet } from "./PositionMap.ts";

/** Reconcile a selected source heading only through exact canonical provenance. */
export function reconcileSectionAnchor(
  nextText: string,
  changeSet: TextChangeSet | undefined,
  anchor: number | undefined,
  nextAnalysis?: MarkdownAnalysis,
): number | undefined {
  if (anchor === undefined || changeSet === undefined) return undefined;
  const mapped = mapTextPosition(changeSet, anchor);
  if (mapped === undefined) return undefined;
  const analysis = nextAnalysis ?? analyzeMarkdown(nextText);
  return analysis.sectionByAnchor(mapped) ? mapped : undefined;
}
