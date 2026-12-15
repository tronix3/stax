import type { Id } from "./types";

export const BOOKMARK_FILE_LIMIT = 64 * 1024 * 1024;
export const BOOKMARK_FILE_ERROR = "Choose a bookmark HTML file up to 64 MiB.";
export const BOOKMARK_LIMIT = 100_000;
const FOLDER_LIMIT = 10_000;
const DEPTH_LIMIT = 64;
const TITLE_LIMIT = 4096;
const URL_LIMIT = 16384;

type Item = { id: string; title: string; date?: number };
export type ImportBookmark = Item & { url: string | null; unsupported?: "managed" | "url" | "malformed" };
export type ImportFolder = Item & { folderKey: string; children: ImportNode[]; managed?: boolean };
export type ImportNode = ImportBookmark | ImportFolder;
export type BookmarkSource = { kind: "native" | "html"; key: string; nodes: ImportNode[] };

export type ImportDestination = { kind: "new"; name: string } | { kind: "existing"; id: Id } | { kind: "root" };
export type ImportOptions = { selection: Array<[string, boolean]>; hierarchy: boolean; skipDuplicates: boolean; destination: ImportDestination };
export type ImportCounts = { bookmarks: number; folders: number; eligible: number; sourceDuplicates: number;
  existingMatches: number; skippedDuplicates: number; unsupported: number; managed: number; createdFolders: number };
export type PreviewFolder = { id: string; title: string; children: PreviewFolder[]; direct: number; managed?: boolean };
export type SourceView = { token: string; kind: BookmarkSource["kind"]; folders: PreviewFolder[]; loose: number; bookmarks: number; folderCount: number };
export type ImportPreview = { id: string; counts: ImportCounts; destination: string; duplicateMs: number };
export type ImportResult = { id: string; counts: ImportCounts; collectionId: Id | null; undoUntil: number | null; undone?: boolean };
export type ImportReceipt = ImportResult & { cards: Id[]; folders: Id[]; signature: string; provenance: Array<[string, Id]> };
export type ImportDraft = { token: string; expiresAt: number; source: BookmarkSource; options?: ImportOptions; preview?: ImportPreview; revision?: number; selectionScope?: string };
export type ImportRecord = ImportReceipt | ImportDraft | { collectionId: Id };

export function isFolder(item: ImportNode): item is ImportFolder {
  return "children" in item;
}

export async function bookmarkDigest(value: string) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function bookmarkUrl(value: string): string | null {
  const url = value.trim();
  if (!url || url.length > URL_LIMIT || /[\u0000-\u001f\u007f]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    return /^https?:\/\//i.test(url) && !parsed.username && !parsed.password ? url : null;
  } catch {
    return null;
  }
}

function dateAdded(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 ? value : undefined;
}

function limits() {
  let cards = 0;
  let folders = 0;
  let id = 0;
  return (folder: boolean, depth: number) => {
    if (depth > DEPTH_LIMIT) throw new Error(`Bookmark folders exceed the supported depth of ${DEPTH_LIMIT}.`);
    if (folder ? ++folders > FOLDER_LIMIT : ++cards > BOOKMARK_LIMIT) {
      throw new Error(`The source exceeds ${BOOKMARK_LIMIT.toLocaleString()} bookmarks or ${FOLDER_LIMIT.toLocaleString()} folders.`);
    }
    return `item-${++id}`;
  };
}

type NativeNode = { id: string; title: string; parentId?: string; url?: string; dateAdded?: number;
  unmodifiable?: string; folderType?: string; children?: NativeNode[] };

export function readNativeTree(nodes: NativeNode[]): BookmarkSource {
  const next = limits();
  const sourceIds = new Set<string>();
  const convert = (node: NativeNode, depth: number, inheritedManaged: boolean): ImportNode => {
    if (typeof node.id !== "string" || sourceIds.has(node.id)) throw new Error("The browser returned an invalid bookmark tree.");
    sourceIds.add(node.id);
    const managed = inheritedManaged || node.unmodifiable === "managed" || node.folderType === "managed";
    const isDirectory = typeof node.url !== "string";
    const id = next(isDirectory, depth);
    const date = dateAdded(node.dateAdded);
    const title = (node.title ?? "").slice(0, TITLE_LIMIT);
    if (isDirectory) {
      return { id, title: title || "Untitled folder", date, folderKey: node.id, managed,
        children: (node.children ?? []).map(child => convert(child, depth + 1, managed)) };
    }
    const url = managed ? null : bookmarkUrl(node.url!);
    return { id, title: title || "Untitled bookmark", date, url, unsupported: managed ? "managed" : url ? undefined : "url" };
  };
  const root = nodes.length === 1 ? nodes[0] : undefined;
  const isVirtualRoot = root && root.parentId === undefined && !root.folderType && !root.unmodifiable && root.url === undefined;
  return { kind: "native", key: "browser", nodes: (isVirtualRoot ? root.children ?? [] : nodes)
    .map(item => convert(item, 1, false)) };
}

const entities: Record<string, string> = {
  amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: "\u00a0", copy: "©", reg: "®",
  eacute: "é", Eacute: "É", aacute: "á", agrave: "à", uuml: "ü", ouml: "ö", ntilde: "ñ",
  ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”"
};

function decodeEntities(value: string) {
  return value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*);/gi, (match, token: string) => {
    if (token[0] !== "#") return Object.hasOwn(entities, token) ? entities[token]! :
      /^(AMP|QUOT|LT|GT)$/.test(token) ? entities[token.toLowerCase()]! : match;
    const hex = token[1]?.toLowerCase() === "x";
    const code = Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });
}

function htmlAttributes(tag: string, chromium: boolean) {
  const attributes: Record<string, string> = Object.create(null);
  const attribute = /([^\s=/<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of tag.matchAll(attribute)) {
    const name = match[1]!.toLowerCase();
    if ((name !== "href" && name !== "add_date") || Object.hasOwn(attributes, name)) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    // The Chromium writer escapes only quotes in URLs. Other ampersand sequences are literal.
    attributes[name] = name === "href" && chromium ? value.replaceAll("&quot;", '"') : decodeEntities(value);
  }
  return attributes;
}

// This tokenizer reads text and attributes only. It never builds a DOM or loads HTML resources.
export async function readBookmarkHtml(file: Blob): Promise<BookmarkSource> {
  if (!file.size || file.size > BOOKMARK_FILE_LIMIT) throw new Error(BOOKMARK_FILE_ERROR);
  const bytes = await file.arrayBuffer();
  const prefix = new Uint8Array(bytes, 0, Math.min(2048, bytes.byteLength));
  const sniff = new TextDecoder().decode(prefix);
  const charset = prefix[0] === 0xff && prefix[1] === 0xfe ? "utf-16le"
    : prefix[0] === 0xfe && prefix[1] === 0xff ? "utf-16be"
    : prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf ? "utf-8"
    : /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(sniff)?.[1] ?? "utf-8";
  let html: string;
  try { html = new TextDecoder(charset).decode(bytes); }
  catch { throw new Error("This bookmark file uses an unsupported character encoding."); }
  const header = html.slice(0, 2048);
  const netscape = /^\s*<!DOCTYPE NETSCAPE-Bookmark-file-1\s*>/i.test(header);
  const chromium = netscape && /<!--\s*This is an automatically generated file\.\s*It will be read and overwritten\.\s*DO NOT EDIT!\s*-->/.test(header);
  const next = limits();
  const nodes: ImportNode[] = [];
  const frames: ImportNode[][] = [];
  let active = nodes;
  let folder: ImportFolder | undefined;
  let label: { tag: string; value: string; href?: string; date?: number } | undefined;
  let ignored: string | undefined;
  let sawList = false;
  let description = false;
  const finishLabel = () => {
    if (!label) return;
    const decoded = decodeEntities(label.value);
    const title = (chromium ? decoded : decoded.trim()).slice(0, TITLE_LIMIT);
    if (label.tag === "h3") {
      const id = next(true, frames.length + 1);
      folder = { id, folderKey: id, title: title || "Untitled folder", date: label.date, children: [] };
      active.push(folder);
    } else {
      const url = bookmarkUrl(label.href ?? "");
      active.push({ id: next(false, frames.length + 1), title: title || "Untitled bookmark", date: label.date, url,
        unsupported: url ? undefined : label.href === undefined ? "malformed" : "url" });
      folder = undefined;
    }
    label = undefined;
  };

  const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z!](?:"[^"]*"|'[^']*'|[^'"<>])*>|[^<]+|</gi;
  for (const part of html.matchAll(tokens)) {
    const token = part[0];
    if (token.startsWith("<!--")) continue;
    const parsed = /^<(\/?)([a-z][\w:-]*)/i.exec(token);
    const name = parsed?.[2]?.toLowerCase();
    const closing = parsed?.[1] === "/";
    if (ignored) {
      if (closing && name === ignored) ignored = undefined;
      continue;
    }
    if (!closing && name && ["script", "style", "iframe", "object", "template"].includes(name)) {
      ignored = name;
      continue;
    }
    if (!name) {
      if (label && !token.startsWith("<!")) label.value = (label.value + token).slice(0, TITLE_LIMIT * 8);
      continue;
    }
    if (name === "dd") {
      finishLabel();
      description = !closing;
      continue;
    }
    if (name === "dt" || name === "dl") description = false;
    if (description) continue;
    if (closing && label?.tag === name) finishLabel();
    if (!closing && ["dt", "dl", "a", "h3"].includes(name)) finishLabel();
    if (name === "dl") {
      if (!closing) {
        sawList = true;
        frames.push(active);
        if (frames.length > DEPTH_LIMIT) throw new Error(`Bookmark folders exceed the supported depth of ${DEPTH_LIMIT}.`);
        if (folder) active = folder.children;
        folder = undefined;
      } else {
        finishLabel();
        const parent = frames.pop();
        if (!parent) throw new Error("The bookmark HTML file has an unmatched closing list. Export it again.");
        active = parent;
        folder = undefined;
      }
    } else if (!closing && (name === "a" || name === "h3") && frames.length) {
      const attrs = htmlAttributes(token, chromium);
      const date = attrs.add_date && /^\d+$/.test(attrs.add_date) ? dateAdded(Number(attrs.add_date) * 1000) : undefined;
      label = { tag: name, value: "", href: attrs.href, date };
    }
  }
  finishLabel();
  if (!sawList || (!netscape && !nodes.length)) throw new Error("This is not a supported browser bookmark HTML export.");
  if (ignored || frames.length) throw new Error("The bookmark HTML file ended before all lists or tags closed. Export it again.");
  return { kind: "html", key: await bookmarkDigest(html), nodes };
}

export function sourceView(source: BookmarkSource, token: string): SourceView {
  let bookmarks = 0;
  let folderCount = 0;
  const view = (nodes: ImportNode[]): PreviewFolder[] => nodes.flatMap(node => {
    if (!isFolder(node)) { bookmarks++; return []; }
    folderCount++;
    return [{ id: node.id, title: node.title, children: view(node.children), managed: node.managed,
      direct: node.children.filter(item => !isFolder(item)).length }];
  });
  const folders = view(source.nodes);
  return { token, kind: source.kind, folders, loose: source.nodes.filter(item => !isFolder(item)).length, bookmarks, folderCount };
}
