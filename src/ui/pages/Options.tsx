import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStaxStore } from "@/ui/store";
import { getChrome } from "@/shared/chrome";
import { Icon } from "@/ui/Icon";
import { NOTES_VERSION } from "@/shared/release";
import { WhatsNew } from "@/ui/WhatsNew";
import { BookmarkImport } from "./BookmarkImport";
import type { RecoveryInfo } from "@/shared/messages";
import { MAX_RESTORE_FILE_BYTES } from "@/shared/libraryValidation";
import type { CatalogNotice } from "@/shared/catalogChanges";
import { stageRestoreFile } from "@/shared/portableBackup";
import { ExportDialog } from "@/ui/ExportDialog";
import { downloadBackup, LAST_BACKUP_KEY } from "@/ui/downloadExport";
import { readLocalStorageNumber } from "@/ui/persist";

export function Options({ onDuplicates }: { onDuplicates: () => void }) {
  const { state, request, isExtension } = useStaxStore();
  const chromeApi = getChrome();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryInfo | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [lastBackup, setLastBackup] = useState(() => readLocalStorageNumber(LAST_BACKUP_KEY));

  useEffect(() => {
    const updateBackup = (event: StorageEvent) => {
      if (event.key === LAST_BACKUP_KEY || event.key === null) setLastBackup(readLocalStorageNumber(LAST_BACKUP_KEY));
    };
    window.addEventListener("storage", updateBackup);
    return () => window.removeEventListener("storage", updateBackup);
  }, []);

  useEffect(() => {
    if (!chromeApi) return;
    let generation = 0;
    const refreshRecovery = async () => {
      const version = ++generation;
      const result = await request({ type: "stax/get_recovery" });
      if (version !== generation) return;
      setRecovery(result.ok && "value" in result ? result.value as RecoveryInfo | null : null);
      setRecoveryError(result.ok ? null : result.error);
    };
    const onChange = (message: CatalogNotice, sender: chrome.runtime.MessageSender) => {
      if (sender.id === chromeApi.runtime.id && message?.type === "stax/catalog_committed" && !message.changes) {
        void refreshRecovery();
      }
    };
    chromeApi.runtime.onMessage.addListener(onChange);
    void refreshRecovery();
    return () => {
      generation++;
      chromeApi.runtime.onMessage.removeListener(onChange);
    };
  }, [chromeApi, request]);

  useEffect(() => {
    const hash = window.location.hash;
    if (hash !== "#bookmark-import" && hash !== "#whats-new") return;
    const frame = window.requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const capture = state.settings.capture;
  const captureMode = capture.enabled && capture.prefer === "screenshot" ? "screenshot" : "favicon";

  const canUse = useMemo(() => isExtension && !!chromeApi, [isExtension, chromeApi]);

  async function exportBackup(recoveryId?: string) {
    setExporting(true);
    setStatus("Preparing JSON backup…");
    try {
      setStatus(await downloadBackup(recoveryId));
      setLastBackup(readLocalStorageNumber(LAST_BACKUP_KEY));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not export the backup.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="optionsPage">
      <div className="optionsShell">
        <div className="optionsHeader">
          <div>
            <div className="eyebrow">YOUR SPACE, YOUR WAY</div>
            <h1 className="optionsTitle">Settings</h1>
            <div className="optionsSubtitle">Choose how Stax looks, saves, and keeps your links organized.</div>
          </div>
        </div>

        <div className="privacyNote"><span className="statusDot" />Your library lives on this device. No account needed.</div>
        {!canUse && (
          <div className="notice" style={{ marginBottom: 14 }}>
            Options are available when Stax is running as an installed browser extension.
          </div>
        )}

        <div className="optionsLayout"><nav className="optionsNav" aria-label="Settings sections"><a href="#appearance"><Icon name="sun" />Appearance</a><a href="#saving"><Icon name="plus" />Saving</a><a href="#shortcuts"><Icon name="sidebar" />Shortcuts</a><a href="#bookmark-import"><Icon name="folder" />Bookmarks</a><a href="#data"><Icon name="layers" />Data</a><a href="#whats-new"><Icon name="open" />What’s new</a><a href="#about"><Icon name="layers" />About</a></nav>
        <div className="optionsGrid">
          <section className="optionsCard" id="appearance">
            <div className="optionsCardHeader"><h2 className="optionsCardTitle">Appearance</h2><div className="optionsCardDesc">Charcoal surfaces, mint accents. Make yourself at home.</div></div>
            <div className="optionsRows">
              <div className="choiceGrid" role="group" aria-label="Theme">
                {(["light", "dark", "system"] as const).map(theme => <button key={theme} className="themeChoice" disabled={!canUse} aria-pressed={(state.settings.ui.appearanceVersion === 3 ? state.settings.ui.theme : "dark") === theme} onClick={() => request({ type: "stax/update_settings", patch: { ui: { theme, appearanceVersion: 3 } } })}><span className={`themePreview themePreview-${theme}`} aria-hidden="true" /><span>{theme === "light" ? "Light" : theme === "dark" ? "Charcoal & mint" : "System"}</span></button>)}
              </div>
              <div className="optionRow"><div className="optionLabel"><div className="optionName">Card layout</div><div className="optionHelp">Choose a grid or a simple list of saved pages.</div></div><div className="row" role="group" aria-label="Card layout">{(["grid", "list"] as const).map(viewMode => <button key={viewMode} className={"btn" + (state.settings.ui.viewMode === viewMode ? " btnPrimary" : "")} aria-pressed={state.settings.ui.viewMode === viewMode} disabled={!canUse} onClick={() => request({ type: "stax/update_settings", patch: { ui: { viewMode } } })}><Icon name={viewMode} />{viewMode === "grid" ? "Grid" : "List"}</button>)}</div></div>
            </div>
          </section>
          <section className="optionsCard" id="saving">
            <div className="optionsCardHeader">
              <h2 className="optionsCardTitle">Saving</h2>
              <div className="optionsCardDesc">Set a default folder and choose how your saved pages appear.</div>
            </div>

            <div className="optionsRows">
              <div className="optionRow"><div className="optionLabel"><div className="optionName">Default folder</div><div className="optionHelp">Used by the popup and the save keyboard shortcut.</div></div><select className="field" aria-label="Default folder" disabled={!canUse} value={state.settings.ui.defaultCollectionId ?? ""} onChange={e => request({ type: "stax/update_settings", patch: { ui: { defaultCollectionId: e.target.value || null } } })}><option value="">Last used folder</option>{Object.values(state.collectionsById).map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></div>
              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Preview style</div>
                  <div className="optionHelp">Favicon is fast and minimal. Screenshot uses more storage.</div>
                </div>
                <select
                  className="field"
                  aria-label="Preview style"
                  value={captureMode}
                  onChange={(e) => {
                    const nextMode = e.target.value === "screenshot" ? "screenshot" : "favicon";
                    request({
                      type: "stax/update_settings",
                      patch: {
                        capture:
                          nextMode === "screenshot"
                            ? { enabled: true, prefer: "screenshot" }
                            : { enabled: false, prefer: "favicon" }
                      }
                    });
                  }}
                  disabled={!canUse}
                >
                  <option value="favicon">Favicon</option>
                  <option value="screenshot">Screenshot</option>
                </select>
              </div>

              {captureMode === "screenshot" && (
                <>
                  <div><div className="optionName" style={{ marginBottom: 8 }}>Quality presets</div><div className="presetGrid" role="group" aria-label="Screenshot quality presets">{([{ name: "Compact", width: 480, quality: .6 }, { name: "Balanced", width: 640, quality: .75 }, { name: "Sharp", width: 1280, quality: .9 }]).map(p => <button className="btn" key={p.name} disabled={!canUse} aria-pressed={capture.maxWidth === p.width && capture.quality === p.quality} onClick={() => request({ type: "stax/update_settings", patch: { capture: { maxWidth: p.width, quality: p.quality } } })}>{p.name} · {p.width}px</button>)}</div></div>
                  <div className="optionRow">
                    <div className="optionLabel">
                      <div className="optionName">Max width</div>
                      <div className="optionHelp">Scaled down before saving (320–1280px).</div>
                    </div>
                    <input
                      className="field"
                      type="number"
                      min={320}
                      max={1280}
                      aria-label="Maximum screenshot width"
                      value={capture.maxWidth}
                      onChange={(e) =>
                        request({
                          type: "stax/update_settings",
                          patch: { capture: { maxWidth: Math.max(320, Math.min(1280, Number(e.target.value) || 640)) } }
                        })
                      }
                      disabled={!canUse}
                      style={{ width: 140 }}
                    />
                  </div>

                  <div className="optionRow">
                    <div className="optionLabel">
                      <div className="optionName">Quality (WebP)</div>
                      <div className="optionHelp">Higher looks better but costs more storage (0.30–0.95).</div>
                    </div>
                    <input
                      className="field"
                      type="number"
                      step={0.05}
                      min={0.3}
                      max={0.95}
                      aria-label="Screenshot quality"
                      value={capture.quality}
                      onChange={(e) =>
                        request({
                          type: "stax/update_settings",
                          patch: { capture: { quality: Math.max(0.3, Math.min(0.95, Number(e.target.value) || 0.75)) } }
                        })
                      }
                      disabled={!canUse}
                      style={{ width: 140 }}
                    />
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="optionsCard" id="shortcuts"><div className="optionsCardHeader"><h2 className="optionsCardTitle">Keyboard shortcuts</h2><div className="optionsCardDesc">Keep your hands on the keyboard.</div></div><div className="optionsRows">{[["Save current tab", "Ctrl + Shift + S"], ["Open Stax library", "Ctrl + Shift + E"], ["Search folders and cards", "Ctrl / ⌘ + K"], ["Reorder a focused drag handle", "Space · Arrows · Space"]].map(([label, key]) => <div className="shortcutRow" key={label}><span>{label}</span><kbd className="kbd">{key}</kbd></div>)}</div></section>
          <BookmarkImport enabled={canUse} />
          <section className="optionsCard" id="data">
            <div className="optionsCardHeader">
              <h2 className="optionsCardTitle">Data</h2>
              <div className="optionsCardDesc">Back up or restore your collections.</div>
            </div>

            <div className="optionsRows">
              <div className="optionRow">
                <div className="optionLabel"><div className="optionName">Duplicate cards</div>
                  <div className="optionHelp">Find and review duplicate links saved in Stax.</div></div>
                <button className="btn" disabled={!canUse || restoring || exporting} onClick={onDuplicates}>Manage duplicates</button>
              </div>
              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Portable backup</div>
                  <div className="optionHelp">Full Stax library, settings, and custom folder images. Screenshot previews stay in this profile.</div>
                  {lastBackup !== null && <div className="optionHelp">Last backup prepared {new Date(lastBackup).toLocaleString()}.</div>}
                </div>
                <button
                  className="btn btnPrimary"
                  disabled={!canUse || exporting || restoring}
                  onClick={() => exportBackup()}
                >
                  Export JSON
                </button>
              </div>

              <div className="optionRow">
                <div className="optionLabel"><div className="optionName">Export bookmarks</div>
                  <div className="optionHelp">Choose browser-compatible HTML, readable Markdown, or a plain list of URLs.</div></div>
                <button className="btn" disabled={!canUse || restoring || exporting} onClick={() => setExportOpen(true)}>Choose format…</button>
              </div>

              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Restore portable backup</div>
                  <div className="optionHelp">Replaces your library with a Stax JSON export after saving a local recovery copy.</div>
                </div>
                <button className="btn" disabled={!canUse || restoring} onClick={() => fileRef.current?.click()}>
                  Choose file…
                </button>
                <input
                  aria-label="Import Stax backup"
                  ref={fileRef}
                  type="file"
                  accept="application/json"
                  style={{ display: "none" }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file || restoring) return;
                    if (file.size > MAX_RESTORE_FILE_BYTES) return setStatus("The JSON file is too large for local restoration.");
                    if (!window.confirm("Replace the current library with this JSON file?")) return;
                    setRestoring(true);
                    setStatus("Validating and restoring library…");
                    try {
                      const result = await request({ type: "stax/import_file", id: await stageRestoreFile(file) });
                      setStatus(result.ok ? "Library restored." : result.error);
                    } catch (error) {
                      setStatus(error instanceof Error ? error.message : "Could not read the restore file.");
                    } finally {
                      setRestoring(false);
                    }
                  }}
                />
              </div>

              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Recovery copy</div>
                  <div className="optionHelp">
                    {recovery ? `Saved ${new Date(recovery.createdAt).toLocaleString()}.` : "A copy will appear here after Stax stages a restore."}
                    {" Uninstalling Stax or deleting this browser profile can remove the copy. Export it to keep a backup outside Stax."}
                  </div>
                </div>
                <div className="row">
                  <button className="btn" disabled={!canUse || !recovery || restoring || exporting}
                    onClick={() => recovery && exportBackup(recovery.id)}>Export copy</button>
                  <button className="btn" disabled={!canUse || !recovery || restoring} onClick={async () => {
                    if (!recovery || !window.confirm("Restore this recovery copy and replace the current library?")) return;
                    setRestoring(true);
                    setStatus("Restoring recovery copy…");
                    try {
                      const result = await request({ type: "stax/restore_recovery", id: recovery.id });
                      setStatus(result.ok ? "Recovery copy restored." : result.error);
                    } finally {
                      setRestoring(false);
                    }
                  }}>Restore copy</button>
                </div>
              </div>
              {recoveryError && <div className="muted" role="status">{recoveryError}</div>}
              {status && <div className="muted" role="status" style={{ marginTop: 2 }}>{status}</div>}
            </div>
          </section>
          <WhatsNew />
          <section className="optionsCard" id="about"><div className="optionsCardHeader"><h2 className="optionsCardTitle">About Stax</h2><div className="optionsCardDesc">Local-first collections for your tabs and links.</div></div><div className="optionsRows"><div className="optionRow"><div className="brandMark"><img className="brandLogo" src="./brand/stax-mark.svg" alt="" /><span className="brandText">Stax</span></div><span className="muted">Version {chromeApi?.runtime.getManifest().version ?? NOTES_VERSION}</span></div><p className="optionHelp">Your folders, saved links, and screenshots stay on this device. JSON backups include folders, cards, settings, and available custom folder images. Screenshot previews stay on this device.</p></div></section>
        </div></div>
      </div>
      {exportOpen && <ExportDialog scope={{ kind: "library" }} onClose={() => {
        setExportOpen(false);
        setLastBackup(readLocalStorageNumber(LAST_BACKUP_KEY));
      }} />}
    </main>
  );
}
