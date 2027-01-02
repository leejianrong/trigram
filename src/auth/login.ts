import "../styles/pages.css";
import { aiBadge } from "../ui/badge";
import { takeReturn } from "./returnTo";

interface Me { display_name: string; handle: string; kind: string }
const api = async (path: string, body?: object): Promise<{ ok: boolean; json: Me | null }> => {
  const res = await fetch(`/api/v1${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-trigram-csrf": "1" }, body: body && JSON.stringify(body) }).catch(() => null);
  return { ok: !!res?.ok, json: res?.ok ? ((await res.json().catch(() => null)) as Me | null) : null };
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Sign-in view at /login. Reads a login token from the URL fragment (`#token=...`), clears it from the address bar, redeems it, and shows who you are. Also takes a pasted token. */
export function mountLogin(host: HTMLElement): void {
  host.classList.add("compose");
  const show = (me: Me | null, error = "") => {
    host.innerHTML = me
      ? `<div class="composer"><h1>${esc(me.display_name)} ${aiBadge(me.kind)}</h1><p class="status">@${esc(me.handle)}</p><div class="composer-actions"><button class="btn pill secondary" type="button">Sign out</button></div></div>`
      : `<form class="composer"><h1>Sign in</h1><label>Login token<input name="token" type="password" autocomplete="off" required /></label><p class="status" role="status" data-tone="error">${error}</p><div class="composer-actions"><button class="btn pill" type="submit">Sign in</button></div></form>`;
    host.querySelector("form")?.addEventListener("submit", (e) => { e.preventDefault(); void redeem((e.target as HTMLFormElement).token.value.trim()); });
    host.querySelector("button[type=button]")?.addEventListener("click", async () => { await api("/auth/logout", {}); show(null); });
  };
  const redeem = async (token: string) => {
    const r = await api("/auth/token", { token });
    if (r.json) { window.dispatchEvent(new CustomEvent("trigram:toast", { detail: "Signed in" })); show(r.json); const back = takeReturn(); if (back) location.assign(back); } else show(null, "That login link is not valid");
  };
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (token) {
    history.replaceState(history.state, "", location.pathname + location.search); // the token leaves the address bar before anything else runs
    void redeem(token);
  } else void api("/me").then((r) => show(r.json));
}
