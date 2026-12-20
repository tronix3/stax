# Privacy Policy (Stax)

Updated December 19, 2026

Stax is a local-first browser extension. Stax does not send your library or browsing activity to us.

## Summary
- No accounts.
- No analytics/telemetry.
- No remote backend.
- Your collections and saved links stay on your device.

## Data Stax stores (on your device)
Stax stores:
- Collections and cards (URLs, titles, and optional notes you add)
- Settings and UI preferences
- Optional page thumbnails (if enabled)

Storage locations:
- IndexedDB for the library, recovery copies, thumbnails, and custom folder images
- `chrome.storage.local` for catalog migration, retained legacy data and the version number of any unread update notice

## Data Stax transmits
Stax does **not** transmit your saved collections/cards to any developer-controlled server.

Stax may load **website-provided icons (favicons)** to display a site’s icon on cards. If a favicon is fetched from the web, the request is made by your browser to that website (and may reveal standard network information like your IP address to that site). This is not data sent to us.

## Permissions (why they’re needed)
- `storage`: store your data locally
- `tabs` + `activeTab`: save the active tab’s URL/title and optionally capture a thumbnail
- `contextMenus`: right-click “Save to Stax” actions
- `sidePanel`: open Stax in the browser side panel
- Optional `bookmarks` access lets Stax read your browser's bookmark folders when you choose native bookmark import. Stax copies selected items into its local library and leaves native bookmarks unchanged. You can remove access in Settings → Import bookmarks. HTML bookmark file import works without this permission.

Stax processes bookmark previews and imports on your device. Import does not open bookmarks, fetch sites or favicon artwork, or send titles and URLs to a service. A preview can be kept locally until you cancel or complete the import, revoke native access, or the preview expires.

## Contact
For privacy questions or feature requests, email [stax@lavax.io](mailto:stax@lavax.io). The email link opens your mail app without attaching any library data. If you send a message, we receive your email address and what you choose to include.
