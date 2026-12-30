/** Pure budget checks (TRI-21). The CLI in check-budgets.ts feeds it real files; tests feed it numbers. */
export interface Budgets {
  bundle: { entryGzipBytes: number; engineGzipBytes: number };
  content: { maxSplats: number; maxTriangles: number; maxGlbBytes: number; maxSpzBytes: number };
}
export interface BundleSizes { entryGzip: number; engineGzip: number }
export interface Item { id: string; format: string; bytes?: number; splats?: number; triangles?: number }

export function checkBundle(sizes: BundleSizes, b: Budgets["bundle"]): string[] {
  const out: string[] = [];
  if (sizes.entryGzip > b.entryGzipBytes) out.push(`entry shell is ${sizes.entryGzip} B gzipped, budget ${b.entryGzipBytes} B`);
  if (sizes.engineGzip > b.engineGzipBytes) out.push(`3D engine chunk is ${sizes.engineGzip} B gzipped, budget ${b.engineGzipBytes} B`);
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
