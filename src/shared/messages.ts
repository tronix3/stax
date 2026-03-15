import type { Id, StaxState } from "./types";

export type StaxRequest =
  | { type: "stax/get_state" }
  | { type: "stax/create_collection"; parentId: Id | null; title?: string }
  | { type: "stax/update_collection"; id: Id; patch: Partial<{ title: string; color: string; iconType: "none" | "emoji" | "image"; iconValue: string | null }> }
  | { type: "stax/move_collection"; id: Id; newParentId: Id | null; newIndex: number | null }
  | { type: "stax/delete_collection"; id: Id }
  | { type: "stax/create_card"; collectionId: Id; url: string; title?: string; description?: string }
  | { type: "stax/update_card"; id: Id; patch: Partial<{ title: string; description: string; color: string | null; iconUrl: string | null; tags: Id[]; lastOpenedAt: number | null }> }
  | { type: "stax/move_card"; id: Id; newCollectionId: Id; newIndex: number | null }
  | { type: "stax/delete_card"; id: Id }
  | { type: "stax/save_current_tab"; collectionId: Id }
  | { type: "stax/open_app" }
  | { type: "stax/open_sidebar" }
  | { type: "stax/export_state" }
  | { type: "stax/import_state"; state: StaxState }
  | { type: "stax/update_settings"; patch: Partial<StaxState["settings"]> }
  | { type: "stax/set_selected_collection"; id: Id | null }
  | { type: "stax/touch_recent_collection"; id: Id };

export type StaxResponse =
  | { ok: true; state: StaxState }
  | { ok: true; value?: unknown }
  | { ok: false; error: string };

export type StaxPush =
  | { type: "stax/state_changed"; state: StaxState };
