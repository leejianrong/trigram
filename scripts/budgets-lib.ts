/** Pure budget checks (TRI-21). The CLI in check-budgets.ts feeds it real files; tests feed it numbers. */
export interface Budgets {
  bundle: { entryGzipBytes: number; engineGzipBytes: number; lazyChunkGzipBytes: number; lazyTotalGzipBytes: number; studioChunkGzipBytes: number };
  content: { maxSplats: number; maxTriangles: number; maxGlbBytes: number; maxSpzBytes: number };
}
export interface BundleSizes { entryGzip: number; engineGzip: number; lazyChunks?: Record<string, number> }
/** One built file in dist/assets: its gzip size and the files it imports statically (not via import()). */
export interface Chunk { gzip: number; staticImports: string[] }
export interface BundleReport { entry: string[]; entryGzip: number; viewer: string[]; engineGzip: number; lazy: Record<string, number> }

/** Static imports of a built chunk: `from"./x.js"` and `import"./x.js"`, never `import("./x.js")`. Returns bare file names. */
export function parseStaticImports(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*)["']\.\/([^"']+)["']/g)) out.add(m[1]!);
  return [...out];
}

/**
 * First load = the files index.html references (script, stylesheet, modulepreload) plus their static import graph.
 * Everything else in dist/assets is lazy (reached by import() only); `viewer-*` is the 3D engine, budgeted on its own.
 * The service worker files (dist/sw.js, workbox-*.js) live outside dist/assets, so they are never listed here.
 */
export function analyzeBundle(chunks: Record<string, Chunk>, indexRefs: string[]): BundleReport {
  const seen = new Set<string>();
  const walk = (f: string) => {
    const c = chunks[f];
    if (seen.has(f) || !c) return;
    seen.add(f);
    c.staticImports.forEach(walk);
  };
  indexRefs.forEach(walk);
  const isViewer = (f: string) => f.startsWith("viewer-");
  const entry = [...seen].filter((f) => !isViewer(f));
  const viewer = Object.keys(chunks).filter(isViewer);
  const lazy: Record<string, number> = {};
  for (const f of Object.keys(chunks)) if (!seen.has(f) && !isViewer(f)) lazy[f] = chunks[f]?.gzip ?? 0;
  return {
    entry,
    entryGzip: entry.reduce((n, f) => n + (chunks[f]?.gzip ?? 0), 0),
    viewer,
    engineGzip: viewer.reduce((n, f) => n + (chunks[f]?.gzip ?? 0), 0),
    lazy,
  };
}
export interface Item { id: string; format: string; bytes?: number; splats?: number; triangles?: number }

export function checkBundle(sizes: BundleSizes, b: Budgets["bundle"]): string[] {
  const out: string[] = [];
  if (sizes.entryGzip > b.entryGzipBytes) out.push(`first-load entry is ${sizes.entryGzip} B gzipped, budget ${b.entryGzipBytes} B`);
  if (sizes.engineGzip > b.engineGzipBytes) out.push(`3D engine chunk is ${sizes.engineGzip} B gzipped, budget ${b.engineGzipBytes} B`);
  // The studio (TRI-65) has its own named budget (all its `studio-*` files together); it is not part of the generic lazy caps.
  const all = Object.entries(sizes.lazyChunks ?? {});
  const studio = all.filter(([f]) => f.startsWith("studio-"));
  const studioTotal = studio.reduce((n, [, v]) => n + v, 0);
  if (studioTotal > b.studioChunkGzipBytes) out.push(`studio chunks total ${studioTotal} B gzipped, budget ${b.studioChunkGzipBytes} B`);
  const lazy = all.filter(([f]) => !f.startsWith("studio-"));
  for (const [f, n] of lazy) if (n > b.lazyChunkGzipBytes) out.push(`lazy chunk ${f} is ${n} B gzipped, per-chunk budget ${b.lazyChunkGzipBytes} B`);
  const total = lazy.reduce((n, [, v]) => n + v, 0);
  if (total > b.lazyTotalGzipBytes) out.push(`lazy chunks total ${total} B gzipped, budget ${b.lazyTotalGzipBytes} B`);
  return out;
}

export function checkContent(items: Item[], c: Budgets["content"]): string[] {
  const out: string[] = [];
  for (const i of items) {
    if ((i.splats ?? 0) > c.maxSplats) out.push(`${i.id}: ${i.splats} splats, budget ${c.maxSplats}`);
    if ((i.triangles ?? 0) > c.maxTriangles) out.push(`${i.id}: ${i.triangles} triangles, budget ${c.maxTriangles}`);
    if (i.format === "glb" && (i.bytes ?? 0) > c.maxGlbBytes) out.push(`${i.id}: ${i.bytes} B glb, budget ${c.maxGlbBytes} B`);
    if (i.format === "spz" && (i.bytes ?? 0) > c.maxSpzBytes) out.push(`${i.id}: ${i.bytes} B spz, budget ${c.maxSpzBytes} B`);
  }
  return out;
}
