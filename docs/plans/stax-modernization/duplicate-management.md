# Phase 1.3 duplicate management

Open **Manage duplicates** from the workspace toolbar or **Settings → Data**. A collection’s **Find duplicates** menu opens the same manager with the collection preselected. Scan the entire library, the selected collection, or its descendants. Open a group to inspect card titles, folder paths, dates, descriptions, tags, colors, icon references, and full URLs. Saved screenshots load from the profile when requested. Collection paths and content are rendered as text.

| Category | Matching rule | Default selection |
| --- | --- | --- |
| Exact in a collection | Identical saved URL strings in a single collection | Available through **Include suggested exact removals** when one record contains all recognized metadata |
| Tracking variations | Two distinct address forms produce the same key after dropping only recognized tracking parameters | Explicit review |
| Across collections | The exact saved URL exists in more than one collection within the scan | Explicit review |
| Possible matches | Within a collection, URLs differ in hostname spelling, scheme casing, default port, HTTP/HTTPS, or one trailing slash | Explicit review |

Groups can overlap. Use individual removal checkboxes, **Keep only this card**, or **Keep all in this group**. Explicit keep choices protect records when another selected group overlaps. The confirmation shows removal and retention counts, affected groups and collections, exact URL placements that would disappear, and any saved details found only on removed cards. Private bookmarks and the library are unchanged by scanning and previewing. Cleanup removes cards only. It never removes folders.

## URL comparison and save behavior

The comparator keeps the original stored string for exact matching. For suggestions, the browser URL parser normalizes hostname case and IDN spelling, the scheme’s letter case, and standard default ports. Path spelling and Unicode or percent encoding, query order, nontracking parameter values, and fragments are kept. For example, two fragments of the same document, two product IDs, reordered query values, and `www` and bare hosts remain separate. Invalid and unsupported addresses are excluded. Equivalent path encodings are intentionally left unresolved.

Tracking suggestions use the literal keys `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `fbclid`, `gclid`, and `msclkid`. Tracking lookup never navigates to a URL. Query keys suggesting authentication or signatures, common AWS and Google signing prefixes, escaped or ambiguous query names, and ambiguous URL forms are excluded from suggestion rules. For identifiable signed URLs the only possible match is the original exact URL. Credentials in the authority are excluded entirely. Custom signing formats can use arbitrary parameter names, which is one reason tracking suggestions always require review.

For an exact group, suggestions protect nonempty titles and descriptions, tags, color, icon references, and screenshot keys. A URL used as its own title counts as a fallback. Stax suggests a keeper only when a single record contains the group’s meaningful values. Conflicting titles or images and complementary details without one complete record require manual review. Equivalent complete records use the oldest creation date, then a stable ID tie-break. Cleanup keeps the chosen full record and preserves survivor ordering. Metadata merging is deferred. Undo restores removed records as stored, including their usage timestamps.

Tab and URL saves now use the existing IndexedDB URL index as a lookup and confirm the exact URL in the selected collection. The former global lookup could redirect the selection to another collection and stripped fragments before saving. Same-collection repeats show **Already saved in this collection**, and the popup, save bar, and Open Tabs list support intentional copies. **Save all** counts repeats separately. Saving an exact URL in another collection proceeds normally. Existing bookmark imports continue to share exact comparison and retain their existing duplicate options. No migration rewrites a stored URL.

## Storage, safety and undo

An on-demand scan uses the worker’s committed catalog and hash-map grouping. It looks at card records and relevant memberships without reading image blobs. Results and expanded cards are paged in sets of 30, with at most three in-memory scans. A catalog change, an expired scan, or worker termination requires a new scan before confirmation. The serialized worker rechecks the committed catalog revision and reviewed operation ID before making changes. Failed or interrupted transactions leave the catalog intact.

The additive IndexedDB version 4 introduces only a `duplicateCleanup` object store. The latest receipt’s metadata and screenshot pins are stored separately from removed card records and original order lists. The existing transactional commit writes the receipt and removes records atomically, then publishes the existing cross-surface catalog notice. Existing folder, card, bookmark-import, and recovery schemas and indexes remain in place. A pre-v4 build cannot open the upgraded database directly. Portable JSON remains available for transferring the library to an older compatible Stax build.

**Undo last cleanup** is available for seven days. It restores only the removed cards, stable IDs, metadata and placement. Surviving order anchors preserve the original ordering where possible, alongside unrelated additions and metadata edits. A missing or moved destination, a conflicting reorder, or a reused identifier blocks undo without modifying the catalog. A new successful cleanup replaces the prior receipt. Whole-library restoration clears it. Expiration is checked when the browser starts and when cleanup history is accessed. Screenshots remain pinned while undo is available and are reclaimed when no record or recovery copy references them. Transient scans can be repeated after worker suspension, while completed cleanup and undo survive worker or browser restart. [Chrome extension service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

Everything runs locally and works without bookmark access. No permissions or dependencies were added. Stax does not fetch URLs or icons to compare cards, alter native bookmarks, or merge records across collections.

## Verification

Run `npm test`, `npm run typecheck`, and `npm run build`. Use `STAX_DUPLICATE_RUN=smoke` with `npm run test:browser` for the disposable-profile browser smoke, `STAX_DUPLICATE_RUN=bench` for mixed fixtures, or `STAX_DUPLICATE_RUN=unique` for an entirely distinct 50,000-card library. `STAX_DUPLICATE_SIZES` overrides the benchmark sizes. `STAX_CHROME` and `STAX_EXTENSION_DIR` select the browser and build. For screenshots, set `STAX_DUPLICATE_SCREENSHOTS` to an output directory and `STAX_HEADED=1`.

The new files are `src/shared/duplicates.ts`, `src/background/duplicateCleanup.ts`, `src/ui/DuplicateDialog.tsx`, and `tests/duplicate-browser.mjs`. The existing URL service, worker, IndexedDB helper, bookmark planner, navigation, save and settings surfaces, object URL hook, and test harness were extended. The npm scripts and permission manifest were unchanged in this phase.
