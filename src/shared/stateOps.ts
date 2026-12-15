import type { Card, Collection, Id, StaxState } from "./types";

export const STORAGE_KEY = "stax_state";
export const RECOVERY_KEYS = ["stax_recovery", "stax_recovery_swap"] as const;

export function clampIndex(index: number, length: number) {
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(index, Math.max(0, length)));
}

export function removeFromArray<T>(arr: T[], value: T): { next: T[]; index: number } {
  const index = arr.indexOf(value);
  if (index === -1) return { next: arr.slice(), index: -1 };
  const next = arr.slice();
  next.splice(index, 1);
  return { next, index };
}

export function insertIntoArray<T>(arr: T[], value: T, index: number | null): T[] {
  const next = arr.slice();
  const idx = index == null ? next.length : clampIndex(index, next.length);
  next.splice(idx, 0, value);
  return next;
}

export function getChildCollectionIds(state: StaxState, parentId: Id): Id[] {
  return state.childCollectionIdsByParentId[parentId] ?? [];
}

export function getCardIds(state: StaxState, collectionId: Id): Id[] {
  return state.cardIdsByCollectionId[collectionId] ?? [];
}

export function canMoveCollection(state: StaxState, id: Id, newParentId: Id | null): boolean {
  if (newParentId === null) return true;
  if (newParentId === id) return false;
  // Walk up from newParentId; if we hit id, it's a cycle.
  let cursor: Id | null = newParentId;
  while (cursor) {
    if (cursor === id) return false;
    cursor = state.collectionsById[cursor]?.parentId ?? null;
  }
  return true;
}

export function touchUpdated<T extends { updatedAt: number }>(entity: T): T {
  return { ...entity, updatedAt: Date.now() };
}

export function computeCollectionCounts(state: StaxState, collectionId: Id) {
  const childCount = getChildCollectionIds(state, collectionId).length;
  const cardCount = getCardIds(state, collectionId).length;
  return { childCount, cardCount, total: childCount + cardCount };
}

export function getCollectionPathTitles(state: StaxState, collectionId: Id): string[] {
  const titles: string[] = [];
  let cursor: Id | null = collectionId;
  while (cursor !== null) {
    const c: Collection | undefined = state.collectionsById[cursor];
    if (!c) break;
    titles.push(c.title);
    cursor = c.parentId;
  }
  return titles.reverse();
}

export function ensureCollectionInitialized(state: StaxState, collection: Collection) {
  if (!state.cardIdsByCollectionId[collection.id]) state.cardIdsByCollectionId[collection.id] = [];
  if (collection.parentId && !state.childCollectionIdsByParentId[collection.parentId]) {
    state.childCollectionIdsByParentId[collection.parentId] = [];
  }
}

export function ensureCardInitialized(_state: StaxState, _card: Card) {
  // reserved for future invariants
}
