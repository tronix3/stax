import { catalogDb } from "@/shared/catalogDb";
import { collectionLineage, collectionPath, discoverDuplicates, DUPLICATE_CATEGORIES, DUPLICATE_PAGE_SIZE, losesMetadata,
  type CleanupHeader, type CleanupPreview, type CleanupReceipt, type CleanupRequestOptions, type CleanupResult, type DuplicateCategory,
  type DuplicateDetails, type DuplicateGroup, type DuplicatePage, type DuplicateScan } from "@/shared/duplicates";
import { record, validId } from "@/shared/libraryValidation";
import type { DuplicateRequest, StaxResponse } from "@/shared/messages";
import type { Card, Id, StaxState } from "@/shared/types";
import { cleanupThumbnailKeys, commitLibrary, libraryRevision, readLibrary, removeUnusedAssets, withLibrary } from "./libraryStorage";

const UNDO_MS = 7 * 24 * 60 * 60 * 1000;
const SCAN_MS = 30 * 60 * 1000;
const MAX_SELECTION = 100_000;

type Scan = DuplicateScan & ReturnType<typeof discoverDuplicates> & {
  revision: number;
  expiresAt: number;
  plan?: { preview: CleanupPreview; removals: Set<Id> };
};
const scans = new Map<Id, Scan>();

function value(value: unknown): StaxResponse {
  return { ok: true, value };
}

function receiptInfo(receipt: CleanupResult): CleanupResult {
  return { id: receipt.id, removed: receipt.removed, undoUntil: receipt.undoUntil, undone: receipt.undone };
}

async function latest() {
  const db = await catalogDb();
  const receipt = await db.get("duplicateCleanup", "latest") as CleanupHeader | undefined;
  if (!receipt || receipt.undoUntil > Date.now()) return receipt;
  await db.clear("duplicateCleanup");
  await removeUnusedAssets(cleanupThumbnailKeys(receipt), readLibrary());
}

export function expireDuplicateUndo() {
  return withLibrary(latest);
}

function getGroup(scan: Scan, id: unknown) {
  const match = typeof id === "string" && /^(exact|tracking|across|possible):(0|[1-9]\d{0,8})$/.exec(id);
  const group = match && scan.groups[match[1] as DuplicateCategory][Number(match[2])];
  if (!group) throw new Error("This duplicate group is no longer available. Scan again.");
  return group;
}

function getScan(id: unknown) {
  const scan = validId(id) ? scans.get(id) : undefined;
  if (!scan || scan.expiresAt <= Date.now() || scan.revision !== libraryRevision()) {
    if (scan) scans.delete(scan.id);
    throw new Error("The library changed or the scan expired. Scan again before reviewing or removing cards.");
  }
  return scan;
}

function startScan(req: Extract<DuplicateRequest, { type: "stax/duplicate_scan" }>) {
  const scope = record(req.scope, "Duplicate scan scope", ["collectionId", "descendants"]);
  if ((scope.collectionId !== null && !validId(scope.collectionId)) || typeof scope.descendants !== "boolean") {
    throw new Error("Choose a valid collection scope.");
  }
  const start = performance.now();
  const result = discoverDuplicates(readLibrary(), { collectionId: scope.collectionId, descendants: scope.descendants });
  const counts = { exact: result.groups.exact.length, tracking: result.groups.tracking.length,
    across: result.groups.across.length, possible: result.groups.possible.length };
  const { scanned, recommended } = result;
  const scan = { id: crypto.randomUUID(), counts, scanned, recommended, groupingMs: Math.round(performance.now() - start) };
  for (const [id, previous] of scans) {
    if (previous.expiresAt <= Date.now() || previous.revision !== libraryRevision()) scans.delete(id);
  }
  while (scans.size >= 3) scans.delete(scans.keys().next().value!);
  scans.set(scan.id, { ...result, ...scan, revision: libraryRevision(), expiresAt: Date.now() + SCAN_MS });
  return scan;
}

function getOffset(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid results offset.");
  return value;
}

function groupPage(scan: Scan, category: DuplicateCategory, offset: number): DuplicatePage {
  if (!DUPLICATE_CATEGORIES.includes(category)) throw new Error("Choose a valid duplicate category.");
  const current = readLibrary();
  const groups = scan.groups[category];
  return { total: groups.length, groups: groups.slice(offset, offset + DUPLICATE_PAGE_SIZE).map(({ ids, ...group }) => {
    const folders = [...new Set(ids.map(id => current.cardsById[id]!.collectionId))];
    return { ...group, count: ids.length, folders: folders.length,
      title: current.cardsById[group.keep ?? ids[0]!]!.title.slice(0, 240),
      locations: folders.slice(0, 3).map(id => collectionPath(current, id)) };
  }) };
}

function groupDetails(group: DuplicateGroup, offset: number): DuplicateDetails {
  const current = readLibrary();
  return { total: group.ids.length, cards: group.ids.slice(offset, offset + DUPLICATE_PAGE_SIZE).map(id => {
    const card = current.cardsById[id]!;
    return { id, collection: collectionPath(current, card.collectionId), title: card.title.slice(0, 4096), url: card.url,
      description: card.description.length > 4096 ? `${card.description.slice(0, 4096)}…` : card.description,
      createdAt: card.createdAt, thumbnailKey: card.thumbnailKey, color: card.color,
      tags: card.tags.map(tag => current.tagsById[tag]?.name ?? tag), iconUrl: card.iconUrl ? "available" : null };
  }) };
}

function buildReview(scan: Scan, input: CleanupRequestOptions) {
  const options = record(input, "Cleanup options", ["suggested", "selections"]);
  if (typeof options.suggested !== "boolean" || !Array.isArray(options.selections) || options.selections.length > MAX_SELECTION) {
    throw new Error("Choose a valid set of duplicate cards.");
  }
  const selections = new Map<DuplicateGroup, Id[]>();
  const protectedIds = new Set<Id>();
  let size = 0;
  for (const item of options.selections) {
    const selection = record(item, "Duplicate selection", ["group", "remove", "keep", "except"]);
    const group = getGroup(scan, selection.group);
    const except = selection.except ?? [];
    if (selections.has(group) || !Array.isArray(selection.remove) || !Array.isArray(except) ||
        (size += selection.remove.length + except.length) > MAX_SELECTION ||
        (selection.keep !== undefined && !validId(selection.keep))) {
      throw new Error("Choose a valid set of duplicate cards.");
    }
    const ids = new Set(group.ids);
    if (selection.keep !== undefined && !ids.has(selection.keep)) throw new Error("A retained card is outside the selected group.");
    if ([...selection.remove, ...except].some(id => !validId(id) || !ids.has(id))) throw new Error("A selected card is outside its duplicate group.");
    const keep = selection.keep;
    const included = new Set(selection.remove);
    const excluded = new Set(except);
    for (const id of excluded) protectedIds.add(id as Id);
    if (keep !== undefined && !included.has(keep)) protectedIds.add(keep);
    if (keep === undefined && !included.size) for (const id of ids) protectedIds.add(id);
    selections.set(group, keep === undefined ? selection.remove as Id[] : group.ids.filter(id => !excluded.has(id) && (id !== keep || included.has(id))));
  }
  if (options.suggested) {
    for (const group of scan.groups.exact) {
      if (group.keep && !selections.has(group)) selections.set(group, group.ids.filter(id => id !== group.keep));
    }
  }
  const removals = new Set<Id>();
  for (const ids of selections.values()) for (const id of ids) if (!protectedIds.has(id)) removals.add(id);
  if (!removals.size) throw new Error("Select duplicate cards to remove before reviewing cleanup.");
  if (removals.size > MAX_SELECTION) throw new Error("Review fewer than 100,000 cards at a time.");

  const current = readLibrary();
  const retaining = new Set<Id>();
  let conflicts = 0;
  let groups = 0;
  // Any explicitly reviewed group must still have a survivor after overlapping choices are applied.
  for (const category of DUPLICATE_CATEGORIES) {
    for (const group of scan.groups[category]) {
      if (!selections.get(group)?.some(id => removals.has(id))) continue;
      const kept = group.ids.filter(id => !removals.has(id));
      if (!kept.length) throw new Error("Keep at least one record in each affected duplicate group. Change the overlapping selections and try again.");
      groups++;
      for (const id of kept) retaining.add(id);
      if (losesMetadata(group.ids.map(id => current.cardsById[id]!), kept.map(id => current.cardsById[id]!))) conflicts++;
    }
  }

  const byFolder = new Map<Id, { count: number; urls: Set<string> }>();
  for (const id of removals) {
    const card = current.cardsById[id]!;
    const entry = byFolder.get(card.collectionId) ?? { count: 0, urls: new Set<string>() };
    entry.count++;
    entry.urls.add(card.url);
    byFolder.set(card.collectionId, entry);
  }
  let membershipChanges = 0;
  const folders: CleanupPreview["folders"] = [];
  for (const [id, entry] of byFolder) {
    for (const card of current.cardIdsByCollectionId[id] ?? []) {
      if (!removals.has(card)) entry.urls.delete(current.cardsById[card]!.url);
    }
    membershipChanges += entry.urls.size;
    if (folders.length < 12) folders.push({ title: collectionPath(current, id), removing: entry.count });
  }
  const preview: CleanupPreview = { id: crypto.randomUUID(), groups, removing: removals.size, retaining: retaining.size,
    conflicts, membershipChanges, folders, folderCount: byFolder.size };
  scan.plan = { preview, removals };
  return preview;
}

async function commit(scan: Scan, id: Id, previous?: CleanupHeader) {
  const plan = scan.plan;
  if (!plan || plan.preview.id !== id) throw new Error("Review the current selection before confirming cleanup.");
  const current = readLibrary();
  const cards = [...plan.removals].map(id => current.cardsById[id]!);
  const next = { ...current, cardIdsByCollectionId: { ...current.cardIdsByCollectionId } };
  const folders = [...new Set(cards.map(card => card.collectionId))].map(id => {
    const order = current.cardIdsByCollectionId[id]!;
    next.cardIdsByCollectionId[id] = order.filter(card => !plan.removals.has(card));
    return { id, order, lineage: collectionLineage(current, id) };
  });
  const receipt: CleanupReceipt = { id, cards, folders, removed: cards.length, undoUntil: Date.now() + UNDO_MS };
  await commitLibrary(current, next, cards.map(card => [card.id, null]), new Map(), [], receipt);
  scans.clear();
  await removeUnusedAssets(cleanupThumbnailKeys(previous), next);
  return receiptInfo(receipt);
}

function restoreOrder(original: Id[], live: Id[], restoring: Set<Id>) {
  const positions = new Map(live.map((id, index) => [id, index]));
  const result: Id[] = [];
  let pending: Id[] = [];
  let cursor = 0;
  for (const id of original) {
    if (restoring.has(id)) { pending.push(id); continue; }
    const position = positions.get(id);
    if (position === undefined) continue;
    if (position < cursor) throw new Error("Some surviving cards were reordered. Undo would conflict with those changes.");
    for (; cursor < position; cursor++) result.push(live[cursor]!);
    for (const restored of pending) result.push(restored);
    pending = [];
    result.push(id);
    cursor++;
  }
  if (!cursor && live.length) throw new Error("The original order can no longer be located safely in a changed collection.");
  for (; cursor < live.length; cursor++) result.push(live[cursor]!);
  for (const id of pending) result.push(id);
  return result;
}

async function undo(receipt: CleanupReceipt) {
  if (receipt.undone) return receiptInfo(receipt);
  const current = readLibrary();
  const next = { ...current, cardIdsByCollectionId: { ...current.cardIdsByCollectionId } };
  const restoring = new Set(receipt.cards.map(card => card.id));
  if (receipt.cards.some(card => Object.hasOwn(current.cardsById, card.id) || card.tags.some(tag => !current.tagsById[tag]))) {
    throw new Error("A saved card or tag has changed since cleanup. Stax kept your current library in place.");
  }
  for (const { id, order, lineage } of receipt.folders) {
    const currentLineage = collectionLineage(current, id);
    if (!currentLineage.length || currentLineage.join("\n") !== lineage.join("\n")) {
      throw new Error("A collection was deleted or moved since cleanup. Undo cannot restore the original placement safely.");
    }
    next.cardIdsByCollectionId[id] = restoreOrder(order, current.cardIdsByCollectionId[id] ?? [], restoring);
  }
  const updated = { ...receipt, cards: [], folders: [], undone: true };
  await commitLibrary(current, next, receipt.cards.map(card => [card.id, card]), new Map<string, Blob>(), [], updated);
  scans.clear();
  return receiptInfo(updated);
}

export function handleDuplicateRequest(req: DuplicateRequest): Promise<StaxResponse> {
  return withLibrary(async () => {
    switch (req.type) {
      case "stax/duplicate_scan": return value(startScan(req));
      case "stax/duplicate_page": return value(groupPage(getScan(req.scan), req.category, getOffset(req.offset)));
      case "stax/duplicate_details": {
        const scan = getScan(req.scan);
        return value(groupDetails(getGroup(scan, req.group), getOffset(req.offset)));
      }
      case "stax/duplicate_review": return value(buildReview(getScan(req.scan), req.options));
      case "stax/duplicate_latest": {
        const receipt = await latest();
        return value(receipt && !receipt.undone ? receiptInfo(receipt) : null);
      }
      case "stax/duplicate_commit": {
        const receipt = await latest();
        if (receipt?.id === req.id) return value(receiptInfo(receipt));
        return value(await commit(getScan(req.scan), req.id, receipt));
      }
      case "stax/duplicate_undo": {
        const header = await latest();
        if (!header || header.id !== req.id) throw new Error("Only the latest duplicate cleanup can be undone within seven days.");
        if (header.undone) return value(receiptInfo(header));
        const db = await catalogDb();
        const receipt = await db.get("duplicateCleanup", "data");
        if (!receipt || !("cards" in receipt) || receipt.id !== header.id) throw new Error("The cleanup undo copy is unavailable.");
        return value(await undo(receipt));
      }
      default: throw new Error("Unknown duplicate management command.");
    }
  });
}
