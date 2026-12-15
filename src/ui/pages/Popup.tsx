import React from "react";
import { useStaxStore } from "@/ui/store";
import { getChrome } from "@/shared/chrome";
import { Icon } from "@/ui/Icon";
import { alreadySaved } from "@/shared/messages";

export function Popup() {
  const { state, cardCount, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const [status, setStatus] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [tab, setTab] = React.useState<chrome.tabs.Tab | null>(null);
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [repeatTarget, setRepeatTarget] = React.useState<string | null>(null);
  const defaultId = state.settings.ui.defaultCollectionId;
  const target = chosen ?? (defaultId && state.collectionsById[defaultId] ? defaultId : null) ?? state.ui.recentCollectionIds[0] ?? state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const targetName = target ? state.collectionsById[target]?.title ?? "Collection" : "Collection";
  React.useEffect(() => {
    if (!chromeApi) return;
    let active = true;
    chromeApi.tabs.query({ active: true, currentWindow: true }).then(tabs => { if (active) setTab(tabs[0] ?? null); }).catch(() => { if (active) setStatus("Could not read this tab. Try reopening Stax."); });
    return () => { active = false; };
  }, [chromeApi]);
  let domain = "Your current browser tab";
  try { if (tab?.url) domain = new URL(tab.url).hostname || "Browser page"; } catch { /* URL unavailable */ }

  async function save(allowDuplicate = false) {
    if (!target) return;
    setBusy(true);
    setStatus(null);
    try {
      const result = await request({ type: "stax/save_current_tab", collectionId: target, allowDuplicate });
      const duplicate = alreadySaved(result);
      setRepeatTarget(duplicate ? target : null);
      const message = duplicate ? "Already saved in this collection." : result.ok ? `Saved to ${targetName}` : result.error;
      showToast(message);
      setStatus(message);
    } finally { setBusy(false); }
  }

  return (
    <main className="popupContent">
      <div className="eyebrow">A GOOD FIND DESERVES A HOME</div>
      <h1 className="popupTitle">Keep this one.</h1>
      <p className="popupIntro">Less tab clutter. More room for your next idea.</p>
      <div className="popupPreview"><span className="popupPreviewIcon">{tab?.favIconUrl ? <img src={tab.favIconUrl} alt="" /> : <Icon name="link" size={21} />}</span><div className="popupPreviewText"><strong>{tab?.title || "The page you’re on"}</strong><small>{domain}</small></div></div>
      <label className="popupDestination"><span>Save to collection</span><select className="field" value={target ?? ""} onChange={e => { setChosen(e.target.value); setStatus(null); setRepeatTarget(null); }} disabled={!chromeApi || busy} aria-label="Save destination">{Object.values(state.collectionsById).map(c => <option key={c.id} value={c.id}>{c.parentId ? `${state.collectionsById[c.parentId]?.title ?? ""} / ` : ""}{c.title}</option>)}</select></label>
      <button className="btn btnPrimary popupSave" disabled={!chromeApi || !target || busy} onClick={() => void save()}><span><Icon name="plus" size={15} /> {busy ? "Saving…" : "Save current tab"}</span><Icon name="arrow" size={16} /></button>
      {status && <div className="popupStatus" role="status">{status}</div>}
      {repeatTarget && target === repeatTarget && <button className="btn" disabled={busy} onClick={() => void save(true)}>Save another copy</button>}
      <div className="popupActions">
        <button className="popupTile" disabled={!chromeApi} onClick={async () => { const res = await request({ type: "stax/open_app" }); if (!res.ok) setStatus(res.error); }}><Icon name="layers" size={21} /><span><strong>Your library</strong><small>{cardCount} links, all together</small></span></button>
        <button className="popupTile" disabled={!chromeApi} onClick={async () => { const res = await request({ type: "stax/open_sidebar" }); if (!res.ok) setStatus(res.error); }}><Icon name="sidebar" size={21} /><span><strong>Side panel</strong><small>Keep browsing, keep saving</small></span></button>
      </div>
      <footer className="popupFooter"><span><span className="statusDot" style={{ display: "inline-block", marginRight: 5 }} />Local-first. Always yours.</span><span className="kbd">Ctrl + Shift + S</span></footer>
    </main>
  );
}
