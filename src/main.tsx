/**
 * Browser entry point for the ORCA / Tarang React single-page frontend.
 * Mounts the root App component into #root and loads Tailwind CSS styles.
 */

import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

/**
 * Mounts the top-level React application into the DOM root container.
 */
function mountApp(): void {
  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("Missing #root mount element in index.html");
  }
  createRoot(rootElement).render(<App />);
}

mountApp();
