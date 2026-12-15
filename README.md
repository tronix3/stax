# Stax

```text
   _____ __
  / ___// /_____ __  __
  \__ \/ __/ __ `/ |/_/
 ___/ / /_/ /_/ />  <
/____/\__/\__,_/_/|_|

Stack your tabs. Find them fast.
```

Stax is a Chromium/Brave extension for building **visual, nested collections** of links (think “Edge Collections”, but lightweight): save pages in one click, drag cards around, and search everything instantly.

## Table of contents
- [Features](#features)
- [How it works](#how-it-works)
- [Install (unpacked)](#install-unpacked)
- [How to use](#how-to-use)
- [Permissions](#permissions)
- [Data & storage](#data--storage)
- [Privacy policy](#privacy-policy)
- [Development](#development)
- [Attribution](#attribution)

## Features
- **Nested collections** (folders inside folders)
- **Save current tab** (popup button or keyboard shortcut)
- **Visual cards** with title + icon + optional thumbnail
- **Drag & drop** to reorder/move cards and collections
- **Search** collections + cards
- **Import bookmarks** from your browser or an exported HTML file, with preview and undo
- **Export bookmarks** as browser-compatible HTML, Markdown, or a plain URL list. Use **Settings > Data** for a complete Stax JSON backup or recovery copy.
- **Tabs section** to search open tabs and drag a tab into a collection to save it
- **Local-first**: no accounts, no cloud sync

## How it works
- Stax keeps your state in your browser:
  - Library, recovery data and image blobs in IndexedDB
  - Catalog migration coordination in `chrome.storage.local`
- When you save a tab, Stax stores the URL and title, and (optionally) a thumbnail.

## Install (unpacked)
1. Build the extension:
   ```bash
   npm install
   npm run build
   ```
2. Load it:
   - Chrome/Brave: `chrome://extensions` → **Developer mode** → **Load unpacked** → select `dist/`
3. Open Stax:
   - Use the Side Panel and choose **Stax**, or open the extension popup.

## How to use
- Create collections in the left pane.
- Save a page:
  - Click **Save tab**, or
  - Use the shortcut (default: `Ctrl+Shift+S`)
- Drag cards to reorder or move them between collections.
- Use the top search bar to find collections/cards quickly.
- Open **Settings → Import bookmarks** to preview a browser or HTML source. Stax copies selected items and leaves native bookmarks unchanged.

## Permissions
Stax requests only what it needs:
- `storage`: store your collections/cards locally
- `tabs` + `activeTab`: read the active tab’s URL/title and capture a thumbnail when saving
- `contextMenus`: add “Save to Stax” right‑click actions
- `sidePanel`: open Stax in the browser side panel
- Optional `bookmarks`: read the bookmark tree when you choose to import from this browser. You can disconnect it in Settings.

## Data & storage
- **What’s stored:** collections, cards (URL + title + optional notes), settings, and optional thumbnails.
- **Where it’s stored:** locally in your browser (`chrome.storage.local` + IndexedDB).
- **Backup and restore:** use Settings → Data for Stax JSON. Use Settings → Import bookmarks for native or HTML bookmark files.

## Privacy policy
Stax does **not** collect, sell, or transmit your personal data to the developer.

Read the full policy here: [`PRIVACY.md`](PRIVACY.md)

## Development
```bash
npm install
npm run typecheck
npm run build
```

Tip: generate toolbar/store icons from the current SVG mark:
```bash
npm run icons
```

## Attribution
- Datatype font is licensed under the SIL Open Font License (OFL). See `public/fonts/datatype/OFL.txt`.
- Inter and Geist Mono are licensed under the SIL Open Font License (OFL). See `public/fonts/inter/OFL.txt` and `public/fonts/geist-mono/OFL.txt`.
- The “stack” glyph used in the mark is from the 16pxls set by Paul Mackenzie (CC BY‑SA 4.0). Source: `public/brand/stax-source.svg`.
