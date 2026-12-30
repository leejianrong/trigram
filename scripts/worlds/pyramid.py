"""The Trigram logo as a 3D asset: a pyramid of four small pyramids around a solid white core.
blender -b --python scripts/worlds/pyramid.py -- props"""
import math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy, bmesh
from mathutils import Vector
from kit import *

PINK, AMBER, VIOLET, MAGENTA = "#ff5d8f", "#ffb347", "#6a5cff", "#c06ee0"


def poly(m, pts, name="face"):
    bm = bmesh.new()
    bm.faces.new([bm.verts.new(p) for p in pts])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    return o


def build():
    R = 0.7
    h = R * 1.414
    V = [Vector((R * math.cos(math.radians(a)), R * math.sin(math.radians(a)), 0)) for a in (-90, 30, 150)] + [Vector((0, 0, h))]
    centre = sum(V, Vector()) / 4
    cols = [mat("pink", PINK), mat("amber", AMBER), mat("violet", VIOLET), mat("magenta", MAGENTA)]
    core = mat("core", "#ffffff", "#ffffff")

    def oriented(pts, inside):
        """Wind a face so its normal points away from `inside`."""
        n = (pts[1] - pts[0]).cross(pts[2] - pts[0])
        return pts if n.dot(sum(pts, Vector()) / len(pts) - inside) > 0 else pts[::-1]

    # solid core: the big pyramid, inset so it sits just under the outer faces and shows through the three-way gaps
    k = 0.985
    W = [centre + (p - centre) * k for p in V]
    for f in [(0, 1, 3), (1, 2, 3), (2, 0, 3), (0, 2, 1)]:
        poly(core, oriented([W[i] for i in f], centre), "core")
    # four half-size pyramids, one at each corner. Their inner face is buried in the core, so only the three outer faces are built.
    for i, v in enumerate(V):
        w = [v + (u - v) * 0.5 for u in V]
        c = sum(w, Vector()) / 4
        for j in range(4):
            if j != i:
                poly(cols[i], oriented([w[k2] for k2 in range(4) if k2 != j], c), "corner")


if __name__ == "__main__":
    make("trigram-pyramid", build, out_dir())
