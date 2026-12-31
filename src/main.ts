import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/feed.css";
import "./styles/shell.css";
import { mediaBase } from "./config";
import { mountFeed } from "./feed/feed";
import { loadManifest, type FeedItem } from "./feed/manifest";
import { postIdFromPath } from "./share";
import { mountShell } from "./shell/shell";
import { reloadWhenUpdated } from "./updates";

reloadWhenUpdated();

const root = document.querySelector<HTMLElement>("#feed");
if (!root) throw new Error("#feed missing");

function showBootError(err: unknown): void {
  const box = document.createElement("div");
  box.id = "boot-error";
  const msg = document.createElement("p");
  msg.textContent = `Could not start the feed: ${err instanceof Error ? err.message : String(err)}`;
  const retry = document.createElement("button");
  retry.textContent = "Try again";
  retry.addEventListener("click", () => location.reload());
  box.append(msg, retry);
  root!.replaceChildren(box);
}

let items: FeedItem[] = [];
try {
  items = await loadManifest(mediaBase());
  const deepLink = postIdFromPath(location.pathname); // before mountFeed: showing a tab rewrites the address
  const { viewerReady, slots, loads, firstPosterMs, enterActive, leaveActive, reveal, showTab, currentTab, openPost, addItems, removeItems, watch } = mountFeed(root, items, () => import("./feed/viewer").then((m) => new m.SharedViewer()));
  // API posts (TRI-90) join after the seed has rendered; the loader is its own lazy chunk and swallows every failure, so the seed feed never depends on it.
  const apiHost = { slots, addItems, removeItems, openPost, watch };
  void import("./feed/apiFeed").then((m) => m.attachApiFeed(apiHost, deepLink)).catch(() => undefined);
  // A tile or link to a post the feed does not hold yet (an API post outside the first page) fetches it first.
  const openAny = (id: string) => { if (!openPost(id)) void import("./feed/apiFeed").then((m) => m.openMissing(apiHost, id)).catch(() => undefined); };
  mountShell({ viewerReady, showTab, currentTab, openPost: openAny }, items); // pages and forms mount before the engine finishes loading
  document.documentElement.dataset.shell = "true"; // shell mounted: tests that do not need the engine wait for this, not data-ready
  const viewer = await viewerReady;
  const { createTour, mountHud } = await import("./feed/viewer"); // the debug HUD and tour ride in the viewer chunk: off the entry budget
  const tour = createTour(viewer, slots, loads, firstPosterMs, reveal);
  if (new URLSearchParams(location.search).has("debug")) mountHud(viewer, loads, tour, { enterActive, leaveActive, slots, reveal });
  // Debug/test handle: GPU memory counters, per-item state and camera view, no behaviour.
  (window as unknown as { __trigram: unknown }).__trigram = {
    stats: () => viewer.stats(),
    view: () => viewer.view(),
    fly: () => viewer.flyPose(),
    flyThrough: (ms: number) => viewer.flyThrough(ms),
    tour,
    states: () => slots.map((s) => [s.data.id, s.el.dataset.state]),
  };
} catch (e) {
  console.error("boot failed", e);
  showBootError(e);
}
document.documentElement.dataset.ready = "true";
