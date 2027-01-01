import "../styles/pages.css";
import "../styles/comments.css";
import "../styles/library.css";
import { apiHeaders } from "../auth/headers";
import { getAiPref } from "../ui/aiPref";
import { aiBadge } from "../ui/badge";
import { footprintText, LIBRARY_LICENCES, libraryError, libraryQuery, NO_FILTERS, splitSearch, type LibraryFilters } from "./query";

interface Card {
  id: string; version: number; post_id: string; title: string; description: string; tags: string[]; licence: string; credit_line: string;
  author: { id: string; handle: string; display_name: string; kind: string };
  footprint: { w: number; d: number; h: number }; animated: boolean; has_sound: boolean; poster_url: string | null;
}
interface Detail extends Card { licence_name: string; licence_url: string | null; versions: { version: number }[] }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const api = <T>(path: string): Promise<{ status: number | null; body: T | null }> =>
  fetch(`/api/v1${path}`, { credentials: "include", headers: apiHeaders() }).then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as T | null }), () => ({ status: null, body: null }));

/** /library: search, filter chips and a grid of posters (24 a page, a More button). A tile opens a detail sheet; no file is fetched until then. Lazy chunk. */
export function mountLibrary(host: HTMLElement): void {
  host.classList.add("explore");
  host.innerHTML = `<div class="explore-inner">
    <h1 class="lib-title">Asset library <span class="draft">terms: DRAFT</span></h1>
    <label class="search"><input type="search" placeholder="Search, or #tag" aria-label="Search the library" autocomplete="off" enterkeyhint="search" /></label>
    <div class="chips lib-chips" role="group" aria-label="Filter">
      ${LIBRARY_LICENCES.map(([v, t]) => `<button type="button" class="chip" data-licence="${v}" aria-pressed="false">${t}</button>`).join("")}
      <button type="button" class="chip" data-flag="animated" aria-pressed="false">Animated</button>
      <button type="button" class="chip" data-flag="sound" aria-pressed="false">Has sound</button>
      <button type="button" class="chip" data-tag hidden aria-pressed="true"></button>
    </div>
    <div class="grid"></div>
    <p class="status" role="status"></p>
    <div class="none" hidden><p></p></div>
    <button type="button" class="btn secondary more" hidden>More</button>
    <p class="hint"><a href="/library-terms">Library terms (draft)</a></p>
  </div>`;
  const input = host.querySelector<HTMLInputElement>("input")!;
  const grid = host.querySelector<HTMLElement>(".grid")!;
  const status = host.querySelector<HTMLElement>(".status")!;
  const none = host.querySelector<HTMLElement>(".none")!;
  const more = host.querySelector<HTMLButtonElement>(".more")!;
  const tagChip = host.querySelector<HTMLButtonElement>("[data-tag]")!;
  let f: LibraryFilters = { ...NO_FILTERS, hideAi: getAiPref() === "hide" };
  let next: string | null = null;
  let run = 0; // a newer search makes an older answer stale

  const chips = () => {
    for (const c of host.querySelectorAll<HTMLButtonElement>("[data-licence]")) c.setAttribute("aria-pressed", String(f.licence === c.dataset.licence));
    for (const c of host.querySelectorAll<HTMLButtonElement>("[data-flag]")) c.setAttribute("aria-pressed", String(f[c.dataset.flag as "animated" | "sound"]));
    tagChip.hidden = !f.tag;
    tagChip.textContent = `#${f.tag} \u00d7`;
  };
  const tile = (a: Card) => `<button type="button" class="tile" data-id="${esc(a.id)}" aria-label="${esc(a.credit_line)}">
      ${a.poster_url ? `<img src="${esc(a.poster_url)}" alt="" loading="lazy" decoding="async" />` : ""}
      <span class="cap">${esc(a.title)} ${aiBadge(a.author.kind)}</span></button>`;
  const load = async (append: boolean) => {
    const mine = ++run;
    status.textContent = "Loading…";
    more.hidden = true;
    const res = await api<{ assets: Card[]; next: string | null; capped?: boolean }>(`/library${libraryQuery(f, append ? next : null)}`);
    if (mine !== run) return;
    if (!res.body || res.status !== 200) { status.textContent = libraryError(res.status); return; }
    status.textContent = res.body.capped ? "That is as far as this search goes. Narrow it with a word, a tag or a licence." : "";
    grid.insertAdjacentHTML(append ? "beforeend" : "afterbegin", res.body.assets.map(tile).join(""));
    next = res.body.next;
    more.hidden = !next;
    const empty = grid.children.length === 0;
    none.hidden = !empty;
    if (empty) none.querySelector("p")!.textContent = f.text || f.tag || f.licence || f.animated || f.sound ? "No assets match" : "Nothing in the library yet";
  };
  const search = () => { grid.innerHTML = ""; next = null; chips(); void load(false); };

  let timer = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { const s = splitSearch(input.value); f = { ...f, text: s.text, tag: s.tag }; search(); }, 250);
  });
  host.querySelector(".lib-chips")!.addEventListener("click", (e) => {
    const c = (e.target as Element).closest<HTMLElement>(".chip");
    if (!c) return;
    if (c.dataset.licence) f = { ...f, licence: f.licence === c.dataset.licence ? "" : c.dataset.licence };
    else if (c.dataset.flag) f = { ...f, [c.dataset.flag]: !f[c.dataset.flag as "animated" | "sound"] };
    else { f = { ...f, tag: "" }; input.value = splitSearch(input.value).text; }
    search();
  });
  more.addEventListener("click", () => void load(true));
  grid.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>(".tile")?.dataset.id;
    if (id) void openDetail(id, (tag) => { f = { ...f, tag }; input.value = `#${tag}`; search(); });
  });
  window.addEventListener("trigram:ai", () => { f = { ...f, hideAi: getAiPref() === "hide" }; search(); });
  search();
}

let sheet: HTMLElement | null = null;

/** The detail sheet. Opening it is the one request that hands out the file link, and it counts against the library's fetch limits (ADR-0014 #6). */
async function openDetail(id: string, pickTag: (tag: string) => void): Promise<void> {
  sheet?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet lib-sheet" role="dialog" aria-modal="true" aria-label="Asset details"><header><h2>Asset</h2><button type="button" class="btn ghost close" aria-label="Close details">&times;</button></header><div class="lib-body"><p class="status">Loading…</p></div></section>`;
  const body = root.querySelector<HTMLElement>(".lib-body")!;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); sheet = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  sheet = root;
  root.querySelector<HTMLElement>(".close")!.focus();

  const res = await api<Detail>(`/library/${encodeURIComponent(id)}`);
  const a = res.body;
  if (!a || res.status !== 200) { body.innerHTML = `<p class="status">${esc(res.status === 404 ? "This asset is no longer in the library." : libraryError(res.status))}</p>`; return; }
  const latest = a.versions[0]?.version ?? a.version;
  body.innerHTML = `${a.poster_url ? `<img class="lib-poster" src="${esc(a.poster_url)}" alt="" />` : ""}
    <h3>${esc(a.title)} ${aiBadge(a.author.kind, a.author.id)}</h3>
    ${a.description ? `<p>${esc(a.description)}</p>` : ""}
    <p class="credit">${esc(a.credit_line)}</p>
    <dl class="facts">
      <dt>Licence</dt><dd>${a.licence_url ? `<a href="${esc(a.licence_url)}" target="_blank" rel="noopener">${esc(a.licence_name)}</a>` : esc(a.licence_name)}</dd>
      <dt>Size</dt><dd>${esc(footprintText(a.footprint))}</dd>
      <dt>Author</dt><dd><a href="/u/${encodeURIComponent(a.author.id)}">${esc(a.author.display_name)}</a></dd>
      <dt>Version</dt><dd>${a.version === latest ? `${a.version}${a.versions.length > 1 ? ` (latest of ${a.versions.length})` : ""}` : `${a.version} (version ${latest} is newer)`}. Worlds keep the version they were built with.</dd>
    </dl>
    ${a.tags.length ? `<p class="tags">${a.tags.map((t) => `<button type="button" class="chip" data-tag="${esc(t)}">#${esc(t)}</button>`).join(" ")}</p>` : ""}
    <p><button type="button" class="btn secondary report">Report</button></p>`;
  body.querySelector(".tags")?.addEventListener("click", (e) => {
    const t = (e.target as Element).closest<HTMLElement>("[data-tag]")?.dataset.tag;
    if (t) { close(); pickTag(t); }
  });
  body.querySelector(".report")!.addEventListener("click", () => {
    close();
    void import("../feed/report").then((m) => m.openReport({ id: a.id, type: "asset" }, (msg) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail: msg }))));
  });
}
