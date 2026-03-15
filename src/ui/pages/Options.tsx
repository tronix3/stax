import React, { useMemo, useRef, useState } from "react";
import { useStaxStore } from "@/ui/store";
import { getChrome } from "@/shared/chrome";
import type { StaxState } from "@/shared/types";

function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Options() {
  const { state, request, isExtension } = useStaxStore();
  const chromeApi = getChrome();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const capture = state.settings.capture;
  const captureMode = capture.enabled && capture.prefer === "screenshot" ? "screenshot" : "favicon";

  const canUse = useMemo(() => isExtension && !!chromeApi, [isExtension, chromeApi]);

  return (
    <div className="optionsPage">
      <div className="optionsShell">
        <div className="optionsHeader">
          <div>
            <div className="optionsTitle">Options</div>
            <div className="optionsSubtitle">Capture settings and data management for Stax.</div>
          </div>
        </div>

        <div className="notice" style={{ marginBottom: 14 }}>
          Stax is local-first. Export/Import includes collections, cards, and settings. Thumbnails stay on-device.
        </div>

        {!canUse && (
          <div className="notice" style={{ marginBottom: 14 }}>
            Options are available when Stax is running as an installed browser extension.
          </div>
        )}

        <div className="optionsGrid">
          <section className="optionsCard">
            <div className="optionsCardHeader">
              <div className="optionsCardTitle">Capture</div>
              <div className="optionsCardDesc">Choose how Stax stores a visual hint for saved pages.</div>
            </div>

            <div className="optionsRows">
              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Preview style</div>
                  <div className="optionHelp">Favicon is fast and minimal. Screenshot uses more storage.</div>
                </div>
                <select
                  className="field"
                  value={captureMode}
                  onChange={(e) => {
                    const nextMode = e.target.value === "screenshot" ? "screenshot" : "favicon";
                    request({
                      type: "stax/update_settings",
                      patch: {
                        capture:
                          nextMode === "screenshot"
                            ? { ...capture, enabled: true, prefer: "screenshot" }
                            : { ...capture, enabled: false, prefer: "favicon" }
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
                      value={capture.maxWidth}
                      onChange={(e) =>
                        request({
                          type: "stax/update_settings",
                          patch: { capture: { ...capture, maxWidth: Math.max(320, Math.min(1280, Number(e.target.value) || 640)) } }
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
                      value={capture.quality}
                      onChange={(e) =>
                        request({
                          type: "stax/update_settings",
                          patch: { capture: { ...capture, quality: Math.max(0.3, Math.min(0.95, Number(e.target.value) || 0.75)) } }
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

          <section className="optionsCard">
            <div className="optionsCardHeader">
              <div className="optionsCardTitle">Data</div>
              <div className="optionsCardDesc">Back up or restore your collections.</div>
            </div>

            <div className="optionsRows">
              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Export</div>
                  <div className="optionHelp">Downloads a JSON file of your state.</div>
                </div>
                <button
                  className="btn btnPrimary"
                  disabled={!canUse}
                  onClick={async () => {
                    const res = await request({ type: "stax/get_state" });
                    if (!res.ok || !("state" in res)) return setStatus(res.ok ? "Invalid response." : res.error);
                    downloadJson("stax-export.json", res.state);
                    setStatus("Exported stax-export.json");
                  }}
                >
                  Export JSON
                </button>
              </div>

              <div className="optionRow">
                <div className="optionLabel">
                  <div className="optionName">Import</div>
                  <div className="optionHelp">Restores from an exported JSON file.</div>
                </div>
                <button className="btn" disabled={!canUse} onClick={() => fileRef.current?.click()}>
                  Choose file…
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/json"
                  style={{ display: "none" }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const text = await file.text();
                      const parsed = JSON.parse(text) as StaxState;
                      const res = await request({ type: "stax/import_state", state: parsed });
                      if (!res.ok) return setStatus(res.error);
                      setStatus("Imported successfully.");
                    } catch (err) {
                      setStatus(err instanceof Error ? err.message : "Import failed.");
                    } finally {
                      e.target.value = "";
                    }
                  }}
                />
              </div>

              {status && <div className="muted" style={{ marginTop: 2 }}>{status}</div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
