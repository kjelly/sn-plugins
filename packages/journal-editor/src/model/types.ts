export type DocumentKind = "empty" | "plain-markdown" | "journal" | "unknown-version";

export type RecordType = "decision" | "experiment" | "review" | "mistake" | "insight";

export type DecisionStatus = "draft" | "pending" | "reviewed" | "cancelled";
export type ExperimentStatus = "planned" | "running" | "paused" | "completed" | "abandoned";
export type ReviewStatus = "active" | "completed" | "cancelled";
export type KnowledgeStatus = "active";

export type RecordStatus = DecisionStatus | ExperimentStatus | ReviewStatus | KnowledgeStatus;

export type DecisionOutcome = "success" | "partial" | "failure" | "unknown";
export type PredictionResult = "true" | "false" | "unresolved";
export type ExperimentConclusion = "supported" | "refuted" | "inconclusive";
export type MetricDirection = "up" | "down";

export type LineEnding = "\n" | "\r\n";

export interface TextRange {
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
}

export type DiagnosticSeverity = "error" | "warning";

export interface Diagnostic {
  code:
    | "invalid-header"
    | "unknown-version"
    | "missing-id"
    | "duplicate-id"
    | "duplicate-event-id"
    | "duplicate-obs-id"
    | "invalid-id"
    | "missing-field"
    | "invalid-status"
    | "invalid-date"
    | "invalid-interval"
    | "invalid-confidence"
    | "invalid-outcome"
    | "invalid-prediction-result"
    | "invalid-conclusion"
    | "invalid-direction"
    | "invalid-number"
    | "unit-mismatch"
    | "duplicate-key"
    | "duplicate-h3"
    | "truncated-metadata"
    | "unverified-history"
    | "broken-ref";
  severity: DiagnosticSeverity;
  message: string;
  line: number;
  range?: TextRange;
  recordId?: string;
  blocking: boolean;
}

export interface MetadataToken {
  key: string;
  value: string;
  range: TextRange;
}

export interface ParsedH3Section {
  name: string;
  headingRange: TextRange;
  bodyRange: TextRange;
  body: string;
}

export interface BinaryPrediction {
  confidence?: number;
  deadline?: string;
  rawConfidence?: string;
  rawDeadline?: string;
  proposition: string;
  criteria: string;
  bodyText: string;
}

export interface ParsedObservation {
  id: string;
  observedAt: string;
  group?: string;
  metric?: string;
  value?: number;
  rawValue?: string;
  unit?: string;
  note: string;
  line: number;
  range: TextRange;
  rawLine: string;
  hasError: boolean;
}

export interface ParsedEvent {
  date: string;
  at?: string;
  id: string;
  action: string;
  summary: string;
  details: string[];
  /** Extracted structured key=value lines from indented continuations. */
  fields: Record<string, string>;
  line: number;
  range: TextRange;
  rawText: string;
}

export interface MetricDefinition {
  name: string;
  unit?: string;
  direction?: MetricDirection;
}

export interface JournalRecord {
  /** Stable key for explicit IDs; falls back to the heading line when the ID is missing. */
  parseKey: string;
  type: RecordType;
  id: string;
  hasExplicitId: boolean;
  title: string;
  status: string;
  reviewDate?: string;
  snoozeDate?: string;
  startDate?: string;
  endDate?: string;
  interval?: string;
  anchorDate?: string;
  archivedDate?: string;
  createdDate?: string;
  updatedDate?: string;
  outcome?: DecisionOutcome;
  predictionResult?: PredictionResult;
  conclusion?: ExperimentConclusion;
  tags: string[];
  refs: string[];
  metadataTokens: MetadataToken[];
  /** Range of the H2 heading + metadata paragraph + body up to next H1/H2/EOF. */
  range: TextRange;
  headingLine: number;
  metaParagraphRange?: TextRange;
  sections: Map<string, ParsedH3Section>;
  duplicateSections: string[];
  /** Free body text outside managed H3 sections (used by general reviews and notes). */
  freeBody: string;
  prediction?: BinaryPrediction;
  observations: ParsedObservation[];
  events: ParsedEvent[];
  metricDefs: Map<string, MetricDefinition>;
  hasBlockingError: boolean;
  unverifiedHistory: boolean;
  diagnostics: Diagnostic[];
  rawText: string;
}

export interface JournalHeader {
  version: number;
  rawVersion: string;
  year?: number;
  rawYear?: string;
  title: string;
  h1Line: number;
  metaLine: number;
  metaRange: TextRange;
}

export interface FreeSection {
  title: string;
  range: TextRange;
  rawText: string;
}

export interface ParsedDocument {
  rawText: string;
  lineEnding: LineEnding;
  hasTrailingNewline: boolean;
  kind: DocumentKind;
  header?: JournalHeader;
  records: JournalRecord[];
  recordsById: Map<string, JournalRecord>;
  freeSections: FreeSection[];
  diagnostics: Diagnostic[];
  /** Map from target record ID -> list of source record IDs referencing it via @ref. */
  backlinks: Map<string, string[]>;
  allTags: string[];
  lineCount: number;
}

export interface DecisionFields {
  background?: string;
  options?: string;
  choice?: string;
  rationale?: string;
  expectedOutcome?: string;
  invalidation?: string;
  prediction?: BinaryPrediction;
  actualResult?: string;
  evidence?: string;
  lessons?: string;
  nextStep?: string;
}

export interface ExperimentFields {
  hypothesis?: string;
  controlledVars?: string;
  independentVars?: string;
  baseline?: string;
  metrics?: string;
  successCriteria?: string;
  conclusionText?: string;
  nextStep?: string;
}

export interface MistakeFields {
  symptom?: string;
  initialHypothesis?: string;
  rootCause?: string;
  fix?: string;
  prevention?: string;
}

export interface InsightFields {
  context?: string;
  action?: string;
  limitations?: string;
  counterexamples?: string;
}

export const DECISION_H3_FIELDS = [
  "背景",
  "候選方案",
  "選擇",
  "理由",
  "預期結果",
  "失效條件",
  "二元預測",
  "實際結果",
  "證據",
  "教訓",
  "下一步",
  "回顧歷史",
] as const;

export const EXPERIMENT_H3_FIELDS = [
  "假設",
  "控制變因",
  "自變因",
  "基準",
  "指標",
  "成功條件",
  "觀察",
  "結論",
  "下一步",
  "回顧歷史",
] as const;

export const REVIEW_H3_FIELDS = ["回顧歷史"] as const;

export const MISTAKE_H3_FIELDS = [
  "現象",
  "初判",
  "根因",
  "修正",
  "預防",
  "回顧歷史",
] as const;

export const INSIGHT_H3_FIELDS = [
  "適用情境",
  "行動",
  "限制",
  "反例",
  "回顧歷史",
] as const;

export const SINGLE_VALUE_KEYS = new Set([
  "type",
  "id",
  "status",
  "review",
  "snooze",
  "start",
  "end",
  "interval",
  "anchor",
  "archived",
  "created",
  "updated",
  "outcome",
  "predictionResult",
  "conclusion",
]);

export const RECORD_TYPES: ReadonlySet<string> = new Set([
  "decision",
  "experiment",
  "review",
  "mistake",
  "insight",
]);

export const VALID_STATUSES: Record<RecordType, ReadonlySet<string>> = {
  decision: new Set(["draft", "pending", "reviewed", "cancelled"]),
  experiment: new Set(["planned", "running", "paused", "completed", "abandoned"]),
  review: new Set(["active", "completed", "cancelled"]),
  mistake: new Set(["active"]),
  insight: new Set(["active"]),
};

export const VALID_OUTCOMES: ReadonlySet<string> = new Set(["success", "partial", "failure", "unknown"]);
export const VALID_PREDICTION_RESULTS: ReadonlySet<string> = new Set(["true", "false", "unresolved"]);
export const VALID_CONCLUSIONS: ReadonlySet<string> = new Set(["supported", "refuted", "inconclusive"]);
export const VALID_DIRECTIONS: ReadonlySet<string> = new Set(["up", "down"]);

export const VALID_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
