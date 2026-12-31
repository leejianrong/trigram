/** The "show AI content" choice (ADR-0013 section 4). Per device, in localStorage; sent to the API as `agents=hide`. Not per account: there is no preference column yet, so a signed-in viewer keeps the choice of the device they are on. */
export const AI_KEY = "trigram.ai";
export type AiPref = "show" | "hide";
type Store = Pick<Storage, "getItem" | "setItem">;
const local = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } }; // blocked storage: the default applies

/** Anything stored other than "hide" means show, so a bad value can never hide content by accident. */
export const getAiPref = (store: Store | null = local()): AiPref => {
  try { return store?.getItem(AI_KEY) === "hide" ? "hide" : "show"; } catch { return "show"; }
};

/** Saves the choice and tells the page (`trigram:ai`), so the feed can reload its API part without a page reload. */
export function setAiPref(pref: AiPref, store: Store | null = local()): void {
  try { store?.setItem(AI_KEY, pref); } catch { /* private mode: the choice lasts until reload */ }
  globalThis.dispatchEvent?.(new CustomEvent("trigram:ai", { detail: pref }));
}

/** `path` with `agents=hide` added when the viewer hides AI content; unchanged when they show it. */
export const withAi = (path: string, pref: AiPref = getAiPref()): string => (pref === "hide" ? `${path}${path.includes("?") ? "&" : "?"}agents=hide` : path);
