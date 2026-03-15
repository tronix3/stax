import { create } from "zustand";
import type { StaxState } from "@/shared/types";
import { createDefaultState } from "@/shared/defaults";
import { getChrome } from "@/shared/chrome";
import type { StaxRequest, StaxResponse, StaxPush } from "@/shared/messages";

type StoreState = {
  ready: boolean;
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

  async function request(req: StaxRequest): Promise<StaxResponse> {
    const chromeApi = getChrome();
    if (!chromeApi) return { ok: false, error: "Extension APIs not available." };
    return new Promise((resolve) => {
      chromeApi.runtime.sendMessage(req, (res: StaxResponse) => {
        const msg = chromeApi.runtime.lastError?.message;
        if (msg) return resolve({ ok: false, error: msg });
        if (!res) return resolve({ ok: false, error: "No response from background." });
        resolve(res);
      });
    });
  }

  async function refresh() {
    const res = await request({ type: "stax/get_state" });
    if (res.ok && "state" in res) set({ ready: true, state: res.state, error: null });
    else set({ ready: true, error: res.ok ? "Invalid response." : res.error });
  }

  function showToast(message: string) {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = window.setTimeout(() => set({ toast: null }), 1800);
  }

  if (c) {
    c.runtime.onMessage.addListener((msg: unknown) => {
      const push = msg as StaxPush;
      if (push?.type === "stax/state_changed") {
        set({ state: push.state, ready: true, error: null });
      }
    });
  }

  return {
    ready: false,
    isExtension,
    state: createDefaultState(),
    error: null,
    toast: null,
    request,
    refresh,
    showToast
  };
});
