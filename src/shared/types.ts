export type Id = string;

export type IconType = "none" | "emoji" | "image";

export type Collection = {
  id: Id;
  parentId: Id | null;
  title: string;
  color: string | null;
  iconType: IconType;
  iconValue: string | null; // emoji or blobKey
  createdAt: number;
  updatedAt: number;
};

export type Card = {
  id: Id;
  collectionId: Id;
  url: string;
  archivedBookmarklet?: string;
  title: string;
  description: string;
  tags: Id[];
  color: string | null;
  iconUrl: string | null;
  thumbnailKey: string | null; // blobKey
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number | null;
};

export type Tag = {
  id: Id;
  name: string;
  color: string;
};

export type Settings = {
  capture: {
    enabled: boolean;
    maxWidth: number;
    quality: number; // 0..1
    prefer: "screenshot" | "favicon";
  };
  ui: {
    viewMode: "grid" | "list";
    theme: "light" | "dark" | "system";
    appearanceVersion?: number;
    defaultCollectionId?: Id | null;
  };
};

export type UIState = {
  expandedCollectionIds: Id[];
  selectedCollectionId: Id | null;
  recentCollectionIds: Id[];
};

export type StaxStateV1 = {
  schemaVersion: 1;
  collectionsById: Record<Id, Collection>;
  rootCollectionIds: Id[];
  childCollectionIdsByParentId: Record<Id, Id[]>;
  cardsById: Record<Id, Card>;
  cardIdsByCollectionId: Record<Id, Id[]>;
  tagsById: Record<Id, Tag>;
  settings: Settings;
  ui: UIState;
};

export type StaxState = StaxStateV1;

