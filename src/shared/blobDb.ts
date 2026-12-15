import { catalogDb } from "./catalogDb";

export async function putBlob(key: string, blob: Blob) {
  const db = await catalogDb();
  await db.put("blobs", blob, key);
}

export async function getBlob(key: string): Promise<Blob | undefined> {
  const db = await catalogDb();
  return db.get("blobs", key);
}

export async function deleteBlob(key: string) {
  const db = await catalogDb();
  await db.delete("blobs", key);
}
