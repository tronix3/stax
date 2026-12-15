import { createDefaultSettings } from "./defaults";
import type { StaxState } from "./types";
import { isHttpUrl } from "./url";

export const MAX_RESTORE_FILE_BYTES = 128 * 1024 * 1024;
const MAX_TEXT_LENGTH = 1024 * 1024;
const encoder = new TextEncoder();

export function invalid(path: string, reason: string): never {
  throw new Error(`${path}: ${reason}`);
}

export function record(value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(path, "expected an object.");
  const object = value as Record<string, unknown>;
  for (const key of Object.keys(object)) {
    if (Object.hasOwn(Object.prototype, key) || (allowed && !allowed.includes(key))) {
      invalid(path, "contains an unexpected property.");
    }
  }
  return object;
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z\d][a-z\d_.:-]{0,255}$/i.test(value)
    && !Object.hasOwn(Object.prototype, value);
}

function id(value: unknown, path: string): string {
  if (!validId(value)) invalid(path, "invalid identifier.");
  return value;
}

function ids(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(path, "expected an identifier list.");
  const seen = new Set<string>();
  for (const item of value) {
    const key = id(item, path);
    if (seen.has(key)) invalid(path, "duplicate identifier.");
    seen.add(key);
  }
  return value;
}

export function string(value: unknown, path: string, max = MAX_TEXT_LENGTH): string {
  if (typeof value !== "string" || value.length > max) invalid(path, "invalid or oversized text.");
  return value;
}

function timestamp(value: unknown, path: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 8.64e15) {
    invalid(path, "invalid timestamp.");
  }
}

function choice(value: unknown, path: string, allowed: readonly string[]): void {
  if (typeof value !== "string" || !allowed.includes(value)) invalid(path, "unsupported value.");
}

function color(value: unknown, path: string): void {
  const text = string(value, path, 128);
  if (!/^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d., %/+\-]+\))$/i.test(text)) {
    invalid(path, "expected a plain color.");
  }
}

export function imageUrl(value: unknown, path: string): void {
  if (value === null) return;
  const text = string(value, path);
  if (/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(text)) return;
  let protocol: string;
  try { protocol = new URL(text).protocol; }
  catch { invalid(path, "invalid image URL."); }
  if (!["https:", "http:", "chrome:", "chrome-extension:", "brave:", "edge:", "blob:"].includes(protocol)) {
    invalid(path, "unsupported image URL scheme.");
  }
}

const collectionFields = ["title", "color", "iconType", "iconValue"] as const;
const cardFields = ["title", "description", "tags", "color", "iconUrl", "lastOpenedAt"] as const;
const captureFields = ["enabled", "maxWidth", "quality", "prefer"] as const;
const appearanceFields = ["viewMode", "theme", "appearanceVersion", "defaultCollectionId"] as const;

function collectionFieldsValid(value: Record<string, unknown>, path: string, partial: boolean): void {
  if (!partial || Object.hasOwn(value, "title")) string(value.title, `${path}.title`);
  if ((!partial || Object.hasOwn(value, "color")) && value.color !== null) color(value.color, `${path}.color`);
  if (!partial || Object.hasOwn(value, "iconType")) choice(value.iconType, `${path}.iconType`, ["none", "emoji", "image"]);
  if ((!partial || Object.hasOwn(value, "iconValue")) && value.iconValue !== null) {
    string(value.iconValue, `${path}.iconValue`, 1024);
  }
}

function cardFieldsValid(value: Record<string, unknown>, path: string, partial: boolean): void {
  if (!partial || Object.hasOwn(value, "title")) string(value.title, `${path}.title`);
  if (!partial || Object.hasOwn(value, "description")) string(value.description, `${path}.description`);
  if (!partial || Object.hasOwn(value, "tags")) ids(value.tags, `${path}.tags`);
  if ((!partial || Object.hasOwn(value, "color")) && value.color !== null) color(value.color, `${path}.color`);
  if (!partial || Object.hasOwn(value, "iconUrl")) imageUrl(value.iconUrl, `${path}.iconUrl`);
  if ((!partial || Object.hasOwn(value, "lastOpenedAt")) && value.lastOpenedAt !== null) {
    timestamp(value.lastOpenedAt, `${path}.lastOpenedAt`);
  }
}

function settingsValid(value: unknown, partial: boolean): void {
  const settings = record(value, "Settings", ["capture", "ui"]);
  if (!partial || Object.hasOwn(settings, "capture")) {
    const capture = record(settings.capture, "Capture settings", captureFields);
    if ((!partial || Object.hasOwn(capture, "enabled")) && typeof capture.enabled !== "boolean") {
      invalid("Capture settings.enabled", "expected a boolean.");
    }
    if ((!partial || Object.hasOwn(capture, "maxWidth")) &&
        (typeof capture.maxWidth !== "number" || !Number.isFinite(capture.maxWidth) || capture.maxWidth <= 0 || capture.maxWidth > 1280)) {
      invalid("Capture settings.maxWidth", "invalid screenshot width.");
    }
    if ((!partial || Object.hasOwn(capture, "quality")) &&
        (typeof capture.quality !== "number" || !Number.isFinite(capture.quality) || capture.quality < 0 || capture.quality > 1)) {
      invalid("Capture settings.quality", "expected a number from 0 through 1.");
    }
    if (!partial || Object.hasOwn(capture, "prefer")) choice(capture.prefer, "Capture settings.prefer", ["screenshot", "favicon"]);
  }
  if (!partial || Object.hasOwn(settings, "ui")) {
    const ui = record(settings.ui, "Appearance settings", appearanceFields);
    if (!partial || Object.hasOwn(ui, "viewMode")) choice(ui.viewMode, "Appearance settings.viewMode", ["grid", "list"]);
    if (!partial || Object.hasOwn(ui, "theme")) choice(ui.theme, "Appearance settings.theme", ["dark", "light", "system"]);
    if (Object.hasOwn(ui, "appearanceVersion") &&
        (typeof ui.appearanceVersion !== "number" || !Number.isSafeInteger(ui.appearanceVersion) || ui.appearanceVersion < 0)) {
      invalid("Appearance settings.appearanceVersion", "invalid version.");
    }
    // Older versions could leave a deleted default. Save routes already fall back to another folder.
    if (Object.hasOwn(ui, "defaultCollectionId") && ui.defaultCollectionId !== null) {
      id(ui.defaultCollectionId, "Appearance settings.defaultCollectionId");
    }
  }
}

export function validateCollectionPatch(value: unknown): void {
  collectionFieldsValid(record(value, "Folder changes", collectionFields), "Folder changes", true);
}

export function validateCardPatch(value: unknown): void {
  cardFieldsValid(record(value, "Card changes", cardFields), "Card changes", true);
}

export function validateSettingsPatch(value: unknown): void {
  settingsValid(value, true);
}

export function readLegacyLibrary(value: unknown): StaxState {
  let state = record(value, "Library");
  if (state.schemaVersion === 1) {
    const folders = record(state.collectionsById, "Folders");
    const affected = new Map<string, Record<string, unknown>>();
    for (const [key, entry] of Object.entries(folders)) {
      const folder = record(entry, "Folder");
      if (folder.parentId !== null && !validId(folder.parentId)) affected.set(key, folder);
    }
    if (affected.size) {
      const placements = new Map<string, string | null>();
      const ambiguous = new Set<string>();
      const addPlacements = (order: unknown, parent: string | null) => {
        if (!Array.isArray(order)) return;
        for (const key of order) {
          if (!affected.has(key)) continue;
          if (placements.has(key)) ambiguous.add(key);
          placements.set(key, parent);
        }
      };
      const children = record(state.childCollectionIdsByParentId, "Child folders");
      let roots = state.rootCollectionIds;
      let childOrders = children;
      if (Object.hasOwn(children, "")) {
        const legacyRoots = ids(children[""], "Legacy top-level folders");
        if (!legacyRoots.every(key => affected.get(key)?.parentId === "")) {
          invalid("Legacy top-level folders", "contains a missing folder or inconsistent parent.");
        }
        roots = ids(roots, "Top-level folders").concat(legacyRoots);
        const { "": _legacyRoots, ...remainingOrders } = children;
        childOrders = remainingOrders;
      }
      addPlacements(roots, null);
      for (const [parent, order] of Object.entries(childOrders)) addPlacements(order, parent);

      // Older builds could save a malformed parent field while adding the folder to an order list.
      const repaired = { ...folders };
      for (const [key, folder] of affected) {
        const parent = placements.get(key);
        if (parent !== undefined && !ambiguous.has(key)) repaired[key] = { ...folder, parentId: parent };
      }
      state = { ...state, collectionsById: repaired, rootCollectionIds: roots, childCollectionIdsByParentId: childOrders };
    }
    if (!Object.hasOwn(state, "settings")) state = { ...state, settings: createDefaultSettings() };
    if (!Object.hasOwn(state, "ui")) {
      const firstRoot = ids(state.rootCollectionIds, "Top-level folders").slice(0, 1);
      state = { ...state, ui: {
        expandedCollectionIds: firstRoot, selectedCollectionId: firstRoot[0] ?? null, recentCollectionIds: firstRoot
      } };
    }
    const cards = record(state.cardsById, "Cards");
    let archivedCards: Record<string, unknown> | undefined;
    for (const [key, entry] of Object.entries(cards)) {
      const card = record(entry, "Card");
      if (typeof card.url !== "string" || !/^javascript:/i.test(card.url.trimStart()) || Object.hasOwn(card, "archivedBookmarklet")) continue;
      // Keep the original value as backup data and leave the navigable URL empty.
      archivedCards ??= { ...cards };
      archivedCards[key] = { ...card, url: "", archivedBookmarklet: card.url };
    }
    if (archivedCards) state = { ...state, cardsById: archivedCards };
  }
  validateLibrary(state);
  return state;
}

export function validateLibrary(value: unknown): asserts value is StaxState {
  const state = record(value, "Library", ["schemaVersion", "collectionsById", "rootCollectionIds",
    "childCollectionIdsByParentId", "cardsById", "cardIdsByCollectionId", "tagsById", "settings", "ui"]);
  if (state.schemaVersion !== 1) invalid("Library", "unsupported schema version. Choose a Stax V1 JSON export.");
  const folders = record(state.collectionsById, "Folders");
  const children = record(state.childCollectionIdsByParentId, "Child folders");
  const roots = ids(state.rootCollectionIds, "Top-level folders");
  const cards = record(state.cardsById, "Cards");
  const memberships = record(state.cardIdsByCollectionId, "Cards by folder");
  const tags = record(state.tagsById, "Tags");
  const folderParents = new Map<string, string | null>();
  const cardOwners = new Map<string, string>();

  for (const [key, entry] of Object.entries(folders)) {
    const path = `Folder ${id(key, "Folders")}`;
    const folder = record(entry, path, ["id", "parentId", ...collectionFields, "createdAt", "updatedAt"]);
    if (folder.id !== key) invalid(path, "identifier does not match its map key.");
    const parent = folder.parentId === null ? null : id(folder.parentId, `${path}.parentId`);
    if (parent !== null && !Object.hasOwn(folders, parent)) invalid(path, "parent folder is missing.");
    folderParents.set(key, parent);
    collectionFieldsValid(folder, path, false);
    timestamp(folder.createdAt, `${path}.createdAt`);
    timestamp(folder.updatedAt, `${path}.updatedAt`);
  }
  for (const [key, entry] of Object.entries(tags)) {
    const path = `Tag ${id(key, "Tags")}`;
    const tag = record(entry, path, ["id", "name", "color"]);
    if (tag.id !== key) invalid(path, "identifier does not match its map key.");
    string(tag.name, `${path}.name`);
    color(tag.color, `${path}.color`);
  }
  for (const [key, entry] of Object.entries(cards)) {
    const path = `Card ${id(key, "Cards")}`;
    const card = record(entry, path, ["id", "collectionId", "url", "archivedBookmarklet", ...cardFields, "thumbnailKey", "createdAt", "updatedAt"]);
    if (card.id !== key) invalid(path, "identifier does not match its map key.");
    const owner = id(card.collectionId, `${path}.collectionId`);
    if (!folderParents.has(owner)) invalid(path, "owning folder is missing.");
    cardOwners.set(key, owner);
    const url = string(card.url, `${path}.url`);
    if (Object.hasOwn(card, "archivedBookmarklet")) {
      const archived = string(card.archivedBookmarklet, `${path}.archivedBookmarklet`);
      if (url !== "" || !/^javascript:/i.test(archived.trimStart())) invalid(path, "invalid archived bookmarklet.");
    } else if (!isHttpUrl(url)) {
      invalid(path, "only valid HTTP and HTTPS card URLs are supported.");
    }
    cardFieldsValid(card, path, false);
    for (const tag of card.tags as string[]) {
      if (!Object.hasOwn(tags, tag)) invalid(path, "references a missing tag.");
    }
    if (card.thumbnailKey !== null) string(card.thumbnailKey, `${path}.thumbnailKey`, 1024);
    timestamp(card.createdAt, `${path}.createdAt`);
    timestamp(card.updatedAt, `${path}.updatedAt`);
  }

  for (const parent of Object.keys(children)) {
    id(parent, "Child folders");
    // Legacy recursive deletion could leave an empty bucket for each removed parent.
    if (!folderParents.has(parent) && ids(children[parent], "Child folders").length) {
      invalid("Child folders", "references a missing parent folder.");
    }
  }

  const visited = new Set<string>();
  const pending: Array<[string, string | null]> = roots.map(root => [root, null]);
  while (pending.length) {
    const [key, parent] = pending.pop()!;
    if (folderParents.get(key) !== parent) invalid("Folder tree", "contains a missing folder or inconsistent parent.");
    if (visited.has(key)) invalid("Folder tree", "contains a duplicate placement or cycle.");
    visited.add(key);
    if (Object.hasOwn(children, key)) {
      for (const child of ids(children[key], `Children of ${key}`)) pending.push([child, key]);
    }
  }
  if (visited.size !== folderParents.size) invalid("Folder tree", "contains a circular or unreachable folder.");

  const placedCards = new Set<string>();
  for (const [owner, keys] of Object.entries(memberships)) {
    if (!folderParents.has(owner)) invalid("Cards by folder", "references a missing folder.");
    for (const key of ids(keys, `Cards in ${owner}`)) {
      if (cardOwners.get(key) !== owner) invalid("Cards by folder", "contains a missing card or inconsistent owner.");
      if (placedCards.has(key)) invalid("Cards by folder", "contains a duplicate placement.");
      placedCards.add(key);
    }
  }
  if (placedCards.size !== cardOwners.size) invalid("Cards by folder", "one or more cards are missing from their folder.");

  settingsValid(state.settings, false);
  const ui = record(state.ui, "Library preferences", ["expandedCollectionIds", "selectedCollectionId", "recentCollectionIds"]);
  const selected = ui.selectedCollectionId === null ? [] : [id(ui.selectedCollectionId, "Selected folder")];
  for (const key of selected.concat(ids(ui.expandedCollectionIds, "Expanded folders"), ids(ui.recentCollectionIds, "Recent folders"))) {
    if (!folderParents.has(key)) invalid("Library preferences", "references a missing folder.");
  }
}

export function parseBackupJson(text: unknown): unknown {
  if (typeof text !== "string") invalid("Restore", "expected a JSON file.");
  if (text.length > MAX_RESTORE_FILE_BYTES || encoder.encode(text).length > MAX_RESTORE_FILE_BYTES) {
    invalid("Restore", "the JSON file is too large for local restoration.");
  }
  let candidate: unknown;
  try { candidate = JSON.parse(text); }
  catch { invalid("Restore", "the file is not valid JSON."); }

  // JSON.parse keeps only the last repeated object key. Reject ambiguity before using the parsed data.
  const keys: Array<Set<string> | null> = [];
  for (const match of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}\[\]]/gs)) {
    if (match[1]) {
      if (!match[2]) continue;
      const key = JSON.parse(match[1]) as string;
      const current = keys.at(-1)!;
      if (current.has(key)) invalid("Restore", `duplicate JSON property ${JSON.stringify(key.slice(0, 80))}.`);
      current.add(key);
    } else if (match[0] === "{" || match[0] === "[") {
      keys.push(match[0] === "{" ? new Set() : null);
      if (keys.length > 12) invalid("Restore", "the JSON structure is too deeply nested.");
    } else {
      keys.pop();
    }
  }
  return candidate;
}
