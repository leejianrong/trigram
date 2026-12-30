import type { LoadRecord } from "../feed/feed";
import type { SharedViewer } from "../feed/viewer";
import { isDisplayed, overallFraction } from "./budget";
import type { FeedItem } from "../feed/manifest";

interface Slotish { data: { id: string; format: string; bytes: number }; el: HTMLElement }

export interface ItemReport {
  id: string;
  format: string;
  mb: number;
  loadMs: number | null;
  state: string;
  fps: number;
  p95Ms: number;
  worstMs: number;
  geometries: number;
  textures: number;
  triangles: number;
}

export interface TourReport {
  device: string;
  dpr: number;
  screen: string;
  firstPosterMs: number | null;
  items: ItemReport[];
  swipes: { count: number; heapMbStart: number | null; heapMbEnd: number | null; texturesStart: number; texturesEnd: number; geometriesStart: number; geometriesEnd: number; errors: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const heapMb = () => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? Math.round(m.usedJSHeapSize / 1e5) / 10 : null;
};

export function createTour(viewer: SharedViewer, slots: Slotish[], loads: LoadRecord[], firstPosterMs: () => number | null, reveal: (el: HTMLElement) => void) {
  const goTo = (i: number) => {
    const s = slots[i];
    if (!s) return;
    reveal(s.el);
    s.el.scrollIntoView({ block: "start" });
  };
  const settle = async (i: number, timeoutMs: number) => {
    const el = slots[i]!.el;
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      if (el.dataset.state === "live" || el.dataset.state === "error") return el.dataset.state;
      await sleep(50);
    }
    return "timeout";
  };

  return async function runTour(opts: { dwellMs?: number; extraSwipes?: number; onProgress?: (msg: string) => void } = {}): Promise<TourReport> {
    const dwell = opts.dwellMs ?? 3000;
    const extra = opts.extraSwipes ?? 10;
    const items: ItemReport[] = [];
    let errors = 0;
    goTo(0);
    await sleep(500);
    for (let i = 0; i < slots.length; i++) {
      opts.onProgress?.(`item ${i + 1}/${slots.length}`);
      goTo(i);
      const state = await settle(i, 60_000);
      if (state !== "live") errors++;
      viewer.frames.reset();
      await sleep(dwell);
      const f = viewer.frames.summary();
      const st = viewer.stats();
      const load = loads.filter((l) => l.id === slots[i]!.data.id).at(-1);
      items.push({ id: slots[i]!.data.id, format: slots[i]!.data.format, mb: Math.round(slots[i]!.data.bytes / 1e5) / 10, loadMs: load?.ms ?? null, state, fps: Math.round(f.fps * 10) / 10, p95Ms: Math.round(f.p95Ms), worstMs: Math.round(f.worstMs), geometries: st.geometries, textures: st.textures, triangles: st.triangles });
    }
    // Adjacent swipes: up half the count, then back down, so the "after" snapshot is the same item as "before".
    const before = { heap: heapMb(), ...viewer.stats() };
    const half = Math.floor(extra / 2);
    let pos = slots.length - 1;
    for (let k = 0; k < half * 2; k++) {
      opts.onProgress?.(`swipe ${k + 1}/${half * 2}`);
      pos += k < half ? -1 : 1;
      goTo(pos);
      if ((await settle(pos, 60_000)) !== "live") errors++;
      await sleep(Math.min(dwell, 800));
    }
    const after = { heap: heapMb(), ...viewer.stats() };
    return {
      device: navigator.userAgent,
      dpr: window.devicePixelRatio,
      screen: `${window.innerWidth}x${window.innerHeight}`,
      firstPosterMs: firstPosterMs() === null ? null : Math.round(firstPosterMs()!),
      items,
      swipes: { count: half * 2, heapMbStart: before.heap, heapMbEnd: after.heap, texturesStart: before.textures, texturesEnd: after.textures, geometriesStart: before.geometries, geometriesEnd: after.geometries, errors },
    };
  };
}

/** Floating overlay, shown with ?debug=1. Live numbers, a "Run tour" button and a copyable report. */
export interface WorldControls { enterActive(): boolean; leaveActive(): void; reveal(el: HTMLElement): void; slots: (Slotish & { data: { kind?: string } })[] }

export function mountHud(viewer: SharedViewer, loads: LoadRecord[], runTour: ReturnType<typeof createTour>, world: WorldControls): void {
  const box = document.createElement("div");
  box.id = "hud";
  box.innerHTML = `<pre></pre><div><button data-act="tour">Run tour</button> <button data-act="bench">Benchmark world</button> <button data-act="budget">Benchmark splat budget</button> <button data-act="fly">Fly 60 s</button> <button data-act="copy" disabled>Copy report</button></div><progress max="1" value="0" hidden></progress><small></small>`;
  document.body.append(box);
  const pre = box.querySelector("pre")!, small = box.querySelector("small")!;
  const tourBtn = box.querySelector<HTMLButtonElement>('[data-act="tour"]')!, copyBtn = box.querySelector<HTMLButtonElement>('[data-act="copy"]')!;
  const flyBtn = box.querySelector<HTMLButtonElement>('[data-act="fly"]')!;
  const benchBtn = box.querySelector<HTMLButtonElement>('[data-act="bench"]')!;
  const budgetBtn = box.querySelector<HTMLButtonElement>('[data-act="budget"]')!;
  const bar = box.querySelector("progress")!;
  /** Progress bar over steps with estimated durations (ms); returns next(label) to start a step and done() to hide the bar. */
  const track = (steps: number[]) => {
    let i = -1, t0 = 0, label = "";
    const start = performance.now(), totalS = Math.round(steps.reduce((a, b) => a + b, 0) / 1000);
    bar.hidden = false;
    bar.value = 0;
    const timer = setInterval(() => {
      bar.value = overallFraction(steps, i, performance.now() - t0);
      small.textContent = `${label} (step ${i + 1}/${steps.length}, ${Math.round((performance.now() - start) / 1000)} s of about ${totalS} s)`;
    }, 200);
    return {
      next(l: string) { i++; t0 = performance.now(); label = l; },
      done() { clearInterval(timer); bar.hidden = true; },
    };
  };
  let report: unknown = null;

  setInterval(() => {
    const f = viewer.frames.summary(), st = viewer.stats(), last = loads.at(-1);
    const heap = heapMb();
    pre.textContent = `${Math.round(f.fps)} fps  p95 ${Math.round(f.p95Ms)}ms\nload ${last ? `${last.id} ${last.ms}ms` : "-"}\ngeo ${st.geometries} tex ${st.textures} tri ${st.triangles} draw ${st.drawCalls}${st.particles ? ` sprites ${st.particles}` : ""}${st.splats ? `\nsplats ${st.displayedSplats}` : ""}${heap !== null ? `\nheap ${heap}MB` : ""}`;
  }, 250);

  tourBtn.addEventListener("click", async () => {
    tourBtn.disabled = true;
    copyBtn.disabled = true;
    try {
      const tourReport = await runTour({ onProgress: (m) => (small.textContent = `Touring: ${m}`) });
      report = tourReport;
      small.textContent = `Done. ${tourReport.items.filter((i) => i.state !== "live").length} problems. Tap Copy report.`;
      copyBtn.disabled = false;
    } catch (e) {
      small.textContent = `Tour failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    tourBtn.disabled = false;
  });
  // Scripted 60 s flight through the world on screen: the "30 fps median in a 40 MB world" measurement.
  flyBtn.addEventListener("click", async () => {
    if (!world.enterActive()) {
      small.textContent = "Scroll to a world first.";
      return;
    }
    flyBtn.disabled = tourBtn.disabled = copyBtn.disabled = true;
    const id = viewer.stats().activeId;
    const load = loads.filter((l) => l.id === id).at(-1);
    small.textContent = "Flying for 60 s...";
    try {
      const f = await viewer.flyThrough(60_000);
      report = { device: navigator.userAgent, dpr: window.devicePixelRatio, screen: `${screen.width}x${screen.height}`, flight: { id, format: load?.format, mb: load ? Math.round(load.bytes / 1e5) / 10 : null, seconds: 60, frames: f.frames, fps: Math.round(f.fps * 10) / 10, medianMs: Math.round(f.medianMs), p95Ms: Math.round(f.p95Ms), worstMs: Math.round(f.worstMs), heapMb: heapMb() } };
      small.textContent = `${Math.round(f.fps)} fps median, p95 ${Math.round(f.p95Ms)} ms. Tap Copy report.`;
      copyBtn.disabled = false;
    } catch (e) {
      small.textContent = `Flight failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    world.leaveActive();
    flyBtn.disabled = tourBtn.disabled = false;
  });

  // One tap: go to the last world, enter it, fly 40 s at the default splat resolution, then 40 s at pixel ratio 1, report both.
  benchBtn.addEventListener("click", async () => {
    const target = world.slots.filter((s) => s.data.kind === "world").at(-1);
    if (!target) {
      small.textContent = "No world in the feed.";
      return;
    }
    benchBtn.disabled = budgetBtn.disabled = flyBtn.disabled = tourBtn.disabled = copyBtn.disabled = true;
    const runs: unknown[] = [];
    let entered = false;
    const p = track([15_000, 41_500, 41_500]);
    try {
      p.next(`Loading ${target.data.id}`);
      world.reveal(target.el);
      target.el.scrollIntoView({ block: "start" });
      for (const t0 = performance.now(); target.el.dataset.state !== "live"; await sleep(100)) {
        if (target.el.dataset.state === "error" || performance.now() - t0 > 180_000) throw new Error(`${target.data.id} did not load`);
      }
      for (const t0 = performance.now(); viewer.stats().activeId !== target.data.id || (viewer.stats().splats && !viewer.stats().displayedSplats); await sleep(100)) {
        if (performance.now() - t0 > 180_000) throw new Error("splats never displayed");
      }
      if (!world.enterActive()) throw new Error("could not enter the world");
      entered = true;
      for (const [label, ratio] of [["default", null], ["pixel ratio 1", 1]] as const) {
        viewer.setSplatPixelRatio(ratio);
        p.next(`Flying 40 s (${label})`);
        await sleep(1500);
        const f = await viewer.flyThrough(40_000);
        runs.push({ setting: label, pixelRatio: viewer.pixelRatio(), frames: f.frames, fps: Math.round(f.fps * 10) / 10, medianMs: Math.round(f.medianMs), p95Ms: Math.round(f.p95Ms), worstMs: Math.round(f.worstMs), heapMb: heapMb() });
      }
      const load = loads.filter((l) => l.id === target.data.id).at(-1);
      report = { device: navigator.userAgent, dpr: window.devicePixelRatio, screen: `${screen.width}x${screen.height}`, bench: { id: target.data.id, format: load?.format, mb: load ? Math.round(load.bytes / 1e5) / 10 : null, splats: viewer.stats().displayedSplats, runs } };
      small.textContent = "Done. Tap Copy report and paste it to me.";
      copyBtn.disabled = false;
    } catch (e) {
      small.textContent = `Benchmark failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    p.done();
    viewer.setSplatPixelRatio(null);
    if (entered) world.leaveActive();
    benchBtn.disabled = budgetBtn.disabled = flyBtn.disabled = tourBtn.disabled = false;
  });

  // TRI-26: the street decimated to 250k / 500k / 1M splats (files in R2 under bench/), 20 s flight each. Reload the page afterwards.
  const BUDGETS = [250_000, 500_000, 1_000_000];
  budgetBtn.addEventListener("click", async () => {
    const target = world.slots.find((s) => s.data.id === "street") as (typeof world.slots)[number] & { data: FeedItem };
    if (!target) {
      small.textContent = "No street in the feed.";
      return;
    }
    benchBtn.disabled = budgetBtn.disabled = flyBtn.disabled = tourBtn.disabled = copyBtn.disabled = true;
    const runs: unknown[] = [];
    const p = track([15_000, ...BUDGETS.flatMap(() => [5_000, 21_500])]);
    try {
      p.next("Loading street");
      world.reveal(target.el);
      target.el.scrollIntoView({ block: "start" });
      for (const t0 = performance.now(); target.el.dataset.state !== "live"; await sleep(100)) {
        if (target.el.dataset.state === "error" || performance.now() - t0 > 180_000) throw new Error("street did not load");
      }
      if (!world.enterActive()) throw new Error("could not enter the world");
      for (const n of BUDGETS) {
        p.next(`Loading ${n / 1000}k splats`);
        const item: FeedItem = { ...target.data, url: target.data.url.replace(/[^/]+$/, `bench/street-${n}.spz`) };
        await viewer.show(item, new AbortController().signal);
        for (const t0 = performance.now(); !isDisplayed(viewer.stats().displayedSplats, n); await sleep(100)) {
          if (performance.now() - t0 > 120_000) throw new Error(`${n} splats never displayed`);
        }
        viewer.setEntered(true); // fresh fly pose for the newly framed splat
        p.next(`Flying 20 s at ${n / 1000}k splats`);
        await sleep(1500);
        const f = await viewer.flyThrough(20_000);
        runs.push({ splats: viewer.stats().displayedSplats, frames: f.frames, fps: Math.round(f.fps * 10) / 10, medianMs: Math.round(f.medianMs), p95Ms: Math.round(f.p95Ms), worstMs: Math.round(f.worstMs) });
      }
      report = { device: navigator.userAgent, dpr: window.devicePixelRatio, screen: `${screen.width}x${screen.height}`, budget: { id: "street", seconds: 20, runs } };
      small.textContent = "Done. Tap Copy report, paste it, then reload the page.";
      copyBtn.disabled = false;
    } catch (e) {
      small.textContent = `Budget run failed: ${e instanceof Error ? e.message : String(e)}. Reload the page.`;
    }
    p.done();
    world.leaveActive();
    benchBtn.disabled = budgetBtn.disabled = flyBtn.disabled = tourBtn.disabled = false;
  });
  copyBtn.addEventListener("click", async () => {
    if (!report) return;
    const text = JSON.stringify(report, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      small.textContent = "Copied.";
    } catch {
      pre.textContent = text; // clipboard blocked: show it so it can be selected
      small.textContent = "Clipboard blocked; report shown above.";
    }
  });
}
