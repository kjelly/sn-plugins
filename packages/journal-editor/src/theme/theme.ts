export function installThemeBridge(onChange: () => void): () => void {
  const listener = () => {
    onChange();
  };

  globalThis.addEventListener("sn-theme-change", listener);

  const mql = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
  mql?.addEventListener("change", listener);

  const messageListener = (event: MessageEvent) => {
    try {
      const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      if (data?.action === "themes" || data?.action === "themes-activated" || data?.action === "component-registered") {
        listener();
      }
    } catch {
      // ignore malformed messages
    }
  };
  globalThis.addEventListener("message", messageListener);

  let observer: MutationObserver | undefined;
  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => listener());
    if (document.head) {
      observer.observe(document.head, { childList: true, subtree: true });
    }
    if (document.documentElement) {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-mode"] });
    }
    if (document.body) {
      observer.observe(document.body, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-mode"] });
    }
  }

  return () => {
    globalThis.removeEventListener("sn-theme-change", listener);
    mql?.removeEventListener("change", listener);
    globalThis.removeEventListener("message", messageListener);
    observer?.disconnect();
  };
}
