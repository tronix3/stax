import { catalogDb, CATALOG_STORES, readCatalogTransaction, readRecoveryTransaction } from "./catalogDb";
import { invalid, MAX_RESTORE_FILE_BYTES, parseBackupJson, record, string, validateLibrary } from "./libraryValidation";
import type { StaxState } from "./types";

const FORMAT = "stax-backup";
const CHUNK = 3 * 8192;

function iconKeys(state: StaxState) {
  return new Set(Object.values(state.collectionsById)
    .filter(collection => collection.iconType === "image" && collection.iconValue)
    .map(collection => collection.iconValue!));
}

export async function exportPortable(recoveryId?: string) {
  const db = await catalogDb();
  const tx = db.transaction(recoveryId ? ["recovery", "blobs"] as const : [...CATALOG_STORES, "blobs"] as const, "readonly");
  const source = recoveryId ? await readRecoveryTransaction(tx.objectStore("recovery"), recoveryId) : await readCatalogTransaction(tx);
  if (!source) throw new Error("The requested Stax library or recovery copy is no longer available.");
  // Capture immutable blobs before ending the same read transaction as the library.
  const blobs = await Promise.all(Array.from(iconKeys(source.state), async key =>
    [key, await tx.objectStore("blobs").get(key)] as const));
  await tx.done;
  validateLibrary(source.state);
  const images: Array<{ key: string; type: string; base64: string }> = [];
  let missing = 0;
  for (const [key, blob] of blobs) {
    if (!blob) {
      missing++;
      continue;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks = [];
    for (let start = 0; start < bytes.length; start += CHUNK) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(start, start + CHUNK))));
    }
    images.push({ key, type: blob.type, base64: chunks.join("") });
  }
  const value = images.length
    ? { format: FORMAT, version: 1, library: source.state, images }
    : source.state;
  return { value, missing, collections: Object.keys(source.state.collectionsById).length, cards: Object.keys(source.state.cardsById).length };
}

export function parsePortable(text: unknown) {
  const input = parseBackupJson(text);
  const file = record(input, "Backup");
  if (!Object.hasOwn(file, "format")) {
    validateLibrary(input);
    return { state: input, assets: new Map<string, Blob>() };
  }

  record(file, "Backup", ["format", "version", "library", "images"]);
  if (file.format !== FORMAT || file.version !== 1) invalid("Backup", "unsupported portable backup format.");
  const state = file.library;
  validateLibrary(state);
  const keys = iconKeys(state);
  if (!Array.isArray(file.images) || file.images.length > keys.size) invalid("Images", "invalid folder image list.");
  const remap = new Map<string, string>();
  const assets = new Map<string, Blob>();
  for (const value of file.images) {
    const image = record(value, "Folder image", ["key", "type", "base64"]);
    const key = string(image.key, "Folder image key", 1024);
    if (!keys.has(key) || remap.has(key)) invalid("Folder image", "unexpected or duplicate image reference.");
    const type = string(image.type, "Folder image type", 128);
    if (type && type !== "application/octet-stream" && !/^image\/[a-z0-9.+-]+$/i.test(type)) invalid("Folder image", "unsupported media type.");
    if (typeof image.base64 !== "string") invalid("Folder image", "image data must be base64 text.");
    let binary: string;
    try { binary = atob(image.base64); }
    catch { invalid("Folder image", "invalid base64 image data."); }
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const newKey = `colicon:restore:${crypto.randomUUID()}`;
    remap.set(key, newKey);
    assets.set(newKey, new Blob([bytes], { type }));
  }
  for (const folder of Object.values(state.collectionsById)) {
    if (folder.iconType === "image" && folder.iconValue) folder.iconValue = remap.get(folder.iconValue) ?? folder.iconValue;
  }
  return { state, assets };
}

export async function stageRestoreFile(file: Blob) {
  if (file.size > MAX_RESTORE_FILE_BYTES) throw new Error("The JSON file is too large for local restoration.");
  const id = crypto.randomUUID();
  const db = await catalogDb();
  await db.put("upload", { id, file }, "file");
  return id;
}

export async function takeStagedFile(id: string) {
  const db = await catalogDb();
  const tx = db.transaction("upload", "readwrite");
  const entry = await tx.store.get("file");
  if (!entry || entry.id !== id) {
    await tx.done;
    throw new Error("The restore file changed. Select it again.");
  }
  await tx.store.delete("file");
  await tx.done;
  if (entry.file.size > MAX_RESTORE_FILE_BYTES) throw new Error("The JSON file is too large for local restoration.");
  return entry.file;
}

export async function takeRestoreFile(id: string) {
  return (await takeStagedFile(id)).text();
}
