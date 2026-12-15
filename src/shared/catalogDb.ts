import { openDB, type DBSchema, type IDBPObjectStore } from "idb";
import type { Card, Collection, Id, Settings, StaxState, Tag, UIState } from "./types";
import type { ImportRecord } from "./bookmarksImport";
import type { CleanupHeader, CleanupReceipt } from "./duplicates";
import type { RecoveryInfo } from "./messages";

export const CATALOG_DB = "stax_blobs";
export const CATALOG_VERSION = 4;
export const CATALOG_STORES = ["collections", "cards", "orders", "tags", "meta"] as const;

export type CatalogMeta = {
  schemaVersion: 1;
  revision: number;
  settings: Settings;
  ui: UIState;
  count: number;
  legacy?: { expiresAt?: number; fingerprint: string };
};

type StoredCard = Card & { normalizedUrl: string };
type RecoveryHeader = RecoveryInfo & { library: Omit<StaxState, "cardsById">; assets: string[]; chunks: number };

export interface CatalogSchema extends DBSchema {
  blobs: { key: string; value: Blob };
  collections: { key: Id; value: Collection };
  cards: {
    key: Id;
    value: StoredCard;
    indexes: { collectionId: Id; normalizedUrl: string; thumbnailKey: string };
  };
  orders: { key: string; value: Id[] };
  tags: { key: Id; value: Tag };
  meta: { key: "catalog"; value: CatalogMeta };
  recovery: { key: string | number; value: RecoveryHeader | Card[] };
  bookmarkImports: { key: string; value: ImportRecord };
  duplicateCleanup: { key: "latest" | "data"; value: CleanupHeader | CleanupReceipt };
  upload: { key: "file"; value: { id: Id; file: Blob } };
}

let connection: ReturnType<typeof openDB<CatalogSchema>> | undefined;

export function catalogDb() {
  if (connection) return connection;
  const opening = openDB<CatalogSchema>(CATALOG_DB, CATALOG_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) db.createObjectStore("blobs");
      if (oldVersion < 2) {
        db.createObjectStore("collections", { keyPath: "id" });
        const cards = db.createObjectStore("cards", { keyPath: "id" });
        cards.createIndex("collectionId", "collectionId");
        cards.createIndex("normalizedUrl", "normalizedUrl");
        cards.createIndex("thumbnailKey", "thumbnailKey");
        db.createObjectStore("orders");
        db.createObjectStore("tags", { keyPath: "id" });
        db.createObjectStore("meta");
        db.createObjectStore("recovery");
        db.createObjectStore("upload");
      }
      if (oldVersion < 3) db.createObjectStore("bookmarkImports");
      if (oldVersion < 4) db.createObjectStore("duplicateCleanup");
    },
    blocking() {
      void opening.then(db => db.close(), () => {});
      if (connection === waiting) connection = undefined;
    },
    terminated() {
      if (connection === waiting) connection = undefined;
    }
  });
  // A stale extension page can hold the former database open. Fail visibly while
  // allowing that open request to finish and close if the page later goes away.
  let timeout: ReturnType<typeof setTimeout>;
  const waiting = Promise.race([opening, new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("Stax could not open local storage. Close other Stax pages and try again.")), 8000);
  })]);
  connection = waiting;
  void waiting.then(() => clearTimeout(timeout), () => {
    clearTimeout(timeout);
    if (connection === waiting) connection = undefined;
    void opening.then(db => db.close(), () => {});
  });
  return waiting;
}

type CatalogRead = {
  objectStore<K extends typeof CATALOG_STORES[number]>(name: K): Pick<
    IDBPObjectStore<CatalogSchema, typeof CATALOG_STORES, K, "readonly">, "get" | "getAll" | "getAllKeys"
  >;
};

export async function readCatalogTransaction(tx: CatalogRead, includeCards = true) {
  const orderRange = includeCards ? undefined : IDBKeyRange.lowerBound("children:");
  const [meta, collections, orderKeys, orders, tags] = await Promise.all([
    tx.objectStore("meta").get("catalog"),
    tx.objectStore("collections").getAll(),
    tx.objectStore("orders").getAllKeys(orderRange),
    tx.objectStore("orders").getAll(orderRange),
    tx.objectStore("tags").getAll()
  ]);
  if (!meta) return null;
  if (meta.schemaVersion !== 1) throw new Error("Unsupported Stax catalog schema. Existing data was kept in place.");
  const state: StaxState = {
    schemaVersion: 1,
    settings: meta.settings,
    ui: meta.ui,
    rootCollectionIds: [],
    collectionsById: Object.fromEntries(collections.map(item => [item.id, item])),
    cardsById: {},
    cardIdsByCollectionId: {},
    childCollectionIdsByParentId: {},
    tagsById: Object.fromEntries(tags.map(item => [item.id, item]))
  };
  for (let i = 0; i < orderKeys.length; i++) {
    const key = orderKeys[i]!;
    const list = orders[i]!;
    if (key === "root") state.rootCollectionIds = list;
    else if (key.startsWith("cards:")) state.cardIdsByCollectionId[key.slice(6)] = list;
    else if (key.startsWith("children:")) state.childCollectionIdsByParentId[key.slice(9)] = list;
  }
  if (includeCards) {
    const store = tx.objectStore("cards");
    let lower: IDBKeyRange | undefined;
    for (;;) {
      const batch = await store.getAll(lower, 2048);
      for (const { normalizedUrl: _lookup, ...card } of batch) state.cardsById[card.id] = card;
      if (batch.length < 2048) break;
      lower = IDBKeyRange.lowerBound(batch.at(-1)!.id, true);
    }
  }
  return { state, revision: meta.revision, count: meta.count, meta };
}

export async function readCatalog(includeCards = true) {
  const db = await catalogDb();
  const tx = db.transaction(CATALOG_STORES, "readonly");
  const result = await readCatalogTransaction(tx, includeCards);
  await tx.done;
  return result;
}

function recoveryHeader(value: RecoveryHeader | Card[] | undefined) {
  if (value === undefined) return undefined;
  if (Array.isArray(value) || typeof value.id !== "string" || !Number.isSafeInteger(value.createdAt) ||
      !Number.isSafeInteger(value.chunks) || value.chunks < 0 || !Array.isArray(value.assets) || !value.library) {
    throw new Error("The recovery copy has invalid metadata.");
  }
  return value;
}

export async function readRecoveryHeader() {
  const db = await catalogDb();
  return recoveryHeader(await db.get("recovery", "header"));
}

export async function readRecoveryTransaction(store: Pick<IDBPObjectStore<CatalogSchema, ["recovery"], "recovery", "readonly">, "get">, id?: string) {
  const header = recoveryHeader(await store.get("header"));
  if (!header || (id && header.id !== id)) return null;
  const cardsById: StaxState["cardsById"] = {};
  for (let chunk = 0; chunk < header.chunks; chunk++) {
    const records = await store.get(chunk);
    if (!Array.isArray(records)) throw new Error("The recovery copy is missing saved cards.");
    for (const card of records) cardsById[card.id] = card;
  }
  return { info: { id: header.id, createdAt: header.createdAt }, state: { ...header.library, cardsById } };
}

export async function readRecoverySnapshot(id?: string) {
  const db = await catalogDb();
  const tx = db.transaction("recovery", "readonly");
  const result = await readRecoveryTransaction(tx.store, id);
  await tx.done;
  return result;
}
