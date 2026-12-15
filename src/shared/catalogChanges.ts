import type { Card, StaxState } from "./types";

export type RecordChanges<T> = Array<[string, T | null]>;

export type CatalogChanges = {
  cards: RecordChanges<Card>;
  collections: RecordChanges<StaxState["collectionsById"][string]>;
  children: RecordChanges<string[]>;
  membership: RecordChanges<string[]>;
  roots?: string[];
  settings?: StaxState["settings"];
  ui?: StaxState["ui"];
};

export type CatalogNotice = {
  type: "stax/catalog_committed";
  revision: number;
  count: number;
  changes?: CatalogChanges;
};

export function applyRecordChanges<T>(target: Record<string, T>, changes: RecordChanges<T>): void {
  for (const [key, value] of changes) {
    if (value === null) delete target[key];
    else target[key] = value;
  }
}

function updated<T>(target: Record<string, T>, changes: RecordChanges<T>): Record<string, T> {
  if (!changes.length) return target;
  const result = { ...target };
  applyRecordChanges(result, changes);
  return result;
}

export function applyCatalogChanges(state: StaxState, changes: CatalogChanges, includeCards: boolean): StaxState {
  return {
    ...state,
    cardsById: includeCards ? updated(state.cardsById, changes.cards) : state.cardsById,
    collectionsById: updated(state.collectionsById, changes.collections),
    childCollectionIdsByParentId: updated(state.childCollectionIdsByParentId, changes.children),
    cardIdsByCollectionId: includeCards ? updated(state.cardIdsByCollectionId, changes.membership) : state.cardIdsByCollectionId,
    rootCollectionIds: changes.roots ?? state.rootCollectionIds,
    settings: changes.settings ?? state.settings,
    ui: changes.ui ?? state.ui
  };
}
