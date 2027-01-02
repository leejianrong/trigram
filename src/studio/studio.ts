// The studio page (lazy chunk `studio-*`): a phone-first scene editor on the shared renderer. docs/studio.md.
// Layout: top bar (title, save status, Publish) / stage (canvas, count, notes) / panel strip / dock. The library is a bottom sheet over the stage.
import { rememberReturn } from "../auth/returnTo";
import "../styles/comments.css";
import "../styles/explore.css";
import "../styles/studio.css";
import { Animator, Soundscape, Vector3, type SharedViewer } from "../feed/viewer";
import { sound } from "../feed/sound";
import { StudioApi, ApiError, toInfo, type Card } from "./api";
import { AssetLoader, isRateLimit } from "./assets";
import { audition, engage } from "./audition";
import { Autosaver, LAST_KEY, moveDraft, readDraft, writeDraft, type SaveStatus } from "./autosave";
import { Editor } from "./editor";
import { bindGestures, type Mode } from "./gestures";
import { ico } from "./icons";
import { openLibrarySheet, type LibrarySheet } from "./librarySheet";
import { StudioCamera } from "./math";
import { bannerHtml } from "./remixBanner";
import { assetKey, CAPS, emptyScene, exportJson, importJson, normalise, type AssetInfo, type Scene } from "./model";
import { act, nameOf, registerOutline, toggleHelp } from "./outline";
import { said } from "./fields";
import { registerBuiltins } from "./panels";
import { registerAssetCopy } from "./assetCopy";
import { registerProperties } from "./propsPanel";
import { registerWorld } from "./worldPanel";
import type { NodeLike } from "./props";
import { panels, tools, type StudioContext } from "./registry";
import { World3D } from "./scene3d";
import type { WorldSync } from "./contribute";
import { applyTemplate, TEMPLATES } from "./templates";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STATUS: Record<SaveStatus, string> = { idle: "", saving: "Saving\u2026", saved: "Saved", offline: "Offline: will retry", local: "On this device only" };
export const studioIdFromPath = (p: string): string | null => /^\/studio\/([^/]+)\/?$/.exec(p)?.[1] ?? null;

export function mountStudio(host: HTMLElement, deps: { viewer: Promise<SharedViewer> }): void {
  host.classList.add("studio");
  host.innerHTML = `<header class="studio-top">
      <input class="title" type="text" maxlength="120" value="Untitled world" aria-label="World title" enterkeyhint="done" />
      <output class="save" aria-live="polite"></output>
      <button type="button" class="btn secondary help-open" aria-label="Keyboard shortcuts" data-testid="help">?</button>
      <button type="button" class="btn secondary menu-open" aria-label="More" data-testid="more">${ico("menu")}</button>
      <button type="button" class="btn publish" aria-label="Publish" data-testid="publish">Publish</button>
    </header>
    <div class="stage">
      <output class="count" aria-label="Objects">0</output>
      <p class="preview-note" role="status" hidden data-testid="preview-note">Preview: drag to look around, tap things. Escape or Back to editing returns.</p>
      <div class="notes"><p class="note" role="status" hidden></p><p class="note remix-note" data-testid="remix-banner" hidden></p></div>
      <div class="start" hidden>
        <h2>Start a world</h2>
        <div class="starts"></div>
        <p class="start-note"></p>
      </div>
    </div>
    <div class="strip"></div>
    <p class="sr-only" aria-live="polite" aria-atomic="true" data-testid="announcer"></p>
    <nav class="dock" role="toolbar" aria-label="Studio tools"></nav>`;
  const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const stage = q("div.stage"), strip = q(".strip"), dock = q(".dock"), noteEl = q<HTMLElement>(".note"), titleEl = q<HTMLInputElement>(".title"), saveEl = q(".save"), publishEl = q<HTMLButtonElement>(".publish"), countEl = q(".count"), startEl = q(".start"), liveEl = q(".sr-only");

  const api = new StudioApi();
  const editor = new Editor(emptyScene());
  let mode: Mode = "camera";
  let signedIn: boolean | null = null;
  let postId: string | null = studioIdFromPath(location.pathname);
  let version = 0;
  let sheet: LibrarySheet | null = null;
  let session: { viewer: SharedViewer; world: World3D; camera: StudioCamera; unbind: () => void; lease: ReturnType<SharedViewer["lend"]> } | null = null;
  let loader: AssetLoader | null = null;
  let booted = false;
  let creating: Promise<string> | null = null;
  /** TRI-111: `/studio?world=<postId>` edits a stateful world as events instead of saving scene versions. The sync module loads lazily. */
  const worldId = new URLSearchParams(location.search).get("world");
  let sync: WorldSync | null = null;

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
  // Re-announcing the same words needs the text to change, so it is cleared first.
  const say = (m: string) => { liveEl.textContent = ""; window.setTimeout(() => (liveEl.textContent = m), 30); };
  let previewing = false;
  let preview: { stop(): void } | null = null;
  const ctx: StudioContext = { editor, note: (m, t) => note(m, t), say, refresh: () => render(), model: (key) => (session?.world.template(key) as NodeLike | null | undefined) ?? null, previewing: () => previewing };

  // --- persistence
  const setStatus = (s: SaveStatus, detail?: string) => { saveEl.textContent = STATUS[s]; saveEl.dataset.state = s; if (detail && s === "offline") saveEl.title = detail; };
  const ensurePost = (): Promise<string> => {
    if (postId) return Promise.resolve(postId);
    creating ??= api.createWorld(editor.scene.title).then((id) => {
      postId = id;
      moveDraft("local", id);
      try { localStorage.setItem(LAST_KEY, id); } catch { /* private mode */ }
      history.replaceState(history.state, "", `/studio/${encodeURIComponent(id)}${location.search}`);
      return id;
    }).finally(() => { creating = null; });
    return creating;
  };
  const saver = new Autosaver({
    onStatus: (s, d) => setStatus(s, d),
    save: async (doc) => {
      try {
        const id = await ensurePost();
        version = (await api.saveScene(id, doc)).version;
        writeDraft(id, { doc, savedAt: Date.now(), synced: true, postId: id });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) { signedIn = false; setStatus("local"); note(e.message, "warn"); return; }
        // A refusal that retrying cannot fix (over budget, invalid): say it, keep the local copy, stop retrying.
        if (e instanceof ApiError && e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 429) { setStatus("local"); note(e.message, "warn"); return; }
        if (e instanceof ApiError && e.status === 429 && e.retryAfter) await new Promise((r) => setTimeout(r, Math.min(e.retryAfter! * 1000, 30_000)));
        throw e;
      }
    },
  });
  let localTimer = 0;
  const wire = () => exportJson(editor.scene);
  const persist = () => {
    if (worldId) { if (sync) void sync.change(editor.scene); return; } // contributing: events, never a draft of our own
    const doc = wire();
    clearTimeout(localTimer);
    localTimer = window.setTimeout(() => writeDraft(postId ?? "local", { doc, savedAt: Date.now(), synced: false, ...(postId ? { postId } : {}) }), 400);
    if (signedIn && booted && (editor.count > 0 || postId)) saver.change(doc);
    else if (signedIn === false) setStatus("local");
  };

  // --- rendering the DOM from editor state
  const render = () => {
    host.dataset.instances = String(editor.count);
    host.dataset.selected = editor.selected ?? "";
    host.dataset.mode = mode;
    host.dataset.preview = previewing ? "on" : "off";
    titleEl.disabled = previewing;
    publishEl.disabled = previewing || publishing || !!worldId;
    q<HTMLButtonElement>(".menu-open").disabled = previewing;
    q(".preview-note").hidden = !previewing;
    countEl.textContent = `${editor.count} / ${CAPS.instances}`;
    countEl.dataset.instances = String(editor.count);
    if (document.activeElement !== titleEl) titleEl.value = editor.scene.title;
    startEl.hidden = editor.count > 0 || !!postId || !booted || startDismissed;
    for (const t of tools.list()) {
      const b = dock.querySelector<HTMLButtonElement>(`[data-tool="${t.id}"]`);
      if (!b) continue;
      b.disabled = !!t.disabled?.(ctx) || (previewing && t.id !== "preview");
      if (t.pressed) b.setAttribute("aria-pressed", String(t.pressed(ctx)));
      const l = b.querySelector(".lbl");
      if (l && t.labelNow) l.textContent = t.labelNow(ctx);
      if (t.id === "preview") { const l2 = t.labelNow!(ctx); b.innerHTML = `${ico(previewing ? "stop" : "play")}<span class="lbl">${esc(l2)}</span>`; b.setAttribute("aria-label", l2); }
      if (t.id === "mode") b.innerHTML = `${ico(mode === "camera" ? "camera" : "object")}<span class="lbl">${t.labelNow!(ctx)}</span>`;
    }
    for (const p of panels.list()) {
      let el = strip.querySelector<HTMLElement>(`[data-panel="${p.id}"]`);
      const show = p.visible(ctx);
      if (!el && show) { el = document.createElement("div"); el.className = "panel"; el.dataset.panel = p.id; strip.append(el); }
      if (el) { el.hidden = !show; if (show) p.render(el, ctx); }
    }
    strip.hidden = ![...strip.children].some((c) => !(c as HTMLElement).hidden);
  };
  let startDismissed = false;
  const drawDock = () => {
    dock.innerHTML = tools.list().map((t) => `<button type="button" class="tool${t.primary ? " primary" : ""}" data-tool="${t.id}" data-testid="tool-${t.id}" aria-label="${esc(t.label)}"${t.pressed ? ' aria-pressed="false"' : ""}>${ico(t.icon)}<span class="lbl">${esc(t.label)}</span></button>`).join("");
  };
  dock.addEventListener("click", (e) => {
    const t = tools.list().find((x) => x.id === (e.target as Element).closest<HTMLElement>("[data-tool]")?.dataset.tool);
    if (t && !t.disabled?.(ctx)) { t.run(ctx); render(); }
  });
  const outline = registerOutline();
  registerProperties();
  registerAssetCopy((id) => api.docStatus(id));
  registerWorld();
  tools.register({ id: "preview", label: "Preview", icon: "play", order: 25, run: () => (previewing ? stopPreview() : startPreview()), pressed: () => previewing, labelNow: () => (previewing ? "Back to editing" : "Preview") });
  registerBuiltins({ openLibrary: () => openSheet(), mode: () => mode, toggleMode: () => { mode = mode === "camera" ? "object" : "camera"; render(); } });
  drawDock();

  // --- assets
  const placeCamera = () => {
    if (!session) return;
    const { lease, camera } = session;
    const [x, y, z] = camera.position();
    lease.camera.position.set(x, y, z);
    lease.camera.lookAt(...camera.target);
    lease.camera.updateMatrixWorld(true);
  };
  /** Info for every instance, then the models: one library call and one download per distinct asset, however many instances. Failures say what to do. */
  const loadAssets = async (keys: { id: string; version: number }[]) => {
    if (!loader) return;
    const l = loader;
    let busy = false;
    const removed: string[] = [];
    await Promise.all(keys.map(async (k) => {
      try {
        const info = await l.info(k.id, k.version);
        editor.learn(info);
        session?.world.provide(info, null);
        const tpl = await l.template(k.id, k.version);
        session?.world.provide(info, tpl);
        render(); // the panels read what the model declares and its material names
      } catch (e) {
        if (isRateLimit(e)) busy = true;
        else if (e instanceof ApiError && e.status === 404) {
          removed.push(k.id);
          const info: AssetInfo = { id: k.id, version: k.version, title: `${k.id} (removed)`, footprint: { w: 1, d: 1, h: 1 } };
          editor.learn(info);
          session?.world.provide(info, null);
        } else if (e instanceof ApiError && e.status === 401) note(e.message, "warn");
        else note("Could not load some models. Tap Retry.", "warn", { label: "Retry", run: () => void loadAssets(keys) });
      }
    }));
    if (busy) note("The library is busy, so some models are shown as boxes. Wait a minute, then retry.", "warn", { label: "Retry", run: () => void loadAssets(keys) });
    else if (removed.length) note(`Removed from the library: ${removed.slice(0, 3).join(", ")}. Delete those boxes before publishing.`, "warn");
    host.dataset.loading = "0";
  };
  const distinct = () => [...new Map(editor.scene.instances.map((i) => [assetKey(i), { id: i.asset, version: i.version }])).values()];
  const pending = () => { host.dataset.loading = String(distinct().filter((k) => !editor.assets.has(assetKey(k))).length); };

  // --- library sheet
  const visibleCentre = (): [number, number] | null => {
    if (!session) return null;
    placeCamera();
    const r = session.lease.canvas.getBoundingClientRect();
    const bottom = sheet ? Math.min(r.bottom, sheet.el.getBoundingClientRect().top) : r.bottom;
    return session.world.groundAt(r.left + r.width / 2, (r.top + bottom) / 2);
  };
  const place = (card: Card, byKeyboard = false) => {
    const [x, z] = visibleCentre() ?? [0, 0];
    const info = toInfo(card);
    const r = editor.addInstance(info, { x, z });
    if (!r.ok) { note(r.message, "warn"); return; }
    startDismissed = true;
    note(`Added ${info.title}`);
    say(said.added(nameOf(editor, r.id)));
    if (byKeyboard) { render(); outline.focusRow(r.id); } // a keyboard user lands on the new row; a pointer user stays put
    void loadAssets([{ id: info.id, version: info.version }]);
  };
  function openSheet() {
    if (sheet) { sheet.close(); return; }
    sheet = openLibrarySheet(stage, api, place, () => { sheet = null; host.classList.remove("sheet-open"); });
    host.classList.add("sheet-open");
  }

  // --- templates, import, export
  const start = async (id: string) => {
    startDismissed = true;
    if (id === "blank") { editor.load(emptyScene(editor.scene.title)); render(); return; }
    const t = TEMPLATES.find((x) => x.id === id)!;
    note(`Loading ${t.title}\u2026`);
    const have = new Map<string, AssetInfo>();
    await Promise.all(t.assets.map(async (a) => { try { have.set(assetKey(a), await loader!.info(a.id, a.version)); } catch { /* left out and reported */ } }));
    const { scene, missing } = applyTemplate(t, have);
    for (const i of have.values()) editor.learn(i);
    editor.load({ ...scene, title: editor.scene.title === "Untitled world" ? t.title : editor.scene.title });
    framing();
    note(missing.length ? `${missing.length} of ${t.assets.length} template assets are not in the library yet, so those pieces were left out.` : `${t.title} loaded`, missing.length ? "warn" : "info");
    void loadAssets(distinct());
  };
  const framing = () => { if (session) { session.camera.frame(Math.max(editor.bounds.w, editor.bounds.d)); session.world.sync(); } };
  const menu = () => {
    const root = document.createElement("div");
    root.className = "sheet-backdrop";
    root.innerHTML = `<section class="sheet studio-menu" role="dialog" aria-modal="true" aria-label="World options"><header><h2>World</h2><button type="button" class="btn ghost close" aria-label="Close">${ico("close")}</button></header>
      <div class="menu-body">${TEMPLATES.map((t) => `<button type="button" class="btn secondary" data-start="${t.id}">Start from ${esc(t.title)}</button>`).join("")}
      <button type="button" class="btn secondary" data-act="export">Export JSON</button>
      <label class="btn secondary file">Import JSON<input type="file" accept="application/json,.json" hidden /></label>
      <p class="status" role="status"></p></div></section>`;
    const close = () => root.remove();
    root.addEventListener("click", async (e) => {
      const t = e.target as Element;
      if (t === root || t.closest(".close")) return close();
      const s = t.closest<HTMLElement>("[data-start]")?.dataset.start;
      if (s) { if (editor.count && !confirm("Replace this world with the template? You can undo nothing after this.")) return; close(); void start(s); return; }
      if (t.closest("[data-act=export]")) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([wire()], { type: "application/json" }));
        a.download = `${(editor.scene.title || "world").replace(/[^\w-]+/g, "-").toLowerCase()}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    });
    root.querySelector<HTMLInputElement>("input[type=file]")!.addEventListener("change", async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      try {
        if (f.size > 256 * 1024) throw new Error("That file is over 256 KB: too big for a scene.");
        const scene = importJson(await f.text());
        editor.load({ ...scene, bounds: scene.bounds ?? editor.bounds });
        close();
        startDismissed = true;
        framing();
        void loadAssets(distinct());
        note("Imported");
      } catch (err) { root.querySelector(".status")!.textContent = err instanceof Error ? err.message : "Could not read that file."; }
    });
    document.body.append(root);
  };
  q(".menu-open").addEventListener("click", menu);
  q(".help-open").addEventListener("click", toggleHelp);
  startEl.querySelector(".starts")!.innerHTML = [["blank", "Blank"], ...TEMPLATES.map((t) => [t.id, t.title])].map(([id, t]) => `<button type="button" class="btn secondary" data-start="${id}">${t}</button>`).join("");
  startEl.addEventListener("click", (e) => { const s = (e.target as Element).closest<HTMLElement>("[data-start]")?.dataset.start; if (s) void start(s); });

  // --- title, publish
  let publishing = false;
  titleEl.addEventListener("input", () => editor.setTitle(titleEl.value));
  if (worldId) publishEl.hidden = true; // contributing: publishing is the owner's, whatever the boot outcome
  publishEl.addEventListener("click", async () => {
    if (worldId) return;
    if (publishing) return;
    if (signedIn === false) { note("Publishing needs an account. Sign in, and your world stays as you built it.", "warn"); return; }
    if (!editor.count) { note("Add something before you publish.", "warn"); return; }
    publishing = true;
    publishEl.disabled = true;
    try {
      note("Saving\u2026");
      await ensurePost();
      saver.change(wire());
      await saver.flush();
      note("Publishing\u2026");
      let c = await api.publish(postId!, version);
      for (let n = 0; c.status === "pending" && n < 60; n++) {
        note("Compiling your world\u2026");
        await new Promise((r) => setTimeout(r, 3000));
        c = (await api.compileStatus(postId!)) ?? c;
      }
      if (c.status === "ok") note("Published. Your world is live once it finishes processing.");
      else if (c.status === "failed") note([c.error?.message, c.error?.suggestion].filter(Boolean).join(" ") || "The world could not be compiled.", "warn");
      else note("Still compiling. Check your profile in a minute.");
    } catch (e) {
      note(e instanceof Error ? e.message : "Could not publish.", "warn");
    } finally { publishing = false; publishEl.disabled = false; }
  });

  // --- keyboard (desktop)
  const onKey = (e: KeyboardEvent) => {
    if (host.hidden) return;
    if (previewing) { if (e.key === "Escape") { e.preventDefault(); stopPreview(); } return; }
    if ((e.target as Element).closest("input, textarea, [contenteditable], .sheet")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const step = editor.snap.on ? editor.snap.pos : 0.1;
    if (k === "?") toggleHelp();
    else if (mod && k === "z") { e.preventDefault(); if (e.shiftKey) act.redo(ctx); else act.undo(ctx); }
    else if (mod && k === "y") { e.preventDefault(); act.redo(ctx); }
    else if (k === "delete" || k === "backspace") act.remove(ctx);
    else if (!mod && k === "d") act.duplicate(ctx);
    else if (k === "escape") editor.select(null);
    else if (k === "[" || k === "]") editor.nudge(editor.selected, { dRot: k === "]" ? -15 : 15 });
    else if (k.startsWith("arrow") && editor.selected) {
      e.preventDefault();
      const d = k === "arrowleft" ? { dx: -step } : k === "arrowright" ? { dx: step } : k === "arrowup" ? { dz: -step } : { dz: step };
      editor.nudge(editor.selected, d);
    } else return;
    render();
  };
  document.addEventListener("keydown", onKey);

  // --- editor changes drive the GL world, the DOM and persistence
  editor.on(() => { session?.world.sync(); render(); if (booted) persist(); });

  // --- activation: the canvas is only ours while the page is shown
  const activate = async () => {
    if (session) return;
    const viewer = await deps.viewer;
    if (host.hidden || session) return;
    const lease = viewer.lend(stage);
    const world = new World3D(lease, editor);
    const camera = new StudioCamera();
    camera.frame(Math.max(editor.bounds.w, editor.bounds.d));
    lease.beforeRender = placeCamera;
    lease.canvas.tabIndex = 0;
    lease.canvas.setAttribute("aria-label", "World view. Everything here can also be done with the Objects list, the number fields and the buttons below.");
    loader ??= new AssetLoader(api, lease.loader);
    const unbind = bindGestures({ canvas: lease.canvas, editor, camera, mode: () => (previewing ? "camera" : mode), pick: (x, y) => (previewing ? null : (placeCamera(), world.pick(x, y))), groundAt: (x, y) => (placeCamera(), world.groundAt(x, y)), changed: () => lease.invalidate() });
    session = { viewer, world, camera, unbind, lease };
    world.sync();
    if (!booted) await boot();
    else void loadAssets(distinct());
    render();
  };
  // --- preview (TRI-67): the world runs as the feed runs a world post: behaviours and tap actions move, ambient, nearby and tap sounds and the music play. Orbit camera only.
  const startPreview = () => {
    if (!session || previewing) return;
    const { world, lease, camera } = session;
    audition.stop();
    engage(); // this runs from a tap, which is what lets audio start
    editor.select(null);
    previewing = true;
    world.setPreview(true);
    const animator = new Animator(), soundscape = new Soundscape(sound);
    animator.attach(world.content);
    soundscape.attach(world.content);
    const ear = new Vector3(), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    lease.live = (t) => {
      if (animator.count && !still) animator.update(t);
      if (soundscape.count) { ear.set(...camera.target); soundscape.update(ear); } // you hear what you are looking at
    };
    const ac = new AbortController();
    let down: { x: number; y: number; t: number } | null = null, hold = 0;
    const c = lease.canvas;
    c.addEventListener("pointerdown", (e) => {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      const h = animator.peek(world.rayAt(e.clientX, e.clientY))?.hold;
      if (h) hold = window.setTimeout(() => sound.hold(h), 250);
    }, { signal: ac.signal });
    const up = (e: PointerEvent) => {
      clearTimeout(hold);
      sound.release();
      if (e.type === "pointerup" && down && performance.now() - down.t < 400 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8) {
        const tap = animator.pick(world.rayAt(e.clientX, e.clientY));
        if (tap?.sound) sound.play(tap.sound);
      }
      down = null;
    };
    c.addEventListener("pointerup", up, { signal: ac.signal });
    c.addEventListener("pointercancel", up, { signal: ac.signal });
    preview = { stop: () => { ac.abort(); clearTimeout(hold); lease.live = null; animator.clear(); soundscape.clear(); sound.release(); audition.release(); } };
    say("Preview on. Escape or Back to editing returns.");
    render();
  };
  const stopPreview = () => {
    if (!previewing) return;
    preview?.stop();
    preview = null;
    previewing = false;
    session?.world.setPreview(false);
    session?.lease.invalidate();
    say("Back to editing");
    render();
  };

  const deactivate = () => {
    if (!session) return;
    stopPreview();
    audition.release();
    saver.flushNow((doc) => { if (postId && doc.length < 60_000) void api.saveScene(postId, doc, true).catch(() => undefined); });
    sheet?.close();
    session.unbind();
    session.lease.canvas.removeAttribute("tabindex");
    session.lease.canvas.removeAttribute("aria-label");
    session.world.destroy();
    session.lease.release();
    session = null;
  };
  window.addEventListener("pagehide", () => { stopPreview(); audition.release(); });
  window.addEventListener("pagehide", () => { saver.flushNow((doc) => { if (postId && doc.length < 60_000) void api.saveScene(postId, doc, true).catch(() => undefined); }); });
  window.addEventListener("trigram:page", (e) => { if ((e as CustomEvent<string>).detail === "studio") { host.hidden = false; void activate(); } else deactivate(); });

  /** First activation: who am I, then open the draft (server copy, or the unsynced local one) or show the starts. */
  async function boot() {
    signedIn = await api.signedIn();
    if (worldId) return bootContribute();
    if (!signedIn) { note("You are not signed in. You can build here, but it stays on this device. Sign in to save and publish.", "warn", { label: "Sign in", run: () => { rememberReturn(); location.href = "/login"; } }); setStatus("local"); }
    const local = readDraft(postId ?? "local");
    let scene: Scene | null = null;
    if (postId && signedIn) {
      try {
        const r = await api.loadScene(postId);
        version = r.version;
        void api.forkedFrom(postId).then((f) => { if (f) { const b = q<HTMLElement>(".remix-note"); b.innerHTML = bannerHtml(f); b.hidden = false; } });
        scene = normalise(r.scene);
        saver.markSaved(exportJson(scene));
        if (local && !local.synced) { try { const l = importJson(local.doc); if (local.doc !== exportJson(scene)) scene = l; } catch { /* keep the server copy */ } }
      } catch (e) {
        if (local) { try { scene = importJson(local.doc); note("Could not reach the server. Showing the copy saved on this device.", "warn"); } catch { /* fall through */ } }
        if (!scene) note(e instanceof Error ? e.message : "Could not open this world.", "warn");
      }
    } else if (local) { try { scene = importJson(local.doc); } catch { /* ignore a corrupt copy */ } }
    if (scene) { editor.load(scene.bounds ? scene : { ...scene, bounds: editor.bounds }); startDismissed = true; framing(); pending(); void loadAssets(distinct()); }
    const last = !postId && signedIn ? localStorage.getItem(LAST_KEY) : null;
    if (last) { const b = document.createElement("button"); b.type = "button"; b.className = "btn secondary"; b.textContent = "Continue last draft"; b.onclick = () => { location.href = `/studio/${encodeURIComponent(last)}`; }; startEl.querySelector(".starts")!.append(b); }
    booted = true;
    if (scene && postId && signedIn) saver.change(wire()); // an unsynced local copy newer than the server's goes up now
    render();
  }
  /** Contribute mode: open the folded state, send each edit as an event, poll for the others'. Publish is the owner's, so it is hidden here. */
  async function bootContribute() {
    publishEl.hidden = true;
    if (!signedIn) { note("Sign in to contribute to this world.", "warn", { label: "Sign in", run: () => { rememberReturn(); location.href = "/login"; } }); booted = true; render(); return; }
    const { WorldSync } = await import("./contribute");
    const show = (scene: Scene) => { editor.load(scene); startDismissed = true; framing(); pending(); void loadAssets(distinct()); render(); };
    sync = new WorldSync(worldId!, { remote: show, say: (m, t) => note(m, t) });
    try { show(await sync.load()); } catch (e) { note(e instanceof Error ? e.message : "Could not open this world.", "warn"); sync = null; }
    booted = true;
    if (sync) { sync.start(() => !document.hidden && !host.hidden && !previewing); note("Contributing: your changes are added to this world's log.", "info"); }
    render();
  }
  render();
  if (!host.hidden) void activate();
}
