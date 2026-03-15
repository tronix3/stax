import { useEffect, useState } from "react";
import { getBlob } from "@/shared/blobDb";

export function useBlobUrl(blobKey: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let revoked = false;
    let objectUrl: string | null = null;
    setUrl(null);
    if (!blobKey) return;

    (async () => {
      const blob = await getBlob(blobKey);
      if (!blob) return;
      objectUrl = URL.createObjectURL(blob);
      if (!revoked) setUrl(objectUrl);
    })();

    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [blobKey]);

  return url;
}

