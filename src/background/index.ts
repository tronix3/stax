import { createDefaultState } from "@/shared/defaults";
import type { Id, StaxState } from "@/shared/types";
import type { StaxPush, StaxRequest, StaxResponse } from "@/shared/messages";
import { STORAGE_KEY, canMoveCollection, getCardIds, getChildCollectionIds, insertIntoArray, removeFromArray } from "@/shared/stateOps";
import { deleteBlob, putBlob } from "@/shared/blobDb";
import { isHttpUrl, normalizeUrl } from "@/shared/url";

let state: StaxState | null = null;
let saving: Promise<void> | null = null;

function ok(state: StaxState): StaxResponse {
  return { ok: true, state };
}

function err(error: string): StaxResponse {
  return { ok: false, error };
}

async function loadState(): Promise<StaxState> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const loaded = result[STORAGE_KEY] as StaxState | undefined;
  if (loaded && loaded.schemaVersion === 1) return loaded;
  return createDefaultState();
}

async function saveState(next: StaxState) {
  state = next;
  if (!saving) {
    saving = (async () => {
      try {
        await chrome.storage.local.set({ [STORAGE_KEY]: state });
      } finally {
        saving = null;
      }
    })();
  }
  await saving;
}

function push(next: StaxState) {
  const msg: StaxPush = { type: "stax/state_changed", state: next };
  try {
    chrome.runtime.sendMessage(msg);
  } catch {
    // ignore (no listeners)
  }
}

async function ensureState() {
  if (!state) state = await loadState();
  return state;
}

function findDuplicateCard(next: StaxState, url: string): { cardId: Id; collectionId: Id } | null {
  const normalized = normalizeUrl(url);
  for (const cardId of Object.keys(next.cardsById) as Id[]) {
    const card = next.cardsById[cardId];
    if (!card) continue;
    if (normalizeUrl(card.url) === normalized) return { cardId, collectionId: card.collectionId };
  }
  return null;
}

function touchRecent(next: StaxState, id: Id) {
  const list = next.ui.recentCollectionIds.filter((x) => x !== id);
  list.unshift(id);
  next.ui.recentCollectionIds = list.slice(0, 8);
}

async function captureTabThumbnail(): Promise<Blob | null> {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: "png" });
    const originalBlob = await (await fetch(dataUrl)).blob();
    const bitmap = await createImageBitmap(originalBlob);
    const maxWidth = state?.settings.capture.maxWidth ?? 640;
    const scale = Math.min(1, maxWidth / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return originalBlob;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const quality = state?.settings.capture.quality ?? 0.75;
    const blob = await canvas.convertToBlob({ type: "image/webp", quality });
    return blob;
  } catch {
    return null;
  }
}

async function deleteCollectionRecursive(next: StaxState, id: Id) {
  const toDelete: Id[] = [];
  const walk = (cid: Id) => {
    toDelete.push(cid);
    for (const child of getChildCollectionIds(next, cid)) walk(child);
  };
  walk(id);

  // Delete cards + thumbnails
  for (const cid of toDelete) {
    for (const cardId of getCardIds(next, cid)) {
      const card = next.cardsById[cardId];
      if (card?.thumbnailKey) await deleteBlob(card.thumbnailKey);
      delete next.cardsById[cardId];
    }
    delete next.cardIdsByCollectionId[cid];
  }

  // Remove from parents and delete collections
  for (const cid of toDelete) {
    const col = next.collectionsById[cid];
    if (!col) continue;
    if (col.parentId) {
      const arr = getChildCollectionIds(next, col.parentId);
      next.childCollectionIdsByParentId[col.parentId] = arr.filter((x) => x !== cid);
    } else {
      next.rootCollectionIds = next.rootCollectionIds.filter((x) => x !== cid);
    }
    delete next.collectionsById[cid];
    delete next.childCollectionIdsByParentId[cid];
  }

  // Fix UI pointers
  if (next.ui.selectedCollectionId && !next.collectionsById[next.ui.selectedCollectionId]) {
    next.ui.selectedCollectionId = next.rootCollectionIds[0] ?? null;
  }
  next.ui.expandedCollectionIds = next.ui.expandedCollectionIds.filter((x) => !!next.collectionsById[x]);
  next.ui.recentCollectionIds = next.ui.recentCollectionIds.filter((x) => !!next.collectionsById[x]);
}

async function handleMessage(req: StaxRequest): Promise<StaxResponse> {
  const current = await ensureState();

  if (req.type === "stax/get_state") return ok(current);

  if (req.type === "stax/open_sidebar") {
    // Prefer the browser side panel if supported.
    try {
      if (chrome.sidePanel?.open) {
        await chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT });
        return ok(current);
      }
    } catch {
      // ignore
    }
    return err("Side panel is not available in this browser build. Open via the browser Side Panel menu.");
  }

  if (req.type === "stax/open_app") {
    // If side panel is supported, open it for an Edge-like experience.
    try {
      if (chrome.sidePanel?.open) {
        await chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT });
        return ok(current);
      }
    } catch {
      // ignore
    }
    await chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
    return ok(current);
  }

  if (req.type === "stax/export_state") return { ok: true, value: current };

  if (req.type === "stax/import_state") {
    if (!req.state || req.state.schemaVersion !== 1) return err("Unsupported import format.");
    await saveState(req.state);
    push(req.state);
    return ok(req.state);
  }

  // Mutations always copy state shallowly (immutability-by-convention).
  const next: StaxState = structuredClone(current);

  const commit = async () => {
    await saveState(next);
    push(next);
    return ok(next);
  };

  switch (req.type) {
    case "stax/create_collection": {
      const ts = Date.now();
      const id = crypto.randomUUID();
      next.collectionsById[id] = {
        id,
        parentId: req.parentId,
        title: (req.title ?? "New collection").trim() || "New collection",
        color: "#111827",
        iconType: "emoji",
        iconValue: "📚",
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
      next.collectionsById[req.id] = { ...c, ...req.patch, updatedAt: Date.now() };
      return commit();
    }
    case "stax/move_collection": {
      const c = next.collectionsById[req.id];
      if (!c) return err("Collection not found.");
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
      if (!next.collectionsById[req.id]) return err("Collection not found.");
      await deleteCollectionRecursive(next, req.id);
      return commit();
    }
    case "stax/create_card": {
      const colId = req.collectionId;
      if (!next.collectionsById[colId]) return err("Collection not found.");
      const ts = Date.now();
      const id = crypto.randomUUID();
      const url = normalizeUrl(req.url);
      if (!isHttpUrl(url)) return err("Only http(s) URLs are supported.");
      const dup = findDuplicateCard(next, url);
      if (dup) {
        next.ui.selectedCollectionId = dup.collectionId;
        touchRecent(next, dup.collectionId);
        return commit();
      }
      next.cardsById[id] = {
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
      };
      next.cardIdsByCollectionId[colId] = insertIntoArray(getCardIds(next, colId), id, 0);
      touchRecent(next, colId);
      return commit();
    }
    case "stax/update_card": {
      const card = next.cardsById[req.id];
      if (!card) return err("Card not found.");
      next.cardsById[req.id] = { ...card, ...req.patch, updatedAt: Date.now() };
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
      next.cardsById[req.id] = { ...card, collectionId: req.newCollectionId, updatedAt: Date.now() };
      touchRecent(next, req.newCollectionId);
      return commit();
    }
    case "stax/delete_card": {
      const card = next.cardsById[req.id];
      if (!card) return err("Card not found.");
      if (card.thumbnailKey) await deleteBlob(card.thumbnailKey);
      delete next.cardsById[req.id];
      next.cardIdsByCollectionId[card.collectionId] = getCardIds(next, card.collectionId).filter((x) => x !== req.id);
      return commit();
    }
    case "stax/update_settings": {
      next.settings = {
        ...next.settings,
        ...req.patch,
        capture: { ...next.settings.capture, ...(req.patch.capture ?? {}) },
        ui: { ...next.settings.ui, ...(req.patch.ui ?? {}) }
      };
      return commit();
    }
    case "stax/set_selected_collection": {
      next.ui.selectedCollectionId = req.id;
      if (req.id) touchRecent(next, req.id);
      return commit();
    }
    case "stax/touch_recent_collection": {
      if (next.collectionsById[req.id]) touchRecent(next, req.id);
      return commit();
    }
    case "stax/save_current_tab": {
      const targetCollectionId = req.collectionId;
      if (!next.collectionsById[targetCollectionId]) return err("Collection not found.");
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url) return err("No active tab.");
      const tabId = tab.id;

      const dup = findDuplicateCard(next, tab.url);
      if (dup) {
        next.ui.selectedCollectionId = dup.collectionId;
        touchRecent(next, dup.collectionId);
        return commit();
      }

      const ts = Date.now();
      const cardId = crypto.randomUUID();
      const url = normalizeUrl(tab.url);
      if (!isHttpUrl(url)) return err("Only http(s) URLs are supported.");
      let thumbnailKey: string | null = null;

      if (next.settings.capture.enabled && next.settings.capture.prefer === "screenshot") {
        const blob = await captureTabThumbnail();
        if (blob) {
          thumbnailKey = `thumb:${cardId}:${ts}`;
          await putBlob(thumbnailKey, blob);
        }
      }

      next.cardsById[cardId] = {
        id: cardId,
        collectionId: targetCollectionId,
        url,
        title: (tab.title || url).trim() || url,
        description: "",
        tags: [],
        color: null,
        iconUrl: tab.favIconUrl ?? null,
        thumbnailKey,
        createdAt: ts,
        updatedAt: ts,
        lastOpenedAt: null
      };
      next.cardIdsByCollectionId[targetCollectionId] = insertIntoArray(getCardIds(next, targetCollectionId), cardId, 0);
      next.ui.selectedCollectionId = targetCollectionId;
      touchRecent(next, targetCollectionId);
      return commit();
    }
    default:
      return err("Unknown request.");
  }
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const req = message as StaxRequest;
  handleMessage(req)
    .then((res) => sendResponse(res))
    .catch((e: unknown) => sendResponse(err(e instanceof Error ? e.message : "Unknown error")));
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

chrome.runtime.onInstalled.addListener(() => {
  // Menus are also created on startup; onInstalled can race with that in some browsers.
  // Keep this, but make menu creation idempotent and race-safe.
  void createMenusOnce();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const current = await ensureState();
  const targetCollectionId = current.ui.recentCollectionIds[0] ?? current.ui.selectedCollectionId ?? current.rootCollectionIds[0];
  if (!targetCollectionId) return;

  if (info.menuItemId === "stax-save-link" && info.linkUrl) {
    await handleMessage({ type: "stax/create_card", collectionId: targetCollectionId, url: info.linkUrl });
    return;
  }

  if (info.menuItemId === "stax-save-page") {
    if (tab?.id) {
      await handleMessage({ type: "stax/save_current_tab", collectionId: targetCollectionId });
      return;
    }
    if (info.pageUrl) {
      await handleMessage({ type: "stax/create_card", collectionId: targetCollectionId, url: info.pageUrl });
      return;
    }
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const current = await ensureState();
  const targetCollectionId = current.ui.recentCollectionIds[0] ?? current.ui.selectedCollectionId ?? current.rootCollectionIds[0];
  if (command === "stax-save-current" && targetCollectionId) {
    await handleMessage({ type: "stax/save_current_tab", collectionId: targetCollectionId });
  }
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

// Eager-init for quicker UX
ensureState().then((s) => {
  state = s;
  void createMenusOnce();
  void initSidePanelBehavior();
});

chrome.runtime.onStartup?.addListener(() => {
  void initSidePanelBehavior();
});
