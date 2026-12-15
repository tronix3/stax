import { bookmarkDigest, isFolder, type BookmarkSource, type ImportCounts, type ImportNode, type ImportOptions,
  type ImportRecord, type ImportReceipt } from "@/shared/bookmarksImport";
import type { RecordChanges } from "@/shared/catalogChanges";
import type { Card, Id, StaxState } from "@/shared/types";
import { getCollectionPathTitles } from "@/shared/stateOps";
import { invalid, record, string, validId } from "@/shared/libraryValidation";
import { exactUrlKey } from "@/shared/url";

export function importOptions(input: unknown): ImportOptions {
  const options = record(input, "Import options", ["selection", "hierarchy", "skipDuplicates", "destination"]);
  const dest = record(options.destination, "Destination", ["kind", "id", "name"]);
  if (typeof options.hierarchy !== "boolean" || typeof options.skipDuplicates !== "boolean") {
    invalid("Import options", "choose a folder layout and duplicate behavior.");
  }
  if (!Array.isArray(options.selection) || options.selection.length > 110_001) invalid("Selection", "too many choices.");
  const picked = new Set<string>();
  for (const pair of options.selection) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || (pair[0] !== "all" && !/^item-\d+$/.test(pair[0])) || typeof pair[1] !== "boolean" || picked.has(pair[0])) {
      invalid("Selection", "invalid source item.");
    }
    picked.add(pair[0]);
  }
  let destination: ImportOptions["destination"];
  if (dest.kind === "existing" && validId(dest.id)) {
    destination = { kind: "existing", id: dest.id };
  } else if (dest.kind === "new") {
    const name = string(dest.name, "Collection name", 200).trim();
    if (!name) invalid("Collection name", "enter a name for the new collection.");
    destination = { kind: "new", name };
  } else if (dest.kind === "root" && options.hierarchy) {
    destination = { kind: "root" };
  } else {
    invalid("Destination", "choose a collection for these bookmarks.");
  }
  return { destination, hierarchy: options.hierarchy, skipDuplicates: options.skipDuplicates, selection: options.selection };
}

export async function importScope(source: BookmarkSource, options: ImportOptions) {
  const dest = options.destination;
  return `folder:${await bookmarkDigest(JSON.stringify([source.kind, source.key, dest, options.hierarchy]))}:`;
}

export function draftState(current: StaxState): StaxState {
  return {
    ...current, collectionsById: { ...current.collectionsById }, childCollectionIdsByParentId: { ...current.childCollectionIdsByParentId },
    cardIdsByCollectionId: { ...current.cardIdsByCollectionId }, ui: { ...current.ui }
  };
}

export function planBookmarks(source: BookmarkSource, options: ImportOptions, current: StaxState, scope: string,
  provenance: Map<string, Id>) {
  const start = performance.now();
  const dest = options.destination;
  if (dest.kind === "existing" && !Object.hasOwn(current.collectionsById, dest.id)) {
    throw new Error("The destination collection no longer exists. Choose another collection.");
  }
  const destination = dest.kind === "existing" ? getCollectionPathTitles(current, dest.id).join(" / ")
    : dest.kind === "new" ? dest.name : "Library root";
  const selection = new Map(options.selection);
  const counts: ImportCounts = { bookmarks: 0, folders: 0, eligible: 0, sourceDuplicates: 0, existingMatches: 0,
    skippedDuplicates: 0, unsupported: 0, managed: 0, createdFolders: 0 };
  const selectedNodes = (nodes: ImportNode[], inherited: boolean): ImportNode[] => nodes.flatMap<ImportNode>(node => {
    const selected = selection.get(node.id) ?? inherited;
    if (isFolder(node)) {
      const children = selectedNodes(node.children, selected);
      if (selected || children.length) {
        counts.folders++;
        return [{ ...node, children }];
      }
      return [];
    }
    if (!selected) return [];
    counts.bookmarks++;
    if (!node.url) {
      counts.unsupported++;
      if (node.unsupported === "managed") counts.managed++;
    }
    return [node];
  });
  const chosen = selectedNodes(source.nodes, selection.get("all") ?? true);
  const next = draftState(current);
  const changes: RecordChanges<ImportRecord> = [];
  const createdFolders: Id[] = [];
  const cards: Card[] = [];
  const now = Date.now();
  const buildable = chosen.some(node => isFolder(node) ? !node.managed : !!node.url);
  let entry: Id | null = dest.kind === "existing" ? dest.id : null;
  if (!buildable) return { counts, destination, duplicateMs: performance.now() - start, next, changes, createdFolders, cards, entry };

  // One scan of the current catalog, and one URL set per touched destination.
  const existing = new Set(Object.values(current.cardsById).map(card => exactUrlKey(card.url)));
  const seenInSource = new Set<string>();
  const byDestination = new Map<Id, Set<string>>();
  const appendedCards = new Map<Id, Id[]>();
  const appendedFolders = new Map<Id | null, Id[]>();

  function folder(sourceKey: string, title: string, parentId: Id | null, date?: number): Id {
    const key = scope + sourceKey;
    const mapped = provenance.get(key);
    const previous = mapped ? next.collectionsById[mapped] : undefined;
    if (previous && previous.parentId === parentId) return previous.id;
    const id = crypto.randomUUID();
    next.collectionsById[id] = { id, title, parentId, color: "#197f79", iconType: "none", iconValue: null,
      createdAt: date ?? now, updatedAt: now };
    next.cardIdsByCollectionId[id] = [];
    const children = appendedFolders.get(parentId) ?? [];
    children.push(id);
    appendedFolders.set(parentId, children);
    changes.push([key, { collectionId: id }]);
    createdFolders.push(id);
    return id;
  }

  const container = dest.kind === "new" ? folder("container", dest.name, null) : entry;
  let loose: Id | null = null;
  entry = container;
  function apply(nodes: ImportNode[], parent: Id | null) {
    for (const node of nodes) {
      if (isFolder(node)) {
        if (node.managed) continue;
        const child = options.hierarchy ? folder(`source:${node.folderKey}`, node.title, parent, node.date) : parent;
        entry ??= child;
        apply(node.children, child);
      } else if (node.url) {
        const collectionId = parent ?? (loose ??= folder("loose", "Imported bookmarks", null));
        entry ??= collectionId;
        let inCollection = byDestination.get(collectionId);
        if (!inCollection) {
          inCollection = new Set((current.cardIdsByCollectionId[collectionId] ?? []).map(id => exactUrlKey(current.cardsById[id]!.url)));
          byDestination.set(collectionId, inCollection);
        }
        const key = exactUrlKey(node.url);
        if (existing.has(key)) counts.existingMatches++;
        if (seenInSource.has(key)) counts.sourceDuplicates++;
        seenInSource.add(key);
        if (options.skipDuplicates && inCollection.has(key)) {
          counts.skippedDuplicates++;
          continue;
        }
        inCollection.add(key);
        const id = crypto.randomUUID();
        cards.push({ id, collectionId, title: node.title, url: node.url, description: "", tags: [], color: null,
          iconUrl: null, thumbnailKey: null, createdAt: node.date ?? now, updatedAt: now, lastOpenedAt: null });
        const ids = appendedCards.get(collectionId) ?? [];
        ids.push(id);
        appendedCards.set(collectionId, ids);
      }
    }
  }
  apply(chosen, container);
  for (const [key, ids] of appendedFolders) {
    if (key === null) next.rootCollectionIds = [...next.rootCollectionIds, ...ids];
    else next.childCollectionIdsByParentId[key] = [...(next.childCollectionIdsByParentId[key] ?? []), ...ids];
  }
  for (const [key, ids] of appendedCards) next.cardIdsByCollectionId[key] = [...(next.cardIdsByCollectionId[key] ?? []), ...ids];
  counts.eligible = cards.length;
  counts.createdFolders = createdFolders.length;
  return { counts, destination, duplicateMs: performance.now() - start, next, changes, createdFolders, cards, entry };
}

export function importSignature(state: StaxState, receipt: Pick<ImportReceipt, "folders" | "cards">,
  added = new Map<string, Card>()) {
  const cards = receipt.cards.map(id => added.get(id) ?? state.cardsById[id] ?? null);
  const folders = receipt.folders.map(id => [state.collectionsById[id] ?? null, state.cardIdsByCollectionId[id] ?? [],
    state.childCollectionIdsByParentId[id] ?? []]);
  return bookmarkDigest(JSON.stringify([cards, folders]));
}
