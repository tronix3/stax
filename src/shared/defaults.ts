import type { Collection, Settings, StaxState } from "./types";

function now() {
  return Date.now();
}

export function createDefaultSettings(): Settings {
  return {
    capture: { enabled: true, maxWidth: 640, quality: 0.75, prefer: "screenshot" },
    ui: { viewMode: "grid", theme: "dark", appearanceVersion: 3 }
  };
}

export function createDefaultState(): StaxState {
  const ts = now();
  const inbox: Collection = {
    id: crypto.randomUUID(),
    parentId: null,
    title: "Inbox",
    color: "#3b82f6",
    iconType: "emoji",
    iconValue: "📥",
    createdAt: ts,
    updatedAt: ts
  };

  return {
    schemaVersion: 1,
    collectionsById: { [inbox.id]: inbox },
    rootCollectionIds: [inbox.id],
    childCollectionIdsByParentId: {},
    cardsById: {},
    cardIdsByCollectionId: { [inbox.id]: [] },
    tagsById: {},
    settings: createDefaultSettings(),
    ui: { expandedCollectionIds: [inbox.id], selectedCollectionId: inbox.id, recentCollectionIds: [inbox.id] }
  };
}

