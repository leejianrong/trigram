interface Widget { render(el: HTMLElement, o: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void }): string; reset(id: string): void }

/** Loads Cloudflare's widget script only when a site key is configured (kept out of the entry bundle: this file is imported on demand). */
export async function mountTurnstile(host: HTMLElement, onToken: (t: string) => void): Promise<(() => void) | null> {
  const key = await fetch("/api/v1/config").then((r) => r.json() as Promise<{ turnstile_site_key?: string | null }>).then((c) => c.turnstile_site_key ?? null, () => null);
  if (!key) return null;
  await new Promise<void>((ok, fail) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.onload = () => ok();
    s.onerror = () => fail(new Error("turnstile"));
    document.head.append(s);
  }).catch(() => undefined);
  const t = (window as unknown as { turnstile?: Widget }).turnstile;
  if (!t) return null;
  const id = t.render(host, { sitekey: key, callback: onToken, "expired-callback": () => onToken("") });
  return () => { onToken(""); t.reset(id); };
}
