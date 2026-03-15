import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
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
import { SortableContext, rectSortingStrategy, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { useStaxStore } from "@/ui/store";
import type { Id } from "@/shared/types";
import { computeCollectionCounts, getCardIds, getChildCollectionIds } from "@/shared/stateOps";
import { useBlobUrl } from "@/ui/hooks/useBlobUrl";
import { useTabs } from "@/ui/hooks/useTabs";
import { searchState } from "@/ui/search";
import { getDomain, isHttpUrl } from "@/shared/url";
import { getChrome } from "@/shared/chrome";
import { putBlob } from "@/shared/blobDb";
import { readLocalStorageNumber, removeLocalStorage, writeLocalStorageNumber } from "@/ui/persist";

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
      <div className="collectionIcon" style={{ borderColor: "rgba(255,255,255,0.14)", background: c.color }}>
        <img src={imageUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </div>
    );
  }
  if (c.iconType === "emoji" && c.iconValue) return <div className="collectionIcon" style={{ background: c.color }}>{c.iconValue}</div>;
  return <div className="collectionIcon" style={{ background: c.color }}>📁</div>;
}

function TreeGuide({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  const pipes = Array.from({ length: Math.max(0, depth - 1) });
  return (
    <div className="treeGuide" aria-hidden="true">
      {pipes.map((_, i) => (
        <span key={i} className="treeGuidePipe" />
      ))}
      <span className="treeGuideElbow" />
    </div>
  );
}

function CollectionRow({
  id,
  depth,
  expandedIds,
  toggleExpanded
}: {
  id: Id;
  depth: number;
  expandedIds: Set<Id>;
  toggleExpanded: (id: Id) => void;
}) {
  const { state, request } = useStaxStore();
  const selectedId = state.ui.selectedCollectionId;
  const col = state.collectionsById[id];
  const childIds = getChildCollectionIds(state, id);
  const hasChildren = childIds.length > 0;
  const isExpanded = expandedIds.has(id);
  const counts = computeCollectionCounts(state, id);

  const dropNest = useDroppable({ id: dragId("collectionDrop", id) });
  const dropBefore = useDroppable({ id: dragId("collectionBefore", id) });
  const dropAfter = useDroppable({ id: dragId("collectionAfter", id) });

  const sortable = useSortable({
    id: dragId("collection", id),
    data: { kind: "collection", id } satisfies DragData
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const el = menuWrapRef.current;
      if (!el) return;
      if (e.target instanceof Node && el.contains(e.target)) return;
      setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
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
        style={{ marginLeft: depth * 12 }}
      />
      <div
        className={clsx("collectionRow", selectedId === id && "collectionRowSelected")}
        onClick={() => request({ type: "stax/set_selected_collection", id })}
        title={col.title}
        style={{
          outline: dropNest.isOver ? "2px solid rgba(96,165,250,0.55)" : "none",
          outlineOffset: 2,
          cursor: sortable.isDragging ? "grabbing" : "grab",
          touchAction: "none"
        }}
        ref={dropNest.setNodeRef}
        {...sortable.attributes}
        {...sortable.listeners}
      >
        <TreeGuide depth={depth} />
        {hasChildren ? (
          <div
            className="treeChevron"
            onClick={(e) => {
              e.stopPropagation();
              toggleExpanded(id);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title={isExpanded ? "Collapse" : "Expand"}
          >
            {isExpanded ? "▾" : "▸"}
          </div>
        ) : (
          <div className="collectionIndent" />
        )}
        <CollectionIcon id={id} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{col.title}</div>
            {counts.total > 0 && <span className="pill">{counts.total}</span>}
          </div>
        </div>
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
            title="Collection actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="contextMenu" role="menu" aria-label="Collection actions">
              <button
                className="contextMenuItem"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  const title = prompt("Rename collection", col.title);
                  if (title == null) return;
                  request({ type: "stax/update_collection", id, patch: { title } });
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
                    const key = `colicon:${id}:${Date.now()}`;
                    await putBlob(key, file);
                    request({ type: "stax/update_collection", id, patch: { iconType: "image", iconValue: key } });
                  };
                  input.click();
                }}
              >
                Set image…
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
            </div>
          )}
        </div>
      </div>
      <div
        ref={dropAfter.setNodeRef}
        className={clsx("dropLine", dropAfter.isOver && "dropLineOver")}
        style={{ marginLeft: depth * 12 }}
      />
    </div>
  );
}

function CollectionList({
  parentId,
  depth,
  expandedIds,
  toggleExpanded
}: {
  parentId: Id | null;
  depth: number;
  expandedIds: Set<Id>;
  toggleExpanded: (id: Id) => void;
}) {
  const { state } = useStaxStore();
  const ids = parentId ? getChildCollectionIds(state, parentId) : state.rootCollectionIds;

  return (
    <SortableContext items={ids.map((id) => dragId("collection", id))} strategy={verticalListSortingStrategy}>
      {ids.map((id) => {
        const childIds = getChildCollectionIds(state, id);
        const showChildren = expandedIds.has(id) && childIds.length > 0;
        return (
          <React.Fragment key={id}>
            <CollectionRow id={id} depth={depth} expandedIds={expandedIds} toggleExpanded={toggleExpanded} />
            {showChildren && (
              <CollectionList parentId={id} depth={depth + 1} expandedIds={expandedIds} toggleExpanded={toggleExpanded} />
            )}
          </React.Fragment>
        );
      })}
    </SortableContext>
  );
}

function CardsGrid({ collectionId }: { collectionId: Id }) {
  const { state, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const cardIds = getCardIds(state, collectionId);
  const cards = cardIds.flatMap((id) => {
    const card = state.cardsById[id];
    return card ? [card] : [];
  });

  return (
    <div className="cardsGrid">
      <SortableContext items={cardIds.map((id) => dragId("card", id))} strategy={rectSortingStrategy}>
        {cards.map((card) => (
          <CardTile
            key={card.id}
            id={card.id}
            onOpen={() => {
              if (!chromeApi) return;
              if (!isHttpUrl(card.url)) {
                showToast("Unsupported URL (only http/https).");
                return;
              }
              chromeApi.tabs.create({ url: card.url });
              request({ type: "stax/update_card", id: card.id, patch: { lastOpenedAt: Date.now() } });
            }}
          />
        ))}
      </SortableContext>
    </div>
  );
}

function CardTile({ id, onOpen }: { id: Id; onOpen: () => void }) {
  const { state, request } = useStaxStore();
  const chromeApi = getChrome();
  const card = state.cardsById[id];
  const thumbUrl = useBlobUrl(card?.thumbnailKey);
  const sortable = useSortable({ id: dragId("card", id), data: { kind: "card", id } satisfies DragData });
  if (!card) return null;

  const domain = getDomain(card.url) || "link";
  const label = domain.replace(/^www\./, "");
  const initial = (label.slice(0, 1).toUpperCase() || "🔖") as string;
  const iconSrc = thumbUrl || card.iconUrl || null;
  const dragRef = useRef({ x: 0, y: 0, moved: false, suppressClick: false });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    opacity: sortable.isDragging ? 0.65 : 1
  };

  return (
    <div
      ref={sortable.setNodeRef}
      style={{ ...style, cursor: "grab", touchAction: "none" }}
      className="card"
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
      {...sortable.attributes}
      {...sortable.listeners}
    >
      <div className="thumb">
        {iconSrc ? <img src={iconSrc} alt="" /> : <span className="thumbPlaceholder">{initial}</span>}
      </div>
      <div className="cardBody">
        <div className="cardText">
          <div className="cardTitle">{card.title || "Untitled"}</div>
          <div className="cardSubtitle">{label}</div>
        </div>
        <div className="cardActions">
          <button
            className="btn btnPrimary"
            style={{ padding: "6px 8px" }}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="Open"
          >
            ↗
          </button>
          <button
            className="btn"
            style={{ padding: "6px 8px" }}
            onClick={(e) => {
              e.stopPropagation();
              const title = prompt("Edit title", card.title);
              if (title == null) return;
              request({ type: "stax/update_card", id, patch: { title } });
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="Edit"
          >
            ✎
          </button>
          <button
            className="btn"
            style={{ padding: "6px 8px", borderColor: "rgba(251,113,133,0.35)" }}
            onClick={(e) => {
              e.stopPropagation();
              request({ type: "stax/delete_card", id });
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="Delete"
          >
            🗑
          </button>
        </div>
      </div>
    </div>
  );
}

function TabsSection() {
  const [q, setQ] = useState("");
  const chromeApi = getChrome();
  const { state, request } = useStaxStore();
  const selected = state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const { filtered } = useTabs(q);

  if (!chromeApi) {
    return <div className="muted">Tabs search is available when running as an extension.</div>;
  }

  return (
    <div>
      <input
        className="searchInput"
        placeholder="Search tabs…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ width: "100%", boxSizing: "border-box", borderRadius: 12 }}
      />
      <div style={{ height: 10 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {filtered.slice(0, 30).map((t) => (
          <TabRow key={t.id} tab={t} selectedCollectionId={selected} />
        ))}
        {filtered.length === 0 && <div className="muted">No matching tabs.</div>}
      </div>
    </div>
  );
}

function TabRow({
  tab,
  selectedCollectionId
}: {
  tab: { id: number; title: string; url: string; favIconUrl: string | null };
  selectedCollectionId: Id | null;
}) {
  const chromeApi = getChrome();
  const { request } = useStaxStore();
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
      {...draggable.attributes}
      {...draggable.listeners}
    >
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
        title="Focus tab"
      >
        ⤴
      </button>
      <button
        className="btn btnPrimary"
        style={{ padding: "6px 8px" }}
        onClick={(e) => {
          e.stopPropagation();
          if (!selectedCollectionId) return;
          chromeApi?.tabs.update(tab.id, { active: true }, () => {
            request({ type: "stax/save_current_tab", collectionId: selectedCollectionId });
          });
        }}
        title="Save to Stax"
      >
        ＋
      </button>
    </div>
  );
}

function SearchResultsView({ query }: { query: string }) {
  const { state, request, showToast } = useStaxStore();
  const chromeApi = getChrome();
  const results = useMemo(() => searchState(state, query), [state, query]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div className="paneTitle">Collections</div>
        <div style={{ height: 8 }} />
        {results.collections.length === 0 && <div className="muted">No collections found.</div>}
        {results.collections.slice(0, 30).map((r) => (
          <div
            key={r.collection.id}
            className="collectionRow"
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
          </div>
        ))}
      </div>

      <div>
        <div className="paneTitle">Cards</div>
        <div style={{ height: 8 }} />
        {results.cards.length === 0 && <div className="muted">No cards found.</div>}
        {results.cards.slice(0, 50).map((r) => (
          <div
            key={r.card.id}
            className="collectionRow"
            onClick={() => {
              if (!chromeApi) return;
              if (!isHttpUrl(r.card.url)) {
                showToast("Unsupported URL (only http/https).");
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
                {r.path} • {r.domain}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Panel({
  query,
  appMode,
  collectionsCollapsed
}: {
  query: string;
  appMode?: boolean;
  collectionsCollapsed: boolean;
}) {
  const { state, request, showToast, isExtension } = useStaxStore();
  const [expanded, setExpanded] = useState<Set<Id>>(() => new Set(state.ui.expandedCollectionIds));
  const chromeApi = getChrome();
  const layoutRef = useRef<HTMLDivElement | null>(null);

  const leftWidthKey = "stax:panel:leftPaneWidth";
  const topHeightKey = "stax:panel:topPaneHeight";
  const [leftPaneWidth, setLeftPaneWidth] = useState<number | null>(() => {
    const value = readLocalStorageNumber(leftWidthKey);
    if (value == null) return null;
    if (value < 220 || value > 680) return null;
    return Math.round(value);
  });
  const [topPaneHeight, setTopPaneHeight] = useState<number | null>(() => {
    const value = readLocalStorageNumber(topHeightKey);
    if (value == null) return null;
    if (value < 220 || value > 720) return null;
    return Math.round(value);
  });
  const [isVertical, setIsVertical] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const rootDrop = useDroppable({ id: dragId("root") });

  const selectedCollectionId = state.ui.selectedCollectionId ?? state.rootCollectionIds[0] ?? null;
  const selectedCollection = selectedCollectionId ? state.collectionsById[selectedCollectionId] : null;

  useEffect(() => {
    const mql = window.matchMedia("(max-width: 720px)");
    const update = () => setIsVertical(mql.matches);
    update();
    if (mql.addEventListener) {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  const expandedIds = useMemo(() => expanded, [expanded]);
  const toggleExpanded = (id: Id) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 3 } }),
    useSensor(MouseSensor, { activationConstraint: { distance: 3 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } })
  );

  const onDragEnd = (event: DragEndEvent) => {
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
        request({ type: "stax/move_collection", id: active.id, newParentId: over.id, newIndex: null });
        setExpanded((prev) => new Set(prev).add(over.id));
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
        request({ type: "stax/move_collection", id: active.id, newParentId, newIndex });
        if (newParentId) setExpanded((prev) => new Set(prev).add(newParentId));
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

        request({ type: "stax/move_collection", id: active.id, newParentId: over.id, newIndex: null });
        setExpanded((prev) => new Set(prev).add(over.id));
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
        request({ type: "stax/create_card", collectionId: over.id, url: data.url, title: data.title });
        showToast("Saved");
        return;
      }
      if (over.kind === "collectionBefore" || over.kind === "collectionAfter") {
        if (!state.collectionsById[over.id]) return;
        request({ type: "stax/create_card", collectionId: over.id, url: data.url, title: data.title });
        showToast("Saved");
        return;
      }
    }
  };

  const rightTitle = query.trim()
    ? `Search results`
    : selectedCollection
      ? selectedCollection.title
      : "Cards";

  const clampLeftPaneWidth = (clientX: number) => {
    const el = layoutRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const splitterWidth = 12;
    const minLeft = 220;
    const minRight = 280;
    const maxLeft = Math.max(minLeft, Math.floor(rect.width - minRight - splitterWidth));
    const raw = Math.round(clientX - rect.left);
    return Math.min(maxLeft, Math.max(minLeft, raw));
  };

  const clampTopPaneHeight = (clientY: number) => {
    const el = layoutRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const splitterHeight = 12;
    const minTop = 220;
    const minBottom = 260;
    const maxTop = Math.max(minTop, Math.floor(rect.height - minBottom - splitterHeight));
    const raw = Math.round(clientY - rect.top);
    return Math.min(maxTop, Math.max(minTop, raw));
  };

  const startResize: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget;
    const initial = isVertical ? clampTopPaneHeight(e.clientY) : clampLeftPaneWidth(e.clientX);
    if (initial != null) {
      if (isVertical) setTopPaneHeight(initial);
      else setLeftPaneWidth(initial);
    }

    setIsResizing(true);
    document.documentElement.style.cursor = isVertical ? "row-resize" : "col-resize";
    document.documentElement.style.userSelect = "none";

    let lastSize = initial;

    const onMove = (ev: PointerEvent) => {
      ev.preventDefault();
      const next = isVertical ? clampTopPaneHeight(ev.clientY) : clampLeftPaneWidth(ev.clientX);
      if (next == null) return;
      lastSize = next;
      if (isVertical) setTopPaneHeight(next);
      else setLeftPaneWidth(next);
    };

    const onUp = (ev: PointerEvent) => {
      ev.preventDefault();
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      setIsResizing(false);
      document.documentElement.style.cursor = "";
      document.documentElement.style.userSelect = "";
      if (lastSize != null) writeLocalStorageNumber(isVertical ? topHeightKey : leftWidthKey, lastSize);
    };

    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  };

  const resetResize = () => {
    if (isVertical) {
      setTopPaneHeight(null);
      removeLocalStorage(topHeightKey);
    } else {
      setLeftPaneWidth(null);
      removeLocalStorage(leftWidthKey);
    }
  };

  const onSplitterKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (e) => {
    const ok =
      (!isVertical && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End")) ||
      (isVertical && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Home" || e.key === "End"));
    if (!ok) return;
    e.preventDefault();
    e.stopPropagation();

    const el = layoutRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const splitterSize = 12;

    const step = e.shiftKey ? 32 : 16;
    if (!isVertical) {
      const minLeft = 220;
      const minRight = 280;
      const maxLeft = Math.max(minLeft, Math.floor(rect.width - minRight - splitterSize));
      const current = leftPaneWidth ?? Math.round(Math.min(maxLeft, Math.max(minLeft, rect.width * 0.35)));
      const next =
        e.key === "ArrowLeft" ? Math.max(minLeft, current - step)
        : e.key === "ArrowRight" ? Math.min(maxLeft, current + step)
        : e.key === "Home" ? minLeft
        : maxLeft;
      setLeftPaneWidth(next);
      writeLocalStorageNumber(leftWidthKey, next);
      return;
    }

    const minTop = 220;
    const minBottom = 260;
    const maxTop = Math.max(minTop, Math.floor(rect.height - minBottom - splitterSize));
    const current = topPaneHeight ?? Math.round(Math.min(maxTop, Math.max(minTop, rect.height * 0.40)));
    const next =
      e.key === "ArrowUp" ? Math.max(minTop, current - step)
      : e.key === "ArrowDown" ? Math.min(maxTop, current + step)
      : e.key === "Home" ? minTop
      : maxTop;
    setTopPaneHeight(next);
    writeLocalStorageNumber(topHeightKey, next);
  };

  return (
    <DndContext sensors={sensors} onDragEnd={onDragEnd} collisionDetection={collisionDetection}>
      <div
        className={clsx("layout", collectionsCollapsed && "layoutCollapsed")}
        ref={layoutRef}
        style={(() => {
          const style: React.CSSProperties = {};
          if (leftPaneWidth != null) (style as Record<string, string>)["--leftPaneWidth"] = `${leftPaneWidth}px`;
          if (topPaneHeight != null) (style as Record<string, string>)["--topPaneHeight"] = `${topPaneHeight}px`;
          return style;
        })()}
      >
        {!collectionsCollapsed && (
          <>
            <div className="leftPane">
              <details className="staxDetails">
                <summary className="staxSummary">
                  <span className="paneTitle">Tabs</span>
                  <span className="pill">Search</span>
                </summary>
                <div className="paneBody paneBodyTabs">
                  <TabsSection />
                </div>
              </details>

              <div
                className="paneHeader"
                ref={rootDrop.setNodeRef}
                title="Drop a collection here to move it to root"
                style={{
                  borderTop: "1px solid rgba(255,255,255,0.08)",
                  outline: rootDrop.isOver ? "2px dashed rgba(96,165,250,0.65)" : "none",
                  outlineOffset: -2
                }}
              >
                <div className="paneTitle">Collections</div>
                <div className="row">
                  <button
                    className="btn btnPrimary"
                    onClick={() => request({ type: "stax/create_collection", parentId: null })}
                    title="New root collection"
                  >
                    New
                  </button>
                  <button
                    className="btn"
                    onClick={() => request({ type: "stax/create_collection", parentId: selectedCollectionId ?? null })}
                    title="New subcollection inside the selected collection"
                  >
                    Sub
                  </button>
                </div>
              </div>
              <div className="paneBody paneBodyFill">
                <CollectionList parentId={null} depth={0} expandedIds={expandedIds} toggleExpanded={toggleExpanded} />
              </div>
            </div>

            <div
              className={clsx("splitter", isResizing && "splitterDragging")}
              role="separator"
              aria-orientation={isVertical ? "horizontal" : "vertical"}
              aria-label={isVertical ? "Resize top and bottom panes" : "Resize collections and cards panes"}
              tabIndex={0}
              onPointerDown={startResize}
              onDoubleClick={resetResize}
              onKeyDown={onSplitterKeyDown}
              title={
                isVertical
                  ? "Drag to resize • Double-click to reset • Use ↑/↓ when focused"
                  : "Drag to resize • Double-click to reset • Use ←/→ when focused"
              }
            />
          </>
        )}

        <div className="rightPane">
          <div className="paneHeader">
            <div className="paneTitle">{rightTitle}</div>
            <div className="row">
              {appMode && <span className="pill">App</span>}
              {isExtension && chromeApi && selectedCollectionId && !query.trim() && (
                <>
                  <button
                    className="btn btnPrimary"
                    onClick={async () => {
                      const res = await request({ type: "stax/save_current_tab", collectionId: selectedCollectionId });
                      showToast(res.ok ? "Saved" : res.error);
                    }}
                    title="Save current tab"
                  >
                    Save tab
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      const url = prompt("Add URL");
                      if (!url) return;
                      request({ type: "stax/create_card", collectionId: selectedCollectionId, url }).then((res) => {
                        showToast(res.ok ? "Saved" : res.error);
                      });
                    }}
                    title="Add a URL"
                  >
                    Add URL
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="paneBody paneBodyFill">
            {query.trim() ? (
              <SearchResultsView query={query} />
            ) : selectedCollectionId ? (
              <CardsGrid collectionId={selectedCollectionId} />
            ) : (
              <div className="muted">Create a collection to start.</div>
            )}
          </div>
        </div>
      </div>
    </DndContext>
  );
}
