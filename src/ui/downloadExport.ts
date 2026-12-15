import { exportDate } from "@/shared/libraryExport";
import { MAX_RESTORE_FILE_BYTES } from "@/shared/libraryValidation";
import { exportPortable } from "@/shared/portableBackup";
import { writeLocalStorageNumber } from "./persist";

export const LAST_BACKUP_KEY = "stax:lastBackupPreparedAt";

export function startExportDownload(filename: string, file: Blob) {
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function downloadBackup(recoveryId?: string) {
  const { value, missing, collections, cards } = await exportPortable(recoveryId);
  const file = new Blob([JSON.stringify(value)], { type: "application/json;charset=utf-8" });
  const exceedsRestoreLimit = file.size > MAX_RESTORE_FILE_BYTES;
  const date = new Date();
  const filename = `stax-${recoveryId ? "recovery" : "backup"}-${exportDate(date)}.json`;
  startExportDownload(filename, file);
  if (!recoveryId && !missing && !exceedsRestoreLimit) writeLocalStorageNumber(LAST_BACKUP_KEY, date.getTime());
  return `Download requested for ${filename} (${collections.toLocaleString()} folders, ${cards.toLocaleString()} cards).` +
    (missing ? ` ${missing.toLocaleString()} referenced folder images were unavailable.` : "") +
    (exceedsRestoreLimit ? " This file exceeds Stax’s 128 MiB JSON restore limit." : "");
}
