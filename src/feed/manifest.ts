export interface FeedItem {
  id: string;
  kind: "asset" | "world";
  title: string;
  format: "glb" | "glb-scene" | "spz";
  url: string;
  posterUrl: string;
  bytes: number;
  license: string;
  author: string;
  upAxis: "+y" | "-y";
}

interface RawEntry {
  id: string;
  kind: "asset" | "world";
  title: string;
  format: FeedItem["format"];
  file: string;
  poster: string;
  bytes: number;
  license: string;
  author: string;
  upAxis?: "+y" | "-y";
}

export function parseManifest(raw: unknown, base: string): FeedItem[] {
  if (!Array.isArray(raw)) throw new Error("manifest must be an array");
  return raw.map((e: RawEntry) => {
    if (!e?.id || !e.file || !e.poster) throw new Error(`manifest entry incomplete: ${JSON.stringify(e)}`);
    return {
      id: e.id,
      kind: e.kind,
      title: e.title,
      format: e.format,
      url: `${base}/${e.file}`,
      posterUrl: `${base}/${e.poster}`,
      bytes: e.bytes,
      license: e.license,
      author: e.author,
      upAxis: e.upAxis ?? "+y",
    };
  });
}

export async function loadManifest(base: string, fetcher: typeof fetch = fetch): Promise<FeedItem[]> {
  const res = await fetcher(`${base}/manifest.json`);
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  return parseManifest(await res.json(), base);
}
