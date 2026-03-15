import { useEffect, useMemo, useState } from "react";
import { getChrome } from "@/shared/chrome";

export type TabInfo = {
  id: number;
  title: string;
  url: string;
  favIconUrl: string | null;
};

export function useTabs(query: string) {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const chromeApi = getChrome();

  useEffect(() => {
    if (!chromeApi) return;

    let cancelled = false;
    const refresh = async () => {
      const raw = await chromeApi.tabs.query({ currentWindow: true });
      const next: TabInfo[] = raw
        .filter((t) => typeof t.id === "number" && !!t.url && !t.url.startsWith("chrome://") && !t.url.startsWith("brave://"))
        .map((t) => ({
          id: t.id as number,
          title: (t.title ?? "").trim() || "Untitled tab",
          url: t.url as string,
          favIconUrl: t.favIconUrl ?? null
        }));
      if (!cancelled) setTabs(next);
    };

    refresh();

    const onChanged = () => refresh();
    chromeApi.tabs.onCreated.addListener(onChanged);
    chromeApi.tabs.onRemoved.addListener(onChanged);
    chromeApi.tabs.onUpdated.addListener(onChanged);
    chromeApi.tabs.onMoved.addListener(onChanged);
    chromeApi.tabs.onActivated.addListener(onChanged);

    return () => {
      cancelled = true;
      chromeApi.tabs.onCreated.removeListener(onChanged);
      chromeApi.tabs.onRemoved.removeListener(onChanged);
      chromeApi.tabs.onUpdated.removeListener(onChanged);
      chromeApi.tabs.onMoved.removeListener(onChanged);
      chromeApi.tabs.onActivated.removeListener(onChanged);
    };
  }, [chromeApi]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tabs;
    return tabs.filter((t) => (t.title + " " + t.url).toLowerCase().includes(q));
  }, [tabs, query]);

  return { tabs, filtered };
}

