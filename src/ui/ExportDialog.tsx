import React, { useEffect, useRef, useState } from "react";
import { readCatalog } from "@/shared/catalogDb";
import { EXPORT_FORMATS, exportFilename, serializeLibrary, type ExportFormat, type ExportScope } from "@/shared/libraryExport";
import { downloadBackup, startExportDownload } from "./downloadExport";

export function ExportDialog({ scope, onClose }: { scope: ExportScope; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [descendants, setDescendants] = useState(scope.kind === "collection" && scope.descendants);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  async function download(format: ExportFormat | "json") {
    setBusy(true);
    setStatus("Preparing export…");
    try {
      if (format === "json") {
        setStatus(await downloadBackup());
        return;
      }
      const source = await readCatalog();
      if (!source) throw new Error("Your Stax library is unavailable.");
      const selection = scope.kind === "collection" ? { ...scope, descendants } : scope;
      const result = serializeLibrary(source.state, selection, format);
      const filename = exportFilename(format, selection, result.title);
      startExportDownload(filename, new Blob([result.text], { type: `${EXPORT_FORMATS[format].mime};charset=utf-8` }));
      setStatus(`Download requested for ${filename} (${result.cards.toLocaleString()} links).` +
        (result.skipped ? ` ${result.skipped.toLocaleString()} unsupported URLs were skipped.` : ""));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not prepare the export. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="optionsCard exportDialog" ref={dialog} aria-labelledby="export-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="optionsCardHeader"><h2 className="optionsCardTitle" id="export-title">
      {scope.kind === "collection" ? "Export collection" : scope.kind === "cards" ? (scope.ids.length === 1 ? "Export card" : "Export selected cards") : "Export library"}
    </h2></div>
    <div className="optionsRows">
      {scope.kind === "collection" && <label className="row">
        <input type="checkbox" checked={descendants} disabled={busy} onChange={event => setDescendants(event.target.checked)} /> Include subfolders
      </label>}
      {Object.entries(EXPORT_FORMATS).map(([format, details]) => <div className="optionRow" key={format}>
        <div className="optionLabel"><div className="optionName">{details.name}</div><div className="optionHelp">{details.help}</div></div>
        <button className="btn" disabled={busy} onClick={() => void download(format as ExportFormat)}>Download {details.name}</button>
      </div>)}
      {scope.kind === "library" && <div className="optionRow">
        <div className="optionLabel"><div className="optionName">Portable Stax JSON</div>
          <div className="optionHelp">Full library for restoration, including custom folder images. Screenshot previews stay in this profile.</div></div>
        <button className="btn" disabled={busy} onClick={() => void download("json")}>Download JSON backup</button>
      </div>}
      {status && <div className="optionHelp" role="status">{status}</div>}
      <div className="row"><button className="btn" disabled={busy} onClick={close}>Close</button></div>
    </div>
  </dialog>;
}
