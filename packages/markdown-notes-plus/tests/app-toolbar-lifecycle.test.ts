import { expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  BridgeSaveRegistrar,
  registerGlobalShortcuts,
  subscribeAppDocument,
} from "../src/app/AppEventRegistration.ts";
import { AppDocumentLifecycle } from "../src/app/AppDocumentLifecycle.ts";
import { modeAfterRequest, type AppMode } from "../src/app/AppModeTransition.ts";
import { EditorNavigationControls, EditorToolbarLead, type EditorToolbarLeadProps } from "../src/app/EditorToolbar.tsx";
import { CanonicalDocument } from "../src/document/CanonicalDocument.ts";
import type { WritingCapabilityProof } from "../src/editor/WritingEditorLifecycle.ts";

function leadProps(overrides: Partial<EditorToolbarLeadProps> = {}): EditorToolbarLeadProps {
  return {
    sidebarOpen: true,
    onToggleSidebar: () => undefined,
    mode: "writing",
    onModeChange: () => undefined,
    historyDisabled: false,
    onUndo: () => undefined,
    onRedo: () => undefined,
    mindmapSuitable: true,
    kanbanSuitable: true,
    flashcardSuitable: true,
    ...overrides,
  };
}

function buttonLabels(markup: string): string[] {
  return [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((match) => match[1].replace(/<[^>]+>/g, ""));
}

/** Calls function components and collects every host `button`, keyed by its text. */
function collectButtons(node: ReactNode, found: Map<string, { onClick?: () => void; disabled?: boolean }> = new Map()) {
  if (Array.isArray(node)) {
    for (const child of node) collectButtons(child, found);
    return found;
  }
  if (!isValidElement(node)) return found;
  const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void; disabled?: boolean }>;
  if (typeof element.type === "function") {
    return collectButtons((element.type as (props: unknown) => ReactNode)(element.props), found);
  }
  if (element.type === "button") {
    const text = [element.props.children].flat(Infinity).filter((child) => typeof child === "string").join("");
    if (text) found.set(text, element.props);
  }
  return collectButtons(element.props.children, found);
}

test("shared toolbar lead exposes the same controls for every mode", () => {
  const modes: AppMode[] = ["writing", "source", "mindmap", "kanban", "flashcards"];
  for (const mode of modes) {
    const markup = renderToStaticMarkup(createElement(EditorToolbarLead, leadProps({ mode, showHistory: mode !== "flashcards" })));
    expect(buttonLabels(markup)).toContain("Sidebar");
    expect(markup).toContain(`class="active">${mode[0].toUpperCase()}${mode.slice(1)}</button>`);
  }
});

test("Flashcards hides history controls while the other modes keep them", () => {
  const withHistory = buttonLabels(renderToStaticMarkup(createElement(EditorToolbarLead, leadProps())));
  expect(withHistory).toContain("Undo");
  expect(withHistory).toContain("Redo");
  const flashcards = buttonLabels(renderToStaticMarkup(createElement(EditorToolbarLead, leadProps({ mode: "flashcards", showHistory: false }))));
  expect(flashcards).not.toContain("Undo");
  expect(flashcards).not.toContain("Redo");
  expect(flashcards).toContain("Flashcards");
});

test("locked document disables history buttons without hiding them", () => {
  const buttons = collectButtons(createElement(EditorToolbarLead, leadProps({ historyDisabled: true })));
  expect(buttons.get("Undo")?.disabled).toBe(true);
  expect(buttons.get("Redo")?.disabled).toBe(true);
  expect(buttons.get("Source")?.disabled).toBeFalsy();
});

test("toolbar only offers modes that suit the note and routes clicks to the mode handler", () => {
  const requested: AppMode[] = [];
  const unsuitable = collectButtons(createElement(EditorNavigationControls, {
    mode: "writing", onModeChange: (mode) => requested.push(mode), historyDisabled: false,
    onUndo: () => undefined, onRedo: () => undefined, mindmapSuitable: false, kanbanSuitable: false, flashcardSuitable: false,
  }));
  expect([...unsuitable.keys()].filter((label) => !["Undo", "Redo"].includes(label))).toEqual(["Writing", "Source"]);
  unsuitable.get("Source")?.onClick?.();
  expect(requested).toEqual(["source"]);
});

test("mode requests with a Source fallback always resolve to Source", () => {
  for (const mode of ["writing", "split", "mindmap", "kanban", "flashcards"] as const) {
    expect(modeAfterRequest(mode, true)).toBe("source");
    expect(modeAfterRequest(mode, false)).toBe(mode);
  }
});

type KeyListener = (event: KeyboardEvent) => void;
function fakeKeyTarget() {
  const listeners = new Set<KeyListener>();
  return {
    listeners,
    addEventListener: (_type: "keydown", listener: KeyListener) => { listeners.add(listener); },
    removeEventListener: (_type: "keydown", listener: KeyListener) => { listeners.delete(listener); },
    press(init: { key: string; ctrlKey?: boolean; metaKey?: boolean }) {
      let prevented = 0;
      const event = { ctrlKey: false, metaKey: false, ...init, preventDefault: () => { prevented += 1; } } as unknown as KeyboardEvent;
      for (const listener of [...listeners]) listener(event);
      return prevented;
    },
  };
}

test("global shortcuts fire once per press, even after a remount", () => {
  const target = fakeKeyTarget();
  const calls: string[] = [];
  const handlers = { togglePalette: () => calls.push("palette"), toggleSidebar: () => calls.push("sidebar") };

  const disposeFirst = registerGlobalShortcuts(target, handlers);
  disposeFirst();
  const disposeSecond = registerGlobalShortcuts(target, handlers);
  expect(target.listeners.size).toBe(1);

  expect(target.press({ key: "p", ctrlKey: true })).toBe(1);
  expect(target.press({ key: "P", metaKey: true })).toBe(1);
  expect(target.press({ key: "\\", ctrlKey: true })).toBe(1);
  expect(calls).toEqual(["palette", "palette", "sidebar"]);

  expect(target.press({ key: "p" })).toBe(0);
  expect(target.press({ key: "\\" })).toBe(0);
  expect(calls).toHaveLength(3);

  disposeSecond();
  expect(target.listeners.size).toBe(0);
  target.press({ key: "p", ctrlKey: true });
  expect(calls).toHaveLength(3);
});

function fakeSaveHost() {
  const make = () => {
    const listeners = new Map<string, Set<() => void>>();
    return {
      listeners,
      addEventListener(type: string, listener: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
      },
      removeEventListener(type: string, listener: () => void) { listeners.get(type)?.delete(listener); },
      emit(type: string) { for (const listener of [...(listeners.get(type) ?? [])]) listener(); },
      count() { return [...listeners.values()].reduce((total, set) => total + set.size, 0); },
    };
  };
  return { window: make(), document: Object.assign(make(), { visibilityState: "visible" }) };
}

function fakeBridge() {
  const calls: string[] = [];
  return { calls, flush: () => calls.push("flush"), dispose: () => calls.push("dispose") };
}

test("save events flush and dispose through exactly one registration", () => {
  const host = fakeSaveHost();
  const bridge = fakeBridge();
  const deferred: Array<() => void> = [];
  const registrar = new BridgeSaveRegistrar((task) => deferred.push(task));
  const unregister = registrar.register(bridge, host);

  host.window.emit("blur");
  host.window.emit("beforeunload");
  host.document.emit("visibilitychange");
  expect(bridge.calls).toEqual(["flush", "flush"]);
  host.document.visibilityState = "hidden";
  host.document.emit("visibilitychange");
  host.window.emit("pagehide");
  expect(bridge.calls).toEqual(["flush", "flush", "flush", "dispose"]);

  unregister();
  expect(host.window.count() + host.document.count()).toBe(0);
});

test("remounting the App does not dispose the bridge or duplicate save listeners", () => {
  const host = fakeSaveHost();
  const bridge = fakeBridge();
  const deferred: Array<() => void> = [];
  const registrar = new BridgeSaveRegistrar((task) => deferred.push(task));

  registrar.register(bridge, host)();
  const unregisterSecond = registrar.register(bridge, host);
  for (const task of deferred.splice(0)) task();
  expect(bridge.calls).toEqual(["flush"]);
  expect(host.window.count() + host.document.count()).toBe(4);

  bridge.calls.length = 0;
  host.window.emit("blur");
  expect(bridge.calls).toEqual(["flush"]);

  unregisterSecond();
  for (const task of deferred.splice(0)) task();
  expect(bridge.calls).toEqual(["flush", "flush", "dispose"]);
  expect(host.window.count() + host.document.count()).toBe(0);
});

function subscriptionHarness(document: CanonicalDocument) {
  const appLifecycle = new AppDocumentLifecycle(document);
  const events: string[] = [];
  const hostListeners = new Set<() => void>();
  const historyListeners = new Set<() => void>();
  let themeInstalls = 0;
  let themeUninstalls = 0;
  const source = {
    appLifecycle,
    canonical: document,
    subscribeHostChange: (listener: () => void) => { hostListeners.add(listener); return () => hostListeners.delete(listener); },
    subscribeWritingHistoryReset: (listener: () => void) => { historyListeners.add(listener); return () => historyListeners.delete(listener); },
  };
  const subscribe = () => subscribeAppDocument(source, {
    onFallback: (fallback) => events.push(`fallback:${fallback ?? "none"}`),
    onHostChange: () => events.push("host"),
    onWritingHistoryReset: () => events.push("history"),
    onCanonical: (next) => events.push(`canonical:${next.text}`),
    installTheme: () => { themeInstalls += 1; return () => { themeUninstalls += 1; }; },
    onThemeChange: () => events.push("theme"),
  });
  return {
    appLifecycle, events, hostListeners, historyListeners, subscribe,
    get themeInstalls() { return themeInstalls; },
    get themeUninstalls() { return themeUninstalls; },
  };
}

test("document subscriptions release every listener and do not double fire after remount", () => {
  const document = new CanonicalDocument();
  document.initialize("base");
  const harness = subscriptionHarness(document);

  const first = harness.subscribe();
  first();
  expect(harness.hostListeners.size + harness.historyListeners.size).toBe(0);
  expect(harness.themeUninstalls).toBe(1);
  harness.events.length = 0;

  const second = harness.subscribe();
  expect(harness.events).toEqual(["fallback:none", "canonical:base"]);
  harness.events.length = 0;
  document.applyLocal("edit");
  expect(harness.events).toEqual(["canonical:edit"]);
  for (const listener of harness.hostListeners) listener();
  for (const listener of harness.historyListeners) listener();
  expect(harness.events).toEqual(["canonical:edit", "host", "history"]);

  second();
  harness.events.length = 0;
  document.applyLocal("after dispose");
  harness.appLifecycle.preserveWritingFallback("rejected");
  expect(harness.events).toEqual([]);
  expect(harness.themeInstalls).toBe(2);
  expect(harness.themeUninstalls).toBe(2);
});

function writingProof(document: CanonicalDocument, lifecycle: AppDocumentLifecycle): WritingCapabilityProof {
  return {
    documentInstanceId: document.token.instanceId,
    documentRevision: document.token.revision,
    documentGeneration: document.snapshot().resetGeneration,
    editorGeneration: lifecycle.writingEditorEpoch,
  };
}

test("a Writing callback from before a mode switch edit is rejected", () => {
  const document = new CanonicalDocument();
  document.initialize("base\n");
  const lifecycle = new AppDocumentLifecycle(document);
  const oldProof = writingProof(document, lifecycle);

  // The user switches to Source and edits; the mounted Writing projection is retired.
  expect(lifecycle.applySourceEdit("base\nsource\n")).toBe(true);
  expect(lifecycle.writingEditorEpoch).toBeGreaterThan(oldProof.editorGeneration);

  expect(lifecycle.applyWritingLocalIfCurrent(oldProof, oldProof.editorGeneration, "base\nstale writing\n")).toBe(false);
  expect(document.text).toBe("base\nsource\n");

  const freshProof = writingProof(document, lifecycle);
  expect(lifecycle.applyWritingLocalIfCurrent(freshProof, freshProof.editorGeneration, "base\nsource\nwriting\n")).toBe(true);
  expect(document.text).toBe("base\nsource\nwriting\n");
});

test("history retires the old Writing callback and is blocked while Source fallback is pending", () => {
  const document = new CanonicalDocument();
  document.initialize("base\n");
  const lifecycle = new AppDocumentLifecycle(document);
  expect(lifecycle.applyLocal("base\nedit\n")).toBe(true);
  const oldProof = writingProof(document, lifecycle);

  expect(lifecycle.applyHistory(() => document.undo())).toBe(true);
  expect(document.text).toBe("base\n");
  expect(lifecycle.applyWritingLocalIfCurrent(oldProof, oldProof.editorGeneration, "base\nedit\nstale\n")).toBe(false);

  lifecycle.preserveWritingFallback("rejected writing text");
  let ran = false;
  expect(lifecycle.applyHistory(() => { ran = true; return document.redo(); })).toBe(false);
  expect(ran).toBe(false);
  expect(document.text).toBe("base\n");
  expect(lifecycle.sourceValue(document.text)).toBe("rejected writing text");
  const proof = writingProof(document, lifecycle);
  expect(lifecycle.applyWritingLocalIfCurrent(proof, proof.editorGeneration, "base\nwriting\n")).toBe(false);
});

test("Source fallback is discarded only by an explicit Source edit and then history works again", () => {
  const document = new CanonicalDocument();
  document.initialize("base\n");
  const lifecycle = new AppDocumentLifecycle(document);
  lifecycle.preserveWritingFallback("rejected\n");
  expect(lifecycle.hasFallback).toBe(true);

  expect(lifecycle.applySourceEdit("base\nfrom source\n")).toBe(true);
  expect(lifecycle.hasFallback).toBe(false);
  expect(lifecycle.applyHistory(() => document.undo())).toBe(true);
  expect(document.text).toBe("base\n");
});
