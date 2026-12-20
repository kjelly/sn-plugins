import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// Runs the real BridgeSaveRegistrar with its default scheduler in a browser:
// native queueMicrotask throws "Illegal invocation" when called with another receiver,
// which injected test schedulers cannot reveal.
test("BridgeSaveRegistrar default scheduler flushes then disposes on cleanup", async ({ page }) => {
  const bundle = await build({
    entryPoints: ["src/app/AppEventRegistration.ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "AppEventRegistration",
    platform: "browser",
  });
  await page.goto("about:blank");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const result = await page.evaluate(async () => {
    const { BridgeSaveRegistrar } = (window as unknown as {
      AppEventRegistration: typeof import("../../../src/app/AppEventRegistration.ts");
    }).AppEventRegistration;
    const calls: string[] = [];
    const bridge = { flush: () => calls.push("flush"), dispose: () => calls.push("dispose") };
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener("error", onError);

    const registrar = new BridgeSaveRegistrar();
    const cleanup = registrar.register(bridge, { window, document });
    let thrown = "";
    try { cleanup(); } catch (error) { thrown = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A re-registration right after cleanup (StrictMode / remount) must not dispose.
    const remountCalls: string[] = [];
    const remountBridge = { flush: () => remountCalls.push("flush"), dispose: () => remountCalls.push("dispose") };
    const first = registrar.register(remountBridge, { window, document });
    first();
    const second = registrar.register(remountBridge, { window, document });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeUnmount = [...remountCalls];
    second();
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener("error", onError);
    return { calls, thrown, errors, beforeUnmount, remountCalls };
  });

  expect(result.thrown).toBe("");
  expect(result.errors).toEqual([]);
  expect(result.calls).toEqual(["flush", "dispose"]);
  expect(result.beforeUnmount).toEqual(["flush"]);
  expect(result.remountCalls).toEqual(["flush", "flush", "dispose"]);
});
