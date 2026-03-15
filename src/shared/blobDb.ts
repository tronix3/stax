import { openDB, type DBSchema } from "idb";

type StaxBlobDbSchema = DBSchema & {
  blobs: {
    key: string;
    value: Blob;
  };
};

const DB_NAME = "stax_blobs";
const DB_VERSION = 1;

export async function blobDb() {
  return openDB<StaxBlobDbSchema>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
    }
  });
}

export async function putBlob(key: string, blob: Blob) {
  const db = await blobDb();
  await db.put("blobs", blob, key);
}

export async function getBlob(key: string): Promise<Blob | undefined> {
  const db = await blobDb();
  return db.get("blobs", key);
}

export async function deleteBlob(key: string) {
  const db = await blobDb();
  await db.delete("blobs", key);
}

