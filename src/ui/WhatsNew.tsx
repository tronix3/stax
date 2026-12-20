import React, { useEffect, useState } from "react";
import { getChrome } from "@/shared/chrome";
import { NOTES_VERSION, PENDING_NOTES } from "@/shared/release";

function acknowledge() {
  void getChrome()?.storage.local.remove(PENDING_NOTES).catch(() => {});
}

export function UpdateNotice() {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const api = getChrome();
    if (!api || api.runtime.getManifest().version !== NOTES_VERSION) return;
    let reading = true;
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (!Object.hasOwn(changes, PENDING_NOTES)) return;
      reading = false;
      setPending(changes[PENDING_NOTES]?.newValue === NOTES_VERSION);
    };
    api.storage.local.onChanged.addListener(changed);
    void api.storage.local.get(PENDING_NOTES).then(values => {
      if (reading) setPending(values[PENDING_NOTES] === NOTES_VERSION);
    }).catch(() => {});
    return () => {
      reading = false;
      api.storage.local.onChanged.removeListener(changed);
    };
  }, []);

  if (!pending) return null;
  return (
    <aside className="notice updateNotice" aria-label="Stax update">
      <a href="options.html#whats-new" target="_blank" rel="noopener">
        <strong>What’s new in Stax {NOTES_VERSION}</strong>
        Import bookmarks, review duplicates and more.
      </a>
      <button className="iconBtn" aria-label="Dismiss update notice" onClick={() => {
        setPending(false);
        acknowledge();
      }}>×</button>
    </aside>
  );
}

export function WhatsNew() {
  useEffect(() => {
    const markRead = () => {
      if (location.hash === "#whats-new") acknowledge();
    };
    markRead();
    window.addEventListener("hashchange", markRead);
    return () => window.removeEventListener("hashchange", markRead);
  }, []);

  return (
    <section className="optionsCard releaseNotes" id="whats-new" aria-labelledby="notes-title">
      <div className="optionsCardHeader">
        <h2 className="optionsCardTitle" id="notes-title">What’s new in Stax {NOTES_VERSION}</h2>
        <p className="optionsCardDesc">The library, side panel, save popup and settings have a fresh look. Choose charcoal and mint, light, or your system theme in <a href="#appearance">Appearance</a>.</p>
      </div>
      <div className="optionsRows">
        <ul>
          <li><strong>Bring your bookmarks along.</strong> Preview bookmarks from Chrome or an HTML file and choose what to copy. Your originals stay untouched.</li>
          <li><strong>Clean up duplicates.</strong> Review matches and choose which links to keep. You can undo the latest cleanup for seven days.</li>
          <li><strong>Take your links with you.</strong> Export a collection or your library as HTML, Markdown or a list of URLs.</li>
          <li><strong>Back up your library.</strong> JSON backups now include custom folder images. Stax keeps a recovery copy before replacing your library.</li>
        </ul>
        <div>
          <h3 className="optionName">What we’re working on</h3>
          <p>Next up is tab snoozing so you can set a time for a tab to reopen. We’re also planning a quick-save inbox and one search for saved links and open tabs.</p>
        </div>
        <p>What would make Stax more useful to you? Send feature requests to <a href="mailto:stax@lavax.io">stax@lavax.io</a>.</p>
      </div>
    </section>
  );
}
