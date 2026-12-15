import { create } from "zustand";
import type { StaxState } from "@/shared/types";
import { createDefaultState } from "@/shared/defaults";
import { getChrome } from "@/shared/chrome";
import type { StaxRequest, StaxResponse } from "@/shared/messages";
import { readCatalog } from "@/shared/catalogDb";
import { applyCatalogChanges, type CatalogNotice } from "@/shared/catalogChanges";

type StoreState = {
  ready: boolean;
  cardCount: number;
  isExtension: boolean;
  state: StaxState;
  error: string | null;
  toast: string | null;
  request: <T extends StaxRequest>(req: T) => Promise<StaxResponse>;
  refresh: () => Promise<void>;
  showToast: (message: string) => void;
};

export const useStaxStore = create<StoreState>((set, get) => {
  const c = getChrome();
  const isExtension = !!c;
  let toastTimer: number | null = null;
  let revision = 0;
  let latestNotice = 0;
  let refreshing: Promise<void> | undefined;
  const includeCards = typeof window !== "undefined" && /(?:app|panel)\.html$/.test(window.location.pathname);

  async function request(req: StaxRequest): Promise<StaxResponse> {
    const chromeApi = getChrome();
    if (!chromeApi) return { ok: false, error: "Extension APIs not available." };
    const message = req.type === "stax/create_collection" && !req.newId
      ? { ...req, newId: crypto.randomUUID() }
      : req;
    let response: StaxResponse;
    try {
      response = await chromeApi.runtime.sendMessage({ ...message, compact: true }) ?? { ok: false, error: "No response from background." };
    } catch (error) {
      response = { ok: false, error: error instanceof Error ? error.message : "Stax could not contact the background worker." };
    }
    if (!response.ok && ["stax/create_collection", "stax/update_collection", "stax/move_collection",
      "stax/delete_collection", "stax/update_card", "stax/move_card", "stax/delete_card",
      "stax/update_settings", "stax/set_selected_collection"].includes(req.type)) {
      showToast(response.error);
    }
    return response;
  }

  function refresh(): Promise<void> {
    if (!isExtension) return Promise.resolve();
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const response = await request({ type: "stax/get_revision" });
        if (!response.ok || !("value" in response)) throw new Error(response.ok ? "Library unavailable." : response.error);
        if (get().ready && !get().error && revision === response.value && revision >= latestNotice) return;
        for (;;) {
          const catalog = await readCatalog(includeCards);
          if (!catalog) throw new Error("Library unavailable.");
          if (catalog.revision < latestNotice) continue;
          revision = catalog.revision;
          set({ ready: true, state: catalog.state, cardCount: catalog.count, error: null });
          return;
        }
      } catch (error) {
        set({ ready: true, error: error instanceof Error ? error.message : "Could not load the library." });
      }
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function showToast(message: string) {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = window.setTimeout(() => set({ toast: null }), 1800);
  }

  if (c) {
    c.runtime.onMessage.addListener((message: CatalogNotice, sender) => {
      if (sender.id !== c.runtime.id || message?.type !== "stax/catalog_committed" || message.revision <= revision) return;
      latestNotice = Math.max(latestNotice, message.revision);
      if (!refreshing && get().ready && !get().error && message.changes && message.revision === revision + 1) {
        revision = message.revision;
        set(({ state }) => ({ state: applyCatalogChanges(state, message.changes!, includeCards), cardCount: message.count }));
      } else {
        void refresh();
      }
    });
    window.addEventListener("focus", () => { void refresh(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  }

  return {
    ready: false,
    cardCount: 0,
    isExtension,
    state: createDefaultState(),
    error: null,
    toast: null,
    request,
    refresh,
    showToast
  };
});
