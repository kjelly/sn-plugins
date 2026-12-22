import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "./style.css";
import { App } from "./ui/App.tsx";

const container = document.getElementById("root");
if (container) {
  // Standard Notes registers the component once, as soon as the iframe loads.
  // Mount the bridge before the module returns and that load event can fire.
  const root = createRoot(container);
  flushSync(() => root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ));
}
