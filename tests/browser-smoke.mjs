import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { cpus, totalmem, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runBookmarkBrowser, seedNative } from "./bookmark-browser.mjs";
import { runDuplicateBrowser } from "./duplicate-browser.mjs";

const binary = process.env.STAX_CHROME ?? "google-chrome";
const build = resolve(process.env.STAX_EXTENSION_DIR ?? "dist");
const previous = process.env.STAX_UPGRADE_FROM && resolve(process.env.STAX_UPGRADE_FROM);
const benchmark = process.env.STAX_BENCHMARK === "1";
const legacySize = Number(process.env.STAX_LEGACY_SIZE ?? 0);
const legacyParentRepair = process.env.STAX_LEGACY_PARENT_REPAIR === "1";
const bookmarkMode = process.env.STAX_BOOKMARK_RUN;
const exportMode = process.env.STAX_EXPORT_RUN;
const duplicateMode = process.env.STAX_DUPLICATE_RUN;
const nativeExportCheck = process.env.STAX_EXPORT_NATIVE === "1";
const headed = process.env.STAX_HEADED === "1" || bookmarkMode?.startsWith("native") || nativeExportCheck;
const baseline = process.env.STAX_EXPECT_WRITE_LOSS === "1";
const profile = await mkdtemp(join(tmpdir(), "stax-storage-test-"));
const extension = previous ? join(profile, "unpacked") : build;

function startChrome() {
  const process = spawn(binary, [
    ...headed ? ["--ozone-platform=x11", "--window-position=50,50", "--window-size=1100,920"] : ["--headless=new"], "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--disable-background-networking", "--no-first-run", "--remote-debugging-pipe",
    `--user-data-dir=${profile}`, `--load-extension=${extension}`,
    "about:blank"
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let stderr = "";
  let partial = "";
  let sequence = 0;
  const pending = new Map();
  const dialogs = new Set();
  const exited = new Promise(resolve => {
    process.once("exit", resolve);
    process.once("error", error => { stderr += error.message; resolve(); });
  });
  process.stderr.on("data", chunk => { stderr += chunk; });
  process.stdio[3].on("error", () => {});
  process.stdio[4].on("error", () => {});
  process.stdio[4].on("data", chunk => {
    partial += chunk;
    let end;
    while ((end = partial.indexOf("\0")) >= 0) {
      const { id, method, sessionId, result, error } = JSON.parse(partial.slice(0, end));
      partial = partial.slice(end + 1);
      if (method === "Page.javascriptDialogOpening" && dialogs.has(sessionId)) {
        void send("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => {});
      }
      const call = pending.get(id);
      if (!call) continue;
      pending.delete(id);
      clearTimeout(call.timer);
      if (error) call.reject(new Error(error.message)); else call.resolve(result);
    }
  });

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out. ${stderr.slice(-1600)}`));
      }, 120_000);
      pending.set(id, { timer, resolve, reject });
      process.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }

  return {
    send,
    async page(url, autoConfirm = false) {
      const { targetId } = await send("Target.createTarget", { url });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const command = (method, params) => send(method, params, sessionId);
      if (autoConfirm) {
        dialogs.add(sessionId);
        await command("Page.enable");
      }
      const evaluate = async expression => {
        const answer = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (answer.exceptionDetails) throw new Error(answer.result.description ?? answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
        return answer.result.value;
      };
      return {
        evaluate, command, targetId,
        close: () => send("Target.closeTarget", { targetId }),
        activate: () => send("Target.activateTarget", { targetId }),
        request: message => evaluate(`chrome.runtime.sendMessage(${JSON.stringify(message)})`),
        click: (selector, label) => evaluate(`(() => {
          const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
            item => item.textContent.trim() === ${JSON.stringify(label)}
          );
          if (!el || el.disabled) return false;
          el.click();
          return true;
        })()`)
      };
    },
    async close() {
      // Browser.close flushes the disposable profile before the restart test.
      if (process.exitCode === null && process.signalCode === null) {
        const closeCommand = send("Browser.close").catch(() => {});
        await Promise.race([exited, closeCommand, delay(1500, undefined, { ref: false })]);
        if (process.exitCode === null && process.signalCode === null) {
          await Promise.race([exited, delay(1500, undefined, { ref: false })]);
          if (process.exitCode === null && process.signalCode === null) process.kill();
        }
      }
      await exited;
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error("Browser closed."));
      }
      pending.clear();
    }
  };
}

async function until(read, label, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await read().catch(() => false);
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const legacySaved = page => page.evaluate('chrome.storage.local.get("stax_state").then(result => result.stax_state)');
const dbExpression = `async (names, mode, action) => {
  const resolveRequest = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const db = await resolveRequest(indexedDB.open("stax_blobs"));
  try {
    const tx = db.transaction(names, mode);
    const commit = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const result = await action(tx, resolveRequest, db.version);
    await commit;
    return result;
  } finally { db.close(); }
}`;
const inspect = (page, names, mode, action) =>
  page.evaluate(`(${dbExpression})(${JSON.stringify(names)}, ${JSON.stringify(mode)}, ${action})`);
const saved = page => inspect(page, ["meta", "collections", "cards", "orders", "tags"], "readonly", `async (tx, read) => {
  const store = name => tx.objectStore(name);
  const [meta, collections, cards, orderKeys, orders, tags] = await Promise.all([
    read(store("meta").get("catalog")), read(store("collections").getAll()), read(store("cards").getAll()),
    read(store("orders").getAllKeys()), read(store("orders").getAll()), read(store("tags").getAll())
  ]);
  const state = { schemaVersion: 1, settings: meta.settings, ui: meta.ui,
    collectionsById: Object.fromEntries(collections.map(c => [c.id, c])),
    cardsById: Object.fromEntries(cards.map(({normalizedUrl, ...c}) => [c.id, c])),
    tagsById: Object.fromEntries(tags.map(t => [t.id, t])),
    rootCollectionIds: [], childCollectionIdsByParentId: {}, cardIdsByCollectionId: {} };
  orderKeys.forEach((key,i) => {
    if (key === "root") state.rootCollectionIds = orders[i];
    else if (key.startsWith("cards:")) state.cardIdsByCollectionId[key.slice(6)] = orders[i];
    else state.childCollectionIdsByParentId[key.slice(9)] = orders[i];
  });
  return state;
}`);
const catalogInfo = page => inspect(page, ["meta", "cards", "recovery"], "readonly", `async (tx, read, version) => {
  const [meta, recordCount, copy] = await Promise.all([
    read(tx.objectStore("meta").get("catalog")), read(tx.objectStore("cards").count()),
    read(tx.objectStore("recovery").get("header"))
  ]);
  return { revision: meta.revision, recordCount, count: meta.count, version,
    recoveryId: copy?.id ?? null, usage: await navigator.storage.estimate(), persistent: await navigator.storage.persisted() };
}`);
const ok = async (page, request) => {
  const result = await page.request(request);
  assert.equal(result.ok, true, result.error);
  return result.state;
};
const folder = (state, title) => Object.values(state.collectionsById).find(item => item.title === title);
const folderRequest = title => ({ type: "stax/create_collection", parentId: null, title });
const countRace = state => Object.values(state.collectionsById).filter(item => item.title.startsWith("Concurrent folder")).length;
const date = new Date();
const fileDate = [date.getFullYear(), `${date.getMonth() + 1}`.padStart(2, "0"), `${date.getDate()}`.padStart(2, "0")].join("-");
const backupFile = `stax-backup-${fileDate}.json`;
const recoveryFile = `stax-recovery-${fileDate}.json`;
const typeSearch = (page, value) => page.evaluate(`(() => {
  const input = document.querySelector('input[aria-label="Search folders and cards"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event('input', {bubbles: true}));
})()`);

async function upload(page, path, selector = 'input[aria-label="Import Stax backup"]') {
  const { root } = await page.command("DOM.getDocument", {});
  const { nodeId } = await page.command("DOM.querySelector", { nodeId: root.nodeId, selector });
  await page.command("DOM.setFileInputFiles", { nodeId, files: [path] });
}

async function dragCard(page, targetLabel) {
  const [start, target] = await page.evaluate(`(() => {
    const source = document.querySelector('button[aria-label="Reorder Original card"]');
    const target = document.querySelector(${JSON.stringify(`button[aria-label="Reorder ${targetLabel}"]`)})?.closest(".card");
    const center = element => {
      const rect = element.getBoundingClientRect();
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    };
    return [center(source), center(target)];
  })()`);
  const mouse = (type, point, buttons) => page.command("Input.dispatchMouseEvent",
    { type, ...point, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: 1 });
  await mouse("mouseMoved", start, 0);
  await mouse("mousePressed", start, 1);
  for (let step = 1; step <= 12; step++) {
    await mouse("mouseMoved", {
      x: Math.round(start.x + (target.x - start.x) * step / 12),
      y: Math.round(start.y + (target.y - start.y) * step / 12)
    }, 1);
    await delay(35);
  }
  await mouse("mouseReleased", target, 0);
}

function sampleLibrary(count) {
  const folders = Math.max(1, Math.ceil(count / 180));
  const state = { schemaVersion: 1, collectionsById: {}, rootCollectionIds: ["workspace"],
    childCollectionIdsByParentId: { workspace: [] }, cardsById: {}, cardIdsByCollectionId: {},
    tagsById: { "reference-tag": { id: "reference-tag", name: "Reference", color: "#157a72" } },
    settings: { capture: { enabled: false, maxWidth: 640, quality: 0.75, prefer: "favicon" },
      ui: { viewMode: "grid", theme: "dark", appearanceVersion: 3 } },
    ui: { selectedCollectionId: "folder-0", expandedCollectionIds: ["workspace", "topic-0"], recentCollectionIds: ["folder-0"] } };
  const timestamp = 1760000000000;
  const folder = (id, parentId, title) => {
    state.collectionsById[id] = { id, parentId, title, color: "#157a72", iconType: "none", iconValue: null,
      createdAt: timestamp, updatedAt: timestamp };
    state.cardIdsByCollectionId[id] = [];
  };
  folder("workspace", null, "Benchmark library");
  for (let i = 0; i < folders; i++) {
    const parent = `topic-${Math.floor(i / 15)}`;
    if (!state.collectionsById[parent]) {
      folder(parent, "workspace", `Research topic ${Math.floor(i / 15)}`);
      state.childCollectionIdsByParentId.workspace.push(parent);
      state.childCollectionIdsByParentId[parent] = [];
    }
    const id = `folder-${i}`;
    folder(id, parent, `Source collection ${i}`);
    state.childCollectionIdsByParentId[parent].push(id);
  }
  const topics = ["urban design", "local history", "product research", "garden planning", "media archiving"];
  for (let i = 0; i < count; i++) {
    const id = "104497d0-9a62-4c75-999c-" + String(i).padStart(12, "0");
    const collectionId = `folder-${i % folders}`;
    const topic = topics[i % topics.length];
    const host = `guide${i % 163}.example.invalid`;
    state.cardsById[id] = { id, collectionId,
      title: `Reference ${i}: practical examples and field notes on ${topic}`,
      url: `https://${host}/articles/${topic.replace(" ", "-")}/case-studies/${i}/overview?source=reading-list`,
      description: i % 3 ? `Notes from the ${topic} guide. Revisit the examples and compare the practical recommendations during the next review.` : "",
      tags: i % 5 === 0 ? ["reference-tag"] : [], color: null, iconUrl: null, thumbnailKey: null,
      createdAt: timestamp + i * 1000, updatedAt: timestamp + i * 1000,
      lastOpenedAt: i % 7 === 0 ? timestamp + i * 2000 : null };
    state.cardIdsByCollectionId[collectionId].push(id);
  }
  return state;
}

async function benchmarkSizes(base, initialBrowser) {
  let currentBrowser = initialBrowser;
  const output = [];
  const path = join(profile, "benchmark-input.json");
  const downloadDirectory = join(profile, "downloads");
  await mkdir(downloadDirectory);
  console.log("Benchmark machine", { cpu: cpus()[0]?.model, logicalCpus: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30), platform: process.platform });
  for (const size of [1000, 5000, 10000, 25000, 50000, 100000]) {
    const result = { cards: size };
    const options = await currentBrowser.page(base + "options.html", true);
    await until(() => options.evaluate('!!document.querySelector(".optionsPage")'), "benchmark options");
    await currentBrowser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDirectory });
    const fixture = sampleLibrary(size);
    const json = JSON.stringify(fixture);
    result.inputBytes = Buffer.byteLength(json);
    await writeFile(path, json);
    const before = await catalogInfo(options);

    async function operation(label, action, complete) {
      const start = performance.now();
      await action();
      await until(complete, label, 120_000);
      result[label] = Math.round(performance.now() - start);
    }
    const completes = (revision, status) => async () => {
      if (!await options.evaluate(`document.body.textContent.includes(${JSON.stringify(status)})`)) return false;
      const catalog = await catalogInfo(options);
      return catalog.revision > revision && catalog.count >= size;
    };
    await operation("bulkInsertMs", () => upload(options, path), completes(before.revision, "Library restored."));
    const onDisk = await catalogInfo(options);
    assert.equal(onDisk.recordCount, size);

    const open = performance.now();
    const app = await currentBrowser.page(base + "app.html");
    await until(() => app.evaluate('!!document.querySelector(".card")'), "first collection paint", 60_000);
    result.workspaceStartupMs = Math.round(performance.now() - open);
    result.collectionCards = await app.evaluate('document.querySelectorAll(".card").length');
    await operation("collectionLoadMs", () => app.request({
      type: "stax/set_selected_collection", id: "folder-1", compact: true
    }), () => app.evaluate('document.querySelector(".cardTitle")?.textContent.includes("Reference 1:")'));
    await operation("searchMs", () => typeSearch(app, "practical examples"),
      () => app.evaluate('!document.querySelector(".card") && document.body.textContent.includes("practical examples")'));
    await typeSearch(app, "");

    const firstCard = fixture.cardIdsByCollectionId["folder-0"][0];
    const mutate = async (label, message) => {
      const start = performance.now();
      const response = await options.request({ ...message, compact: true });
      result[label] = Math.round(performance.now() - start);
      assert.equal(response.ok, true, response.error);
    };
    await mutate("cardCreateMs", { type: "stax/create_card", collectionId: "folder-0", title: "Benchmark card",
      url: `https://benchmark.example.invalid/${size}` });
    await mutate("cardEditMs", { type: "stax/update_card", id: firstCard, patch: { title: "Edited reference" } });
    await mutate("folderCreateMs", { ...folderRequest("Benchmark new folder"), newId: "bench-new" });
    await operation("folderEditAndSyncMs", () => options.request({ type: "stax/update_collection", id: "folder-1",
      patch: { title: "Synced benchmark folder" }, compact: true }),
      () => app.evaluate('document.body.textContent.includes("Synced benchmark folder")'));
    await app.close();

    const exportPath = join(downloadDirectory, backupFile);
    await rm(exportPath, { force: true });
    await operation("jsonExportMs", () => options.click("button", "Export JSON"), async () => (await stat(exportPath)).size > 0);
    result.exportBytes = (await stat(exportPath)).size;
    const preRestore = await catalogInfo(options);
    await operation("jsonRestoreMs", () => upload(options, exportPath), completes(preRestore.revision, "Library restored."));
    const preRecovery = await catalogInfo(options);
    await operation("recoveryRestoreMs", () => options.click("button", "Restore copy"),
      completes(preRecovery.revision, "Recovery copy restored."));
    const after = await catalogInfo(options);
    result.indexedDbBytes = after.usage.usageDetails?.indexedDB ?? after.usage.usage ?? null;
    result.originQuotaBytes = after.usage.quota ?? null;
    result.persistent = after.persistent;
    assert.equal(after.recordCount, size + 1);

    await currentBrowser.close();
    const restartAt = performance.now();
    currentBrowser = startChrome();
    browser = currentBrowser;
    const restarted = await currentBrowser.page(base + "options.html");
    await until(() => restarted.evaluate('!!document.querySelector(".optionsPage") && !document.querySelector(".loading")'),
      "options after benchmark restart", 60_000);
    const code = await restarted.request({ type: "stax/get_revision" });
    assert.equal(code.ok, true, code.error);
    const persisted = await catalogInfo(restarted);
    assert.equal(persisted.recordCount, size + 1);
    assert.equal(persisted.recoveryId, after.recoveryId);
    result.browserRestartMs = Math.round(performance.now() - restartAt);
    await restarted.close();
    output.push(result);
    console.log("Benchmark", JSON.stringify(result));
  }
  console.log("All requested sizes verified", output.map(row => row.cards));
}

async function createLegacyFixture(app) {
  const initial = await until(() => app.request({ type: "stax/get_state" }), "legacy library");
  assert.equal(initial.ok, true, initial.error);
  const original = initial.state;
  const root = original.rootCollectionIds[0];
  let parent = root;
  if (legacyParentRepair && !legacySize) {
    const extra = await ok(app, { type: "stax/create_collection", parentId: null, title: "Legacy blank-parent folder" });
    parent = folder(extra, "Legacy blank-parent folder").id;
  }
  const nested = await ok(app, { type: "stax/create_collection", parentId: parent, title: "Legacy nested folder" });
  const child = folder(nested, "Legacy nested folder").id;
  const small = await ok(app, { type: "stax/create_card", collectionId: child, url: "https://legacy.example.invalid",
    title: "Legacy data with a preserved ID" });
  const populated = legacySize ? sampleLibrary(legacySize) : small;
  const iconFolder = legacySize ? "folder-0" : child;
  await app.evaluate(`new Promise((resolve,reject) => {
    const opening = indexedDB.open("stax_blobs", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("blobs");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction("blobs", "readwrite");
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPVsAAAAASUVORK5CYII="), c=>c.charCodeAt(0));
      tx.objectStore("blobs").put(new Blob([png], {type:"image/png"}), "legacy-folder-image");
      tx.objectStore("blobs").put(new Blob([png], {type:"image/png"}), "legacy-preview");
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onabort = () => reject(tx.error);
    };
  })`);
  populated.collectionsById[iconFolder].iconType = "image";
  populated.collectionsById[iconFolder].iconValue = "legacy-folder-image";
  populated.cardsById[populated.cardIdsByCollectionId[iconFolder][0]].thumbnailKey = "legacy-preview";
  await ok(app, { type: "stax/import_state", state: populated });
  const checkpoint = (await app.evaluate('chrome.storage.local.get(["stax_recovery","stax_recovery_swap"])'));
  const originalLegacy = legacyParentRepair ? structuredClone(populated) : populated;
  if (legacyParentRepair) {
    delete originalLegacy.collectionsById[originalLegacy.rootCollectionIds[0]].parentId;
    if (parent !== root) {
      originalLegacy.rootCollectionIds = originalLegacy.rootCollectionIds.filter(id => id !== parent);
      originalLegacy.childCollectionIdsByParentId[""] = [parent];
      originalLegacy.collectionsById[parent].parentId = "";
      originalLegacy.collectionsById[parent].color = populated.collectionsById[parent].color = null;
      const cardId = populated.cardIdsByCollectionId[child][0];
      originalLegacy.cardsById[cardId].url = "javascript:void(0)";
      populated.cardsById[cardId].url = "";
      populated.cardsById[cardId].archivedBookmarklet = originalLegacy.cardsById[cardId].url;
    }
    const nestedId = legacySize ? iconFolder : child;
    originalLegacy.collectionsById[nestedId].parentId = "";
    await app.evaluate(`chrome.storage.local.set({ stax_state: ${JSON.stringify(originalLegacy)} })`);
  }
  return { populated, originalLegacy, checkpoint: checkpoint.stax_recovery ?? checkpoint.stax_recovery_swap };
}

async function runExportBrowser(browser, app, prefix) {
  const settings = await browser.page(prefix + "options.html#data", true);
  const downloadDir = join(profile, "downloads");
  await mkdir(downloadDir);
  await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  await until(() => settings.evaluate('!!document.querySelector("#data")'), "Data settings");
  const click = async (page, label, selector = "button") => until(() => page.click(selector, label), label);
  const viaSelector = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const textOn = (page, text) => page.evaluate(`document.body.textContent.includes(${JSON.stringify(text)})`);
  const hasPermission = page => page.evaluate('chrome.permissions.contains({permissions:["bookmarks"]})');
  const download = async (page, label, name) => {
    const path = join(downloadDir, name);
    await rm(path, { force: true });
    const start = performance.now();
    await click(page, label);
    const size = await until(async () => (await stat(path)).size, `download ${name}`, 45000);
    return { path, bytes: size, ms: Math.round(performance.now() - start) };
  };
  const restoreFrom = async (path, expect = "Library restored.") => {
    await upload(settings, path);
    await until(() => textOn(settings, expect), expect, 45000);
  };

  assert.equal(await hasPermission(settings), false);
  const fullHtml = `stax-bookmarks-${fileDate}.html`;
  const state = sampleLibrary(Number(exportMode) || 2);
  const outside = { ...state.collectionsById.workspace, id: "empty-root", title: "Empty & café" };
  state.collectionsById[outside.id] = outside;
  state.rootCollectionIds.push(outside.id);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPVsAAAAASUVORK5CYII=";
  state.collectionsById.workspace.iconType = "image";
  state.collectionsById.workspace.iconValue = "fixture-icon";
  const fixture = join(profile, "portable-fixture.json");
  await writeFile(fixture, JSON.stringify({ format: "stax-backup", version: 1, library: state,
    images: [{ key: "fixture-icon", type: "image/png", base64: png }] }));
  await restoreFrom(fixture);
  const before = await catalogInfo(app);
  const checkpoint = await settings.request({ type: "stax/get_recovery" });

  await click(settings, "Choose format…");
  const outputs = {};
  outputs.HTML = await download(settings, "Download Bookmark HTML", fullHtml);
  outputs.Markdown = await download(settings, "Download Markdown", `stax-bookmarks-${fileDate}.md`);
  outputs.Text = await download(settings, "Download Plain text", `stax-bookmarks-urls-${fileDate}.txt`);
  await click(settings, "Close", "dialog button");
  outputs.JSON = await download(settings, "Export JSON", backupFile);
  await until(() => textOn(settings, "Last backup prepared"), "backup date");
  const backup = JSON.parse(await readFile(outputs.JSON.path, "utf8"));
  assert.equal(backup.images[0].base64, png);
  assert.equal(Object.keys(backup.library.cardsById).length, before.recordCount);
  assert.equal((await readFile(outputs.Text.path, "utf8")).trimEnd().split("\n").length, before.recordCount);
  assert.match(await readFile(outputs.Markdown.path, "utf8"), /^# Benchmark library/);
  assert.match(await readFile(outputs.HTML.path, "utf8"), /Empty &amp; café/);
  assert.equal((await catalogInfo(app)).revision, before.revision);
  assert.deepEqual(await settings.request({ type: "stax/get_recovery" }), checkpoint);
  console.log("Actual export downloads", Object.fromEntries(Object.entries(outputs).map(([format, { ms, bytes }]) => [format, { ms, bytes }])));
  if (Number(exportMode) > 2) return;

  await until(() => app.evaluate('!!document.querySelector(\'button[aria-label="Actions for Benchmark library"]\')'), "synced dashboard folder");
  await viaSelector(app, 'button[aria-label="Actions for Benchmark library"]');
  await click(app, "Export collection");
  await viaSelector(app, 'dialog input[type="checkbox"]');
  const scopedName = `stax-benchmark-library-${fileDate}.html`;
  const direct = await download(app, "Download Bookmark HTML", scopedName);
  assert.doesNotMatch(await readFile(direct.path, "utf8"), /Research topic|Empty &amp;/);
  await viaSelector(app, 'dialog input[type="checkbox"]');
  const nested = await download(app, "Download Bookmark HTML", scopedName);
  assert.match(await readFile(nested.path, "utf8"), /Research topic 0/);
  assert.doesNotMatch(await readFile(nested.path, "utf8"), /Empty &amp;/);
  await click(app, "Close", "dialog button");
  await until(() => app.evaluate('!document.querySelector("dialog")'), "collection export dialog closed");
  const firstCard = state.cardsById[state.cardIdsByCollectionId["folder-0"][0]];
  await viaSelector(app, `button[aria-label=${JSON.stringify(`Actions for ${firstCard.title}`)}]`);
  await click(app, "Export card");
  const cardFile = await download(app, "Download Plain text", `stax-selected-cards-urls-${fileDate}.txt`);
  assert.equal(await readFile(cardFile.path, "utf8"), `${firstCard.url}\n`);
  await click(app, "Close", "dialog button");
  await until(() => app.evaluate('!document.querySelector("dialog")'), "card export dialog closed");
  await viaSelector(app, 'button[aria-label="Export library"]');
  await until(() => app.evaluate('document.querySelector("dialog[open] h2")?.textContent === "Export library"'), "library toolbar export");
  await click(app, "Close", "dialog button");

  await upload(settings, outputs.HTML.path, 'input[aria-label="Bookmark HTML file"]');
  await until(() => textOn(settings, "Exact matches in Stax"), "Stax HTML preview");
  await click(settings, "Review import");
  await click(settings, "Import bookmarks");
  await until(() => textOn(settings, "Import complete"), "Stax HTML round trip");
  await until(() => textOn(app, "Imported bookmarks"), "reimport visible in separate library surface");
  const after = await saved(app);
  assert.equal(Object.keys(after.cardsById).length, before.recordCount * 2);
  assert.equal(Object.values(after.collectionsById).filter(item => item.title === outside.title).length, 2);

  await restoreFrom(outputs.JSON.path);
  const restored = await saved(app);
  assert.equal(Object.keys(restored.cardsById).length, before.recordCount);
  assert.equal(await settings.evaluate(`(${dbExpression})(["blobs"], "readonly", async (tx, get) => {
    const image = await get(tx.objectStore("blobs").get(${JSON.stringify(restored.collectionsById.workspace.iconValue)}));
    return btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer())));
  })`), png);
  const bad = join(profile, "bad.json");
  await writeFile(bad, '{"schemaVersion":1}');
  await restoreFrom(bad, "Folders: expected an object");
  assert.deepEqual(await saved(app), restored);
  const recovery = await download(settings, "Export copy", recoveryFile);
  assert.equal(Object.keys(JSON.parse(await readFile(recovery.path, "utf8")).library.cardsById).length, before.recordCount * 2);
  await click(settings, "Restore copy");
  await until(() => textOn(settings, "Recovery copy restored."), "recovery restore");
  assert.deepEqual(await saved(app), after);
  assert.equal(await hasPermission(settings), false);
  console.log("PASS scoped HTML, HTML round trip, read-only export, live surfaces, JSON images, invalid restore, and recovery controls without bookmark permission");

  if (nativeExportCheck) {
    const manager = await browser.page("chrome://bookmarks/");
    await until(() => manager.evaluate('!!chrome.bookmarkManagerPrivate?.import && !!chrome.bookmarks?.getTree'), "native bookmarks manager");
    await manager.activate();
    await manager.evaluate('document.title = "Stax Export Interoperability"');
    const initial = await manager.evaluate("chrome.bookmarks.getTree()");
    console.log(`Select the exported HTML in the browser’s own file picker: ${outputs.HTML.path}`);
    await manager.command("Runtime.evaluate", { expression: "chrome.bookmarkManagerPrivate.import()", userGesture: true });
    const picker = process.env.STAX_EXPORT_PICKER;
    if (picker) {
      const helper = spawn(picker, [outputs.HTML.path, profile], { stdio: "inherit" });
      await new Promise((resolve, reject) => {
        helper.once("error", reject);
        helper.once("exit", code => code === 0 ? resolve() : reject(new Error(`File picker helper exited with ${code}`)));
      });
    }
    const imported = await until(async () => {
      const tree = await manager.evaluate("chrome.bookmarks.getTree()");
      return JSON.stringify(tree) !== JSON.stringify(initial) && tree;
    }, "native browser bookmark import", picker ? 15000 : 90000);
    const find = (nodes, title) => {
      for (const node of nodes) {
        if (node.title === title) return node;
        const found = find(node.children ?? [], title);
        if (found) return found;
      }
    };
    const root = find(imported, "Benchmark library");
    assert.ok(root, "The browser's bookmark tree changed but did not contain the exported root");
    assert.equal(root.children[0].title, "Research topic 0");
    const source = root.children[0].children[0];
    assert.equal(source.title, "Source collection 0");
    assert.deepEqual(source.children.map(item => [item.url, item.title, item.dateAdded]),
      state.cardIdsByCollectionId["folder-0"].map(id => {
        const card = state.cardsById[id];
        return [card.url, card.title, card.createdAt];
      }));
    assert.deepEqual(find(imported, outside.title)?.children, []);
    assert.equal(await hasPermission(settings), false);
    console.log("PASS browser bookmark manager imported the exported file with hierarchy, links, dates and empty folder intact");
  }
}

let browser;
let localServer;
try {
  // Chrome re-checks unpacked extension eligibility on reload.
  await mkdir(join(profile, "Default"));
  await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
  if (previous) await cp(previous, extension, { recursive: true });
  if (bookmarkMode?.startsWith("native") || nativeExportCheck || duplicateMode === "smoke") await seedNative(profile, 40);
  browser = startChrome();
  console.log(await browser.send("Browser.getVersion"));
  const workerUrl = await until(async () => (await browser.send("Target.getTargets")).targetInfos
    .find(target => target.type === "service_worker" && target.url.startsWith("chrome-extension://") && target.url.endsWith("/background.js"))?.url, "the extension worker");
  const prefix = workerUrl.slice(0, workerUrl.lastIndexOf("/") + 1);
  let app = await browser.page(prefix + "app.html");
  if (!previous) {
    await until(() => app.evaluate('!!document.querySelector(".saveBar")'), "the library");
    assert.equal(await app.evaluate('!!document.querySelector(".updateNotice")'), false);
  }
  if (previous) {
    const fixture = await createLegacyFixture(app);
    await browser.close();
    browser = startChrome();
    await browser.send("Browser.getVersion");
    const manager = await browser.page("chrome://extensions/");
    await until(() => manager.evaluate("!!chrome.developerPrivate?.reload"), "Chrome extension manager");
    const extensionId = new URL(prefix).hostname;
    const findInstalled = () => manager.evaluate(`new Promise(resolve => {
      chrome.developerPrivate.getExtensionsInfo({includeDisabled:true, includeTerminated:true}, infos =>
        resolve(infos.find(info => info.id === ${JSON.stringify(extensionId)})));
    })`);
    const prior = await until(findInstalled, "prior extension registration");
    // Replace the files only after the browser has registered the old version.
    const manifest = JSON.parse(await readFile(join(build, "manifest.json"), "utf8"));
    assert.notEqual(prior.version, manifest.version);
    await cp(build, extension, { recursive: true, force: true });
    await manager.evaluate(`chrome.developerPrivate.reload(${JSON.stringify(extensionId)}, {failQuietly:true})`);
    try {
      await until(async () => {
        const info = await findInstalled();
        return info?.state === "ENABLED" && info.version === manifest.version;
      }, "updated extension registration");
    } catch (error) {
      throw new Error(`${error.message} ${JSON.stringify(await findInstalled())}`);
    }
    const started = performance.now();
    app = await browser.page(prefix + "app.html");
    const initialized = await until(() => app.request({ type: "stax/get_revision" }), "catalog initialization", 60_000);
    assert.equal(initialized.ok, true, initialized.error);
    await until(() => app.evaluate('!!document.querySelector(".saveBar")'), "migrated workspace", 60_000);
    const migrationAndStartupMs = Math.round(performance.now() - started);
    await until(() => app.evaluate('!!document.querySelector(".updateNotice")'), "upgrade notice");
    assert.deepEqual(await saved(app), fixture.populated);
    assert.deepEqual(await legacySaved(app), fixture.originalLegacy);
    assert.ok((await catalogInfo(app)).version >= 2);
    if (fixture.checkpoint) {
      const recovery = await app.request({ type: "stax/get_recovery" });
      assert.equal(recovery.value.id, fixture.checkpoint.id);
      const exported = await app.request({ type: "stax/export_recovery", id: recovery.value.id });
      assert.deepEqual(exported.value, fixture.checkpoint.state);
    }
    const blobSizes = await inspect(app, ["blobs"], "readonly", `async (tx, read) => {
      const store = tx.objectStore("blobs");
      const [a,b] = await Promise.all([read(store.get("legacy-folder-image")), read(store.get("legacy-preview"))]);
      return [a.size,b.size];
    }`);
    assert.deepEqual(blobSizes, [68, 68]);
    console.log("Actual prior-build upgrade verified", { previous, cards: Object.keys(fixture.populated.cardsById).length,
      withRecovery: !!fixture.checkpoint, repairedParents: legacyParentRepair, migrationAndStartupMs, blobSizes });
    if (legacyParentRepair) {
      await browser.close();
      browser = startChrome();
      app = await browser.page(prefix + "app.html");
      await until(() => app.evaluate('!!document.querySelector(".saveBar")'), "repaired library after browser restart");
      assert.deepEqual(await saved(app), fixture.populated);
      assert.deepEqual(await legacySaved(app), fixture.originalLegacy);
      console.log("PASS repaired folder placement and original legacy library persist after browser restart");
      const archived = Object.values(fixture.populated.cardsById).find(card => card.archivedBookmarklet);
      if (archived) {
        await ok(app, { type: "stax/set_selected_collection", id: archived.collectionId });
        const pages = async () => (await browser.send("Target.getTargets")).targetInfos.filter(target => target.type === "page").length;
        const before = await pages();
        await until(() => app.click(".cardTitle", archived.title), "archived bookmarklet card");
        await until(() => app.evaluate('document.body.textContent.includes("Archived bookmarklets are preserved in JSON backups.")'),
          "archived bookmarklet status");
        assert.equal(await pages(), before);
        console.log("PASS archived bookmarklet remains visible and does not open a tab");
      }
    }
  }
  if (!baseline && !benchmark && !bookmarkMode && !exportMode && !duplicateMode) {
    const notice = page => page.evaluate('!!document.querySelector(".updateNotice")');
    const settings = await browser.page(prefix + "options.html#whats-new");
    await until(() => settings.evaluate(`document.querySelector("#whats-new")?.getBoundingClientRect().top < innerHeight &&
      document.querySelector("#notes-title")?.textContent.includes(chrome.runtime.getManifest().version) &&
      document.querySelector('#whats-new a[href="mailto:stax@lavax.io"]')?.textContent === "stax@lavax.io"`), "visible release notes and feature request link");
    await until(async () => !(await notice(app)), "read notice cleared across surfaces");
    await settings.close();
    const popup = await browser.page(prefix + "popup.html");
    await until(() => popup.evaluate('!!document.querySelector(".popupSave")'), "popup ready");
    assert.equal(await notice(popup), false);
    await app.evaluate('chrome.storage.local.set({stax_pending_release: chrome.runtime.getManifest().version})');
    await until(() => notice(popup), "popup update notice");
    assert.equal(await popup.evaluate('document.querySelector(".updateNotice a").href'), prefix + "options.html#whats-new");
    await popup.evaluate('document.querySelector(".updateNotice button").click()');
    await until(() => app.evaluate('chrome.storage.local.get("stax_pending_release").then(v => !v.stax_pending_release)'), "dismissal saved");
    await popup.close();
    console.log("PASS release notes, email link and notice dismissal");
  }
  if (duplicateMode) {
    await runDuplicateBrowser({ browser, app, prefix, profile, workerUrl, until, upload, sampleLibrary, catalogInfo, saved, inspect,
      restart: async old => { await old.close(); browser = startChrome(); await browser.send("Browser.getVersion"); return browser; }
    }, duplicateMode);
  } else if (exportMode) {
    await runExportBrowser(browser, app, prefix);
  } else if (bookmarkMode) {
    const result = await runBookmarkBrowser({ browser, app, prefix, profile, until, inspect, saved, seedCatalog: async size => {
      const file = join(profile, "existing-library.json");
      await writeFile(file, JSON.stringify(sampleLibrary(size)));
      const settings = await browser.page(prefix + "options.html#data", true);
      await until(() => settings.evaluate(`!!document.querySelector('input[aria-label="Import Stax backup"]')`), "Stax backup control");
      await upload(settings, file);
      await until(() => settings.evaluate('document.body.textContent.includes("Library restored.")'), "existing benchmark library");
      assert.equal((await catalogInfo(settings)).recordCount, size);
      await settings.close();
    }, restart: async (old, prepare) => {
      await old.close();
      await prepare?.();
      browser = startChrome();
      await browser.send("Browser.getVersion");
      return browser;
    } }, bookmarkMode);
    if (bookmarkMode === "native") {
      await browser.close();
      browser = startChrome();
      const reopened = await browser.page(prefix + "app.html");
      await until(() => reopened.evaluate('!!document.querySelector(".saveBar")'), "bookmark catalog after browser restart");
      const after = await saved(reopened);
      assert.equal(Object.keys(after.cardsById).length, result.cards);
      assert.ok(Object.values(after.collectionsById).some(folder => folder.title === "Dense fixture"));
      console.log("PASS browser restart preserves the complete committed selective import");
      await reopened.command("ServiceWorker.enable", {});
      await reopened.command("ServiceWorker.stopAllWorkers", {});
      await until(async () => (await browser.send("Target.getTargets")).targetInfos
        .every(target => target.type !== "service_worker" || target.url !== workerUrl), "bookmark worker stop");
      const recovered = await ok(reopened, { type: "stax/get_state" });
      assert.deepEqual(recovered, after);
      await reopened.close();
      const manager = await browser.page("chrome://extensions/");
      await until(() => manager.evaluate("!!chrome.developerPrivate?.reload"), "bookmark reload manager");
      await manager.evaluate(`new Promise((resolve, reject) => {
        chrome.developerPrivate.reload(${JSON.stringify(new URL(prefix).hostname)}, {failQuietly:true}, () => {
          const error = chrome.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      })`);
      const fresh = await browser.page(prefix + "app.html");
      await until(() => fresh.evaluate('!!document.querySelector(".saveBar")'), "bookmark library after unpacked reload");
      assert.deepEqual(await saved(fresh), after);
      console.log("PASS imported records survive worker stop and unpacked extension reload with permission off");
    }
  } else if (legacySize || legacyParentRepair) {
    assert.ok(previous, "legacy test requires a previous build");
  } else if (benchmark) {
    await app.close();
    await benchmarkSizes(prefix, browser);
  } else {
  const result = await app.evaluate(`Promise.all(Array.from({length:8}, (_, index) =>
    chrome.runtime.sendMessage({type:"stax/create_collection", parentId:null, title:"Concurrent folder " + index})))
    .then(responses => responses.filter(response => response.ok).length)`);
  assert.equal(result, 8);
  const diskCount = countRace(await (baseline ? legacySaved(app) : saved(app)));
  console.log("Concurrent writes", { acknowledged: result, persisted: diskCount });
  assert.equal(diskCount, baseline ? 1 : 8);

  if (baseline) {
    const invalid = { schemaVersion: 1 };
    await ok(app, { type: "stax/import_state", state: invalid });
    assert.deepEqual(await legacySaved(app), invalid);
    console.log("Original build replaced the active library with the invalid V1 object");
  } else {
    const panel = await browser.page(prefix + "panel.html");
    const popup = await browser.page(prefix + "popup.html");
    const options = await browser.page(prefix + "options.html", true);
    for (const [page, selector] of [[panel, ".saveBar"], [popup, ".popupContent"], [options, ".optionsPage"]]) {
      await until(() => page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
    }

    const roots = await saved(app);
    const root = roots.rootCollectionIds[0];
    const rootTitle = roots.collectionsById[root].title;
    const nested = await ok(panel, { type: "stax/create_collection", parentId: root, title: "Nested smoke folder" });
    const child = folder(nested, "Nested smoke folder");
    assert.equal(child.parentId, root);
    await until(() => popup.evaluate('document.querySelector("select[aria-label=\\"Save destination\\"]").textContent.includes("Nested smoke folder")'), "live updates in popup");

    const branches = await ok(panel, { type: "stax/create_collection", parentId: child.id, title: "Branch A" });
    const branch = folder(branches, "Branch A");
    const sibling = folder(await ok(panel, { type: "stax/create_collection", parentId: child.id, title: "Branch B" }), "Branch B");
    await ok(panel, { type: "stax/create_collection", parentId: sibling.id, title: "Branch B child" });
    await ok(panel, { type: "stax/create_collection", parentId: folder(roots, "Concurrent folder 0").id, title: "Other root child" });
    const deepTitle = "Deep folder with a longer name";
    await ok(panel, { type: "stax/create_collection", parentId: branch.id, title: deepTitle });
    await panel.command("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: false });
    await until(() => panel.evaluate(`document.querySelector("#collection-heading")?.textContent === ${JSON.stringify(deepTitle)}`), "selected deep folder");
    assert.deepEqual(await panel.evaluate(`(() => {
      const deep = document.querySelector('.collectionRow[title="${deepTitle}"]');
      let depth = 0;
      for (let el = deep; el; el = el.parentElement) {
        if (el.classList.contains('collectionBranch')) depth++;
      }
      const tree = document.querySelector('.leftPane .paneBody');
      const label = deep.querySelector('.collectionLabel');
      return {
        depth,
        treeFits: tree.scrollWidth === tree.clientWidth,
        labelWraps: label.offsetHeight > parseFloat(getComputedStyle(label).lineHeight) && label.scrollWidth === label.clientWidth,
        expandedRows: tree.querySelectorAll('.collectionRowExpanded').length,
        hasChevron: !!tree.querySelector('.treeChevron'),
        emptyMessage: document.querySelector('.rightPane .emptyState strong')?.textContent
      };
    })()`), { depth: 3, treeFits: true, labelWraps: true, expandedRows: 3, hasChevron: false, emptyMessage: "Nothing here yet" });

    await ok(panel, { type: "stax/set_selected_collection", id: child.id });
    const subfolderNames = () => panel.evaluate('[...document.querySelectorAll(".subfolderButton")].map(button => button.textContent.trim())');
    await until(async () => (await subfolderNames()).length === 2, "folder-only right pane");
    assert.deepEqual(await subfolderNames(), ["Branch A", "Branch B"]);
    assert.equal(await panel.evaluate('!!document.querySelector(".rightPane .emptyState, .rightPane .card")'), false);
    assert.equal(await panel.evaluate('document.querySelector(".cardCount").textContent'), "2 folders");
    await panel.evaluate('document.querySelector(\'button[aria-label="Actions for Nested smoke folder"]\').click()');
    assert.equal(await panel.click('[role="menuitem"]', "Collapse subfolders"), true);
    await until(() => panel.evaluate('!document.querySelector(\'.collectionRow[title="Branch A"]\')'), "branch collapsed from menu");
    assert.deepEqual(await subfolderNames(), ["Branch A", "Branch B"]);
    const clickFolder = async title => assert.equal(await panel.click(".collectionSelect .collectionLabel", title), true);
    const hasFolderRow = title => panel.evaluate(`[...document.querySelectorAll('.collectionRow')].some(row => row.title === ${JSON.stringify(title)})`);
    await clickFolder("Nested smoke folder");
    await until(() => hasFolderRow("Branch A"), "branch reopened from folder row");
    await clickFolder("Nested smoke folder");
    await until(async () => !(await hasFolderRow("Branch A")), "selected folder collapses on click");
    assert.deepEqual(await subfolderNames(), ["Branch A", "Branch B"]);
    await clickFolder("Nested smoke folder");
    await until(() => hasFolderRow("Branch A"), "selected folder reopens on click");

    await clickFolder("Branch A");
    await until(() => hasFolderRow(deepTitle), "first sibling expands");
    await clickFolder("Branch B");
    await until(() => hasFolderRow("Branch B child"), "second sibling expands");
    assert.equal(await hasFolderRow(deepTitle), false);
    assert.equal(await hasFolderRow("Branch A"), true);

    await clickFolder(rootTitle);
    await until(async () => !(await hasFolderRow("Nested smoke folder")), "expanded ancestor collapses when selected");
    const children = nested.childCollectionIdsByParentId[root].map(id => nested.collectionsById[id].title);
    assert.deepEqual(await subfolderNames(), children);
    await clickFolder(rootTitle);
    await until(() => hasFolderRow("Nested smoke folder"), "top-level folder reopens");
    await clickFolder("Concurrent folder 0");
    await until(() => hasFolderRow("Other root child"), "different top-level folder expands");
    assert.equal(await hasFolderRow("Nested smoke folder"), false);

    await ok(panel, { type: "stax/set_selected_collection", id: child.id });
    await until(async () => (await subfolderNames()).length === 2, "back in the original branch");
    await panel.evaluate('document.querySelector(\'button[aria-label="Hide folders"]\').click()');
    assert.equal(await panel.click(".subfolderButton", "Branch A"), true);
    await until(() => panel.evaluate('document.activeElement.id === "collection-heading" && document.activeElement.textContent === "Branch A"'), "opened subfolder and focused its heading");
    assert.deepEqual(await subfolderNames(), [deepTitle]);
    await panel.evaluate('document.querySelector(".breadcrumb").click()');
    await until(async () => (await subfolderNames()).length === 2, "parent navigation with tree hidden");
    await panel.evaluate('document.querySelector(\'button[aria-label="Show folders"]\').click()');
    await panel.command("Emulation.clearDeviceMetricsOverride", {});

    const first = await ok(panel, { type: "stax/create_card", collectionId: child.id, url: "https://example.invalid/a", title: "Original card" });
    await ok(app, { type: "stax/create_card", collectionId: child.id, url: "https://example.invalid/b", title: "Second card" });
    await app.command("Emulation.setDeviceMetricsOverride", { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false });
    await app.activate();
    await until(() => app.evaluate('document.querySelectorAll(".card").length === 2'), "synchronized cards");
    assert.equal(await app.evaluate('!!document.querySelector(".rightPane .subfolders + .cardsGrid > .card")'), true);
    console.log("PASS nested folder guides, folder-only and mixed contents, accordion navigation, and right-pane navigation");
    const firstCard = first.cardIdsByCollectionId[child.id][0];
    await dragCard(app, "Second card");
    await until(async () => (await saved(app)).cardIdsByCollectionId[child.id][0] === firstCard, "drag reorder reaching storage");
    await typeSearch(panel, "Original card");
    await until(() => panel.evaluate('document.querySelector(".card") === null && document.body.textContent.includes("Original card")'), "live panel search");
    console.log("PASS nested collections, card creation, cross-surface updates, drag reorder and search");

    localServer = createServer((_request, response) => response.end("<title>Stax local tab fixture</title>Local test"));
    await new Promise(resolve => localServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${localServer.address().port}/`;
    const webTab = await browser.page(url);
    await until(() => webTab.evaluate('document.title === "Stax local tab fixture"'), "local tab fixture");
    await webTab.activate();
    const savedTab = await ok(popup, { type: "stax/save_current_tab", collectionId: child.id });
    assert.ok(Object.values(savedTab.cardsById).some(card => card.url === url && card.title === "Stax local tab fixture"));
    console.log("PASS save current tab through popup worker request");

    await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile });
    assert.equal(await options.click("button", "Export JSON"), true);
    const backup = await until(async () => JSON.parse(await readFile(join(profile, backupFile), "utf8")), "downloaded JSON");
    const exported = backup.library ?? backup;
    assert.deepEqual(exported, await saved(app));
    if (previous) {
      assert.ok(backup.images.some(image => image.key === "legacy-folder-image" && image.base64.length > 0));
      assert.equal(backup.images.some(image => image.key === "legacy-preview"), false);
    }
    exported.collectionsById[child.id].title = "Restored nested folder";
    const restoreFile = join(profile, "restore-fixture.json");
    const invalidFile = join(profile, "invalid-fixture.json");
    await writeFile(restoreFile, JSON.stringify(exported));
    await writeFile(invalidFile, '{"schemaVersion":1}');
    await upload(options, restoreFile);
    await until(() => options.evaluate('document.body.textContent.includes("Library restored.")'), "successful file restore");
    assert.deepEqual(await saved(app), exported);
    await until(() => options.evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Restore copy" && !button.disabled)'), "available recovery controls");
    await upload(options, invalidFile);
    await until(() => options.evaluate('document.body.textContent.includes("Folders: expected an object")'), "invalid restore error");
    assert.deepEqual(await saved(app), exported);
    assert.equal(await options.click("button", "Export copy"), true);
    const copy = await until(async () => JSON.parse(await readFile(join(profile, recoveryFile), "utf8")), "the recovery export");
    const recovery = copy.library ?? copy;
    assert.equal(recovery.collectionsById[child.id].title, "Nested smoke folder");
    assert.equal(await options.click("button", "Restore copy"), true);
    await until(() => options.evaluate('document.body.textContent.includes("Recovery copy restored.")'), "recovery restore");
    assert.deepEqual(await saved(app), recovery);
    console.log("PASS JSON download, valid/invalid file restores, recovery export and recovery restore");
    if (previous) {
      const previousIcon = backup.images.find(image => image.key === "legacy-folder-image");
      await writeFile(restoreFile, JSON.stringify(backup));
      await upload(options, restoreFile);
      await until(() => options.evaluate('document.body.textContent.includes("Library restored.")'), "portable file restore");
      const restored = await saved(app);
      const key = folder(restored, "Legacy nested folder").iconValue;
      assert.notEqual(key, previousIcon.key);
      const encoded = await inspect(app, ["blobs"], "readonly", `async (tx, read) => {
        const blob = await read(tx.objectStore("blobs").get(${JSON.stringify(key)}));
        return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      }`);
      assert.equal(encoded, previousIcon.base64);
      console.log("PASS custom folder image restored byte-for-byte from portable JSON");
    }

    const expected = await catalogInfo(app);
    console.log("Browser origin storage", JSON.stringify(expected.usage), "persistent:", expected.persistent);
    await app.command("ServiceWorker.enable", {});
    await app.command("ServiceWorker.stopAllWorkers", {});
    await until(async () => {
      const targets = (await browser.send("Target.getTargets")).targetInfos;
      return !targets.some(target => target.type === "service_worker" && target.url === workerUrl);
    }, "worker stopped");
    const restartedWorker = await app.request({ type: "stax/get_revision" });
    assert.deepEqual(restartedWorker, { ok: true, value: expected.revision });
    assert.equal(countRace(await saved(app)), 8);
    console.log("PASS worker stop and on-demand restart preserve catalog revision and folders");

    await browser.close();
    browser = startChrome();
    const reopened = await browser.page(prefix + "app.html");
    await until(() => reopened.evaluate('!!document.querySelector(".saveBar")'), "library after full browser restart");
    assert.equal(countRace(await saved(reopened)), 8);
    assert.ok(folder(await saved(reopened), previous ? "Restored nested folder" : "Nested smoke folder"));
    assert.equal((await reopened.request({ type: "stax/get_recovery" })).ok, true);
    console.log("PASS all eight persist across full browser restart");


    const manager = await browser.page("chrome://extensions/");
    await until(() => manager.evaluate("!!chrome.developerPrivate?.getExtensionsInfo"), "Chrome extension manager");
    const extensionId = new URL(prefix).hostname;
    const lookup = () => manager.evaluate(`new Promise(resolve => {
      chrome.developerPrivate.getExtensionsInfo({includeDisabled:true, includeTerminated:true}, infos =>
        resolve(infos.find(info => info.id === ${JSON.stringify(extensionId)})));
    })`);
    await manager.evaluate(`chrome.developerPrivate.reload(${JSON.stringify(extensionId)}, {failQuietly:true})`);
    try {
      await until(async () => (await lookup())?.state === "ENABLED", "enabled extension after reload");
    } catch (error) {
      throw new Error(`${error.message} ${JSON.stringify(await lookup())}`);
    }
    const reloaded = await browser.page(prefix + "app.html");
    await until(() => reloaded.evaluate('!!document.querySelector(".saveBar")'), "library after extension manager reload");
    assert.equal(countRace(await saved(reloaded)), 8);
    assert.equal(await reloaded.evaluate('!!document.querySelector(".updateNotice")'), false);
    console.log("PASS same-browser extension reload preserves all eight folders and dismissed notice");
  }
  }
} finally {
  await browser?.close();
  localServer?.close();
  await rm(profile, { recursive: true, force: true });
}
