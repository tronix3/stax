# Phase 1.1 bookmark migration and import

## User workflow

Open **Import bookmarks** from Settings, the library toolbar, or an empty folder. Choose this browser or a Netscape bookmark HTML file. Existing Stax JSON restore remains in Settings → Data.

Browse the source tree, select complete folders or individual bookmarks, and review the counts before committing. The default preserves hierarchy in a new **Browser bookmarks** or **Imported bookmarks** collection. The user can enter a different name, choose an existing collection, flatten the selection, or preserve the hierarchy at the library root. Loose bookmarks in root-level imports get a collection because Stax cards require an owner. Within each parent, Stax preserves sibling folder order and bookmark order. Stax displays folders and cards in separate surfaces, so it does not interleave them in one list.

The review reports source totals, selected counts, exact matches elsewhere in Stax, repeated URLs in the selection, same-destination skips and unsupported items. Browse a source folder and select **Show bookmarks** to see individual items and their supported or unsupported status. Import and undo show pending status and report completion after the IndexedDB transaction commits. Cancel is available before requesting the transaction. The completion screen can open the imported destination.

## Permission and privacy

`bookmarks` is optional. The import screen explains the read before the browser request, which is triggered by clicking **Import from this browser**. Stax checks the grant before reading and before native execution. **Disconnect browser bookmarks** removes the grant. Revocation invalidates an open native draft. An already committed import remains in Stax. A transaction already in flight may finish using the snapshot read while access was granted.

The production implementation calls only `chrome.bookmarks.getTree()`. It does not open any imported tabs, fetch destinations or favicons, transmit bookmark data, or add a history or host permission. Native branches follow the browser-returned tree and order. Special roots are copied when present without requiring fixed IDs or English names. Managed policy branches are reported and skipped. Permission denial leaves HTML import and the rest of Stax accessible. Review the optional permission and the updated privacy disclosure before a store submission. [Chrome Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks) · [Chrome optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions) · [Stax privacy policy](../../../PRIVACY.md)

## Validation, duplication and transaction

The two sources use one normalized representation and planner. The local tokenizer reads Netscape bookmark HTML from Chrome-family and Firefox-style exports. It ignores executable tags, descriptions and embedded resources, handles standard and numeric text entities, UTF-8 and common declared encodings or UTF-16 BOMs, and converts available Netscape creation dates from seconds. When the export has Chromium's generated-file header, Stax decodes quote escapes in URL attributes and preserves literal ampersand sequences. The limits are 64 MiB per HTML file, 100,000 bookmarks, 10,000 folders and 64 levels. Bookmark URLs must be HTTP or HTTPS with a host and without embedded credentials or control characters. Unsupported schemes, missing links and managed bookmarks contribute to skip counts. Malformed structure or resource-limit failures leave the active library unchanged.

Duplicate handling compares trimmed URL strings exactly. Different queries and fragments remain distinct. With skipping enabled, a match in that specific destination collection, including a prior selected bookmark planned for the same destination, is skipped. Matches in another collection are reported and may be imported into the intended placement. Existing titles, notes, timestamps and records are kept.

Native folder provenance uses the browser-provided node identity within the profile. HTML folder provenance is scoped to the same file content. Stax also scopes reuse by destination and layout. Repeating the same default import reuses still-attached folders from that source and skips existing exact URLs in them. Same-name folders with different provenance remain separate. A modified export, a renamed destination choice, or a mapped folder moved outside its planned parent can create separate folders. Provenance is local to this installation and resets on whole-library replacement.

The MV3 worker remains the only catalog writer. IndexedDB v3 adds an import metadata store for a single expiring draft, provenance and the most recent undo receipt. Source HTML passes through the existing one-file staging area and is consumed by the worker. A draft lasts 30 minutes between source read or review and import. Cancel, commit, an observed native-permission revocation, or a later draft access after expiry removes it. An initialized worker queues the final operation, checks the destination against current state and recalculates a stale preview. A changed library requires a fresh confirmation. Import adds only the new folders, cards, order changes and provenance in one transaction. The latest committed plan ID returns the existing receipt if the response was lost, including across a worker restart.

## Undo

Settings offers undo for the latest successful bookmark import for seven days. Undo verifies the signatures of the imported records and membership inside new folders, then removes those records and adjusts their order lists in one transaction. Unrelated later changes remain. If someone edited, opened, moved, or deleted an imported record, or added content to an imported folder, Stax leaves the entire import intact and reports the conflict. A new successful import replaces the previous undo receipt. A no-op repeat leaves it available. JSON replacement resets import receipts and provenance. Undo does not use a full-library restore.

## Files and scope

The implementation adds source readers, a planner and worker commands, the Settings import screen, entry points and a bounded initial render for large folders. It reuses the existing card and collection models, IndexedDB transaction and notice path, style tokens, settings cards and library behavior. The only permission addition is optional `bookmarks`. There are no new dependencies.

[Source readers and types](../../../src/shared/bookmarksImport.ts) · [Planner](../../../src/background/bookmarkPlanning.ts) · [Worker commands](../../../src/background/bookmarkImport.ts) · [Transactional catalog](../../../src/background/libraryStorage.ts) · [Settings flow](../../../src/ui/pages/BookmarkImport.tsx) · [Browser fixtures](../../../tests/bookmark-browser.mjs)

## Verification

Use `npm test`, `npm run typecheck`, and `npm run build`. Set `STAX_CHROME` and `STAX_EXTENSION_DIR` to run the disposable-browser harness with `npm run test:browser`. The `STAX_BOOKMARK_RUN` modes include `native`, `html`, `dense`, `native-bench` and `html-bench`. The harness seeds native bookmark files only in disposable profiles and compares the complete runtime tree before and after import and undo.

All 63 automated checks passed, including the 50 existing checks. Production build and type checking passed. Disposable headed Chrome for Testing 139.0.7258.138 and Brave (Chromium 157.0.8103.50) passed the import flows, including HTML without permission, explicit browser permission denial and grant, full and selective native import, duplicate handling, undo, permission revocation, cross-surface updates and persistence after browser restart, service worker stop and unpacked extension reload. The complete native tree matched its pre-import snapshot after import and undo. The Chrome regression smoke also passed valid and invalid V1 JSON restoration. Edge remains unverified.

The follow-up check `STAX_BOOKMARK_RUN=html-chromium npm run test:browser` passed in headless Chrome for Testing 139.0.7258.138 with a synthetic 34,160,964-byte Chromium-style export containing inline icon data. The file picker accepted the export, preview left the catalog intact, and commit preserved the URL, title and date while deduplicating the repeated link and discarding the icon data. The regular HTML import, repeat import and undo check also passed in the same browser. The automated suite checks rejection above 64 MiB.

For a single benchmark size, set `STAX_BOOKMARK_SIZES`. The native permission scenarios use headed mode for the browser’s permission dialog. An optional `STAX_PROMPT_HELPER` can drive the real dialog in a disposable test environment, or the tester can respond to the prompts manually.

## Performance

Single-run wall-clock times, in milliseconds, on Chrome for Testing 139.0.7258.138 on Linux/WSL2, Intel Core i7-12700KF, 20 logical CPUs and about 16 GiB RAM. Both source types ran against an existing 10,000-card catalog. Fixtures included a dense folder, 12 nested levels, many smaller folders, repeated exact URLs, empty folders and unsupported links. Native reads measured browser/API processing and source conversion. HTML reads included staging and parsing. The planning column includes duplicate comparison and placement. Sync includes the committed write and the other surface displaying the import. Restart includes relaunch and verifying the persisted card count. Undo was executed after the restart.

| Source | Bookmarks | Read/parse | Preview | Plan/duplicates | Commit | Commit + sync | Dense render | Restart | Undo |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HTML | 100 | 28 | 11 | 5 | 39 | 40 | 15 | 495 | 60 |
| HTML | 1,000 | 22 | 10 | 6 | 103 | 106 | 28 | 552 | 116 |
| HTML | 5,000 | 43 | 32 | 16 | 328 | 431 | 29 | 576 | 365 |
| HTML | 10,000 | 110 | 53 | 28 | 628 | 793 | 68 | 650 | 742 |
| HTML | 25,000 | 140 | 101 | 58 | 1,665 | 1,990 | 45 | 744 | 1,781 |
| HTML | 50,000 | 335 | 247 | 160 | 3,457 | 4,039 | 35 | 1,286 | 4,467 |
| Native | 100 | 43 | 19 | 5 | 84 | 94 | 22 | 642 | 58 |
| Native | 1,000 | 17 | 30 | 7 | 128 | 141 | 47 | 659 | 172 |
| Native | 5,000 | 76 | 39 | 16 | 361 | 519 | 56 | 695 | 418 |
| Native | 10,000 | 111 | 49 | 25 | 683 | 837 | 56 | 878 | 806 |
| Native | 25,000 | 255 | 113 | 67 | 1,702 | 2,020 | 147 | 945 | 1,929 |
| Native | 50,000 | 711 | 163 | 106 | 3,208 | 3,687 | 109 | 1,248 | 3,611 |

Both 50,000-item imports added 46,827 bookmarks after exact same-folder duplicate and unsupported-item skips. The separate dense-folder test imported 4,440 cards. An unbounded grid took 1,561 ms and mounted 75,642 DOM elements. Showing the first 180 cards took 44 ms and mounted 3,225 elements after the change. Additional cards load on demand and remain searchable. Drag reorder applies to visible cards in original catalog order.

## Screenshots

Captured from a disposable Chrome profile using synthetic bookmarks. [Source selection](bookmark-screens/bookmark-import-source.png) · [HTML preview](bookmark-screens/bookmark-import-review.png) · [Completed import](bookmark-screens/bookmark-import-complete.png) · [Native preview](bookmark-screens/bookmark-native-review.png)
