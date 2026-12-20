import { NOTES_VERSION, PENDING_NOTES } from "@/shared/release";
import type { Card, Id, Settings, StaxState } from "@/shared/types";
import type { BookmarkRequest, DuplicateRequest, StaxRequest, StaxResponse } from "@/shared/messages";
import { canMoveCollection, getCardIds, getChildCollectionIds, insertIntoArray } from "@/shared/stateOps";
import { isHttpUrl } from "@/shared/url";

import { imageUrl, record, string, validId, validateCardPatch, validateCollectionPatch, validateLibrary, validateSettingsPatch } from "@/shared/libraryValidation";
import { handleBookmarkRequest } from "./bookmarkImport";
import { expireDuplicateUndo, handleDuplicateRequest } from "./duplicateCleanup";
import { readRecoveryHeader } from "@/shared/catalogDb";
import type { RecordChanges } from "@/shared/catalogChanges";
import { parsePortable, takeRestoreFile } from "@/shared/portableBackup";
import { commitLibrary, findSavedUrl, libraryRevision, readLibrary, readRecovery, removeUnusedAssets,
  replaceLibrary, withLibrary } from "./libraryStorage";

function ok(state: StaxState): StaxResponse {
  return { ok: true, state };
}

function err(error: string): StaxResponse {
  return { ok: false, error };
}

function touchRecent(next: StaxState, id: Id) {
  const list = next.ui.recentCollectionIds.filter((x) => x !== id);
  list.unshift(id);
  next.ui.recentCollectionIds = list.slice(0, 8);
}

async function captureTabThumbnail(tab: chrome.tabs.Tab, capture: Settings["capture"]): Promise<Blob | null> {
  try {
    const activeTabMatches = async () => {
      const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      return active?.id === tab.id && active?.url === tab.url;
    };
    if (!await activeTabMatches()) return null;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    if (!await activeTabMatches()) return null;
    const originalBlob = await (await fetch(dataUrl)).blob();
    const bitmap = await createImageBitmap(originalBlob);
    const maxWidth = capture.maxWidth;
    const scale = Math.min(1, maxWidth / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return originalBlob;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const quality = capture.quality;
    const blob = await canvas.convertToBlob({ type: "image/webp", quality });
    return blob;
  } catch {
    return null;
  }
}

function deleteCollectionRecursive(next: StaxState, id: Id, thumbnails: Set<string>, cards: RecordChanges<Card>) {
  const toDelete: Id[] = [id];
  for (let i = 0; i < toDelete.length; i++) {
    const folderId = toDelete[i]!;
    for (const child of getChildCollectionIds(next, folderId)) toDelete.push(child);
    for (const cardId of getCardIds(next, folderId)) {
      const card = next.cardsById[cardId];
      if (card?.thumbnailKey) thumbnails.add(card.thumbnailKey);
      cards.push([cardId, null]);
    }
    delete next.cardIdsByCollectionId[folderId];
  }

  const parentId = next.collectionsById[id]!.parentId;
  if (parentId) {
    next.childCollectionIdsByParentId[parentId] = getChildCollectionIds(next, parentId).filter(child => child !== id);
  } else {
    next.rootCollectionIds = next.rootCollectionIds.filter(root => root !== id);
  }
  for (const folderId of toDelete) {
    delete next.collectionsById[folderId];
    delete next.childCollectionIdsByParentId[folderId];
  }

  // Fix UI pointers
  if (next.ui.selectedCollectionId && !next.collectionsById[next.ui.selectedCollectionId]) {
    next.ui.selectedCollectionId = next.rootCollectionIds[0] ?? null;
  }
  next.ui.expandedCollectionIds = next.ui.expandedCollectionIds.filter((x) => !!next.collectionsById[x]);
  next.ui.recentCollectionIds = next.ui.recentCollectionIds.filter((x) => !!next.collectionsById[x]);
  if (next.settings.ui.defaultCollectionId && !next.collectionsById[next.settings.ui.defaultCollectionId]) {
    next.settings = { ...next.settings, ui: { ...next.settings.ui, defaultCollectionId: null } };
  }
}

type Mutation = Exclude<StaxRequest, BookmarkRequest | DuplicateRequest | { type: "stax/get_state" | "stax/open_sidebar" | "stax/open_app" |
  "stax/export_state" | "stax/import_state" | "stax/import_json" | "stax/import_file" | "stax/get_revision" | "stax/get_recovery" |
  "stax/export_recovery" | "stax/restore_recovery" }>;

async function mutate(current: StaxState, req: Mutation, sourceTab?: chrome.tabs.Tab): Promise<StaxResponse> {
  const next = {
    ...current,
    collectionsById: { ...current.collectionsById },
    childCollectionIdsByParentId: { ...current.childCollectionIdsByParentId },
    cardIdsByCollectionId: { ...current.cardIdsByCollectionId },
    ui: { ...current.ui }
  };
  const thumbnails = new Set<string>();
  const cards: RecordChanges<Card> = [];
  const blobs = new Map<string, Blob>();
  const commit = async () => {
    await commitLibrary(current, next, cards, blobs);
    await removeUnusedAssets(thumbnails, next);
    return ok(next);
  };

  if ("id" in req && req.id !== null && !validId(req.id)) return err("Invalid library identifier.");
  if ("allowDuplicate" in req && typeof req.allowDuplicate !== "boolean") return err("Invalid duplicate save choice.");
  if ((req.type === "stax/move_collection" || req.type === "stax/move_card") &&
      req.newIndex !== null && !Number.isSafeInteger(req.newIndex)) return err("Invalid drop position.");

  switch (req.type) {
    case "stax/create_collection": {
      if (req.newId !== undefined && !validId(req.newId)) return err("Invalid new folder identifier.");
      if (req.newId && Object.hasOwn(next.collectionsById, req.newId)) return ok(current);
      if (req.parentId !== null && (!validId(req.parentId) || !next.collectionsById[req.parentId])) {
        return err("Parent folder not found.");
      }
      if (req.title !== undefined) string(req.title, "Folder title");
      const ts = Date.now();
      const id = req.newId ?? crypto.randomUUID();
      next.collectionsById[id] = {
        id,
        parentId: req.parentId,
        title: (req.title ?? "New collection").trim() || "New collection",
        color: "#197f79",
        iconType: "none",
        iconValue: null,
        createdAt: ts,
        updatedAt: ts
      };
      if (req.parentId) {
        const arr = getChildCollectionIds(next, req.parentId);
        next.childCollectionIdsByParentId[req.parentId] = insertIntoArray(arr, id, null);
      } else {
        next.rootCollectionIds = insertIntoArray(next.rootCollectionIds, id, null);
      }
      next.cardIdsByCollectionId[id] = [];
      next.ui.selectedCollectionId = id;
      next.ui.expandedCollectionIds = Array.from(new Set([...next.ui.expandedCollectionIds, req.parentId ?? id, id].filter(Boolean)));
      touchRecent(next, id);
      return commit();
    }
    case "stax/update_collection": {
      const c = next.collectionsById[req.id];
      if (!c) return err("Collection not found.");
      validateCollectionPatch(req.patch);
      next.collectionsById[req.id] = { ...c, ...req.patch, updatedAt: Date.now() };
      return commit();
    }
    case "stax/move_collection": {
      const c = next.collectionsById[req.id];
      if (!c) return err("Collection not found.");
      if (req.newParentId !== null && (!validId(req.newParentId) || !next.collectionsById[req.newParentId])) {
        return err("Target folder not found.");
      }
      if (!canMoveCollection(next, req.id, req.newParentId)) return err("Invalid move (cycle).");

      // Remove from old parent list
      if (c.parentId) {
        const oldArr = getChildCollectionIds(next, c.parentId);
        next.childCollectionIdsByParentId[c.parentId] = oldArr.filter((x) => x !== req.id);
      } else {
        next.rootCollectionIds = next.rootCollectionIds.filter((x) => x !== req.id);
      }

      // Add to new parent list
      if (req.newParentId) {
        const newArr = getChildCollectionIds(next, req.newParentId);
        next.childCollectionIdsByParentId[req.newParentId] = insertIntoArray(newArr, req.id, req.newIndex);
        next.collectionsById[req.id] = { ...c, parentId: req.newParentId, updatedAt: Date.now() };
        next.ui.expandedCollectionIds = Array.from(new Set([...next.ui.expandedCollectionIds, req.newParentId]));
      } else {
        next.rootCollectionIds = insertIntoArray(next.rootCollectionIds, req.id, req.newIndex);
        next.collectionsById[req.id] = { ...c, parentId: null, updatedAt: Date.now() };
      }
      return commit();
    }
    case "stax/delete_collection": {
      if (!validId(req.id) || !next.collectionsById[req.id]) return err("Collection not found.");
      deleteCollectionRecursive(next, req.id, thumbnails, cards);
      return commit();
    }
    case "stax/create_card": {
      const colId = req.collectionId;
      if (!next.collectionsById[colId]) return err("Collection not found.");
      const ts = Date.now();
      const id = crypto.randomUUID();
      const url = string(req.url, "Card URL").trim();
      if (req.title !== undefined) string(req.title, "Card title");
      if (req.description !== undefined) string(req.description, "Card description");
      if (!isHttpUrl(url)) return err("Only http(s) URLs are supported.");
      if (!req.allowDuplicate && await findSavedUrl(url, colId)) return { ok: true, value: { alreadySaved: true } };
      cards.push([id, {
        id,
        collectionId: colId,
        url,
        title: (req.title ?? url).trim() || url,
        description: (req.description ?? "").trim(),
        tags: [],
        color: null,
        iconUrl: null,
        thumbnailKey: null,
        createdAt: ts,
        updatedAt: ts,
        lastOpenedAt: null
      }]);
      next.cardIdsByCollectionId[colId] = insertIntoArray(getCardIds(next, colId), id, 0);
      touchRecent(next, colId);
      return commit();
    }
    case "stax/update_card": {
      const card = next.cardsById[req.id];
      if (!card) return err("Card not found.");
      validateCardPatch(req.patch);
      if (req.patch.tags?.some(id => !Object.hasOwn(next.tagsById, id))) return err("Card references a missing tag.");
      cards.push([req.id, { ...card, ...req.patch, updatedAt: Date.now() }]);
      return commit();
    }
    case "stax/move_card": {
      const card = next.cardsById[req.id];
      if (!card) return err("Card not found.");
      if (!next.collectionsById[req.newCollectionId]) return err("Target collection not found.");
      // remove from old
      next.cardIdsByCollectionId[card.collectionId] = getCardIds(next, card.collectionId).filter((x) => x !== req.id);
      // add to new
      next.cardIdsByCollectionId[req.newCollectionId] = insertIntoArray(getCardIds(next, req.newCollectionId), req.id, req.newIndex);
      cards.push([req.id, { ...card, collectionId: req.newCollectionId, updatedAt: Date.now() }]);
      touchRecent(next, req.newCollectionId);
      return commit();
    }
    case "stax/delete_card": {
      const card = next.cardsById[req.id];
      if (!card) return err("Card not found.");
      if (card.thumbnailKey) thumbnails.add(card.thumbnailKey);
      cards.push([req.id, null]);
      next.cardIdsByCollectionId[card.collectionId] = getCardIds(next, card.collectionId).filter((x) => x !== req.id);
      return commit();
    }
    case "stax/update_settings": {
      validateSettingsPatch(req.patch);
      if (req.patch.ui?.defaultCollectionId && !next.collectionsById[req.patch.ui.defaultCollectionId]) {
        return err("Default folder not found.");
      }
      next.settings = {
        capture: { ...next.settings.capture, ...(req.patch.capture ?? {}) },
        ui: { ...next.settings.ui, ...(req.patch.ui ?? {}) }
      };
      return commit();
    }
    case "stax/set_selected_collection": {
      if (req.id !== null && (!validId(req.id) || !next.collectionsById[req.id])) return err("Collection not found.");
      next.ui.selectedCollectionId = req.id;
      if (req.id) touchRecent(next, req.id);
      return commit();
    }
    case "stax/touch_recent_collection": {
      if (!validId(req.id) || !next.collectionsById[req.id]) return err("Collection not found.");
      touchRecent(next, req.id);
      return commit();
    }
    case "stax/save_current_tab": {
      const targetCollectionId = req.collectionId;
      if (!next.collectionsById[targetCollectionId]) return err("Collection not found.");
      const tab = sourceTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      if (!tab?.id || !tab.url) return err("No active tab.");

      const ts = Date.now();
      const cardId = crypto.randomUUID();
      const url = tab.url.trim();
      if (!isHttpUrl(url)) return err("Only http(s) URLs are supported.");
      if (!req.allowDuplicate && await findSavedUrl(url, targetCollectionId)) return { ok: true, value: { alreadySaved: true } };
      let thumbnailKey: string | null = null;

      if (next.settings.capture.enabled && next.settings.capture.prefer === "screenshot") {
        const blob = await captureTabThumbnail(tab, next.settings.capture);
        if (blob) {
          thumbnailKey = `thumb:${cardId}:${ts}`;
          blobs.set(thumbnailKey, blob);
        }
      }

      let iconUrl = tab.favIconUrl ?? null;
      try { imageUrl(iconUrl, "Tab icon"); }
      catch { iconUrl = null; }
      cards.push([cardId, {
        id: cardId,
        collectionId: targetCollectionId,
        url,
        title: (tab.title || url).trim() || url,
        description: "",
        tags: [],
        color: null,
        iconUrl,
        thumbnailKey,
        createdAt: ts,
        updatedAt: ts,
        lastOpenedAt: null
      }]);
      next.cardIdsByCollectionId[targetCollectionId] = insertIntoArray(getCardIds(next, targetCollectionId), cardId, 0);
      next.ui.selectedCollectionId = targetCollectionId;
      touchRecent(next, targetCollectionId);
      return commit();
    }
    default:
      return err("Unknown request.");
  }
}

async function handleMessage(req: StaxRequest): Promise<StaxResponse> {
  if (req.type.startsWith("stax/bookmark_")) return handleBookmarkRequest(req as BookmarkRequest);
  if (req.type.startsWith("stax/duplicate_")) return handleDuplicateRequest(req as DuplicateRequest);
  // Invoke the browser API in the user-gesture handler, before entering the library queue.
  if (req.type === "stax/open_sidebar") {
    try {
      if (chrome.sidePanel?.open) {
        await chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT });
        return { ok: true };
      }
    } catch {
      // Browser builds can reject opening a panel even when the API is present.
    }
    return err("Side panel is not available in this browser build. Open via the browser Side Panel menu.");
  }
  if (req.type === "stax/open_app") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
    return { ok: true };
  }

  if (req.type === "stax/import_json" || req.type === "stax/import_file" || req.type === "stax/import_state") {
    const candidate = req.type === "stax/import_state"
      ? { state: req.state, assets: undefined }
      : parsePortable(req.type === "stax/import_file" ? await takeRestoreFile(req.id) : req.text);
    if (req.type === "stax/import_state") validateLibrary(candidate.state);
    return withLibrary(async () => {
      await replaceLibrary(readLibrary(), candidate.state, candidate.assets);
      return req.type === "stax/import_file" ? { ok: true } : ok(candidate.state);
    });
  }

  return withLibrary(async () => {
    if (req.type === "stax/get_recovery") {
      const copy = await readRecoveryHeader();
      return { ok: true, value: copy ? { id: copy.id, createdAt: copy.createdAt } : null };
    }
    if (req.type === "stax/export_recovery" || req.type === "stax/restore_recovery") {
      const copy = await readRecovery(req.id);
      if (!copy) return err("The recovery copy changed. Check its timestamp and try again.");
      if (req.type === "stax/export_recovery") return { ok: true, value: copy.state };
      await replaceLibrary(readLibrary(), copy.state);
      return ok(copy.state);
    }

    if (req.type === "stax/get_revision") return { ok: true, value: libraryRevision() };
    const current = readLibrary();
    if (req.type === "stax/get_state") return ok(current);
    if (req.type === "stax/export_state") return { ok: true, value: current };
    return mutate(current, req as Mutation);
  });
}

const extensionPages = ["app.html", "panel.html", "popup.html", "options.html"];
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const from = sender.url?.split(/[?#]/, 1)[0];
  if (sender.id !== chrome.runtime.id || !extensionPages.some(path => chrome.runtime.getURL(path) === from)) {
    sendResponse(err("Stax library actions are available only from Stax extension pages."));
    return false;
  }
  Promise.resolve().then(() => {
    const req = record(message, "Stax request");
    if (typeof req.type !== "string") return err("Invalid Stax request.");
    for (const key of ["id", "collectionId", "newCollectionId"]) {
      if (Object.hasOwn(req, key) && !(req.type === "stax/set_selected_collection" && key === "id" && req[key] === null)
        && !validId(req[key])) return err("Invalid library identifier.");
    }
    return handleMessage(req as StaxRequest).then(response =>
      req.compact === true && response.ok && "state" in response ? { ok: true } : response
    );
  }).then(sendResponse).catch((error: unknown) => {
    sendResponse(err(error instanceof Error ? error.message : "Stax could not complete the operation."));
  });
  return true;
});

async function createMenus() {
  const removeAll = () =>
    new Promise<void>((resolve) => {
      chrome.contextMenus.removeAll(() => resolve());
    });

  const create = (props: chrome.contextMenus.CreateProperties) =>
    new Promise<void>((resolve) => {
      chrome.contextMenus.create(props, () => {
        // Ignore duplicate-id errors if Brave/Chrome races menu init.
        const msg = chrome.runtime.lastError?.message ?? "";
        if (msg && !msg.toLowerCase().includes("duplicate")) {
          // Best-effort: nothing else to do here.
        }
        resolve();
      });
    });

  await removeAll();
  await create({ id: "stax-save-page", title: "Save page to Stax", contexts: ["page"] });
  await create({ id: "stax-save-link", title: "Save link to Stax", contexts: ["link"] });
}

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  if (reason === "update" && previousVersion && previousVersion !== NOTES_VERSION &&
      chrome.runtime.getManifest().version === NOTES_VERSION) {
    // An update notice is optional, including when legacy storage is at quota.
    void chrome.storage.local.set({ [PENDING_NOTES]: NOTES_VERSION }).catch(() => {});
  }
  // Menus are also created on startup; onInstalled can race with that in some browsers.
  // Keep this, but make menu creation idempotent and race-safe.
  void createMenusOnce();
});

function defaultSaveTarget(current: StaxState) {
  const preferred = current.settings.ui.defaultCollectionId;
  return (preferred && current.collectionsById[preferred] ? preferred : null) ??
    current.ui.recentCollectionIds[0] ?? current.ui.selectedCollectionId ?? current.rootCollectionIds[0];
}

async function saveFromBrowser(url?: string, tab?: chrome.tabs.Tab) {
  try {
    await withLibrary(async () => {
      const current = readLibrary();
      const target = defaultSaveTarget(current);
      if (!target) return;
      const response = await mutate(current, url
        ? { type: "stax/create_card", collectionId: target, url }
        : { type: "stax/save_current_tab", collectionId: target }, tab);
      if (!response.ok) console.warn(response.error);
    });
  } catch (error) {
    console.warn("Stax could not save this page.", error);
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "stax-save-link" && info.linkUrl) {
    await saveFromBrowser(info.linkUrl);
  } else if (info.menuItemId === "stax-save-page") {
    if (tab?.id && tab.url) await saveFromBrowser(undefined, tab);
    else if (info.pageUrl) await saveFromBrowser(info.pageUrl);
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "stax-save-current") await saveFromBrowser(undefined, tab);
  if (command === "stax-open") {
    await handleMessage({ type: "stax/open_app" });
  }
});

let menusInit: Promise<void> | null = null;
function createMenusOnce() {
  if (!menusInit) menusInit = createMenus().catch(() => {});
  return menusInit;
}

async function initSidePanelBehavior() {
  try {
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch {
    // ignore (not supported in some Brave builds)
  }
}

void createMenusOnce();
void initSidePanelBehavior();

chrome.runtime.onStartup?.addListener(() => {
  void initSidePanelBehavior();
  void expireDuplicateUndo().catch(() => {});
});
