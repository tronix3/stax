import React, { useEffect, useRef, useState } from "react";
import { collectionPath, DUPLICATE_CATEGORIES, DUPLICATE_PAGE_SIZE, type CleanupPreview, type CleanupResult, type CleanupSelection,
  type DuplicateCard, type DuplicateCategory, type DuplicateDetails, type DuplicatePage, type DuplicateReason, type DuplicateScan,
  type DuplicateScope, type GroupSummary } from "@/shared/duplicates";
import type { StaxRequest, StaxResponse } from "@/shared/messages";
import { useBlobUrl } from "@/ui/hooks/useBlobUrl";
import { useStaxStore } from "@/ui/store";

const names: Record<DuplicateCategory, string> = { exact: "Exact in a collection", tracking: "Tracking variations",
  across: "Across collections", possible: "Possible matches" };
const reasons: Record<DuplicateReason, string> = { "same-folder": "Identical URL in the same collection",
  tracking: "Only recognized tracking fields differ after comparing the host and port",
  "across-folders": "Identical URL in different collections", host: "Host spelling, scheme casing, or default port differs",
  scheme: "HTTP and HTTPS versions of the same address", slash: "The addresses differ by a trailing slash" };

function responseValue<T>(response: StaxResponse): T {
  if (!response.ok) throw new Error(response.error);
  if (!("value" in response)) throw new Error("Stax did not return the requested results.");
  return response.value as T;
}

function Screenshot({ id }: { id: string }) {
  const url = useBlobUrl(id);
  return url ? <img className="duplicateScreenshot" src={url} alt="Saved screenshot preview" /> : <span className="optionHelp">Screenshot unavailable.</span>;
}

function selected(selection: CleanupSelection | undefined, id: string) {
  return !!selection && !selection.except?.includes(id) &&
    (selection.remove.includes(id) || (selection.keep !== undefined && selection.keep !== id));
}

function CardDetails({ card, checked, recommended, onToggle, onKeep }: { card: DuplicateCard; checked: boolean; recommended: boolean;
  onToggle: (checked: boolean) => void; onKeep: () => void }) {
  const [screenshot, setScreenshot] = useState(false);
  return <li className="duplicateCard">
    <div className="optionName">{card.title || "Untitled"}{recommended && <span className="pill"> Suggested keep</span>}</div>
    <div className="optionHelp">{card.collection} · Saved {new Date(card.createdAt).toLocaleDateString()}</div>
    <details><summary>Full URL</summary><div className="optionHelp duplicateUrl">{card.url}</div></details>
    {card.description && <p className="optionHelp duplicateUrl">{card.description}</p>}
    {!!card.tags.length && <div className="optionHelp">Tags · {card.tags.join(", ")}</div>}
    {card.color && <div className="optionHelp">Card color · {card.color}</div>}
    {card.iconUrl && <div className="optionHelp">Saved icon reference</div>}
    <div className="row duplicateActions">
      <label><input type="checkbox" checked={checked} onChange={event => onToggle(event.target.checked)} /> Remove this card</label>
      <button className="btn" onClick={onKeep}>Keep only this card</button>
      {card.thumbnailKey && <button className="btn" aria-expanded={screenshot} onClick={() => setScreenshot(!screenshot)}>
        {screenshot ? "Hide screenshot" : "Show screenshot"}
      </button>}
    </div>
    {screenshot && card.thumbnailKey && <Screenshot id={card.thumbnailKey} />}
  </li>;
}

function Pages({ offset, total, label, onChange }: { offset: number; total: number; label: string; onChange: (offset: number) => void }) {
  if (total <= DUPLICATE_PAGE_SIZE) return null;
  return <div className="row duplicateActions">
    <button className="btn" disabled={offset === 0} onClick={() => onChange(offset - DUPLICATE_PAGE_SIZE)}>Previous {label}</button>
    <span className="optionHelp">{(offset + 1).toLocaleString()}–{Math.min(offset + DUPLICATE_PAGE_SIZE, total).toLocaleString()} of {total.toLocaleString()}</span>
    <button className="btn" disabled={offset + DUPLICATE_PAGE_SIZE >= total} onClick={() => onChange(offset + DUPLICATE_PAGE_SIZE)}>Next {label}</button>
  </div>;
}

export function DuplicateDialog({ initial, onClose }: { initial: DuplicateScope; onClose: () => void }) {
  const { state, request } = useStaxStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState(initial);
  const [scan, setScan] = useState<DuplicateScan | null>(null);
  const [category, setCategory] = useState<DuplicateCategory>("exact");
  const [page, setPage] = useState<DuplicatePage | null>(null);
  const [offset, setOffset] = useState(0);
  const [inspected, setInspected] = useState<{ group: string; offset: number; details: DuplicateDetails } | null>(null);
  const [suggested, setSuggested] = useState(false);
  const [selections, setSelections] = useState<Record<string, CleanupSelection>>({});
  const [review, setReview] = useState<CleanupPreview | null>(null);
  const [latest, setLatest] = useState<CleanupResult | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    let active = true;
    void request({ type: "stax/duplicate_latest" }).then(response => {
      if (!active) return;
      if (response.ok) setLatest(responseValue<CleanupResult | null>(response));
      else setStatus(response.error);
    });
    return () => { active = false; };
  }, [request]);

  async function send<T>(req: StaxRequest) { return responseValue<T>(await request(req)); }

  async function run(message: string, action: () => Promise<void>) {
    setStatus(message);
    setBusy(true);
    try { await action(); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Stax could not complete this operation."); }
    finally { setBusy(false); }
  }

  function resetScan() {
    setScan(null); setPage(null); setInspected(null); setSuggested(false); setSelections({}); setReview(null);
  }

  async function loadPage(id: string, next: DuplicateCategory, start: number) {
    const result = await send<DuplicatePage>({ type: "stax/duplicate_page", scan: id, category: next, offset: start });
    setCategory(next); setOffset(start); setPage(result); setInspected(null); setStatus("");
  }

  async function inspect(group: GroupSummary, start = 0) {
    if (!scan) return;
    const details = await send<DuplicateDetails>({ type: "stax/duplicate_details", scan: scan.id, group: group.id, offset: start });
    setInspected({ group: group.id, offset: start, details });
    setStatus("");
  }

  function choice(group: GroupSummary) {
    return selections[group.id] ?? (suggested && group.keep ? { group: group.id, remove: [], keep: group.keep } : undefined);
  }

  function setChoice(selection: CleanupSelection) { setSelections(previous => ({ ...previous, [selection.group]: selection })); }

  function toggle(group: GroupSummary, id: string, checked: boolean) {
    const current = choice(group);
    const base = current?.keep !== undefined && current.keep !== id;
    const remove = (current?.remove ?? []).filter(item => item !== id);
    const except = (current?.except ?? []).filter(item => item !== id);
    if (checked && !base) remove.push(id);
    if (!checked && base) except.push(id);
    setChoice({ group: group.id, keep: current?.keep, remove, except });
  }

  function close() { dialog.current?.close(); onClose(); }

  return <dialog className="optionsCard exportDialog duplicateDialog" ref={dialog} aria-labelledby="duplicate-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="optionsCardHeader"><h2 className="optionsCardTitle" id="duplicate-title">Manage duplicates</h2>
      <div className="optionsCardDesc">Compare saved cards and review what to remove.</div></div>
    <div className="optionsRows">
      {latest && !review && <div className="optionRow">
        <div className="optionLabel"><div className="optionName">Last cleanup · {latest.removed.toLocaleString()} removed</div>
          <div className="optionHelp">Undo available until {new Date(latest.undoUntil).toLocaleString()}.</div></div>
        <button className="btn" disabled={busy} onClick={() => void run("Restoring removed cards…", async () => {
          const result = await send<CleanupResult>({ type: "stax/duplicate_undo", id: latest.id });
          setLatest(null); resetScan(); setStatus(`${result.removed.toLocaleString()} cards restored.`);
        })}>Undo last cleanup</button>
      </div>}
      {!review && <>
        <div className="row duplicateActions">
          <label>Scan scope <select className="field" aria-label="Scan scope" value={scope.collectionId ?? ""} disabled={busy}
            onChange={event => { setScope({ ...scope, collectionId: event.target.value || null }); resetScan(); setStatus(""); }}>
            <option value="">Entire library</option>
            {Object.values(state.collectionsById).map(folder => <option key={folder.id} value={folder.id}>{collectionPath(state, folder.id)}</option>)}
          </select></label>
          {scope.collectionId && <label><input type="checkbox" checked={scope.descendants} disabled={busy}
            onChange={event => { setScope({ ...scope, descendants: event.target.checked }); resetScan(); setStatus(""); }} /> Include subfolders</label>}
          <button className="btn btnPrimary" disabled={busy} onClick={() => void run("Scanning saved cards…", async () => {
            resetScan();
            const result = await send<DuplicateScan>({ type: "stax/duplicate_scan", scope });
            const first = DUPLICATE_CATEGORIES.find(category => result.counts[category] > 0) ?? "exact";
            await loadPage(result.id, first, 0);
            setScan(result);
          })}>{scan ? "Scan again" : "Scan for duplicates"}</button>
        </div>
        {scan && page && <>
          <div className="optionHelp" role="status">{scan.scanned.toLocaleString()} cards scanned · {scan.recommended.toLocaleString()} suggested removals</div>
          <div className="row duplicateActions" role="group" aria-label="Duplicate categories">
            {DUPLICATE_CATEGORIES.map(next => <button className={"btn" + (next === category ? " btnPrimary" : "")} key={next}
              disabled={busy} aria-pressed={next === category} onClick={() => void run("Loading groups…", () => loadPage(scan.id, next, 0))}>
              {names[next]} ({scan.counts[next].toLocaleString()})
            </button>)}
          </div>
          <fieldset className="duplicateResults" disabled={busy} aria-label="Duplicate scan results">
            {!page.groups.length && <p className="optionHelp">No matches in this category.</p>}
            {page.groups.map(group => <section className="duplicateGroup" key={group.id}>
              <div className="optionRow">
                <div className="optionLabel"><div className="optionName">{group.title || "Untitled"}</div>
                  <div className="optionHelp">{group.count.toLocaleString()} cards · {reasons[group.reason]}</div>
                  <div className="optionHelp">{group.locations.join(" · ")}{group.folders > group.locations.length ? ` · +${group.folders - group.locations.length} more` : ""}</div>
                  {group.conflict && <div className="optionHelp">Different saved details. Review the cards before choosing what to remove.</div>}
                </div>
                <button className="btn" aria-expanded={inspected?.group === group.id}
                  onClick={() => inspected?.group === group.id ? setInspected(null) : void run("Loading cards…", () => inspect(group))}>
                  {inspected?.group === group.id ? "Hide cards" : "Inspect cards"}
                </button>
              </div>
              {inspected?.group === group.id && <>
                <button className="btn" onClick={() => setChoice({ group: group.id, remove: [] })}>Keep all in this group</button>
                <ul className="duplicateCards">
                  {inspected.details.cards.map(card => <CardDetails key={card.id} card={card} checked={selected(choice(group), card.id)}
                    recommended={group.keep === card.id} onToggle={checked => toggle(group, card.id, checked)}
                    onKeep={() => setChoice({ group: group.id, keep: card.id, remove: [] })} />)}
                </ul>
                <Pages offset={inspected.offset} total={inspected.details.total} label="cards" onChange={start => void run("Loading cards…", () => inspect(group, start))} />
              </>}
            </section>)}
            <Pages offset={offset} total={page.total} label="groups" onChange={start => void run("Loading groups…", () => loadPage(scan.id, category, start))} />
            <div className="row duplicateActions">
              <label><input type="checkbox" checked={suggested} onChange={event => setSuggested(event.target.checked)} disabled={!scan.recommended} /> Include suggested exact removals</label>
              <button className="btn" disabled={!suggested && !Object.keys(selections).length} onClick={() => { setSuggested(false); setSelections({}); }}>Clear selection</button>
              <button className="btn btnPrimary" disabled={!suggested && !Object.values(selections).some(item => item.keep || item.remove.length)}
                onClick={() => void run("Checking your selection…", async () => {
                  setReview(await send<CleanupPreview>({ type: "stax/duplicate_review", scan: scan.id, options: { suggested, selections: Object.values(selections) } }));
                  setStatus("");
                })}>Review cleanup</button>
            </div>
          </fieldset>
        </>}
      </>}
      {review && scan && <section className="duplicateReview" aria-label="Cleanup preview">
        <h3>Confirm duplicate cleanup</h3>
        <p>Remove {review.removing.toLocaleString()} cards from {review.groups.toLocaleString()} groups. Keep {review.retaining.toLocaleString()} cards in those groups.</p>
        <p>{review.membershipChanges.toLocaleString()} exact URL placements will disappear from {review.folderCount.toLocaleString()} affected collections.</p>
        {review.conflicts > 0 && <p role="alert">{review.conflicts.toLocaleString()} groups have saved details found only on cards marked for removal. Go back to compare the records if you want to keep those details.</p>}
        <ul>{review.folders.map((folder, i) => <li key={i}>{folder.title} · {folder.removing.toLocaleString()} to remove</li>)}</ul>
        {review.folderCount > review.folders.length && <p>And {review.folderCount - review.folders.length} more collections.</p>}
        <div className="row duplicateActions">
          <button className="btn" disabled={busy} onClick={() => { setReview(null); setStatus(""); }}>Back to results</button>
          <button className="btn btnPrimary" disabled={busy} onClick={() => void run("Removing selected cards…", async () => {
            const result = await send<CleanupResult>({ type: "stax/duplicate_commit", scan: scan.id, id: review.id });
            setLatest(result.undone ? null : result); resetScan();
            setStatus(result.undone ? "This cleanup was already undone." : `${result.removed.toLocaleString()} duplicate cards removed.`);
          })}>Confirm removal</button>
        </div>
      </section>}
      {status && <div className="optionHelp" role="status">{status}</div>}
      <div className="row"><button className="btn" disabled={busy} onClick={close}>Close</button></div>
    </div>
  </dialog>;
}
