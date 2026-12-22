import { hostManifestPlugin } from "../../scripts/host-editor.ts";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";
import { PLANNER_EDITOR_CSP_POLICY } from "./src/security/csp";

const cspPlugin: Plugin = {
  name: "planner-editor-csp",
  transformIndexHtml(html: string, context: { filename?: string }) {
    const filename = context.filename ?? "";
    if (!filename.endsWith("/index.html") && filename !== "index.html") {
      return html;
    }
    const meta = `<meta http-equiv="Content-Security-Policy" content="${PLANNER_EDITOR_CSP_POLICY}">`;
    return html.replace("<head>", `<head>\n    ${meta}`);
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = request.url?.split("?")[0];
      if (pathname === "/" || pathname === "/index.html") {
        response.setHeader(
          "Content-Security-Policy",
          PLANNER_EDITOR_CSP_POLICY,
        );
      }
      next();
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = request.url?.split("?")[0];
      if (pathname === "/" || pathname === "/index.html") {
        response.setHeader(
          "Content-Security-Policy",
          PLANNER_EDITOR_CSP_POLICY,
        );
      }
      next();
    });
  },
};

export default defineConfig({
  root: "src",
  base: "./",
  plugins: [react(), cspPlugin, hostManifestPlugin("planner-editor")],
  server: {
    cors: true,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Private-Network": "true",
    },
  },
  preview: {
    cors: true,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Private-Network": "true",
    },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(__dirname, "src/index.html"),
        ...(process.env.PLANNER_TEST_HOST === "1"
          ? { testHost: resolve(__dirname, "src/test-host.html") }
          : {}),
      },
    },
  },
});
