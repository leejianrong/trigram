/**
 * Primitive geometry for asset source documents (TRI-102, ADR-0012 addendum). Pure and deterministic: the same arguments give the same numbers, no DOM, no clock.
 * Units are metres, Y up, every primitive centred on its own origin. Faces are flat shaded (every triangle has its own three vertices and one normal) and wind
 * counter-clockwise seen from outside. The triangle count of each shape has a closed form (`primitiveTriangles`) that the validator uses without building anything.
 */
export type Prim = "box" | "cylinder" | "sphere" | "cone" | "prism";
export const PRIMS: readonly Prim[] = ["box", "cylinder", "sphere", "cone", "prism"];
/** Length of `size` per primitive: box [w, h, d]; cylinder, cone and prism [radius, height (prism: length)]; sphere [radius]. */
export const SIZE_LENGTH: Record<Prim, number> = { box: 3, cylinder: 2, sphere: 1, cone: 2, prism: 2 };
/** Sides used when a part does not say. A prism defaults to a triangle (a roof beam), the rest to a twelve-sided round. Box has no segments. */
export const DEFAULT_SEGMENTS: Record<Prim, number> = { box: 0, cylinder: 12, sphere: 12, cone: 12, prism: 3 };

export interface Geometry {
  /** xyz per vertex. */
  positions: Float32Array;
  /** xyz per vertex, unit length, one per face. */
  normals: Float32Array;
  /** Vertex numbers, three per triangle; always 0, 1, 2, ... because no vertex is shared. */
  indices: Uint32Array;
}

/** Latitude bands of a sphere with `n` segments around: at least two, so even n = 3 closes (a bipyramid). */
export const sphereRings = (n: number): number => Math.max(2, Math.floor(n / 2));

/** Triangles of one primitive, analytically. `segments` is what the part declares (or the default). */
export function primitiveTriangles(prim: Prim, segments: number): number {
  switch (prim) {
    case "box": return 12;
    case "cylinder": case "prism": return 4 * segments; // n side quads (2n) + two n-gon caps (n each)
    case "cone": return 2 * segments; // n side triangles + one n-gon base
    case "sphere": return 2 * segments * (sphereRings(segments) - 1); // two pole fans + (rings - 2) bands of 2n
  }
}

type V = [number, number, number];
const TAU = Math.PI * 2;

/** Rings of a round solid: the angle of the i-th corner, x = cos, z = sin. */
const ring = (r: number, y: number, n: number, i: number, start = 0): V => {
  const a = start + (TAU * (i % n)) / n;
  return [r * Math.cos(a), y, r * Math.sin(a)];
};

function tris(prim: Prim, s: V, segments: number): V[] {
  const out: V[] = [];
  const n = segments;
  if (prim === "box") {
    const [x, y, z] = [s[0] / 2, s[1] / 2, s[2] / 2];
    const c = (sx: number, sy: number, sz: number): V => [sx * x, sy * y, sz * z];
    const quad = (a: V, b: V, c2: V, d: V) => out.push(a, b, c2, a, c2, d); // a b c d counter-clockwise from outside
    quad(c(1, -1, 1), c(1, -1, -1), c(1, 1, -1), c(1, 1, 1)); // +x
    quad(c(-1, -1, -1), c(-1, -1, 1), c(-1, 1, 1), c(-1, 1, -1)); // -x
    quad(c(-1, 1, 1), c(1, 1, 1), c(1, 1, -1), c(-1, 1, -1)); // +y
    quad(c(-1, -1, -1), c(1, -1, -1), c(1, -1, 1), c(-1, -1, 1)); // -y
    quad(c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1)); // +z
    quad(c(1, -1, -1), c(-1, -1, -1), c(-1, 1, -1), c(1, 1, -1)); // -z
  } else if (prim === "cylinder" || prim === "prism") {
    const [r, h] = [s[0], s[1] / 2];
    const start = prim === "prism" ? -Math.PI / 2 : 0;
    const top: V = [0, h, 0], bottom: V = [0, -h, 0];
    for (let i = 0; i < n; i++) {
      const p0 = ring(r, -h, n, i, start), p1 = ring(r, -h, n, i + 1, start), p2 = ring(r, h, n, i + 1, start), p3 = ring(r, h, n, i, start);
      out.push(p0, p2, p1, p0, p3, p2, top, p2, p3, bottom, p0, p1);
    }
  } else if (prim === "cone") {
    const [r, h] = [s[0], s[1] / 2];
    const apex: V = [0, h, 0], bottom: V = [0, -h, 0];
    for (let i = 0; i < n; i++) {
      const b0 = ring(r, -h, n, i), b1 = ring(r, -h, n, i + 1);
      out.push(b0, apex, b1, bottom, b0, b1);
    }
  } else {
    const r = s[0], rings = sphereRings(n);
    const at = (k: number, i: number): V => {
      const phi = (Math.PI * k) / rings, j = i % n, a = (TAU * j) / n;
      return [r * Math.sin(phi) * Math.cos(a), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(a)];
    };
    const top: V = [0, r, 0], bottom: V = [0, -r, 0];
    for (let i = 0; i < n; i++) out.push(top, at(1, i + 1), at(1, i), bottom, at(rings - 1, i), at(rings - 1, i + 1));
    for (let k = 1; k < rings - 1; k++)
      for (let i = 0; i < n; i++) {
        const a = at(k, i), b = at(k, i + 1), c = at(k + 1, i + 1), d = at(k + 1, i); // a b upper, d c lower
        out.push(d, b, c, d, a, b);
      }
  }
  // Axis Y -> Z by a quarter turn about X, which keeps the winding. New vectors: the fans above reuse their centre vectors.
  return prim === "prism" ? out.map((v): V => [v[0], -v[2], v[1]]) : out;
}

/**
 * The flat-shaded triangles of one primitive. `size` must have the primitive's length (`SIZE_LENGTH`) and `segments` is the declared or default count; both are
 * trusted here (the validator has checked them), and a `segments` over ASSET_DOC's cap is the caller's mistake.
 */
export function primitiveGeometry(prim: Prim, size: readonly number[], segments: number = DEFAULT_SEGMENTS[prim]): Geometry {
  const v = tris(prim, size as unknown as V, segments);
  const positions = new Float32Array(v.length * 3), normals = new Float32Array(v.length * 3), indices = new Uint32Array(v.length);
  for (let t = 0; t < v.length; t += 3) {
    const [a, b, c] = [v[t]!, v[t + 1]!, v[t + 2]!];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.hypot(nx, ny, nz) || 1;
    for (let k = 0; k < 3; k++) {
      const p = v[t + k]!, at = (t + k) * 3;
      positions.set(p, at);
      normals.set([nx / len, ny / len, nz / len], at);
      indices[t + k] = t + k;
    }
  }
  return { positions, normals, indices };
}

/** Rotation matrix for three.js' Euler order XYZ (Rx * Ry * Rz), degrees, row-major 3x3. */
export function rotation(r: readonly number[]): number[] {
  const [a, b, c] = r.map((d) => (d * Math.PI) / 180) as [number, number, number];
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  return [cb * cc, -cb * sc, sb, ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb, sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb];
}
