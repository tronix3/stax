import React, { useEffect, useMemo, useRef, useState } from "react";
import { BOOKMARK_FILE_ERROR, BOOKMARK_FILE_LIMIT, type ImportCounts, type ImportOptions, type ImportPreview, type ImportResult,
  type PreviewFolder, type SourceView } from "@/shared/bookmarksImport";
import type { BookmarkRequest } from "@/shared/messages";
import { getChrome } from "@/shared/chrome";
import { stageRestoreFile } from "@/shared/portableBackup";
import { getCollectionPathTitles } from "@/shared/stateOps";
import { useStaxStore } from "@/ui/store";

type ItemRow = { id: string; title: string; unsupported?: string };
type ItemsPage = { count: number; items: ItemRow[] };
type SelectionProps = {
  selected: (id: string) => boolean;
  mixed: (id: string) => boolean;
  toggle: (id: string, parent: string, checked: boolean) => void;
  load: (folder: string | null, offset: number) => Promise<ItemsPage>;
  startDrag: (event: React.DragEvent, id: string, parent: string) => void;
  endDrag: () => void;
};

function SelectionBox({ id, parent, label, controls }: { id: string; parent: string; label: string; controls: SelectionProps }) {
  return <input type="checkbox" aria-label={label} checked={controls.selected(id)}
    data-bookmark-nav data-bookmark-id={id} data-bookmark-parent={parent}
    ref={element => { if (element) element.indeterminate = controls.mixed(id); }}
    onChange={event => controls.toggle(id, parent, event.currentTarget.checked)} />;
}

function BookmarkRows({ id, controls }: { id: string | null; controls: SelectionProps }) {
  const [page, setPage] = useState<ItemsPage>({ count: 0, items: [] });
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  async function load(offset: number) {
    setLoading(true);
    setStatus("");
    try {
      const next = await controls.load(id, offset);
      setPage(before => ({ count: next.count, items: offset ? [...before.items, ...next.items] : next.items }));
    } catch (error) { setStatus(message(error)); }
    finally { setLoading(false); }
  }
  return <div className="bookmarkRows">
    {page.items.map(item => <label key={item.id} className="bookmarkChoice" draggable={controls.selected(item.id)}
      onDragStart={event => controls.startDrag(event, item.id, id ?? "all")} onDragEnd={controls.endDrag}>
      <SelectionBox id={item.id} parent={id ?? "all"} label={`Select bookmark ${item.title}`} controls={controls} />
      <span>{item.title}{item.unsupported && <small> · {item.unsupported === "managed" ? "Managed" : "Unsupported"}</small>}</span>
    </label>)}
    {(!page.items.length || page.items.length < page.count) && <button type="button" className="btn" data-bookmark-nav
      disabled={loading} onClick={() => load(page.items.length)}>{page.items.length ? "Show more bookmarks" : "Show bookmarks"}</button>}
    {status && <div role="alert">{status}</div>}
  </div>;
}

function FolderTree({ folders, parent, controls }: { folders: PreviewFolder[]; parent: string; controls: SelectionProps }) {
  return <ul className="bookmarkTree">{folders.map(folder => <FolderRow key={folder.id} folder={folder} parent={parent} controls={controls} />)}</ul>;
}

function FolderRow({ folder, parent, controls }: { folder: PreviewFolder; parent: string; controls: SelectionProps }) {
  const [expanded, setExpanded] = useState(false);
  const expandable = !!(folder.children.length || folder.direct);
  return <li>
    <div className="bookmarkChoice">
      {expandable && <button type="button" className="iconBtn bookmarkExpand" aria-expanded={expanded}
        aria-label={`${expanded ? "Collapse" : "Browse"} ${folder.title}`} onClick={() => setExpanded(!expanded)}>{expanded ? "−" : "+"}</button>}
      <label className="bookmarkChoice" draggable={controls.selected(folder.id) || controls.mixed(folder.id)}
        onDragStart={event => controls.startDrag(event, folder.id, parent)} onDragEnd={controls.endDrag}>
        <SelectionBox id={folder.id} parent={parent} label={`Select folder ${folder.title}`} controls={controls} />
        <span>{folder.title}{folder.managed && <small> · Managed</small>}</span>
      </label>
    </div>
    {expanded && <>
      {!!folder.children.length && <FolderTree folders={folder.children} parent={folder.id} controls={controls} />}
      {!!folder.direct && <BookmarkRows id={folder.id} controls={controls} />}
    </>}
  </li>;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Bookmark import could not finish.";
}

function PreviewCounts({ counts }: { counts: ImportCounts }) {
  return <dl className="bookmarkCounts">
    <div><dt>Bookmarks selected</dt><dd>{counts.bookmarks.toLocaleString()}</dd></div>
    <div><dt>Folders selected</dt><dd>{counts.folders.toLocaleString()}</dd></div>
    <div><dt>Duplicates in source</dt><dd>{counts.sourceDuplicates.toLocaleString()}</dd></div>
    <div><dt>Exact matches in Stax</dt><dd>{counts.existingMatches.toLocaleString()}</dd></div>
    <div><dt>Duplicates to skip</dt><dd>{counts.skippedDuplicates.toLocaleString()}</dd></div>
    <div><dt>Unsupported</dt><dd>{counts.unsupported.toLocaleString()}</dd></div>
  </dl>;
}

export function BookmarkImport({ enabled }: { enabled: boolean }) {
  const { state, request } = useStaxStore();
  const chromeApi = getChrome();
  const fileInput = useRef<HTMLInputElement>(null);
  const itemParents = useRef(new Map<string, string>());
  const draggedItem = useRef<{ id: string; parent: string } | null>(null);
  const [access, setAccess] = useState(false);
  const [source, setSource] = useState<SourceView | null>(null);
  const [choice, setChoice] = useState<ImportOptions | null>(null);
  const [overview, setOverview] = useState<ImportPreview | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [latest, setLatest] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState("");
  const [fileOver, setFileOver] = useState(false);
  const [itemDragging, setItemDragging] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function call<T>(req: BookmarkRequest): Promise<T> {
    const res = await request(req);
    if (!res.ok) throw new Error(res.error);
    return ("value" in res ? res.value : undefined) as T;
  }

  useEffect(() => {
    if (!chromeApi || !enabled) return;
    let live = true;
    const syncPermission = async () => {
      const granted = await chromeApi.permissions.contains({ permissions: ["bookmarks"] });
      if (live) setAccess(granted);
    };
    function removed(removed: chrome.permissions.Permissions) {
      if (!removed.permissions?.includes("bookmarks")) return;
      setAccess(false);
      setSource(value => value?.kind === "native" ? null : value);
    }
    const syncLatest = () => {
      void request({ type: "stax/bookmark_latest" }).then(response => {
        if (live && response.ok && "value" in response) setLatest(response.value as ImportResult | null);
      });
    };
    void syncPermission().catch(() => {});
    syncLatest();
    window.addEventListener("focus", syncLatest);
    const { onAdded, onRemoved } = chromeApi.permissions;
    const removeListener = (event: typeof onAdded | typeof onRemoved, listener: (permissions: chrome.permissions.Permissions) => void) => {
      if ("removeListener" in event && typeof event.removeListener === "function") event.removeListener(listener);
    };
    onAdded.addListener(syncPermission);
    onRemoved.addListener(removed);
    return () => {
      live = false;
      window.removeEventListener("focus", syncLatest);
      removeListener(onAdded, syncPermission);
      removeListener(onRemoved, removed);
    };
  }, [chromeApi, enabled, request]);

  const folderParents = useMemo(() => {
    const parents = new Map<string, string>();
    const visit = (folders: PreviewFolder[], parent: string) => {
      for (const folder of folders) {
        parents.set(folder.id, parent);
        visit(folder.children, folder.id);
      }
    };
    visit(source?.folders ?? [], "all");
    return parents;
  }, [source]);
  const options = choice;
  const overrides = new Map(options?.selection);
  const parent = (id: string) => folderParents.get(id) ?? itemParents.current.get(id) ?? "all";
  function selected(id: string): boolean {
    if (overrides.has(id)) return overrides.get(id)!;
    return id === "all" || selected(parent(id));
  }
  function descends(item: string, ancestor: string) {
    for (let id = item; id !== "all"; id = parent(id)) if (parent(id) === ancestor) return true;
    return false;
  }
  function edit(patch: Partial<ImportOptions>) {
    setChoice(before => before ? { ...before, ...patch } : before);
    setPreview(null);
    setOverview(null);
  }
  const controls: SelectionProps = {
    selected,
    mixed: id => [...overrides].some(([key, checked]) => key !== id && checked !== selected(id) && descends(key, id)),
    toggle(id, parent, checked) {
      if (!folderParents.has(id) && id !== "all") itemParents.current.set(id, parent);
      const remaining = id === "all" ? [] : [...overrides].filter(([key]) => key !== id && !descends(key, id));
      edit({ selection: [...remaining, [id, checked]] });
    },
    load: (id, offset) => call<ItemsPage>({ type: "stax/bookmark_items", token: source!.token, folder: id, offset }),
    startDrag(event, id, parent) {
      if (busy) {
        event.preventDefault();
        return;
      }
      draggedItem.current = { id, parent };
      event.dataTransfer.setData("application/x-stax-bookmark-item", id);
      event.dataTransfer.effectAllowed = "move";
      setItemDragging(true);
    },
    endDrag() {
      draggedItem.current = null;
      setItemDragging(false);
    }
  };

  function exclude(id: string, parent: string) {
    if (!controls.selected(id) && !controls.mixed(id)) return;
    controls.toggle(id, parent, false);
    setStatus("Excluded from this import. Select the item again to include it.");
  }

  function navigateSelection(event: React.KeyboardEvent<HTMLFieldSetElement>) {
    if (busy || event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return;
    const target = event.target;
    if (!target.matches("[data-bookmark-nav]")) return;
    const { bookmarkId: id, bookmarkParent: parentId } = target.dataset;
    const entries = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-bookmark-nav]:not(:disabled)")];
    if (event.key === "Delete" && id && parentId && id !== "all") {
      event.preventDefault();
      exclude(id, parentId);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      entries[entries.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (id && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const expand = target.closest(".bookmarkChoice")?.parentElement?.querySelector<HTMLButtonElement>(":scope > .bookmarkExpand");
      const expanded = expand?.getAttribute("aria-expanded") === "true";
      if (event.key === "ArrowRight" && expand) {
        if (expanded) entries[entries.indexOf(target) + 1]?.focus();
        else expand.click();
      } else if (event.key === "ArrowLeft") {
        if (expanded) expand!.click();
        else entries.find(entry => entry.dataset.bookmarkId === parentId)?.focus();
      }
    }
  }

  async function loadSource(req: BookmarkRequest) {
    const next = await call<SourceView>(req);
    const initial: ImportOptions = { selection: [], hierarchy: true, skipDuplicates: true,
      destination: { kind: "new", name: next.kind === "native" ? "Browser bookmarks" : "Imported bookmarks" } };
    itemParents.current.clear();
    setSource(next);
    setChoice(initial);
    setResult(null);
    setPreview(null);
    setOverview(await call<ImportPreview>({ type: "stax/bookmark_preview", token: next.token, options: initial }));
  }

  async function beginNative() {
    if (!chromeApi || !enabled || busy) return;
    setError("");
    setStatus("");
    setBusy("Reading browser bookmarks…");
    try {
      // The request runs directly in the click handler, before any awaited work.
      const granted = access || await chromeApi.permissions.request({ permissions: ["bookmarks"] });
      setAccess(granted);
      if (!granted) throw new Error("Bookmark access was declined. You can still import an HTML file.");
      await loadSource({ type: "stax/bookmark_native" });
    } catch (error) { setError(message(error)); }
    finally { setBusy(""); }
  }

  async function beginHtml(file: File) {
    setError("");
    setStatus("");
    if (!file.size || file.size > BOOKMARK_FILE_LIMIT) return setError(BOOKMARK_FILE_ERROR);
    setBusy("Reading bookmark file…");
    try { await loadSource({ type: "stax/bookmark_html", id: await stageRestoreFile(file) }); }
    catch (error) { setError(message(error)); }
    finally { setBusy(""); }
  }

  async function review() {
    if (!source || !options) return;
    setError("");
    setBusy("Checking folders and duplicates…");
    try { setPreview(await call<ImportPreview>({ type: "stax/bookmark_preview", token: source.token, options })); }
    catch (error) { setError(message(error)); }
    finally { setBusy(""); }
  }

  async function commit() {
    if (!preview) return;
    setError("");
    setStatus("");
    setBusy("Importing bookmarks…");
    try {
      const done = await call<{ result: ImportResult } | { review: ImportPreview; reason: string }>(
        { type: "stax/bookmark_commit", id: preview.id });
      if ("review" in done) {
        setPreview(done.review);
        setStatus(done.reason);
      } else {
        setResult(done.result);
        if (done.result.undoUntil) setLatest(done.result);
        setSource(null);
        setPreview(null);
        setOverview(null);
      }
    } catch (error) { setError(message(error)); }
    finally { setBusy(""); }
  }

  async function undo(item: ImportResult) {
    setError("");
    setStatus("");
    setBusy("Undoing bookmark import…");
    try {
      const done = await call<ImportResult>({ type: "stax/bookmark_undo", id: item.id });
      setLatest(done);
      if (result?.id === done.id) setResult(done);
      setStatus("Bookmark import undone.");
    } catch (error) { setError(message(error)); }
    finally { setBusy(""); }
  }

  const canUndo = latest?.undoUntil && latest.undoUntil > Date.now() && !latest.undone;
  return <section className="optionsCard" id="bookmark-import" aria-labelledby="bookmark-import-title">
    <div className="optionsCardHeader">
      <h2 id="bookmark-import-title" className="optionsCardTitle">Import bookmarks</h2>
      <div className="optionsCardDesc">Copy your bookmarks into Stax. Your browser bookmarks stay unchanged.</div>
    </div>
    <div className="optionsRows">
      {!source && <>
        <div className="optionRow">
          <div className="optionLabel"><div className="optionName">This browser</div>
            <div className="optionHelp">Allow Stax to read your bookmark folders for a local preview and import.</div>
          </div>
          <button type="button" className="btn btnPrimary" disabled={!enabled || !!busy} onClick={beginNative}>Import from this browser</button>
        </div>
        <div className={`optionRow bookmarkFileDrop${fileOver ? " bookmarkFileOver" : ""}`}
          onDragOver={event => {
            if (!enabled || busy || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setFileOver(true);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFileOver(false);
          }}
          onDrop={event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setFileOver(false);
            if (!enabled || busy) return;
            const files = event.dataTransfer.files;
            if (files.length !== 1) {
              setError("Drop one bookmark HTML file at a time.");
              return;
            }
            void beginHtml(files[0]!);
          }}>
          <div className="optionLabel"><div className="optionName">HTML bookmark file</div>
            <div className="optionHelp">In Chrome or Brave, choose Export bookmarks in Bookmark Manager. In Edge, choose Export favorites in Favorites. Drop the saved HTML file here or choose it below.</div>
          </div>
          <button type="button" className="btn" disabled={!enabled || !!busy} onClick={() => fileInput.current?.click()}>Import an HTML file</button>
          <input ref={fileInput} type="file" accept=".html,.htm,text/html" hidden aria-label="Bookmark HTML file" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file && !busy) void beginHtml(file);
          }} />
        </div>
        <a href="#data">Restore from a Stax JSON backup</a>
      </>}
      {access && <button type="button" className="btn bookmarkDisconnect" disabled={!!busy}
        onClick={async () => {
          try {
            if (!await chromeApi?.permissions.remove({ permissions: ["bookmarks"] })) throw new Error("Bookmark access could not be removed.");
            setStatus("Bookmark access removed.");
          } catch (error) { setError(message(error)); }
        }}>Disconnect browser bookmarks</button>}
      {source && options && <>
        <p className="muted">{source.bookmarks.toLocaleString()} bookmarks · {source.folderCount.toLocaleString()} folders found</p>
        {!preview && <fieldset className="bookmarkOptions" disabled={!!busy} onKeyDown={navigateSelection}>
          <legend>Select bookmarks</legend>
          <p className="muted">Use the arrow keys to browse. Press Delete on an item or drag it to the exclusion area to skip it.</p>
          <div className={`bookmarkExclude${itemDragging ? " bookmarkFileOver" : ""}`}
            onDragOver={event => {
              if (!draggedItem.current || busy) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={event => {
              const item = draggedItem.current;
              if (!item || busy) return;
              event.preventDefault();
              exclude(item.id, item.parent);
              controls.endDrag();
            }}>Drop here to exclude from import</div>
          <label className="bookmarkChoice">
            <SelectionBox id="all" parent="all" label="Select all bookmarks" controls={controls} /> All bookmarks
          </label>
          {!!source.folders.length && <FolderTree folders={source.folders} parent="all" controls={controls} />}
          {!!source.loose && <BookmarkRows id={null} controls={controls} />}
          {overview && <PreviewCounts counts={overview.counts} />}
        </fieldset>}
        {!preview && <fieldset className="bookmarkOptions" disabled={!!busy}>
          <legend>Import options</legend>
          <label className="bookmarkChoice"><input type="checkbox" checked={options.hierarchy} onChange={event => {
            const hierarchy = event.currentTarget.checked;
            edit({ hierarchy, destination: !hierarchy && options.destination.kind === "root" ? { kind: "new", name: "Imported bookmarks" } : options.destination });
          }} /> Preserve folder hierarchy</label>
          <label className="bookmarkChoice"><input type="checkbox" checked={options.skipDuplicates}
            onChange={event => edit({ skipDuplicates: event.currentTarget.checked })} /> Skip exact duplicates in the same collection</label>
          <div className="bookmarkDestination">
            <label>Destination<select className="field" value={options.destination.kind === "existing" ? `id:${options.destination.id}` : options.destination.kind}
              onChange={event => {
                const dest = event.target.value;
                edit({ destination: dest === "new" ? { kind: "new", name: source.kind === "native" ? "Browser bookmarks" : "Imported bookmarks" }
                  : dest === "root" ? { kind: "root" } : { kind: "existing", id: dest.slice(3) } });
              }}>
              <option value="new">New collection</option>
              <option value="root" disabled={!options.hierarchy}>Library root</option>
              {Object.values(state.collectionsById).map(folder => <option key={folder.id} value={`id:${folder.id}`}>
                {getCollectionPathTitles(state, folder.id).join(" / ")}
              </option>)}
            </select></label>
            {options.destination.kind === "new" && <label>New collection name<input className="field" maxLength={200}
              value={options.destination.name} onChange={event => edit({ destination: { kind: "new", name: event.target.value } })} /></label>}
          </div>
        </fieldset>}
        {preview && <div className="bookmarkOptions" aria-label="Import preview">
          <strong>{options.hierarchy ? "Preserve folders" : "Flatten bookmarks"} into {preview.destination}</strong>
          <PreviewCounts counts={preview.counts} />
          <p>{preview.counts.eligible.toLocaleString()} to import · {preview.counts.createdFolders.toLocaleString()} collections to create</p>
          {preview.counts.managed > 0 && <p className="muted">Managed bookmarks are skipped.</p>}
          {preview.counts.unsupported > preview.counts.managed && <p className="muted">Only HTTP and HTTPS bookmarks without embedded credentials can be imported.</p>}
        </div>}
        <div className="row">
          {preview ? <>
            <button type="button" className="btn btnPrimary" disabled={!!busy} onClick={commit}>Import bookmarks</button>
            <button type="button" className="btn" disabled={!!busy} onClick={() => { setOverview(preview); setPreview(null); }}>Change options</button>
          </> : <button type="button" className="btn btnPrimary" disabled={!!busy || !!(options.destination.kind === "new" && !options.destination.name.trim())}
            onClick={review}>Review import</button>}
          <button type="button" className="btn" disabled={!!busy} onClick={() => {
            void request({ type: "stax/bookmark_cancel", token: source.token });
            setSource(null); setOverview(null); setPreview(null); setError(""); setStatus("");
          }}>Cancel import</button>
        </div>
      </>}
      {!source && result && !result.undone && <div className="bookmarkOptions" aria-label="Import result" role="status">
        <strong>{result.counts.eligible || result.counts.createdFolders ? "Import complete" : "There was nothing new to import"}</strong>
        <p>{result.counts.eligible.toLocaleString()} bookmarks imported · {result.counts.createdFolders.toLocaleString()} collections created · {result.counts.skippedDuplicates.toLocaleString()} duplicates skipped · {result.counts.unsupported.toLocaleString()} unsupported items skipped</p>
        {result.collectionId && <button type="button" className="btn" disabled={!!busy} onClick={async () => {
          const selection = await request({ type: "stax/set_selected_collection", id: result.collectionId! });
          if (selection.ok) {
            const opened = await request({ type: "stax/open_app" });
            if (!opened.ok) setError(opened.error);
          } else setError(selection.error);
        }}>Open collection</button>}
      </div>}
      {!source && canUndo && <div className="optionRow">
        <div className="optionHelp">Undo the latest import within seven days if its items are unchanged.</div>
        <button type="button" className="btn" disabled={!!busy} onClick={() => latest && undo(latest)}>Undo last bookmark import</button>
      </div>}
      {(busy || status) && <div role="status">{busy || status}</div>}
      {error && <div className="notice" role="alert">{error}</div>}
    </div>
  </section>;
}
