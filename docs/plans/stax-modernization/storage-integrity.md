# Phase 0.1 storage integrity and safe restoration

The [Phase 0.2 report](scalable-storage.md) documents the transactional catalog and supersedes the local-storage recovery capacity limits below.

## Root cause and write ownership

The old worker kept a mutable global snapshot and an in-flight save promise. A second mutation could replace the in-memory reference while awaiting the previous write, then return success without sending its own state to storage. Async handlers could also begin from stale snapshots. A failed write left memory advanced, so reopening a surface or restarting the worker could expose different state.

The MV3 worker now queues each operation, reads the persisted V1 library inside the queue, validates state, applies the command, and awaits storage before acknowledging the resulting snapshot. Rejections leave the queue usable. The first fresh Inbox is persisted so its ID is stable across worker restarts. A caller that retries the same new-folder ID gets the existing folder, and card creation retains the existing normalized URL guard. The UI does not automatically replay commands after a lost response. [Worker](../../../src/background/index.ts) · [Storage operation queue](../../../src/background/libraryStorage.ts)

| Path | Write behavior |
| --- | --- |
| Collection create, rename, icon metadata, reorder, nesting and recursive delete | One queued worker mutation per command. Nested deletion detaches the subtree and clears the deleted default folder where applicable. |
| Card create, edit, open-time update, reorder, move and delete | Same worker queue, including manual URLs, dragging and per-row tab saves. |
| Popup and library current-tab save, context menu, shortcut and filtered multi-tab save | Same queue across extension pages and browser events. Multi-tab save submits individual card commands and can report partial completion. Context-menu and keyboard saves select the latest persisted default or fallback in the queue. |
| Appearance, capture, default destination, selection and recency | Same queue. Settings controls send only the fields they change, so a second surface's older snapshot cannot overwrite an unrelated setting. |
| File restore and recovery-copy restore | Validate the full candidate, then queue replacement and checkpoint steps with normal saves. |
| Local layout and image data | Width and collapse remain extension-page localStorage preferences. Folder image uploads still stage bytes in the existing IndexedDB from the library surface. The worker owns their metadata references. Thumbnail removal waits until the metadata commit and honors references in the active library and verified recovery copy. |

Extension pages subscribe to local storage changes instead of a worker snapshot broadcast. Initial reads cannot replace a more recent storage event. UI success notices use the worker result, including tab drag-and-drop. A failed structural drop leaves the durable tree unchanged. [UI store](../../../src/ui/store.ts) · [Library](../../../src/ui/pages/Panel.tsx) · [Settings](../../../src/ui/pages/Options.tsx)

## Validation and compatibility

The worker verifies extension-page senders and allowlists patch fields. Restore checks V1 schema, required fields, JSON shape and size, duplicate raw JSON keys, primitive types, safe IDs and identifier uniqueness within maps and ordering lists, exact collection/card membership, parent consistency, cycles, tag references, UI pointers, timestamps and supported URLs. Active card URLs must be HTTP(S). Favicon values use an image URL allowlist, stored colors cannot load a CSS image, and text is rendered through existing React components. The import error identifies the affected area or record without accepting a partially valid library.

Valid older V1 data may lack optional appearance/default-folder fields, empty membership buckets, or a current default-folder target. Legacy recursive deletion could leave empty child buckets for deleted folders. These harmless V1 forms remain readable and are preserved on restore. Nonempty orphaned data and unsupported stored versions are reported and kept in place. [Library validation](../../../src/shared/libraryValidation.ts)

## Restore and recovery

- The options page caps raw files at 20 MiB and passes JSON text to the worker. The worker parses and validates before changing storage. Chrome's storage quota separately limits the compact candidate and its recovery copy.
- The worker reads the latest active library in the queue. Preflight measures current extension-local usage and estimates both storage peaks, before and after replacement, with other keys included. The real browser can still reject a write. On insufficient quota, Stax keeps the active library and advises exporting before freeing space or choosing a smaller file.
- The worker writes a timestamped V1 recovery record to a separate local key, reads it back, validates it, and verifies exact data equality. It then writes the validated candidate to the active key and reads that key back. Only a confirmed replacement qualifies as success. A failure before the active write can leave a new verified copy of the still-current library.
- There is one retained recovery copy in normal use. Restoring that copy stages a checkpoint in a second slot so the source remains available until replacement is confirmed. After a worker restart, the durable active value identifies which slot to retain. An interrupted operation before replacement leaves the old active state intact. An interrupted operation after replacement keeps the pre-restore checkpoint. The process does not require a multi-key atomic write.
- Settings → Data displays the copy time and offers export or restore. The worker validates the copy again and rejects a stale selection if its ID changed. The recovery copy exists in the same extension installation and can be lost when uninstalling or losing the browser profile. Export keeps a separate metadata copy. JSON carries image keys, not IndexedDB image bytes, so this phase still has no portable asset-inclusive backup. Large libraries may be readable or editable but too large to checkpoint safely inside the same quota. [Chrome storage quota](https://developer.chrome.com/docs/extensions/reference/api/storage#property-local) · [MV3 worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

## Tests and reproducibility

- `npm test` runs Node's built-in test runner on the bundled worker with storage and browser API doubles. It checks disk state, tests 8 and 50 concurrent writes, rejected writes, invalid libraries, valid historical fixtures, actual worker handler routing, settings races, retries, quota failures and durable recovery reconciliation. No testing dependencies were added.
- Run `npm run typecheck` and `npm run build`. Set `STAX_CHROME` to Chrome for Testing, then run `npm run test:browser`. The browser test uses a disposable profile and a loopback test page. Set `STAX_EXTENSION_DIR` to test a specific build, `STAX_HEADED=1` for a headed browser, and `STAX_TEST_CAPACITY=1` to exercise real quota behavior.
- All 41 automated checks passed. Type checking and the production build passed. The repository has no lint script.
- On Chrome for Testing 139.0.7258.138, the original build acknowledged eight concurrent folder saves and persisted one. It also accepted a version-only object and replaced the library with it. The fixed build persisted all eight across both an unpacked extension reload and a full browser process restart.
- Headed and headless Chrome passed nested folder creation, card creation, pointer drag reorder, search, active-tab save via the popup worker request, live updates across extension pages, JSON downloads, valid file restore, invalid file rejection, recovery export and recovery restore. Mid-restore worker termination was exercised in the automated worker tests. Linux Brave (Chromium 157.0.8103.50) passed the same smoke checks headlessly. Edge was not exercised. Browser smoke tests opened extension pages directly, so browser-native toolbar and side-panel entry gestures and screenshot capture remain outside this check.

## Phase 0.2 capacity observations

| Observation | Chrome for Testing result |
| --- | --- |
| Current usage in the small disposable test library | 11,445 bytes across the active library and its recovery copy. |
| 20,000-card synthetic V1 library | 9,322,240 active bytes, roughly 466 bytes per card after allowing for setup records. The fixture used UUID-length IDs, realistic titles and URLs, and empty notes. |
| Additional bytes after restoring the 20,000-card fixture from that small library | A 5,749-byte recovery record, for 9,327,989 bytes total. A copy of the large library would itself cost about 9.32 MB plus metadata. |
| Restore starting from the 20,000-card library | Stax refused a small candidate because writing the checkpoint while the large library was still active would exceed quota. All 20,000 cards stayed intact. |
| 25,000-card fixture and browser-enforced limit | The fixture measured 11,907,146 bytes. Chrome rejected the write with its 10,485,760-byte quota and preserved the existing 20,000 cards. |

These are disposable-profile measurements. Asset bytes live in the existing IndexedDB and are outside this measurement. With records of this size, two equally sized library copies can exhaust the local storage budget around 11,000 cards. Restoring the recovery copy itself may temporarily require three snapshots. Actual capacity varies with the number of folders, field lengths and other extension keys. Measure expected import sizes and latency before choosing a catalog backend or promising an import limit.

## Remaining work

The two Phase 0 release blockers are resolved. Portable image-inclusive backups, large-library scaling, and the broader browser and native-surface matrix are separate follow-up work. No storage-engine, permission or dependency changes were made.
