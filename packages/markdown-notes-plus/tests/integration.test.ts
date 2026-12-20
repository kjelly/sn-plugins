import { test } from "bun:test";

import { CanonicalDocument } from "../src/document/CanonicalDocument.ts";
import {
  assessWritingMutation,
  assessWritingRoundTrip,
  structuralContextForCommand,
  WritingEditorChangeGate,
} from "../src/editor/WritingEditorLifecycle.ts";
import { EditorKitLifecycle } from "../src/standardnotes/EditorKitLifecycle.ts";
import { EditorKitBridge, type EditorKitDelegate } from "../src/standardnotes/EditorKitBridge.ts";
import { writingCommandPlan } from "../src/editor/WritingCommandPlan.ts";
import { sourceChangeSetFromCodeMirror } from "../src/editor/SourceChanges.ts";
import { shouldReportSourceSelection } from "../src/editor/SourceSelection.ts";
import {
  analyzeMarkdown,
  deleteCompleted,
  projectMindmapMarkdown,
  sectionAnchorAt,
  toggleTask,
  uncheckAll,
} from "../src/markdown/analysis.ts";
import { reconcileSectionAnchor } from "../src/document/SectionAnchor.ts";
import { DocumentAnalysisCache } from "../src/document/DocumentAnalysisCache.ts";
import { reconcileOutlineAnchors } from "../src/outline/OutlineProjection.ts";
import { createTextChangeSet } from "../src/document/PositionMap.ts";
import { type DocumentTransition } from "../src/document/CanonicalDocument.ts";
import { AppDocumentLifecycle } from "../src/app/AppDocumentLifecycle.ts";
import { canReviewWritingNormalizationInPlace, modeAfterRequest } from "../src/app/AppModeTransition.ts";
import { findMarkdownLinkAtOffset } from "../src/editor/SourceLinks.ts";
import type { WritingCapabilityProof } from "../src/editor/WritingEditorLifecycle.ts";

type FakeBridgeHarness = {
  bridge: EditorKitBridge;
  document: CanonicalDocument;
  delegate: EditorKitDelegate;
  clock: { runNext(): void; runAll(): void };
  saves: Array<{ note: Record<string, unknown>; text: string | undefined }>;
  options?: { coallesedSaving: boolean };
};

function fakeBridgeHarness(): FakeBridgeHarness {
  let delegate: EditorKitDelegate | undefined;
  let options: { coallesedSaving: boolean } | undefined;
  const saves: Array<{ note: Record<string, unknown>; text: string | undefined }> = [];
  type Timer = ReturnType<typeof globalThis.setTimeout>;
  const timers = new Map<Timer, () => void>();
  let nextTimer = 1;
  const clock = {
    setTimeout(handler: () => void): Timer { const id = nextTimer++ as unknown as Timer; timers.set(id, handler); return id; },
    clearTimeout(id: Timer): void { timers.delete(id); },
    runNext(): void {
      const entry = timers.entries().next().value as [Timer, () => void] | undefined;
      if (!entry) return;
      timers.delete(entry[0]);
      entry[1]();
    },
    runAll(): void { while (timers.size > 0) clock.runNext(); },
  };
  const document = new CanonicalDocument();
  const bridge = new EditorKitBridge(document, () => undefined, (nextDelegate, nextOptions) => {
    delegate = nextDelegate;
    options = nextOptions;
    return {
      saveItemWithPresave(note, presave) {
        presave?.();
        const text = note.content?.text;
        saves.push({ note, text: typeof text === "string" ? text : undefined });
      },
    };
  }, clock);
  bridge.start();
  return { bridge, document, delegate: delegate!, clock, saves, get options() { return options; } };
}

async function deliverBridgeContext(harness: FakeBridgeHarness, text: string, uuid: string): Promise<void> {
  const note = { uuid, content: { text } };
  await harness.delegate.onNoteValueChange?.(note);
  harness.delegate.setEditorRawText(text);
}

function attachAppLifecycle(document: CanonicalDocument): AppDocumentLifecycle {
  return new AppDocumentLifecycle(document);
}

test("App lifecycle retires a rejected Writing fallback on an explicit Source no-op", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "canonical", "note-app-fallback");
  const appLifecycle = attachAppLifecycle(harness.document);
  const rejected = "canonical\r\n";
  appLifecycle.preserveWritingFallback(rejected);

  assertEquals(appLifecycle.sourceValue(harness.document.text), rejected);
  assertEquals(appLifecycle.applySourceEdit(harness.document.text), false);
  assertEquals(appLifecycle.fallback, undefined);
  assertEquals(appLifecycle.sourceValue(harness.document.text), "canonical");
  // This is the App's render/remount value after Source has discarded F.
  assertEquals(appLifecycle.sourceValue(harness.document.text), "canonical");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("Canonical conflict invalidates a move token without changing text or history", () => {
  const document = new CanonicalDocument("base");
  let notifications = 0;
  const transitions: string[] = [];
  document.subscribe((_state, transition) => {
    notifications += 1;
    if (transition?.kind) transitions.push(transition.kind);
  });
  assert(document.applyLocal("local"), "local edit should apply");
  const token = document.token;
  const historyBeforeConflict = transitions.length;
  const notificationsBeforeConflict = notifications;
  assertEquals(document.receiveRemote("remote"), "conflicted");
  assert(document.token.revision !== token.revision, "the conflict should invalidate the pre-conflict token");
  assertEquals(document.pendingRemote, "remote");
  assertEquals(document.text, "local");
  assertEquals(notifications, notificationsBeforeConflict + 1);
  assertEquals(transitions.length, historyBeforeConflict);
  assertEquals(document.resolveRemote("keep-local"), true);
  assertEquals(document.pendingRemote, undefined);
  assertEquals(document.applyLocalIfCurrent(token, "stale"), false);
  assertEquals(document.text, "local");
  assert(document.undo(), "the original local edit should remain the only undo entry");
  assertEquals(document.text, "base");
});

test("App lifecycle rejects every non-Source local writer while fallback is present", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "- [ ] task", "note-app-writers");
  const appLifecycle = attachAppLifecycle(harness.document);
  assert(appLifecycle.applyLocal("prior local"), "initial local writer should establish history before fallback");
  appLifecycle.preserveWritingFallback("- [ ] task\r\n");

  assertEquals(appLifecycle.applyLocal("task mutation"), false);
  let historyInvocations = 0;
  assertEquals(appLifecycle.applyHistory(() => { historyInvocations += 1; return harness.document.undo(); }), false);
  assertEquals(appLifecycle.applyHistory(() => { historyInvocations += 1; return harness.document.redo(); }), false);
  assertEquals(historyInvocations, 0);
  assertEquals(appLifecycle.fallback, "- [ ] task\r\n");
  assertEquals(harness.document.text, "prior local");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("App mode requests stay in Source while a Writing fallback is present", () => {
  assertEquals(modeAfterRequest("source", true), "source");
  assertEquals(modeAfterRequest("writing", true), "source");
  assertEquals(modeAfterRequest("split", true), "source");
  assertEquals(modeAfterRequest("mindmap", true), "source");
  assertEquals(modeAfterRequest("kanban", true), "source");
  assertEquals(modeAfterRequest("writing", false), "writing");
  assertEquals(modeAfterRequest("split", false), "split");
  assertEquals(modeAfterRequest("kanban", false), "kanban");
});

test("Writing reviews whitespace-only normalization without leaving the mode", () => {
  assert(canReviewWritingNormalizationInPlace({
    kind: "normalizable",
    editable: false,
    proofSource: "text\n\n\n",
    normalizedMarkdown: "text\n",
    changes: [{ category: "blank-line", count: 2 }],
    reason: "Writing needs format normalization before editing.",
  }), "blank-line normalization should stay visible in Writing");
  assert(!canReviewWritingNormalizationInPlace({
    kind: "normalizable",
    editable: false,
    proofSource: "---\n",
    normalizedMarkdown: "***\n",
    changes: [{ category: "gfm-structure", count: 1 }],
    reason: "Writing needs format normalization before editing.",
  }), "GFM structure normalization should retain the Source-only review flow");
});

test("App routes every mode request through the fallback-aware transition", async () => {
  const source = await Bun.file(new URL("../src/app/App.tsx", import.meta.url)).text();
  const directModeWrites = source.split("\n").filter((line) => line.includes("setMode("));
  assert(directModeWrites.length > 0, "App must have an explicit mode transition owner");
  assert(directModeWrites.every((line) =>
    line.includes("setMode(resolvedMode)") ||
    line.includes("setMode(transition.mode)") ||
    line.includes('setMode("source")') ||
    line.includes('setMode("writing")'),
  ), "every direct mode write must be an approved explicit transition");
  assert(directModeWrites.some((line) => line.includes("setMode(resolvedMode)")), "ordinary mode requests must use the fallback-aware requestMode path");
  assert(directModeWrites.some((line) => line.includes("setMode(transition.mode)")), "verified Writing normalization must use the explicit enable transition");
  const modeChangeHandlers = [...source.matchAll(/onModeChange=\{([^}]+)\}/g)].map((match) => match[1].trim());
  assert(modeChangeHandlers.length > 0, "mode navigation controls must expose an onModeChange handler");
  assert(modeChangeHandlers.every((handler) => handler === "requestMode"), "mode navigation requests must use requestMode");
  assert(source.includes("onSetMode={requestMode}"), "palette mode requests must use requestMode");
  assert(source.includes('requestMode("writing")'), "automatic suitability correction must use requestMode");
  assert(source.includes("appLifecycle.preserveWritingFallback(markdown);"), "fallback entry must preserve rejected input");
  assert(!source.includes('appLifecycle.preserveWritingFallback(markdown); requestMode("source")'), "fallback entry must not switch modes automatically");
  assert(source.includes('aria-label="Writing edit needs Source confirmation"'), "fallback entry must ask for an explicit Source decision");
  const templateHandler = source.slice(source.indexOf("const handleInsertTemplate"), source.indexOf("const handleInsertSnippet"));
  const snippetHandler = source.slice(source.indexOf("const handleInsertSnippet"), source.indexOf("const requestMode"));
  assert(!templateHandler.includes("canonical.applyLocal"), "template insertion must not bypass the lifecycle");
  assert(!snippetHandler.includes("canonical.applyLocal"), "snippet insertion must not bypass the lifecycle");
});

test("App lifecycle clears fallback only for authoritative remote replacement", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "canonical", "note-app-provenance");
  const appLifecycle = attachAppLifecycle(harness.document);
  appLifecycle.preserveWritingFallback("remote fallback");

  await harness.delegate.onNoteLockToggle?.(true);
  assertEquals(appLifecycle.fallback, "remote fallback");
  assertEquals(appLifecycle.sourceValue(harness.document.text), "remote fallback");
  await harness.delegate.onThemesChange?.();
  assertEquals(appLifecycle.fallback, "remote fallback");
  // Mode/theme/lock rerenders do not carry initialize provenance.
  appLifecycle.observeCanonicalTransition(harness.document.text, harness.document.snapshot());
  assertEquals(appLifecycle.fallback, "remote fallback");

  await deliverBridgeContext(harness, "remote fallback", "note-app-provenance");
  assertEquals(appLifecycle.fallback, undefined);
  assertEquals(harness.document.text, "remote fallback");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("EditorKitBridge initializes a switched note before any local save can target it", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "A canonical", "note-a");
  const appLifecycle = attachAppLifecycle(harness.document);

  assert(harness.document.applyLocal("A local"), "A local edit should apply");
  harness.bridge.notifyLocalChange(harness.document.text);
  appLifecycle.preserveWritingFallback("A writing fallback");

  await deliverBridgeContext(harness, "B canonical", "note-b");
  assertEquals(harness.document.text, "B canonical");
  assertEquals(harness.document.dirty, false);
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(appLifecycle.fallback, undefined);
  assertEquals(harness.bridge.resolveConflict("keep-local"), false);

  harness.clock.runAll();
  assertEquals(harness.saves, []);
});

test("EditorKitBridge does not save an initial note containing only a fenced task example", async () => {
  const harness = fakeBridgeHarness();
  const input = "# Notes\n\n```md\n- [x] Example @repeat(1d) @done(2020-01-01)\n```\n";
  await deliverBridgeContext(harness, input, "note-fenced-recurring-example");

  assertEquals(harness.document.text, input);
  assertEquals(harness.document.dirty, false);
  harness.clock.runAll();
  assertEquals(harness.saves, []);
});

test("EditorKitBridge defers recurring-task reset until after initial delivery", async () => {
  const harness = fakeBridgeHarness();
  const input = "# Routine\n\n- [x] Water plants @repeat(3d) @done(2026-08-20)\n";
  await deliverBridgeContext(harness, input, "note-deferred-recurring");

  assertEquals(harness.document.text, input);
  assertEquals(harness.document.dirty, false);
  assertEquals(harness.saves, []);

  harness.clock.runNext();
  assertEquals(harness.document.text, "# Routine\n\n- [ ] Water plants @repeat(3d)\n");
  assertEquals(harness.document.dirty, true);
  assertEquals(harness.saves, []);

  harness.clock.runAll();
  assertEquals(harness.saves.map((save) => save.text), ["# Routine\n\n- [ ] Water plants @repeat(3d)\n"]);
});

test("App lifecycle retires fallback for an equal-text note initialization", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "same text", "note-a");
  const appLifecycle = attachAppLifecycle(harness.document);
  appLifecycle.preserveWritingFallback("A rejected fallback");

  await deliverBridgeContext(harness, "same text", "note-b");

  assertEquals(harness.document.text, "same text");
  assertEquals(harness.document.dirty, false);
  assertEquals(appLifecycle.fallback, undefined);
  assertEquals(appLifecycle.sourceValue(harness.document.text), "same text");
  assert(appLifecycle.applySourceEdit("same text\nB edit"), "B Source edit must cross the canonical boundary");
  harness.bridge.notifyLocalChange(harness.document.text);
  assertEquals(harness.document.text, "same text\nB edit");
  assert(!harness.document.text.includes("A rejected fallback"), "B Source edit must not include A's fallback");
  harness.clock.runAll();
  assertEquals(harness.saves.map((save) => save.text), ["same text\nB edit"]);
});

test("mode switch keeps a Writing transaction observable at the canonical boundary", () => {
  const document = new CanonicalDocument("initial");
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin(document.text);
  gate.finish(generation, document.text);

  // Source changes the canonical document and React immediately switches
  // modes. Writing remains mounted and receives this exact target.
  document.applyLocal("source edit");
  const external = gate.suppressExternalUpdate(generation, document.text);
  assert(!!external, "external replacement must be tagged");

  // A queued transaction from the old Writing document is stale after the
  // replacement and must not reach the canonical owner.
  const userMarkdown = "source edit + writing edit";
  const staleToken = { instanceId: document.token.instanceId, revision: document.token.revision - 1 };
  if (gate.markdownUpdated(generation, userMarkdown)) assertEquals(document.applyLocalIfCurrent(staleToken, userMarkdown), false);
  assert(document.text === "source edit", "stale Writing edit must not overwrite the replacement");
});

test("stale Writing proof cannot add canonical history or bridge save", async () => {
  const harness = fakeBridgeHarness();
  const noteId = "note-stale-writing-proof";
  await deliverBridgeContext(harness, "base\n", noteId);
  const lifecycle = attachAppLifecycle(harness.document);
  const currentProof: WritingCapabilityProof = {
    documentInstanceId: harness.document.token.instanceId,
    documentRevision: harness.document.token.revision,
    documentGeneration: harness.document.snapshot().resetGeneration,
    editorGeneration: lifecycle.writingEditorEpoch,
  };
  assert(lifecycle.applyWritingLocalIfCurrent(currentProof, currentProof.editorGeneration, "base\nlocal\n"), "the current Writing edit must be admitted");
  const staleProof = currentProof;

  await deliverBridgeContext(harness, "remote\nbase\n", noteId);
  assertEquals(harness.document.text, "remote\nbase\nlocal\n");
  const applied = lifecycle.applyWritingLocalIfCurrent(staleProof, staleProof.editorGeneration, "stale old editor mutation");
  assertEquals(applied, false);
  harness.clock.runAll();
  assertEquals(harness.saves.map((save) => save.text), ["remote\nbase\nlocal\n"]);
  assert(harness.document.undo(), "the current merge history entry must remain available");
  assertEquals(harness.document.text, "base\nlocal\n");
});

test("Writing epoch retires the pre-sync DOM after undo/redo but admits the new session", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "base\n", "note-writing-epoch");
  const lifecycle = attachAppLifecycle(harness.document);
  const oldEditorGate = new WritingEditorChangeGate();
  const oldGateGeneration = oldEditorGate.begin(harness.document.text);
  oldEditorGate.finish(oldGateGeneration, harness.document.text);
  const oldProof: WritingCapabilityProof = {
    documentInstanceId: harness.document.token.instanceId,
    documentRevision: harness.document.token.revision,
    documentGeneration: harness.document.snapshot().resetGeneration,
    editorGeneration: lifecycle.writingEditorEpoch,
  };

  assert(oldEditorGate.markdownUpdated(oldGateGeneration, "base\nwriting\n"), "the old Writing session should report its edit");
  assert(lifecycle.applyWritingLocalIfCurrent(oldProof, oldProof.editorGeneration, "base\nwriting\n"), "the current Writing edit should apply");
  harness.bridge.notifyLocalChange(harness.document.text);
  assertEquals(lifecycle.writingEditorEpoch, oldProof.editorGeneration);

  assert(lifecycle.applyHistory(() => harness.document.undo()), "undo should apply");
  harness.bridge.notifyLocalChange(harness.document.text);
  const epochAfterUndo = lifecycle.writingEditorEpoch;
  assert(epochAfterUndo > oldProof.editorGeneration, "undo must retire the old Writing editor");
  assert(lifecycle.applyHistory(() => harness.document.redo()), "redo should apply");
  harness.bridge.notifyLocalChange(harness.document.text);
  assert(lifecycle.writingEditorEpoch > epochAfterUndo, "redo must retire the intervening Writing editor");
  harness.clock.runAll();

  // React's epoch key remounts Writing here. The old DOM callback can still
  // carry the new proof during the pre-sync window, but its old editor gate
  // must prevent admission before the proof reaches canonical state.
  const currentProof: WritingCapabilityProof = {
    documentInstanceId: harness.document.token.instanceId,
    documentRevision: harness.document.token.revision,
    documentGeneration: harness.document.snapshot().resetGeneration,
    editorGeneration: lifecycle.writingEditorEpoch,
  };
  const newEditorGateGeneration = oldEditorGate.begin(harness.document.text);
  oldEditorGate.finish(newEditorGateGeneration, harness.document.text);
  const historyTextBeforeStaleCallback = harness.document.text;
  const revisionBeforeStaleCallback = harness.document.token.revision;
  const savesBeforeStaleCallback = harness.saves.length;
  if (oldEditorGate.markdownUpdated(oldGateGeneration, "stale pre-sync DOM mutation")) {
    lifecycle.applyWritingLocalIfCurrent(currentProof, currentProof.editorGeneration, "stale pre-sync DOM mutation");
  }
  assertEquals(harness.document.text, historyTextBeforeStaleCallback);
  assertEquals(harness.document.token.revision, revisionBeforeStaleCallback);
  harness.clock.runAll();
  assertEquals(harness.saves.length, savesBeforeStaleCallback);

  assert(lifecycle.applyWritingLocalIfCurrent(currentProof, currentProof.editorGeneration, "base\nwriting\nnew session\n"), "the remounted Writing session should still edit");
  harness.bridge.notifyLocalChange(harness.document.text);
  harness.clock.runAll();
  assertEquals(harness.document.text, "base\nwriting\nnew session\n");
  assertEquals(harness.saves.at(-1)?.text, "base\nwriting\nnew session\n");
});

test("SourceEditor change metadata reaches the canonical transition contract", () => {
  const source = "# A\n## B\nB body\n# C\n";
  const inserted = "intro\n";
  const from = source.indexOf("## B");
  const next = source.slice(0, from) + inserted + source.slice(from);
  const fakeCodeMirrorChanges = {
    iterChanges(callback: (fromA: number, toA: number, fromB: number, toB: number, insertedText: { length: number }) => void): void {
      callback(from, from, from, from + inserted.length, { length: inserted.length });
    },
  };
  const changeSet = sourceChangeSetFromCodeMirror(source.length, next.length, fakeCodeMirrorChanges);
  assert(changeSet !== undefined, "CodeMirror changes must become an exact serializable map");
  const document = new CanonicalDocument(source);
  let received: { kind: string; changeSet?: typeof changeSet } | undefined;
  document.subscribe((_state, transition) => { if (transition) received = transition; });
  assert(document.applyLocal(next, changeSet), "exact SourceEditor map must cross the canonical boundary");
  assertEquals(received?.kind, "apply");
  assertEquals(received?.changeSet?.changes, [{ from, to: from, insertedLength: inserted.length }]);
});

test("external SourceEditor replacement cannot reselect a deleted duplicate successor", () => {
  const source = "# Root\n## Duplicate\nselected body\n## Duplicate\nsuccessor body\n# Tail\n";
  const selected = analyzeMarkdown(source).sections.find((section) => section.text === "Duplicate");
  assert(selected !== undefined, "the selected duplicate heading must exist");
  const next = "# Root\n## Duplicate\nsuccessor body\n# Tail\n";
  const document = new CanonicalDocument(source);
  let activeAnchor: number | undefined = selected.anchor;
  document.subscribe((_state, transition) => {
    if (transition?.kind === "apply") activeAnchor = reconcileSectionAnchor(document.text, transition.changeSet, activeAnchor);
  });

  assert(document.applyLocal(next), "the opaque external replacement must update canonical text");
  assertEquals(activeAnchor, undefined);
  const successorOffset = next.indexOf("## Duplicate");
  assert(successorOffset >= 0, "the duplicate successor must remain in the replacement");
  let selectionCallbacks = 0;
  if (shouldReportSourceSelection({ selectionSet: true, docChanged: true }, true)) {
    selectionCallbacks += 1;
    activeAnchor = sectionAnchorAt(next, successorOffset);
  }
  assertEquals(selectionCallbacks, 0);
  assertEquals(activeAnchor, undefined);
  assert(shouldReportSourceSelection({ selectionSet: true, docChanged: false }, false), "user selection updates must remain reportable");
  assert(shouldReportSourceSelection({ selectionSet: false, docChanged: true }, false), "user document updates must remain reportable");
});

test("fake EditorKit host records a save request without inventing host confirmation", () => {
  const document = new CanonicalDocument("initial");
  const lifecycle = new EditorKitLifecycle();
  let saveRequested = false;
  const host = {
    setEditorRawText(text: string): void {
      const kind = lifecycle.classifyContext("note-no-echo");
      if (kind === "initial-context") document.initialize(text);
      else if (kind === "remote-update") document.receiveRemote(text);
    },
    onEditorValueChanged(text: string): void {
      saveRequested = text === document.text;
      // A ComponentViewer host does not echo this same sourceKey here.
    },
  };

  host.setEditorRawText("initial");
  document.applyLocal("local");
  host.onEditorValueChanged("local");
  assert(saveRequested, "local save request was not recorded");
  assert(document.dirty, "local document was falsely marked saved");
  assert(document.pendingRemote === undefined, "save request created a false conflict");
});

test("EditorKitBridge owns cancellable scheduling across remote conflict resolution", async () => {
  const harness = fakeBridgeHarness();
  assert(harness.options?.coallesedSaving === false, "bridge must disable EditorKit coalescing");
  await deliverBridgeContext(harness, "initial", "note-1");
  assert(harness.document.applyLocal("local"), "local edit should apply");
  harness.bridge.notifyLocalChange("local");
  await deliverBridgeContext(harness, "remote", "note-1");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
  assertEquals(harness.document.pendingRemote, "remote");

  assertEquals(harness.bridge.resolveConflict("accept-remote"), true);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
  assertEquals(harness.document.text, "remote");

  const keepLocal = fakeBridgeHarness();
  await deliverBridgeContext(keepLocal, "initial", "note-2");
  assert(keepLocal.document.applyLocal("local"), "local edit should apply");
  keepLocal.bridge.notifyLocalChange("local");
  await deliverBridgeContext(keepLocal, "remote", "note-2");
  assertEquals(keepLocal.bridge.resolveConflict("keep-local"), true);
  keepLocal.clock.runAll();
  assertEquals(keepLocal.saves.length, 1);
  assertEquals(keepLocal.saves[0].text, "local");
});

test("EditorKitBridge flushes a pending generation exactly once", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "initial", "note-flush");
  assert(harness.document.applyLocal("local"), "local edit should apply");
  harness.bridge.notifyLocalChange("local");

  assertEquals(harness.bridge.flush(), true);
  assertEquals(harness.saves.length, 1);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.bridge.flush(), false);
});

test("EditorKitBridge dispose flushes pending work and cancels its timer", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "initial", "note-dispose");
  assert(harness.document.applyLocal("local"), "local edit should apply");
  harness.bridge.notifyLocalChange("local");

  assertEquals(harness.bridge.dispose(), true);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.bridge.flush(), false);
  const textBeforeLateHostCallback = harness.document.text;
  await harness.delegate.onNoteValueChange?.({ uuid: "note-dispose", content: { text: "stale host update" } });
  harness.delegate.setEditorRawText("stale host update");
  assertEquals(harness.document.text, textBeforeLateHostCallback);
  assert(harness.document.applyLocal("later"), "later local edit should apply to the document");
  harness.bridge.notifyLocalChange("later");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
});

test("writing command plans preserve structural nodes and selection context", () => {
  assertEquals(writingCommandPlan("heading"), { kind: "set-block-type", nodeName: "heading", attrs: { level: 1 }, target: "current-block" });
  assertEquals(writingCommandPlan("quote"), { kind: "wrap", nodeName: "blockquote", target: "selection" });
  assertEquals(writingCommandPlan("task"), { kind: "task-list", target: "selection" });
  assertEquals(writingCommandPlan("table"), { kind: "replace-block", nodeName: "table", target: "current-block" });
});

test("Writing integration gate keeps unsupported source in Source mode", () => {
  assert(!assessWritingRoundTrip("- safe task", "- safe task").editable, "round-trip without the live codec must fail closed");
  assert(!assessWritingRoundTrip("+ unsafe bullet", "+ unsafe bullet").editable, "plus bullets require a live codec proof");
  assert(!assessWritingMutation("a\nb", "a\r\nb").editable, "line-ending change needs Source mode");
});

test("Writing gate admits empty-note LF materialization but not later none-to-LF changes", () => {
  assert(assessWritingMutation("", "x\n", "user").editable, "empty note LF materialization should be editable");
  assert(assessWritingMutation("", "a\nb\n", "user").editable, "empty note multiline LF materialization should be editable");
  assert(!assessWritingMutation("", "+ item\n", "user").editable, "plus bullets must remain gated");
  assert(!assessWritingMutation("", "x\r\n", "user").editable, "CRLF must remain gated");
  assert(!assessWritingMutation("x", "xy\n", "user").editable, "non-empty none-to-LF changes must remain gated");
});

test("blank Writing first edit reaches canonical and emits one save after flush", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "", "note-empty-writing");
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin("");
  gate.finish(generation, "");

  const firstEdit = "x\n";
  assert(gate.markdownUpdated(generation, firstEdit), "the first blank-note edit must be admitted");
  assert(harness.document.applyLocal(firstEdit), "the first edit must update canonical text");
  harness.bridge.notifyLocalChange(harness.document.text);
  harness.clock.runAll();

  assertEquals(harness.document.text, "x\n");
  assertEquals(harness.saves.map((save) => save.text), ["x\n"]);
});

test("rejected Writing mutation waits for explicit Source confirmation without silent save", async () => {
  const harness = fakeBridgeHarness();
  const canonical = "text";
  await deliverBridgeContext(harness, canonical, "note-writing-source-fallback");
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin(canonical);
  gate.finish(generation, canonical);

  const rejected = "text\r\n";
  assert(gate.markdownUpdated(generation, rejected), "the rejected transaction must reach the admission check");
  assert(!assessWritingMutation(canonical, rejected).editable, "the unsafe transaction must be rejected");
  let mode = "writing";
  let sourceFallback: string | undefined;
  const preserveForSourceFallback = (value: string) => {
    sourceFallback = value;
  };
  preserveForSourceFallback(rejected);

  assertEquals(mode, "writing");
  assertEquals(sourceFallback, rejected);
  assertEquals(harness.document.text, canonical);
  harness.clock.runAll();
  assert(harness.saves.length === 0, "rejected Writing input must not be silently saved");

  mode = "source";
  const explicitSourceEdit = sourceFallback!.replace("\r\n", "\n");
  assert(harness.document.applyLocal(explicitSourceEdit), "an explicit Source edit must cross the canonical boundary");
  harness.bridge.notifyLocalChange(harness.document.text);
  harness.clock.runAll();
  assertEquals(harness.document.text, "text\n");
  assertEquals(harness.saves.map((save) => save.text), ["text\n"]);

  assert(gate.markdownUpdated(generation, "text!"), "a later user edit must not remain suppressed");
});

test("remote replaceAll normalization is provenance-suppressed and never saves", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "text  \nnext", "note-normalization");
  const document = harness.document;
  const gate = new WritingEditorChangeGate();
  const generation = gate.begin(document.text);
  gate.finish(generation, document.text);
  const external = gate.suppressExternalUpdate(generation);
  assert(!!external, "external replacement must be tagged");

  const normalized = "text\\\nnext\n";
  let localChanges = 0;
  if (gate.markdownUpdated(generation, normalized, external)) {
    localChanges += 1;
    document.applyLocal(normalized);
    harness.bridge.notifyLocalChange(normalized);
  }

  assertEquals(localChanges, 0);
  assertEquals(document.text, "text  \nnext");
  assertEquals(document.dirty, false);
  assertEquals(gate.hasPendingExternalUpdate, false);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("Writing commands cross structural dispatch, Milkdown serializer, and canonical boundary", () => {
  const serializerOutputs: Array<["heading" | "task" | "code" | "table" | "divider", string, string]> = [
    ["heading", "title", "# title"],
    ["task", "task", "- [ ] task"],
    ["code", "snippet", "```\nsnippet\n```"],
    ["table", "table", "|   |   |   |\n|---|---|---|\n|   |   |   |\n|   |   |   |"],
    ["divider", "divider", "---"],
  ];
  for (const [command, source, serialized] of serializerOutputs) {
    const plan = writingCommandPlan(command);
    assert(plan.kind.length > 0, `${command} must have a structural command plan`);
    const proof = assessWritingMutation(source, serialized, { kind: "command", command });
    assert(proof.editable, `${command} serializer output must pass its command-aware exactness gate`);
    const canonical = new CanonicalDocument(source);
    assert(canonical.applyLocal(serialized), `${command} output must cross the canonical boundary`);
    assertEquals(canonical.text, serialized);
  }
});

test("command-aware gate only relaxes lexical-risk checks for valid explicit outputs", () => {
  assert(assessWritingMutation("plain", "plain\n|   |   |\n|---|---|\n|   |   |", { kind: "command", command: "table" }).editable, "valid command table should be accepted");
  assert(assessWritingMutation("plain", "plain\n```\ncode\n```", { kind: "command", command: "code" }).editable, "valid command fence should be accepted");
  assert(assessWritingMutation("plain", "plain\n---", { kind: "command", command: "divider" }).editable, "valid command divider should be accepted");
  assert(!assessWritingMutation("plain", "plain\n| not a table", { kind: "command", command: "table" }).editable, "malformed command table must remain gated");
  assert(!assessWritingMutation("plain", "plain\n---", "user").editable, "ordinary input cannot bypass the lexical-risk gate");
});

test("command-origin task, table, and divider CRLF output remains rejected", () => {
  const cases: Array<["task" | "table" | "divider", string]> = [
    ["task", "- [ ] task\r\n"],
    ["table", "| a | b |\r\n| --- | --- |\r\n| c | d |\r\n"],
    ["divider", "---\r\n"],
  ];
  for (const [command, output] of cases) {
    assert(!assessWritingMutation("plain", output, { kind: "command", command }).editable, `${command} command CRLF output must be rejected`);
  }
});

test("structural command contexts accept subsequent serializer spelling", () => {
  const cases: Array<["table" | "code" | "divider", string, string]> = [
    ["table", "|   |   |\n|---|---|\n|   |   |\n", "| edit |   |\n|---|---|\n|   |   |\n"],
    ["code", "```\nsnippet\n```", "```\nsnippet edit\n```"],
    ["divider", "---\n", "---\ntext"],
  ];
  for (const [command, first, subsequent] of cases) {
    const context = structuralContextForCommand(command, first);
    assertEquals(context, command);
    const canonical = new CanonicalDocument("plain");
    assert(assessWritingMutation("plain", first, { kind: "command", command }).editable, `${command} command must be accepted`);
    assert(canonical.applyLocal(first), `${command} command must update canonical`);
    assert(assessWritingMutation(first, subsequent, "user", context).editable, `${command} follow-up must remain writable`);
    assert(canonical.applyLocal(subsequent), `${command} follow-up must reach canonical`);
    assertEquals(canonical.text, subsequent);
  }
});

test("Task subtree mutation, uncheckAll, and deleteCompleted integrate with CanonicalDocument changeSets and undo/redo", () => {
  const source = "# Project\n\n## Backend\n- [x] Database setup\n  - [x] Migrations\n  - [ ] Seed data\n- [ ] API routes\n\n## Frontend\n- [x] Setup Vite\n- [ ] Components\n";
  const document = new CanonicalDocument(source);
  let latestTransition: { kind: string; changeSet?: unknown } | undefined;
  document.subscribe((_state, transition) => { latestTransition = transition; });

  // 1. uncheckAll
  const uncheckResult = uncheckAll(document.text);
  assert(uncheckResult.changed, "uncheckAll should detect changes");
  assert(document.applyLocal(uncheckResult.markdown, uncheckResult.changeSet), "uncheckAll should apply to canonical");
  assertEquals(latestTransition?.kind, "apply");
  const allUnchecked = analyzeMarkdown(document.text);
  assertEquals(allUnchecked.tasks.every((task) => !task.checked), true);

  // 2. Toggle specific tasks back to completed
  const task0 = allUnchecked.tasks[0]; // Database setup
  const toggleResult = toggleTask(document.text, task0);
  assert(document.applyLocal(toggleResult.markdown, toggleResult.changeSet), "toggleTask should apply to canonical");
  const task1 = analyzeMarkdown(document.text).tasks[1]; // Migrations
  const toggleResult1 = toggleTask(document.text, task1);
  assert(document.applyLocal(toggleResult1.markdown, toggleResult1.changeSet), "toggleTask should apply to canonical");

  // 3. deleteCompleted - should delete completed tasks and their completed subtasks
  const deleteResult = deleteCompleted(document.text);
  assert(deleteResult.changed, "deleteCompleted should detect completed tasks");
  assert(document.applyLocal(deleteResult.markdown, deleteResult.changeSet), "deleteCompleted should apply to canonical");
  const remaining = analyzeMarkdown(document.text);
  assertEquals(remaining.tasks.map((task) => task.text), ["API routes", "Setup Vite", "Components"]);
  assertEquals(remaining.tasks.every((task) => !task.checked), true);

  // 4. Undo step-by-step
  assert(document.undo(), "undo deleteCompleted");
  assertEquals(analyzeMarkdown(document.text).tasks.map((task) => task.text), ["Database setup", "Migrations", "Seed data", "API routes", "Setup Vite", "Components"]);
  assert(document.undo(), "undo toggle migrations");
  assert(document.undo(), "undo toggle database setup");
  assert(document.undo(), "undo uncheckAll");
  assertEquals(document.text, source);

  // 5. Redo back to final
  assert(document.redo(), "redo uncheckAll");
  assert(document.redo(), "redo toggle database");
  assert(document.redo(), "redo toggle migrations");
  assert(document.redo(), "redo deleteCompleted");
  assertEquals(document.text, deleteResult.markdown);
});

test("Multi-range Source editor replacements preserve active SectionAnchor across duplicate headings", () => {
  const source = "# Project\n\n## Milestone\nAlpha details\n\n## Milestone\nBeta details\n\n## Milestone\nGamma details\n";
  const analysis = analyzeMarkdown(source);
  const headings = analysis.sections.filter((s) => s.text === "Milestone");
  assertEquals(headings.length, 3);

  // Select the 2nd duplicate "Milestone" (Beta)
  let activeAnchor: number | undefined = headings[1].anchor;
  const document = new CanonicalDocument(source);
  document.subscribe((_state, transition) => {
    if (transition?.kind === "apply") {
      activeAnchor = reconcileSectionAnchor(document.text, transition.changeSet, activeAnchor);
    }
  });

  // Edit Milestone 1 (Alpha) and Milestone 3 (Gamma) simultaneously via multi-range changeSet
  const from1 = source.indexOf("Alpha details");
  const from3 = source.indexOf("Gamma details");
  const replacement1 = "Alpha details updated with more information";
  const replacement3 = "Gamma details finished";

  const next = source.slice(0, from1) + replacement1 + source.slice(from1 + "Alpha details".length, from3) + replacement3 + source.slice(from3 + "Gamma details".length);
  const diff1 = replacement1.length - "Alpha details".length;

  const changeSet = {
    oldLength: source.length,
    newLength: next.length,
    changes: [
      { from: from1, to: from1 + "Alpha details".length, insertedLength: replacement1.length },
      { from: from3, to: from3 + "Gamma details".length, insertedLength: replacement3.length },
    ],
  };

  assert(document.applyLocal(next, changeSet), "multi-range edit must apply");
  // Active anchor should shift by diff1
  assertEquals(activeAnchor, headings[1].anchor + diff1);
  const reanalyzed = analyzeMarkdown(document.text);
  const targetSection = reanalyzed.sections.find((s) => s.anchor === activeAnchor);
  assert(targetSection !== undefined, "reconciled anchor must resolve to a valid section");
  assertEquals(targetSection.text, "Milestone");
  // Verify it still points to the Beta milestone section
  const sectionContent = document.text.slice(targetSection.from, targetSection.to);
  assert(sectionContent.includes("Beta details"), "anchor must point to the exact same Beta section");
});

test("projectMindmapMarkdown integrates all combinations of scope and task filters", () => {
  const source = "# Project\n\n## Backend\n- [ ] Open DB task\n- [x] Closed API task\n\n## Frontend\n- [ ] UI task\n";
  const analysis = analyzeMarkdown(source);
  const backendSection = analysis.sections.find((s) => s.text === "Backend");
  assert(backendSection !== undefined, "Backend section must exist");

  // 1. Entire note, all tasks
  const allMap = projectMindmapMarkdown(source, "all");
  assert(allMap.includes("Open DB task"), "should contain open task");
  assert(allMap.includes("Closed API task"), "should contain closed task");
  assert(allMap.includes("Frontend"), "should contain Frontend");

  // 2. Entire note, open only
  const openMap = projectMindmapMarkdown(source, "open");
  assert(openMap.includes("Open DB task"), "should contain open task");
  assert(!openMap.includes("Closed API task"), "should exclude closed task");
  assert(openMap.includes("UI task"), "should contain open UI task");

  // 3. Entire note, hide all tasks
  const hideMap = projectMindmapMarkdown(source, "hide");
  assert(!hideMap.includes("Open DB task"), "should exclude open task");
  assert(!hideMap.includes("Closed API task"), "should exclude closed task");
  assert(hideMap.includes("Backend"), "should retain Backend heading");
  assert(hideMap.includes("Frontend"), "should retain Frontend heading");

  // 4. Current section, all tasks
  const sectionMap = projectMindmapMarkdown(source, "all", backendSection.anchor);
  assert(sectionMap.includes("Backend"), "should contain Backend");
  assert(sectionMap.includes("Open DB task"), "should contain open task in Backend");
  assert(sectionMap.includes("Closed API task"), "should contain closed task in Backend");
  assert(!sectionMap.includes("Frontend"), "should exclude Frontend");

  // 5. Current section, open only
  const sectionOpenMap = projectMindmapMarkdown(source, "open", backendSection.anchor);
  assert(sectionOpenMap.includes("Backend"), "should contain Backend");
  assert(sectionOpenMap.includes("Open DB task"), "should contain open task in Backend");
  assert(!sectionOpenMap.includes("Closed API task"), "should exclude closed task in Backend");
  assert(!sectionOpenMap.includes("Frontend"), "should exclude Frontend");

  // 6. Current section with undefined anchor -> falls back to entire note
  const fallbackMap = projectMindmapMarkdown(source, "all", undefined);
  assertEquals(fallbackMap, allMap);
});

test("EditorKitBridge debounced saving coalesces rapid edits into a single host save", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "start", "note-rapid-edits");

  for (let i = 1; i <= 10; i++) {
    const text = `edit ${i}`;
    assert(harness.document.applyLocal(text), `edit ${i} must apply`);
    harness.bridge.notifyLocalChange(text);
  }

  // Before timer expires, 0 saves dispatched
  assertEquals(harness.saves.length, 0);
  assertEquals(harness.document.dirty, true);

  // Run timer
  harness.clock.runAll();

  // Exactly 1 save dispatched with the final text
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "edit 10");
});

test("EditorKitBridge conflict lifecycle: dirty local vs multiple remote updates with resolution", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "initial content", "note-conflict-chain");

  // Local dirty modification
  assert(harness.document.applyLocal("local modification"), "apply local edit");
  harness.bridge.notifyLocalChange("local modification");

  // Remote update 1 arrives -> conflict state
  await deliverBridgeContext(harness, "remote update 1", "note-conflict-chain");
  assertEquals(harness.document.pendingRemote, "remote update 1");
  assertEquals(harness.document.text, "local modification");
  assertEquals(harness.document.dirty, true);

  // Remote update 2 arrives before conflict resolved -> updates pending remote
  await deliverBridgeContext(harness, "remote update 2", "note-conflict-chain");
  assertEquals(harness.document.pendingRemote, "remote update 2");

  // Resolve by accepting remote
  assertEquals(harness.bridge.resolveConflict("accept-remote"), true);
  assertEquals(harness.document.text, "remote update 2");
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.dirty, false);

  // Subsequent local edit should save cleanly
  assert(harness.document.applyLocal("subsequent local edit"), "apply subsequent edit");
  harness.bridge.notifyLocalChange("subsequent local edit");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "subsequent local edit");
});

test("EditorKitBridge - triggers scheduleSave on successful remote auto-merge", async () => {
  const harness = fakeBridgeHarness();
  const initial = "# Section 1\n\nContent 1\n\n# Section 2\n\nContent 2\n";
  await deliverBridgeContext(harness, initial, "note-auto-merge");

  // Local edit in Section 1
  const local = "# Section 1 (local)\n\nContent 1\n\n# Section 2\n\nContent 2\n";
  assert(harness.document.applyLocal(local), "apply local edit in section 1");
  harness.bridge.notifyLocalChange(local);

  // Remote edit in Section 2
  const remote = "# Section 1\n\nContent 1\n\n# Section 2 (remote)\n\nContent 2\n";
  await deliverBridgeContext(harness, remote, "note-auto-merge");

  const expectedMerged = "# Section 1 (local)\n\nContent 1\n\n# Section 2 (remote)\n\nContent 2\n";
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.text, expectedMerged);
  assertEquals(harness.document.dirty, true);

  // Clock runs debounce timer
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, expectedMerged);
});

test("EditorKitBridge - flags conflict and skips auto-save for different-start overlapping edits (issue #1)", async () => {
  const initial = "a\nb\nc\nd";
  const cases: Array<[string, string, string]> = [
    ["note-overlap-direct", "a\nL\nd", "a\nb\nR\nd"],
    ["note-overlap-swapped", "a\nb\nR\nd", "a\nL\nd"],
  ];

  for (const [noteId, local, remote] of cases) {
    const harness = fakeBridgeHarness();
    await deliverBridgeContext(harness, initial, noteId);

    assert(harness.document.applyLocal(local), "apply local overlapping edit");
    harness.bridge.notifyLocalChange(local);

    await deliverBridgeContext(harness, remote, noteId);

    assertEquals(harness.document.pendingRemote, remote);
    assertEquals(harness.document.text, local);

    harness.clock.runAll();
    assertEquals(harness.saves.length, 0);
  }
});

test("EditorKitBridge - re-merge after conflict clears stale pendingRemote and saves merged result once (issue #2)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-2-remerge");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");

  await deliverBridgeContext(harness, "R1\nb", "note-issue-2-remerge");
  assertEquals(harness.document.pendingRemote, "R1\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await deliverBridgeContext(harness, "a\nR2", "note-issue-2-remerge");
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.text, "L\nR2");
  assertEquals(harness.document.dirty, true);
  assertEquals(harness.bridge.resolveConflict("accept-remote"), false);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "L\nR2");
});

test("EditorKitBridge - same-as-local remote update after conflict clears stale pendingRemote with 0 saves (issue #2)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-2-same-as-local");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");

  await deliverBridgeContext(harness, "R1\nb", "note-issue-2-same-as-local");
  assertEquals(harness.document.pendingRemote, "R1\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await deliverBridgeContext(harness, "L\nb", "note-issue-2-same-as-local");
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.text, "L\nb");
  assertEquals(harness.bridge.resolveConflict("accept-remote"), false);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("EditorKitBridge - second conflicting remote update replaces pendingRemote and Accept remote uses latest only (issue #2)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-2-second-conflict");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");

  await deliverBridgeContext(harness, "R1\nb", "note-issue-2-second-conflict");
  assertEquals(harness.document.pendingRemote, "R1\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await deliverBridgeContext(harness, "R2\nb", "note-issue-2-second-conflict");
  assertEquals(harness.document.pendingRemote, "R2\nb");
  assertEquals(harness.document.text, "L\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  assertEquals(harness.bridge.resolveConflict("accept-remote"), true);
  assertEquals(harness.document.text, "R2\nb");
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.dirty, false);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("EditorKitBridge - locked clean re-merge stays pending while locked and merges cleanly on unlock (issue #2, #3)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-2-locked-remerge");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");
  await harness.delegate.onNoteLockToggle?.(true);

  await deliverBridgeContext(harness, "R1\nb", "note-issue-2-locked-remerge");
  assertEquals(harness.document.pendingRemote, "R1\nb");

  await deliverBridgeContext(harness, "a\nR2", "note-issue-2-locked-remerge");
  assertEquals(harness.document.pendingRemote, "a\nR2");
  assertEquals(harness.document.text, "L\nb");
  assertEquals(harness.bridge.resolveConflict("keep-local"), false);
  assertEquals(harness.bridge.resolveConflict("accept-remote"), false);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await harness.delegate.onNoteLockToggle?.(false);
  assertEquals(harness.document.text, "L\nR2");
  assertEquals(harness.document.pendingRemote, undefined);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "L\nR2");
});

test("EditorKitBridge - lock blocks pre-lock/locked saves, defers clean remote update, and preserves L and R2 after unlock + edit (issue #3)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-3-full-flow");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");
  await harness.delegate.onNoteLockToggle?.(true);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
  assertEquals(harness.bridge.flush(), false);
  harness.bridge.notifyLocalChange("L\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await deliverBridgeContext(harness, "a\nR2", "note-issue-3-full-flow");
  assertEquals(harness.document.pendingRemote, "a\nR2");
  assertEquals(harness.document.text, "L\nb");
  assertEquals(harness.document.getBaseText(), "a\nb");
  assertEquals(harness.bridge.resolveConflict("keep-local"), false);
  assertEquals(harness.bridge.resolveConflict("accept-remote"), false);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  await harness.delegate.onNoteLockToggle?.(false);
  assertEquals(harness.document.text, "L\nR2");
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.getBaseText(), "a\nR2");

  assert(harness.document.applyLocalIfCurrent(harness.document.token, "L\nR2\nL3"), "edit after unlock");
  harness.bridge.notifyLocalChange("L\nR2\nL3");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "L\nR2\nL3");
});

test("EditorKitBridge - genuine conflict received while locked stays conflicted on unlock with 0 saves until resolved (issue #3)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-3-locked-conflict");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");
  await harness.delegate.onNoteLockToggle?.(true);

  await deliverBridgeContext(harness, "R1\nb", "note-issue-3-locked-conflict");
  assertEquals(harness.document.pendingRemote, "R1\nb");
  assertEquals(harness.document.text, "L\nb");

  await harness.delegate.onNoteLockToggle?.(false);
  assertEquals(harness.document.pendingRemote, "R1\nb");
  assertEquals(harness.document.text, "L\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  assertEquals(harness.bridge.resolveConflict("accept-remote"), true);
  assertEquals(harness.document.text, "R1\nb");
  assertEquals(harness.document.pendingRemote, undefined);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);
});

test("EditorKitBridge - lock and unlock within the save debounce resume the interrupted save (issue #3)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-3-unlock-resumes-save");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");
  // A metadata-only lock and unlock carries no remote text.
  await harness.delegate.onNoteLockToggle?.(true);
  assertEquals(harness.bridge.flush(), false);
  await harness.delegate.onNoteLockToggle?.(false);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "L\nb");
});

test("EditorKitBridge - unlock within the save debounce lets the closing flush send the interrupted edit (issue #3)", async () => {
  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, "a\nb", "note-issue-3-unlock-flushes-save");

  assert(harness.document.applyLocal("L\nb"), "apply local edit");
  harness.bridge.notifyLocalChange("L\nb");
  await harness.delegate.onNoteLockToggle?.(true);
  await harness.delegate.onNoteLockToggle?.(false);

  assertEquals(harness.bridge.flush(), true);
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, "L\nb");
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
});

test("SourceLinks - detects inline link [text](url)", () => {
  const line = "Check out [Standard Notes](https://standardnotes.com) for details";
  // Inside [Standard Notes]
  assertEquals(findMarkdownLinkAtOffset(line, 15), "https://standardnotes.com");
  // Inside (https://standardnotes.com)
  assertEquals(findMarkdownLinkAtOffset(line, 35), "https://standardnotes.com");
  // Outside link
  assertEquals(findMarkdownLinkAtOffset(line, 5), undefined);
  assertEquals(findMarkdownLinkAtOffset(line, 58), undefined);
});

test("SourceLinks - detects autolink <url>", () => {
  const line = "Visit <https://example.com> now";
  assertEquals(findMarkdownLinkAtOffset(line, 10), "https://example.com");
  assertEquals(findMarkdownLinkAtOffset(line, 2), undefined);
});

test("SourceLinks - detects bare url", () => {
  const line = "Visit https://example.com/docs today";
  assertEquals(findMarkdownLinkAtOffset(line, 10), "https://example.com/docs");
  assertEquals(findMarkdownLinkAtOffset(line, 2), undefined);
});

test("RecurringTasks integration - toggleTask auto-appends and removes @done tag", () => {
  const fixedDate = new Date(2026, 7, 29); // 2026-08-29
  const source = "# Habits\n- [ ] Water plants @repeat(3d)\n- [ ] Buy milk\n";
  const analysis1 = analyzeMarkdown(source);

  // Toggle recurring task: [ ] -> [x] adds @done
  const res1 = toggleTask(source, analysis1.tasks[0], fixedDate);
  assertEquals(res1.changed, true);
  assertEquals(res1.markdown, "# Habits\n- [x] Water plants @repeat(3d) @done(2026-08-29)\n- [ ] Buy milk\n");

  // Toggle ordinary task: [ ] -> [x] does NOT add @done
  const res2 = toggleTask(source, analysis1.tasks[1], fixedDate);
  assertEquals(res2.changed, true);
  assertEquals(res2.markdown, "# Habits\n- [ ] Water plants @repeat(3d)\n- [x] Buy milk\n");

  // Toggle recurring task: [x] -> [ ] removes @done
  const checkedSource = "# Habits\n- [x] Water plants @repeat(3d) @done(2026-08-20)\n- [x] Buy milk\n";
  const analysis2 = analyzeMarkdown(checkedSource);
  const res3 = toggleTask(checkedSource, analysis2.tasks[0], fixedDate);
  assertEquals(res3.changed, true);
  assertEquals(res3.markdown, "# Habits\n- [ ] Water plants @repeat(3d)\n- [x] Buy milk\n");

  // uncheckAll removes @done from recurring tasks
  const res4 = uncheckAll(checkedSource);
  assertEquals(res4.changed, true);
  assertEquals(res4.markdown, "# Habits\n- [ ] Water plants @repeat(3d)\n- [ ] Buy milk\n");
});

test("EditorKitBridge - budget-exceeded merge preserves both versions without auto-saving incomplete result (issue #4)", async () => {
  // Every other line is blank, so the alignment of these large texts is not unique.
  const rows = (prefix: string) => Array.from({ length: 2500 }, (_, i) => (i % 2 === 0 ? `${prefix}-${i}` : ""));
  const baseLines = rows("base");
  const localLines = [...baseLines];
  localLines[2498] = "local-tail-edit";
  const remoteLines = rows("remote");

  const base = baseLines.join("\n");
  const local = localLines.join("\n");
  const remote = remoteLines.join("\n");

  const harness = fakeBridgeHarness();
  await deliverBridgeContext(harness, base, "note-issue-4-budget");

  assert(harness.document.applyLocal(local), "apply local edit");
  harness.bridge.notifyLocalChange(local);

  await deliverBridgeContext(harness, remote, "note-issue-4-budget");
  assertEquals(harness.document.text, local);
  assertEquals(harness.document.pendingRemote, remote);
  assertEquals(harness.document.dirty, true);
  assertEquals(harness.document.getBaseText(), base);

  harness.clock.runAll();
  assertEquals(harness.saves.length, 0);

  assertEquals(harness.bridge.resolveConflict("keep-local"), true);
  assertEquals(harness.document.text, local);
  assertEquals(harness.document.pendingRemote, undefined);
  assertEquals(harness.document.getBaseText(), remote);
  harness.clock.runAll();
  assertEquals(harness.saves.length, 1);
  assertEquals(harness.saves[0].text, local);

  // Also verify accept-remote path after budget-exceeded conflict
  const harnessAccept = fakeBridgeHarness();
  await deliverBridgeContext(harnessAccept, base, "note-issue-4-budget-accept");
  assert(harnessAccept.document.applyLocal(local), "apply local edit for accept-remote");
  harnessAccept.bridge.notifyLocalChange(local);
  await deliverBridgeContext(harnessAccept, remote, "note-issue-4-budget-accept");
  assertEquals(harnessAccept.document.pendingRemote, remote);
  harnessAccept.clock.runAll();
  assertEquals(harnessAccept.saves.length, 0);

  assertEquals(harnessAccept.bridge.resolveConflict("accept-remote"), true);
  assertEquals(harnessAccept.document.text, remote);
  assertEquals(harnessAccept.document.pendingRemote, undefined);
  assertEquals(harnessAccept.document.getBaseText(), remote);
  harnessAccept.clock.runAll();
  assertEquals(harnessAccept.saves.length, 0);
});

test("EditorKitBridge - a new copy of a repeated line against a remote delete is a conflict, not an autosave (issue #4)", async () => {
  for (const end of ["", "\n"]) {
    const base = `- [ ] Backup\n- [ ] Review\n- [ ] Review${end}`;
    const local = `- [x] Backup\n- [ ] Review\n- [ ] Backup\n- [ ] Review${end}`;
    const remote = `- [ ] Review\n- [ ] Review${end}`;

    const harness = fakeBridgeHarness();
    await deliverBridgeContext(harness, base, "note-issue-4-repeated");
    assert(harness.document.applyLocal(local), "apply local edit");
    harness.bridge.notifyLocalChange(local);

    await deliverBridgeContext(harness, remote, "note-issue-4-repeated");
    assertEquals(harness.document.text, local);
    assertEquals(harness.document.pendingRemote, remote);
    assertEquals(harness.document.dirty, true);
    assertEquals(harness.document.getBaseText(), base);

    harness.clock.runAll();
    assertEquals(harness.saves.length, 0);
  }
});

test("Cross-mode undo, redo, post-undo edit, and remote reset keep text and position maps consistent (issue #6)", async () => {
  const harness = fakeBridgeHarness();
  const initial = "# A\n- [x] A task\n## B\nB body\n";
  await deliverBridgeContext(harness, initial, "note-cross-mode-history");
  const lifecycle = attachAppLifecycle(harness.document);
  const transitions: DocumentTransition[] = [];
  harness.document.subscribe((_state, transition) => {
    if (transition) transitions.push(transition);
  });

  let bAnchor: number | undefined = analyzeMarkdown(harness.document.text).sections.find((s) => s.text === "B")!.anchor;
  let collapsedOutline = new Set<number>([bAnchor]);

  // 1. Source edit with exact TextChangeSet shifts ## B anchor.
  const sourceInsert = "preface\n";
  const afterSource = sourceInsert + harness.document.text;
  const sourceChangeSet = createTextChangeSet(harness.document.text.length, afterSource.length, [
    { from: 0, to: 0, insertedLength: sourceInsert.length },
  ])!;
  assert(lifecycle.applySourceEdit(afterSource, sourceChangeSet), "Source edit must apply");
  bAnchor = reconcileSectionAnchor(harness.document.text, transitions.at(-1)?.changeSet, bAnchor);
  collapsedOutline = reconcileOutlineAnchors(collapsedOutline, transitions.at(-1)?.changeSet, analyzeMarkdown(harness.document.text));
  assertEquals(bAnchor, afterSource.indexOf("## B"));
  assertEquals([...collapsedOutline], [bAnchor!]);

  // 2. Writing edit (opaque changeSet) retires anchor mapping cleanly and preserves exact text.
  const writingProof: WritingCapabilityProof = {
    documentInstanceId: harness.document.token.instanceId,
    documentRevision: harness.document.token.revision,
    documentGeneration: harness.document.snapshot().resetGeneration,
    editorGeneration: lifecycle.writingEditorEpoch,
  };
  const afterWriting = afterSource.replace("B body", "B body via Writing");
  assert(lifecycle.applyWritingLocalIfCurrent(writingProof, writingProof.editorGeneration, afterWriting), "Writing edit must apply");
  assertEquals(reconcileSectionAnchor(harness.document.text, transitions.at(-1)?.changeSet, bAnchor), undefined);

  // Re-establish section/outline anchor on current text, then apply a structural task edit.
  bAnchor = analyzeMarkdown(harness.document.text).sections.find((s) => s.text === "B")!.anchor;
  collapsedOutline = new Set<number>([bAnchor]);
  const taskResult = uncheckAll(harness.document.text);
  assert(taskResult.changed && taskResult.changeSet !== undefined, "uncheckAll must emit changeSet");
  assert(lifecycle.applyLocal(taskResult.markdown, taskResult.changeSet), "structural edit must apply");
  bAnchor = reconcileSectionAnchor(harness.document.text, transitions.at(-1)?.changeSet, bAnchor);
  collapsedOutline = reconcileOutlineAnchors(collapsedOutline, transitions.at(-1)?.changeSet, analyzeMarkdown(harness.document.text));
  assertEquals(analyzeMarkdown(harness.document.text).sectionByAnchor(bAnchor!)?.text, "B");
  assertEquals([...collapsedOutline], [bAnchor!]);

  // 3. Cross-mode undo back through structural -> Writing -> Source, verifying Writing epoch retirement and inverse map.
  const epochBeforeUndo = lifecycle.writingEditorEpoch;
  assert(lifecycle.applyHistory(() => harness.document.undo()), "undo structural edit");
  assertEquals(harness.document.text, afterWriting);
  assert(lifecycle.writingEditorEpoch > epochBeforeUndo, "undo must retire Writing editor");
  bAnchor = reconcileSectionAnchor(harness.document.text, transitions.at(-1)?.changeSet, bAnchor);
  collapsedOutline = reconcileOutlineAnchors(collapsedOutline, transitions.at(-1)?.changeSet, analyzeMarkdown(harness.document.text));
  assertEquals(analyzeMarkdown(harness.document.text).sectionByAnchor(bAnchor!)?.text, "B");
  assertEquals([...collapsedOutline], [bAnchor!]);

  assert(lifecycle.applyHistory(() => harness.document.undo()), "undo Writing edit");
  assertEquals(harness.document.text, afterSource);
  assert(lifecycle.applyHistory(() => harness.document.undo()), "undo Source edit");
  assertEquals(harness.document.text, initial);

  // 4. Redo back to afterWriting, then branch with a new edit.
  assert(lifecycle.applyHistory(() => harness.document.redo()), "redo Source edit");
  assertEquals(harness.document.text, afterSource);
  bAnchor = analyzeMarkdown(initial).sections.find((s) => s.text === "B")!.anchor;
  bAnchor = reconcileSectionAnchor(harness.document.text, transitions.at(-1)?.changeSet, bAnchor);
  assertEquals(bAnchor, afterSource.indexOf("## B"));

  assert(lifecycle.applyHistory(() => harness.document.redo()), "redo Writing edit");
  assertEquals(harness.document.text, afterWriting);

  const branchPrefix = "branch\n";
  const branched = branchPrefix + harness.document.text;
  const branchChangeSet = createTextChangeSet(harness.document.text.length, branched.length, [
    { from: 0, to: 0, insertedLength: branchPrefix.length },
  ])!;
  assert(lifecycle.applySourceEdit(branched, branchChangeSet), "new edit after undo/redo must apply");
  assertEquals(harness.document.redo(), false);
  harness.bridge.notifyLocalChange(harness.document.text);
  harness.clock.runAll();
  assertEquals(harness.saves.at(-1)?.text, branched);

  // 5. Remote reset clears undo/redo history and increments resetGeneration.
  const genBeforeReset = harness.document.snapshot().resetGeneration;
  await deliverBridgeContext(harness, "# Remote Note\nfresh\n", "note-cross-mode-reset");
  assert(harness.document.snapshot().resetGeneration > genBeforeReset, "remote note switch must increment resetGeneration");
  assertEquals(harness.document.undo(), false);
  assertEquals(harness.document.redo(), false);
  assertEquals(harness.document.text, "# Remote Note\nfresh\n");
});

test("Bridge lifecycle, undo/redo, and remote note switch share one analysis per document version (issue #5)", async () => {
  const harness = fakeBridgeHarness();
  const initial = "# A\n- [x] A task\n## B\n### B1\nB body\n";
  await deliverBridgeContext(harness, initial, "note-shared-analysis");
  const lifecycle = attachAppLifecycle(harness.document);

  let analyzeCalls = 0;
  const cache = new DocumentAnalysisCache((markdown) => {
    analyzeCalls += 1;
    return analyzeMarkdown(markdown);
  });

  const initialAnalysis = cache.getForDocument(harness.document, harness.document.snapshot());
  assertEquals(analyzeCalls, 1);

  let activeAnchor: number | undefined = initialAnalysis.sections.find((s) => s.text === "A")!.anchor;
  let focusedAnchor: number | undefined = initialAnalysis.sections.find((s) => s.text === "B")!.anchor;
  let collapsedOutline = new Set<number>([
    initialAnalysis.sections.find((s) => s.text === "B")!.anchor,
    initialAnalysis.sections.find((s) => s.text === "B1")!.anchor,
  ]);
  let previousText = harness.document.text;
  let renderAnalysis = initialAnalysis;

  const unsubscribe = harness.document.subscribe((next, transition) => {
    if (previousText !== next.text) {
      const changeSet = transition?.changeSet;
      const nextVersion = {
        instanceId: harness.document.token.instanceId,
        revision: harness.document.token.revision,
        resetGeneration: next.resetGeneration,
        text: next.text,
      };
      let nextAnalysis: ReturnType<typeof analyzeMarkdown> | undefined;
      const getNextAnalysis = () => {
        nextAnalysis ??= cache.get(nextVersion);
        return nextAnalysis;
      };
      activeAnchor = activeAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, activeAnchor, getNextAnalysis());
      focusedAnchor = focusedAnchor === undefined || changeSet === undefined
        ? undefined
        : reconcileSectionAnchor(next.text, changeSet, focusedAnchor, getNextAnalysis());
      collapsedOutline = changeSet === undefined || collapsedOutline.size === 0
        ? (collapsedOutline.size === 0 ? collapsedOutline : new Set())
        : reconcileOutlineAnchors(collapsedOutline, changeSet, getNextAnalysis());
    }
    previousText = next.text;
    renderAnalysis = cache.getForDocument(harness.document, next);
  });

  // Source edit with TextChangeSet: 1 parse total.
  const callsAfterSub = analyzeCalls;
  const sourceInsert = "preface\n";
  const afterSource = sourceInsert + harness.document.text;
  const sourceChangeSet = createTextChangeSet(harness.document.text.length, afterSource.length, [
    { from: 0, to: 0, insertedLength: sourceInsert.length },
  ])!;
  assert(lifecycle.applySourceEdit(afterSource, sourceChangeSet), "Source edit must apply");
  assertEquals(analyzeCalls - callsAfterSub, 1);
  assertEquals(activeAnchor, afterSource.indexOf("# A"));
  assertEquals(focusedAnchor, afterSource.indexOf("## B"));
  assertEquals([...collapsedOutline], [afterSource.indexOf("## B"), afterSource.indexOf("### B1")]);

  // Structural edit (uncheckAll): 1 parse total.
  const callsBeforeTask = analyzeCalls;
  const taskResult = uncheckAll(harness.document.text);
  assert(taskResult.changed && taskResult.changeSet !== undefined, "uncheckAll must emit changeSet");
  assert(lifecycle.applyLocal(taskResult.markdown, taskResult.changeSet), "structural edit must apply");
  assertEquals(analyzeCalls - callsBeforeTask, 1);
  assertEquals(renderAnalysis.sectionByAnchor(focusedAnchor!)?.text, "B");
  assertEquals(renderAnalysis.tasks[0]?.checked, false);

  // Undo: 1 parse total, no stale checked task.
  const callsBeforeUndo = analyzeCalls;
  assert(lifecycle.applyHistory(() => harness.document.undo()), "undo must apply");
  assertEquals(analyzeCalls - callsBeforeUndo, 1);
  assertEquals(renderAnalysis.tasks[0]?.checked, true);
  assertEquals(renderAnalysis.sectionByAnchor(focusedAnchor!)?.text, "B");

  // Redo: 1 parse total, no stale unchecked task.
  const callsBeforeRedo = analyzeCalls;
  assert(lifecycle.applyHistory(() => harness.document.redo()), "redo must apply");
  assertEquals(analyzeCalls - callsBeforeRedo, 1);
  assertEquals(renderAnalysis.tasks[0]?.checked, false);
  assertEquals(renderAnalysis.sectionByAnchor(focusedAnchor!)?.text, "B");

  // Remote note switch: resets generation, clears anchors, 1 fresh parse.
  const callsBeforeSwitch = analyzeCalls;
  const previousRenderAnalysis = renderAnalysis;
  await deliverBridgeContext(harness, "# Remote Switched\n- [ ] fresh\n", "note-shared-analysis-2");
  assertEquals(analyzeCalls - callsBeforeSwitch, 1);
  assert(renderAnalysis !== previousRenderAnalysis, "remote note switch must produce fresh analysis");
  assertEquals(activeAnchor, undefined);
  assertEquals(focusedAnchor, undefined);
  assertEquals(collapsedOutline.size, 0);
  assertEquals(renderAnalysis.headings.map((h) => h.text), ["Remote Switched"]);

  unsubscribe();
});

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`values are not equal: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
}
