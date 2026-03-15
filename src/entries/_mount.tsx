import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/ui/App";
import "@fontsource/ubuntu-mono/400.css";
import "@fontsource/ubuntu-mono/700.css";
import "@/ui/styles.css";

export type EntryMode = "panel" | "popup" | "options" | "app";

export function mount(mode: EntryMode) {
  const element = document.getElementById("root");
  if (!element) throw new Error("Missing #root");
  createRoot(element).render(
    <React.StrictMode>
      <App mode={mode} />
    </React.StrictMode>
  );
}
