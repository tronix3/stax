import React, { useEffect, useMemo, useState } from "react";
import type { EntryMode } from "@/entries/_mount";
import { useStaxStore } from "@/ui/store";
import { Panel } from "@/ui/pages/Panel";
import { Popup } from "@/ui/pages/Popup";
import { Options } from "@/ui/pages/Options";
import { getChrome } from "@/shared/chrome";
import { readLocalStorageBool, writeLocalStorageBool } from "@/ui/persist";

export function App({ mode }: { mode: EntryMode }) {
  const { ready, isExtension, error, toast, refresh } = useStaxStore();
  const [query, setQuery] = useState("");
  const collectionsCollapsedKey = "stax:panel:collectionsCollapsed";
  const [collectionsCollapsed, setCollectionsCollapsed] = useState(() => readLocalStorageBool(collectionsCollapsedKey) ?? false);

  useEffect(() => {
    if (isExtension) refresh();
  }, [isExtension, refresh]);

  const notice = useMemo(() => {
    if (isExtension) return null;
    return (
      <div className="notice">
        You’re viewing Stax outside an extension context. Build and load the extension, then open the side panel.
      </div>
    );
  }, [isExtension]);

  const chromeApi = getChrome();

  return (
    <div className={`staxApp staxMode-${mode}`}>
      <div className="topBar">
        <div className="brandMark" title="Stax">
          <img className="brandLogo" src="/brand/stax-mark.svg" alt="" />
          <div className="brandText">Stax</div>
        </div>
        {(mode === "panel" || mode === "app") && (
          <>
            <input
              className="searchInput"
              placeholder="Search collections, cards…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="btn"
              style={{ padding: "8px 9px" }}
              onClick={() => {
                setCollectionsCollapsed((prev) => {
                  const next = !prev;
                  writeLocalStorageBool(collectionsCollapsedKey, next);
                  return next;
                });
              }}
              title={collectionsCollapsed ? "Show collections" : "Hide collections"}
              aria-pressed={collectionsCollapsed}
              aria-label={collectionsCollapsed ? "Show collections" : "Hide collections"}
            >
              📁
            </button>
          </>
        )}
        <div className="topActions">
          {mode !== "options" && chromeApi && (
            <button className="btn" onClick={() => chromeApi.runtime.openOptionsPage()}>
              Options
            </button>
          )}
        </div>
      </div>

      <div style={{ padding: 12, display: mode === "options" ? "block" : "none" }}>{notice}</div>
      {!isExtension && mode !== "options" && <div style={{ padding: 12 }}>{notice}</div>}
      {error && <div style={{ padding: 12 }} className="notice">{error}</div>}
      {!ready && isExtension && <div style={{ padding: 12 }} className="muted">Loading…</div>}

      {mode === "panel" && <Panel query={query} collectionsCollapsed={collectionsCollapsed} />}
      {mode === "app" && <Panel query={query} appMode collectionsCollapsed={collectionsCollapsed} />}
      {mode === "popup" && <Popup />}
      {mode === "options" && <Options />}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
