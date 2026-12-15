import type { Id, StaxState } from "./types";

import type { ImportOptions } from "./bookmarksImport";
import type { CleanupRequestOptions, DuplicateCategory, DuplicateScope } from "./duplicates";

export type BookmarkRequest =
  | { type: "stax/bookmark_native" }
  | { type: "stax/bookmark_html"; id: Id }
  | { type: "stax/bookmark_preview"; token: string; options: ImportOptions }
  | { type: "stax/bookmark_items"; token: string; folder: string | null; offset: number }
  | { type: "stax/bookmark_commit"; id: Id }
  | { type: "stax/bookmark_cancel"; token: string }
  | { type: "stax/bookmark_latest" }
  | { type: "stax/bookmark_undo"; id: Id };

export type DuplicateRequest =
  | { type: "stax/duplicate_scan"; scope: DuplicateScope }
  | { type: "stax/duplicate_page"; scan: Id; category: DuplicateCategory; offset: number }
  | { type: "stax/duplicate_details"; scan: Id; group: Id; offset: number }
  | { type: "stax/duplicate_review"; scan: Id; options: CleanupRequestOptions }
  | { type: "stax/duplicate_commit"; scan: Id; id: Id }
  | { type: "stax/duplicate_latest" }
  | { type: "stax/duplicate_undo"; id: Id };

export type StaxRequest = BookmarkRequest | DuplicateRequest
  | { type: "stax/get_state" }
  | { type: "stax/get_revision" }
  | { type: "stax/create_collection"; parentId: Id | null; title?: string; newId?: Id }
  | { type: "stax/update_collection"; id: Id; patch: Partial<{ title: string; color: string; iconType: "none" | "emoji" | "image"; iconValue: string | null }> }
  | { type: "stax/move_collection"; id: Id; newParentId: Id | null; newIndex: number | null }
  | { type: "stax/delete_collection"; id: Id }
  | { type: "stax/create_card"; collectionId: Id; url: string; title?: string; description?: string; allowDuplicate?: boolean }
  | { type: "stax/update_card"; id: Id; patch: Partial<{ title: string; description: string; color: string | null; iconUrl: string | null; tags: Id[]; lastOpenedAt: number | null }> }
  | { type: "stax/move_card"; id: Id; newCollectionId: Id; newIndex: number | null }
  | { type: "stax/delete_card"; id: Id }
  | { type: "stax/save_current_tab"; collectionId: Id; allowDuplicate?: boolean }
  | { type: "stax/open_app" }
  | { type: "stax/open_sidebar" }
  | { type: "stax/export_state" }
  | { type: "stax/import_state"; state: StaxState }
  | { type: "stax/import_json"; text: string }
  | { type: "stax/import_file"; id: Id }
  | { type: "stax/get_recovery" }
  | { type: "stax/export_recovery"; id: Id }
  | { type: "stax/restore_recovery"; id: Id }
  | { type: "stax/update_settings"; patch: { [K in keyof StaxState["settings"]]?: Partial<StaxState["settings"][K]> } }
  | { type: "stax/set_selected_collection"; id: Id | null }
  | { type: "stax/touch_recent_collection"; id: Id };

export type StaxResponse =
  | { ok: true; state: StaxState }
  | { ok: true; value?: unknown }
  | { ok: false; error: string };

export type RecoveryInfo = { id: Id; createdAt: number };

export function alreadySaved(response: StaxResponse) {
  return response.ok && "value" in response && (response.value as { alreadySaved?: boolean } | undefined)?.alreadySaved === true;
}
