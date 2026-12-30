import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import { isBlockedHost } from "../worker/api/import";

/** True for any address a creator's link must never reach: private, loopback, link-local, metadata, multicast, and IPv6 forms that wrap them.
 *  On Cloudflare the Worker could not reach a home network. A server on the homelab can, so this runs on the resolved address, not just the name. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return isBlockedHost(ip);
  if (!net.isIPv6(ip)) return true;
  const g = expandV6(ip);
  if (!g) return true;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedHost(v4(g[6]!, g[7]!)); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1 and the deprecated IPv4-compatible forms
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64
  if (g[0] === 0x2002) return true; // 6to4 can wrap any IPv4 address
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true; // Teredo, documentation
  return (g[0]! & 0xe000) !== 0x2000; // only global unicast 2000::/3 is allowed
}

function expandV6(ip: string): number[] | null {
  let s = ip.split("%")[0]!;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const p = tail[1]!.split(".").map(Number);
    s = s.slice(0, -tail[1]!.length) + ((p[0]! << 8) | p[1]!).toString(16) + ":" + ((p[2]! << 8) | p[3]!).toString(16);
  }
  const [head, rest, extra] = s.split("::");
  if (extra !== undefined) return null;
  const a = head ? head.split(":") : [], b = rest ? rest.split(":") : [];
  const fill = s.includes("::") ? 8 - a.length - b.length : 0;
  if (fill < 0 || (!s.includes("::") && a.length !== 8)) return null;
  const all = [...a, ...Array(fill).fill("0"), ...b].map((x) => parseInt(x, 16));
  return all.length === 8 && all.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? all : null;
}

type Lookup = typeof dns.lookup;
/** A DNS lookup that refuses private answers. The socket connects to the checked address itself, so the name cannot change between check and use. */
export const guardedLookup = ((host: string, opts: dns.LookupOptions | number, cb: (err: Error | null, a?: unknown, f?: number) => void) => {
  dns.lookup(host, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return cb(new Error("blocked address"));
    const wantAll = typeof opts === "object" && opts.all;
    return wantAll ? cb(null, addrs) : cb(null, addrs[0]!.address, addrs[0]!.family);
  });
}) as unknown as Lookup;

/** Plain GET over https with the guarded lookup. Redirects are never followed here (the import code follows and re-checks each hop). */
export function safeFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const req = https.request(input, { method: "GET", headers, lookup: guardedLookup, timeout: 30_000 }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) h.append(k, x);
      const noBody = res.statusCode === 204 || res.statusCode === 304;
      resolve(new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream), { status: res.statusCode ?? 502, headers: h }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}
