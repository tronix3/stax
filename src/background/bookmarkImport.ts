import {
  isFolder, readBookmarkHtml, readNativeTree, sourceView, type BookmarkSource, type ImportDraft,
  type ImportNode, type ImportReceipt, type ImportRecord, type ImportResult
} from "@/shared/bookmarksImport";
import { catalogDb } from "@/shared/catalogDb";
import type { RecordChanges } from "@/shared/catalogChanges";
import type { BookmarkRequest, StaxResponse } from "@/shared/messages";
import { takeStagedFile } from "@/shared/portableBackup";
import { commitLibrary, libraryRevision, readLibrary, withLibrary } from "./libraryStorage";
import { draftState, importOptions, importScope, importSignature, planBookmarks } from "./bookmarkPlanning";

const SESSION_MS = 30 * 60 * 1000;
const UNDO_MS = 7 * 24 * 60 * 60 * 1000;
const DRAFT = "draft";
const LAST = "last";

async function requireBookmarkAccess() {
  if (!await chrome.permissions?.contains({ permissions: ["bookmarks"] }) || !chrome.bookmarks?.getTree) {
    throw new Error("Bookmark access is unavailable. Grant access from this browser, or choose an HTML file.");
  }
}

async function getDraft(token?: string) {
  const db = await catalogDb();
  const draft = await db.get("bookmarkImports", DRAFT) as ImportDraft | undefined;
  if (draft && draft.expiresAt <= Date.now()) {
    await db.delete("bookmarkImports", DRAFT);
    throw new Error("The bookmark preview expired. Choose the source again.");
  }
  if (!draft || (token !== undefined && draft.token !== token)) {
    throw new Error("This preview is no longer available. Choose the source again.");
  }
  if (draft.source.kind === "native") await requireBookmarkAccess();
  return draft;
}

async function plan(draft: ImportDraft, options: NonNullable<ImportDraft["options"]>, scope: string) {
  const db = await catalogDb();
  const tx = db.transaction("bookmarkImports", "readonly");
  const range = IDBKeyRange.bound(scope, scope + "\uffff");
  const [keys, values] = await Promise.all([tx.store.getAllKeys(range), tx.store.getAll(range)]);
  await tx.done;
  const paths = new Map<string, string>();
  values.forEach((value, index) => {
    if ("collectionId" in value && typeof value.collectionId === "string") paths.set(keys[index]!, value.collectionId);
  });
  return planBookmarks(draft.source, options, readLibrary(), scope, paths);
}

async function updatePreview(draft: ImportDraft, options: NonNullable<ImportDraft["options"]>) {
  const scope = await importScope(draft.source, options);
  const pending = await plan(draft, options, scope);
  const preview = { id: crypto.randomUUID(), counts: pending.counts, destination: pending.destination,
    duplicateMs: Math.round(pending.duplicateMs) };
  const db = await catalogDb();
  await db.put("bookmarkImports", { ...draft, options, preview, revision: libraryRevision(), selectionScope: scope,
    expiresAt: Date.now() + SESSION_MS }, DRAFT);
  return preview;
}

function summarize(receipt: ImportReceipt): ImportResult {
  return { id: receipt.id, counts: receipt.counts, collectionId: receipt.collectionId, undoUntil: receipt.undoUntil, undone: receipt.undone };
}

function getFolderItems(nodes: ImportNode[], id: string | null): ImportNode[] | undefined {
  if (id === null) return nodes;
  for (const node of nodes) {
    if (!isFolder(node)) continue;
    const result = node.id === id ? node.children : getFolderItems(node.children, id);
    if (result) return result;
  }
}

async function undoImport(last: ImportReceipt) {
  if (last.undone) return summarize(last);
  if (!last.undoUntil || last.undoUntil <= Date.now()) throw new Error("The seven-day import undo window has ended.");
  const current = readLibrary();
  if (await importSignature(current, last) !== last.signature) {
    throw new Error("Some imported items were changed or received new items. Undo was not applied. You can keep the changes or remove unwanted items manually.");
  }
  const next = draftState(current);
  const removedFolders = new Set(last.folders);
  const removedCards = new Set(last.cards);
  const affectedOwners = new Set(last.cards.map(id => current.cardsById[id]!.collectionId));
  const affectedParents = new Set(last.folders.map(id => current.collectionsById[id]!.parentId));
  for (const owner of affectedOwners) {
    if (!removedFolders.has(owner)) next.cardIdsByCollectionId[owner] = next.cardIdsByCollectionId[owner]!.filter(id => !removedCards.has(id));
  }
  for (const parent of affectedParents) {
    if (parent === null) next.rootCollectionIds = next.rootCollectionIds.filter(id => !removedFolders.has(id));
    else if (!removedFolders.has(parent)) {
      next.childCollectionIdsByParentId[parent] = next.childCollectionIdsByParentId[parent]!.filter(id => !removedFolders.has(id));
    }
  }
  for (const id of removedFolders) {
    delete next.collectionsById[id];
    delete next.cardIdsByCollectionId[id];
    delete next.childCollectionIdsByParentId[id];
  }
  if (next.ui.selectedCollectionId && removedFolders.has(next.ui.selectedCollectionId)) {
    next.ui.selectedCollectionId = next.rootCollectionIds[0] ?? null;
  }
  next.ui.recentCollectionIds = next.ui.recentCollectionIds.filter(id => !removedFolders.has(id));
  next.ui.expandedCollectionIds = next.ui.expandedCollectionIds.filter(id => !removedFolders.has(id));
  if (next.settings.ui.defaultCollectionId && removedFolders.has(next.settings.ui.defaultCollectionId)) {
    next.settings = { ...next.settings, ui: { ...next.settings.ui, defaultCollectionId: null } };
  }
  const undone: ImportReceipt = { ...last, undone: true, undoUntil: null, cards: [], folders: [], provenance: [], signature: "" };
  const writes: RecordChanges<ImportRecord> = [[LAST, undone], ...last.provenance.map(([key]): [string, null] => [key, null])];
  await commitLibrary(current, next, last.cards.map(id => [id, null]), new Map(), writes);
  return summarize(undone);
}

async function commit(draft: ImportDraft, previewId: string) {
  if (!draft.preview || draft.preview.id !== previewId || !draft.options || !draft.selectionScope) {
    throw new Error("The selected options changed. Review the import again.");
  }
  if (draft.revision !== libraryRevision()) {
    return { review: await updatePreview(draft, draft.options), reason: "The library changed after preview. Review the updated counts before importing." };
  }
  const current = readLibrary();
  const pending = await plan(draft, draft.options, draft.selectionScope);
  const { cards, createdFolders, entry, next, changes, counts } = pending;
  if (!cards.length && !createdFolders.length) {
    const db = await catalogDb();
    await db.delete("bookmarkImports", DRAFT);
    return { result: { id: previewId, counts, collectionId: entry, undoUntil: null } satisfies ImportResult };
  }
  if (entry) {
    next.ui.selectedCollectionId = entry;
    next.ui.recentCollectionIds = [entry, ...next.ui.recentCollectionIds.filter(id => id !== entry)].slice(0, 8);
    const parents = new Set(next.ui.expandedCollectionIds);
    let id: string | null = entry;
    while (id) {
      parents.add(id);
      id = next.collectionsById[id]!.parentId;
    }
    next.ui.expandedCollectionIds = [...parents];
  }
  const receipt: ImportReceipt = {
    id: previewId, counts, collectionId: entry, undoUntil: Date.now() + UNDO_MS,
    folders: createdFolders, cards: cards.map(card => card.id), signature: "",
    provenance: changes.flatMap(([key, item]) => item && "collectionId" in item && item.collectionId ? [[key, item.collectionId]] : [])
  };
  receipt.signature = await importSignature(next, receipt, new Map(cards.map(card => [card.id, card])));
  if (draft.source.kind === "native") await requireBookmarkAccess();
  await commitLibrary(current, next, cards.map(card => [card.id, card]), new Map(),
    [...changes, [LAST, receipt], [DRAFT, null]]);
  return { result: summarize(receipt) };
}

export async function handleBookmarkRequest(req: BookmarkRequest): Promise<StaxResponse> {
  let source: BookmarkSource | undefined;
  if (req.type === "stax/bookmark_native") {
    await requireBookmarkAccess();
    source = readNativeTree(await chrome.bookmarks.getTree());
  } else if (req.type === "stax/bookmark_html") {
    source = await readBookmarkHtml(await takeStagedFile(req.id));
  }

  return withLibrary(async () => {
    const db = await catalogDb();
    if (source) {
      if (source.kind === "native") await requireBookmarkAccess();
      const draft: ImportDraft = { token: crypto.randomUUID(), expiresAt: Date.now() + SESSION_MS, source };
      await db.put("bookmarkImports", draft, DRAFT);
      return { ok: true, value: sourceView(source, draft.token) };
    }
    if (req.type === "stax/bookmark_latest" || req.type === "stax/bookmark_undo" || req.type === "stax/bookmark_commit") {
      const last = await db.get("bookmarkImports", LAST) as ImportReceipt | undefined;
      if (req.type === "stax/bookmark_latest") {
        const draft = await db.get("bookmarkImports", DRAFT) as ImportDraft | undefined;
        if (draft && draft.expiresAt <= Date.now()) await db.delete("bookmarkImports", DRAFT);
        return { ok: true, value: last ? summarize(last) : null };
      }
      if (req.type === "stax/bookmark_undo") {
        if (last?.id !== req.id) throw new Error("Only the most recent bookmark import can be undone.");
        return { ok: true, value: await undoImport(last) };
      }
      if (last?.id === req.id) return { ok: true, value: { result: summarize(last) } };
      return { ok: true, value: await commit(await getDraft(), req.id) };
    }
    if (req.type === "stax/bookmark_cancel") {
      const draft = await db.get("bookmarkImports", DRAFT) as ImportDraft | undefined;
      if (draft?.token === req.token) await db.delete("bookmarkImports", DRAFT);
      return { ok: true };
    }
    if (req.type === "stax/bookmark_preview") {
      return { ok: true, value: await updatePreview(await getDraft(req.token), importOptions(req.options)) };
    }
    if (req.type === "stax/bookmark_items") {
      const draft = await getDraft(req.token);
      const nodes = getFolderItems(draft.source.nodes, req.folder);
      if (!nodes || !Number.isSafeInteger(req.offset) || req.offset < 0) throw new Error("That source folder is unavailable.");
      const items = nodes.filter(item => !isFolder(item));
      return { ok: true, value: { count: items.length, items: items.slice(req.offset, req.offset + 100)
        .map(item => isFolder(item) ? null : { id: item.id, title: item.title, unsupported: item.unsupported }) } };
    }
    return { ok: false, error: "Unknown bookmark command." };
  });
}

chrome.permissions?.onRemoved?.addListener(permissions => {
  if (!permissions.permissions?.includes("bookmarks")) return;
  void withLibrary(async () => {
    const db = await catalogDb();
    const draft = await db.get("bookmarkImports", DRAFT) as ImportDraft | undefined;
    if (draft?.source.kind === "native") await db.delete("bookmarkImports", DRAFT);
  }).catch(() => {});
});
