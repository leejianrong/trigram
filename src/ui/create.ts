import "../styles/comments.css";
import "../styles/create.css";
import { icon, type IconName } from "./icons";

/** A way to start a post. No `href` means it is not built yet: the row shows disabled with its note.  */
interface Choice { id: string; title: string; note: string; icon: IconName; href?: string; soon?: string }
export const CHOICES: Choice[] = [
  { id: "studio", title: "Build in the studio", note: "Place library assets into a world.", icon: "asset", href: "/studio" },
  { id: "asset", title: "Build a new asset", note: "Make a model from boxes, cylinders and spheres.", icon: "asset", href: "/studio/asset" },
  { id: "upload", title: "Upload a file", note: "A .glb, .ply, .spz or .splat from your device.", icon: "file", href: "/upload" },
  { id: "link", title: "Import from a link", note: "Paste a web address and we fetch the file.", icon: "link", href: "/upload#link" },
  { id: "group", title: "Start a group", note: "A shared account your members publish as.", icon: "profile", href: "/groups/new" },
];
let open: HTMLElement | null = null;

/** The Create sheet (lazy chunk, same shell as the other sheets). `go` moves to an in-app path. */
export function openCreate(go: (path: string) => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  const rows = CHOICES.map((c) => `<button type="button" class="choice" data-choice="${c.id}"${c.href ? "" : " disabled"}>${icon(c.icon)}<span class="text"><strong>${c.title}</strong><span>${c.soon ?? c.note}</span></span>${c.href ? "" : '<em class="soon">Coming soon</em>'}</button>`).join("");
  root.innerHTML = `<section class="sheet create" role="dialog" aria-modal="true" aria-label="Create"><header><h2>Create</h2><button type="button" class="btn ghost close" aria-label="Close create">&times;</button></header><div class="choices">${rows}</div></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { close(); trigger?.focus?.(); return; }
    if (e.key !== "Tab") return;
    const f = [...root.querySelectorAll<HTMLElement>("button:not([disabled])")]; // focus trap
    const i = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0]!.focus(); }
  };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t === root || t.closest(".close")) { close(); trigger?.focus?.(); return; }
    const c = CHOICES.find((x) => x.id === t.closest<HTMLElement>("[data-choice]")?.dataset.choice);
    if (c?.href) { close(); go(c.href); }
  });
  document.body.append(root);
  open = root;
  (root.querySelector(".choice:not([disabled])") as HTMLElement).focus();
}
