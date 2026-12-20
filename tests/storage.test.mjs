import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { catalogDouble } from "./catalog-double.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("vite/package.json"))("esbuild");
const manifest = require("../public/manifest.json");
const root = fileURLToPath(new URL("..", import.meta.url));
const worker = (await build({
  absWorkingDir: root,
  stdin: { loader: "ts", resolveDir: root, contents: `
    import "./src/background/index";
    import { exportPortable } from "./src/shared/portableBackup";
    import { exportFilename, serializeLibrary } from "./src/shared/libraryExport";
    import { readBookmarkHtml } from "./src/shared/bookmarksImport";
    import { duplicateUrlKeys } from "./src/shared/url";
    import { discoverDuplicates, recommendKeep } from "./src/shared/duplicates";
    Object.assign(globalThis, { exportPortable, exportFilename, serializeLibrary, readBookmarkHtml, duplicateUrlKeys, discoverDuplicates, recommendKeep });
  ` },
  bundle: true,
  write: false,
  format: "iife",
  alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) },
  plugins: [{
    name: "catalog-transaction-double",
    setup(plugin) {
      plugin.onResolve({ filter: /^idb$/ }, () => ({ path: "idb", namespace: "idb-double" }));
      plugin.onLoad({ filter: /.*/, namespace: "idb-double" }, () => ({
        contents: "export const openDB = (...args) => globalThis.testOpenDB(...args)"
      }));
    }
  }]
})).outputFiles[0].text;

const ACTIVE = "stax_state";
const origin = "chrome-extension://stax-test/";
const bytes = values => Object.entries(values).reduce((size, [key, value]) =>
  size + Buffer.byteLength(key + JSON.stringify(value)), 0);
const event = () => ({ addListener() {} });
const databases = new WeakMap();
const includesWrite = (changes, store) => changes.some(change => change.name === store);
const checkpoint = state => ({ version: 1, id: crypto.randomUUID(), createdAt: Date.now(), state });


function startWorker(disk = {}, hooks = {}) {
  const database = databases.get(disk) ?? { version: 0, stores: new Map() };
  databases.set(disk, database);
  const catalog = catalogDouble(database, hooks);
  let handler;
  let installed;
  let command;
  let menu;
  let removePermission;
  let granted = hooks.bookmarkAccess ?? false;
  let bookmarkReads = 0;
  const broadcasts = [];
  const quota = hooks.quota ?? 10 * 1024 * 1024;
  const context = {
    structuredClone, TextEncoder, TextDecoder, performance, crypto, URL, console, Blob, atob, btoa, setTimeout, clearTimeout,
    testOpenDB: catalog.open,
    IDBKeyRange: { lowerBound: (lower, open) => ({ lower, open }), bound: (lower, upper) => ({ lower, upper }) },
    chrome: {
      permissions: { contains: async () => granted, onRemoved: { addListener: listener => { removePermission = listener; } } },
      bookmarks: { getTree: async () => {
        bookmarkReads++;
        return structuredClone(hooks.bookmarkTree ?? []);
      } },
      storage: {
        local: {
          QUOTA_BYTES: quota,
          async get(keys) {
            const result = Object.fromEntries([keys].flat().filter(key => Object.hasOwn(disk, key))
              .map(key => [key, disk[key]]));
            return structuredClone(result);
          },
          async set(values) {
            const copy = structuredClone(values);
            await nextTurn();
            await hooks.beforeSet?.(copy);
            if (bytes({ ...disk, ...copy }) > quota) throw new Error("QUOTA_BYTES quota exceeded");
            Object.assign(disk, copy);
            await hooks.afterSet?.(copy);
          },
          async remove(keys) {
            for (const key of [keys].flat()) delete disk[key];
          },
          async getBytesInUse(keys) {
            return keys == null ? bytes(disk) : bytes(Object.fromEntries([keys].flat()
              .filter(key => Object.hasOwn(disk, key)).map(key => [key, disk[key]])));
          }
        }
      },
      runtime: {
        id: "stax-test",
        getURL: path => origin + path,
        onMessage: { addListener: listener => { handler = listener; } },
        getManifest: () => manifest,
        onInstalled: { addListener: listener => { installed = listener; } },
        onStartup: event(),
        sendMessage: async message => { broadcasts.push(structuredClone(message)); }
      },
      commands: { onCommand: { addListener: listener => { command = listener; } } },
      contextMenus: {
        onClicked: { addListener: listener => { menu = listener; } },
        removeAll: callback => callback(),
        create: (_props, callback) => callback()
      },
      tabs: {
        query: async () => [{ id: 1, windowId: 1, url: "https://example.invalid/tab", title: "Example tab" }],
        create: async () => {},
        captureVisibleTab: async () => { throw new Error("Test tab grants no screenshot access"); }
      },
      windows: { WINDOW_ID_CURRENT: -2 }
    }
  };
  runInNewContext(worker, context);
  return {
    disk, database, catalog, broadcasts, command, menu, installed,
    exportPortable: async id => structuredClone(await context.exportPortable(id)),
    serialize: (...args) => structuredClone(context.serializeLibrary(...args)),
    readBookmarkHtml: async file => structuredClone(await context.readBookmarkHtml(file)),
    exportFilename: context.exportFilename,
    urlKeys: url => structuredClone(context.duplicateUrlKeys(url)),
    discoverDuplicates: (...args) => structuredClone(context.discoverDuplicates(...args)),
    recommendKeep: context.recommendKeep,
    reads: () => bookmarkReads,
    revokeBookmarks() { granted = false; removePermission?.({ permissions: ["bookmarks"] }); },
    request(message, page = "app.html") {
      return new Promise(resolve => {
        handler(structuredClone(message), { id: "stax-test", url: origin + page },
          response => resolve(structuredClone(response)));
      });
    }
  };
}

const createFolder = title => ({ type: "stax/create_collection", parentId: null, title });
const folderTitles = state => Object.values(state.collectionsById).map(folder => folder.title);
const current = async worker => (await worker.request({ type: "stax/get_state" })).state;

test("only a Stax version upgrade queues release notes, independently of the library", async () => {
  assert.equal(manifest.version, require("../package.json").version);
  const worker = startWorker();
  const library = await current(worker);
  for (const details of [
    { reason: "install" }, { reason: "chrome_update" },
    { reason: "update", previousVersion: manifest.version }
  ]) {
    worker.installed(details);
    await nextTurn();
    assert.equal(worker.disk.stax_pending_release, undefined);
  }
  worker.installed({ reason: "update", previousVersion: "0.1.0" });
  await nextTurn();
  assert.equal(worker.disk.stax_pending_release, manifest.version);
  assert.deepEqual(await current(startWorker(worker.disk)), library);
});

test("eight acknowledged concurrent folder creations all persist across worker restart", async () => {
  const worker = startWorker();
  await current(worker);
  const titles = Array.from({ length: 8 }, (_, index) => `Simultaneous ${index}`);
  const responses = await Promise.all(titles.map(title => worker.request(createFolder(title))));
  assert.equal(responses.filter(response => response.ok).length, 8);
  const persisted = await current(startWorker(worker.disk));
  assert.deepEqual(folderTitles(persisted).filter(title => titles.includes(title)).sort(), titles);
});

const write = (worker, message, page) => worker.request(message, page).then(response => {
  assert.equal(response.ok, true, response.error);
  return response.state;
});
const createCard = (collectionId, name = "card") => ({
  type: "stax/create_card", collectionId, url: `https://example.invalid/${name}`, title: name
});
const byTitle = (state, title) => Object.values(state.collectionsById).find(folder => folder.title === title);
const rename = (id, title) => ({ type: "stax/update_collection", id, patch: { title } });
const move = (id, newParentId) => ({ type: "stax/move_collection", id, newParentId, newIndex: null });
const restore = (worker, state) => worker.request({ type: "stax/import_json", text: JSON.stringify(state) }, "options.html");
const recovery = (worker) => worker.request({ type: "stax/get_recovery" }, "options.html");

async function fixture() {
  const worker = startWorker();
  const base = await current(worker);
  const root = base.rootCollectionIds[0];
  const library = await write(worker, { type: "stax/create_collection", parentId: root, title: "Child" });
  const child = byTitle(library, "Child").id;
  const state = await write(worker, createCard(child));
  const card = state.cardIdsByCollectionId[child][0];
  return { state, root, child, card };
}

async function seededRestore(hooks) {
  const { state, root } = await fixture();
  const candidate = structuredClone(state);
  candidate.collectionsById[root].title = "From backup";
  const disk = { [ACTIVE]: structuredClone(state) };
  const worker = startWorker(disk, hooks);
  assert.deepEqual(await current(worker), state);
  return { state, candidate, disk, worker, root };
}

test("50 concurrent operations across popup, sidebar, app and settings persist their changes", async () => {
  const worker = startWorker();
  const root = (await current(worker)).rootCollectionIds[0];
  await Promise.all(Array.from({ length: 25 }, (_, index) => [
    write(worker, createFolder(`Folder ${index}`), index % 2 ? "app.html" : "panel.html"),
    write(worker, createCard(root, `card-${index}`), "popup.html")
  ]).flat());
  const persisted = worker.catalog.snapshot();
  assert.equal(persisted.rootCollectionIds.length, 26);
  assert.equal(persisted.cardIdsByCollectionId[root].length, 25);
  await Promise.all([
    write(worker, { type: "stax/update_settings", patch: { ui: { theme: "light" } } }, "options.html"),
    write(worker, { type: "stax/update_settings", patch: { ui: { viewMode: "list" } } }, "panel.html"),
    write(worker, { type: "stax/update_settings", patch: { capture: { quality: 0.9 } } }, "options.html"),
    write(worker, rename(root, "Renamed during card creation"), "app.html"),
    write(worker, createCard(root, "extra"), "panel.html")
  ]);
  assert.equal(worker.catalog.snapshot().collectionsById[root].title, "Renamed during card creation");
  assert.equal(worker.catalog.snapshot().cardIdsByCollectionId[root].length, 26);
  assert.equal(worker.catalog.snapshot().settings.ui.theme, "light");
  assert.equal(worker.catalog.snapshot().settings.ui.viewMode, "list");
  assert.equal(worker.catalog.snapshot().settings.capture.quality, 0.9);
});

test("queued rename, move and deletion operate on the latest durable relationships", async () => {
  const { state, child, root, card } = await fixture();
  const worker = startWorker({ [ACTIVE]: state });
  await Promise.all([write(worker, rename(child, "New name")), write(worker, move(child, null), "panel.html")]);
  assert.equal(worker.catalog.snapshot().collectionsById[child].title, "New name");
  assert.equal(worker.catalog.snapshot().collectionsById[child].parentId, null);
  await Promise.all([
    write(worker, { type: "stax/update_card", id: card, patch: { title: "Moved card" } }, "app.html"),
    write(worker, { type: "stax/move_card", id: card, newCollectionId: root, newIndex: 0 }, "panel.html")
  ]);
  assert.deepEqual(worker.catalog.snapshot().cardIdsByCollectionId[root], [card]);
  assert.equal(worker.catalog.snapshot().cardsById[card].title, "Moved card");

  const [deleted, stale, savedElsewhere] = await Promise.all([
    worker.request({ type: "stax/delete_collection", id: child }),
    worker.request(createCard(child, "stale"), "popup.html"),
    worker.request(createCard(root, "unaffected"), "panel.html")
  ]);
  assert.equal(deleted.ok, true);
  assert.equal(stale.ok, false);
  assert.equal(savedElsewhere.ok, true);
  assert.equal(worker.catalog.snapshot().collectionsById[child], undefined);
  assert.equal(worker.catalog.snapshot().cardIdsByCollectionId[root].length, 2);
});

test("a failed write leaves disk unchanged and the next queued operation succeeds", async () => {
  const { state } = await fixture();
  let reject = false;
  const worker = startWorker({ [ACTIVE]: state }, { beforeCommit(changes) {
    if (includesWrite(changes, "collections") && reject) {
      reject = false;
      throw new Error("Disk unavailable");
    }
  } });
  await current(worker);
  reject = true;
  const [first, second] = await Promise.all([
    worker.request(createFolder("Failed")),
    worker.request(createFolder("Committed"))
  ]);
  assert.match(first.error, /could not save local data.*Disk unavailable/i);
  assert.equal(second.ok, true);
  assert.equal(byTitle(worker.catalog.snapshot(), "Failed"), undefined);
  assert.ok(byTitle(worker.catalog.snapshot(), "Committed"));
});

test("retrying a creation ID after restart and duplicate tab saves do not create another record", async () => {
  const { state, root } = await fixture();
  state.settings.ui.defaultCollectionId = root;
  const worker = startWorker({ [ACTIVE]: state });
  const create = { ...createFolder("Retry me"), newId: "request-id" };
  await write(worker, create);
  await write(startWorker(worker.disk), create, "panel.html");
  await Promise.all([
    write(worker, { type: "stax/save_current_tab", collectionId: root }, "popup.html"),
    write(worker, { type: "stax/save_current_tab", collectionId: root }, "panel.html"),
    worker.command("stax-save-current"),
    worker.menu({ menuItemId: "stax-save-link", linkUrl: "https://example.invalid/context" })
  ]);
  assert.equal(folderTitles(worker.catalog.snapshot()).filter(title => title === "Retry me").length, 1);
  assert.equal(worker.catalog.snapshot().collectionsById["request-id"].title, "Retry me");
  const urls = Object.values(worker.catalog.snapshot().cardsById).map(card => card.url);
  assert.deepEqual(urls.sort(), ["https://example.invalid/card", "https://example.invalid/context", "https://example.invalid/tab"]);
});

test("a non-extension surface and unsafe patches cannot change library state", async () => {
  const { state, root, child } = await fixture();
  const worker = startWorker({ [ACTIVE]: structuredClone(state) });
  assert.match((await worker.request(createFolder("Denied"), "other.html")).error, /only from Stax/);
  assert.match((await worker.request({ type: "stax/update_collection", id: root, patch: { parentId: child } })).error, /unexpected/);
  assert.match((await worker.request(move(root, child))).error, /cycle/);
  assert.match((await worker.request(move(child, "missing"))).error, /not found/);
  assert.deepEqual(worker.catalog.snapshot(), state);
});

test("valid V1, legacy optional preferences and empty libraries round-trip without repair", async () => {
  const { state, candidate, worker } = await seededRestore();
  assert.equal((await restore(worker, candidate)).ok, true);
  assert.deepEqual(worker.catalog.snapshot(), candidate);
  assert.deepEqual(worker.catalog.recovery().state, state);

  const legacy = structuredClone(state);
  delete legacy.settings.ui.appearanceVersion;
  delete legacy.settings.ui.defaultCollectionId;
  const emptyOwner = "legacy-empty-folder";
  legacy.collectionsById[emptyOwner] = { ...legacy.collectionsById[legacy.rootCollectionIds[0]], id: emptyOwner };
  legacy.rootCollectionIds.push(emptyOwner);
  assert.equal((await restore(worker, legacy)).ok, true);
  assert.deepEqual(worker.catalog.snapshot(), legacy);
  await write(worker, rename(emptyOwner, "Still usable"));

  const empty = {
    ...state, collectionsById: {}, rootCollectionIds: [], childCollectionIdsByParentId: {},
    cardsById: {}, cardIdsByCollectionId: {}, tagsById: {},
    ui: { expandedCollectionIds: [], selectedCollectionId: null, recentCollectionIds: [] }
  };
  assert.equal((await restore(worker, empty)).ok, true);
  assert.deepEqual(worker.catalog.snapshot(), empty);
});

test("malformed, unsupported, oversized and untrusted JSON cannot replace active state or its copy", async (t) => {
  const { state, root, child, card } = await fixture();
  const disk = { [ACTIVE]: structuredClone(state) };
  const worker = startWorker(disk);
  assert.equal((await restore(worker, state)).ok, true);
  const snapshot = { active: worker.catalog.snapshot(), recovery: worker.catalog.recovery() };
  const cases = [
    ["invalid JSON", "{ definitely not JSON", /not valid JSON/],
    ["duplicate raw property", '{"schemaVersion":2,"schemaVersion":1}', /duplicate JSON property/],
    ["too large file", " ".repeat(128 * 1024 * 1024 + 1), /too large/],
    ["unknown version", s => { s.schemaVersion = 2; }, /unsupported schema/],
    ["missing property", s => { delete s.cardsById[card].description; }, /description/],
    ["incorrect property type", s => { s.settings.capture.enabled = "false"; }, /boolean/],
    ["invalid timestamp", s => { s.cardsById[card].createdAt = -1; }, /timestamp/],
    ["duplicate identifier", s => { s.rootCollectionIds.push(root); }, /duplicate/],
    ["duplicated record ID", s => { s.cardsById.alias = s.cardsById[card]; }, /map key/],
    ["invalid parent", s => { s.collectionsById[child].parentId = "missing"; }, /missing/],
    ["malformed parent in an imported file", s => { delete s.collectionsById[child].parentId; }, /invalid identifier/],
    ["circular hierarchy", s => {
      s.collectionsById[root].parentId = child;
      s.rootCollectionIds = [];
      s.childCollectionIdsByParentId[child] = [root];
    }, /circular/],
    ["incorrect child placement", s => { s.childCollectionIdsByParentId[root] = [root]; }, /parent/],
    ["missing card", s => { s.cardIdsByCollectionId[child].push("missing"); }, /missing card/],
    ["missing membership", s => { s.cardIdsByCollectionId[child] = []; }, /missing from/],
    ["missing tag", s => { s.cardsById[card].tags = ["missing"]; }, /missing tag/],
    ["orphaned UI selection", s => { s.ui.selectedCollectionId = "missing"; }, /missing folder/],
    ["unsafe card URL", s => { s.cardsById[card].url = "javascript:alert(1)"; }, /HTTP/],
    ["archived bookmarklet with a runnable URL", s => {
      s.cardsById[card].archivedBookmarklet = s.cardsById[card].url = "javascript:void(0)";
    }, /invalid archived bookmarklet/],
    ["unsupported favicon scheme", s => { s.cardsById[card].iconUrl = "javascript:alert(1)"; }, /image URL/],
    ["remote CSS image", s => { s.collectionsById[root].color = "url(https://example.invalid/image)"; }, /plain color/],
    ["unexpected nested object", s => { s.settings.ui.unknown = {}; }, /unexpected/],
    ["special-property ID", s => { s.collectionsById.constructor = s.collectionsById[root]; }, /unexpected/],
    ["oversized record field", s => { s.cardsById[card].description = "x".repeat(1024 * 1024 + 1); }, /oversized text/]
  ];
  for (const [label, input, error] of cases) {
    await t.test(label, async () => {
      const state = structuredClone(snapshot.active);
      if (typeof input === "function") input(state);
      const response = await worker.request({
        type: "stax/import_json", text: typeof input === "function" ? JSON.stringify(state) : input
      }, "options.html");
      assert.equal(response.ok, false);
      assert.match(response.error, error);
      assert.deepEqual({ active: worker.catalog.snapshot(), recovery: worker.catalog.recovery() }, snapshot);
    });
  }
});

test("an unknown stored version stays intact and cannot be overwritten by a normal write", async () => {
  const { state } = await fixture();
  state.schemaVersion = 9;
  const worker = startWorker({ [ACTIVE]: structuredClone(state) });
  assert.match((await worker.request(createFolder("Blocked"))).error, /could not initialize.*unsupported schema/i);
  assert.deepEqual(worker.disk[ACTIVE], state);
  assert.equal(worker.catalog.snapshot(), undefined);
});

test("failed copy creation and quota rejection leave active state in place", async () => {
  for (const reason of ["Copy write failed", "QuotaExceededError"]) {
    const { state, worker, candidate } = await seededRestore({ beforeWrite(change) {
      if (change.name === "recovery" && change.op === "put") throw new Error(reason);
    } });
    assert.match((await restore(worker, candidate)).error, reason.startsWith("Quota") ? /storage is full/i : /Copy write failed/i);
    assert.deepEqual(worker.catalog.snapshot(), state);
    assert.equal(worker.catalog.recovery(), undefined);
  }
});

test("quota rejection during active replacement rolls back the new checkpoint too", async () => {
  let reject = false;
  const { state, candidate, worker } = await seededRestore({ beforeCommit(changes) {
    if (reject && includesWrite(changes, "recovery")) throw new Error("QuotaExceededError");
  } });
  assert.equal((await restore(worker, state)).ok, true);
  const previousCopy = worker.catalog.recovery();
  reject = true;
  assert.match((await restore(worker, candidate)).error, /storage is full/i);
  assert.deepEqual(worker.catalog.snapshot(), state);
  assert.deepEqual(worker.catalog.recovery(), previousCopy);
});

test("replacement failure preserves the library and queued saves continue against the prior state", async () => {
  const { candidate, worker, root } = await seededRestore({ beforeCommit(changes) {
    if (includesWrite(changes, "recovery")) throw new Error("Replacement failed");
  } });
  const [restored, created] = await Promise.all([restore(worker, candidate), worker.request(createFolder("Later"))]);
  assert.match(restored.error, /Replacement failed/);
  assert.equal(created.ok, true);
  assert.equal(worker.catalog.snapshot().collectionsById[root].title, "Inbox");
  assert.ok(byTitle(worker.catalog.snapshot(), "Later"));
});

test("normal saves queued around restore use the proper active library and recovery snapshot", async () => {
  const { state, candidate, disk, worker } = await seededRestore();
  const [first, restored, last] = await Promise.all([
    worker.request(createFolder("Before"), "popup.html"),
    restore(worker, candidate),
    worker.request(createFolder("After"), "panel.html")
  ]);
  assert.equal(first.ok && restored.ok && last.ok, true);
  assert.ok(byTitle(worker.catalog.snapshot(), "After"));
  assert.equal(byTitle(worker.catalog.snapshot(), "Before"), undefined);
  const saved = worker.catalog.recovery().state;
  assert.ok(byTitle(saved, "Before"));
  assert.equal(byTitle(saved, "After"), undefined);
  assert.equal(saved.rootCollectionIds[0], state.rootCollectionIds[0]);
  await write(startWorker(disk), createFolder("After restart"));
  assert.ok(byTitle(worker.catalog.snapshot(), "After restart"));
});

test("exporting and restoring the recovery copy swaps the active libraries safely", async () => {
  const { state, candidate, disk, worker } = await seededRestore();
  assert.equal((await restore(worker, candidate)).ok, true);
  const info = (await recovery(worker)).value;
  assert.ok(info.createdAt > 0);
  const exported = await worker.request({ type: "stax/export_recovery", id: info.id }, "options.html");
  assert.deepEqual(exported.value, state);
  assert.equal((await worker.request({ type: "stax/restore_recovery", id: info.id }, "options.html")).ok, true);
  assert.deepEqual(worker.catalog.snapshot(), state);
  assert.deepEqual(worker.catalog.recovery().state, candidate);
  assert.match((await worker.request({ type: "stax/restore_recovery", id: info.id }, "options.html")).error, /changed/);
});

test("a worker restart between checkpoint and replacement keeps both valid libraries accessible", async () => {
  let staged;
  const copying = new Promise(resolve => { staged = resolve; });
  const { state, candidate, disk, worker } = await seededRestore({ beforeCommit(changes) {
    if (includesWrite(changes, "recovery")) {
      staged();
      return new Promise(() => {});
    }
  } });
  void restore(worker, candidate);
  await copying;
  const restarted = startWorker(disk);
  assert.deepEqual(await current(restarted), state);
  assert.equal((await recovery(restarted)).value, null);
  await write(restarted, createFolder("Can continue"));
  assert.ok(byTitle(worker.catalog.snapshot(), "Can continue"));
});

for (const committed of [false, true]) {
  test(`restart reconciles recovery-copy swap ${committed ? "after" : "before"} the active write`, async () => {
    const { state, candidate, disk, worker } = await seededRestore();
    assert.equal((await restore(worker, candidate)).ok, true);
    const info = (await recovery(worker)).value;
    let interrupted;
    const waiting = new Promise(resolve => { interrupted = resolve; });
    const swap = startWorker(disk, { [committed ? "afterCommit" : "beforeCommit"](changes) {
      if (includesWrite(changes, "recovery")) {
        interrupted();
        return new Promise(() => {});
      }
    } });
    void swap.request({ type: "stax/restore_recovery", id: info.id }, "options.html");
    await waiting;
    const restarted = startWorker(disk);
    assert.deepEqual(await current(restarted), committed ? state : candidate);
    assert.deepEqual(restarted.catalog.recovery().state, committed ? candidate : state);
    await write(restarted, createFolder("Can continue"));
  });
}

test("deleting a nested subtree removes ordered references and preserves valid legacy empty buckets", async () => {
  const { state, root, child, card } = await fixture();
  state.childCollectionIdsByParentId["legacy-removed-folder"] = [];
  const worker = startWorker({ [ACTIVE]: state });
  const nested = await write(worker, { type: "stax/create_collection", parentId: child, title: "Grandchild" });
  const grandchild = byTitle(nested, "Grandchild").id;
  await write(worker, { type: "stax/update_settings", patch: { ui: { defaultCollectionId: grandchild } } });
  const result = await write(worker, { type: "stax/delete_collection", id: child });
  assert.deepEqual(result.rootCollectionIds, [root]);
  assert.equal(result.collectionsById[child], undefined);
  assert.equal(result.collectionsById[grandchild], undefined);
  assert.equal(result.cardsById[card], undefined);
  assert.equal(result.childCollectionIdsByParentId[child], undefined);
  assert.deepEqual(result.childCollectionIdsByParentId["legacy-removed-folder"], []);
  assert.equal(result.settings.ui.defaultCollectionId, null);
  assert.deepEqual(worker.catalog.snapshot(), result);
});

test("a checkpoint that fails read-back verification cannot authorize active replacement", async () => {
  const { state, candidate, worker } = await seededRestore({ read(name, key, value, changes) {
    if (name === "recovery" && key === "header" && includesWrite(changes, "recovery")) {
      value.library.ui.selectedCollectionId = "invalid-copy";
    }
    return value;
  } });
  assert.match((await restore(worker, candidate)).error, /verify the recovery copy/i);
  assert.deepEqual(worker.catalog.snapshot(), state);
  assert.equal((await recovery(worker)).value, null);
  await write(worker, createFolder("Subsequent write"));
  assert.ok(byTitle(worker.catalog.snapshot(), "Subsequent write"));
});

test("catalog initializes once with the additive version 4, stable inbox and indexes", async () => {
  const worker = startWorker();
  const first = await current(worker);
  assert.equal(worker.database.version, 4);
  assert.ok(worker.database.stores.has("bookmarkImports"));
  assert.ok(worker.database.stores.has("duplicateCleanup"));
  assert.deepEqual([...worker.database.stores.get("cards").indexes.keys()], ["collectionId", "normalizedUrl", "thumbnailKey"]);
  assert.equal(worker.disk[ACTIVE], undefined);
  assert.ok(worker.disk.stax_catalog_authority);
  assert.deepEqual(await current(startWorker(worker.disk)), first);
});

test("V1 upgrade preserves nested IDs, order, image bytes and the previous recovery copy", async () => {
  const { state, child, card } = await fixture();
  const legacy = structuredClone(state);
  legacy.collectionsById[child].iconType = "image";
  legacy.collectionsById[child].iconValue = "legacy-icon";
  legacy.cardsById[card].thumbnailKey = "legacy-thumbnail";
  const oldCopy = checkpoint(state);
  const disk = { [ACTIVE]: legacy, stax_recovery: oldCopy };
  const worker = startWorker(disk);
  worker.database.version = 1;
  worker.database.stores.set("blobs", {
    records: new Map([["legacy-icon", new Blob(["icon"])], ["legacy-thumbnail", new Blob(["preview"])]]),
    indexes: new Map()
  });

  assert.deepEqual(await current(worker), legacy);
  assert.deepEqual(worker.catalog.snapshot(), legacy);
  assert.equal((await recovery(worker)).value.id, oldCopy.id);
  assert.deepEqual(worker.catalog.recovery().state, state);
  assert.equal(await worker.database.stores.get("blobs").records.get("legacy-icon").text(), "icon");
  assert.equal(await worker.database.stores.get("blobs").records.get("legacy-thumbnail").text(), "preview");
  const result = await write(worker, rename(child, "After upgrade"));
  const restarted = startWorker(disk);
  assert.deepEqual(await current(restarted), result);
  assert.deepEqual(disk[ACTIVE], legacy);
  assert.deepEqual(disk.stax_recovery, oldCopy);
});

test("V1 upgrade restores malformed folder parents from ordered placement and retains original data", async () => {
  const { state, root, child } = await fixture();
  const legacy = structuredClone(state);
  delete legacy.collectionsById[root].parentId;
  legacy.collectionsById[child].parentId = "";
  const copy = checkpoint(structuredClone(legacy));
  copy.state.collectionsById[child].parentId = 0;
  const disk = { [ACTIVE]: legacy, stax_recovery: copy };
  const original = structuredClone(disk);
  const worker = startWorker(disk);

  assert.deepEqual(await current(worker), state);
  assert.deepEqual(worker.catalog.recovery().state, state);
  assert.equal((await recovery(worker)).value.id, copy.id);
  assert.equal(worker.database.stores.get("meta").records.get("catalog").legacy.expiresAt, undefined);
  assert.deepEqual(await current(startWorker(disk)), state);
  assert.deepEqual(disk[ACTIVE], original[ACTIVE]);
  assert.deepEqual(disk.stax_recovery, original.stax_recovery);
});

test("V1 upgrade appends the legacy blank-parent list to the roots with its order and contents intact", async () => {
  const { state, root, child } = await fixture();
  const seed = startWorker({ [ACTIVE]: state });
  const first = byTitle(await write(seed, createFolder("First legacy root")), "First legacy root").id;
  const second = byTitle(await write(seed, createFolder("Second legacy root")), "Second legacy root").id;
  await write(seed, move(child, first));
  const expected = await write(seed, createCard(second, "second-legacy-root"));
  assert.deepEqual(expected.rootCollectionIds, [root, first, second]);
  expected.ui = { expandedCollectionIds: [root], selectedCollectionId: root, recentCollectionIds: [root] };
  expected.collectionsById[first].color = null;
  const legacy = structuredClone(expected);
  delete legacy.settings;
  delete legacy.ui;
  legacy.rootCollectionIds = [root];
  legacy.childCollectionIdsByParentId[""] = [first, second];
  for (const key of [first, second]) legacy.collectionsById[key].parentId = "";
  const [card] = expected.cardIdsByCollectionId[second];
  legacy.cardsById[card].url = "javascript:void(0)";
  expected.cardsById[card].archivedBookmarklet = legacy.cardsById[card].url;
  expected.cardsById[card].url = "";
  const disk = { [ACTIVE]: legacy };
  const worker = startWorker(disk);
  assert.deepEqual(await current(worker), expected);
  assert.deepEqual(await current(startWorker(disk)), expected);
  assert.deepEqual(disk[ACTIVE], legacy);
  const backup = await worker.exportPortable();
  const fresh = startWorker();
  assert.equal((await restore(fresh, backup.value)).ok, true);
  assert.deepEqual(fresh.catalog.snapshot(), expected);
  assert.equal(worker.serialize(expected, { kind: "library" }, "html").skipped, 1);
});

test("V1 upgrade refuses to guess when a malformed folder parent has no unique placement", async t => {
  for (const mode of ["missing", "ambiguous", "contradictory blank-parent list"]) await t.test(mode, async () => {
    const { state, root, child } = await fixture();
    state.collectionsById[child].parentId = "";
    if (mode === "missing") state.childCollectionIdsByParentId[root] = [];
    if (mode === "ambiguous") state.rootCollectionIds.push(child);
    if (mode === "contradictory blank-parent list") state.childCollectionIdsByParentId[""] = [root];
    const disk = { [ACTIVE]: state };
    const original = structuredClone(state);
    const worker = startWorker(disk);

    const result = await worker.request({ type: "stax/get_state" });
    assert.match(result.error, mode === "contradictory blank-parent list"
      ? /Existing data was kept in place.*inconsistent parent/
      : /Existing data was kept in place.*parentId: invalid identifier/);
    assert.equal(worker.catalog.snapshot(), undefined);
    assert.equal(disk.stax_catalog_authority, undefined);
    assert.deepEqual(disk[ACTIVE], original);
  });
});

test("failed migration verification aborts all catalog stores and allows a later retry", async () => {
  const { state } = await fixture();
  const disk = { [ACTIVE]: state };
  const worker = startWorker(disk, { read(name, _key, result, changes) {
    if (name === "collections" && includesWrite(changes, "collections")) return result.slice(1);
    return result;
  } });
  assert.match((await worker.request({ type: "stax/get_state" })).error, /migration read-back/i);
  assert.equal(worker.catalog.snapshot(), undefined);
  assert.deepEqual(disk[ACTIVE], state);
  assert.equal(disk.stax_catalog_authority, undefined);
  assert.deepEqual(await current(startWorker(disk)), state);
});

test("interrupted migration can restart before commit and after commit before coordination", async () => {
  for (const committed of [false, true]) {
    const { state } = await fixture();
    const disk = { [ACTIVE]: state };
    let interrupted;
    const reached = new Promise(resolve => { interrupted = resolve; });
    const worker = startWorker(disk, { [committed ? "afterCommit" : "beforeCommit"](changes) {
      if (!includesWrite(changes, "meta")) return;
      interrupted();
      return new Promise(() => {});
    } });
    void current(worker);
    await reached;
    assert.equal(disk.stax_catalog_authority, undefined);
    assert.deepEqual(disk[ACTIVE], state);
    const reopened = startWorker(disk);
    assert.deepEqual(await current(reopened), state);
    assert.equal(reopened.database.stores.get("meta").records.get("catalog").revision, 1);
    assert.ok(disk.stax_catalog_authority);
  }
});

test("a migrated empty library stays empty and an absent authoritative catalog never silently reimports old data", async () => {
  const worker = startWorker();
  const initial = await current(worker);
  const empty = { ...initial, collectionsById: {}, rootCollectionIds: [], childCollectionIdsByParentId: {},
    cardIdsByCollectionId: {}, ui: { expandedCollectionIds: [], selectedCollectionId: null, recentCollectionIds: [] } };
  const disk = { [ACTIVE]: empty };
  const migrated = startWorker(disk);
  assert.deepEqual(await current(migrated), empty);
  migrated.database.stores.clear();
  migrated.database.version = 0;
  const restarted = startWorker(disk);
  assert.match((await restarted.request({ type: "stax/get_state" })).error, /catalog is missing/i);
  assert.deepEqual(disk[ACTIVE], empty);
  assert.equal(restarted.catalog.snapshot(), undefined);
});

test("a card edit writes only the card and metadata and broadcasts after commit", async () => {
  const { state, card } = await fixture();
  const mutations = [];
  const worker = startWorker({ [ACTIVE]: state }, { afterCommit(changes) { mutations.push(changes); } });
  await current(worker);
  const result = await worker.request({
    type: "stax/update_card", id: card, patch: { title: "Updated" }, compact: true
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(mutations.at(-1).map(change => [change.name, change.op]), [["cards", "put"], ["meta", "put"]]);
  assert.equal(worker.catalog.snapshot().cardsById[card].title, "Updated");
  assert.equal(worker.broadcasts.at(-1).changes.cards[0][1].title, "Updated");
  assert.equal(worker.broadcasts.at(-1).changes.collections.length, 0);
});

test("a portable restore stores custom folder image bytes transactionally and rejects bad assets", async () => {
  const { state, child } = await fixture();
  const worker = startWorker({ [ACTIVE]: state });
  await current(worker);
  const portable = structuredClone(state);
  portable.collectionsById[child].iconType = "image";
  portable.collectionsById[child].iconValue = "sample-icon";
  const backup = { format: "stax-backup", version: 1, library: portable,
    images: [{ key: "sample-icon", type: "image/png", base64: "AQIDBA==" }] };
  assert.equal((await restore(worker, backup)).ok, true);
  const key = worker.catalog.snapshot().collectionsById[child].iconValue;
  const stored = worker.database.stores.get("blobs").records.get(key);
  assert.equal(stored.type, "image/png");
  assert.deepEqual([...new Uint8Array(await stored.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal(worker.catalog.snapshot().collectionsById[child].id, child);
  assert.deepEqual(worker.catalog.recovery().state, state);
  backup.images[0].base64 = "!invalid!";
  assert.match((await restore(worker, backup)).error, /invalid base64/);
  assert.equal(worker.catalog.snapshot().collectionsById[child].iconValue, key);
});

test("expired legacy sources are removed only if still identical to the verified migration", async () => {
  for (const changed of [false, true]) {
    const { state, root } = await fixture();
    const disk = { [ACTIVE]: structuredClone(state) };
    const worker = startWorker(disk);
    await current(worker);
    const meta = worker.database.stores.get("meta").records.get("catalog");
    meta.legacy.expiresAt = 0;
    if (changed) disk[ACTIVE].collectionsById[root].title = "Changed after downgrade";
    assert.deepEqual(await current(startWorker(disk)), state);
    assert.equal(Object.hasOwn(disk, ACTIVE), changed);
  }
});

test("rotating the recovery copy reclaims retired portable images without touching active or recovery bytes", async () => {
  const worker = startWorker();
  const state = await current(worker);
  const root = state.rootCollectionIds[0];
  state.collectionsById[root].iconType = "image";
  state.collectionsById[root].iconValue = "portable-test";
  const keys = [];
  for (const base64 of ["AQ==", "Ag==", "Aw=="]) {
    const backup = { format: "stax-backup", version: 1, library: state,
      images: [{ key: "portable-test", type: "image/png", base64 }] };
    assert.equal((await restore(worker, backup)).ok, true);
    keys.push(worker.catalog.snapshot().collectionsById[root].iconValue);
  }
  const blobs = worker.database.stores.get("blobs").records;
  assert.equal(blobs.has(keys[0]), false);
  assert.equal(blobs.has(keys[1]), true);
  assert.equal(blobs.has(keys[2]), true);
});

const browserTree = [{ id: "virtual-root", title: "", children: [
  { id: "bar", title: "Favoris", parentId: "virtual-root", folderType: "bookmarks-bar", children: [
    { id: "entry-1", title: "Éléphant", url: "https://example.invalid/story?edition=1#top", dateAdded: 1650000000000 },
    { id: "entry-2", title: "Same URL", url: "https://example.invalid/story?edition=1#top" },
    { id: "entry-3", title: "Different section", url: "https://example.invalid/story?edition=1#bottom" },
    { id: "entry-4", title: "Different query", url: "https://example.invalid/story?edition=2#top" },
    { id: "entry-5", title: "Unsupported", url: "javascript:void(0)" },
    { id: "nested-1", title: "Same name", children: [] },
    { id: "nested-2", title: "Same name", children: [{ id: "entry-6", title: "Other placement", url: "https://example.invalid/story?edition=1#top" }] }
  ] },
  { id: "other", title: "Andere", folderType: "other", children: [] },
  { id: "mobile", title: "Mobile Lesezeichen", folderType: "mobile", children: [] },
  { id: "policy", title: "Policy", folderType: "managed", children: [{ id: "manage-1", title: "Policy link", url: "https://policy.example.invalid" }] }
]}];

const importHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1700000000">Folder &amp; &#x2603;</H3><DL><p>
    <DT><A HREF="https://example.invalid/path?x=1&amp;y=2#same" ADD_DATE="1700000001">Résumé &#39; 一</A>
    <DT><A HREF='https://example.invalid/two'>Plain &lt;b&gt;text&lt;/b&gt;</A>
    <DT><H3>Empty</H3><DL><p></DL><p>
    <SCRIPT><DT><A HREF="https://example.invalid/ignored">Fake bookmark</A></SCRIPT>
    <IMG SRC="https://example.invalid/never-fetched">
    <DT><A HREF="data:text/html,unsafe">Unsupported</A>
    <DT><A>Missing link</A>
  </DL><p>
  <DT><A HREF="http://example.invalid/top">Loose</A>
</DL><p>`;
const defaultsImport = { destination: { kind: "new", name: "Migration fixture" }, selection: [], hierarchy: true, skipDuplicates: true };

async function valueOf(worker, message) {
  const res = await worker.request(message, "options.html");
  assert.equal(res.ok, true, res.error);
  return res.value;
}
async function sourceHtml(worker, text = importHtml) {
  await current(worker);
  worker.database.stores.get("upload").records.set("file", { id: "test-file", file: new Blob([text]) });
  return worker.request({ type: "stax/bookmark_html", id: "test-file" });
}
const previewOf = (worker, source, options = defaultsImport) =>
  valueOf(worker, { type: "stax/bookmark_preview", token: source.token, options });
const importCommit = (worker, preview) => valueOf(worker, { type: "stax/bookmark_commit", id: preview.id });
const onlyFolder = (state, title) => {
  const matches = Object.values(state.collectionsById).filter(folder => folder.title === title);
  assert.equal(matches.length, 1, title);
  return matches[0];
};
const titlesIn = (state, id) => (state.cardIdsByCollectionId[id] ?? []).map(card => state.cardsById[card].title);

async function exportFixture() {
  const worker = startWorker();
  const state = await current(worker);
  const root = state.rootCollectionIds[0];
  state.collectionsById[root].title = "Café & <Dev>";
  const child = { ...state.collectionsById[root], id: "child", parentId: root, title: "Empty [子]" };
  state.collectionsById.child = child;
  state.childCollectionIdsByParentId[root] = [child.id];
  const title = `Résumé [a] & <script> "'`;
  const url = 'https://example.invalid/(draft)?x=1&y="ok"#résumé';
  for (const id of ["second", "first", "child-card", "unsafe"]) {
    const collectionId = id === "child-card" ? child.id : root;
    state.cardsById[id] = { id, collectionId, title: id === "child-card" ? "Nested" : title,
      url: id === "unsafe" ? "javascript:alert(1)" : url, description: "Keep <img onerror=alert(1)>\n[notes] **here**",
      createdAt: id === "first" ? 1700000001123 : 1700000000555 };
  }
  state.cardIdsByCollectionId[root] = ["second", "first", "unsafe"];
  state.cardIdsByCollectionId[child.id] = ["child-card"];
  return { worker, state, root, child, title, url };
}

test("Netscape HTML round trips ordered nested collections, empty folders, Unicode, timestamps and exact duplicate URLs", async () => {
  const { worker, state, root, child, title, url } = await exportFixture();
  state.collectionsById.empty = { ...child, id: "empty", title: "Genuinely\nempty" };
  state.childCollectionIdsByParentId[root].push("empty");
  const before = structuredClone(state);
  const file = worker.serialize(state, { kind: "library" }, "html");
  assert.equal(file.cards, 3);
  assert.equal(file.collections, 3);
  assert.equal(file.skipped, 1);
  assert.match(file.text, /&lt;script&gt; &quot;&#39;/);
  assert.match(file.text, /Genuinely&#10;empty/);
  assert.doesNotMatch(file.text, /<script>|javascript:|onerror=/);
  assert.deepEqual(state, before);
  const parsed = await worker.readBookmarkHtml(new Blob([file.text]));
  const top = parsed.nodes[0];
  assert.equal(top.title, "Café & <Dev>");
  assert.equal(top.date, Math.floor(state.collectionsById[root].createdAt / 1000) * 1000);
  assert.deepEqual(top.children.map(item => item.title), [title, title, "Empty [子]", "Genuinely\nempty"]);
  assert.deepEqual(top.children.slice(0, 2).map(item => [item.url, item.date]), [[url, 1700000000000], [url, 1700000001000]]);
  assert.equal(top.children[2].children[0].title, "Nested");
  assert.deepEqual(top.children[3].children, []);
});

test("collection, descendant and selected-card exports are scoped to current catalog order", async () => {
  const { worker, state, root, url } = await exportFixture();
  const select = (scope, format = "html") => worker.serialize(state, scope, format);
  const direct = select({ kind: "collection", id: root, descendants: false });
  assert.equal(direct.collections, 1);
  assert.equal(direct.cards, 2);
  assert.doesNotMatch(direct.text, /Nested|子/);
  assert.equal(select({ kind: "collection", id: root, descendants: true }).cards, 3);
  const picked = { kind: "cards", ids: ["child-card", "first", "child-card"] };
  assert.equal(select(picked).collections, 0);
  assert.ok(select(picked).text.indexOf("Résumé") < select(picked).text.indexOf("Nested"));
  assert.equal(select(picked, "text").text, `${url}\n${url}\n`);
  assert.throws(() => select({ kind: "cards", ids: [] }), /available cards/);
  assert.throws(() => select({ kind: "cards", ids: ["deleted"] }), /available cards/);
  assert.throws(() => select({ kind: "collection", id: "constructor", descendants: true }), /no longer available/);
});

test("Markdown escapes untrusted labels and descriptions, and URL text preserves Unicode and duplicates", async () => {
  const { worker, state, url } = await exportFixture();
  const scope = { kind: "library" };
  const markdown = worker.serialize(state, scope, "markdown");
  assert.match(markdown.text, /^# Café &amp; &lt;Dev&gt;/);
  assert.ok(markdown.text.includes("## Empty \\[子\\]"));
  assert.ok(markdown.text.includes("[Résumé \\[a\\] &amp; &lt;script&gt; \"'](<https://example.invalid/(draft)?x=1&amp;y=\"ok\"#résumé>)"));
  assert.ok(markdown.text.includes("&lt;img onerror=alert\\(1\\)&gt; \\[notes\\] \\*\\*here\\*\\*"));
  assert.doesNotMatch(markdown.text, /<img|<script|javascript:/);
  assert.equal(worker.serialize(state, scope, "text").text, `${url}\n`.repeat(3));
  state.rootCollectionIds = [];
  for (const format of ["markdown", "text"]) assert.equal(worker.serialize(state, scope, format).text, "");
  const empty = worker.serialize(state, scope, "html");
  assert.deepEqual((await worker.readBookmarkHtml(new Blob([empty.text]))).nodes, []);
});

test("portable file names are dated and sanitize Unicode folder titles and path characters", () => {
  const { exportFilename } = startWorker();
  const scope = { kind: "collection", id: "example", descendants: true };
  assert.equal(exportFilename("markdown", scope, "../ Café：Δ\\`\u0000?", "2026-12-06"), "stax-café-δ-2026-12-06.md");
  assert.equal(exportFilename("text", scope, "..", "2026-12-06"), "stax-collection-urls-2026-12-06.txt");
});

test("portable export captures the same committed folder records and image bytes during a concurrent restore", async () => {
  const { state, child } = await fixture();
  const replacement = structuredClone(state);
  replacement.collectionsById[child].title = "Concurrent replacement";
  let allowRead;
  let enteredRead;
  const paused = new Promise(resolve => { enteredRead = resolve; });
  let watch = false;
  const worker = startWorker({ [ACTIVE]: state }, { read(name, _key, value) {
    if (watch && name === "collections") {
      watch = false;
      return new Promise(resolve => { allowRead = () => resolve(value); enteredRead(); });
    }
    return value;
  } });
  await current(worker);
  const portable = structuredClone(state);
  portable.collectionsById[child].iconType = "image";
  portable.collectionsById[child].iconValue = "sample-icon";
  assert.equal((await restore(worker, { format: "stax-backup", version: 1, library: portable,
    images: [{ key: "sample-icon", type: "image/png", base64: "AQIDBA==" }] })).ok, true);
  const before = worker.catalog.snapshot();
  const assetKey = before.collectionsById[child].iconValue;
  watch = true;
  const exporting = worker.exportPortable();
  await paused;
  try {
    assert.equal((await restore(worker, replacement)).ok, true);
    const recovery = worker.catalog.recovery();
    assert.deepEqual((await worker.exportPortable(recovery.id)).value.library, before);
    assert.equal((await restore(worker, replacement)).ok, true);
    assert.equal(worker.database.stores.get("blobs").records.has(assetKey), false);
  } finally { allowRead(); }
  const result = await exporting;
  assert.deepEqual(result.value.library, before);
  assert.deepEqual(result.value.images, [{ key: assetKey, type: "image/png", base64: "AQIDBA==" }]);
  assert.equal(result.missing, 0);
  assert.deepEqual(worker.catalog.snapshot(), replacement);
});

test("native authorization, localized roots, order, duplicates, managed content and trust boundary", async () => {
  const denied = startWorker({}, { bookmarkTree: browserTree });
  assert.match((await denied.request({ type: "stax/bookmark_native" })).error, /access is unavailable/);
  assert.equal(denied.reads(), 0);
  const worker = startWorker({}, { bookmarkAccess: true, bookmarkTree: browserTree });
  const before = await current(worker);
  const source = await valueOf(worker, { type: "stax/bookmark_native" });
  assert.deepEqual(source.folders.map(f => f.title), ["Favoris", "Andere", "Mobile Lesezeichen", "Policy"]);
  const preview = await previewOf(worker, source);
  assert.equal(preview.counts.sourceDuplicates, 2);
  assert.equal(preview.counts.skippedDuplicates, 1);
  assert.equal(preview.counts.unsupported, 2);
  assert.equal(preview.counts.managed, 1);
  assert.deepEqual(worker.catalog.snapshot(), before);
  const done = await importCommit(worker, preview);
  assert.equal(done.result.counts.eligible, 4);
  const saved = worker.catalog.snapshot();
  const parent = onlyFolder(saved, "Favoris");
  assert.deepEqual(titlesIn(saved, parent.id), ["Éléphant", "Different section", "Different query"]);
  assert.equal(saved.cardsById[saved.cardIdsByCollectionId[parent.id][0]].createdAt, 1650000000000);
  assert.deepEqual(saved.childCollectionIdsByParentId[parent.id].map(id => saved.collectionsById[id].title), ["Same name", "Same name"]);
  assert.equal(Object.values(saved.collectionsById).some(f => f.title === "Policy"), false);
  assert.equal(worker.reads(), 1);
});

test("native revocation cancels the uncommitted snapshot and empty browser trees import nothing", async () => {
  const worker = startWorker({}, { bookmarkAccess: true, bookmarkTree: [] });
  const empty = await valueOf(worker, { type: "stax/bookmark_native" });
  assert.equal(empty.bookmarks, 0);
  const draft = await previewOf(worker, empty);
  assert.equal(draft.counts.createdFolders, 0);
  worker.revokeBookmarks();
  const failure = await worker.request({ type: "stax/bookmark_commit", id: draft.id });
  assert.match(failure.error, /no longer available|access is unavailable/);
  assert.equal(Object.keys(worker.catalog.snapshot().collectionsById).length, 1);
});

test("tolerates native vendor root variations and absent timestamps", async () => {
  const worker = startWorker({}, { bookmarkAccess: true, bookmarkTree: [
    { id: "a", title: "Bookmarks Bar", folderType: "bookmarks-bar", children: [] },
    { id: "b", title: "Saved", children: [{ id: "l", title: "Línk", url: "https://example.invalid/a" }] }
  ] });
  const source = await valueOf(worker, { type: "stax/bookmark_native" });
  const plan = await previewOf(worker, source, { ...defaultsImport, destination: { kind: "root" } });
  await importCommit(worker, plan);
  assert.ok(onlyFolder(worker.catalog.snapshot(), "Bookmarks Bar"));
  assert.ok(Object.values(worker.catalog.snapshot().cardsById)[0].createdAt > 0);
});

test("HTML import preserves Unicode, escaped URLs, nested and empty folders and ignores scripts and resources", async () => {
  const worker = startWorker();
  const response = await sourceHtml(worker);
  assert.equal(response.ok, true, response.error);
  const source = response.value;
  assert.equal(source.bookmarks, 5);
  const preview = await previewOf(worker, source);
  assert.equal(preview.counts.unsupported, 2);
  assert.equal(preview.counts.folders, 2);
  assert.equal(preview.counts.eligible, 3);
  await importCommit(worker, preview);
  const state = worker.catalog.snapshot();
  const folder = onlyFolder(state, "Folder & ☃");
  assert.deepEqual(titlesIn(state, folder.id), ["Résumé ' 一", "Plain <b>text</b>"]);
  assert.equal(onlyFolder(state, "Empty").parentId, folder.id);
  const entry = state.cardsById[state.cardIdsByCollectionId[folder.id][0]];
  assert.equal(entry.url, "https://example.invalid/path?x=1&y=2#same");
  assert.equal(entry.createdAt, 1700000001000);
  assert.equal(worker.reads(), 0);
});

test("HTML limits and malformed inputs leave the catalog untouched", async () => {
  const worker = startWorker();
  const before = await current(worker);
  for (const [text, pattern] of [["<article>None</article>", /not a supported/],
    ["<dl><dt>Term</dt><dd>Definition</dd></dl>", /not a supported/],
    ["<DL><DT><A HREF=https://example.invalid>Test", /ended before/],
    ["<DL><DT><A HREF=https://example.invalid>Test</A></DL></DL>", /unmatched closing list/],
    [" ".repeat(64 * 1024 * 1024 + 1), /up to 64 MiB/]]) {
    assert.match((await sourceHtml(worker, text)).error, pattern);
    assert.deepEqual(worker.catalog.snapshot(), before);
  }
});

test("Chromium export URLs keep literal ampersands and import nested folders without bookmark access", async () => {
  const worker = startWorker();
  const url = "https://example.invalid/report.pdf?raw=&copy;&amp;field=1&encoded=%26#part";
  const text = [
    "\ufeff<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    " It will be read and overwritten.",
    " DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
    '  <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000001" PERSONAL_TOOLBAR_FOLDER="true">Favorites bar</H3>',
    "  <DL><p>",
    "    <DT><H3>研究 &amp; Café</H3>",
    "    <DL><p>",
    '      <DT><H3>Empty</H3>',
    "      <DL><p></DL><p>",
    `      <DT><A HREF="${url}" ADD_DATE="1700000002" ICON="data:image/png;base64,AAAA">Report &quot;A&quot;</A>`,
    `      <DT><A HREF="${url}" ADD_DATE="1700000003">Another title</A>`,
    '      <DT><A HREF="file:///local/report.pdf">Local file</A>',
    "    </DL><p>",
    "  </DL><p>",
    '  <DT><A HREF="https://example.invalid/loose">Loose</A>',
    "</DL><p>"
  ].join("\r\n");
  const response = await sourceHtml(worker, text);
  assert.equal(response.ok, true, response.error);
  const plan = await previewOf(worker, response.value, { ...defaultsImport, skipDuplicates: false });
  assert.equal(plan.counts.unsupported, 1);
  assert.equal(plan.counts.eligible, 3);
  await importCommit(worker, plan);
  const state = worker.catalog.snapshot();
  const container = onlyFolder(state, "Migration fixture");
  const bar = onlyFolder(state, "Favorites bar");
  const nested = onlyFolder(state, "研究 & Café");
  assert.equal(bar.parentId, container.id);
  assert.equal(nested.parentId, bar.id);
  assert.equal(onlyFolder(state, "Empty").parentId, nested.id);
  assert.deepEqual(titlesIn(state, container.id), ["Loose"]);
  const cards = state.cardIdsByCollectionId[nested.id].map(id => state.cardsById[id]);
  assert.deepEqual(cards.map(card => [card.title, card.url, card.createdAt, card.iconUrl]), [
    ['Report "A"', url, 1700000002000, null],
    ["Another title", url, 1700000003000, null]
  ]);
  assert.equal(worker.reads(), 0);
});

test("selects folders, individual loose bookmarks, and flattens into an existing collection", async () => {
  const worker = startWorker();
  const root = (await current(worker)).rootCollectionIds[0];
  const source = (await sourceHtml(worker)).value;
  const loose = await valueOf(worker, { type: "stax/bookmark_items", token: source.token, folder: null, offset: 0 });
  const preview = await previewOf(worker, source, {
    ...defaultsImport, selection: [["all", false], [source.folders[0].id, true], [loose.items[0].id, true]],
    hierarchy: false, destination: { kind: "existing", id: root }
  });
  await importCommit(worker, preview);
  assert.deepEqual(titlesIn(worker.catalog.snapshot(), root), ["Résumé ' 一", "Plain <b>text</b>", "Loose"]);
  assert.deepEqual(worker.catalog.snapshot().rootCollectionIds, [root]);
});

test("repeat import preserves placements and hierarchy by provenance, and keeps duplicates on request", async () => {
  const worker = startWorker({}, { bookmarkAccess: true, bookmarkTree: browserTree });
  const first = await previewOf(worker, await valueOf(worker, { type: "stax/bookmark_native" }));
  await importCommit(worker, first);
  const firstState = worker.catalog.snapshot();
  const repeat = await previewOf(worker, await valueOf(worker, { type: "stax/bookmark_native" }));
  assert.equal(repeat.counts.existingMatches, 5);
  assert.equal(repeat.counts.eligible, 0);
  assert.equal(repeat.counts.createdFolders, 0);
  await importCommit(worker, repeat);
  assert.deepEqual(worker.catalog.snapshot(), firstState);
  const keep = await previewOf(worker, await valueOf(worker, { type: "stax/bookmark_native" }), { ...defaultsImport, skipDuplicates: false });
  const done = await importCommit(worker, keep);
  assert.equal(done.result.counts.eligible, 5);
  assert.equal(done.result.counts.createdFolders, 0);
  assert.equal(worker.catalog.snapshot().collectionsById[onlyFolder(firstState, "Favoris").id].title, "Favoris");
});

test("stale plans require review, deleted destinations reject, and committed receipts are idempotent across restart", async () => {
  const worker = startWorker();
  const root = (await current(worker)).rootCollectionIds[0];
  const source = (await sourceHtml(worker)).value;
  const destination = { ...defaultsImport, hierarchy: false, destination: { kind: "existing", id: root } };
  const first = await previewOf(worker, source, destination);
  await write(worker, { type: "stax/create_card", collectionId: root, url: "http://example.invalid/top" });
  const refreshed = await importCommit(worker, first);
  assert.equal(refreshed.review.counts.skippedDuplicates, 1);
  const reopened = startWorker(worker.disk);
  const done = await importCommit(reopened, refreshed.review);
  assert.equal(done.result.counts.eligible, 2);
  assert.deepEqual(await importCommit(startWorker(worker.disk), refreshed.review), done);
  assert.equal(titlesIn(worker.catalog.snapshot(), root).length, 3);
  const newSource = (await sourceHtml(reopened)).value;
  const stale = await previewOf(reopened, newSource, destination);
  await write(reopened, { type: "stax/delete_collection", id: root });
  assert.match((await reopened.request({ type: "stax/bookmark_commit", id: stale.id })).error, /destination.*no longer exists/);
  assert.deepEqual(reopened.catalog.snapshot().rootCollectionIds, []);
});

test("failed import transaction preserves catalog and draft; retry and undo use a single commit each", async () => {
  let fail = false;
  const worker = startWorker({}, { beforeCommit(changes) {
    if (fail && includesWrite(changes, "cards")) throw new Error("QuotaExceededError");
  } });
  const before = await current(worker);
  const source = (await sourceHtml(worker)).value;
  const preview = await previewOf(worker, source);
  fail = true;
  assert.match((await worker.request({ type: "stax/bookmark_commit", id: preview.id })).error, /storage is full/);
  assert.deepEqual(worker.catalog.snapshot(), before);
  fail = false;
  const done = await importCommit(worker, preview);
  const imported = worker.catalog.snapshot();
  fail = true;
  assert.match((await worker.request({ type: "stax/bookmark_undo", id: done.result.id })).error, /storage is full/);
  assert.deepEqual(worker.catalog.snapshot(), imported);
  fail = false;
  assert.equal((await valueOf(worker, { type: "stax/bookmark_undo", id: done.result.id })).undone, true);
  assert.deepEqual(worker.catalog.snapshot().collectionsById, before.collectionsById);
});

test("undo survives restart and keeps unrelated edits, but any edited or populated import conflicts", async t => {
  for (const change of ["unrelated", "renamed card", "populated folder"]) {
    await t.test(change, async () => {
      const worker = startWorker();
      const root = (await current(worker)).rootCollectionIds[0];
      const source = (await sourceHtml(worker)).value;
      const done = await importCommit(worker, await previewOf(worker, source));
      const imported = worker.catalog.snapshot();
      if (change === "unrelated") {
        await write(worker, { type: "stax/update_collection", id: root, patch: { title: "Keep this rename" } });
        await write(worker, { type: "stax/create_card", collectionId: root, url: "https://unrelated.example.invalid" });
      } else if (change === "renamed card") {
        const card = Object.values(imported.cardsById)[0];
        await write(worker, { type: "stax/update_card", id: card.id, patch: { title: "Keep this edit" } });
      } else {
        await write(worker, { type: "stax/create_card", collectionId: done.result.collectionId, url: "https://new.example.invalid" });
      }
      const changed = worker.catalog.snapshot();
      const reopened = startWorker(worker.disk);
      const undo = await reopened.request({ type: "stax/bookmark_undo", id: done.result.id });
      if (change === "unrelated") {
        assert.equal(undo.ok, true, undo.error);
        assert.equal(reopened.catalog.snapshot().collectionsById[root].title, "Keep this rename");
        assert.equal(Object.keys(reopened.catalog.snapshot().cardsById).length, 1);
      } else {
        assert.match(undo.error, /changed or received new items/);
        assert.deepEqual(reopened.catalog.snapshot(), changed);
      }
    });
  }
});

const duplicateScope = { collectionId: null, descendants: true };
const scanDuplicates = (worker, scope = duplicateScope) =>
  valueOf(worker, { type: "stax/duplicate_scan", scope });
const duplicatePage = (worker, scan, category) =>
  valueOf(worker, { type: "stax/duplicate_page", scan: scan.id, category, offset: 0 });
const reviewDuplicates = (worker, scan, options = { suggested: true, selections: [] }) =>
  valueOf(worker, { type: "stax/duplicate_review", scan: scan.id, options });
const commitDuplicates = (worker, scan, preview) =>
  worker.request({ type: "stax/duplicate_commit", scan: scan.id, id: preview.id });
const undoDuplicates = (worker, id) => worker.request({ type: "stax/duplicate_undo", id });

async function duplicateFixture(hooks) {
  const { state, root, child, card } = await fixture();
  state.cardsById[card].title = "Research";
  const template = state.cardsById[card];
  const add = (id, folder, patch = {}) => {
    state.cardsById[id] = { ...template, id, collectionId: folder, ...patch };
    (state.cardIdsByCollectionId[folder] ??= []).push(id);
  };
  add("other-folder", root);
  add("richer", child, { description: "My research note", createdAt: template.createdAt + 1, thumbnailKey: "research-png" });
  add("third", child, { createdAt: template.createdAt + 2 });
  add("tracking", child, { url: template.url + "?utm_source=old-list" });
  add("possible", child, { url: template.url + "/" });
  add("similar", child, { url: template.url + "#separate" });
  add("conflict-a", child, { url: template.url + "/conflict", title: "One title", description: "Keep my note" });
  add("conflict-b", child, { url: template.url + "/conflict", title: "Another title", tags: ["tag"] });
  state.tagsById.tag = { id: "tag", name: "Tag", color: "#abcdef" };
  const worker = startWorker({ [ACTIVE]: state }, hooks);
  await current(worker);
  worker.database.stores.get("blobs").records.set("research-png", new Blob(["fixture image"], { type: "image/png" }));
  return { worker, state, root, child, card };
}

test("URL comparison preserves raw meaningful differences and treats only allowlisted tracking as suggestions", () => {
  const { urlKeys } = startWorker();
  const url = "https://Example.invalid:443/Case?sku=42&q=one#tab";
  assert.equal(urlKeys(url).exact, url);
  assert.equal(urlKeys(url).base, "https://example.invalid/Case?sku=42&q=one#tab");
  assert.equal(urlKeys("http://EXAMPLE.invalid:80/Case").base, "http://example.invalid/Case");
  for (const name of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "fbclid", "gclid", "msclkid"]) {
    const key = urlKeys(`https://example.invalid/Case?sku=42&${name}=ad&q=one#tab`);
    assert.equal(key.stripped, true);
    assert.equal(key.normalized, urlKeys(url).normalized);
  }
  for (const alternative of [
    "https://example.invalid/Case?sku=43&q=one#tab", "https://example.invalid/Case?sku=42&q=two#tab",
    "https://example.invalid/Case?sku=42&q=one#different", "https://example.invalid/Case?q=one&sku=42#tab",
    "https://example.invalid/case?sku=42&q=one#tab", "https://example.invalid/Case/?sku=42&q=one#tab",
    "http://example.invalid/Case?sku=42&q=one#tab", "https://www.example.invalid/Case?sku=42&q=one#tab",
    "https://example.invalid/Case?sku=42&q=one&page=2&lang=en#tab", "https://example.invalid/Case?sku=42&q=one&utm_custom=1#tab"
  ]) assert.notEqual(urlKeys(alternative).normalized, urlKeys(url).normalized, alternative);
  for (const field of ["X-Amz-Signature", "X-Goog-Credential", "Signature", "access_token", "accessToken", "auth", "Key-Pair-Id", "%73ig"]) {
    const signed = `https://example.invalid/Case?${field}=secret&utm_source=ad`;
    assert.deepEqual(urlKeys(signed), { exact: signed });
  }
  assert.notEqual(urlKeys("https://example.invalid/café").normalized, urlKeys("https://example.invalid/caf%C3%A9").normalized);
  assert.equal(urlKeys("https://例え.example/").base, "https://xn--r8jz45g.example/");
  for (const invalid of ["", "example.invalid", "https://", "file:///a", "javascript:alert(1)", "https://someone:secret@example.invalid/", "https://exa\nmple.invalid/"]) {
    assert.equal(urlKeys(invalid), null);
  }
});

test("duplicate scans separate exact, tracking, across and possible groups with scoped nesting and metadata conflicts", async () => {
  const { worker, state, root, child } = await duplicateFixture();
  const scan = await scanDuplicates(worker);
  assert.deepEqual(scan.counts, { exact: 2, tracking: 1, across: 1, possible: 1 });
  assert.equal(scan.recommended, 2);
  const exact = await duplicatePage(worker, scan, "exact");
  assert.equal(exact.groups.find(group => group.count === 3).keep, "richer");
  assert.equal(exact.groups.find(group => group.count === 2).conflict, true);
  assert.equal((await duplicatePage(worker, scan, "tracking")).groups[0].reason, "tracking");
  assert.equal((await duplicatePage(worker, scan, "across")).groups[0].folders, 2);
  assert.equal((await duplicatePage(worker, scan, "possible")).groups[0].reason, "slash");
  const local = await scanDuplicates(worker, { collectionId: child, descendants: false });
  assert.equal(local.counts.across, 0);
  assert.equal(local.counts.exact, 2);
  assert.equal((await scanDuplicates(worker, { collectionId: root, descendants: false })).counts.exact, 0);
  const nested = await scanDuplicates(worker, { collectionId: root, descendants: true });
  assert.deepEqual(nested.counts, scan.counts);
  assert.deepEqual(worker.catalog.snapshot(), state);
});

test("keep recommendation is deterministic and requires a complete record before suggesting deletion", async () => {
  const { worker, state, card } = await duplicateFixture();
  const a = { ...state.cardsById[card], id: "a", createdAt: 1 };
  const b = { ...a, id: "b", createdAt: 2 };
  assert.equal(worker.recommendKeep([b, a]), "a");
  assert.equal(worker.recommendKeep([{ ...b, createdAt: 1 }, a]), "a");
  assert.equal(worker.recommendKeep([a, { ...b, description: "Unique" }]), "b");
  assert.equal(worker.recommendKeep([{ ...a, description: "Unique" }, { ...b, tags: ["research"] }]), null);
  assert.equal(worker.recommendKeep([{ ...a, title: "One" }, { ...b, title: "Two" }]), null);
  assert.equal(worker.recommendKeep([{ ...a, thumbnailKey: "red" }, { ...b, thumbnailKey: "blue" }]), null);
});

test("bulk cleanup preserves intentional placements and restores full records and order across worker restart", async () => {
  const { worker, state, child, root, card } = await duplicateFixture();
  const scan = await scanDuplicates(worker);
  const preview = await reviewDuplicates(worker, scan);
  assert.equal(preview.removing, 2);
  assert.equal(preview.retaining, 1);
  assert.equal(preview.membershipChanges, 0);
  assert.deepEqual(worker.catalog.snapshot(), state);
  const result = await commitDuplicates(worker, scan, preview);
  assert.equal(result.ok, true, result.error);
  const cleaned = worker.catalog.snapshot();
  assert.equal(cleaned.cardsById[card], undefined);
  assert.equal(cleaned.cardsById.third, undefined);
  assert.deepEqual(cleaned.cardsById["other-folder"], state.cardsById["other-folder"]);
  assert.deepEqual(cleaned.cardsById.richer, state.cardsById.richer);
  assert.deepEqual(cleaned.cardsById["conflict-a"], state.cardsById["conflict-a"]);
  assert.equal(worker.broadcasts.at(-1).changes.cards.length, 2);
  const restarted = startWorker(worker.disk);
  const repeated = await commitDuplicates(restarted, scan, preview);
  assert.deepEqual(repeated, result);
  await write(restarted, rename(root, "Renamed, still same folder"));
  const added = await write(restarted, createCard(child, "unrelated-new"), "panel.html");
  const newId = added.cardIdsByCollectionId[child][0];
  assert.equal((await undoDuplicates(restarted, preview.id)).ok, true);
  const restored = restarted.catalog.snapshot();
  assert.deepEqual(restored.cardIdsByCollectionId[child], [newId, ...state.cardIdsByCollectionId[child]]);
  assert.deepEqual(restored.cardsById[card], state.cardsById[card]);
  assert.deepEqual(restored.cardsById.third, state.cardsById.third);
  assert.equal(restored.collectionsById[root].title, "Renamed, still same folder");
  assert.equal((await undoDuplicates(restarted, preview.id)).value.undone, true);
  assert.deepEqual(restarted.catalog.snapshot(), restored);
});

test("manual keep can override the recommendation and warns before unique notes or images are removed", async () => {
  const { worker, state, card } = await duplicateFixture();
  const scan = await scanDuplicates(worker);
  const group = (await duplicatePage(worker, scan, "exact")).groups.find(group => group.count === 3);
  const preview = await reviewDuplicates(worker, scan, { suggested: false, selections: [{ group: group.id, keep: card, remove: [] }] });
  assert.equal(preview.conflicts, 1);
  assert.equal(preview.membershipChanges, 0);
  assert.equal((await commitDuplicates(worker, scan, preview)).ok, true);
  assert.equal(worker.catalog.snapshot().cardsById.richer, undefined);
  assert.deepEqual(worker.catalog.snapshot().cardsById[card], state.cardsById[card]);
  assert.ok(worker.database.stores.get("blobs").records.has("research-png"));
  await write(worker, { type: "stax/update_card", id: card, patch: { description: "My new note" } });
  assert.equal((await undoDuplicates(worker, preview.id)).ok, true);
  assert.equal(worker.catalog.snapshot().cardsById[card].description, "My new note");
  assert.deepEqual(worker.catalog.snapshot().cardsById.richer, state.cardsById.richer);
  assert.ok(worker.database.stores.get("blobs").records.has("research-png"));
});

test("non-exact cleanup requires selection and reports any disappearing collection placements", async () => {
  const { worker } = await duplicateFixture();
  const scan = await scanDuplicates(worker);
  const tracking = (await duplicatePage(worker, scan, "tracking")).groups[0];
  const across = (await duplicatePage(worker, scan, "across")).groups[0];
  const invalid = await worker.request({ type: "stax/duplicate_review", scan: scan.id,
    options: { suggested: false, selections: [{ group: tracking.id, remove: ["possible"] }] } });
  assert.match(invalid.error, /outside its duplicate group/);
  const preview = await reviewDuplicates(worker, scan, { suggested: false, selections: [
    { group: tracking.id, remove: ["tracking"] }, { group: across.id, remove: ["other-folder"] }] });
  assert.equal(preview.membershipChanges, 2);
  assert.equal(preview.groups, 2);
  assert.equal((await commitDuplicates(worker, scan, preview)).ok, true);
  const saved = worker.catalog.snapshot().cardsById;
  assert.equal(saved.tracking, undefined);
  assert.equal(saved["other-folder"], undefined);
  assert.ok(saved.richer);
  assert.ok(saved.possible);
});

test("stale scans, overlapping removals without survivors and failed transactions leave data intact", async () => {
  let fail = false;
  const { worker, state, child, card } = await duplicateFixture({ beforeCommit(changes) {
    if (fail && includesWrite(changes, "duplicateCleanup")) throw new Error("Injected cleanup transaction failure");
  } });
  let scan = await scanDuplicates(worker);
  const group = (await duplicatePage(worker, scan, "exact")).groups.find(group => group.count === 3);
  const noSurvivors = await worker.request({ type: "stax/duplicate_review", scan: scan.id,
    options: { suggested: false, selections: [{ group: group.id, remove: [card, "richer", "third"] }] } });
  assert.match(noSurvivors.error, /Keep at least one/);
  let preview = await reviewDuplicates(worker, scan);
  fail = true;
  assert.match((await commitDuplicates(worker, scan, preview)).error, /Injected cleanup/);
  assert.deepEqual(worker.catalog.snapshot(), state);
  fail = false;
  const moveCard = worker.request({ type: "stax/move_card", id: "third", newCollectionId: child, newIndex: 0 }, "panel.html");
  const cleanup = commitDuplicates(worker, scan, preview);
  assert.equal((await moveCard).ok, true);
  assert.match((await cleanup).error, /changed or the scan expired/);
  assert.ok(worker.catalog.snapshot().cardsById.third);
  scan = await scanDuplicates(worker);
  preview = await reviewDuplicates(worker, scan);
  assert.equal((await commitDuplicates(worker, scan, preview)).ok, true);
  const cleaned = worker.catalog.snapshot();
  fail = true;
  assert.match((await undoDuplicates(worker, preview.id)).error, /Injected cleanup/);
  assert.deepEqual(worker.catalog.snapshot(), cleaned);
  fail = false;
  assert.equal((await undoDuplicates(worker, preview.id)).ok, true);
});

test("undo rejects missing destinations, expires and invalidates after whole-library replacement", async t => {
  for (const mode of ["deleted", "moved", "expired", "restored"]) await t.test(mode, async () => {
    const { worker, state, child, root } = await duplicateFixture();
    const scan = await scanDuplicates(worker);
    const preview = await reviewDuplicates(worker, scan);
    assert.equal((await commitDuplicates(worker, scan, preview)).ok, true);
    const store = worker.database.stores.get("duplicateCleanup").records;
    if (mode === "deleted") await write(worker, { type: "stax/delete_collection", id: child });
    if (mode === "moved") await write(worker, move(child, null));
    if (mode === "expired") store.get("latest").undoUntil = 0;
    if (mode === "restored") assert.equal((await restore(worker, state)).ok, true);
    const before = worker.catalog.snapshot();
    const res = await undoDuplicates(worker, preview.id);
    assert.match(res.error, mode === "deleted" || mode === "moved" ? /deleted or moved/ : /only the latest|seven days/i);
    assert.deepEqual(worker.catalog.snapshot(), before);
    if (mode === "expired" || mode === "restored") assert.equal(worker.database.stores.get("duplicateCleanup").records.size, 0);
    assert.ok(before.collectionsById[root]);
  });
});

test("save feedback respects fragments, intentional copies and the destination without mutating an existing card", async () => {
  const { worker, state, child, root, card } = await duplicateFixture();
  const url = state.cardsById[card].url;
  const same = await worker.request({ type: "stax/create_card", collectionId: child, url }, "popup.html");
  assert.deepEqual(same, { ok: true, value: { alreadySaved: true } });
  assert.deepEqual(worker.catalog.snapshot(), state);
  for (const alternate of [url + "#anchor", url + "?page=2", "HTTP://example.invalid/card"]) {
    const saved = await write(worker, { type: "stax/create_card", collectionId: child, url: alternate });
    assert.ok(Object.values(saved.cardsById).some(card => card.url === alternate && card.collectionId === child));
  }
  const copy = await write(worker, { type: "stax/create_card", collectionId: child, url, allowDuplicate: true });
  assert.equal(Object.values(copy.cardsById).filter(card => card.url === url && card.collectionId === child).length, 4);
  const other = await write(worker, { type: "stax/create_card", collectionId: root, url: url + "#anchor" });
  assert.ok(Object.values(other.cardsById).some(card => card.url === url + "#anchor" && card.collectionId === root));
});

test("catalog v3 upgrade preserves the library and bookmark undo and adds a separate cleanup store", async () => {
  const { worker, state } = await duplicateFixture();
  const source = (await sourceHtml(worker, importHtml)).value;
  const { result: importResult } = await importCommit(worker, await previewOf(worker, source));
  const saved = worker.catalog.snapshot();
  worker.database.version = 3;
  worker.database.stores.delete("duplicateCleanup");
  const restarted = startWorker(worker.disk);
  assert.deepEqual(await current(restarted), saved);
  assert.equal(restarted.database.version, 4);
  assert.equal((await valueOf(restarted, { type: "stax/bookmark_latest" })).id, importResult.id);
  assert.equal((await valueOf(restarted, { type: "stax/bookmark_undo", id: importResult.id })).undone, true);
  assert.deepEqual(restarted.catalog.snapshot().cardsById, state.cardsById);
});

test("100,000-card discovery avoids matching different products and does not load images", async () => {
  const { worker, state, root, child, card } = await duplicateFixture();
  state.cardsById = {};
  state.cardIdsByCollectionId = { [root]: [], [child]: [] };
  const template = worker.catalog.snapshot().cardsById[card];
  const empty = worker.discoverDuplicates(state, duplicateScope);
  assert.equal(empty.scanned, 0);
  assert.equal(empty.groups.exact.length, 0);
  for (let i = 0; i < 100_000; i++) {
    const id = `test-${i}`;
    const product = Math.floor(i / 2);
    const url = `https://example.invalid/product?id=${product}${i % 2 && product % 2 ? "&utm_source=list" : ""}`;
    state.cardsById[id] = { ...template, url, collectionId: child, id, thumbnailKey: i % 3 ? "blob-reference" : null };
    state.cardIdsByCollectionId[child].push(id);
  }
  const discovered = worker.discoverDuplicates(state, duplicateScope);
  assert.equal(discovered.scanned, 100_000);
  assert.equal(discovered.groups.exact.length, 25_000);
  assert.equal(discovered.groups.tracking.length, 25_000);
  assert.equal(discovered.groups.across.length, 0);
  assert.equal(discovered.groups.possible.length, 0);
});
