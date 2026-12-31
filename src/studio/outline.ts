// The scene outline and the numeric transform form (TRI-66): everything a pointer does on the canvas, reachable by keyboard, screen reader or script.
// DOM stays thin; the rules live in fields.ts and the editor. Both are registry panels. They are built once and updated in place on every editor
// change, so typing in a field or focus on a row is never destroyed by a re-render.
import { ico } from "./icons";
import type { Editor } from "./editor";
import { assetKey, type SceneInstance } from "./model";
import { fieldSpecs, fmt, hint, outlineRows, parseField, rotDisplay, said, SHORTCUTS, type FieldKey } from "./fields";
import { panels, type StudioContext } from "./registry";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const titleOf = (ed: Editor) => (i: SceneInstance) => ed.assets.get(assetKey(i))?.title ?? i.asset;
export const nameOf = (ed: Editor, id: string | null): string => outlineRows(ed.scene.instances, titleOf(ed), null).find((r) => r.id === id)?.name ?? "object";

/** Dock buttons and keys share these, so both say the same thing. */
export const act = {
  undo(c: StudioContext) { const l = c.editor.undoLabel; c.say(said.undone(c.editor.undo() ? l : undefined)); },
  redo(c: StudioContext) { const l = c.editor.redoLabel; c.say(said.redone(c.editor.redo() ? l : undefined)); },
  duplicate(c: StudioContext) {
    const r = c.editor.duplicate();
    if (r.ok) c.say(said.duplicated(nameOf(c.editor, r.id)));
    else c.note(r.message, "warn");
  },
  remove(c: StudioContext, id: string | null = c.editor.selected) {
    const name = nameOf(c.editor, id);
    if (c.editor.remove(id)) c.say(said.deleted(name));
  },
};

const fold = (id: string, label: string, testid: string, open: boolean) => `<button type="button" class="fold" data-testid="${testid}" aria-expanded="${open}" aria-controls="${id}">${label}</button>`;

export interface Outline { focusRow(id: string): void }

export function registerOutline(): Outline {
  const wide = !matchMedia("(max-width: 600px)").matches; // folded on a phone: the stage keeps the room
  const foldOpen = { outline: wide, numbers: wide };
  let rename: (id: string) => void = () => {};
  let list: HTMLElement | null = null;
  let renaming: string | null = null;
  let sig = "";
  let refresh = () => {};
  const row = (id: string) => list?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;
  const focusRow = (id: string) => {
    if (!foldOpen.outline) { foldOpen.outline = true; refresh(); }
    const r = row(id);
    if (!r) return;
    r.focus();
    r.scrollIntoView({ block: "nearest" });
  };

  panels.register({
    id: "outline",
    order: 5,
    visible: (c) => c.editor.count > 0,
    render(el, c) {
      const ed = c.editor;
      if (!list) {
        refresh = () => c.refresh();
        el.classList.add("stacked");
        el.innerHTML = `${fold("studio-outline", "", "outline-toggle", foldOpen.outline)}<ul id="studio-outline" role="listbox" aria-label="Objects in this world" data-testid="outline"></ul><p class="field-err" role="alert" data-testid="outline-error"></p>`;
        list = el.querySelector("ul")!;
        const err = el.querySelector<HTMLElement>(".field-err")!;
        el.querySelector(".fold")!.addEventListener("click", () => { foldOpen.outline = !foldOpen.outline; c.refresh(); });
        const rows = () => [...list!.querySelectorAll<HTMLElement>("[role=option]")];
        rename = (id: string) => {
          const li = row(id)!;
          const inst = ed.instance(id)!;
          renaming = id;
          err.textContent = "";
          li.innerHTML = `<input type="text" class="rename" maxlength="32" aria-label="Name" data-testid="outline-rename" placeholder="${esc(li.dataset.default ?? "")}" value="${esc(inst.name ?? "")}" />`;
          const input = li.querySelector("input")!;
          input.focus();
          const done = () => { renaming = null; sig = ""; c.refresh(); focusRow(id); };
          input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Escape") done();
            else if (e.key === "Enter") {
              const r = ed.rename(id, input.value);
              if (!r.ok) err.textContent = r.message;
              else { err.textContent = ""; c.say(said.renamed(nameOf(ed, id))); done(); }
            }
          });
          input.addEventListener("blur", () => { if (renaming === id) { renaming = null; sig = ""; c.refresh(); } });
        };
        list.addEventListener("click", (e) => { const id = (e.target as Element).closest<HTMLElement>("[role=option]")?.dataset.id; if (id && !renaming) ed.select(id); });
        list.addEventListener("focusin", (e) => { for (const r of rows()) r.tabIndex = r === e.target ? 0 : -1; });
        list.addEventListener("keydown", (e) => {
          const li = (e.target as Element).closest<HTMLElement>("[role=option]");
          if (!li || (e.target as Element).tagName === "INPUT") return;
          const all = rows(), at = all.indexOf(li), id = li.dataset.id!;
          const go = (n: number) => all[Math.max(0, Math.min(all.length - 1, n))]?.focus();
          if (e.key === "ArrowDown") go(at + 1);
          else if (e.key === "ArrowUp") go(at - 1);
          else if (e.key === "Home") go(0);
          else if (e.key === "End") go(all.length - 1);
          else if (e.key === "F2" || (e.key === "Enter" && ed.selected === id)) rename(id);
          else if (e.key === "Enter" || e.key === " ") ed.select(id);
          else if (e.key === "Delete" || e.key === "Backspace") {
            const next = all[at + 1] ?? all[at - 1];
            act.remove(c, id);
            if (next) focusRow(next.dataset.id!);
          } else return;
          e.preventDefault();
          e.stopPropagation();
        });
      }
      const rows = outlineRows(ed.scene.instances, titleOf(ed), ed.selected);
      el.querySelector(".fold")!.textContent = `Objects (${rows.length})`;
      el.querySelector(".fold")!.setAttribute("aria-expanded", String(foldOpen.outline));
      list.hidden = !foldOpen.outline;
      const next = JSON.stringify(rows);
      if (renaming || next === sig) { if (!renaming) syncSelection(list, ed.selected); return; }
      sig = next;
      const had = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
      list.innerHTML = rows.map((r) => `<li role="option" data-id="${esc(r.id)}" data-testid="outline-row" data-default="${esc(r.name)}" aria-selected="${r.selected}" tabindex="-1"><span class="nm">${esc(r.name)}</span><span class="ti">${esc(r.title)}</span></li>`).join("");
      syncSelection(list, ed.selected);
      if (had) row(had)?.focus();
    },
  });

  function syncSelection(ul: HTMLElement, selected: string | null) {
    const all = [...ul.querySelectorAll<HTMLElement>("[role=option]")];
    const active = all.find((r) => r.dataset.id === selected) ?? all[0];
    for (const r of all) {
      r.setAttribute("aria-selected", String(r.dataset.id === selected));
      if (!ul.contains(document.activeElement)) r.tabIndex = r === active ? 0 : -1;
    }
    all.find((r) => r.dataset.id === selected)?.scrollIntoView?.({ block: "nearest" });
  }

  panels.register({
    id: "transform",
    order: 15,
    visible: (c) => !!c.editor.selected,
    render(el, c) {
      const ed = c.editor;
      const specs = fieldSpecs(ed.bounds);
      if (!el.dataset.built) {
        el.dataset.built = "1";
        el.classList.add("stacked");
        el.innerHTML = `${fold("studio-numbers", "Edit numbers", "numbers-toggle", foldOpen.numbers)}
          <div class="sum" role="group" aria-label="Selected transform" data-testid="transform-summary"></div>
          <div id="studio-numbers" class="numbers">
            ${specs.map((s) => `<div class="f"><label for="f-${s.key}">${s.label}</label><input id="f-${s.key}" type="number" inputmode="decimal" step="${s.step}" data-field="${s.key}" data-testid="field-${s.key}" aria-describedby="f-${s.key}-hint" /><small id="f-${s.key}-hint"></small></div>`).join("")}
            <div class="steps" role="group" aria-label="Move selected">
              <button type="button" data-move="-1,0" aria-label="Move left" data-testid="move-left">${ico("minus")}<span>X</span></button>
              <button type="button" data-move="1,0" aria-label="Move right" data-testid="move-right">${ico("add")}<span>X</span></button>
              <button type="button" data-move="0,-1" aria-label="Move forward" data-testid="move-forward">${ico("minus")}<span>Z</span></button>
              <button type="button" data-move="0,1" aria-label="Move back" data-testid="move-back">${ico("add")}<span>Z</span></button>
              <button type="button" class="btn secondary" data-rename aria-label="Rename" data-testid="rename">Rename</button>
            </div>
            <p class="field-err" role="alert" data-testid="field-error"></p>
          </div>`;
        const err = el.querySelector<HTMLElement>(".field-err")!;
        const box = el.querySelector<HTMLElement>(".numbers")!;
        el.querySelector(".fold")!.addEventListener("click", () => { foldOpen.numbers = !foldOpen.numbers; c.refresh(); });
        const read = (key: FieldKey, i: SceneInstance) => (key === "x" ? i.pos[0] : key === "y" ? i.pos[1] : key === "z" ? i.pos[2] : key === "rot" ? rotDisplay(i.rotY) : i.scale);
        // Typed numbers are exact (raw): snapping is for gestures. The editor still clamps to the bounds and scale range.
        const apply = (key: FieldKey, v: number) => {
          const i = ed.instance(ed.selected);
          if (!i) return;
          const o = { raw: true, coalesce: `form-${key}` };
          if (key === "rot") ed.setTransform(i.id, { rotY: v }, o);
          else if (key === "scale") ed.setTransform(i.id, { scale: v }, o);
          else ed.setTransform(i.id, { pos: [key === "x" ? v : i.pos[0], key === "y" ? v : i.pos[1], key === "z" ? v : i.pos[2]] }, o);
        };
        // While typing: apply whatever is already valid, say nothing. On change (Enter or leaving the field): validate, explain, announce.
        box.addEventListener("input", (e) => {
          const input = e.target as HTMLInputElement;
          const key = input.dataset.field as FieldKey | undefined;
          if (!key) return;
          const p = parseField(input.value, specs.find((s) => s.key === key)!);
          if (p.value !== null && !p.message) apply(key, p.value);
        });
        const commit = (input: HTMLInputElement) => {
          const key = input.dataset.field as FieldKey;
          const before = ed.scene;
          const p = parseField(input.value, specs.find((s) => s.key === key)!);
          err.textContent = p.message ?? "";
          if (p.value !== null) apply(key, p.value);
          const i = ed.instance(ed.selected);
          if (i) input.value = fmt(read(key, i));
          if (!i || ed.scene === before) return;
          c.say(key === "x" || key === "z" ? said.moved(i.pos[0], i.pos[2]) : key === "y" ? said.raised(i.pos[1]) : key === "rot" ? said.rotated(i.rotY) : said.scaled(i.scale));
        };
        box.addEventListener("change", (e) => { if ((e.target as HTMLElement).dataset.field) commit(e.target as HTMLInputElement); });
        box.addEventListener("keydown", (e) => {
          e.stopPropagation(); // typing never reaches the canvas shortcuts
          if (e.key === "Enter" && (e.target as HTMLElement).dataset.field) commit(e.target as HTMLInputElement);
        });
        box.addEventListener("click", (e) => {
          const t = e.target as Element;
          const mv = t.closest<HTMLElement>("[data-move]")?.dataset.move;
          if (mv) {
            const [x, z] = mv.split(",").map(Number) as [number, number];
            const step = ed.snap.on ? ed.snap.pos : 0.1;
            if (ed.nudge(ed.selected, { dx: x * step, dz: z * step })) { const i = ed.instance(ed.selected)!; c.say(said.moved(i.pos[0], i.pos[2])); }
          } else if (t.closest("[data-rename]") && ed.selected) { foldOpen.outline = true; c.refresh(); rename(ed.selected); }
        });
      }
      const i = ed.instance(ed.selected);
      if (!i) return;
      el.querySelector(".fold")!.setAttribute("aria-expanded", String(foldOpen.numbers));
      el.querySelector<HTMLElement>(".numbers")!.hidden = !foldOpen.numbers;
      const vals = [i.pos[0], i.pos[1], i.pos[2], rotDisplay(i.rotY), i.scale];
      el.querySelector<HTMLElement>(".sum")!.textContent = `x ${fmt(vals[0]!)}, y ${fmt(vals[1]!)}, z ${fmt(vals[2]!)}, rotation ${fmt(vals[3]!)} degrees, scale ${fmt(vals[4]!)}`;
      (el.querySelector(".sum") as HTMLElement).dataset.transform = vals.map(fmt).join(",");
      specs.forEach((s, k) => {
        const input = el.querySelector<HTMLInputElement>(`#f-${s.key}`)!;
        if (document.activeElement !== input) input.value = fmt(vals[k]!);
        if (s.min !== null) { input.min = String(s.min); input.max = String(s.max); }
        el.querySelector(`#f-${s.key}-hint`)!.textContent = hint(s);
      });
    },
  });
  return { focusRow };
}

/** The keyboard help sheet (`?`). Toggles; Escape or Close returns focus to where it was. */
export function toggleHelp(): void {
  const open = document.querySelector(".kbd-help-backdrop");
  if (open) { open.dispatchEvent(new Event("close")); return; }
  const from = document.activeElement as HTMLElement | null;
  const root = document.createElement("div");
  root.className = "sheet-backdrop kbd-help-backdrop";
  root.innerHTML = `<section class="sheet studio-menu kbd-help" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts"><header><h2>Keyboard</h2><button type="button" class="btn ghost close" aria-label="Close keyboard shortcuts">${ico("close")}</button></header>
    <dl class="menu-body">${SHORTCUTS.map(([k, d]) => `<div><dt><kbd>${esc(k)}</kbd></dt><dd>${esc(d)}</dd></div>`).join("")}</dl></section>`;
  const close = () => { root.remove(); from?.focus?.(); };
  root.addEventListener("close", close);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  root.addEventListener("keydown", (e) => { if (e.key === "Escape" || e.key === "?") { e.stopPropagation(); close(); } });
  document.body.append(root);
  root.querySelector<HTMLElement>(".close")!.focus();
}
