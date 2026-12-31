// The World panel (TRI-67): the world's music and sky. No selection needed. Sky presets stand for the lighting too: the viewer lights a world with its environment and the
// scene format carries only `sky` (colours and fog), so there is no separate light control (docs/studio.md).
import { audition } from "./audition";
import { esc, fold, options, rebuild, typingIn } from "./kit";
import { panels, type StudioContext } from "./registry";
import { MUSIC_MOODS, SKY_PRESETS, SEED_MAX, presetOf, presetSky, rerollSeed } from "./world";

let force = false; // a select or button was used: rebuild even if a field still holds focus (it is not being typed in)
let open = false;
const DEFAULT_MUSIC = { mood: "lofi", volume: 0.6, seed: 0 };

function view(c: StudioContext): string {
  const { sky, music } = c.editor.scene;
  const preset = presetOf(sky);
  return `<div class="group" role="group" aria-label="Music" data-g="music"><h3>Music</h3>
      <div class="row"><label class="f">Mood<select aria-label="Music mood" data-f="mood" data-testid="world-mood">${options(MUSIC_MOODS, music?.mood ?? "", "none")}</select></label>
      <label class="f">Volume<input type="range" min="0" max="1" step="0.05" value="${music?.volume ?? 0.6}" aria-label="Music volume" data-f="volume" data-testid="world-volume"${music ? "" : " disabled"} /></label>
      <label class="f">Seed (0 to ${SEED_MAX})<input type="number" min="0" max="${SEED_MAX}" step="1" value="${music?.seed ?? 0}" aria-label="Music seed" data-f="seed" data-testid="world-seed"${music ? "" : " disabled"} /></label></div>
      <div class="row"><button type="button" class="btn secondary" data-act="reroll" aria-label="Re-roll the seed" data-testid="world-reroll"${music ? "" : " disabled"}>Re-roll</button>
      <button type="button" class="btn secondary" data-act="music-play" aria-label="Preview music" data-testid="world-music-preview"${music ? "" : " disabled"}>Preview</button>
      <button type="button" class="btn secondary" data-act="music-stop" aria-label="Stop music" data-testid="world-music-stop">Stop</button></div>
      <p class="def">The same mood and seed always make the same tune.</p></div>
    <div class="group" role="group" aria-label="Sky" data-g="sky"><h3>Sky and light</h3>
      <div class="row" role="group" aria-label="Sky presets">${SKY_PRESETS.map((p) => `<button type="button" class="btn secondary preset" data-act="preset" data-id="${p.id}" aria-pressed="${preset === p.id}" aria-label="Sky preset ${p.label}" data-testid="sky-${p.id}">${p.label}</button>`).join("")}
      <button type="button" class="btn secondary preset" data-act="preset" data-id="" aria-pressed="${!sky}" aria-label="No sky" data-testid="sky-none">None</button></div>
      <div class="row"><label class="f">Top<input type="color" value="${sky?.top ?? "#5b9df0"}" aria-label="Sky top colour" data-f="top" data-testid="sky-top"${sky ? "" : " disabled"} /></label>
      <label class="f">Bottom<input type="color" value="${sky?.bottom ?? "#d9ecff"}" aria-label="Sky bottom colour" data-f="bottom" data-testid="sky-bottom"${sky ? "" : " disabled"} /></label>
      <label class="f">Fog<input type="range" min="0" max="1" step="0.05" value="${sky?.fog ?? 0}" aria-label="Fog" data-f="fog" data-testid="sky-fog"${sky ? "" : " disabled"} /></label></div>
      <p class="def" data-testid="sky-state" data-sky="${sky ? esc(`${sky.top},${sky.bottom},${sky.fog ?? 0}`) : ""}">${sky ? `${preset ? SKY_PRESETS.find((p) => p.id === preset)!.label : "Custom"} sky.` : "No sky: the plain studio background."} Lighting follows the sky; there is no separate light setting.</p></div>`;
}

export function registerWorld(): void {
  let sig = "";
  panels.register({
    id: "world",
    order: 30,
    visible: (c) => !c.previewing(),
    render(el, c) {
      if (!el.dataset.built) {
        el.dataset.built = "1";
        el.classList.add("stacked", "world");
        el.innerHTML = `${fold("studio-world", "World: music and sky", "world-toggle", open)}<div id="studio-world" class="body" data-testid="world-body"></div>`;
        el.querySelector(".fold")!.addEventListener("click", () => { open = !open; sig = ""; c.refresh(); });
        wire(el, c);
      }
      el.querySelector(".fold")!.setAttribute("aria-expanded", String(open));
      const body = el.querySelector<HTMLElement>(".body")!;
      body.hidden = !open;
      const next = JSON.stringify([c.editor.scene.sky, c.editor.scene.music, open]);
      const forced = force;
      force = false;
      if (next === sig || (!forced && typingIn(body))) return;
      sig = next;
      rebuild(body, () => { body.innerHTML = open ? view(c) : ""; });
    },
  });
}

function wire(el: HTMLElement, c: StudioContext): void {
  const ed = c.editor;
  const f = (k: string) => el.querySelector<HTMLInputElement>(`[data-f="${k}"]`)!;
  const music = () => {
    const mood = f("mood").value;
    if (!mood) return ed.setMusic(undefined) && (c.say("Music removed"), true);
    const cur = ed.scene.music ?? DEFAULT_MUSIC;
    const seed = Number(f("seed").value), volume = Number(f("volume").value);
    return ed.setMusic({ mood, volume: Number.isFinite(volume) ? volume : cur.volume, seed: Number.isFinite(seed) ? seed : cur.seed }, { coalesce: "music" });
  };
  const sky = () => ed.setSky({ top: f("top").value, bottom: f("bottom").value, fog: Number(f("fog").value) }, { coalesce: "sky" });
  el.addEventListener("input", (e) => {
    const k = (e.target as HTMLElement).dataset.f;
    if (k === "volume" || k === "seed") music();
    else if (k === "top" || k === "bottom" || k === "fog") sky();
  });
  el.addEventListener("change", (e) => {
    if ((e.target as HTMLElement).tagName === "SELECT") force = true;
    const k = (e.target as HTMLElement).dataset.f;
    if (k === "mood") { if (music()) c.say(`Music mood ${f("mood").value}`); }
    else if (k === "seed" || k === "volume") music();
  });
  el.addEventListener("keydown", (e) => e.stopPropagation());
  el.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-act]");
    if (!b || (b as HTMLButtonElement).disabled) return;
    force = true;
    const m = ed.scene.music;
    if (b.dataset.act === "preset") {
      const p = b.dataset.id ? presetSky(b.dataset.id) : undefined;
      if (ed.setSky(p)) c.say(p ? `Sky ${SKY_PRESETS.find((x) => x.id === b.dataset.id)!.label}` : "Sky removed");
    } else if (b.dataset.act === "reroll" && m) { if (ed.setMusic({ ...m, seed: rerollSeed(m.seed, Math.random()) })) c.say(`Seed ${ed.scene.music!.seed}`); }
    else if (b.dataset.act === "music-play" && m) { if (!audition.available) c.note("This browser cannot play sound.", "warn"); else audition.music(m); }
    else if (b.dataset.act === "music-stop") audition.stop();
  });
}
