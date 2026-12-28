import { mediaBase } from "./config";
import { mountFeed } from "./feed/feed";
import { loadManifest } from "./feed/manifest";

const root = document.querySelector<HTMLElement>("#feed");
if (!root) throw new Error("#feed missing");

const items = await loadManifest(mediaBase());
const { viewer, slots } = mountFeed(root, items);

// Debug/test handle: GPU memory counters and per-item state, no behaviour.
(window as unknown as { __trigram: unknown }).__trigram = {
  stats: () => viewer.stats(),
  view: () => viewer.view(),
  states: () => slots.map((s) => [s.data.id, s.el.dataset.state]),
};
document.documentElement.dataset.ready = "true";
