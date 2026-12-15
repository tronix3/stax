import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const importRoot = "#bookmark-import";
const entitled = 'chrome.permissions.contains({permissions:["bookmarks"]})';
const sizes = process.env.STAX_BOOKMARK_SIZES
  ? process.env.STAX_BOOKMARK_SIZES.split(",").map(Number)
  : [100, 1000, 5000, 10000, 25000, 50000];
const stamp = "13352515200000000";
const settings = (name = "Migration fixture") => ({
  selection: [], hierarchy: true, skipDuplicates: true, destination: { kind: "new", name }
});
const optionText = page => page.evaluate(`document.querySelector("${importRoot}")?.textContent`);
const nameOf = (catalog, name) => Object.values(catalog.collectionsById).find(item => item.title === name);

function forest(size, denseOnly = false) {
  const make = name => ({ name, children: [] });
  const dense = make("Dense fixture");
  const small = make("Nested fixture");
  const folders = Array.from({ length: 18 }, (_, index) => make(`Reference folder ${index}`));
  let deep = small;
  for (let depth = 0; depth < 12; depth++) {
    const child = make(`Nested level ${depth}`);
    deep.children.push(child);
    deep = child;
  }
  deep.children.push(...folders, make("Empty folder"));
  for (let index = 0; index < size; index++) {
    const number = index % 10 === 1 ? index - 1 : index;
    const url = index % 67 === 2 ? "file:///example/unsupported.html" :
      `https://example.invalid/research/articles/Finding-${number}?edition=${number % 7}#section-${number % 3}`;
    const parent = denseOnly || index < Math.ceil(size / 2) ? dense : folders[index % folders.length];
    parent.children.push({ name: `Reference ${index} – café, 日本語, notes and reading`, url });
  }
  return [dense, small];
}

export async function seedNative(profile, size) {
  let id = 3;
  const record = item => ({
    date_added: stamp, date_last_used: "0", id: String(++id), guid: crypto.randomUUID(), name: item.name,
    ...(item.children ? { type: "folder", date_modified: stamp, children: item.children.map(record) } :
      { type: "url", url: item.url })
  });
  const seed = {
    version: 1, roots: {
      bookmark_bar: { ...record({ name: "Bookmarks bar", children: forest(size) }), id: "1" },
      other: { ...record({ name: "Other bookmarks", children: [{ name: "Empty vendor folder", children: [] }] }), id: "2" },
      synced: { ...record({ name: "Mobile bookmarks", children: [] }), id: "3" }
    }
  };
  await writeFile(join(profile, "Default", "Bookmarks"), JSON.stringify(seed));
}

function bookmarkHtml(size, denseOnly = false) {
  const escape = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const produce = item => item.children ? `<DT><H3 ADD_DATE="1700000000">${escape(item.name)}</H3>\n<DL><p>\n${item.children.map(produce).join("\n")}\n</DL><p>` :
    `<DT><A HREF="${escape(item.url)}" ADD_DATE="1700000001">${escape(item.name)}</A>`;
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<DL><p>\n${forest(size,denseOnly).map(produce).join("\n")}\n</DL><p>`;
}

async function textOn(page, text) {
  return (await optionText(page))?.includes(text);
}

async function button(page, title) {
  assert.equal(await page.click("button", title), true, title);
}

async function fileInput(page, path) {
  const { root } = await page.command("DOM.getDocument", {});
  const { nodeId } = await page.command("DOM.querySelector", { nodeId: root.nodeId, selector: '[aria-label="Bookmark HTML file"]' });
  await page.command("DOM.setFileInputFiles", { nodeId, files: [path] });
}

async function ask(page, label) {
  const point = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll("#bookmark-import button")].find(button => button.textContent.trim() === ${JSON.stringify(label)});
    if (!button || button.disabled) return null;
    button.scrollIntoView({block:"center"});
    const bounds = button.getBoundingClientRect();
    return {x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
  })()`);
  assert.ok(point, label);
  await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
  await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
}

async function screenshot(page, directory, name) {
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  const image = await page.command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(join(directory, `${name}.png`), Buffer.from(image.data, "base64"));
}

async function permissionPrompt(page, browser, profile, until, nativeFiles = process.env.STAX_BOOKMARK_SCREENSHOTS ? "/tmp/stax-phase11-prompts" : undefined) {
  await page.activate();
  assert.equal(await page.evaluate(entitled), false);
  const noAccess = await page.request({ type: "stax/bookmark_native" });
  assert.match(noAccess.error, /Bookmark access is unavailable/);
  // A scripted DOM click lacks the user activation granted by the real input event below.
  assert.equal(await page.click("button", "Import from this browser"), true);
  await until(async () => /user gesture|declined/i.test(await optionText(page)), "native request denied without activation");
  assert.equal(await page.evaluate(entitled), false);
  const helper = process.env.STAX_PROMPT_HELPER;
  const steps = helper ? ["deny", "grant"] : ["grant"];
  for (const step of steps) {
    await ask(page, "Import from this browser");
    if (nativeFiles) {
      await writeFile(join(nativeFiles, "active.txt"), JSON.stringify({ action: step, profile, targetId: page.targetId }));
    }
    if (helper) {
      await delay(450);
      execFileSync(helper, [step], { stdio: "inherit" });
    }
    try {
      await until(async () => await page.evaluate(entitled) ||
        (step === "deny" && await textOn(page, "Bookmark access was declined")),
        `native bookmark permission ${step}`, 60_000);
    } catch (error) {
      throw new Error(`${error.message}. ${await optionText(page)}`);
    }
    if (step === "deny") {
      if (await page.evaluate(entitled)) {
        console.log("The permission dialog granted access on the first test response; native Cancel was not exercised.");
        break;
      }
      console.log("PASS native permission dialog denial leaves access off");
    }
  }
  await until(() => textOn(page, "folders found"), "native preview after grant");
  console.log("PASS permission absent on install, browser denies unactivated request, trusted click grants optional access");
}

async function transactionState(page, inspect) {
  return inspect(page, ["collections", "cards", "meta"], "readonly", `async (tx, read) => {
    const [folders, cards, meta] = await Promise.all([read(tx.objectStore("collections").getAll()),
      read(tx.objectStore("cards").count()), read(tx.objectStore("meta").get("catalog"))]);
    return {folders, cards, revision:meta.revision};
  }`);
}

async function htmlSmoke(context) {
  const { browser, app, prefix, profile, until, inspect, saved } = context;
  const page = await browser.page(prefix + "options.html#bookmark-import", true);
  await until(() => textOn(page, "Import an HTML file"), "HTML import entry point");
  const original = await saved(app);
  assert.equal(await page.evaluate(entitled), false);
  const fixture = join(profile, "fixture.html");
  await writeFile(fixture, bookmarkHtml(40));
  const screenshots = process.env.STAX_BOOKMARK_SCREENSHOTS;
  await screenshot(page, screenshots, "bookmark-import-source");
  await fileInput(page, fixture);
  await until(() => textOn(page, "Exact matches in Stax"), "read-only duplicate preview");
  assert.deepEqual(await saved(app), original);
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "reviewed import");
  await screenshot(page, screenshots, "bookmark-import-review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "Import complete"), "committed HTML import");
  await until(() => app.evaluate('document.body.textContent.includes("Imported bookmarks")'), "live dashboard update");
  const imported = await transactionState(page, inspect);
  assert.ok(imported.cards > 20);
  await screenshot(page, screenshots, "bookmark-import-complete");
  await fileInput(page, fixture);
  await until(() => textOn(page, "Exact matches in Stax"), "repeat preview");
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "repeat review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "nothing new"), "deduplicated repeat");
  assert.deepEqual(await transactionState(page, inspect), imported);
  const root = original.rootCollectionIds[0];
  assert.equal((await app.request({ type: "stax/update_collection", id: root, patch: { title: "Keep this change" } })).ok, true);
  await button(page, "Undo last bookmark import");
  await until(() => textOn(page, "Bookmark import undone"), "undo");
  const after = await saved(app);
  assert.equal(after.collectionsById[root].title, "Keep this change");
  assert.deepEqual(after.cardsById, original.cardsById);
  assert.equal(await page.evaluate(entitled), false);
  console.log("PASS HTML without permission, preview without library writes, cross-surface commit, repeat and safe undo");
  return page;
}

async function chromiumHtmlSmoke({ browser, app, prefix, profile, until, inspect, saved }) {
  const page = await browser.page(prefix + "options.html#bookmark-import", true);
  await until(() => textOn(page, "Import an HTML file"), "Chromium HTML import entry point");
  assert.equal(await page.evaluate(entitled), false);
  const before = await transactionState(page, inspect);
  const url = "https://example.invalid/report?q=&copy;&amp;field=1#section";
  const icon = "A".repeat(8192);
  const bookmark = `<DT><A HREF="${url}" ADD_DATE="1700000001" ICON="data:image/png;base64,${icon}">Café &amp; notes</A>\n`;
  const html = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    '<DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Favorites bar</H3><DL><p>',
    bookmark.repeat(4096),
    "</DL><p></DL><p>"
  ].join("\n");
  const bytes = Buffer.byteLength(html);
  assert.ok(bytes > 32 * 1024 * 1024 && bytes < 64 * 1024 * 1024);
  const file = join(profile, "chromium-bookmarks.html");
  await writeFile(file, html);
  await fileInput(page, file);
  await until(() => textOn(page, "Exact matches in Stax"), "large Chromium HTML preview");
  assert.deepEqual(await transactionState(page, inspect), before);
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "large Chromium HTML review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "Import complete"), "large Chromium HTML commit");
  const state = await saved(app);
  assert.equal(Object.keys(state.cardsById).length, before.cards + 1);
  const folder = nameOf(state, "Favorites bar");
  assert.ok(folder);
  const [id] = state.cardIdsByCollectionId[folder.id];
  const card = state.cardsById[id];
  assert.equal(card.title, "Café & notes");
  assert.equal(card.url, url);
  assert.equal(card.createdAt, 1700000001000);
  assert.equal(card.iconUrl, null);
  assert.equal(await page.evaluate(entitled), false);
  console.log(`PASS Chromium HTML file picker, ${bytes} bytes, exact URL, deduplication, ignored icons and no bookmark permission`);
}

async function nativeSmoke(context) {
  const { browser, app, prefix, profile, until, saved, inspect } = context;
  const page = await browser.page(prefix + "options.html#bookmark-import", true);
  await until(() => textOn(page, "Import from this browser"), "native import entry");
  await permissionPrompt(page, browser, profile, until, process.env.STAX_PROMPT_DIR);
  const nativeBefore = await page.evaluate("chrome.bookmarks.getTree()");
  const existing = (await saved(app)).rootCollectionIds[0];
  const savedBefore = await app.request({ type: "stax/create_card", collectionId: existing,
    url: "https://example.invalid/research/articles/Finding-0?edition=0#section-0", title: "Existing Stax metadata" });
  assert.equal(savedBefore.ok, true, savedBefore.error);
  const before = await saved(app);
  const screenshots = process.env.STAX_BOOKMARK_SCREENSHOTS;
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "native review");
  assert.deepEqual(await saved(app), before);
  await screenshot(page, screenshots, "bookmark-native-review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "Import complete"), "native commit");
  const after = await saved(app);
  assert.ok(nameOf(after, "Browser bookmarks"));
  assert.ok(nameOf(after, "Empty vendor folder"));
  assert.deepEqual(await page.evaluate("chrome.bookmarks.getTree()"), nativeBefore);
  await ask(page, "Import from this browser");
  await until(() => textOn(page, "Exact matches in Stax"), "native repeat preview");
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "native repeat review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "nothing new"), "native repeat");
  assert.deepEqual(await saved(app), after);
  await button(page, "Undo last bookmark import");
  await until(() => textOn(page, "Bookmark import undone"), "native undo");
  assert.deepEqual(await page.evaluate("chrome.bookmarks.getTree()"), nativeBefore);
  assert.deepEqual((await saved(app)).cardsById, before.cardsById);

  await ask(page, "Import from this browser");
  await until(() => textOn(page, "Exact matches in Stax"), "selective preview");
  assert.equal(await page.evaluate(`(() => {
    const browse = [...document.querySelectorAll('#bookmark-import button[aria-label^="Browse "]')]
      .find(button => button.parentElement.textContent.includes("Bookmarks bar"));
    if (!browse) return false;
    browse.click();
    return true;
  })()`), true);
  await page.evaluate(`document.querySelector('[aria-label="Select all bookmarks"]').click()`);
  await until(() => page.evaluate(`!document.querySelector('[aria-label="Select all bookmarks"]').checked`), "unchecked source");
  await page.evaluate(`document.querySelector('[aria-label="Select folder Dense fixture"]').click()`);
  await page.evaluate(`(() => {
    const select = document.querySelector("#bookmark-import select");
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify("id:" + existing)});
    select.dispatchEvent(new Event("change", {bubbles:true}));
  })()`);
  await button(page, "Review import");
  await until(() => textOn(page, "to create"), "selective review");
  await button(page, "Import bookmarks");
  await until(() => textOn(page, "Import complete"), "selective import committed");
  const partial = await saved(app);
  assert.ok(nameOf(partial, "Dense fixture"));
  assert.equal(nameOf(partial, "Nested fixture"), undefined);
  const placed = nameOf(partial, "Dense fixture");
  assert.equal(partial.collectionsById[placed.parentId].parentId, existing);
  const existingId = Object.keys(before.cardsById)[0];
  assert.deepEqual(partial.cardsById[existingId], before.cardsById[existingId]);
  assert.deepEqual(await page.evaluate("chrome.bookmarks.getTree()"), nativeBefore);
  await button(page, "Disconnect browser bookmarks");
  await until(async () => !await page.evaluate(entitled), "native permission revoked");
  assert.match((await page.request({ type: "stax/bookmark_native" })).error, /access is unavailable/);
  const catalog = await transactionState(page, inspect);
  console.log("PASS native full/selective and repeat import, undo, revocation, and unchanged complete native tree");
  return catalog;
}

export async function runBookmarkBrowser(context, mode) {
  const { browser, app, prefix, profile, until, inspect, saved, restart, seedCatalog } = context;
  if (mode === "html") return htmlSmoke(context);
  if (mode === "html-chromium") return chromiumHtmlSmoke(context);
  if (mode === "native") {
    const htmlPage = await htmlSmoke(context);
    await htmlPage.close();
    return nativeSmoke(context);
  }
  if (mode === "dense") {
    const options = await browser.page(prefix + "options.html#bookmark-import", true);
    await until(() => textOn(options, "Import an HTML file"), "dense fixture import");
    const file = join(profile, "dense.html");
    await writeFile(file, bookmarkHtml(5000, true));
    await fileInput(options, file);
    await until(() => textOn(options, "Exact matches in Stax"), "dense preview");
    await button(options, "Review import");
    await until(() => textOn(options, "to create"), "dense review");
    await button(options, "Import bookmarks");
    await until(() => textOn(options, "Import complete"), "dense import");
    const catalog = await transactionState(options, inspect);
    const dense = catalog.folders.find(folder => folder.title === "Dense fixture");
    const start = performance.now();
    assert.equal((await app.request({ type: "stax/set_selected_collection", id: dense.id, compact: true })).ok, true);
    await until(() => app.evaluate('document.querySelectorAll(".card").length > 0'), "dense collection first paint", 60_000);
    const render = await app.evaluate('({ cards:document.querySelectorAll(".card").length, elements:document.querySelectorAll("*").length })');
    console.log("Dense-folder rendering", { imported: catalog.cards, ms: Math.round(performance.now() - start), ...render });
    return;
  }

  const native = mode === "native-bench";
  let live = browser;
  let workspace = app;
  await seedCatalog(10000);
  if (native) {
    const grant = await live.page(prefix + "options.html#bookmark-import", true);
    await until(() => textOn(grant, "Import from this browser"), "native benchmark setup");
    await permissionPrompt(grant, live, profile, until, process.env.STAX_PROMPT_DIR);
  }
  for (const size of sizes) {
    if (native) {
      live = await restart(live, () => seedNative(profile, size));
      workspace = await live.page(prefix + "app.html");
    }
    const page = await live.page(prefix + "options.html#bookmark-import", true);
    await until(() => textOn(page, "Import an HTML file"), "benchmark options");
    const metrics = { source: native ? "native" : "html", size };
    let started = performance.now();
    let source;
    if (native) {
      assert.equal(await page.evaluate(entitled), true);
      const loaded = await page.request({ type: "stax/bookmark_native" });
      assert.equal(loaded.ok, true, loaded.error);
      source = loaded.value;
    } else {
      const file = join(profile, "bench.html");
      await writeFile(file, bookmarkHtml(size));
      // The browser reads the actual file into a Blob. The catalog uses the same staged-file protocol as the visible workflow.
      await page.evaluate(`(() => {
        const file = document.createElement("input");
        file.type = "file";
        file.id = "benchmark-bookmarks";
        document.body.append(file);
      })()`);
      const { root } = await page.command("DOM.getDocument", {});
      const { nodeId } = await page.command("DOM.querySelector", { nodeId: root.nodeId, selector: "#benchmark-bookmarks" });
      await page.command("DOM.setFileInputFiles", { nodeId, files: [file] });
      started = performance.now();
      const staged = await page.evaluate(`(async () => {
        const input = document.getElementById("benchmark-bookmarks");
        const file = input.files[0], id = crypto.randomUUID();
        const db = await new Promise((resolve,reject) => {
          const open = indexedDB.open("stax_blobs");
          open.onsuccess=()=>resolve(open.result); open.onerror=()=>reject(open.error);
        });
        try {
          await new Promise((resolve,reject) => {
            const tx=db.transaction("upload","readwrite");
            tx.objectStore("upload").put({id,file},"file");
            tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error);
          });
        } finally { db.close(); input.remove(); }
        return id;
      })()`);
      const loaded = await page.request({ type: "stax/bookmark_html", id: staged });
      assert.equal(loaded.ok, true, loaded.error);
      source = loaded.value;
    }
    metrics.parseMs = Math.round(performance.now() - started);
    assert.equal(source.bookmarks, size);
    const name = `Benchmark ${native ? "native" : "HTML"} ${size}`;
    started = performance.now();
    const review = await page.request({ type: "stax/bookmark_preview", token: source.token, options: settings(name) });
    assert.equal(review.ok, true, review.error);
    metrics.previewMs = Math.round(performance.now() - started);
    metrics.planDuplicateMs = review.value.duplicateMs;
    started = performance.now();
    const applied = await page.request({ type: "stax/bookmark_commit", id: review.value.id });
    assert.equal(applied.ok, true, applied.error);
    metrics.commitMs = Math.round(performance.now() - started);
    metrics.imported = applied.value.result.counts.eligible;
    await until(() => workspace.evaluate(`document.body.textContent.includes(${JSON.stringify(name)})`), "benchmark surface refresh", 30_000);
    metrics.commitAndSyncMs = Math.round(performance.now() - started);
    const onDisk = await transactionState(page, inspect);
    const wrapper = onDisk.folders.find(item => item.title === name);
    const dense = onDisk.folders.find(item => item.parentId && item.title === "Dense fixture" &&
      onDisk.folders.some(parent => parent.id === item.parentId && (parent.id === wrapper.id || parent.parentId === wrapper.id)));
    assert.ok(dense);
    started = performance.now();
    assert.equal((await workspace.request({ type: "stax/set_selected_collection", id: dense.id, compact: true })).ok, true);
    await until(() => workspace.evaluate('document.querySelectorAll(".card").length > 0'), "dense render", 60_000);
    metrics.renderMs = Math.round(performance.now() - started);
    metrics.rendered = await workspace.evaluate('document.querySelectorAll(".card").length');

    const after = await transactionState(page, inspect);
    assert.equal(after.cards, 10000 + metrics.imported);
    started = performance.now();
    live = await restart(live);
    workspace = await live.page(prefix + "app.html");
    const recovered = await live.page(prefix + "options.html#bookmark-import");
    await until(() => textOn(recovered, "Import an HTML file"), "benchmark restart", 30_000);
    assert.equal((await transactionState(recovered, inspect)).cards, after.cards);
    metrics.restartMs = Math.round(performance.now() - started);
    started = performance.now();
    const undone = await recovered.request({ type: "stax/bookmark_undo", id: review.value.id });
    assert.equal(undone.ok, true, undone.error);
    metrics.undoMs = Math.round(performance.now() - started);
    assert.equal((await transactionState(recovered, inspect)).cards, after.cards - metrics.imported);
    console.log("Bookmark benchmark", JSON.stringify(metrics));
    await recovered.close();
  }
}
