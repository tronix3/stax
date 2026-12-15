# Phase 1.2 portable backups and export

Open **Settings → Data** to prepare or restore a portable backup, export links, or use the local recovery copy. **Export library** in the workspace toolbar offers the same formats. A folder’s actions menu exports that collection and includes a checkbox for its descendants. Individual card actions export one card. The workspace has no existing multi-card selection UI, so this phase did not add a bulk selection workflow.

| Format | Scope | Contents |
| --- | --- | --- |
| Bookmark HTML | Library, collection with or without subfolders, card | UTF-8 Netscape bookmark HTML with titles, supported URLs, folder hierarchy, empty folders and creation dates rounded down to seconds. |
| Markdown | Library, collection with or without subfolders, card | Folder headings, links and existing card descriptions. Paths in headings distinguish nesting below Markdown’s six heading levels. |
| Plain text | Library, collection with or without subfolders, card | One URL per line, including intentional duplicates. |
| Portable Stax JSON | Whole library or existing whole-library recovery copy | Preserves stable library IDs, folders, cards, settings, metadata and available custom folder images. Screenshot previews remain in the originating profile. |

The export formats follow persisted card and folder order. Stax keeps separate orders for cards and subfolders, so links in a folder precede its subfolders in the exported file. Link formats preserve HTTP and HTTPS URLs, including queries and fragments. Credential-bearing or unsupported links are reported as skipped. HTML and Markdown escape user text and contain no scripts or embedded external images. Returning an HTML file to Stax uses the existing importer and its 64 MiB, 100,000 bookmark, 10,000 folder and nesting limits. Split a library into folder exports when it exceeds native consumer or Stax import limits. Markdown and text have no Stax import path. Scoped JSON is deferred because the current V1 restore replaces the entire library. Use HTML for an additive folder transfer.

Chrome and Brave document bookmark HTML as a browser transfer format. Browser importers can apply their own handling of folders, timestamp precision and URLs. [Chrome bookmark import](https://support.google.com/chrome/answer/96816) · [Brave bookmark import and export](https://support.brave.app/hc/en-us/articles/360019782291-How-do-I-import-or-export-browsing-data)

## Backups and recovery

Settings displays the date the last complete portable backup was prepared in this profile. Confirmation reports the committed folder and card counts and whether referenced custom images were missing. The browser can cancel or block a download after Stax initiates it. Stax reports the download request and cannot verify that a file was saved to disk. Filenames use a local date and a sanitized folder title for collection exports. The file names never contain card URLs.

Recovery copy creation, validation, transactional restoration and retention remain unchanged. Settings shows the recovery creation date and separate export and restore controls. Deleting the browser profile or uninstalling Stax can remove its recovery copy. A portable backup kept outside the profile survives those events. JSON files over the existing 128 MiB restore ceiling can still be exported, with a warning that Stax cannot restore them as one file.

## Implementation and regression checks

Link exports read the catalog in one IndexedDB read-only transaction, then serialize that snapshot locally. Portable JSON reads custom image blobs in the same transaction as the active library or recovery snapshot. This keeps a concurrent restore or asset cleanup from mixing versions in the file. Export leaves the catalog revision, library ordering and recovery state unchanged. Last-prepared time is a separate local UI preference. No schema version, permissions or dependencies changed.

The serializer and filename rules live in `src/shared/libraryExport.ts`. `src/shared/portableBackup.ts` and `src/shared/catalogDb.ts` reuse the existing JSON schema and snapshot reads. The export dialog and download helpers in `src/ui` share the existing settings and menu styles. `tests/storage.test.mjs` covers escaping, nesting, URL and timestamp round trips, empty and deleted scopes, duplicates, filenames, and a concurrent restore that retires the original image during export. The browser mode in `tests/browser-smoke.mjs` covers the actual UI and downloaded files.

Run `npm test`, `npm run typecheck`, and `npm run build`. Use `STAX_EXPORT_RUN=smoke` with `npm run test:browser` for export and restore checks, or `STAX_EXPORT_RUN=50000` for the large download run. Set `STAX_CHROME` and `STAX_EXTENSION_DIR` for the desired browser and build. Add `STAX_EXPORT_NATIVE=1` to the smoke test to open the browser bookmark manager in a disposable headed profile. Select the file path printed by the harness in the native file picker.

All 68 automated checks passed, including the 63 baseline checks. Production build and type checking passed. Disposable Chrome and Brave profiles downloaded all four formats, exported collections with and without descendants and individual cards, reimported HTML into Stax, restored portable JSON with matching image bytes, rejected malformed JSON, and exported and restored the local recovery copy. The Stax flows ran without bookmark access and verified that exports left the catalog revision and recovery state unchanged. Chrome’s native bookmark manager also imported the generated file with nested folders, bookmark titles, URLs, dates and an empty folder intact.

Brave’s Linux native importer showed no bookmarks added after file selection for either the Stax export or a conventional Netscape-format control file. Stax reimport passed in the same Brave build. Brave native interoperability remains unconfirmed, and Edge remains untested. No Stax release blockers were observed. Recheck native import with a supported Brave release and Edge before advertising compatibility with their bookmark managers.

## Large-library measurements

Each run exported the same 50,000 synthetic cards across nested folders with varied titles, descriptions, tags, dates and URLs, plus one custom folder image. The harness timed from clicking the export button until it found the completed download on disk. Measurements include IndexedDB reads, serialization, download and up to approximately 50 ms of polling delay. Runs used disposable Linux/WSL2 profiles on an Intel Core i7-12700KF, with 20 logical CPUs and approximately 16 GiB of RAM. These are single-run observations.

| Format | Bytes | Chrome for Testing 139.0.7258.138 | Brave, Chromium 157.0.8103.50 |
| --- | ---: | ---: | ---: |
| HTML | 10,736,097 | 809 ms | 909 ms |
| JSON | 28,930,967 | 762 ms | 764 ms |
| Markdown | 13,345,445 | 706 ms | 706 ms |
| Plain text | 5,215,120 | 505 ms | 506 ms |
