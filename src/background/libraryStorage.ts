import type { IDBPTransaction } from "idb";
import { applyRecordChanges, type CatalogChanges, type CatalogNotice, type RecordChanges } from "@/shared/catalogChanges";
import { catalogDb, CATALOG_STORES, readCatalog, readCatalogTransaction, readRecoveryHeader, readRecoverySnapshot,
  type CatalogMeta, type CatalogSchema } from "@/shared/catalogDb";
import { createDefaultState } from "@/shared/defaults";
import { readLegacyLibrary, validateLibrary } from "@/shared/libraryValidation";
import { RECOVERY_KEYS, STORAGE_KEY } from "@/shared/stateOps";
import type { ImportRecord } from "@/shared/bookmarksImport";
import type { CleanupHeader, CleanupReceipt } from "@/shared/duplicates";
import type { Card, StaxState } from "@/shared/types";
import { exactUrlKey, normalizeUrl } from "@/shared/url";

const LEGACY_KEYS = [STORAGE_KEY, ...RECOVERY_KEYS];
const AUTHORITY_KEY = "stax_catalog_authority";
const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;
const RECOVERY_CHUNK = 1024;
const WRITE_STORES = [...CATALOG_STORES, "recovery", "blobs", "bookmarkImports", "duplicateCleanup"] as const;
type WriteTx = IDBPTransaction<CatalogSchema, typeof WRITE_STORES, "readwrite">;
type LegacyRecovery = { id: string; createdAt: number; state: StaxState; original: unknown; replaces?: string };
type Snapshot = NonNullable<Awaited<ReturnType<typeof readCatalog>>>;

let queue: Promise<unknown> = Promise.resolve();
let snapshot: Snapshot | undefined;

export function withLibrary<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(async () => {
    if (!snapshot) snapshot = await initialize();
    return operation();
  });
  queue = result.catch(() => {});
  return result;
}

function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const source = left as Record<string, unknown>;
  const target = right as Record<string, unknown>;
  const keys = Object.keys(source);
  return keys.length === Object.keys(target).length &&
    keys.every(key => Object.hasOwn(target, key) && sameData(source[key], target[key]));
}

function failure(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function transaction<T>(operation: (tx: WriteTx) => Promise<T>) {
  const db = await catalogDb();
  const tx = db.transaction(WRITE_STORES, "readwrite", { durability: "strict" });
  const committed = tx.done;
  void committed.catch(() => {});
  try {
    const result = await operation(tx);
    await committed;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* already settled */ }
    await committed.catch(() => {});
    const detail = failure(error);
    if (/quota|disk full/i.test(detail)) {
      throw new Error("Stax storage is full. The library was kept in place. Export a backup and free disk space before trying again.");
    }
    throw new Error(`Stax could not save local data. ${detail}`);
  }
}

const storedCard = (card: Card) => ({ ...card, normalizedUrl: normalizeUrl(card.url) });

function recordChanges<T>(before: Record<string, T>, after: Record<string, T>): RecordChanges<T> {
  const changes: RecordChanges<T> = [];
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) changes.push([key, null]);
  }
  for (const [key, value] of Object.entries(after)) {
    if (before[key] !== value) changes.push([key, value]);
  }
  return changes;
}

async function putCatalog(tx: WriteTx, state: StaxState, meta: CatalogMeta) {
  await Promise.all(CATALOG_STORES.map(name => tx.objectStore(name).clear()));
  const folders = tx.objectStore("collections");
  const cards = tx.objectStore("cards");
  const orders = tx.objectStore("orders");
  const tags = tx.objectStore("tags");
  await Promise.all([
    ...Object.values(state.collectionsById).map(folder => folders.put(folder)),
    ...Object.entries(state.cardIdsByCollectionId).map(([id, ids]) => orders.put(ids, `cards:${id}`)),
    ...Object.entries(state.childCollectionIdsByParentId).map(([id, ids]) => orders.put(ids, `children:${id}`)),
    ...Object.values(state.tagsById).map(tag => tags.put(tag)),
    orders.put(state.rootCollectionIds, "root"),
    tx.objectStore("meta").put(meta, "catalog")
  ]);
  const values = Object.values(state.cardsById);
  for (let i = 0; i < values.length; i += 2048) {
    await Promise.all(values.slice(i, i + 2048).map(card => cards.put(storedCard(card))));
  }
}

async function putRecovery(tx: WriteTx, state: StaxState, info: { id: string; createdAt: number }) {
  const { cardsById, ...library } = state;
  const cards = Object.values(cardsById);
  const assets = new Set<string>();
  for (const card of cards) if (card.thumbnailKey) assets.add(card.thumbnailKey);
  for (const folder of Object.values(state.collectionsById)) {
    if (folder.iconType === "image" && folder.iconValue) assets.add(folder.iconValue);
  }
  const store = tx.objectStore("recovery");
  await store.clear();
  const header = { id: info.id, createdAt: info.createdAt, library, assets: [...assets], chunks: Math.ceil(cards.length / RECOVERY_CHUNK) };
  await store.put(header, "header");
  for (let i = 0; i < header.chunks; i++) {
    const chunk = cards.slice(i * RECOVERY_CHUNK, (i + 1) * RECOVERY_CHUNK);
    await store.put(chunk, i);
    if (!sameData(await store.get(i), chunk)) throw new Error("Could not verify the recovery cards.");
  }
  if (!sameData(await store.get("header"), header)) throw new Error("Could not verify the recovery copy.");
}

function readLegacyCopy(value: unknown): LegacyRecovery {
  const item = value as Partial<LegacyRecovery> & { version?: number } | undefined;
  if (!item || item.version !== 1 || typeof item.id !== "string" || !Number.isSafeInteger(item.createdAt) || item.createdAt! < 0) {
    throw new Error("A previous Stax recovery copy has invalid metadata. The original data was kept in place.");
  }
  return { id: item.id, createdAt: item.createdAt!, state: readLegacyLibrary(item.state), original: item.state, replaces: item.replaces };
}

function legacyRecovery(legacy: Record<string, unknown>, active: unknown) {
  const copies = RECOVERY_KEYS.filter(key => legacy[key] !== undefined).map(key => readLegacyCopy(legacy[key]));
  const repaired = copies.some(copy => copy.state !== copy.original);
  if (copies.length < 2) return { recovery: copies[0], repaired };
  const [a, b] = copies as [LegacyRecovery, LegacyRecovery];
  const [staged, source] = a.replaces === b.id ? [a, b] : [b, a];
  if (staged.replaces === source.id) {
    if (sameData(active, staged.original)) return { recovery: source, repaired };
    if (sameData(active, source.original)) return { recovery: staged, repaired };
  }
  throw new Error("Could not verify the previous interrupted recovery. Stax kept both legacy copies.");
}

async function fingerprint(legacy: Record<string, unknown>) {
  const bytes = new TextEncoder().encode(JSON.stringify(LEGACY_KEYS.map(key => legacy[key] ?? null)));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function makeMeta(state: StaxState, current?: CatalogMeta): CatalogMeta {
  return {
    ...current,
    schemaVersion: 1,
    revision: (current?.revision ?? 0) + 1,
    settings: state.settings,
    ui: state.ui,
    count: Object.keys(state.cardsById).length
  };
}

async function initialize(): Promise<Snapshot> {
  const local = chrome.storage.local;
  const flags = await local.get(AUTHORITY_KEY);
  let active = await readCatalog();
  if (!active) {
    if (flags[AUTHORITY_KEY] !== undefined) {
      throw new Error("The Stax catalog is missing. Existing data was kept in place. A portable backup can be restored in a fresh Stax profile.");
    }
    const legacy = await local.get(LEGACY_KEYS);
    const stored = legacy[STORAGE_KEY];
    try {
      const state = stored === undefined ? createDefaultState() : readLegacyLibrary(stored);
      if (stored === undefined && RECOVERY_KEYS.some(key => legacy[key] !== undefined)) {
        throw new Error("A previous recovery copy exists without its active library.");
      }
      const { recovery, repaired } = legacyRecovery(legacy, stored);
      const meta = makeMeta(state);
      if (stored !== undefined) {
        meta.legacy = { fingerprint: await fingerprint(legacy) };
        if (state === stored && !repaired) meta.legacy.expiresAt = Date.now() + RETAIN_MS;
      }
      active = await transaction(async tx => {
        await putCatalog(tx, state, meta);
        if (recovery) await putRecovery(tx, recovery.state, recovery);
        const verified = await readCatalogTransaction(tx);
        if (!verified || !sameData(verified.state, state) || !sameData(verified.meta, meta)) {
          throw new Error("Migration read-back did not match the validated Stax library.");
        }
        validateLibrary(verified.state);
        return verified;
      });
    } catch (error) {
      throw new Error(`Stax could not initialize the catalog. Existing data was kept in place. ${failure(error)}`);
    }
  } else {
    validateLibrary(active.state);
    if (Object.keys(active.state.cardsById).length !== active.count) {
      throw new Error("The catalog card count could not be verified. Existing data was kept in place.");
    }
  }
  if (!flags[AUTHORITY_KEY]) {
    try {
      await local.set({ [AUTHORITY_KEY]: true });
    } catch (error) {
      throw new Error(`Stax verified the catalog but could not mark migration complete. Free extension storage and try again. ${failure(error)}`);
    }
  }
  if (active.meta.legacy?.expiresAt !== undefined && active.meta.legacy.expiresAt <= Date.now()) {
    try {
      const legacy = await local.get(LEGACY_KEYS);
      const hasLegacy = LEGACY_KEYS.some(key => Object.hasOwn(legacy, key));
      if (!hasLegacy || await fingerprint(legacy) === active.meta.legacy.fingerprint) {
        if (hasLegacy) await local.remove(LEGACY_KEYS);
        const { legacy: _removed, ...meta } = active.meta;
        await transaction(tx => tx.objectStore("meta").put(meta, "catalog"));
        active = { ...active, meta };
      }
    } catch (error) {
      console.warn("Stax retained the previous library after a cleanup error.", error);
    }
  }
  return active;
}

export function readLibrary() {
  return snapshot!.state;
}

export function libraryRevision() {
  return snapshot!.revision;
}

function publish(next: Snapshot, changes?: CatalogChanges) {
  snapshot = next;
  const notice: CatalogNotice = { type: "stax/catalog_committed", revision: next.revision, count: next.count };
  if (changes) notice.changes = changes;
  void chrome.runtime.sendMessage(notice).catch(() => {});
}

export async function findSavedUrl(url: string, collectionId: string) {
  const db = await catalogDb();
  const candidates = await db.getAllFromIndex("cards", "normalizedUrl", normalizeUrl(url));
  return candidates.find(card => card.collectionId === collectionId && exactUrlKey(card.url) === exactUrlKey(url));
}

export async function commitLibrary(current: StaxState, next: StaxState, cards: RecordChanges<Card>, blobs: Map<string, Blob>,
  imports: RecordChanges<ImportRecord> = [], cleanup?: CleanupReceipt) {
  const changes: CatalogChanges = {
    cards,
    collections: recordChanges(current.collectionsById, next.collectionsById),
    children: recordChanges(current.childCollectionIdsByParentId, next.childCollectionIdsByParentId),
    membership: recordChanges(current.cardIdsByCollectionId, next.cardIdsByCollectionId)
  };
  if (current.rootCollectionIds !== next.rootCollectionIds) changes.roots = next.rootCollectionIds;
  if (current.settings !== next.settings) changes.settings = next.settings;
  if (!sameData(current.ui, next.ui)) changes.ui = next.ui;

  let count = snapshot!.count;
  for (const [key, value] of cards) {
    if (value === null) count--;
    else if (!Object.hasOwn(current.cardsById, key)) count++;
  }
  const meta = { ...snapshot!.meta, revision: snapshot!.revision + 1, settings: next.settings, ui: next.ui, count };
  await transaction(async tx => {
    const cardStore = tx.objectStore("cards");
    const folders = tx.objectStore("collections");
    const order = tx.objectStore("orders");
    const orders = [
      ...changes.children.map(([key, value]) => [`children:${key}`, value] as const),
      ...changes.membership.map(([key, value]) => [`cards:${key}`, value] as const)
    ];
    const undo = tx.objectStore("duplicateCleanup");
    const header: CleanupHeader | undefined = cleanup && { id: cleanup.id, removed: cleanup.removed, undoUntil: cleanup.undoUntil,
      undone: cleanup.undone, assets: [...new Set(cleanup.cards.flatMap(card => card.thumbnailKey ? [card.thumbnailKey] : []))] };
    await Promise.all([
      ...cards.map(([key, value]) => value === null ? cardStore.delete(key) : cardStore.put(storedCard(value))),
      ...changes.collections.map(([key, value]) => value === null ? folders.delete(key) : folders.put(value)),
      ...orders.map(([key, value]) => value === null ? order.delete(key) : order.put(value, key)),
      ...[...blobs].map(([key, blob]) => tx.objectStore("blobs").put(blob, key)),
      ...imports.map(([key, value]) => value === null
        ? tx.objectStore("bookmarkImports").delete(key) : tx.objectStore("bookmarkImports").put(value, key)),
      ...(cleanup && header ? [undo.put(header, "latest"), cleanup.undone ? undo.delete("data") : undo.put(cleanup, "data")] : []),
      ...(changes.roots ? [order.put(changes.roots, "root")] : []),
      tx.objectStore("meta").put(meta, "catalog")
    ]);
  });
  applyRecordChanges(next.cardsById, cards);
  publish({ state: next, revision: meta.revision, count, meta },
    cards.length + changes.collections.length < 1500 ? changes : undefined);
}

export async function replaceLibrary(current: StaxState, candidate: StaxState, assets = new Map<string, Blob>()) {
  const meta = makeMeta(candidate, snapshot!.meta);
  const retired = await transaction(async tx => {
    const previous = await tx.objectStore("recovery").get("header");
    const cleanup = await tx.objectStore("duplicateCleanup").get("latest");
    await putRecovery(tx, current, { id: crypto.randomUUID(), createdAt: Date.now() });
    await putCatalog(tx, candidate, meta);
    await tx.objectStore("bookmarkImports").clear();
    await tx.objectStore("duplicateCleanup").clear();
    await Promise.all([...assets].map(([key, blob]) => tx.objectStore("blobs").put(blob, key)));
    const [count, storedMeta] = await Promise.all([tx.objectStore("cards").count(), tx.objectStore("meta").get("catalog")]);
    if (count !== meta.count || !sameData(storedMeta, meta)) throw new Error("Could not verify the restored catalog.");
    const retired = new Set(previous && !Array.isArray(previous) && Array.isArray(previous.assets) ? previous.assets : []);
    for (const key of cleanupThumbnailKeys(cleanup)) retired.add(key);
    return retired;
  });
  publish({ state: candidate, revision: meta.revision, count: meta.count, meta });
  await removeUnusedAssets(retired, candidate);
}

export async function readRecovery(id?: string) {
  const copy = await readRecoverySnapshot(id);
  if (copy) validateLibrary(copy.state);
  return copy;
}

export function cleanupThumbnailKeys(header?: CleanupHeader | CleanupReceipt) {
  return new Set(header && "assets" in header ? header.assets : []);
}

export async function removeUnusedAssets(keys: Set<string>, active: StaxState) {
  if (!keys.size) return;
  // New portable-import keys could not have been referenced by an older V1 build.
  if (snapshot!.meta.legacy) {
    for (const key of keys) if (!key.startsWith("colicon:restore:")) keys.delete(key);
  }
  if (!keys.size) return;
  try {
    const db = await catalogDb();
    const [recovery, cleanup] = await Promise.all([readRecoveryHeader(), db.get("duplicateCleanup", "latest")]);
    const retained = new Set(recovery?.assets);
    for (const key of cleanupThumbnailKeys(cleanup)) retained.add(key);
    for (const folder of Object.values(active.collectionsById)) {
      if (folder.iconType === "image" && folder.iconValue) retained.add(folder.iconValue);
    }
    const tx = db.transaction(["cards", "blobs"], "readwrite");
    const completed = tx.done;
    void completed.catch(() => {});
    const index = tx.objectStore("cards").index("thumbnailKey");
    const blobs = tx.objectStore("blobs");
    const candidates = [...keys].filter(key => !retained.has(key));
    for (let i = 0; i < candidates.length; i += 1024) {
      await Promise.all(candidates.slice(i, i + 1024).map(async key => {
        if (await index.count(key) === 0) await blobs.delete(key);
      }));
    }
    await completed;
  } catch (error) {
    console.warn("Stax kept image blobs whose references could not be verified.", error);
  }
}
