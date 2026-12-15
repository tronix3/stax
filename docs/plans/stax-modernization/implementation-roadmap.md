# Stax modernization implementation roadmap

Phase 1.3 delivered [duplicate management](duplicate-management.md) with on-demand discovery, confirmed cleanup and seven-day undo. Snoozd integration is the next planned implementation phase.

Phase 1.2 delivered [portable backups and scoped exports](portable-exports.md) in HTML, Markdown and text, while retaining whole-library JSON restoration and recovery.

Phase 1.1 delivered [read-only native bookmark and HTML import](bookmark-import.md), including preview, transactional execution, and scoped undo.

Phase 0.2 implemented the [transactional catalog and portable JSON backups](scalable-storage.md).

Phase 0.1 delivered and verified the first task. See the [storage integrity report](storage-integrity.md) for the current behavior and measured capacity limits.

## First implementation task

Make the current V1 library durable. Reuse the existing worker command path, TypeScript models and mutation helpers. Serialize initialization and read–validate–write operations, commit from the latest durable state, and publish a snapshot only after storage succeeds. Add runtime validation for messages and V1 state, including supported URLs, bounded fields, unique IDs, complete ordered membership, valid parents and acyclic nesting. Treat an unknown or damaged stored version as recoverable and keep the original state accessible. For replacement, validate the candidate, keep a pre-import recovery copy and surface failures. Preserve identifiers, order, settings, thumbnail keys and the current UI.

Acceptance criteria include eight successful concurrent writes surviving both worker and browser restart, a failed write leaving the previous snapshot readable, invalid imports leaving storage intact, old valid V1 fixtures loading without changing IDs, and a rejected mutation allowing subsequent operations. Verify thumbnail cleanup occurs only when safe. This work addresses both critical findings in the [architecture audit](architecture-audit.md).

## Dependency order

| Order | Deliverable | Dependencies and scope |
| --- | --- | --- |
| 1 | Library write integrity and validation | Current storage, existing commands and unmodified entry points. Establish regression tests and a recovery path before adding bulk writers. |
| 2 | Portable JSON backup, recovery and import preview | Version the portable format independently of the live schema. Include basic settings, metadata and assets, verify a clean-profile round trip, and stage replacement or additive import. |
| 3 | HTML and native bookmark import, duplicate review and multi-placement | Share preview and parsing adapters with a validated batch writer. Provide optional native bookmark access from a user gesture. Preview unsupported schemes, preserved nesting and repeated placements. Add relationship records before an importer would collapse folders. Measure representative libraries before committing to the backend. |
| 4 | Daily save and find | Add the designated quick-save inbox and triage, consistent usage tracking and a unified search/command surface. Reuse library search, tabs filtering and the shared React shell. Verify the native panel and full library fallback across browsers. |
| 5 | Snoozd and scheduled actions | Licensing review can run alongside early phases. After the write-safety foundation and licensing decision, integrate verified one-time wakes, then recurrence, selections and windows. Reuse durable schedule reconciliation for temporary saves with explicit recovery and expiry semantics. [Snoozd plan](snoozd-integration-plan.md) |
| 6 | Browser integrations | Add optional tab groups from the Open Tabs surface and narrowly scoped native bookmark actions after read-only import. Keep native identifiers as external references and test permission denial and revocation. |
| 7 | Notes, metadata, deterministic discovery and full-text | Add notes first, then explicitly enabled page/metadata capture and highlights. Implement smart collection rules and contextual/collection suggestions from available local fields. Add a rebuildable incremental text index when capture and measured query needs justify it. |
| 8 | Optional semantic, AI, MCP and sync/sharing | Gate each independently. Measure local indexing and inference, define data boundaries and credentials for opt-in remote providers, then consider user-selected pairing or transport for sync with explicit conflict, deletion and sharing policy. |

## Preparatory architectural decisions

- Keep MV3 and existing React surfaces. Move storage/validation decisions behind the existing worker interface. Keep feature services scoped to their first actual consumers and use the existing messages, store, theme, icon, layout and menu conventions.
- Introduce versioned migration and restore with a verified commit point. Keep legacy snapshots for recovery and retain stable IDs for cards and collections. Introduce ordered membership rows as part of import or multi-placement. Consider IndexedDB when target size or update/query measurements justify it. [Storage evaluation](architecture-audit.md#indexeddb-decision)
- Use feature flags locally and optional permission requests from an explicit gesture where supported. Check capabilities and grants each time a feature becomes enabled, and keep the library usable when they are absent. Retain no-account and offline operation for core functionality. [Chrome permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions)
- Keep future external integrations at an explicit service boundary. For MCP, decide between user-configured remote transport and a locally installed native host based on the use case. A native host requires separate installation and explicit extension allowlisting. A remote service requires endpoint and authorization decisions. Scope operations and resource access, default to read-only where possible, and make data disclosure explicit. [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) · [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

## Validation and safe releases

1. Keep small pure tests for parsing and version migration, tree and membership invariants, URL policy, and search/rule evaluation. Use Chrome API doubles around the worker for concurrent saves, quota/disk errors, suspend and reload behavior, partial asset writes and missing permissions. Add a real-browser smoke test for regression cases without adding dependencies when existing tooling can cover them.
2. Maintain synthetic V1 fixtures with nested folders, order, duplicate links of different kinds, custom icons, thumbnails, settings, older appearance fields and malformed/unknown versions. Assert exact data preservation after upgrade, restore and clean-profile round trips. For native imports, start with generated bookmark trees and verify the source stays unchanged.
3. Benchmark 1k, 10k, 25k and 50k synthetic resources with varied URL lengths, nesting and notes. Record storage bytes and peak memory, browser cold start, import, edit and search p50/p95, and DOM rendering with real folder sizes. Initial proposed budgets for an agreed reference device are search p95 under 100 ms at 10k and ordinary mutation acknowledgement p95 under 150 ms without capture. Treat failures or quota exceedance as evidence for targeted indexing, paged reads or transactional storage. Reconfirm budgets against whole-browser behavior and supported hardware.
4. Run production build and typecheck, repository tests when available, and headed unpacked tests on current Chrome, Brave and Edge with disposable profiles. Exercise panel/toolbar gestures and keyboard/pointer navigation, duplicate URL behavior, native permission denial/revocation, tab capture, settings, recovery across restart, and wake behavior under suspension, offline use and device sleep. Test older versions only after defining a supported minimum. Record browser builds and untested cases.
5. Package only verified build output. Compare manifest, version and entry points with the intended release, complete a clean-profile smoke test of the package, and confirm upgrade with synthetic existing data. Keep store actions gated on authorization.

## Decisions before later phases

- Confirm GPL-compatible combined distribution or separate reuse authorization, along with source provenance, before bringing Snoozd code or tests into Stax.
- Confirm the intended maximum bookmark-library size before approving a catalog migration. The 25k-card synthetic fixture already exceeds current capacity, so either make that size a storage requirement or advertise and enforce a smaller supported import.
- Agree on the supported browser/version matrix before release. A Chrome headless smoke covers core execution. Native sidebar, private snooze and permission behavior still require headed confirmation.
