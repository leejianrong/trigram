import { ApiError } from "./errors";
import { MAX_ORIGINAL_BYTES, ORIGINAL_TYPES } from "./media";

/** True for hosts that must never be fetched on a creator's behalf. `new URL` has already turned every IPv4 spelling (decimal, hex, octal) into dotted form. */
export function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h.startsWith("[")) return true; // IPv6 literals are not accepted at all
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localdomain") || h.endsWith(".home.arpa")) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
  }
  return !h.includes("."); // single-label names like "intranet" or "metadata"
}

/** Services whose links open a viewer page, not a file. We tell the creator what to do instead of fetching a web page. */
const VIEWER_ONLY: [RegExp, string][] = [
  [/(^|\.)poly\.cam$/, "Polycam share links open a viewer, not a file. Export the capture as .glb or .ply and upload it."],
  [/(^|\.)lumalabs\.ai$/, "Luma links open a viewer, not a file, and Luma has paused splat uploads. Export your capture and upload the file."],
  [/(^|\.)luma\.ai$/, "Luma links open a viewer, not a file. Export your capture and upload the file."],
  [/(^|\.)marble\.worldlabs\.ai$/, "Marble world pages are viewers. In Marble, export the world as .spz or .ply and use that download link, or upload the file."],
  [/(^|\.)worldlabs\.ai$/, "World Labs pages are viewers. Export the world as .spz or .ply and use that download link, or upload the file."],
];

export function parseImportUrl(raw: unknown): URL {
  if (typeof raw !== "string" || raw.length > 2048) throw new ApiError("invalid_body", "url must be a link of at most 2048 characters");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ApiError("invalid_body", "That is not a valid link");
  }
  assertFetchable(url);
  const viewer = VIEWER_ONLY.find(([re]) => re.test(url.hostname));
  if (viewer && !fileExtension(url)) throw new ApiError("unsupported_link", viewer[1]);
  if (!fileExtension(url)) throw new ApiError("unsupported_type", `The link must point straight at a file ending in ${ORIGINAL_TYPES.map((t) => "." + t).join(", ")}`);
  return url;
}

function assertFetchable(url: URL): void {
  if (url.protocol !== "https:") throw new ApiError("blocked_url", "Only https links can be imported");
  if (url.username || url.password) throw new ApiError("blocked_url", "Links with a username or password are not accepted");
  if (url.port && url.port !== "443") throw new ApiError("blocked_url", "Only the standard https port is accepted");
  if (isBlockedHost(url.hostname)) throw new ApiError("blocked_url", "That address is not allowed");
}

/** The .glb/.ply/.spz/.splat extension of the link's path (the query string, often a signature, is ignored). */
export function fileExtension(url: URL): string | null {
  const ext = decodeURIComponent(url.pathname).split("/").pop()?.split(".").pop()?.toLowerCase() ?? "";
  return (ORIGINAL_TYPES as readonly string[]).includes(ext) ? ext : null;
}

export const filenameOf = (url: URL): string => decodeURIComponent(url.pathname).split("/").pop()!.replace(/[^\w.\- ]/g, "_").slice(-100) || `import.${fileExtension(url)}`;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const MAX_REDIRECTS = 3;

/** Fetches the file, following redirects by hand so every hop is checked again. Returns the response with a known, capped length. */
export async function fetchImport(doFetch: Fetch, start: URL): Promise<{ res: Response; bytes: number; url: URL }> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertFetchable(url);
    let res: Response;
    try {
      res = await doFetch(url.toString(), { redirect: "manual", headers: { accept: "application/octet-stream,*/*" } });
    } catch {
      throw new ApiError("import_failed", "We could not reach that link");
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) throw new ApiError("import_failed", "The link redirects nowhere");
      try {
        url = new URL(next, url);
      } catch {
        throw new ApiError("import_failed", "The link redirects to an invalid address");
      }
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) throw new ApiError("import_failed", `The link answered ${res.status}`);
    if (/text\/html/i.test(res.headers.get("content-type") ?? "")) throw new ApiError("unsupported_link", "That link opens a web page, not a file. Use the file's download link");
    const bytes = Number(res.headers.get("content-length"));
    if (!Number.isInteger(bytes) || bytes < 1) throw new ApiError("import_failed", "The server did not say how big the file is; download it and upload it instead");
    if (bytes > MAX_ORIGINAL_BYTES) throw new ApiError("file_too_large", `Files can be at most ${MAX_ORIGINAL_BYTES / 1024 / 1024} MB`);
    if (!res.body) throw new ApiError("import_failed", "The link returned nothing");
    return { res, bytes, url: start };
  }
  throw new ApiError("import_failed", "The link redirects too many times");
}

/** Passes at most `limit` bytes through and errors on the first extra byte, so a server that lies about its size cannot fill storage. */
export function capStream(body: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.length;
        if (seen > limit) controller.error(new ApiError("size_mismatch", "The file is larger than the server said"));
        else controller.enqueue(chunk);
      },
    }),
  );
}
