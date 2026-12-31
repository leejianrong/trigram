// The built-in panel and tools. Registered by studio.ts; other cards register theirs next to these.
import { assetKey } from "./model";
import { ico } from "./icons";
import { panels, tools, type StudioContext } from "./registry";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Mode and sheet state live in studio.ts; the built-in tools reach them through these hooks. */
export interface Hooks { openLibrary(): void; mode(): "camera" | "object"; toggleMode(): void }

export function registerBuiltins(h: Hooks): void {
  const sel = (c: StudioContext) => c.editor.selected;
  const refuse = (c: StudioContext, r: { ok: boolean; message?: string }) => { if (!r.ok && r.message) c.note(r.message, "warn"); };
  tools.register({ id: "add", label: "Add", icon: "add", order: 10, primary: true, run: () => h.openLibrary() });
  tools.register({ id: "mode", label: "Camera", icon: "camera", order: 20, run: () => h.toggleMode(), pressed: () => h.mode() === "object", labelNow: () => (h.mode() === "camera" ? "Camera" : "Object") });
  tools.register({ id: "undo", label: "Undo", icon: "undo", order: 30, run: (c) => void c.editor.undo(), disabled: (c) => !c.editor.canUndo });
  tools.register({ id: "redo", label: "Redo", icon: "redo", order: 40, run: (c) => void c.editor.redo(), disabled: (c) => !c.editor.canRedo });
  tools.register({ id: "snap", label: "Snap", icon: "snap", order: 50, run: (c) => c.editor.setSnap({ on: !c.editor.snap.on }), pressed: (c) => c.editor.snap.on });
  tools.register({ id: "duplicate", label: "Copy", icon: "copy", order: 60, run: (c) => refuse(c, c.editor.duplicate()), disabled: (c) => !sel(c) });
  tools.register({ id: "delete", label: "Delete", icon: "trash", order: 70, run: (c) => void c.editor.remove(), disabled: (c) => !sel(c) });

  // The selection panel: what is selected and step buttons, so rotating and scaling never depend on a two-finger gesture. TRI-66 adds the numeric form beside it.
  panels.register({
    id: "selection",
    order: 10,
    visible: (c) => !!sel(c),
    render(el, c) {
      const i = c.editor.instance(sel(c))!;
      const title = c.editor.assets.get(assetKey(i))?.title ?? i.asset;
      el.innerHTML = `<div class="sel-info"><strong>${esc(i.name ?? title)}</strong><span>${Math.round(i.rotY)}\u00b0 \u00b7 \u00d7${i.scale}${i.pos[1] > 0 ? ` \u00b7 up ${i.pos[1]} m` : ""}</span></div>
        <div class="steps" role="group" aria-label="Adjust selected">
          <button type="button" data-step="rot-" aria-label="Turn left 15 degrees">${ico("rotl")}</button>
          <button type="button" data-step="rot+" aria-label="Turn right 15 degrees">${ico("rotr")}</button>
          <button type="button" data-step="scale-" aria-label="Smaller">${ico("minus")}</button>
          <button type="button" data-step="scale+" aria-label="Bigger">${ico("add")}</button>
        </div>`;
      el.onclick = (e) => {
        const s = (e.target as Element).closest<HTMLElement>("[data-step]")?.dataset.step;
        if (!s) return;
        const ed = c.editor;
        // One tap is one undo step; the grid steps are the snap settings, so Snap off gives smaller moves.
        if (s === "rot-" || s === "rot+") ed.nudge(sel(c), { dRot: s === "rot+" ? -15 : 15 });
        else ed.nudge(sel(c), { scaleBy: s === "scale+" ? 1.25 : 0.8 });
      };
    },
  });
}
