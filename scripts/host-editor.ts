// Shared by the Web and Android host suites. Only known packages can become
// a working directory, a manifest identifier or a native selector.
export const editors = {
  "markdown-notes-plus": { identifier: "org.standardnotes.markdown-notes-plus", name: "Markdown Notes+" },
  "journal-editor": { identifier: "journal-editor", name: "Journal Editor" },
  "planner-editor": { identifier: "planner-editor", name: "Planner Editor" },
} as const;

export function hostEditor(key = process.env.E2E_EDITOR ?? "markdown-notes-plus") {
  if (key !== "markdown-notes-plus" && key !== "journal-editor" && key !== "planner-editor") {
    throw new Error(`Unsupported E2E_EDITOR: ${key}`);
  }
  return { key, ...editors[key] };
}

/**
 * Standard Notes downloads a plugin manifest before it creates the editor
 * iframe.  The Android manifest deliberately targets the emulator gateway,
 * so Web E2E needs its own manifest whose editor URL matches the Vite server
 * that Playwright has started.
 *
 * This route exists only on development/preview servers. It is not emitted as
 * part of the release artifact and does not change public/ext.json.
 */
export function hostManifestPlugin(key: keyof typeof editors) {
  type Middlewares = {
    use: (handler: (request: { url?: string; headers: { host?: string } }, response: {
      setHeader: (name: string, value: string) => void;
      end: (body: string) => void;
    }, next: () => void) => void) => void;
  };
  const installRoute = ({ middlewares }: { middlewares: Middlewares }) => {
    middlewares.use((request, response, next) => {
      const path = request.url?.split("?")[0];
      const android = path === "/e2e/android.ext.json";
      if (!android && path !== "/e2e/standardnotes-web.ext.json") {
        next();
        return;
      }

      const editorOrigin = android ? "http://10.0.2.2:5173" : process.env.E2E_EDITOR_ORIGIN ?? `http://${request.headers.host ?? "127.0.0.1:5173"}`;
      const editorUrl = new URL("/index.html", editorOrigin).toString();
      const manifest = {
        ...editors[key],
        content_type: "SN|Component",
        area: "editor-editor",
        version: "0.1.0-e2e",
        url: editorUrl,
        file_type: "md",
        note_type: "markdown",
        interchangeable: true,
        showInGallery: false,
      };

      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify(manifest));
    });
  };

  return {
    name: "standardnotes-web-e2e-manifest",
    configureServer: installRoute,
    configurePreviewServer: installRoute,
  };
}
