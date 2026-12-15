import type { Card, Id, StaxState } from "./types";
import { duplicateUrlKeys } from "./url";

export const DUPLICATE_CATEGORIES = ["exact", "tracking", "across", "possible"] as const;
export const DUPLICATE_PAGE_SIZE = 30;
export type DuplicateCategory = typeof DUPLICATE_CATEGORIES[number];
export type DuplicateScope = { collectionId: Id | null; descendants: boolean };
export type DuplicateReason = "same-folder" | "tracking" | "across-folders" | "host" | "scheme" | "slash";
export type DuplicateGroup = { id: string; category: DuplicateCategory; reason: DuplicateReason; ids: Id[]; keep: Id | null; conflict: boolean };
export type GroupSummary = Omit<DuplicateGroup, "ids"> & { title: string; count: number; locations: string[]; folders: number };
export type DuplicateScan = { id: Id; counts: Record<DuplicateCategory, number>; scanned: number; recommended: number; groupingMs: number };
export type DuplicatePage = { groups: GroupSummary[]; total: number };
export type DuplicateCard = Pick<Card, "id" | "title" | "url" | "description" | "createdAt" | "thumbnailKey" | "color" | "iconUrl"> & {
  collection: string; tags: string[];
};
export type DuplicateDetails = { cards: DuplicateCard[]; total: number };
export type CleanupPreview = { id: Id; removing: number; retaining: number; groups: number; conflicts: number;
  membershipChanges: number; folders: Array<{ title: string; removing: number }>; folderCount: number };
export type CleanupSelection = { group: string; remove: Id[]; keep?: Id; except?: Id[] };
export type CleanupRequestOptions = { suggested: boolean; selections: CleanupSelection[] };
export type CleanupResult = { id: Id; removed: number; undoUntil: number; undone?: boolean };
export type CleanupHeader = CleanupResult & { assets: string[] };
export type CleanupReceipt = CleanupResult & {
  cards: Card[];
  folders: Array<{ id: Id; lineage: Id[]; order: Id[] }>;
};

export function collectionLineage(state: StaxState, id: Id) {
  const lineage: Id[] = [];
  for (let current = state.collectionsById[id]; current; current = current.parentId ? state.collectionsById[current.parentId] : undefined) {
    lineage.push(current.id);
  }
  return lineage.reverse();
}

export function collectionPath(state: StaxState, id: Id) {
  return collectionLineage(state, id).map(part => state.collectionsById[part]!.title).join(" / ");
}

function scopedFolders(state: StaxState, scope: DuplicateScope) {
  if (scope.collectionId === null) return Object.keys(state.collectionsById);
  if (!Object.hasOwn(state.collectionsById, scope.collectionId)) throw new Error("This collection is no longer available. Choose another scope.");
  const result = [scope.collectionId];
  if (scope.descendants) {
    for (let i = 0; i < result.length; i++) {
      for (const child of state.childCollectionIdsByParentId[result[i]!] ?? []) result.push(child);
    }
  }
  return result;
}

function older(left: Card, right: Card) {
  return left.createdAt < right.createdAt || (left.createdAt === right.createdAt && left.id < right.id);
}

const metadataFields = [(card: Card) => card.title === card.url || !card.title.trim() ? "" : card.title,
  (card: Card) => card.description.trim() ? card.description : "", (card: Card) => card.color,
  (card: Card) => card.thumbnailKey, (card: Card) => card.iconUrl];

export function recommendKeep(cards: Card[]): Id | null {
  const values = metadataFields.map(field => new Set(cards.map(field).filter(Boolean)));
  if (values.some(field => field.size > 1)) return null;
  const tags = new Set(cards.flatMap(card => card.tags));
  let best: Card | undefined;
  for (const card of cards) {
    if (metadataFields.some((field, i) => values[i]!.size && !values[i]!.has(field(card)))) continue;
    if (new Set(card.tags).size !== tags.size) continue;
    if (!best || older(card, best)) best = card;
  }
  return best?.id ?? null;
}

export function losesMetadata(cards: Card[], kept: Card[]) {
  const values = metadataFields.map(field => new Set(kept.map(field)));
  const tags = new Set(kept.flatMap(card => card.tags));
  return cards.some(card => metadataFields.some((field, i) => {
    const value = field(card);
    return value && !values[i]!.has(value);
  }) || card.tags.some(tag => !tags.has(tag)));
}

type CardKey = { card: Card; keys: NonNullable<ReturnType<typeof duplicateUrlKeys>> };
type Buckets = Map<string, CardKey | CardKey[]>;

function add(buckets: Buckets, key: string, item: CardKey) {
  const previous = buckets.get(key);
  if (Array.isArray(previous)) previous.push(item);
  else buckets.set(key, previous ? [previous, item] : item);
}

export function discoverDuplicates(state: StaxState, scope: DuplicateScope) {
  const groups: Record<DuplicateCategory, DuplicateGroup[]> = { exact: [], tracking: [], across: [], possible: [] };
  const exact: Buckets = new Map();
  const across: Buckets = new Map();
  const tracking: Buckets = new Map();
  const spelling: Buckets = new Map();
  const schemes: Buckets = new Map();
  const slashes: Buckets = new Map();
  let scanned = 0;
  for (const folder of scopedFolders(state, scope)) {
    for (const id of state.cardIdsByCollectionId[folder] ?? []) {
      const card = state.cardsById[id]!;
      scanned++;
      const keys = duplicateUrlKeys(card.url);
      if (!keys) continue;
      const item = { card, keys };
      const local = `${folder}\n`;
      add(exact, local + keys.exact, item);
      add(across, keys.exact, item);
      if (keys.normalized !== undefined) {
        add(tracking, keys.normalized, item);
        add(spelling, local + keys.base, item);
        add(schemes, local + keys.scheme, item);
        add(slashes, local + keys.slash, item);
      }
    }
  }
  let recommended = 0;
  function collect(buckets: Buckets, category: DuplicateCategory, reason: DuplicateReason, distinct?: (items: CardKey[]) => boolean) {
    for (const items of buckets.values()) {
      if (!Array.isArray(items) || (distinct && !distinct(items))) continue;
      const cards = items.map(item => item.card);
      const keep = recommendKeep(cards);
      if (category === "exact" && keep) recommended += cards.length - 1;
      groups[category].push({ id: `${category}:${groups[category].length}`, category, reason,
        ids: cards.map(card => card.id), keep: category === "exact" ? keep : null, conflict: keep === null });
    }
  }
  const different = (items: CardKey[], key: (item: CardKey) => unknown) => items.some(item => key(item) !== key(items[0]!));
  collect(exact, "exact", "same-folder");
  collect(across, "across", "across-folders", items => different(items, item => item.card.collectionId));
  collect(tracking, "tracking", "tracking", items => items.some(item => item.keys.stripped) && different(items, item => item.keys.base));
  collect(spelling, "possible", "host", items => different(items, item => item.keys.exact));
  collect(schemes, "possible", "scheme", items => different(items, item => item.keys.base?.split(":", 1)[0]));
  collect(slashes, "possible", "slash", items => different(items, item => item.keys.base?.split(/[?#]/, 1)[0]?.endsWith("/")));
  return { groups, scanned, recommended };
}
