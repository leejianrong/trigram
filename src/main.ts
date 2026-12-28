import { mediaBase } from "./config";
import { mountFeed } from "./feed/feed";
import { loadManifest, type FeedItem } from "./feed/manifest";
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
  const { viewer, slots } = mountFeed(root, items);
  // Debug/test handle: GPU memory counters, per-item state and camera view, no behaviour.
  (window as unknown as { __trigram: unknown }).__trigram = {
    stats: () => viewer.stats(),
    view: () => viewer.view(),
    states: () => slots.map((s) => [s.data.id, s.el.dataset.state]),
  };
} catch (e) {
  console.error("boot failed", e);
  showBootError(e);
}
document.documentElement.dataset.ready = "true";
