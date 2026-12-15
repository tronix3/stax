# Phase 0.2 scalable storage and data portability

Phase 1.1 uses this catalog for [bookmark migration and import](bookmark-import.md) and adds a versioned import metadata store.

## Catalog and ownership

The existing MV3 worker and React screens remain in place. The catalog upgrades the existing `stax_blobs` IndexedDB from version 1 to 2 so image bytes stay in place and newly restored assets can commit with their metadata. The existing idb dependency provides typed request and transaction promises. The library schema in portable V1 JSON remains supported.

| Store | Keys and purpose |
| --- | --- |
| `collections` | Existing collection ID as primary key. Parent IDs and presentation fields stay on records. |
| `cards` | Existing card ID as primary key. Indexes cover collection ID, normalized URL, and thumbnail key. URL lookups enforce existing quick-save duplicate handling. |
| `orders` | Root order, child order by parent, and card order by collection. Moving a record updates its relevant order lists in the same transaction. |
| `tags` | Existing tag ID as primary key. |
| `meta` | Catalog schema, committed revision, count, selection, and library preferences. These settings travel with the library and participate in its transaction. |
| `recovery` | One header and chunks of up to 1,024 cards for the latest verified pre-restore library. |
| `blobs` | The existing IndexedDB blob store and keys. |
| `upload` | One replaceable file-transfer slot. The worker consumes a matching token before it validates the file. The upload is never an active catalog record. |

The worker remains the sole catalog writer. Small operations write affected records, relevant ordering entries, and metadata, without clearing or writing unrelated cards. A worker-local projection provides the existing state operations with committed data. It hydrates from IndexedDB after a worker restart. Individual card changes are applied to the projection only after a strict read-write transaction completes. Bulk replacements and deletions use transactions. Database connections are reused and close on version changes. The original pane layout preferences remain local to extension pages. `chrome.storage.local` holds a small catalog authority marker and temporarily retains legacy data. [Catalog schema](../../../src/shared/catalogDb.ts) · [Worker operations](../../../src/background/index.ts) · [Persistence](../../../src/background/libraryStorage.ts) · [IndexedDB transactions](https://w3c.github.io/IndexedDB/#transaction-construct)

## Migration and downgrade

The worker validates the V1 active library and recovery data before copying. If a Phase 0.1 recovery swap was interrupted, the active value identifies which copy should migrate without editing the legacy keys. While the worker's queue is held, it writes catalog records and the recovery snapshot, checks the recovered data, and compares a catalog read-back to the original IDs, order, relationships, settings and content. IndexedDB exposes the new catalog only when that transaction commits. The worker then records the authority flag. If the transaction fails before commit, a fresh worker can retry from V1. If the worker stops after commit, it recognizes the verified database and completes the flag without reimporting. A missing catalog after a recorded migration produces a recovery error instead of silently opening an empty library or using a stale V1 snapshot.

The original keys remain available for 30 days after migration verification. A later worker initialization removes them only if their fingerprint still matches the migration source. A changed legacy source is retained for inspection. If a V1 folder has a malformed or missing parent identifier, migration can restore that field from its single placement in the saved root or child order. The full hierarchy must still pass validation. Ambiguous or absent placement blocks migration, and any successful repair keeps the original keys without automatic expiration. The worker protects legacy preview references while those data remain. New changes are written to IndexedDB only. Downgrading can expose stale chrome.storage.local data and old code cannot open version 2 of the image database. Use a portable export before a downgrade or profile move. A compatible build is required for the catalog and its images.

The `STAX_LEGACY_PARENT_REPAIR=1` upgrade regression passed in headless Chrome for Testing 139.0.7258.138 and Brave (Chromium 157.0.8103.50) with the Stax 0.1.1 release as the prior build. The fixture includes malformed parent fields, a blank-parent folder list, a bookmarklet, and two image blobs. The repaired catalog and the original V1 value survived a browser restart. Clicking the archived bookmarklet displayed its status without opening a tab.

Some V1 libraries stored top-level folders in a separate list keyed by an empty parent ID. When each entry's parent field agrees with that list, migration appends the entries in their saved order to the regular top-level list and keeps their existing contents. Migration supplies default preferences when the legacy snapshot omitted them, and a null folder color uses the theme styling. Legacy bookmarklets are preserved as archived cards and included as text in JSON backups. Their navigation field is empty, so card actions and link-only exports cannot use the bookmarklet as a URL.

## Cross-surface consistency and restoration

After each commit, the worker publishes a revision and record changes. When the revision is missing or discontinuous, or when a surface reopens or regains focus, the surface checks the current revision and refreshes as needed. Popup and Settings load the folder and settings view and card count without materializing all card records. Panel and dashboard read a consistent snapshot through the shared read-only catalog adapter and apply subsequent incremental messages. Files and initial snapshots avoid Chrome's 64 MiB extension-message ceiling. The public small-snapshot request remains available for compatibility and diagnostics. [Chrome extension messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#message-size-limits)

File restore validates the complete candidate before entering the write queue. In one transaction Stax writes and verifies the current library as a recovery copy, replaces catalog records, and writes portable image assets. A transaction failure rolls back both the replacement and the new checkpoint. Restoring the recovery copy reads the selected snapshot first and uses that same transaction to save the previous active state as the new recovery copy. There is no interval when users can see a new catalog paired with an uncommitted checkpoint. Settings reports progress and preserves the export and restore controls.

## Image portability

- Custom folder images are user-provided blobs and can be irreplaceable. Standard export includes available folder image bytes and MIME type in a versioned `stax-backup` JSON wrapper when needed. Libraries with no available custom images still export in V1 JSON. Import validates the wrapper and remaps imported image keys before committing so an unrelated local blob cannot be overwritten. An export reports unavailable image references.
- Screenshots are local visual previews. They remain accessible after migration and are reused in the same installation where the blob is available. Portable exports keep the metadata reference and omit screenshot bytes. A different profile can show the existing favicon or other fallback. A later capture may reflect a different page state.
- Favicons are stored as existing URL or inline image values. These values are included with card metadata. Loading a remote favicon can require network access, while opening the restored library and displaying included custom images do not.
- The JSON format supports legacy metadata-only files and avoids ZIP, external services and dependencies. There is a 128 MiB input ceiling to bound JSON parsing and memory. Exceptionally large assets or libraries that exceed this envelope need a separate streamed or multi-part backup design. Stax reclaims images retired by recovery rotation when no active, recovery, or retained legacy data refers to them. Older unreferenced image blobs outside that rotation may remain. [Portable backup](../../../src/shared/portableBackup.ts)

## Browser measurements

Single-run wall-clock timings in headless Chrome for Testing 139.0.7258.138, Linux/WSL2, Intel Core i7-12700KF, 20 logical CPUs, approximately 16 GiB RAM. Each fixture uses nested folders, up to 180 cards per leaf, unique URLs and titles, a mix of descriptions, a tag and timestamps. Numbers are synthetic measurements, not p95 latency or guarantees.

| Cards | Input MB | IndexedDB MB after recovery | Bulk insert ms | Workspace startup ms | Collection switch ms | Broad search ms | Add / edit card ms | Add folder ms | Rename + other surface ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.57 | 4.93 | 117 | 119 | 78 | 22 | 48 / 24 | 15 | 15 |
| 5,000 | 2.88 | 14.85 | 422 | 143 | 89 | 39 | 49 / 23 | 11 | 9 |
| 10,000 | 5.76 | 29.29 | 944 | 143 | 85 | 84 | 48 / 42 | 16 | 22 |
| 25,000 | 14.44 | 37.82 | 2,019 | 319 | 96 | 119 | 51 / 31 | 12 | 9 |
| 50,000 | 28.93 | 58.14 | 4,177 | 519 | 144 | 156 | 65 / 47 | 14 | 19 |
| 100,000 | 57.90 | 108.84 | 10,071 | 1,058 | 186 | 398 | 103 / 107 | 32 | 19 |

| Cards | JSON export ms | Exported JSON MB | JSON restore ms | Recovery restore ms | Browser restart + verified catalog ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 59 | 0.69 | 109 | 108 | 291 |
| 5,000 | 111 | 3.47 | 520 | 469 | 410 |
| 10,000 | 217 | 6.94 | 1,091 | 1,093 | 552 |
| 25,000 | 463 | 17.39 | 2,371 | 2,623 | 757 |
| 50,000 | 918 | 34.82 | 5,864 | 5,881 | 1,155 |
| 100,000 | 1,679 | 69.68 | 11,627 | 12,053 | 1,854 |

Bulk insert measures the real file-based restore of each new size over the preceding fixture, including validation, the previous checkpoint and writing data. Same-size restore and recovery include a full checkpoint. Search includes rendering the existing capped result list. Storage is the browser's estimate after normal operations with a recovery copy and can include allocated database space. Restart includes Chrome launch, reopening Settings, and validating the catalog count and retained recovery ID. The 100,000-card export exceeded the single-message size ceiling and still round-tripped through the file upload path. The 25,000-card and larger fixtures exceed V1 local storage capacity and cannot be used as V1 migration sources.

| Legacy source cards | Migration and first workspace paint |
| ---: | ---: |
| 1,000 | 212 ms |
| 5,000 | 717 ms |
| 10,000 | 1,780 ms |

Migration timing starts when the updated build opens its workspace after Chrome reloads the same unpacked installation. Each legacy fixture fit in chrome.storage.local, had an existing Phase 0.1 recovery copy, and was checked against the original library and image bytes after migration. The one-card upgrade from the pre-Phase 0.1 Stax 0.1.1 build took 138 ms. The one-card Phase 0.1 upgrade took 122 ms in the final smoke run.

Search still scans the local projection. Normal 50,000-card edits and saves remained responsive in the tested layout. Broad searches and restart hydration cost more at 100,000. The benchmark limits individual leaf size, so it does not establish a safe maximum for rendering a single folder with tens of thousands of cards. Neither virtualization nor a separate search index was added.

## Quota and operational limits

In the Chrome benchmark `navigator.storage.estimate()` reported an origin quota of approximately 649 GB on this host. Linux Brave 157.0.8103.50 reported 2 GiB in its smoke profile. Both reported `navigator.storage.persisted()` as false. These estimates reflect the tested browsers and profiles. They do not guarantee allocated disk space. IndexedDB still shares the origin's quota with other extension storage, including images. The transactional copy and replacement can need temporary disk space beyond the final retained catalog and recovery copy. On quota failure Stax keeps the previous library and checkpoint. Storage pressure or a deleted profile can remove local data. Uninstallation can remove the extension's storage. Retained recovery and migration copies share this profile. Keeping a portable file outside the extension is the recovery path for profile loss. No storage permission, persistence request, accounts, or network dependency were added. [Chrome extension storage](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) · [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) · [Browser quota and eviction model](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)

## Reproduction

Run `npm test`, `npm run typecheck`, and `npm run build`. Use `STAX_CHROME` to select a browser executable and `STAX_EXTENSION_DIR` for an isolated build. `npm run test:browser` uses a disposable profile. Set `STAX_UPGRADE_FROM` to a previous unpacked build to exercise the same-profile upgrade. The harness bumps the version in a temporary copy only. Use `STAX_LEGACY_SIZE` for a larger legacy fixture and `STAX_BENCHMARK=1` for the six-size performance run.


## Acceptance checks

- All 50 automated checks passed, including the adapted 41 Phase 0.1 checks. New cases exercise schema initialization, matching legacy cleanup, interrupted migration before and after commit, failed migration verification, recovery rollback, single-record writes, portable bytes and bounded image retention. Production build and type checking passed. The repository has no lint script.
- Chrome for Testing passed actual same-profile upgrades from Stax 0.1.1 and Phase 0.1, preserving stable IDs, nested order, existing recovery data, custom image bytes and thumbnail bytes. It also passed the eight-save and invalid-restore regressions, portable image restore, pointer reorder, tab save, search and cross-surface updates.
- Headless Chrome and Linux Brave passed the original eight-save reproduction with eight persisted records, invalid JSON rejection, worker stop and on-demand restart, extension reload and full browser restart. The six-size capacity run used Chrome. Edge and browser-native toolbar and sidebar gestures were outside this test harness.
- No blockers were found in the tested Phase 0.2 scope. The 128 MiB restore envelope, same-profile recovery, omission of screenshot bytes from portable files, and unmeasured single-folder rendering extremes remain limitations. The next phase can use the transactional batch path for a read-only native bookmark import preview with duplicate and folder-placement handling.
