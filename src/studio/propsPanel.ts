// The Properties panel (TRI-67): movement, tap action, sounds and colours of the selected object, from the viewer's vocabularies (ADR-0010) with no free text.
// Each field writes one override string on the instance (`editor.setProp`); "Use asset default" removes it. The asset's own declarations are shown in words above each field.
import { audition } from "./audition";
import type { Editor } from "./editor";
import { esc, fold, options, rebuild, typingIn } from "./kit";
import { assetKey, type SceneInstance } from "./model";
import {
  AXES, KINDS, MAX_BEHAVIORS, RANGES, SAMPLES, SOUNDS, EFFECTS, SWATCHES, ambientForm, behaviorForms, declaredBy, materialNames, nearForm, newAmbient, newBehavior, newNear, normaliseHex,
  serialiseAmbient, serialiseBehaviors, serialiseNear, serialiseTap, tapForm, type BehaviorForm, type BehaviorKind, type Declared, type PropKey, type Range,
} from "./props";
import { panels, type StudioContext } from "./registry";
import type { SampleName } from "../audio/declare";
import type { SoundName, Effect } from "../feed/tap";

let force = false; // a select or button was used: rebuild even if a field still holds focus (it is not being typed in)
let open = !matchMedia("(max-width: 600px)").matches;
const num = (id: string, label: string, r: Range, v: number, extra = "") => `<label class="f">${esc(label)} (${esc(r.unit)})<input type="number" inputmode="decimal" min="${r.min}" max="${r.max}" step="${r.step}" value="${v}" ${extra} data-testid="${id}" /></label>`;
const sel = (id: string, label: string, list: readonly string[], v: string, none?: string, extra = "") => `<label class="f">${esc(label)}<select ${extra} data-testid="${id}">${options(list, v, none)}</select></label>`;
const def = (d: string[]) => `<p class="def">Asset default: ${d.length ? d.map((x) => `<b>${esc(x)}</b>`).join("; ") : "none"}</p>`;
const resetBtn = (key: PropKey, on: boolean) => `<button type="button" class="btn secondary" data-act="reset" data-key="${key}" data-testid="reset-${key}" aria-label="Use asset default for ${esc(LABEL[key])}"${on ? "" : " disabled"}>Use asset default</button>`;
const LABEL: Record<PropKey, string> = { behavior: "movement", tap: "tap action", ambient: "ambient sound", near: "nearby sound" };

function view(inst: SceneInstance, declared: Declared | null, slots: string[], loaded: boolean): string {
  const d = declared ?? { behavior: [], tap: [], ambient: [], near: [] };
  const noModel = loaded ? "" : `<p class="def">The model is still loading, so its own movement and sounds are not shown yet.</p>`;
  const bs = behaviorForms(inst.behavior);
  const brow = (b: BehaviorForm, i: number) => `<div class="row" data-row="${i}">
      ${sel(`prop-behavior-kind-${i}`, "Movement", KINDS, b.kind, undefined, `aria-label="Movement ${i + 1}: kind" data-f="kind"`)}
      ${sel(`prop-behavior-axis-${i}`, "Axis", AXES, b.axis, undefined, `aria-label="Movement ${i + 1}: axis" data-f="axis"`)}
      ${num(`prop-behavior-value-${i}`, RANGES[b.kind].label, RANGES[b.kind], b.value, `aria-label="Movement ${i + 1}: ${RANGES[b.kind].label.toLowerCase()}" data-f="value"`)}
      ${b.kind === "spin" ? "" : num(`prop-behavior-period-${i}`, RANGES.period.label, RANGES.period, b.period, `aria-label="Movement ${i + 1}: period" data-f="period"`)}
      <button type="button" class="btn secondary" data-act="b-del" data-i="${i}" aria-label="Remove movement ${i + 1}" data-testid="prop-behavior-del-${i}">Remove</button></div>`;
  const tap = tapForm(inst.tap);
  const amb = ambientForm(inst.ambient);
  const near = nearForm(inst.near);
  return `<div class="group" role="group" aria-label="Movement" data-g="behavior"><h3>Movement</h3>${def(d.behavior)}
      ${bs.length ? `<p class="def">Your movement is added to the asset's own.</p>` : ""}${bs.map(brow).join("")}
      <div class="row"><button type="button" class="btn secondary" data-act="b-add" data-testid="prop-behavior-add" aria-label="Add movement"${bs.length >= MAX_BEHAVIORS ? " disabled" : ""}>Add movement</button>${resetBtn("behavior", inst.behavior !== undefined)}</div></div>
    <div class="group" role="group" aria-label="Tap action" data-g="tap"><h3>Tap action</h3>${def(d.tap)}
      <div class="row">${sel("prop-tap-sound", "Sound", SOUNDS, tap.sound ?? "", "none", 'aria-label="Tap sound" data-f="sound"')}${sel("prop-tap-effect", "Effect", EFFECTS, tap.effect ?? "", "none", 'aria-label="Tap effect" data-f="effect"')}${sel("prop-tap-hold", "Held loop", SAMPLES, tap.hold ?? "", "none", 'aria-label="Held loop" data-f="hold"')}</div>
      <div class="row"><button type="button" class="btn secondary" data-act="pv-tap" data-testid="preview-tap" aria-label="Preview tap sound"${tap.sound ? "" : " disabled"}>Preview</button>${resetBtn("tap", inst.tap !== undefined)}</div></div>
    <div class="group" role="group" aria-label="Ambient sound" data-g="ambient"><h3>Ambient sound</h3>${def(d.ambient)}
      <div class="row">${sel("prop-ambient-sample", "Loop", SAMPLES, amb?.sample ?? "", "none", 'aria-label="Ambient loop" data-f="sample"')}
      <label class="f">Volume<input type="range" min="${RANGES.gain.min}" max="${RANGES.gain.max}" step="${RANGES.gain.step}" value="${amb?.gain ?? 0.6}" aria-label="Ambient volume" data-f="gain" data-testid="prop-ambient-gain"${amb ? "" : " disabled"} /></label>
      ${num("prop-ambient-radius", RANGES.radius.label, RANGES.radius, amb?.radius ?? 12, `aria-label="Ambient radius" data-f="radius"${amb ? "" : " disabled"}`)}</div>
      <div class="row"><button type="button" class="btn secondary" data-act="pv-ambient" data-testid="preview-ambient" aria-label="Preview ambient sound"${amb ? "" : " disabled"}>Preview</button>${resetBtn("ambient", inst.ambient !== undefined)}</div></div>
    <div class="group" role="group" aria-label="Nearby sound" data-g="near"><h3>Nearby sound</h3>${def(d.near)}
      <div class="row">${sel("prop-near-sound", "Sound", SOUNDS, near?.sound ?? "", "none", 'aria-label="Nearby sound" data-f="sound"')}
      ${num("prop-near-radius", RANGES.nearRadius.label, RANGES.nearRadius, near?.radius ?? 4, `aria-label="Nearby radius" data-f="radius"${near ? "" : " disabled"}`)}</div>
      <div class="row"><button type="button" class="btn secondary" data-act="pv-near" data-testid="preview-near" aria-label="Preview nearby sound"${near ? "" : " disabled"}>Preview</button>${resetBtn("near", inst.near !== undefined)}</div></div>
    <div class="group" role="group" aria-label="Colours" data-g="colours"><h3>Colours</h3>${noModel}
      ${slots.length ? slots.map((m, i) => { const cur = inst.colours[m]; return `<div class="slot" data-slot="${esc(m)}"><span class="def">${esc(m)}${cur ? "" : " (asset colour)"}</span>
        <div class="swatches" role="group" aria-label="Colour presets for ${esc(m)}">${SWATCHES.map((h, k) => `<button type="button" class="swatch" style="background:${h}" data-act="swatch" data-hex="${h}" aria-label="Set ${esc(m)} to ${h}" aria-pressed="${cur === h}" data-testid="swatch-${i}-${k}"></button>`).join("")}</div>
        <div class="row"><label class="f">Hex<input type="text" maxlength="7" value="${cur ?? ""}" placeholder="#aa8844" aria-label="Hex colour for ${esc(m)}" data-f="hex" data-testid="colour-hex-${i}" /></label>
        <input type="color" value="${cur ?? "#888888"}" aria-label="Pick a colour for ${esc(m)}" data-f="picker" data-testid="colour-pick-${i}" />
        <button type="button" class="btn secondary" data-act="swatch-reset" aria-label="Use asset colour for ${esc(m)}" data-testid="colour-reset-${i}"${cur ? "" : " disabled"}>Use asset colour</button></div></div>`; }).join("") : loaded ? `<p class="def">This asset has no named materials to recolour.</p>` : ""}
      </div>
    <p class="field-err" role="alert" data-testid="props-error"></p>`;
}

export function registerProperties(): void {
  let sig = "";
  let lastId: string | null = null;
  panels.register({
    id: "properties",
    order: 20,
    visible: (c) => !!c.editor.selected && !c.previewing(),
    render(el, c) {
      const ed = c.editor;
      const inst = ed.instance(ed.selected);
      if (!inst) return;
      if (!el.dataset.built) {
        el.dataset.built = "1";
        el.classList.add("stacked", "props");
        el.innerHTML = `${fold("studio-props", "Sound and animation", "props-toggle", open)}<div id="studio-props" class="body" data-testid="props-body"></div>`;
        el.querySelector(".fold")!.addEventListener("click", () => { open = !open; sig = ""; c.refresh(); });
        wire(el, c);
      }
      el.querySelector(".fold")!.setAttribute("aria-expanded", String(open));
      const body = el.querySelector<HTMLElement>(".body")!;
      body.hidden = !open;
      for (const k of ["behavior", "tap", "ambient", "near"] as const) body.dataset[k] = inst[k] ?? ""; // the stored strings, for tests and scripts
      const key = assetKey(inst);
      const model = c.model(key);
      const next = JSON.stringify([inst.id, inst.behavior, inst.tap, inst.ambient, inst.near, inst.colours, !!model]);
      const forced = force;
      force = false;
      if (next === sig || (!forced && typingIn(body) && lastId === inst.id)) return;
      sig = next;
      lastId = inst.id;
      rebuild(body, () => { body.innerHTML = open ? view(inst, model && declaredBy(model), model ? materialNames(model) : [], !!model) : ""; });
    },
  });
}

function wire(el: HTMLElement, c: StudioContext): void {
  const ed: Editor = c.editor;
  const err = (m: string) => { const e = el.querySelector<HTMLElement>(".field-err"); if (e) e.textContent = m; };
  const id = () => ed.selected;
  const group = (t: Element, g: string) => t.closest<HTMLElement>(`[data-g="${g}"]`)!;
  const val = (g: HTMLElement, f: string) => g.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-f="${f}"]`)?.value ?? "";
  const n = (g: HTMLElement, f: string, fallback: number) => { const v = val(g, f); return v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback; };
  const set = (key: PropKey, v: string | undefined, coalesce?: string) => {
    err("");
    if (!ed.setProp(id(), key, v, { coalesce })) return false;
    const name = LABEL[key][0]!.toUpperCase() + LABEL[key].slice(1);
    c.say(v === undefined ? `${name} back to the asset's default` : `${name} set: ${v}`);
    return true;
  };
  const readBehaviors = (g: HTMLElement): BehaviorForm[] => [...g.querySelectorAll<HTMLElement>("[data-row]")].map((r) => {
    const f = (k: string) => r.querySelector<HTMLInputElement>(`[data-f="${k}"]`)?.value ?? "";
    const kind = (KINDS as readonly string[]).includes(f("kind")) ? (f("kind") as BehaviorKind) : "spin";
    const num1 = (k: string, d: number) => (f(k).trim() !== "" && Number.isFinite(Number(f(k))) ? Number(f(k)) : d);
    return { kind, axis: (AXES as readonly string[]).includes(f("axis")) ? (f("axis") as "x") : "y", value: num1("value", newBehavior(kind).value), period: num1("period", 4) };
  });
  const apply = (t: HTMLElement, committed: boolean) => {
    const f = t.dataset.f;
    if (!f) return;
    if (t.closest('[data-g="behavior"]')) {
      const g = group(t, "behavior");
      // changing the kind starts from that kind's own default value: a spin's 30 degrees is not a bob's 30 metres
      if (f === "kind") { const row = t.closest<HTMLElement>("[data-row]")!; const k = (t as HTMLSelectElement).value as BehaviorKind; const v = row.querySelector<HTMLInputElement>('[data-f="value"]')!; v.value = String(newBehavior(k).value); }
      set("behavior", serialiseBehaviors(readBehaviors(g)), committed ? undefined : "prop-behavior");
    } else if (t.closest('[data-g="tap"]')) {
      const g = group(t, "tap");
      set("tap", serialiseTap({ sound: (val(g, "sound") || undefined) as SoundName | undefined, effect: (val(g, "effect") || undefined) as Effect | undefined, hold: (val(g, "hold") || undefined) as SampleName | undefined }));
    } else if (t.closest('[data-g="ambient"]')) {
      const g = group(t, "ambient");
      const sample = val(g, "sample") as SampleName | "";
      const cur = ambientForm(ed.instance(id())?.ambient) ?? newAmbient(sample || "wind");
      set("ambient", sample ? serialiseAmbient({ sample, gain: n(g, "gain", cur.gain), radius: n(g, "radius", cur.radius) }) : undefined, committed ? undefined : "prop-ambient");
    } else if (t.closest('[data-g="near"]')) {
      const g = group(t, "near");
      const sound = val(g, "sound") as SoundName | "";
      set("near", sound ? serialiseNear({ sound, radius: n(g, "radius", newNear().radius) }) : undefined, committed ? undefined : "prop-near");
    } else if (t.closest(".slot")) {
      const slot = t.closest<HTMLElement>(".slot")!.dataset.slot!;
      const raw = (t as HTMLInputElement).value;
      if (f === "hex") {
        const hex = raw.trim() === "" ? null : normaliseHex(raw);
        if (raw.trim() !== "" && !hex) { if (committed) err(`${raw} is not a colour. Use six hex digits such as #aa8844.`); return; }
        err("");
        if (ed.setColour(id(), slot, hex) && committed) c.say(hex ? `${slot} colour ${hex}` : `${slot} colour reset`);
      } else if (f === "picker") { err(""); ed.setColour(id(), slot, raw); }
    }
  };
  el.addEventListener("input", (e) => { const t = e.target as HTMLElement; if (t instanceof HTMLInputElement && t.type !== "text" ) apply(t, false); });
  el.addEventListener("change", (e) => { if ((e.target as HTMLElement).tagName === "SELECT") force = true; apply(e.target as HTMLElement, true); });
  el.addEventListener("keydown", (e) => e.stopPropagation()); // typing never reaches the canvas shortcuts
  el.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-act]");
    if (!b || (b as HTMLButtonElement).disabled) return;
    force = true;
    const g = (k: string) => b.closest<HTMLElement>(`[data-g="${k}"]`);
    const act = b.dataset.act;
    if (act === "reset") set(b.dataset.key as PropKey, undefined);
    else if (act === "b-add") { const gr = g("behavior")!; set("behavior", serialiseBehaviors([...readBehaviors(gr), newBehavior()])); }
    else if (act === "b-del") { const gr = g("behavior")!; const list = readBehaviors(gr); list.splice(Number(b.dataset.i), 1); set("behavior", serialiseBehaviors(list)); }
    else if (act === "pv-tap") { const s = val(g("tap")!, "sound") as SoundName; if (s) audition.effect(s); }
    else if (act === "pv-ambient") { const gr = g("ambient")!; const s = val(gr, "sample") as SampleName; if (s) audition.loop(s, n(gr, "gain", 0.6)); }
    else if (act === "pv-near") { const s = val(g("near")!, "sound") as SoundName; if (s) audition.effect(s); }
    else if (act === "swatch" || act === "swatch-reset") {
      const slot = b.closest<HTMLElement>(".slot")!.dataset.slot!;
      err("");
      if (ed.setColour(id(), slot, act === "swatch" ? b.dataset.hex! : null)) c.say(act === "swatch" ? `${slot} colour ${b.dataset.hex}` : `${slot} colour reset`);
    }
  });
}
