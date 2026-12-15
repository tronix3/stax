# Stax feature gap analysis

The Phase 0 baseline below is historic. [Phase 1.1](bookmark-import.md) implements native bookmark and HTML import, with conservative duplicate handling and import undo.

The [Phase 0.2 report](scalable-storage.md) records the current JSON portability and recovery behavior.

The [Phase 0.1 report](storage-integrity.md) updates the JSON validation and local recovery portions of this inventory.

Status reflects Stax 0.1.1. See the [architecture audit](architecture-audit.md) and [roadmap](implementation-roadmap.md).

| Planned feature | Status | Existing foundation and remaining work |
| --- | --- | --- |
| Native browser bookmark migration and import | Not implemented | Reuse the collection tree and card operations. Preview folder and link placements, report excluded URLs and commit a recoverable batch from read-only native access. |
| HTML and JSON import/export | Implemented for bookmarks and whole-library backups | HTML import and scoped HTML, Markdown and text exports preserve portable links. Complete Stax JSON includes custom folder images and retains V1 restore compatibility. [Phase 1.2 report](portable-exports.md) |
| Backup and recovery | Partially implemented | JSON carries metadata and settings. Add asset-inclusive recovery and a verified checkpoint before replacement. |
| Duplicate detection | Implemented | Same-collection exact detection, tracking suggestions, cross-collection matches, possible matches, transactional cleanup, and scoped undo. [Phase 1.3 report](duplicate-management.md) |
| Native bookmark integration | Not implemented | Consider optional search/read or explicit add after import. Establish native provenance and event behavior before linking identities. |
| Quick-save inbox | Partially implemented | New installs get Inbox. Existing popup/menu/shortcut actions save to a chosen, default or recent folder. An explicit inbox action and triage flow remain. |
| Unified search and command palette | Partially implemented | Panel and dashboard share library search with Ctrl/Cmd+K. Tabs have a separate search. Add unified results, keyboard navigation and actionable commands. |
| Snoozd integration | Requires architectural preparation | Reuse Snoozd scheduling, restore, recurrence, undo and tests after a licensing decision and adaptation for isolated storage and reliable recovery. |
| Temporary saves and expiration | Requires architectural preparation | Persist deadlines and use recoverable archive semantics. Share scheduler lifecycle when both features need it. |
| Native tab group integration | Not implemented | Reuse the open-tabs surface. Add feature detection, permission and group metadata capture or restore. |
| Persistent browser side panel | Already implemented | Keep the global panel and shared Library. Verify native toolbar access, gestures and behavior across tab switches. |
| Rule-based smart collections | Not implemented | Evaluate deterministic predicates over saved resources. Keep manually ordered folders independent. |
| Contextual resource recommendations | Not implemented | Try local ranking over saved resources using the current tab where access and user settings permit. |
| Automatic collection suggestions | Not implemented | Use local domain, term and save patterns, leaving the destination choice with the user. |
| Recently accessed and frequently used resources | Partially implemented | Card grid opens update `lastOpenedAt` and the worker tracks recent folders. Add consistent open handling, frequency and resource views. |
| Notes, highlights and webpage metadata | Partially implemented | Card description and tags exist, and active-tab saves capture basic metadata. Add notes editing and opt-in page/highlight extraction and storage. |
| Local full-text search | Requires architectural preparation | Current search scans card metadata. Page text needs explicit capture, a content schema, incremental indexing and removal and rebuild behavior. |
| Optional local semantic search | Requires architectural preparation | Depends on local content access and an index lifecycle. Measure model download, CPU, memory and result quality. |
| Optional AI and MCP integration | Requires architectural preparation | Gate providers and scoped commands behind explicit authorization. Agree on what data can leave the device. |
| Future synchronization and collection sharing | Requires architectural preparation | Stable IDs help. A future design needs membership IDs, revisions, delete/conflict semantics and a transport and privacy model. |

| Overlapping variant | Status | Rationale |
| --- | --- | --- |
| Full native bookmark manager or automatic bidirectional mirroring in the initial release | Not recommended or redundant | Native tools already manage bookmarks. Explicit import and one-way actions meet the initial goal while preserving the native tree. |
| Custom replacement for each browser's sidebar | Not recommended or redundant | The current native panel and library fallback cover the relevant surfaces. |
| Browser-wide history ingestion for usage ranking | Not recommended or redundant | Stax opens can power the first version without a history grant. |
| Duplicate resource rows for multi-collection placement | Not recommended or redundant | Independent placement records preserve order and reference a shared resource. Existing duplicate records can remain distinct until reviewed. |
