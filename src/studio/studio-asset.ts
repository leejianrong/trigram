// The asset editor page (lazy chunk `studio-asset-*`, TRI-103): build an asset from a few primitives, see the triangle budget, save it to the library.
// Same phone-first layout as the studio (stage / panel strip / dock) on the same lent renderer. Everything a pointer does on the canvas is also a list row, a number field or a button.
// The rules live in asset/model.ts (pure) and asset/save.ts (fetch injected); this file is the DOM. docs/studio.md "Asset editor".
import { rememberReturn } from "../auth/returnTo";
import "../styles/studio.css";
import "../styles/studio-asset.css";
import type { SharedViewer } from "../feed/viewer";
import { moveDraft, readDraft, writeDraft } from "./autosave";
import { fmt } from "./fields";
import { ico } from "./icons";
import { AssetModel, AXES, PRIMS, PRIM_LABEL, SIZE_NAMES, SWATCHES, check, emptyDoc, hintOf, normaliseHex, parseNumber, partTriangles, posRange, rangeOf, type AssetDoc, type Edit, type NumField, type Prim } from "./asset/model";
import { behaviorRow, readBehaviors, rebuild, resetValueOnKind, typingIn } from "./kit";
import { MAX_BEHAVIORS, behaviorForms, newBehavior, serialiseBehaviors } from "./props";
import { AssetScene } from "./asset/scene";
import { AssetApi, SaveError, assetIdOf, assetRoute, issueLines, saveAsset, type Outcome, type Stage } from "./asset/save";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The licence choices of the upload page (ADR-0014); the library takes the first three. The default is CC-BY-4.0 (decision D9), terms still draft. */
export const LICENCES: [string, string][] = [["CC0-1.0", "CC0 (public domain)"], ["CC-BY-4.0", "CC BY (credit me)"], ["CC-BY-SA-4.0", "CC BY-SA"], ["CC-BY-NC-4.0", "CC BY-NC"], ["ARR", "All rights reserved"]];
const PRIM_ICON: Record<Prim, string> = {
  box: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  cylinder: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>',
  sphere: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="8.5" ry="3.2"/>',
  cone: '<path d="M12 3 5 18c0 1.7 3.1 3 7 3s7-1.3 7-3z"/><path d="M5 18c0-1.7 3.1-3 7-3s7 1.3 7 3"/>',
  prism: '<path d="M4 18 10 7l10 3-4 8z"/><path d="M10 7 4 18M10 7l6 11"/>',
};
const svg = (inner: string) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
const STATE_TEXT: Record<string, string> = { idle: "", creating: "Creating asset\u2026", saving: "Saving\u2026", compiling: "Compiling\u2026", ok: "Saved and compiled", failed: "Compile failed", timeout: "Still compiling", cancelled: "Stopped waiting", error: "Not saved", local: "On this device only" };

export function mountStudioAsset(host: HTMLElement, deps: { viewer: Promise<SharedViewer> }, api = new AssetApi()): void {
  host.classList.add("studio", "asset-editor");
  const narrow = matchMedia("(max-width: 600px)").matches; // the Groups panel starts folded on a phone: the stage keeps the room
  const fieldHtml = (id: string, testid: string, label: string, short: string) => `<div class="f" data-f="${id}"><label for="${id}">${short}</label><input id="${id}" type="number" inputmode="decimal" aria-label="${label}" data-testid="${testid}" /><small></small></div>`;
  const sizeF = [0, 1, 2].map((i) => fieldHtml(`af-size-${i}`, `field-size-${i}`, `Part size ${AXES[i]}`, `Size ${AXES[i]}`)).join("");
  const posF = AXES.map((a, i) => fieldHtml(`af-pos-${i}`, `field-pos-${a.toLowerCase()}`, `Part position ${a}`, `Position ${a}`)).join("");
  const rotF = AXES.map((a, i) => fieldHtml(`af-rot-${i}`, `field-rot-${a.toLowerCase()}`, `Part rotation ${a}`, `Rotation ${a}`)).join("");
  host.innerHTML = `<header class="studio-top">
      <input class="title" type="text" maxlength="60" value="Untitled asset" aria-label="Asset name" data-testid="asset-name" enterkeyhint="done" />
      <output class="save" aria-live="polite" data-testid="save-status"></output>
      <button type="button" class="btn publish" aria-label="Save asset" data-testid="save-asset">Save</button>
    </header>
    <div class="stage">
      <div class="meters" role="group" aria-label="Budget">
        <div class="meter" data-testid="meter-triangles"><span class="k">Triangles</span><output class="v"></output><i class="bar"><b></b></i></div>
        <div class="meter" data-testid="meter-parts"><span class="k">Parts</span><output class="v"></output><i class="bar"><b></b></i></div>
        <div class="meter" data-testid="meter-draws"><span class="k">Draw calls</span><output class="v"></output><i class="bar"><b></b></i></div>
      </div>
      <p class="ruler" aria-hidden="true">Grid: 1 square = 1 m</p>
      <div class="notes"><p class="note" role="status" hidden></p></div>
      <section class="sheet add-part" role="dialog" aria-label="Add part" data-testid="add-sheet" hidden>
        <header><h2>Add part</h2><button type="button" class="btn ghost close" aria-label="Close add part" data-testid="add-close">${ico("close")}</button></header>
        <div class="prims">${PRIMS.map((p) => `<button type="button" class="prim" data-prim="${p}" data-testid="part-prim-${p}" aria-label="${PRIM_LABEL[p]}">${svg(PRIM_ICON[p])}<span>${PRIM_LABEL[p]}</span></button>`).join("")}</div>
      </section>
    </div>
    <div class="strip">
      <div class="panel stacked" data-panel="parts">
        <button type="button" class="fold" data-testid="parts-toggle" aria-expanded="true" aria-controls="asset-parts"></button>
        <ul id="asset-parts" role="listbox" aria-label="Parts in this asset" data-testid="parts"></ul>
      </div>
      <div class="panel stacked" data-panel="groups">
        <button type="button" class="fold" data-testid="groups-toggle" aria-expanded="${!narrow}" aria-controls="asset-groups">Groups</button>
        <div id="asset-groups" class="numbers groups"${narrow ? " hidden" : ""}>
          <ul role="listbox" aria-label="Groups in this asset" data-testid="groups" class="glist"></ul>
          <div class="f"><label for="ag-new">New group</label><input id="ag-new" type="text" maxlength="32" spellcheck="false" autocomplete="off" aria-label="New group name" data-testid="group-name" placeholder="blades" /></div>
          <div class="f act"><button type="button" class="btn secondary" aria-label="Create group from selected part" data-testid="group-create">Create group</button></div>
          <div class="gform" data-testid="group-form" hidden>
            <div class="f"><label for="ag-rename">Name</label><input id="ag-rename" type="text" maxlength="32" spellcheck="false" autocomplete="off" aria-label="Group name" data-testid="group-rename" /></div>
            ${AXES.map((a, i) => fieldHtml(`ag-pivot-${i}`, `group-pivot-${a.toLowerCase()}`, `Group pivot ${a}`, `Pivot ${a}`)).join("")}
            <div class="f act wide"><button type="button" class="btn secondary" aria-label="Pivot to group centre" data-testid="pivot-centre">Pivot to centre</button><button type="button" class="btn secondary" aria-label="Pivot to part base" data-testid="pivot-base">Pivot to part base</button></div>
            <div class="wide" role="group" aria-label="Group movement" data-g="behavior"><div class="rows" data-testid="group-behaviors"></div>
              <div class="row"><button type="button" class="btn secondary" data-act="b-add" aria-label="Add movement" data-testid="group-behavior-add">Add movement</button></div></div>
            <div class="f act wide"><button type="button" class="btn secondary" aria-label="Delete group" data-testid="group-delete">Delete group</button></div>
          </div>
          <p class="field-err" role="alert" data-testid="group-error"></p>
        </div>
      </div>
      <div class="panel stacked" data-panel="part" hidden>
        <button type="button" class="fold" data-testid="numbers-toggle" aria-expanded="true" aria-controls="asset-numbers">Edit part</button>
        <div id="asset-numbers" class="numbers">
          <div class="f wide"><label for="af-shape">Shape</label><select id="af-shape" aria-label="Part shape" data-testid="part-shape">${PRIMS.map((p) => `<option value="${p}">${PRIM_LABEL[p]}</option>`).join("")}</select></div>
          <div class="f wide"><label for="af-group">Group</label><select id="af-group" aria-label="Part group" data-testid="part-group"></select></div>
          ${sizeF}${fieldHtml("af-seg", "field-segments", "Part segments", "Segments")}${posF}${rotF}
          <div class="f wide"><span class="lbl" id="af-col-l">Colour</span>
            <div class="swatches" role="group" aria-labelledby="af-col-l">${SWATCHES.map(([hex, name], i) => `<button type="button" class="swatch" style="background:${hex}" data-hex="${hex}" aria-label="Colour ${name}" aria-pressed="false" data-testid="swatch-${i}"></button>`).join("")}</div>
            <input id="af-hex" type="text" inputmode="text" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Part colour" data-testid="part-colour" placeholder="#aa8844" /></div>
          <p class="field-err" role="alert" data-testid="field-error"></p>
        </div>
      </div>
      <div class="panel stacked" data-panel="details">
        <button type="button" class="fold" data-testid="details-toggle" aria-expanded="true" aria-controls="asset-details">Save to library</button>
        <div id="asset-details" class="details">
          <p class="copy" data-testid="copy-banner" hidden>You are making your own copy (credit kept).</p>
          <div class="f lic"><label for="af-lic">Licence <a href="/library-terms" target="_blank" rel="noopener">draft terms</a></label><select id="af-lic" aria-label="Licence" data-testid="licence">${LICENCES.map(([v, l]) => `<option value="${v}"${v === "CC-BY-4.0" ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <ul class="problems" aria-label="Problems" data-testid="problems"></ul>
          <div class="result" data-testid="save-result" hidden>
            <p class="msg" role="status"></p>
            <div class="links"><a class="btn secondary" href="/studio" data-testid="place-in-world">Place in a world</a><a class="btn secondary" href="/library" data-testid="view-in-library">View in library</a></div>
          </div>
          <button type="button" class="btn secondary stop" data-testid="cancel-compile" hidden>Stop waiting</button>
        </div>
      </div>
    </div>
    <p class="sr-only" aria-live="polite" aria-atomic="true" data-testid="announcer"></p>
    <nav class="dock" role="toolbar" aria-label="Asset tools">
      <button type="button" class="tool primary" data-tool="add" data-testid="part-add" aria-label="Add part" aria-expanded="false">${ico("add")}<span class="lbl">Add part</span></button>
      <button type="button" class="tool" data-tool="duplicate" data-testid="tool-duplicate" aria-label="Duplicate">${ico("copy")}<span class="lbl">Duplicate</span></button>
      <button type="button" class="tool" data-tool="mirror" data-testid="part-mirror" aria-label="Mirror X">${ico("mirror")}<span class="lbl">Mirror X</span></button>
      <button type="button" class="tool" data-tool="delete" data-testid="tool-delete" aria-label="Delete">${ico("trash")}<span class="lbl">Delete</span></button>
      <button type="button" class="tool" data-tool="undo" data-testid="tool-undo" aria-label="Undo">${ico("undo")}<span class="lbl">Undo</span></button>
      <button type="button" class="tool" data-tool="redo" data-testid="tool-redo" aria-label="Redo">${ico("redo")}<span class="lbl">Redo</span></button>
      <button type="button" class="tool" data-tool="preview" data-testid="tool-preview" aria-label="Preview motion" aria-pressed="false">${ico("play")}<span class="lbl">Motion</span></button>
    </nav>`;
  const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const stage = q("div.stage"), nameEl = q<HTMLInputElement>(".title"), statusEl = q(".save"), saveBtn = q<HTMLButtonElement>("[data-testid=save-asset]"), noteEl = q(".note"), liveEl = q(".sr-only");
  const list = q<HTMLElement>("#asset-parts"), partPanel = q("[data-panel=part]"), errEl = q("[data-testid=field-error]"), sheet = q("[data-testid=add-sheet]"), addBtn = q("[data-tool=add]");
  const problemsEl = q("[data-testid=problems]"), resultEl = q("[data-testid=save-result]"), stopBtn = q<HTMLButtonElement>("[data-testid=cancel-compile]"), copyEl = q("[data-testid=copy-banner]"), licEl = q<HTMLSelectElement>("#af-lic"), hexEl = q<HTMLInputElement>("#af-hex"), shapeEl = q<HTMLSelectElement>("#af-shape");

  const model = new AssetModel(emptyDoc());
  let postId: string | null = null;
  let loadedKey: string | null = null;
  let mine = true; // false while the document belongs to someone else: the first save makes a copy
  let serverIssues: string[] = [];
  let scene: { viewer: SharedViewer; world: AssetScene; lease: ReturnType<SharedViewer["lend"]> } | null = null;
  let saving: AbortController | null = null;
  let loading = false;

  // --- messages
  let noteTimer = 0;
  const note = (msg: string, tone: "info" | "warn" = "info", action?: { label: string; run(): void }) => {
    clearTimeout(noteTimer);
    noteEl.hidden = !msg;
    noteEl.dataset.tone = tone;
    noteEl.replaceChildren(document.createTextNode(msg));
    if (msg && action) { const b = document.createElement("button"); b.type = "button"; b.className = "btn secondary"; b.textContent = action.label; b.onclick = action.run; noteEl.append(b); }
    if (msg && tone === "info" && !action) noteTimer = window.setTimeout(() => (noteEl.hidden = true), 5000);
  };
  const say = (m: string) => { liveEl.textContent = ""; window.setTimeout(() => (liveEl.textContent = m), 30); };
  const status = (state: string, detail = "") => { statusEl.dataset.state = state; statusEl.textContent = detail || STATE_TEXT[state] || ""; };

  // --- the on-device draft (an unsaved or unsynced document survives a reload)
  const draftKey = () => `asset:${postId ?? "new"}`;
  let draftTimer = 0;
  const persist = () => {
    clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => writeDraft(draftKey(), { doc: JSON.stringify(model.doc), savedAt: Date.now(), synced: false, ...(postId ? { postId } : {}) }), 400);
  };
  const flushDraft = () => { if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; writeDraft(draftKey(), { doc: JSON.stringify(model.doc), savedAt: Date.now(), synced: false, ...(postId ? { postId } : {}) }); } };

  // --- fields: built once; update in place so typing is never interrupted
  type Fld = { f: NumField; row: HTMLElement; input: HTMLInputElement; hint: HTMLElement; label: string };
  const fields: Fld[] = [];
  for (let i = 0; i < 3; i++) fields.push({ f: { kind: "size", i }, ...bits(`af-size-${i}`), label: `Part size ${AXES[i]}` });
  fields.push({ f: { kind: "segments" }, ...bits("af-seg"), label: "Part segments" });
  for (const kind of ["pos", "rot"] as const) for (let i = 0; i < 3; i++) fields.push({ f: { kind, i }, ...bits(`af-${kind}-${i}`), label: `Part ${kind === "pos" ? "position" : "rotation"} ${AXES[i]}` });
  function bits(id: string) { const input = q<HTMLInputElement>(`#${id}`); return { input, row: input.closest<HTMLElement>(".f")!, hint: input.parentElement!.querySelector<HTMLElement>("small")! }; }
  const valueOf = (f: NumField, p: NonNullable<AssetModel["part"]>): number => (f.kind === "size" ? p.size[f.i]! : f.kind === "pos" ? p.pos[f.i]! : f.kind === "rot" ? p.rot[f.i]! : (p.segments ?? { cylinder: 12, sphere: 12, cone: 12, prism: 3, box: 0 }[p.prim]));
  const byInput = (el: EventTarget | null) => fields.find((x) => x.input === el);
  const apply = (x: Fld, v: number) => model.set(x.f, v);
  const numbers = q("#asset-numbers");
  numbers.addEventListener("input", (e) => {
    const x = byInput(e.target);
    if (!x) return;
    const p = parseNumber(x.input.value, rangeOf(x.f), x.label);
    if (p.value !== null && !p.message) apply(x, p.value); // while typing: apply what is already valid, say nothing
  });
  numbers.addEventListener("change", (e) => {
    const x = byInput(e.target);
    if (!x) return;
    const p = parseNumber(x.input.value, rangeOf(x.f), x.label);
    errEl.textContent = p.message ?? "";
    if (p.value !== null) apply(x, p.value);
    const part = model.part;
    if (part) x.input.value = fmt(valueOf(x.f, part));
    if (p.value !== null) say(`${x.label} ${fmt(p.value)}`);
  });
  numbers.addEventListener("keydown", (e) => e.stopPropagation());
  shapeEl.addEventListener("change", () => { model.prim(shapeEl.value as Prim); say(`Shape ${shapeEl.value}`); });
  numbers.querySelector(".swatches")!.addEventListener("click", (e) => {
    const hex = (e.target as Element).closest<HTMLElement>("[data-hex]")?.dataset.hex;
    if (hex) { model.colour(hex); errEl.textContent = ""; say(`Colour ${hex}`); }
  });
  const commitHex = () => {
    const h = normaliseHex(hexEl.value);
    if (!h) { errEl.textContent = "Part colour must look like #aa8844."; hexEl.setAttribute("aria-invalid", "true"); return; }
    errEl.textContent = "";
    hexEl.removeAttribute("aria-invalid");
    model.colour(h);
    hexEl.value = h;
  };
  hexEl.addEventListener("change", commitHex);
  hexEl.addEventListener("input", () => { const h = normaliseHex(hexEl.value); if (h && hexEl.value.startsWith("#")) { errEl.textContent = ""; hexEl.removeAttribute("aria-invalid"); model.colour(h); } });

  // --- the parts list: a listbox (aria-selected, arrows, Home/End, Enter or Space selects, Delete deletes)
  let listSig = "";
  const rowEl = (id: string) => list.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  const focusRow = (id: string) => { const r = rowEl(id); r?.focus(); r?.scrollIntoView?.({ block: "nearest" }); };
  list.addEventListener("click", (e) => { const id = (e.target as Element).closest<HTMLElement>("[role=option]")?.dataset.id; if (id) model.select(id); });
  list.addEventListener("focusin", (e) => { for (const r of list.querySelectorAll<HTMLElement>("[role=option]")) r.tabIndex = r === e.target ? 0 : -1; });
  list.addEventListener("keydown", (e) => {
    const li = (e.target as Element).closest<HTMLElement>("[role=option]");
    if (!li) return;
    const all = [...list.querySelectorAll<HTMLElement>("[role=option]")], at = all.indexOf(li), id = li.dataset.id!;
    const go = (n: number) => all[Math.max(0, Math.min(all.length - 1, n))]?.focus();
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Enter" || e.key === " ") model.select(id);
    else if (e.key === "Delete" || e.key === "Backspace") { const next = all[at + 1] ?? all[at - 1]; del(id); if (next) focusRow(next.dataset.id!); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const partName = (id: string | null) => id ?? "part";
  const del = (id = model.selected) => { const n = partName(id); if (model.remove(id).ok) say(`Deleted ${n}`); };

  // --- groups: a list (listbox), a create row, and the form of the selected group (name, pivot, movement). Movement uses the world studio's form rows and serialiser (kit.ts, props.ts).
  const glist = q<HTMLElement>(".glist"), gform = q("[data-testid=group-form]"), gerr = q("[data-testid=group-error]"), gnew = q<HTMLInputElement>("#ag-new"), grename = q<HTMLInputElement>("#ag-rename");
  const gbeh = q<HTMLElement>("[data-g=behavior]"), grows = q<HTMLElement>(".rows"), groupSel = q<HTMLSelectElement>("#af-group"), gbody = q("#asset-groups");
  const pivots = [0, 1, 2].map((i) => q<HTMLInputElement>(`#ag-pivot-${i}`));
  /** Show an edit's refusal, or say what it did when it did more than asked (a group left empty is removed). */
  const groupResult = (r: Edit, said = "") => { gerr.textContent = r.ok ? "" : r.message; if (r.ok) { const m = r.message ?? said; if (m) say(m); if (r.message && said) note(r.message, "info"); } };
  let behSig = "", gsig = "";
  glist.addEventListener("click", (e) => { const id = (e.target as Element).closest<HTMLElement>("[role=option]")?.dataset.id; if (id) model.selectGroup(id); });
  glist.addEventListener("keydown", (e) => {
    const li = (e.target as Element).closest<HTMLElement>("[role=option]");
    if (!li) return;
    const all = [...glist.querySelectorAll<HTMLElement>("[role=option]")], at = all.indexOf(li);
    if (e.key === "ArrowDown") all[Math.min(all.length - 1, at + 1)]?.focus();
    else if (e.key === "ArrowUp") all[Math.max(0, at - 1)]?.focus();
    else if (e.key === "Enter" || e.key === " ") model.selectGroup(li.dataset.id!);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const create = () => { const r = model.createGroup(gnew.value); groupResult(r, r.ok ? `Created group ${model.selectedGroup}` : ""); if (r.ok) gnew.value = ""; };
  q("[data-testid=group-create]").addEventListener("click", create);
  gnew.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") create(); });
  grename.addEventListener("keydown", (e) => e.stopPropagation());
  grename.addEventListener("change", () => { const r = model.renameGroup(grename.value); groupResult(r, r.ok ? `Group is now ${model.selectedGroup}` : ""); grename.value = model.selectedGroup ?? ""; });
  pivots.forEach((el, i) => {
    el.addEventListener("keydown", (e) => e.stopPropagation());
    el.addEventListener("input", () => { const p = parseNumber(el.value, posRange(), `Group pivot ${AXES[i]}`); if (p.value !== null && !p.message) model.pivot(i, p.value); });
    el.addEventListener("change", () => { const p = parseNumber(el.value, posRange(), `Group pivot ${AXES[i]}`); gerr.textContent = p.message ?? ""; if (p.value !== null) model.pivot(i, p.value); const g = model.groupDoc; if (g) el.value = fmt(g.pivot[i]!); });
  });
  q("[data-testid=pivot-centre]").addEventListener("click", () => groupResult(model.pivotCentre(), "Pivot at the group centre"));
  q("[data-testid=pivot-base]").addEventListener("click", () => groupResult(model.pivotBase(), "Pivot at the part base"));
  q("[data-testid=group-delete]").addEventListener("click", () => { const id = model.selectedGroup; groupResult(model.deleteGroup(), `Deleted group ${id}`); });
  const setMovement = (list: ReturnType<typeof readBehaviors>, typing: boolean) => { const r = model.behavior(serialiseBehaviors(list), undefined, typing); groupResult(r); };
  gbeh.addEventListener("keydown", (e) => e.stopPropagation());
  gbeh.addEventListener("input", (e) => { const t = e.target as HTMLElement; if (t instanceof HTMLInputElement) setMovement(readBehaviors(gbeh), true); });
  gbeh.addEventListener("change", (e) => { const t = e.target as HTMLElement; if (t instanceof HTMLSelectElement) { if (t.dataset.f === "kind") resetValueOnKind(t); setMovement(readBehaviors(gbeh), false); } });
  gbeh.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    const list = readBehaviors(gbeh);
    if (b.dataset.act === "b-add") list.push(newBehavior()); else list.splice(Number(b.dataset.i), 1);
    setMovement(list, false);
  });
  groupSel.addEventListener("change", () => { groupResult(model.group(groupSel.value || null), groupSel.value ? `Part is in group ${groupSel.value}` : "Part is in no group"); render(); });
  const renderGroups = () => {
    const doc = model.doc, g = model.groupDoc;
    q(".fold[data-testid=groups-toggle]").textContent = `Groups (${doc.groups.length})`;
    const rows = doc.groups.map((x) => ({ id: x.id, n: doc.parts.filter((p) => p.group === x.id).length, b: x.behavior ?? "" }));
    const sig = JSON.stringify(rows);
    if (sig !== gsig) {
      gsig = sig;
      const had = glist.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
      glist.innerHTML = rows.length ? rows.map((r) => `<li role="option" data-id="${esc(r.id)}" data-testid="group-row" aria-selected="false" tabindex="-1"><span class="nm">${esc(r.id)} <em>${r.n} part${r.n === 1 ? "" : "s"}</em></span><span class="ti">${esc(r.b || "still")}</span></li>`).join("") : `<li class="empty" aria-hidden="true">No groups yet. Select a part, then Create group.</li>`;
      if (had) glist.querySelector<HTMLElement>(`[data-id="${CSS.escape(had)}"]`)?.focus();
    }
    const all = [...glist.querySelectorAll<HTMLElement>("[role=option]")], active = all.find((r) => r.dataset.id === model.selectedGroup) ?? all[0];
    for (const r of all) { r.setAttribute("aria-selected", String(r.dataset.id === model.selectedGroup)); if (!glist.contains(document.activeElement)) r.tabIndex = r === active ? 0 : -1; }
    q<HTMLButtonElement>("[data-testid=group-create]").disabled = !model.part || doc.groups.length >= 8;
    gform.hidden = !g;
    if (!g) { behSig = ""; return; }
    if (document.activeElement !== grename) grename.value = g.id;
    pivots.forEach((el, i) => { if (document.activeElement !== el) el.value = fmt(g.pivot[i]!); const r = posRange(); el.min = String(r.min); el.max = String(r.max); el.step = String(r.step); el.closest(".f")!.querySelector("small")!.textContent = hintOf(r); });
    q<HTMLButtonElement>("[data-testid=pivot-base]").disabled = model.part?.group !== g.id;
    const bs = behaviorForms(g.behavior), next = JSON.stringify([g.id, g.behavior ?? ""]);
    gbeh.querySelector<HTMLButtonElement>("[data-act=b-add]")!.disabled = bs.length >= MAX_BEHAVIORS;
    if (next !== behSig && !typingIn(gbody)) { behSig = next; rebuild(grows, () => { grows.innerHTML = bs.map((b, i) => behaviorRow(b, i, "group-behavior")).join(""); }); }
    // the select in the part form
    const opts = ["", ...doc.groups.map((x) => x.id)], want = opts.join("|");
    if (groupSel.dataset.sig !== want) { groupSel.dataset.sig = want; groupSel.innerHTML = opts.map((o) => `<option value="${esc(o)}">${o ? esc(o) : "None"}</option>`).join(""); }
    groupSel.value = model.part?.group ?? "";
  };

  // --- dock and sheet
  const togglePreview = () => {
    const w = scene?.world;
    if (!w) return;
    if (w.previewing) { w.stopMotion(); say("Preview stopped"); render(); return; }
    const n = w.startMotion();
    if (!n) note("Give a group a movement first, then preview.", "warn");
    else { say(`Previewing ${n} moving group${n === 1 ? "" : "s"}`); if (matchMedia("(prefers-reduced-motion: reduce)").matches) note("Reduced motion is on, so the preview shows the rest pose.", "info"); }
    render();
  };
  const setSheet = (open: boolean) => { sheet.hidden = !open; addBtn.setAttribute("aria-expanded", String(open)); if (open) sheet.querySelector<HTMLElement>(".prim")!.focus(); };
  const act = (r: { ok: boolean; message?: string; id?: string }, said: string) => { if (r.ok) { if (said) say(said); } else note(r.message ?? "", "warn"); };
  q(".dock").addEventListener("click", (e) => {
    const t = (e.target as Element).closest<HTMLElement>("[data-tool]")?.dataset.tool;
    if (t === "add") setSheet(sheet.hidden === true);
    else if (t === "duplicate") { const r = model.duplicate(); act(r, r.ok ? `Duplicated, now ${partName(model.selected)}` : ""); }
    else if (t === "mirror") { const r = model.mirror(); act(r, r.ok ? `Mirrored, now ${partName(model.selected)}` : ""); }
    else if (t === "delete") del();
    else if (t === "undo") { const l = model.undo(); say(l ? `Undone: ${l}` : "Nothing to undo"); }
    else if (t === "preview") togglePreview();
    else if (t === "redo") { const l = model.redo(); say(l ? `Redone: ${l}` : "Nothing to redo"); }
  });
  sheet.addEventListener("click", (e) => {
    const t = e.target as Element;
    const p = t.closest<HTMLElement>("[data-prim]")?.dataset.prim as Prim | undefined;
    if (p) { const r = model.add(p, model.part?.colour); act(r, r.ok ? `Added ${PRIM_LABEL[p]} as ${partName(model.selected)}` : ""); if (r.ok) setSheet(false); }
    else if (t.closest(".close")) { setSheet(false); addBtn.focus(); }
  });
  host.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.hidden) { setSheet(false); addBtn.focus(); return; }
    if (e.key === "Escape" && scene?.world.previewing) { scene.world.stopMotion(); say("Preview stopped"); render(); return; }
    const tag = (e.target as Element).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); const l = e.shiftKey ? model.redo() : model.undo(); say(l ? `${e.shiftKey ? "Redone" : "Undone"}: ${l}` : "Nothing to do"); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); model.redo(); }
  });
  for (const f of host.querySelectorAll<HTMLElement>(".fold")) f.addEventListener("click", () => { const open = f.getAttribute("aria-expanded") !== "true"; f.setAttribute("aria-expanded", String(open)); document.getElementById(f.getAttribute("aria-controls")!)!.hidden = !open; });
  nameEl.addEventListener("input", () => model.rename(nameEl.value));

  // --- render
  const meters = () => {
    const m = model.meter;
    for (const [id, value, max] of [["triangles", m.triangles, m.maxTriangles], ["parts", m.parts, m.maxParts], ["draws", m.drawCalls, m.maxDrawCalls]] as const) {
      const el = q(`[data-testid=meter-${id}]`);
      el.dataset.value = String(value);
      el.dataset.max = String(max);
      el.dataset.state = value > max ? "over" : value >= max * 0.8 ? "warn" : "ok";
      el.querySelector(".v")!.textContent = `${value.toLocaleString("en")} / ${max.toLocaleString("en")}`;
      el.querySelector<HTMLElement>(".bar b")!.style.width = `${Math.min(100, (value / max) * 100)}%`;
    }
    q(".meters").dataset.state = m.state;
  };
  const render = () => {
    const doc = model.doc, sel = model.part;
    host.dataset.parts = String(doc.parts.length);
    host.dataset.selected = model.selected ?? "";
    if (document.activeElement !== nameEl) nameEl.value = doc.name;
    meters();
    // list
    q(".fold[data-testid=parts-toggle]").textContent = `Parts (${doc.parts.length})`;
    const rows = doc.parts.map((p) => ({ id: p.id, prim: p.prim, colour: p.colour, tri: partTriangles(p), group: p.group }));
    const sig = JSON.stringify(rows);
    if (sig !== listSig) {
      listSig = sig;
      const had = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
      list.innerHTML = rows.length ? rows.map((r) => `<li role="option" data-id="${esc(r.id)}" data-testid="part-row" aria-selected="false" tabindex="-1"><span class="nm"><i class="dot" style="background:${esc(r.colour)}"></i>${esc(r.id)} <em>${PRIM_LABEL[r.prim]}${r.group ? ` \u00b7 ${esc(r.group)}` : ""}</em></span><span class="ti">${r.tri} tri</span></li>`).join("") : `<li class="empty" aria-hidden="true">No parts yet. Tap Add part.</li>`;
      if (had) rowEl(had)?.focus();
    }
    const all = [...list.querySelectorAll<HTMLElement>("[role=option]")];
    const active = all.find((r) => r.dataset.id === model.selected) ?? all[0];
    for (const r of all) { r.setAttribute("aria-selected", String(r.dataset.id === model.selected)); if (!list.contains(document.activeElement)) r.tabIndex = r === active ? 0 : -1; }
    renderGroups();
    // part form
    partPanel.hidden = !sel;
    if (sel) {
      shapeEl.value = sel.prim;
      const names = SIZE_NAMES[sel.prim];
      for (const x of fields) {
        const shown = x.f.kind === "size" ? x.f.i < names.length : x.f.kind === "segments" ? sel.prim !== "box" : true;
        x.row.hidden = !shown;
        if (!shown) continue;
        const lbl = x.f.kind === "size" ? `Size ${AXES[x.f.i]} (${names[x.f.i]!.toLowerCase()})` : x.f.kind === "segments" ? "Segments" : x.f.kind === "pos" ? `Position ${AXES[x.f.i]}` : `Rotation ${AXES[x.f.i]}`;
        x.row.querySelector("label")!.textContent = lbl;
        if (document.activeElement !== x.input) x.input.value = fmt(valueOf(x.f, sel));
        const r = rangeOf(x.f);
        x.input.min = String(r.min); x.input.max = String(r.max); x.input.step = String(r.step);
        x.hint.textContent = hintOf(r);
      }
      if (document.activeElement !== hexEl) { hexEl.value = sel.colour; hexEl.removeAttribute("aria-invalid"); }
      for (const b of numbers.querySelectorAll<HTMLElement>("[data-hex]")) b.setAttribute("aria-pressed", String(b.dataset.hex === sel.colour));
    }
    for (const b of host.querySelectorAll<HTMLButtonElement>(".dock [data-tool]")) {
      const t = b.dataset.tool;
      if (t === "preview") { const on = !!scene?.world.previewing; b.setAttribute("aria-pressed", String(on)); b.disabled = !on && !doc.groups.some((x) => x.behavior); continue; }
      b.disabled = (t === "duplicate" || t === "mirror" || t === "delete") ? !sel : t === "undo" ? !model.canUndo : t === "redo" ? !model.canRedo : false;
    }
    // problems block Save
    const c = check(doc);
    const lines = [...(c.ok ? [] : c.problems.map((p) => p.message)), ...serverIssues];
    problemsEl.innerHTML = lines.map((l) => `<li>${esc(l)}</li>`).join("");
    problemsEl.hidden = lines.length === 0;
    host.dataset.valid = String(c.ok);
    saveBtn.disabled = !c.ok || !!saving || loading;
    saveBtn.setAttribute("aria-disabled", String(saveBtn.disabled));
    copyEl.hidden = mine;
  };
  model.on(() => { serverIssues = []; const was = !!scene?.world.previewing; scene?.world.sync(); if (was && !scene?.world.previewing) say("Preview stopped because the asset changed"); render(); if (!loading) persist(); });

  // --- save
  const showOutcome = (o: Outcome) => {
    status(o.status);
    resultEl.hidden = false;
    const msg = resultEl.querySelector(".msg")!;
    const links = resultEl.querySelector<HTMLElement>(".links")!;
    links.hidden = o.status !== "ok";
    msg.textContent = o.status === "ok" ? `Saved to the library${o.derived ? " as your own copy" : ""}. Compile ok.` : o.status === "failed" ? `Compile failed: ${o.message}` : o.status === "timeout" ? "Still compiling. It is saved; check the library later." : "Stopped waiting. It keeps compiling; check the library later.";
    if (o.status === "failed") msg.setAttribute("data-error", "compile");
  };
  const doSave = async () => {
    const c = check(model.doc);
    if (!c.ok || saving) { render(); return; }
    saving = new AbortController();
    serverIssues = [];
    resultEl.hidden = true;
    stopBtn.hidden = true;
    render();
    try {
      const o = await saveAsset({
        api, doc: c.doc, postId, licence: licEl.value, signal: saving.signal,
        onStage: (s: Stage) => { status(s); stopBtn.hidden = s !== "compiling"; },
        onPost: (id) => { if (id !== postId) { const old = draftKey(); postId = id; moveDraft(old, draftKey()); history.replaceState(history.state, "", `/studio/asset/${encodeURIComponent(id)}${location.search}`); mine = true; loadedKey = id; } },
      });
      writeDraft(draftKey(), { doc: JSON.stringify(model.doc), savedAt: Date.now(), synced: true, ...(postId ? { postId } : {}) });
      mine = true; // saved: it is yours now (a copy, or your own asset)
      showOutcome(o);
    } catch (e) {
      const err = e instanceof SaveError ? e : new SaveError("other", "Something went wrong. Try again.");
      status("error", err.message);
      if (err.kind === "invalid") serverIssues = issueLines(c.doc, err.issues);
      else { resultEl.hidden = false; resultEl.querySelector(".msg")!.textContent = err.message; resultEl.querySelector<HTMLElement>(".links")!.hidden = true; }
      flushDraft();
    } finally { saving = null; stopBtn.hidden = true; render(); }
  };
  saveBtn.addEventListener("click", () => void doSave());
  stopBtn.addEventListener("click", () => saving?.abort());

  // --- open: a new asset, a draft, or an existing asset (yours to edit, or someone else's to copy)
  const open = async () => {
    const r = assetRoute(location.pathname);
    const key = r.page ? r.postId ?? "new" : "new";
    if (key === loadedKey) return;
    loadedKey = key;
    postId = key === "new" ? null : key;
    mine = true;
    serverIssues = [];
    resultEl.hidden = true;
    loading = true;
    status("idle");
    const local = readDraft(draftKey());
    let doc: AssetDoc | null = null, recovered = false;
    const fromLocal = (): AssetDoc | null => { try { const d = JSON.parse(local!.doc) as AssetDoc; return check(d).ok || Array.isArray(d.parts) ? d : null; } catch { return null; } };
    if (postId) {
      const me = await api.signedIn();
      if (!me) { note("You are not signed in. Sign in to open this asset.", "warn", { label: "Sign in", run: () => { rememberReturn(); location.href = "/login"; } }); }
      try {
        const [d, editable] = await Promise.all([api.get(assetIdOf(postId)), api.canEdit(postId)]);
        doc = d.doc;
        mine = !!me && editable;
        if (!mine) note("You are making your own copy (credit kept). Saving creates a new asset; the original is not changed.", "info");
        if (local && !local.synced && local.doc !== JSON.stringify(doc)) { const l = fromLocal(); if (l) { doc = l; recovered = true; } }
      } catch (e) {
        mine = false;
        const l = local && fromLocal();
        if (l) { doc = l; recovered = true; } else note(e instanceof SaveError ? e.message : "Could not open this asset.", "warn");
      }
    } else if (local) { const l = fromLocal(); if (l) { doc = l; recovered = true; } }
    model.load(doc ?? emptyDoc());
    loading = false;
    if (recovered) note("Recovered the draft saved on this device.", "info", { label: "Start over", run: () => { writeDraft(draftKey(), { doc: JSON.stringify(emptyDoc()), savedAt: Date.now(), synced: false }); model.load(emptyDoc()); note(""); } });
    else if (!postId && !doc) status("idle");
    render();
    scene?.world.sync();
  };

  // --- activation: the canvas is only ours while the page is shown
  const activate = async () => {
    if (scene) { await Promise.resolve(); await open(); render(); return; } // shown again, maybe for another asset: the URL has been written by now
    const viewer = await deps.viewer;
    if (host.hidden || scene) return;
    const lease = viewer.lend(stage);
    lease.canvas.tabIndex = 0;
    lease.canvas.setAttribute("aria-label", "Asset view. Everything here can also be done with the Parts list, the number fields and the buttons below.");
    scene = { viewer, lease, world: new AssetScene(lease, model) };
    await open();
    scene?.world.sync();
    render();
  };
  const deactivate = () => {
    if (!scene) return;
    flushDraft();
    setSheet(false);
    scene.lease.canvas.removeAttribute("tabindex");
    scene.lease.canvas.removeAttribute("aria-label");
    scene.world.destroy();
    scene.lease.release();
    scene = null;
  };
  window.addEventListener("pagehide", flushDraft);
  window.addEventListener("trigram:page", (e) => { if ((e as CustomEvent<string>).detail === "studio-asset") { host.hidden = false; void activate(); } else deactivate(); });
  render();
  if (!host.hidden) void activate();
}
