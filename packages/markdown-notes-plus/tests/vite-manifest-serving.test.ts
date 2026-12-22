import { test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

function assertEquals<T>(actual: T, expected: T, message = "values are not equal"): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
}

function assertString(value: unknown, message: string): string {
  if (typeof value !== "string") throw new Error(`${message}: expected a string`);
  return value;
}

async function fetchManifest(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status}`);
  }
  const manifest: unknown = await response.json();
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest response was not a JSON object");
  }
  return manifest as Record<string, unknown>;
}

test("Vite dev serves the package-root extension manifest", async () => {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);

  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
    },
    optimizeDeps: {
      noDiscovery: true,
    },
  });

  try {
    await server.listen();
    const manifest = await fetchManifest(`http://127.0.0.1:${port}/ext.json`);
    assertEquals(manifest.identifier, "org.standardnotes.markdown-notes-plus");
    assertEquals(manifest.name, "Markdown Notes+");
    assertEquals(manifest.content_type, "SN|Component");
    assertEquals(manifest.area, "editor-editor");
    assertEquals(assertString(manifest.url, "manifest.url"), "http://10.0.2.2:5173/index.html");
  } finally {
    await server.close();
  }
});

for (const [key, identifier, name] of [
  ["markdown-notes-plus", "org.standardnotes.markdown-notes-plus", "Markdown Notes+"],
  ["planner-editor", "planner-editor", "Planner Editor"],
  ["journal-editor", "journal-editor", "Journal Editor"],
]) {
  test(`${key} serves distinct Web and emulator installation URLs`, async () => {
    const root = fileURLToPath(new URL(`../../${key}/`, import.meta.url));
    const server = await createServer({
      root: root + "src",
      configFile: root + "vite.config.ts",
      server: { host: "127.0.0.1", port: 0 },
      optimizeDeps: { noDiscovery: true },
    });
    try {
      await server.listen();
      const origin = server.resolvedUrls!.local[0];
      for (const [route, expected] of [
        ["standardnotes-web", process.env.E2E_EDITOR_ORIGIN ?? origin],
        ["android", "http://10.0.2.2:5173"],
      ]) {
        const manifest = await fetchManifest(new URL(`/e2e/${route}.ext.json`, origin).href);
        assertEquals(manifest.identifier, identifier);
        assertEquals(manifest.name, name);
        assertEquals(manifest.url, new URL("/index.html", expected).href);
      }
    } finally {
      await server.close();
    }
  });
}
