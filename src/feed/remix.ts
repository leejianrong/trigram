import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";
import type { FeedItem } from "./manifest";

/** Remix (TRI-63), lazy chunk: start a fork from the More sheet, and the chain sheet. Pure helpers first so they are unit-tested without a DOM. */
interface Owner { id: string; handle: string; display_name: string; kind: string }
export type ChainEntry = { id: string; removed: true } | { id: string; title: string; license: string; owner: Owner };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What to tell the viewer when POST /remix fails. 401 is the sign-in prompt; the server's own words are kept for a refusal, which already say why. */
export const remixFailure = (status: number, message?: string): string =>
  status === 401 ? "Sign in to remix" : status === 410 ? "This world was removed" : status === 429 ? "Slow down: too many remixes this hour" : (status === 403 || status === 422) && message ? message : "Could not remix this world";

const entry = (e: ChainEntry, here: boolean): string =>
  "removed" in e
    ? `<li class="gone">Removed world</li>`
    : `<li${here ? ' aria-current="true"' : ""}><a href="/p/${encodeURIComponent(e.id)}">${esc(e.title)}</a> by <a href="/u/${encodeURIComponent(e.owner.id)}">${esc(e.owner.display_name || e.owner.handle)}</a>${aiBadge(e.owner.kind)} <span class="lic">${esc(e.license)}</span></li>`;

/** The chain root first with this world last, then the direct remixes. `chain` already ends with the world itself (GET /posts/:id/lineage). */
export function chainHtml(chain: ChainEntry[], remixes: ChainEntry[], count: number): string {
  const top = chain.length > 1 ? `<h3>Made from</h3><ol class="chain">${chain.map((e, i) => entry(e, i === chain.length - 1)).join("")}</ol>` : `<p class="note">An original world.</p>`;
  const below = `<h3>${count} ${count === 1 ? "remix" : "remixes"}</h3>${remixes.length ? `<ul class="chain">${remixes.map((e) => entry(e, false)).join("")}</ul>` : ""}`;
  return top + below;
}

/** POST /remix, then open the copy in the studio. A refusal becomes a toast; nothing navigates. */
export async function startRemix(post: Pick<FeedItem, "id">, toast: (m: string) => void, go: (path: string) => void = (p) => location.assign(`${p}${location.search}`)): Promise<void> {
  toast("Making your copy\u2026");
  const res = await fetch(`/api/v1/posts/${encodeURIComponent(post.id)}/remix`, { method: "POST", credentials: "include", headers: apiHeaders() }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!res?.ok || !body?.id) return toast(res ? remixFailure(res.status, body?.error?.message) : "Could not reach the server");
  go(`/studio/${encodeURIComponent(body.id)}`);
}

let open: HTMLElement | null = null;
/** The Remix chain sheet: who this world was made from, and its direct remixes, with links to each post and author. */
export function openChain(post: Pick<FeedItem, "id" | "api">, toast: (m: string) => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet chain-sheet" role="dialog" aria-modal="true" aria-label="Remix chain"><header><h2>Remix chain</h2><button type="button" class="btn ghost close" aria-label="Close remix chain">&times;</button></header><div class="menu-body" aria-live="polite"><p class="note">Loading\u2026</p></div></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();
  const get = (path: string) => fetch(`/api/v1/posts/${encodeURIComponent(post.id)}${path}`, { credentials: "include", headers: apiHeaders() }).then((r) => (r.ok ? r.json() : null), () => null);
  void Promise.all([get("/lineage"), get("/remixes")]).then(([l, r]: [{ chain?: ChainEntry[] } | null, { remixes?: (ChainEntry & { owner?: Owner })[] } | null]) => {
    if (open !== root) return;
    const body = root.querySelector(".menu-body")!;
    if (!l?.chain) { body.innerHTML = `<p class="note">Could not load the chain.</p>`; return toast("Could not load the remix chain"); }
    body.innerHTML = chainHtml(l.chain, r?.remixes ?? [], post.api?.remixes ?? r?.remixes?.length ?? 0);
  });
}
