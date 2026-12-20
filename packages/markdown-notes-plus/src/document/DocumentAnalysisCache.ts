import { analyzeMarkdown, type MarkdownAnalysis } from "../markdown/analysis.ts";
import type { CanonicalDocument, DocumentState } from "./CanonicalDocument.ts";

export type DocumentAnalysisVersion = {
  readonly instanceId: string;
  readonly revision: number;
  readonly resetGeneration: number;
  readonly text: string;
};

export type MarkdownAnalyzer = (markdown: string) => MarkdownAnalysis;

/**
 * Single-entry cache binding a MarkdownAnalysis result to one exact canonical
 * document version (instanceId, revision, resetGeneration, and text).
 */
export class DocumentAnalysisCache {
  private entry: { readonly version: DocumentAnalysisVersion; readonly analysis: MarkdownAnalysis } | undefined;

  constructor(private readonly analyze: MarkdownAnalyzer = analyzeMarkdown) {}

  get(version: DocumentAnalysisVersion): MarkdownAnalysis {
    const current = this.entry;
    if (
      current !== undefined &&
      current.version.instanceId === version.instanceId &&
      current.version.revision === version.revision &&
      current.version.resetGeneration === version.resetGeneration &&
      current.version.text === version.text
    ) {
      return current.analysis;
    }
    const analysis = this.analyze(version.text);
    this.entry = {
      version: {
        instanceId: version.instanceId,
        revision: version.revision,
        resetGeneration: version.resetGeneration,
        text: version.text,
      },
      analysis,
    };
    return analysis;
  }

  getForDocument(
    canonical: Pick<CanonicalDocument, "token">,
    state: Pick<DocumentState, "text" | "resetGeneration">,
  ): MarkdownAnalysis {
    const token = canonical.token;
    return this.get({
      instanceId: token.instanceId,
      revision: token.revision,
      resetGeneration: state.resetGeneration,
      text: state.text,
    });
  }

  clear(): void {
    this.entry = undefined;
  }
}
