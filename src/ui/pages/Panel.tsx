import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useDraggable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { ActionsMenu, InlineRename } from "@/ui/ActionsMenu";
import type { ExportScope } from "@/shared/libraryExport";
import type { DuplicateScope } from "@/shared/duplicates";
import { alreadySaved } from "@/shared/messages";
import { Icon } from "@/ui/Icon";
import { useStaxStore } from "@/ui/store";
import type { Id } from "@/shared/types";
import { computeCollectionCounts, getCardIds, getChildCollectionIds } from "@/shared/stateOps";
import { useBlobUrl } from "@/ui/hooks/useBlobUrl";
import { useTabs } from "@/ui/hooks/useTabs";
import { searchState } from "@/ui/search";
import { exactUrlKey, getDomain, isHttpUrl } from "@/shared/url";
import { getChrome } from "@/shared/chrome";
import { putBlob } from "@/shared/blobDb";
import { readLocalStorageNumber, removeLocalStorage, writeLocalStorageNumber } from "@/ui/persist";

type OpenExport = (scope: ExportScope) => void;
type OpenDuplicates = (scope: DuplicateScope) => void;

type DragData =
  | { kind: "collection"; id: Id }
  | { kind: "collectionDrop"; id: Id }
  | { kind: "collectionBefore"; id: Id }
  | { kind: "collectionAfter"; id: Id }
  | { kind: "card"; id: Id }
  | { kind: "tab"; tabId: number; url: string; title: string }
  | { kind: "root" };

function dragId(kind: DragData["kind"], id?: string) {
  if (kind === "root") return "root-drop";
  if (kind === "collectionDrop") return `collection-drop:${id}`;
  if (kind === "collectionBefore") return `collection-before:${id}`;
  if (kind === "collectionAfter") return `collection-after:${id}`;
  return `${kind}:${id}`;
}

function parseDragId(id: unknown): DragData | null {
  if (typeof id !== "string") return null;
  if (id === "root-drop") return { kind: "root" };
  if (id.startsWith("collection-drop:")) {
    const colId = id.slice("collection-drop:".length);
    if (colId) return { kind: "collectionDrop", id: colId };
  }
  if (id.startsWith("collection-before:")) {
    const colId = id.slice("collection-before:".length);
    if (colId) return { kind: "collectionBefore", id: colId };
  }
  if (id.startsWith("collection-after:")) {
    const colId = id.slice("collection-after:".length);
    if (colId) return { kind: "collectionAfter", id: colId };
  }
  if (id.startsWith("tab:")) {
    const tabId = Number(id.slice("tab:".length));
    if (!Number.isFinite(tabId)) return null;
    return { kind: "tab", tabId, url: "", title: "" };
  }
  const [kind, rest] = id.split(":");
  if ((kind === "collection" || kind === "card") && rest) return { kind, id: rest };
  return null;
}

const collisionDetection: CollisionDetection = (args) => {
  const pointer = pointerWithin(args);
  if (pointer.length) return pointer;
  const rect = rectIntersection(args);
  if (rect.length) return rect;
  return closestCenter(args);
};

function CollectionIcon({ id }: { id: Id }) {
  const { state } = useStaxStore();
  const c = state.collectionsById[id];
  const imageUrl = useBlobUrl(c?.iconType === "image" ? c.iconValue : null);
  if (!c) return null;
  if (c.iconType === "image" && imageUrl) {
    return (
      <div className="collectionIcon" style={{ borderColor: "rgba(255,255,255,0.14)", background: c.color ?? undefined }}>
        <img src={imageUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </div>
    );
  }
  if (c.iconType === "emoji" && c.iconValue && !["📁", "📥", "📚"].includes(c.iconValue)) return <span className="collectionIcon" aria-hidden="true" style={{ background: c.color ?? undefined }}>{c.iconValue}</span>;
  return <span className="collectionIcon" aria-hidden="true" style={{ color: c.color ?? undefined }}><Icon name="folder" size={16} /></span>;
}

function CollectionRow({
  id,
  isExpanded,
  onSelect,
  setFolderExpanded,
  onExport,
  onDuplicates
}: {
  id: Id;
  isExpanded: boolean;
  onSelect: (id: Id, expand: boolean) => void;
  setFolderExpanded: (id: Id, open: boolean) => void;
  onExport: OpenExport;
  onDuplicates: OpenDuplicates;
}) {
  const { state, request, showToast } = useStaxStore();
  const selectedId = state.ui.selectedCollectionId;
  const col = state.collectionsById[id];
  const counts = computeCollectionCounts(state, id);

  const dropNest = useDroppable({ id: dragId("collectionDrop", id) });
  const dropBefore = useDroppable({ id: dragId("collectionBefore", id) });
  const dropAfter = useDroppable({ id: dragId("collectionAfter", id) });

  const sortable = useSortable({
    id: dragId("collection", id),
    data: { kind: "collection", id } satisfies DragData
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const positionMenu = () => {
      const anchor = menuWrapRef.current;
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const rect = anchor.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      const margin = 8;
      const below = rect.bottom + 6;
      const top = below + height <= window.innerHeight - margin ? below : rect.top - height - 6;
      menu.style.left = `${Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin))}px`;
      menu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => {
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const el = menuWrapRef.current;
      if (!el) return;
      if (e.target instanceof Node && (el.contains(e.target) || menuRef.current?.contains(e.target))) return;
      setMenuOpen(false);
    };
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
        menuWrapRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }
      if (e.key === "Tab") {
        setMenuOpen(false);
        menuWrapRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (!col) return null;

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    opacity: sortable.isDragging ? 0.65 : 1
  };

  return (
    <div ref={sortable.setNodeRef} style={style}>
      <div
        ref={dropBefore.setNodeRef}
        className={clsx("dropLine", dropBefore.isOver && "dropLineOver")}
      />
      <div
        className={clsx("collectionRow", isExpanded && "collectionRowExpanded", selectedId === id && "collectionRowSelected")}
        title={col.title}
        style={{
          outline: dropNest.isOver ? "2px solid rgba(96,165,250,0.55)" : "none",
          outlineOffset: 2,
          cursor: sortable.isDragging ? "grabbing" : "grab",
          touchAction: "auto"
        }}
        ref={dropNest.setNodeRef}
      >
        <button className="btn dragHandle" aria-label={`Reorder ${col.title}`} title="Reorder collection (Space to pick up, arrows to move)"
          {...sortable.attributes} {...sortable.listeners}><Icon name="grip" /></button>
        {renaming ? <InlineRename value={col.title} label="Rename folder" onCancel={() => setRenaming(false)} onSave={title => { request({ type: "stax/update_collection", id, patch: { title } }); setRenaming(false); }} /> : <button className="collectionSelect" onKeyDown={e => { if (e.key === "F2") { e.preventDefault(); setRenaming(true); } }} aria-current={selectedId === id ? "true" : undefined}
          aria-expanded={counts.childCount > 0 ? isExpanded : undefined}
          onClick={() => onSelect(id, counts.childCount > 0 && !isExpanded)}>
        <CollectionIcon id={id} />
        <span className="collectionLabel">{col.title}</span>
        {counts.total > 0 && <span className="pill">{counts.total}</span>}
        </button>}
        <div
          ref={menuWrapRef}
          className="menuWrap"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            className="btn"
            style={{ padding: "6px 8px" }}
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={`Actions for ${col.title}`}
            title="Collection actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            ⋯
          </button>
          {menuOpen && createPortal(
            <div ref={menuRef} className="contextMenu" role="menu" aria-label="Collection actions">
              {counts.childCount > 0 && <button className="contextMenuItem" role="menuitem" onClick={() => {
                setFolderExpanded(id, !isExpanded);
                setMenuOpen(false);
                menuWrapRef.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus();
              }}>{isExpanded ? "Collapse subfolders" : "Expand subfolders"}</button>}
              <button
                className="contextMenuItem"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setRenaming(true);
                }}
              >
                Rename…
              </button>
              <button
                className="contextMenuItem"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = "image/*";
                  input.onchange = async () => {
                    const file = input.files?.[0];
                    if (!file) return;
                    const key = `colicon:${id}:${crypto.randomUUID()}`;
                    try {
                      await putBlob(key, file);
                      await request({ type: "stax/update_collection", id, patch: { iconType: "image", iconValue: key } });
                    } catch {
                      showToast("Could not save the folder image.");
                    }
                  };
                  input.click();
                }}
              >
                Set image…
              </button>
              <button className="contextMenuItem" role="menuitem" onClick={async () => {
                setMenuOpen(false);
                const res = await request({ type: "stax/create_collection", parentId: id });
                if (res.ok) setFolderExpanded(id, true);
              }}>New subfolder</button>
              {col.parentId && <button className="contextMenuItem" role="menuitem" onClick={() => { setMenuOpen(false); request({ type: "stax/move_collection", id, newParentId: null, newIndex: null }); }}>Move to top level</button>}
              <button className="contextMenuItem" role="menuitem" onClick={() => { setMenuOpen(false); onExport({ kind: "collection", id, descendants: true }); }}>
                <Icon name="download" size={14} /> Export collection
              </button>
              <button className="contextMenuItem" role="menuitem" onClick={() => { setMenuOpen(false); onDuplicates({ collectionId: id, descendants: true }); }}>
                <Icon name="copy" size={14} /> Find duplicates
              </button>
              <div className="contextMenuSep" role="separator" />
              <button
                className="contextMenuItem contextMenuDanger"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  const sure = confirm(`Delete "${col.title}" and everything inside it?`);
                  if (!sure) return;
                  request({ type: "stax/delete_collection", id });
                }}
              >
                Delete…
              </button>
            </div>,
            document.body
          )}
        </div>
      </div>
      <div
        ref={dropAfter.setNodeRef}
        className={clsx("dropLine", dropAfter.isOver && "dropLineOver")}
      />
    </div>
  );
}

function CollectionList({
  parentId,
  expandedIds,
  onSelect,
  setFolderExpanded,
  onExport,
  onDuplicates
}: {
  parentId: Id | null;
  expandedIds: Set<Id>;
  onSelect: (id: Id, expand: boolean) => void;
  setFolderExpanded: (id: Id, open: boolean) => void;
  onExport: OpenExport;
  onDuplicates: OpenDuplicates;
}) {
  const { state } = useStaxStore();
  const ids = parentId ? getChildCollectionIds(state, parentId) : state.rootCollectionIds;

  return (
    <SortableContext items={ids.map((id) => dragId("collection", id))} strategy={verticalListSortingStrategy}>
      {ids.map((id) => {
        const childIds = getChildCollectionIds(state, id);
        const showChildren = expandedIds.has(id) && childIds.length > 0;
        return (
          <div className="collectionNode" key={id}>
            <CollectionRow id={id} isExpanded={showChildren} onSelect={onSelect} setFolderExpanded={setFolderExpanded} onExport={onExport} onDuplicates={onDuplicates} />
            {showChildren && (
              <div className="collectionBranch">
                <CollectionList parentId={id} expandedIds={expandedIds} onSelect={onSelect} setFolderExpanded={setFolderExpanded} onExport={onExport} onDuplicates={onDuplicates} />
              </div>
            )}
          </div>
        );
      })}
    </SortableContext>
  );
}

function CollectionContents({ collectionId, onSelectFolder, onExport }: { collectionId: Id; onSelectFolder: (id: Id) => void; onExport: OpenExport }) {
  const { state, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const batchSize = 180;
  const [visible, setVisible] = useState(batchSize);
  const childIds = getChildCollectionIds(state, collectionId);
  const cardIds = getCardIds(state, collectionId);
  const visibleIds = cardIds.slice(0, visible);
  const cards = visibleIds.flatMap((id) => {
    const card = state.cardsById[id];
    return card ? [card] : [];
  });

  return (
    <>
      {childIds.length > 0 && <section className="subfolders" aria-labelledby="subfolders-heading">
        <h2 id="subfolders-heading" className="eyebrow">Subfolders</h2>
        <ul className="subfolderList">
          {childIds.map(id => {
            const folder = state.collectionsById[id];
            if (!folder) return null;
            return <li key={id}>
              <button className="subfolderButton" title={folder.title} onClick={() => onSelectFolder(id)}>
                <CollectionIcon id={id} />
                <span className="subfolderTitle">{folder.title}</span>
              </button>
            </li>;
          })}
        </ul>
      </section>}
      {!childIds.length && !cards.length && <div className="emptyState"><div className="emptyIllustration" aria-hidden="true"><Icon name="layers" size={32} /></div><strong>Nothing here yet</strong>Save the tab you’re on, or drag a card here from another folder.<a href="options.html#bookmark-import" target="_blank">Import bookmarks</a></div>}
      {cards.length > 0 && <div className={clsx("cardsGrid", state.settings.ui.viewMode === "list" && "cardsList")}>
        <SortableContext items={visibleIds.map((id) => dragId("card", id))} strategy={rectSortingStrategy}>
          {cards.map((card) => (
            <CardTile
              key={card.id}
              id={card.id}
              onExport={onExport}
              onOpen={() => {
                if (!chromeApi) return;
                if (!isHttpUrl(card.url)) {
                  showToast(card.archivedBookmarklet ? "Archived bookmarklets are preserved in JSON backups." : "Unsupported URL (only http/https).");
                  return;
                }
                chromeApi.tabs.create({ url: card.url });
                request({ type: "stax/update_card", id: card.id, patch: { lastOpenedAt: Date.now() } });
              }}
            />
          ))}
        </SortableContext>
        {visibleIds.length < cardIds.length && <div className="moreCards">
          <span className="muted" role="status">Showing {visibleIds.length.toLocaleString()} of {cardIds.length.toLocaleString()}</span>
          <button className="btn" onClick={() => setVisible(count => count + batchSize)}>Show more cards</button>
        </div>}
      </div>}
    </>
  );
}

function CardTile({ id, onOpen, onExport }: { id: Id; onOpen: () => void; onExport: OpenExport }) {
  const { state, request, showToast } = useStaxStore();
  const [renaming, setRenaming] = useState(false);
  const card = state.cardsById[id];
  const thumbUrl = useBlobUrl(card?.thumbnailKey);
  const sortable = useSortable({ id: dragId("card", id), data: { kind: "card", id } satisfies DragData });
  if (!card) return null;

  const domain = getDomain(card.url) || "link";
  const label = card.archivedBookmarklet ? "Archived bookmarklet" : domain.replace(/^www\./, "");
  const initial = (label.slice(0, 1).toUpperCase() || "🔖") as string;
  const iconSrc = card.iconUrl || null;
  const screenshot = state.settings.capture.prefer === "screenshot" && thumbUrl;
  const dragRef = useRef({ x: 0, y: 0, moved: false, suppressClick: false });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    opacity: sortable.isDragging ? 0.65 : 1
  };

  return (
    <div
      ref={sortable.setNodeRef}
      style={style}
      className={clsx("card", screenshot && "cardWithPreview")}
      onPointerDown={(e) => {
        dragRef.current.x = e.clientX;
        dragRef.current.y = e.clientY;
        dragRef.current.moved = false;
      }}
      onPointerMove={(e) => {
        const dx = Math.abs(e.clientX - dragRef.current.x);
        const dy = Math.abs(e.clientY - dragRef.current.y);
        if (dx + dy > 6) dragRef.current.moved = true;
      }}
      onPointerUp={() => {
        if (dragRef.current.moved) dragRef.current.suppressClick = true;
      }}
      onClick={() => {
        if (dragRef.current.suppressClick) {
          dragRef.current.suppressClick = false;
          return;
        }
        onOpen();
      }}
      title={card.url}
    >
      {screenshot && <div className="cardPreview"><img src={screenshot} alt="" /></div>}
      <button className="btn dragHandle" aria-label={`Reorder ${card.title || "link"}`} title="Reorder card (Space to pick up, arrows to move)"
        onClick={(e) => e.stopPropagation()} {...sortable.attributes} {...sortable.listeners}><Icon name="grip" /></button>
      <div className="thumb">
        {iconSrc ? <img src={iconSrc} alt="" /> : <span className="thumbPlaceholder">{initial}</span>}
      </div>
      <div className="cardBody">
        <div className="cardText">
          {renaming ? <InlineRename value={card.title} label="Rename saved card" onCancel={() => setRenaming(false)} onSave={title => { request({ type: "stax/update_card", id, patch: { title } }); setRenaming(false); }} /> : <button className="cardTitle" onClick={e => { e.stopPropagation(); onOpen(); }} onKeyDown={e => { if (e.key === "F2") { e.preventDefault(); setRenaming(true); } }}>{card.title || "Untitled"}</button>}
          <div className="cardSubtitle">{label}</div>
        </div>
        <div className="cardActions">
          <ActionsMenu label={`Actions for ${card.title || "saved card"}`}>
            {!card.archivedBookmarklet && <button className="contextMenuItem" onClick={onOpen}><Icon name="open" size={14} /> Open in new tab</button>}
            <button className="contextMenuItem" onClick={() => setRenaming(true)}><Icon name="edit" size={14} /> Rename</button>
            <button className="contextMenuItem" onClick={() => onExport({ kind: "cards", ids: [id] })}><Icon name="download" size={14} /> Export card</button>
            <label className="moveCardLabel">Move to folder<select className="field" aria-label="Move card to folder" value={card.collectionId} onChange={async e => { const res = await request({ type: "stax/move_card", id, newCollectionId: e.target.value, newIndex: 0 }); showToast(res.ok ? "Card moved" : res.error); }}>{Object.values(state.collectionsById).map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
            <div className="contextMenuSep" />
            <button className="contextMenuItem contextMenuDanger" onClick={() => { if (confirm(`Delete “${card.title}”?`)) request({ type: "stax/delete_card", id }); }}><Icon name="trash" size={14} /> Delete</button>
          </ActionsMenu>
        </div>
      </div>
    </div>
  );
}

function TabsSection() {
  const [q, setQ] = useState("");
  const chromeApi = getChrome();
  const { state, request, showToast } = useStaxStore();
  const [savingAll, setSavingAll] = useState(false);
  const selected = state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const { filtered } = useTabs(q);
  const savedUrls = useMemo(() => new Set((selected ? getCardIds(state, selected) : []).map(id => exactUrlKey(state.cardsById[id]!.url))), [state, selected]);

  if (!chromeApi) {
    return <div className="muted">Tabs search is available when running as an extension.</div>;
  }

  return (
    <div>
      <input
        className="searchInput"
        type="search"
        aria-label="Search open tabs"
        placeholder="Search tabs…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ width: "100%", boxSizing: "border-box", borderRadius: 12 }}
      />
      <div className="tabsSummary"><span className="muted">{filtered.length} open tabs</span><button className="btn" disabled={!selected || savingAll || !filtered.length} onClick={async () => {
        if (!selected) return;
        setSavingAll(true);
        let count = 0;
        let duplicates = 0;
        let failure = "";
        try {
          for (const t of filtered) {
            const res = await request({ type: "stax/create_card", collectionId: selected, url: t.url, title: t.title });
            if (alreadySaved(res)) duplicates++;
            else if (res.ok) count++;
            else failure = res.error;
          }
          showToast(`${count} saved${duplicates ? ` · ${duplicates} already in this collection` : ""}${failure ? ` · ${failure}` : ""}`);
        } finally { setSavingAll(false); }
      }}>{savingAll ? "Saving…" : "Save all"}</button></div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {filtered.map((t) => (
          <TabRow key={t.id} tab={t} selectedCollectionId={selected} saved={savedUrls.has(exactUrlKey(t.url.trim()))} />
        ))}
        {filtered.length === 0 && <div className="muted">No matching tabs.</div>}
      </div>
    </div>
  );
}

function TabRow({
  tab,
  selectedCollectionId,
  saved
}: {
  tab: { id: number; title: string; url: string; favIconUrl: string | null };
  selectedCollectionId: Id | null;
  saved: boolean;
}) {
  const chromeApi = getChrome();
  const { request, showToast } = useStaxStore();
  const [saving, setSaving] = useState(false);
  const draggable = useDraggable({
    id: `tab:${tab.id}`,
    data: { kind: "tab", tabId: tab.id, url: tab.url, title: tab.title } satisfies DragData
  });

  return (
    <div
      ref={draggable.setNodeRef}
      className="collectionRow"
      style={{ cursor: "grab", opacity: draggable.isDragging ? 0.7 : 1 }}
      title="Drag this tab onto a collection to save"
    >
      <button className="btn dragHandle" aria-label={`Drag ${tab.title}`} {...draggable.attributes} {...draggable.listeners}><Icon name="grip" /></button>
      <div className="collectionIcon" style={{ borderRadius: 10 }}>
        {tab.favIconUrl ? (
          <img src={tab.favIconUrl} alt="" style={{ width: 16, height: 16, objectFit: "contain", display: "block" }} />
        ) : (
          "🌐"
        )}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{tab.title}</div>
        <div className="muted" style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {getDomain(tab.url)}
        </div>
      </div>
      <button
        className="btn"
        style={{ padding: "6px 8px" }}
        onClick={(e) => {
          e.stopPropagation();
          chromeApi?.tabs.update(tab.id, { active: true });
        }}
        aria-label={`Focus ${tab.title}`}
        onPointerDown={(e) => e.stopPropagation()}
        title="Focus tab"
      >
        <Icon name="arrow" size={14} />
      </button>
      <button
        className="btn btnPrimary"
        style={{ padding: "6px 8px" }}
        disabled={!selectedCollectionId || saving}
        onClick={async (e) => {
          e.stopPropagation(); if (!selectedCollectionId) return;
          setSaving(true);
          try {
            const res = await request({ type: "stax/create_card", collectionId: selectedCollectionId, url: tab.url, title: tab.title, allowDuplicate: saved });
            showToast(alreadySaved(res) ? "Already saved in this collection" : res.ok ? "Tab saved" : res.error);
          } finally { setSaving(false); }
        }}
        aria-label={saved ? `Save another copy of ${tab.title}` : `Save ${tab.title} to Stax`}
        onPointerDown={(e) => e.stopPropagation()}
        title={saved ? "Already saved in this collection. Save another copy" : "Save to Stax"}
      >
        <Icon name={saved ? "check" : "plus"} size={14} />
      </button>
    </div>
  );
}

function SearchResultsView({ query }: { query: string }) {
  const { state, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const results = useMemo(() => searchState(state, query), [state, query]);

  if (!results.cards.length && !results.collections.length) return <div className="emptyState"><div className="emptyIllustration"><Icon name="search" size={28} /></div><strong>No matches for “{query}”</strong>Try a shorter word or check the spelling.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div className="paneTitle">Collections</div>
        <div style={{ height: 8 }} />
        {results.collections.length === 0 && <div className="muted">No collections found.</div>}
        {results.collections.slice(0, 30).map((r) => (
          <button
            type="button"
            key={r.collection.id}
            className="collectionRow searchResult"
            onClick={() => request({ type: "stax/set_selected_collection", id: r.collection.id })}
            title={r.path}
          >
            <CollectionIcon id={r.collection.id} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.collection.title}</div>
              <div className="muted" style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {r.path}
              </div>
            </div>
          </button>
        ))}
      </div>

      <div>
        <div className="paneTitle">Cards</div>
        <div style={{ height: 8 }} />
        {results.cards.length === 0 && <div className="muted">No cards found.</div>}
        {results.cards.slice(0, 50).map((r) => (
          <button
            type="button"
            key={r.card.id}
            className="collectionRow searchResult"
            onClick={() => {
              if (!chromeApi) return;
              if (!isHttpUrl(r.card.url)) {
                showToast(r.card.archivedBookmarklet ? "Archived bookmarklets are preserved in JSON backups." : "Unsupported URL (only http/https).");
                return;
              }
              chromeApi.tabs.create({ url: r.card.url });
            }}
            title={r.card.url}
          >
            <div className="collectionIcon" style={{ borderRadius: 10 }}>
              {r.domain ? r.domain.slice(0, 1).toUpperCase() : "🔖"}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.card.title}</div>
              <div className="muted" style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {r.path} • {r.card.archivedBookmarklet ? "Archived bookmarklet" : r.domain}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

export function Panel({
  query,
  collectionsCollapsed,
  onExport,
  onDuplicates
}: {
  query: string;
  collectionsCollapsed: boolean;
  onExport: OpenExport;
  onDuplicates: OpenDuplicates;
}) {
  const { state, request, showToast, isExtension } = useStaxStore();
  const [expanded, setExpanded] = useState(() => new Set<Id>());
  const sidebarSelection = useRef<{ id: Id; expand: boolean } | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const leftWidthKey = "stax:panel:leftPaneWidth";
  const [leftPaneWidth, setLeftPaneWidth] = useState<number | null>(() => {
    const value = readLocalStorageNumber(leftWidthKey);
    return value != null && value >= 112 && value <= 680 ? Math.round(value) : null;
  });
  const [isResizing, setIsResizing] = useState(false);
  const [view, setView] = useState<"collections" | "tabs">("collections");
  const [newFolder, setNewFolder] = useState<"root" | "inside" | null>(null);
  const [folderName, setFolderName] = useState("");
  const { tabs } = useTabs("");
  const rootDrop = useDroppable({ id: dragId("root") });
  const [workspaceWidth, setWorkspaceWidth] = useState(window.innerWidth);
  useEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => { const entry = entries[0]; if (entry) setWorkspaceWidth(entry.contentRect.width); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [view, collectionsCollapsed]);
  const visibleTreeWidth = leftPaneWidth == null ? null : Math.min(leftPaneWidth, Math.max(112, workspaceWidth - 158));

  const selectedCollectionId = state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const selectedCollection = selectedCollectionId ? state.collectionsById[selectedCollectionId] : null;
  const parentCollection = selectedCollection?.parentId ? state.collectionsById[selectedCollection.parentId] : null;
  const selectedCounts = selectedCollectionId ? computeCollectionCounts(state, selectedCollectionId) : null;
  const showingSearch = Boolean(query.trim());

  useEffect(() => {
    const { collectionsById } = useStaxStore.getState().state;
    const next = new Set<Id>();
    let id = selectedCollectionId;
    if (id && sidebarSelection.current?.id === id) {
      if (!sidebarSelection.current.expand) id = collectionsById[id]?.parentId ?? null;
      sidebarSelection.current = null;
    }
    while (id) {
      next.add(id);
      id = collectionsById[id]?.parentId ?? null;
    }
    setExpanded(next);
  }, [selectedCollectionId, state.ui.selectedCollectionId]);

  const setFolderExpanded = (id: Id, open: boolean) => {
    setExpanded((prev) => {
      if (prev.has(id) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectFolderFromSidebar = async (id: Id, expand: boolean) => {
    if (id === selectedCollectionId) {
      setFolderExpanded(id, expand);
      if (id === state.ui.selectedCollectionId && !sidebarSelection.current) return;
    }
    const selection = { id, expand };
    sidebarSelection.current = selection;
    const response = await request({ type: "stax/set_selected_collection", id });
    if (!response.ok && sidebarSelection.current === selection) sidebarSelection.current = null;
  };

  const openFolderFromContents = async (id: Id) => {
    const response = await request({ type: "stax/set_selected_collection", id });
    if (response.ok) headingRef.current?.focus();
  };

  const sensors = useSensors(
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    useSensor(PointerSensor, { activationConstraint: { distance: 3 } }),
    useSensor(MouseSensor, { activationConstraint: { distance: 3 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } })
  );

  const onDragEnd = async (event: DragEndEvent) => {
    const active = parseDragId(event.active.id);
    const over = parseDragId(event.over?.id);
    if (!active || !over) return;

    if (active.kind === "collection") {
      const activeCol = state.collectionsById[active.id];
      if (!activeCol) return;

      if (over.kind === "root") {
        request({ type: "stax/move_collection", id: active.id, newParentId: null, newIndex: 0 });
        return;
      }

      if (over.kind === "collectionDrop") {
        if (over.id === active.id) return;
        const result = await request({ type: "stax/move_collection", id: active.id, newParentId: over.id, newIndex: null });
        if (result.ok) setFolderExpanded(over.id, true);
        return;
      }

      if (over.kind === "collectionBefore" || over.kind === "collectionAfter") {
        const overCol = state.collectionsById[over.id];
        if (!overCol) return;
        const newParentId = overCol.parentId;
        const siblings = newParentId ? getChildCollectionIds(state, newParentId) : state.rootCollectionIds;
        const overIndex = siblings.indexOf(over.id);
        if (overIndex === -1) return;
        const activeIndex = siblings.indexOf(active.id);
        let newIndex = overIndex + (over.kind === "collectionAfter" ? 1 : 0);
        if (activeIndex !== -1 && activeIndex < newIndex) newIndex -= 1;
        const result = await request({ type: "stax/move_collection", id: active.id, newParentId, newIndex });
        if (result.ok && newParentId) setFolderExpanded(newParentId, true);
        return;
      }

      if (over.kind === "collection") {
        if (over.id === active.id) return;
        const overCol = state.collectionsById[over.id];
        if (!overCol) return;

        if (overCol.parentId === activeCol.parentId) {
          const siblings = activeCol.parentId ? getChildCollectionIds(state, activeCol.parentId) : state.rootCollectionIds;
          const newIndex = siblings.indexOf(over.id);
          request({ type: "stax/move_collection", id: active.id, newParentId: activeCol.parentId, newIndex });
          return;
        }

        const result = await request({ type: "stax/move_collection", id: active.id, newParentId: over.id, newIndex: null });
        if (result.ok) setFolderExpanded(over.id, true);
        return;
      }
    }

    if (active.kind === "card") {
      const card = state.cardsById[active.id];
      if (!card) return;

      if (over.kind === "collectionDrop") {
        if (card.collectionId === over.id) return;
        request({ type: "stax/move_card", id: active.id, newCollectionId: over.id, newIndex: 0 });
        return;
      }

      if (over.kind === "collection") {
        if (card.collectionId === over.id) return;
        request({ type: "stax/move_card", id: active.id, newCollectionId: over.id, newIndex: 0 });
        return;
      }

      if (over.kind === "card") {
        const overCard = state.cardsById[over.id];
        if (!overCard) return;
        if (overCard.collectionId !== card.collectionId) return;
        const ids = getCardIds(state, card.collectionId);
        const newIndex = ids.indexOf(over.id);
        request({ type: "stax/move_card", id: active.id, newCollectionId: card.collectionId, newIndex });
        return;
      }
    }

    if (active.kind === "tab") {
      const data = event.active.data.current as DragData | undefined;
      if (!data || data.kind !== "tab") return;
      if (over.kind === "collectionDrop" || over.kind === "collection") {
        const result = await request({ type: "stax/create_card", collectionId: over.id, url: data.url, title: data.title });
        showToast(alreadySaved(result) ? "Already saved in this collection" : result.ok ? "Saved" : result.error);
        return;
      }
      if (over.kind === "collectionBefore" || over.kind === "collectionAfter") {
        if (!state.collectionsById[over.id]) return;
        const result = await request({ type: "stax/create_card", collectionId: over.id, url: data.url, title: data.title });
        showToast(alreadySaved(result) ? "Already saved in this collection" : result.ok ? "Saved" : result.error);
        return;
      }
    }
  };

  const rightTitle = showingSearch ? "Search results" : selectedCollection?.title ?? "Cards";
  const cardCount = selectedCounts?.cardCount ?? 0;
  const childCount = selectedCounts?.childCount ?? 0;
  const countLabel = showingSearch ? "Search" : childCount && !cardCount
    ? `${childCount} ${childCount === 1 ? "folder" : "folders"}`
    : `${cardCount} ${cardCount === 1 ? "card" : "cards"}`;

  const maxTreeWidth = () => Math.max(112, (layoutRef.current?.clientWidth ?? 400) - 158);
  const clampTreeWidth = (clientX: number) => Math.min(maxTreeWidth(), Math.max(112, Math.round(clientX - (layoutRef.current?.getBoundingClientRect().left ?? 0))));
  const resizeCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => resizeCleanup.current?.(), []);
  const startResize: React.PointerEventHandler<HTMLDivElement> = e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    resizeCleanup.current?.();
    let size = clampTreeWidth(e.clientX);
    setLeftPaneWidth(size); setIsResizing(true);
    document.documentElement.style.cursor = "col-resize";
    document.documentElement.style.userSelect = "none";
    const move = (event: PointerEvent) => { event.preventDefault(); size = clampTreeWidth(event.clientX); setLeftPaneWidth(size); };
    const cleanup = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); window.removeEventListener("pointercancel", finish);
      document.documentElement.style.cursor = ""; document.documentElement.style.userSelect = "";
    };
    const finish = () => { cleanup(); setIsResizing(false); writeLocalStorageNumber(leftWidthKey, size); resizeCleanup.current = null; };
    resizeCleanup.current = cleanup;
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", finish); window.addEventListener("pointercancel", finish);
  };
  const resetResize = () => { setLeftPaneWidth(null); removeLocalStorage(leftWidthKey); };
  const onSplitterKeyDown: React.KeyboardEventHandler<HTMLDivElement> = e => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const current = leftPaneWidth ?? layoutRef.current?.querySelector(".leftPane")?.clientWidth ?? 124;
    const step = e.shiftKey ? 32 : 16;
    const next = e.key === "Home" ? 112 : e.key === "End" ? maxTreeWidth() : Math.min(maxTreeWidth(), Math.max(112, current + (e.key === "ArrowLeft" ? -step : step)));
    setLeftPaneWidth(next); writeLocalStorageNumber(leftWidthKey, next);
  };

  return (
    <DndContext sensors={sensors} onDragEnd={onDragEnd} collisionDetection={collisionDetection}>
      <SaveBar />
      <div className="viewTabs" role="tablist" aria-label="Library views" onKeyDown={e => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault(); const next = view === "collections" ? "tabs" : "collections"; setView(next);
          e.currentTarget.querySelector<HTMLButtonElement>(`#view-${next}`)?.focus();
        }
      }}>
        <button id="view-collections" role="tab" aria-selected={view === "collections"} tabIndex={view === "collections" ? 0 : -1} aria-controls="collections-view" onClick={() => setView("collections")}><Icon name="layers" />Collections</button>
        <button id="view-tabs" role="tab" aria-selected={view === "tabs"} tabIndex={view === "tabs" ? 0 : -1} aria-controls="tabs-view" onClick={() => setView("tabs")}><Icon name="sidebar" />Open tabs <span className="pill">{tabs.length}</span></button>
      </div>
      {view === "tabs" ? <div className="tabsView" id="tabs-view" role="tabpanel" aria-labelledby="view-tabs"><TabsSection /></div> : <>
      {newFolder && <form className="inlineForm folderForm" onSubmit={async e => {
        e.preventDefault(); if (!folderName.trim()) return;
        const parentId = newFolder === "inside" ? selectedCollectionId : null;
        const res = await request({ type: "stax/create_collection", parentId, title: folderName.trim() });
        if (res.ok) { setNewFolder(null); setFolderName(""); if (parentId) setFolderExpanded(parentId, true); }
        showToast(res.ok ? "Folder created" : res.error);
      }} onKeyDown={e => { if (e.key === "Escape") setNewFolder(null); }}>
        <label htmlFor="folder-name">New folder</label>
        <input autoFocus id="folder-name" className="field" placeholder="Folder name" value={folderName} onChange={e => setFolderName(e.target.value)} required maxLength={200} />
        <select className="field" aria-label="Folder location" value={newFolder} onChange={e => setNewFolder(e.target.value as "root" | "inside")}><option value="root">Top level</option><option value="inside" disabled={!selectedCollectionId}>Inside {selectedCollection?.title ?? "selected folder"}</option></select>
        <div className="row"><button className="btn" type="button" onClick={() => setNewFolder(null)}>Cancel</button><button className="btn btnPrimary" type="submit" disabled={!isExtension}>Create folder</button></div>
      </form>}
      <div role="tabpanel" id="collections-view" aria-labelledby="view-collections" className={clsx("layout", collectionsCollapsed && "layoutCollapsed")} ref={layoutRef}
        style={visibleTreeWidth != null ? { "--leftPaneWidth": `${visibleTreeWidth}px` } as React.CSSProperties : undefined}>
        {!collectionsCollapsed && <>
          <aside className="leftPane" aria-label="Folders">
            <div className="paneHeader" ref={rootDrop.setNodeRef} title="Drop a collection here to move it to the top level" style={{ outline: rootDrop.isOver ? "2px dashed var(--accent)" : undefined }}>
              <span className="eyebrow">Folders</span><button className="iconBtn" disabled={!isExtension} aria-label="New folder" title="New folder" onClick={() => { setNewFolder("root"); setFolderName(""); }}><Icon name="plus" /></button>
            </div>
            <div className="paneBody paneBodyFill"><CollectionList parentId={null} expandedIds={expanded} onSelect={selectFolderFromSidebar} setFolderExpanded={setFolderExpanded} onExport={onExport} onDuplicates={onDuplicates} /></div>
            <div className="treeFooter"><span className="statusDot" />Stored on this device</div>
          </aside>
          <div className={clsx("splitter", isResizing && "splitterDragging")} role="separator" aria-orientation="vertical" aria-valuenow={visibleTreeWidth ?? 124} aria-valuemin={112} aria-label="Resize folder tree" tabIndex={0} onPointerDown={startResize} onDoubleClick={resetResize} onKeyDown={onSplitterKeyDown} title="Drag to resize · Double-click to reset" />
        </>}
        <section className="rightPane" aria-labelledby="collection-heading">
          <div className="paneHeader cardsHeader"><div className="collectionHeading">
            {!showingSearch && parentCollection && <button className="breadcrumb" title={parentCollection.title} aria-label={`Open parent folder ${parentCollection.title}`} onClick={() => void openFolderFromContents(parentCollection.id)}><Icon name="folder" size={14} /><span>{parentCollection.title}</span></button>}
            <h1 id="collection-heading" className="paneTitle" ref={headingRef} tabIndex={-1}>{rightTitle}</h1></div>
            <div className="row"><span className="cardCount">{countLabel}</span><button className="iconBtn" aria-label="New subfolder" title="New subfolder" disabled={!isExtension || !selectedCollectionId} onClick={() => { setNewFolder("inside"); setFolderName(""); }}><Icon name="plus" size={15} /></button></div>
          </div>
          <div className="paneBody paneBodyFill" key={showingSearch ? undefined : selectedCollectionId}>
            {showingSearch ? <SearchResultsView query={query} /> : selectedCollectionId ? <CollectionContents collectionId={selectedCollectionId} onSelectFolder={openFolderFromContents} onExport={onExport} /> : <div className="emptyState"><Icon name="layers" size={32} /><strong>A home for your good finds.</strong>Create a folder to get started.<button className="btn btnPrimary" disabled={!isExtension} onClick={() => setNewFolder("root")}>Create a folder</button></div>}
          </div>
        </section>
      </div></>}
    </DndContext>
  );
}

function SaveBar() {
  const { state, request, showToast, isExtension } = useStaxStore();
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [repeat, setRepeat] = useState<{ target: Id; url: string | null } | null>(null);
  const target = state.ui.selectedCollectionId ?? state.rootCollectionIds[0];
  const canRepeat = repeat?.target === target && (repeat?.url === null || (adding && repeat?.url === url));
  const act = async (add = false, allowDuplicate = false) => {
    if (!target) return;
    setBusy(true);
    try {
      const res = await request(add ? { type: "stax/create_card", collectionId: target, url, allowDuplicate } : { type: "stax/save_current_tab", collectionId: target, allowDuplicate });
      const duplicate = alreadySaved(res);
      showToast(duplicate ? "Already saved in this collection" : res.ok ? "Saved to your collection" : res.error);
      setRepeat(duplicate ? { target, url: add ? url : null } : null);
      if (res.ok && !duplicate && add) { setUrl(""); setAdding(false); }
    } finally { setBusy(false); }
  };
  return <>
    <div className="saveBar"><label className="saveTarget"><span>Save to</span><Icon name="folder" size={14} /><select aria-label="Save destination" value={target ?? ""} disabled={!isExtension || busy} onChange={e => request({ type: "stax/set_selected_collection", id: e.target.value })}>{Object.values(state.collectionsById).map(c => <option value={c.id} key={c.id}>{c.parentId ? (state.collectionsById[c.parentId]?.title ?? "") + " / " : ""}{c.title}</option>)}</select></label>
      <button className="btn btnPrimary" disabled={!isExtension || !target || busy} onClick={() => act()} title="Save the current tab (Ctrl+Shift+S)"><Icon name="plus" size={14} />{busy ? "Saving…" : "Save tab"}</button>
      <button className="btn" aria-expanded={adding} aria-controls="add-url-form" disabled={!isExtension || !target || busy} onClick={() => setAdding(!adding)}>Add URL</button>
      {canRepeat && <button className="btn" disabled={busy} onClick={() => act(repeat?.url !== null, true)}>Save another copy</button>}
    </div>
    {adding && <form className="inlineForm" id="add-url-form" onSubmit={e => { e.preventDefault(); act(true); }} onKeyDown={e => { if (e.key === "Escape") setAdding(false); }}><input className="field" type="url" autoFocus required placeholder="https://example.com" aria-label="URL to save" value={url} onChange={e => setUrl(e.target.value)} /><button className="btn btnPrimary" disabled={busy}>Add</button><button className="btn" type="button" onClick={() => setAdding(false)}>Cancel</button></form>}
  </>;
}
