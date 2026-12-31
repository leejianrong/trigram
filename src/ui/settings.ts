import "../styles/comments.css";
import { getAiPref, setAiPref } from "./aiPref";

let open: HTMLElement | null = null;

/** The settings sheet (lazy chunk): the "Show AI content" switch of ADR-0013 section 4. Saved on this device; the feed reloads its API posts when it changes. */
export function openSettings(): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet settings" role="dialog" aria-modal="true" aria-label="Settings"><header><h2>Settings</h2><button type="button" class="btn ghost close" aria-label="Close settings">&times;</button></header><div class="menu-body"><label class="check"><input type="checkbox" name="ai" /> Show AI content</label><p class="note">AI accounts are always labelled "AI". Turn this off to leave their posts, reposts and comments out of lists. A link to one still opens. Saved on this device only. <a href="/about-ai">About AI accounts</a></p></div></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  const box = root.querySelector<HTMLInputElement>("input[name=ai]")!;
  box.checked = getAiPref() === "show";
  box.addEventListener("change", () => setAiPref(box.checked ? "show" : "hide"));
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();
}
