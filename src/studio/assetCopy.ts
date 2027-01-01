// "Edit a copy in the asset editor" (TRI-104): a panel of the selected instance. A placed instance is a compiled library asset (a glb), so the way to change its shape is its
// source document, which only asset-editor assets have and only a remixable licence shares (GET /assets/:id/doc, docs/assets.md). The editor's own copy flow then makes a new asset
// with `derivedFrom` and credits. Merging several placed assets into one new asset needs a scene-to-asset compile and is not here.
import { esc } from "./kit";
import { assetKey } from "./model";
import { panels } from "./registry";

export type CopyState = { ok: true; href: string } | { ok: false; reason: string };
/** What GET /assets/<id>/doc said, as the action's state. `status` is the HTTP status (null: the call failed). Only an asset made in the editor (id `a-<post id>`) can be opened at all. */
export function copyState(asset: string, status: number | null, search = ""): CopyState {
  if (!asset.startsWith("a-") || asset.length < 3) return { ok: false, reason: "This asset has no source document to edit." };
  if (status === 200) return { ok: true, href: `/studio/asset/${encodeURIComponent(asset.slice(2))}${search}` };
  if (status === 404) return { ok: false, reason: "This asset was uploaded as a file, so it has no parts to edit." };
  if (status === 403 || status === 401) return { ok: false, reason: "Its licence or its author does not allow remixing, so its source is not shared." };
  return { ok: false, reason: "Could not check whether this asset can be edited. Select it again to retry." };
}

export function registerAssetCopy(probe: (assetId: string) => Promise<number | null>): void {
  const known = new Map<string, CopyState | "checking">();
  panels.register({
    id: "asset-copy",
    order: 30,
    visible: (c) => !!c.editor.selected && !c.previewing(),
    render(el, c) {
      const inst = c.editor.instance(c.editor.selected);
      if (!inst) return;
      const asset = inst.asset;
      let s = known.get(asset);
      if (s === undefined) {
        known.set(asset, "checking");
        void probe(asset).then((status) => { known.set(asset, copyState(asset, status, location.search)); if (status === null) known.delete(asset); c.refresh(); }).catch(() => { known.delete(asset); });
        s = "checking";
      }
      const key = `${assetKey(inst)}|${typeof s === "string" ? s : JSON.stringify(s)}`;
      if (el.dataset.sig === key) return;
      el.dataset.sig = key;
      el.classList.add("stacked", "copy");
      const why = s === "checking" ? "Checking whether this asset can be edited\u2026" : s.ok ? "" : s.reason;
      el.innerHTML = `<div class="row">${typeof s !== "string" && s.ok
        ? `<a class="btn secondary" href="${esc(s.href)}" aria-label="Edit a copy in the asset editor" data-testid="edit-copy">Edit a copy in the asset editor</a>`
        : `<button type="button" class="btn secondary" disabled aria-label="Edit a copy in the asset editor" aria-describedby="edit-copy-why" data-testid="edit-copy">Edit a copy in the asset editor</button>`}</div>
        <p class="def" id="edit-copy-why" data-testid="edit-copy-why"${why ? "" : " hidden"}>${esc(why)}</p>`;
    },
  });
}
