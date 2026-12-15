import { bookmarkUrl } from "./bookmarksImport";
import type { Card, Collection, Id, StaxState } from "./types";

export type ExportFormat = "html" | "markdown" | "text";
export type ExportScope = { kind: "library" } | { kind: "collection"; id: Id; descendants: boolean } |
  { kind: "cards"; ids: Id[] };

export const EXPORT_FORMATS = {
  html: { name: "Bookmark HTML", help: "Bookmarks and folders for browser bookmark managers. Excludes Stax-specific metadata.", extension: "html", mime: "text/html" },
  markdown: { name: "Markdown", help: "Readable folder headings, links, and available descriptions.", extension: "md", mime: "text/markdown" },
  text: { name: "Plain text", help: "One URL per line, in library order.", extension: "txt", mime: "text/plain" }
} as const;

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (value: string) => value.replace(/[&<>"'\r\n\t]/g, char => entities[char] ?? `&#${char.charCodeAt(0)};`);
const markdown = (value: string) => value.replace(/[\s\p{Cc}]+/gu, " ").trim()
  .replace(/[&<>]/g, char => entities[char]!)
  .replace(/[\\`*_{}\[\]()#|~]/g, "\\$&");
const markdownUrl = (value: string) => value.replace(/[<>\s\\]/gu, char => encodeURIComponent(char)).replaceAll("&", "&amp;");
const added = (time: number) => Number.isSafeInteger(time) && time >= 0 ? ` ADD_DATE="${Math.floor(time / 1000)}"` : "";

type FolderEvent = { folder: Collection; depth: number; deepPath: string } | { end: true };
type ExportEvent = FolderEvent | { card: Card };

function* orderedItems(state: StaxState, roots: Id[], descendants: boolean): Generator<ExportEvent> {
  type Frame = { id: Id; depth: number; deepPath: string } | { end: true };
  const stack: Frame[] = roots.slice().reverse().map(id => ({ id, depth: 1, deepPath: "" }));
  while (stack.length) {
    const frame = stack.pop()!;
    if ("end" in frame) {
      yield frame;
      continue;
    }
    const folder = state.collectionsById[frame.id]!;
    const deepPath = frame.depth > 6 ? `${frame.deepPath} / ${folder.title}` : folder.title;
    yield { folder, depth: frame.depth, deepPath };
    for (const id of state.cardIdsByCollectionId[folder.id] ?? []) yield { card: state.cardsById[id]! };
    stack.push({ end: true });
    const children = descendants ? state.childCollectionIdsByParentId[folder.id] ?? [] : [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ id: children[i]!, depth: frame.depth + 1, deepPath });
  }
}

export function serializeLibrary(state: StaxState, scope: ExportScope, format: ExportFormat) {
  const folder = scope.kind === "collection" ? state.collectionsById[scope.id] : undefined;
  if (scope.kind === "collection" && !Object.hasOwn(state.collectionsById, scope.id)) {
    throw new Error("This collection is no longer available for export.");
  }
  const selected = scope.kind === "cards" ? new Set(scope.ids) : undefined;
  if (selected && (!selected.size || [...selected].some(id => !Object.hasOwn(state.cardsById, id)))) {
    throw new Error("Select available cards before exporting.");
  }

  const lines: string[] = [];
  if (format === "html") lines.push("<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>", "<DL><p>");
  let cards = 0;
  let collections = 0;
  let skipped = 0;
  for (const item of orderedItems(state, folder ? [folder.id] : state.rootCollectionIds, scope.kind !== "collection" || scope.descendants)) {
    if ("card" in item) {
      const card = item.card;
      if (selected && !selected.has(card.id)) continue;
      const url = bookmarkUrl(card.url);
      if (!url) { skipped++; continue; }
      cards++;
      const title = card.title.trim() || url;
      if (format === "html") lines.push(`<DT><A HREF="${html(url)}"${added(card.createdAt)}>${html(title)}</A>`);
      else if (format === "text") lines.push(url);
      else {
        const description = markdown(card.description);
        lines.push(`- [${markdown(title)}](<${markdownUrl(url)}>)${description ? ` — ${description}` : ""}`);
      }
    } else if (!selected && "folder" in item) {
      collections++;
      if (format === "html") lines.push(`<DT><H3${added(item.folder.createdAt)}>${html(item.folder.title)}</H3>`, "<DL><p>");
      if (format === "markdown") lines.push(`${lines.length ? "\n" : ""}${"#".repeat(Math.min(6, item.depth))} ${markdown(item.deepPath)}`, "");
    } else if (!selected && format === "html") lines.push("</DL><p>");
  }
  if (format === "html") lines.push("</DL><p>");
  return { text: lines.length ? `${lines.join("\n").trimEnd()}\n` : "", cards, collections, skipped, title: folder?.title };
}

export function exportDate(date = new Date()) {
  return [date.getFullYear(), `${date.getMonth() + 1}`.padStart(2, "0"), `${date.getDate()}`.padStart(2, "0")].join("-");
}

export function exportFilename(format: ExportFormat, scope: ExportScope, title?: string, date = exportDate()) {
  const collectionSlug = title?.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-").replace(/^-+|-+$/g, "") ?? "";
  const safeTitle = Array.from(collectionSlug).slice(0, 40).join("").replace(/-+$/, "");
  const name = scope.kind === "collection" ? safeTitle || "collection" : scope.kind === "cards" ? "selected-cards" : "bookmarks";
  return `stax-${name}${format === "text" ? "-urls" : ""}-${date}.${EXPORT_FORMATS[format].extension}`;
}
