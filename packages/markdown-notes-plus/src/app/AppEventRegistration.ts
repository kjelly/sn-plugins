import type { DocumentState, DocumentTransition } from "../document/CanonicalDocument.ts";
import type { AppDocumentLifecycle } from "./AppDocumentLifecycle.ts";

/**
 * Registration points for everything App wires to the outside world: global
 * shortcuts, host save events and document subscriptions. Each function
 * returns exactly one disposer, so an unmount/remount pair never leaves a
 * second live listener behind.
 */

type KeyListenerTarget = {
  addEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void;
};

export type GlobalShortcutHandlers = {
  togglePalette: () => void;
  toggleSidebar: () => void;
};

/** Ctrl/Cmd+P toggles the palette; Ctrl/Cmd+\ toggles the sidebar. */
export function registerGlobalShortcuts(target: KeyListenerTarget, handlers: GlobalShortcutHandlers): () => void {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key === "p" || event.key === "P") {
      event.preventDefault();
      handlers.togglePalette();
    } else if (event.key === "\\") {
      event.preventDefault();
      handlers.toggleSidebar();
    }
  };
  target.addEventListener("keydown", handleKeyDown);
  return () => target.removeEventListener("keydown", handleKeyDown);
}

type SaveEventTarget = {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
};

export type BridgeSaveEventHost = {
  window: SaveEventTarget;
  document: SaveEventTarget & { visibilityState: string };
};

export type BridgeSaveTarget = {
  flush: () => unknown;
  dispose: () => unknown;
};

/**
 * Flushes pending saves on lifecycle events and disposes the bridge once the
 * App is really gone. A cleanup that is immediately followed by a new
 * registration (remount, StrictMode) must not dispose the bridge, so disposal
 * is deferred one microtask and skipped when a newer registration exists.
 */
export class BridgeSaveRegistrar {
  private generation = 0;

  // queueMicrotask must be called detached from the registrar; a bare method reference throws "Illegal invocation" in browsers.
  constructor(private readonly defer: (task: () => void) => void = (task) => queueMicrotask(task)) {}

  register(bridge: BridgeSaveTarget, host: BridgeSaveEventHost): () => void {
    const generation = ++this.generation;
    const flush = () => { bridge.flush(); };
    const flushWhenHidden = () => { if (host.document.visibilityState === "hidden") bridge.flush(); };
    const dispose = () => { bridge.dispose(); };
    host.window.addEventListener("beforeunload", flush);
    host.window.addEventListener("blur", flush);
    host.window.addEventListener("pagehide", dispose);
    host.document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      host.window.removeEventListener("beforeunload", flush);
      host.window.removeEventListener("blur", flush);
      host.window.removeEventListener("pagehide", dispose);
      host.document.removeEventListener("visibilitychange", flushWhenHidden);
      bridge.flush();
      this.defer(() => {
        if (this.generation !== generation) return;
        bridge.dispose();
      });
    };
  }
}

export type AppDocumentSubscriptionSource = {
  appLifecycle: Pick<AppDocumentLifecycle, "subscribeFallback">;
  canonical: { subscribe(listener: (next: DocumentState, transition?: DocumentTransition) => void): () => void };
  subscribeHostChange(listener: () => void): () => void;
  subscribeWritingHistoryReset(listener: () => void): () => void;
};

export type AppDocumentSubscriptionHandlers = {
  onFallback: (fallback: string | undefined) => void;
  onHostChange: () => void;
  onWritingHistoryReset: () => void;
  onCanonical: (next: DocumentState, transition?: DocumentTransition) => void;
  /** Installs the theme bridge and returns its uninstaller. */
  installTheme: (onChange: () => void) => () => void;
  onThemeChange: () => void;
};

/** Subscribes App to document, host and theme changes; the disposer releases all of them. */
export function subscribeAppDocument(
  source: AppDocumentSubscriptionSource,
  handlers: AppDocumentSubscriptionHandlers,
): () => void {
  const unsubscribeFallback = source.appLifecycle.subscribeFallback(handlers.onFallback);
  const unsubscribeHost = source.subscribeHostChange(handlers.onHostChange);
  const unsubscribeWritingHistory = source.subscribeWritingHistoryReset(handlers.onWritingHistoryReset);
  const unsubscribeCanonical = source.canonical.subscribe(handlers.onCanonical);
  const uninstallTheme = handlers.installTheme(handlers.onThemeChange);
  return () => {
    uninstallTheme();
    unsubscribeCanonical();
    unsubscribeHost();
    unsubscribeWritingHistory();
    unsubscribeFallback();
  };
}
