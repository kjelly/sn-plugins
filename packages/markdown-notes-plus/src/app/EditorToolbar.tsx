import type { DocumentState } from "../document/CanonicalDocument.ts";
import type { AppMode, WritingAdmissionCapability } from "./AppModeTransition.ts";

export function SidebarToggleButton({
  sidebarOpen,
  onToggle,
}: {
  sidebarOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`sidebar-toggle-btn ${sidebarOpen ? "active" : ""}`}
      onClick={onToggle}
      title="Toggle sidebar (Ctrl+\)"
      aria-label="Toggle sidebar"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
        <line x1="15" y1="3" x2="15" y2="21" />
      </svg>
      <span>Sidebar</span>
    </button>
  );
}

export function EditorNavigationControls({
  mode,
  onModeChange,
  historyDisabled,
  onUndo,
  onRedo,
  mindmapSuitable = true,
  kanbanSuitable = false,
  flashcardSuitable = false,
  showHistory = true,
}: {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  historyDisabled: boolean;
  onUndo: () => void;
  onRedo: () => void;
  mindmapSuitable?: boolean;
  kanbanSuitable?: boolean;
  flashcardSuitable?: boolean;
  showHistory?: boolean;
}) {
  const availableModes: AppMode[] = ["writing", "source", ...(mindmapSuitable ? ["mindmap", "split"] as AppMode[] : []), ...(kanbanSuitable ? ["kanban"] as AppMode[] : []), ...(flashcardSuitable ? ["flashcards"] as AppMode[] : [])];

  return <>
    <div className="mode-buttons" role="toolbar" aria-label="Editor mode">
      {availableModes.map((candidate) => <button type="button" key={candidate} className={mode === candidate ? "active" : ""} onClick={() => onModeChange(candidate)}>{candidate[0].toUpperCase() + candidate.slice(1)}</button>)}
    </div>
    {showHistory ? <>
      <button type="button" disabled={historyDisabled} onClick={onUndo} title="Undo">Undo</button>
      <button type="button" disabled={historyDisabled} onClick={onRedo} title="Redo">Redo</button>
    </> : null}
  </>;
}

export type EditorToolbarLeadProps = {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  historyDisabled: boolean;
  onUndo: () => void;
  onRedo: () => void;
  mindmapSuitable: boolean;
  kanbanSuitable: boolean;
  flashcardSuitable: boolean;
  /** Flashcards has no document history of its own, so it hides Undo/Redo. */
  showHistory?: boolean;
};

/** Leading controls shared by every mode's toolbar: sidebar, mode switch, history. */
export function EditorToolbarLead({ sidebarOpen, onToggleSidebar, ...navigation }: EditorToolbarLeadProps) {
  return <>
    <SidebarToggleButton sidebarOpen={sidebarOpen} onToggle={onToggleSidebar} />
    <EditorNavigationControls {...navigation} />
  </>;
}

export function PaletteButton({ onOpen }: { onOpen: () => void }) {
  return <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onOpen} title="Command & Navigation Palette (Ctrl+P)">Palette</button>;
}

export function StatusInfo({
  currentSection,
  snapshot,
  sourceFallbackText,
  writingCapability,
  writingVisible,
  bridgeState,
}: {
  currentSection?: { path: string[] };
  snapshot: DocumentState;
  sourceFallbackText?: string;
  writingCapability: WritingAdmissionCapability;
  writingVisible: boolean;
  bridgeState: { saveRequested: boolean };
}) {
  return (
    <div className="status-and-sidebar">
      <span className="current-section" aria-label="Current section">
        {currentSection?.path.length ? currentSection.path.join(" / ") : ""}
      </span>
      <span className="status" role="status">
        {snapshot.locked
          ? "Locked · read-only"
          : sourceFallbackText !== undefined
          ? "Source fallback · edit to apply"
          : writingCapability.kind === "unsupported"
          ? `Writing 僅支援 Source mode：${writingCapability.reason}`
          : writingCapability.kind === "normalizable" && writingVisible
          ? "Writing 需要正規化格式"
          : writingCapability.kind === "unproven" && writingVisible
          ? writingCapability.reason
          : snapshot.pendingRemote !== undefined
          ? "Remote update pending"
          : snapshot.dirty
          ? bridgeState.saveRequested
            ? "Edited · save requested; host confirmation unavailable"
            : "Edited · save pending"
          : "Ready"}
      </span>
    </div>
  );
}
