import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const scanScope = { collectionId: null, descendants: true };
const permission = 'chrome.permissions.contains({permissions:["bookmarks"]})';
const reports = process.env.STAX_DUPLICATE_SCREENSHOTS;

function duplicateLibrary(sampleLibrary, size, unique = false) {
  const state = sampleLibrary(size);
  if (unique) return state;
  const comparison = "comparison";
  state.collectionsById[comparison] = { ...state.collectionsById.workspace, id: comparison, title: "Intentional placements" };
  state.rootCollectionIds.push(comparison);
  for (const id of Object.keys(state.collectionsById)) state.cardIdsByCollectionId[id] = [];
  // A dense collection receives half the groups. The rest use a ten-level path
  // and the smaller collections created by the storage benchmark fixture.
  let parent = "topic-0";
  for (let level = 0; level < 10; level++) {
    const id = `duplicate-level-${level}`;
    state.collectionsById[id] = { ...state.collectionsById.workspace, id, parentId: parent, title: `Level ${level}` };
    (state.childCollectionIdsByParentId[parent] ??= []).push(id);
    parent = id;
  }
  for (const [index, card] of Object.values(state.cardsById).entries()) {
    const group = Math.floor(index / 8);
    const kind = index % 8;
    const parentId = index < size / 2 ? "folder-0" : group % 2 ? parent : card.collectionId;
    const scope = kind === 3 ? comparison : parentId;
    const path = `https://catalog.example.invalid/resources/research/finding-${group}`;
    const query = `?id=${group}&lang=en`;
    card.collectionId = scope;
    card.title = kind === 5 ? `First title for finding ${group}` : kind === 6 ? `Other title for finding ${group}` : `Finding ${group}`;
    card.description = kind === 0 ? "Notes from a local reference. This record has a meaningful description." : "";
    card.tags = kind === 0 ? ["reference-tag"] : [];
    card.url = kind === 2 ? path + query + "&utm_source=previous-app"
      : kind === 4 ? path + "/" + query
      : kind === 5 || kind === 6 ? path + "/notes" + query
      : kind === 7 ? path + query + "#alternate" : path + query;
    (state.cardIdsByCollectionId[scope] ??= []).push(card.id);
  }
  return state;
}

const cardId = index => "104497d0-9a62-4c75-999c-" + String(index).padStart(12, "0");
const textOn = (page, text) => page.evaluate(`document.querySelector("dialog")?.textContent.includes(${JSON.stringify(text)})`);

async function screenshot(page, name) {
  if (!reports) return;
  await mkdir(reports, { recursive: true });
  const image = await page.command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(reports, name + ".png"), Buffer.from(image.data, "base64"));
}

async function action(page, selector) {
  assert.equal(await page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button || button.matches(":disabled")) return false;
    button.click();
    return true;
  })()`), true, selector);
}

async function openManager(app, until) {
  await action(app, 'button[aria-label="Manage duplicates"]');
  await until(() => app.evaluate('!!document.querySelector(".duplicateDialog[open]")'), "duplicate manager");
}

async function clickContaining(page, text, until, selector = "dialog button") {
  await until(() => page.evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
      item => item.textContent.trim().startsWith(${JSON.stringify(text)}) && !item.matches(":disabled")
    );
    if (!button) return false;
    button.click();
    return true;
  })()`), text);
}

async function takeValue(page, request) {
  const answer = await page.request({ ...request, compact: true });
  assert.equal(answer.ok, true, answer.error);
  return answer.value;
}

export async function runDuplicateBrowser(context, mode) {
  const { profile, prefix, workerUrl, until, upload, sampleLibrary, catalogInfo, saved, restart } = context;
  let { browser, app } = context;
  const options = await browser.page(prefix + "options.html#data", true);
  const panel = await browser.page(prefix + "panel.html");
  const catalogFile = join(profile, "duplicate-fixture.json");
  await until(() => options.evaluate('!!document.querySelector("#data input[type=file]")'), "backup restore control");
  const load = async source => {
    const total = Object.keys(source.cardsById).length;
    await writeFile(catalogFile, JSON.stringify(source));
    const before = await catalogInfo(options);
    await upload(options, catalogFile);
    return until(async () => {
      const info = await catalogInfo(options);
      return info.revision > before.revision && info.recordCount === total && info;
    }, "committed duplicate fixture", 60000);
  };

  assert.equal(await options.evaluate(permission), false);
  if (mode === "bench" || mode === "unique") {
    const sizes = process.env.STAX_DUPLICATE_SIZES?.split(",").map(Number) ??
      (mode === "unique" ? [50000] : [1000, 5000, 10000, 25000, 50000, 100000]);
    for (const size of sizes) {
      const expected = await load(duplicateLibrary(sampleLibrary, size, mode === "unique"));
      const readyCount = await inspectFolderCount(app, "folder-0");
      await until(() => panel.evaluate(`document.querySelector(".cardCount")?.textContent === "${readyCount} cards"`), "panel ready", 30000);
      const started = performance.now();
      const scan = await takeValue(options, { type: "stax/duplicate_scan", scope: scanScope });
      const scanMs = Math.round(performance.now() - started);
      assert.equal(scan.scanned, size);
      const stats = { size, scanMs, groupingMs: scan.groupingMs, groups: scan.counts, suggested: scan.recommended };
      const target = (await browser.send("Target.getTargets")).targetInfos.find(page => page.url === workerUrl);
      if (target) {
        const { sessionId } = await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
        try {
          const heap = await browser.send("Runtime.getHeapUsage", {}, sessionId);
          stats.workerHeapMiB = Math.round(heap.usedSize / 1048576);
        } catch { /* Browser does not expose this measurement. */ }
        finally { await browser.send("Target.detachFromTarget", { sessionId }); }
      }
      await app.activate();
      await openManager(app, until);
      const renderStart = performance.now();
      await clickContaining(app, "Scan for duplicates", until);
      await until(() => textOn(app, "suggested removals"), "rendered paged results", 30000);
      stats.scanToRenderMs = Math.round(performance.now() - renderStart);
      stats.visibleGroups = await app.evaluate('document.querySelectorAll(".duplicateGroup").length');
      await clickContaining(app, "Close", until);
      if (mode === "bench") {
        assert.ok(scan.recommended > 0);
        const next = await takeValue(options, { type: "stax/duplicate_review", scan: scan.id, options: { suggested: true, selections: [] } });
        const beforeCommit = performance.now();
        const cleanup = await takeValue(options, { type: "stax/duplicate_commit", scan: scan.id, id: next.id });
        stats.cleanupMs = Math.round(performance.now() - beforeCommit);
        assert.equal(cleanup.removed, scan.recommended);
        const targetCount = (await inspectFolderCount(app, "folder-0"));
        await until(() => panel.evaluate(`document.querySelector(".cardCount")?.textContent === "${targetCount} cards"`), "panel card count after cleanup", 30000);
        stats.commitToSyncMs = Math.round(performance.now() - beforeCommit);
        assert.equal((await catalogInfo(options)).recordCount, expected.recordCount - cleanup.removed);
        const beforeUndo = performance.now();
        const undone = await takeValue(options, { type: "stax/duplicate_undo", id: next.id });
        stats.undoMs = Math.round(performance.now() - beforeUndo);
        assert.equal(undone.undone, true);
        assert.equal((await catalogInfo(options)).recordCount, expected.recordCount);
      } else assert.ok(Object.values(scan.counts).every(count => count === 0));
      console.log("DUPLICATE BENCHMARK", JSON.stringify(stats));
    }
    return;
  }

  const source = duplicateLibrary(sampleLibrary, 32);
  const expected = await load(source);
  assert.equal(expected.version, 4);
  const manager = await browser.page("chrome://bookmarks/");
  await until(() => manager.evaluate('!!chrome.bookmarks?.getTree'), "native browser bookmark tree");
  const nativeBefore = await manager.evaluate("chrome.bookmarks.getTree()");
  await manager.close();
  await app.activate();

  assert.equal(await options.click("#data button", "Manage duplicates"), true);
  await until(() => options.evaluate('!!document.querySelector(".duplicateDialog[open]")'), "Settings duplicate manager");
  await clickContaining(options, "Close", until);
  await until(() => app.evaluate('!!document.querySelector(\'button[aria-label="Actions for Benchmark library"]\')'), "folder menu");
  await action(app, 'button[aria-label="Actions for Benchmark library"]');
  await clickContaining(app, "Find duplicates", until, '[role="menu"] button');
  await until(() => app.evaluate('document.querySelector(\'select[aria-label="Scan scope"]\')?.value === "workspace"'), "prefilled folder scope");
  await action(app, 'dialog input[type="checkbox"]');
  await clickContaining(app, "Scan for duplicates", until);
  await until(() => textOn(app, "0 cards scanned"), "folder-only scan excludes descendants");
  await clickContaining(app, "Close", until);
  await until(() => app.evaluate('!document.querySelector(".duplicateDialog")'), "scoped manager closed");
  await openManager(app, until);
  await clickContaining(app, "Scan for duplicates", until);
  await until(() => textOn(app, "suggested removals"), "whole library scan");
  await clickContaining(app, "Inspect cards", until);
  await until(() => textOn(app, "Suggested keep"), "inspect recommendation");
  await action(app, ".duplicateCard summary");
  await until(() => textOn(app, "Notes from a local reference."), "inspect note");
  await screenshot(app, "duplicate-details");
  await clickContaining(app, "Tracking variations", until);
  await until(() => textOn(app, "recognized tracking fields"), "tracking groups");
  await clickContaining(app, "Inspect cards", until);
  await until(() => textOn(app, "utm_source=previous-app"), "full tracking URL");
  await clickContaining(app, "Possible matches", until);
  await until(() => textOn(app, "trailing slash"), "possible matches");
  await clickContaining(app, "Across collections", until);
  await until(() => textOn(app, "Intentional placements"), "across-collection groups");
  await screenshot(app, "duplicate-across");
  await clickContaining(app, "Exact in a collection", until);
  await until(() => textOn(app, "Identical URL in the same collection"), "exact groups");

  const setupReview = async () => {
    await action(app, ".duplicateResults > .row:last-child input[type=checkbox]");
    await clickContaining(app, "Review cleanup", until);
    await until(() => textOn(app, "Confirm duplicate cleanup"), "cleanup review");
  };
  await setupReview();
  await screenshot(app, "duplicate-review");
  assert.equal((await catalogInfo(app)).revision, expected.revision);
  await takeValue(panel, { type: "stax/update_collection", id: "comparison", patch: { title: "Preserve concurrent change" } });
  await clickContaining(app, "Confirm removal", until);
  await until(() => textOn(app, "library changed or the scan expired"), "stale cleanup refused");
  const before = await saved(app);
  assert.equal(Object.keys(before.cardsById).length, 32);

  await clickContaining(app, "Back to results", until);
  await clickContaining(app, "Scan again", until);
  await until(() => textOn(app, "suggested removals"), "updated scan");
  await setupReview();
  await clickContaining(app, "Confirm removal", until);
  await until(() => textOn(app, "duplicate cards removed"), "cleanup committed");
  await screenshot(app, "duplicate-completed");
  const cleaned = await saved(app);
  assert.equal(cleaned.cardsById[cardId(1)], undefined);
  assert.deepEqual(cleaned.cardsById[cardId(3)], source.cardsById[cardId(3)]);
  assert.deepEqual(cleaned.cardsById[cardId(0)], source.cardsById[cardId(0)]);
  assert.deepEqual(cleaned.cardsById[cardId(6)], source.cardsById[cardId(6)]);
  assert.equal(cleaned.collectionsById.comparison.title, "Preserve concurrent change");
  assert.equal((await catalogInfo(app)).recoveryId, expected.recoveryId);
  const panelCount = cleaned.cardIdsByCollectionId["folder-0"].length;
  await until(() => panel.evaluate(`document.querySelector(".cardCount")?.textContent === "${panelCount} cards"`), "panel reflects cleanup");
  const nativeAfterCleanup = await browser.page("chrome://bookmarks/");
  await until(() => nativeAfterCleanup.evaluate('!!chrome.bookmarks?.getTree'), "native tree after cleanup");
  assert.deepEqual(await nativeAfterCleanup.evaluate("chrome.bookmarks.getTree()"), nativeBefore);
  const receipt = await takeValue(options, { type: "stax/duplicate_latest" });
  await app.command("ServiceWorker.enable", {});
  await app.command("ServiceWorker.stopAllWorkers", {});
  await until(async () => !(await browser.send("Target.getTargets")).targetInfos.some(target => target.type === "service_worker" && target.url === workerUrl), "worker stopped");
  assert.deepEqual(await takeValue(options, { type: "stax/duplicate_latest" }), receipt);
  // Closing this tab brings a Stax page forward, and its refresh wakes the worker, so close it only after the stop check.
  await nativeAfterCleanup.close();
  console.log("PASS categories, group review, stale edit protection, cleanup, intentional placements, live panel and worker restart");

  browser = await restart(browser);
  app = await browser.page(prefix + "app.html");
  await until(() => app.evaluate('!!document.querySelector(".saveBar")'), "app after browser restart");
  assert.deepEqual(await saved(app), cleaned);
  await app.close();
  const extensions = await browser.page("chrome://extensions/");
  await until(() => extensions.evaluate("!!chrome.developerPrivate?.reload"), "extensions manager");
  await extensions.evaluate(`new Promise((resolve, reject) => {
    chrome.developerPrivate.reload(${JSON.stringify(new URL(prefix).hostname)}, {failQuietly:true}, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(true);
    });
  })`);
  // A page opened while Chrome still has the extension disabled stays on a "blocked" error page.
  await until(() => extensions.evaluate(`new Promise(resolve => {
    chrome.developerPrivate.getExtensionsInfo({includeDisabled:true, includeTerminated:true}, infos =>
      resolve(infos.find(info => info.id === ${JSON.stringify(new URL(prefix).hostname)})?.state === "ENABLED"));
  })`), "enabled extension after reload");
  app = await browser.page(prefix + "app.html");
  await until(() => app.evaluate('!!document.querySelector(".saveBar")'), "app after extension reload");
  assert.deepEqual(await saved(app), cleaned);
  await openManager(app, until);
  await clickContaining(app, "Undo last cleanup", until);
  await until(() => textOn(app, "cards restored"), "undo on restarted browser");
  const undone = await saved(app);
  assert.deepEqual(undone, before);
  assert.equal(await app.evaluate(permission), false);
  const reopenedNative = await browser.page("chrome://bookmarks/");
  await until(() => reopenedNative.evaluate('!!chrome.bookmarks?.getTree'), "native browser tree after undo");
  // Chromium creates the virtual root at startup. Its date is not a bookmark or folder date.
  const withoutVirtualRootDate = tree => tree.map(({ dateAdded: _started, ...root }) => root);
  assert.deepEqual(withoutVirtualRootDate(await reopenedNative.evaluate("chrome.bookmarks.getTree()")), withoutVirtualRootDate(nativeBefore));
  console.log("PASS browser restart, unpacked extension reload, safe undo and unchanged complete native bookmark tree without extension permission");

  async function inspectFolderCount(page, id) {
    return context.inspect(page, ["orders"], "readonly", `async (tx, read) =>
      (await read(tx.objectStore("orders").get(${JSON.stringify("cards:" + id)}))).length`);
  }
}
