import "../styles/comments.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import type { FeedItem } from "./manifest";

let open: HTMLElement | null = null;

/** Download needs a refusal we can explain, so ask with HEAD first (no bytes, no allowance spent), then let the browser save the file with a plain link. */
async function download(id: string, toast: (m: string) => void): Promise<void> {
  const url = `/api/v1/posts/${encodeURIComponent(id)}/download`;
  const res = await fetch(url, { method: "HEAD", credentials: "include", headers: apiHeaders() }).catch(() => null);
  if (!res) return toast("Could not reach the server");
  if (res.status === 401) return toast("Sign in to download");
  if (res.status === 403) return toast("The creator has turned off downloads");
  if (res.status === 410) return toast("This post was removed");
  if (!res.ok) return toast("Could not download this file");
  const a = document.createElement("a");
  a.href = url;
  a.click();
  toast("Download started");
}

/** The More sheet for an API post: Download original (when the creator allows it, or it is yours), Repost or Undo repost (not on your own posts) and Report. Lazy chunk. */
export function openPostMenu(post: FeedItem, toast: (m: string) => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet post-menu" role="dialog" aria-modal="true" aria-label="Post options"><header><h2>Options</h2><button type="button" class="btn ghost close" aria-label="Close options">&times;</button></header><div class="menu-body"><button type="button" class="btn ghost" data-act="repost"></button><p class="note"></p><button type="button" class="btn ghost" data-act="report">Report</button><button type="button" class="btn ghost" data-act="settings">AI content settings</button></div></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); trigger?.focus?.(); } };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t === root || t.closest(".close")) { close(); trigger?.focus?.(); return; }
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "report") { close(); void import("./report").then((m) => m.openReport(post, toast), () => toast("Could not open the report form")); }
    if (act === "repost") { close(); void import("./repost").then((m) => (post.api?.reposted ? m.undoRepost(post, toast) : m.openRepost(post, toast)), () => toast("Could not open repost")); }
    if (act === "settings") { close(); void import("../ui/settings").then((m) => m.openSettings(), () => toast("Could not open settings")); }
    if (act === "download") { close(); void download(post.id, toast); }
    if (act === "remix") { close(); void import("./remix").then((m) => m.startRemix(post, toast), () => toast("Could not open remix")); }
    if (act === "contributors") { close(); void import("./contributors").then((m) => m.openContributors(post, toast), () => toast("Could not open contributors")); }
    if (act === "contribute") { close(); const q = new URLSearchParams(location.search); q.set("world", post.id); location.assign(`/studio?${q}`); }
    if (act === "chain") { close(); void import("./remix").then((m) => m.openChain(post, toast), () => toast("Could not open the remix chain")); }
  });
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();
  const body = root.querySelector(".menu-body") as HTMLElement;
  const rp = body.querySelector<HTMLElement>("[data-act=repost]")!;
  rp.textContent = post.api?.reposted ? "Undo repost" : "Repost";
  const n = post.api?.reposts ?? 0;
  body.querySelector<HTMLElement>(".note")!.textContent = `${n} ${n === 1 ? "repost" : "reposts"}`;
  if (post.kind === "world") { // TRI-63: signed out, the tap explains; a world that does not allow remixes says so instead of hiding the entry
    const rx = post.api?.remix !== false;
    const n2 = post.api?.remixes ?? 0;
    body.insertAdjacentHTML("afterbegin", `<button type="button" class="btn ghost" data-act="remix"${rx ? "" : ' disabled title="Remixing is off for this world"'}>${rx ? "Remix" : "Remix (not allowed)"}</button><button type="button" class="btn ghost" data-act="chain">Remix chain \u00b7 ${n2} ${n2 === 1 ? "remix" : "remixes"}</button>`);
  }
  const add = () => body.insertAdjacentHTML("afterbegin", `<button type="button" class="btn ghost" data-act="download">Download original</button>`);
  // The owner always gets it; anyone else only when the creator allows it. Signed out, a tap explains why it needs an account.
  if (post.api?.downloadAllowed) add();
  if (post.kind === "world") { // TRI-111: editors manage contributors; a stateful world offers Contribute (the server decides who may append)
    void fetch(`/api/v1/posts/${encodeURIComponent(post.id)}`, { credentials: "include", headers: apiHeaders() }).then((r) => (r.ok ? r.json() : null), () => null).then((p: { can_edit?: boolean; stateful?: boolean } | null) => {
      if (open !== root || !p) return;
      if (p.stateful) body.insertAdjacentHTML("afterbegin", `<button type="button" class="btn ghost" data-act="contribute">Contribute</button>`);
      if (p.can_edit) body.insertAdjacentHTML("afterbegin", `<button type="button" class="btn ghost" data-act="contributors">Contributors</button>`);
    });
  }
  void fetch("/api/v1/me", { credentials: "include", headers: apiHeaders() }).then((r) => (r.ok ? r.json() : null), () => null).then((me: { id?: string } | null) => {
    if (open !== root || me?.id !== post.api?.ownerId) return;
    rp.remove(); // you cannot repost your own post
    if (!post.api?.downloadAllowed) add();
  });
}
