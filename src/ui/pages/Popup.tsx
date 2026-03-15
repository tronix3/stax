import React from "react";
import { useStaxStore } from "@/ui/store";
import { getChrome } from "@/shared/chrome";

export function Popup() {
  const { state, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const [status, setStatus] = React.useState<string | null>(null);
  const target = state.ui.recentCollectionIds[0] ?? state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const targetName = target ? state.collectionsById[target]?.title ?? "Collection" : "Collection";

  return (
    <div style={{ padding: 12, boxSizing: "border-box" }}>
      <div className="notice" style={{ marginBottom: 10 }}>
        Save the current tab fast, or open the full Stax panel.
      </div>
      <div className="row" style={{ gap: 10 }}>
        <button
          className="btn btnPrimary"
          style={{ flex: 1 }}
          disabled={!chromeApi || !target}
          onClick={async () => {
            if (!target) return;
            setStatus("Saving…");
            const res = await request({ type: "stax/save_current_tab", collectionId: target });
            if (res.ok) {
              showToast(`Saved to ${targetName}`);
              setStatus(`Saved to ${targetName}`);
            } else {
              showToast(res.error);
              setStatus(res.error);
            }
          }}
        >
          Save to {targetName}
        </button>
        <button
          className="btn"
          onClick={async () => {
            setStatus(null);
            const res = await request({ type: "stax/open_sidebar" });
            if (!res.ok) {
              showToast(res.error);
              setStatus("Tip: open Brave’s Side Panel menu and pick “Stax”.");
            }
          }}
          title="Open the side panel (falls back to app)"
        >
          Sidebar
        </button>
        <button
          className="btn"
          onClick={() => {
            try {
              chromeApi?.runtime?.openOptionsPage?.();
              showToast("Opening options…");
            } catch (e) {
              showToast(e instanceof Error ? e.message : "Could not open options.");
            }
          }}
          title="Open options"
        >
          Options
        </button>
      </div>
      <div style={{ height: 10 }} />
      <div className="muted">
        Tip: use <span className="kbd">Ctrl+Shift+S</span> to save the current tab.
      </div>
      {status && <div style={{ marginTop: 10 }} className="muted">{status}</div>}
    </div>
  );
}
