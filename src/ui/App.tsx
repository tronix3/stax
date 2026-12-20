import React, { useEffect, useRef, useState } from "react";
import type { EntryMode } from "@/entries/_mount";
import { useStaxStore } from "@/ui/store";
import { Icon } from "@/ui/Icon";
import { Panel } from "@/ui/pages/Panel";
import { Popup } from "@/ui/pages/Popup";
import { UpdateNotice } from "@/ui/WhatsNew";
import { Options } from "@/ui/pages/Options";
import { getChrome } from "@/shared/chrome";
import { readLocalStorageBool, writeLocalStorageBool } from "@/ui/persist";
import { ExportDialog } from "@/ui/ExportDialog";
import type { ExportScope } from "@/shared/libraryExport";
import { DuplicateDialog } from "@/ui/DuplicateDialog";
import type { DuplicateScope } from "@/shared/duplicates";

export function App({ mode }: { mode: EntryMode }) {
  const { ready, isExtension, error, toast, refresh, state, request } = useStaxStore();
  const [query, setQuery] = useState("");
  const [exportScope, setExportScope] = useState<ExportScope | null>(null);
  const [duplicateScope, setDuplicateScope] = useState<DuplicateScope | null>(null);
  const openDuplicates = () => setDuplicateScope({ collectionId: null, descendants: true });
  const searchRef = useRef<HTMLInputElement>(null);
  const [collectionsCollapsed, setCollectionsCollapsed] = useState(() => readLocalStorageBool("stax:panel:collectionsCollapsed") ?? false);
  const workspace = mode === "panel" || mode === "app";
  const theme = state.settings.ui.appearanceVersion === 3 ? state.settings.ui.theme : "dark";
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const dark = theme === "dark" || (theme === "system" && systemDark);

  useEffect(() => { if (isExtension) refresh(); }, [isExtension, refresh]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && workspace) {
        e.preventDefault(); searchRef.current?.focus();
      }
      if (e.key === "Escape" && document.activeElement === searchRef.current) setQuery("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspace]);

  return (
    <div className={`staxApp staxMode-${mode}`}>
      <header className="topBar">
        <a className="brandMark" href="app.html" title="Open Stax library" target={mode === "popup" ? "_blank" : undefined}>
          <img className="brandLogo" src="./brand/stax-mark.svg" alt="" /><span className="brandText">Stax</span>
        </a>
        <span className="headerLabel">{mode === "options" ? "Settings" : "A place for your good finds"}</span>
        <div className="topActions">
          {workspace && <button className="iconBtn" onClick={() => {
            setCollectionsCollapsed(prev => { writeLocalStorageBool("stax:panel:collectionsCollapsed", !prev); return !prev; });
          }} title={collectionsCollapsed ? "Show folders" : "Hide folders"} aria-label={collectionsCollapsed ? "Show folders" : "Hide folders"} aria-pressed={collectionsCollapsed}><Icon name="sidebar" /></button>}
          {isExtension && <button className="iconBtn" title={dark ? "Switch to light theme" : "Switch to dark theme"} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} onClick={() => request({ type: "stax/update_settings", patch: { ui: { theme: dark ? "light" : "dark", appearanceVersion: 3 } } })}><Icon name={dark ? "sun" : "moon"} /></button>}
          {workspace && isExtension && <a className="iconBtn" href="options.html#bookmark-import" target="_blank" title="Import bookmarks" aria-label="Import bookmarks"><Icon name="link" /></a>}
          {workspace && isExtension && <button className="iconBtn" title="Export library" aria-label="Export library" disabled={!ready} onClick={() => setExportScope({ kind: "library" })}><Icon name="download" /></button>}
          {workspace && isExtension && <button className="iconBtn" title="Manage duplicates" aria-label="Manage duplicates" disabled={!ready} onClick={openDuplicates}><Icon name="copy" /></button>}
          {mode !== "options" && <a className="iconBtn" href="options.html" target="_blank" title="Settings" aria-label="Settings" onClick={e => { const c = getChrome(); if (c) { e.preventDefault(); c.runtime.openOptionsPage(); } }}><Icon name="settings" /></a>}
        </div>
      </header>
      {isExtension && mode !== "options" && <UpdateNotice />}
      {workspace && <div className="searchWrap" role="search"><Icon name="search" /><input ref={searchRef} className="searchInput" type="search" aria-label="Search folders and cards" placeholder="Search folders and cards" value={query} onChange={e => setQuery(e.target.value)} /><kbd className="kbd">Ctrl K</kbd></div>}
      {!isExtension && <div className="previewNotice">Preview mode · Load the extension to save and organize your tabs.</div>}
      {error && <div className="notice noticeError" role="alert">{error}<button className="btn" onClick={refresh}>Try again</button></div>}
      {!ready && isExtension ? <div className="loadingState" role="status" aria-label="Loading collections"><div /><div /><div /></div> : <>
        {workspace && <Panel query={query} collectionsCollapsed={collectionsCollapsed} onExport={setExportScope} onDuplicates={setDuplicateScope} />}
        {mode === "popup" && <Popup />}
        {mode === "options" && <Options onDuplicates={openDuplicates} />}
      </>}
      {exportScope && <ExportDialog scope={exportScope} onClose={() => setExportScope(null)} />}
      {duplicateScope && <DuplicateDialog initial={duplicateScope} onClose={() => setDuplicateScope(null)} />}
      {toast && <div className="toast" role="status" aria-live="polite"><Icon name="check" /><span>{toast}</span></div>}
    </div>
  );
}
