# Stax 0.1.2

## Chrome Web Store submission

1. Check that the [public privacy policy](https://github.com/tronix3/stax/blob/main/PRIVACY.md) includes optional bookmark access and local storage details.
2. Open [Developer Dashboard](https://chrome.google.com/webstore/devconsole) and select the [existing Stax item](https://chromewebstore.google.com/detail/stax/nophacfgbmnkcpmaoldmabbaeecofife). Under **Package**, upload only `stax-0.1.2.zip`.
3. Under **Store listing**, paste [the description](store-listing.txt) and select the five numbered 1280 × 800 PNGs in [screenshots](screenshots/). Add the [440 × 280 small tile](graphics/stax-small-440x280.png) and [1400 × 560 marquee](graphics/stax-marquee-1400x560.png) in their respective fields. The manifest supplies the short description and the [128 × 128 icon](graphics/stax-icon-128.png).
4. Under **Privacy practices**, review the declarations and optional bookmark permission below. Save the changes, select **Submit for review** and leave automatic publishing after approval enabled. Check the review status in the dashboard.

### Store artwork

[Preview the gallery](store-preview.png). The separate `stax-0.1.2-store-assets.zip` contains all eight images. Extract it before choosing files in the dashboard. Only the extension ZIP goes in **Package**.

Lead with the Japan collection, then show the dark sidebar beside a travel guide, library search, the compact light sidebar beside a type specimen, and bookmark import. The screenshots come from the packaged extension in Chrome with local sample pages, synthetic bookmarks, custom sample icons and generated travel previews. The promotional tiles use a dimensional interpretation of the Stax mark. The supplied store icon matches the packaged icon byte for byte.

[Alternate screenshots](alternates/) include the full library folder and export views and two more sidebar layouts. [Sidebar-only close-ups](sidebar-only/) are for reference. Use the full 1280 × 800 captures for the store. The separate `stax-0.1.2-sidebar.zip` includes all four sidebar scenes and both close-ups.

### Single purpose

Stax helps people save, organize and find web pages in a local library of visual collections.

### Optional bookmarks permission

When you choose “Import from this browser” in Settings, Stax requests access to read the browser’s bookmark tree. It shows a local preview and copies only the items you select into Stax. It does not edit or delete browser bookmarks. You can disconnect access in Settings. Importing a bookmarks HTML file requires no bookmark permission.

### Reviewer steps

No login is needed. Open Stax, choose Settings → Bookmarks and select a browser or HTML source. Preview the selection before importing. In Settings → Data, review duplicate cards or choose an export format. Settings → What’s new is available on fresh installs and after upgrades.

## Release checks

The library uses a versioned IndexedDB catalog and retains legacy data for recovery during migration. JSON backups include custom folder images and omit screenshot previews. Required permissions are unchanged from 0.1.1. Browser bookmark access is optional.

The existing install handler sets a local version marker on upgrades. The popup, side panel and library share one dismissible notice. Opening the notes through the notice or Settings clears the marker across views. If local storage is full, the log remains available from Settings. No tab opens automatically, and the email link includes no library data.

For the next release, update the version in the manifest, package files and `src/shared/release.ts`, then refresh the copy in `src/ui/WhatsNew.tsx`. Build with `npm run build`, zip the contents of `dist/` with the manifest at the root, and test the extracted ZIP.

- 93 automated tests, type checking and a production build passed. No separate lint script is configured.
- Chrome for Testing 139 and Brave 1.99.56 passed clean install and unpacked upgrade checks from the local 0.1.1 archive. Chrome also passed the 0.1.0 upgrade and legacy folder repair tests.
- Chrome migrated 10,000 synthetic links from 0.1.1 in about 1.3 seconds including workspace startup in one run. This is a local measurement, not a performance guarantee.
- Chrome passed HTML bookmark import, export, recovery, duplicate review, cleanup and undo checks. The automated runs used disposable profiles. They did not exercise a signed store update or the native permission prompt.
- In headed Chrome for Testing 139, the native panel opened with an explicit browser window ID. The Side panel button in popup.html opened as a test tab reported that the panel was unavailable. Chrome rejected the current-window constant in a separate API check. Verify the toolbar launch path before submission.
