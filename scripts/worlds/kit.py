"""Shared helpers for scripted Blender worlds. Run through Blender: blender -b --python <world>.py -- <out dir>
Z is up in Blender; the glTF exporter converts to Y up. Everything is flat-shaded, flat-coloured (no textures)."""
import math, os, random, sys, zlib
from contextlib import contextmanager
import bpy, bmesh
from mathutils import Vector, Euler

_mats = {}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    _mats.clear()


def tuned(h):
    """The viewer's bright environment light plus ACES tone mapping wash flat colours out; author them darker and richer."""
    import colorsys
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))
    hh, ss, vv = colorsys.rgb_to_hsv(r, g, b)
    r, g, b = colorsys.hsv_to_rgb(hh, min(1.0, ss * 1.2), vv * 0.7)
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))


def hexrgb(h):
    h = h.lstrip("#")
    lin = lambda c: ((c / 255 + 0.055) / 1.055) ** 2.4 if c / 255 > 0.04045 else c / 255 / 12.92
    return tuple(lin(int(h[i:i + 2], 16)) for i in (0, 2, 4)) + (1.0,)


def mat(name, color, glow=None):
    if name in _mats:
        return _mats[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = hexrgb(tuned(color))
    b.inputs["Roughness"].default_value = 1.0
    b.inputs["Metallic"].default_value = 0.0
    if glow:
        b.inputs["Emission Color"].default_value = hexrgb(glow)
        b.inputs["Emission Strength"].default_value = 1.0
    m.diffuse_color = hexrgb(color)
    _mats[name] = m
    return m


def _finish(o, m, rot=None, jitter=0.0, rng=None):
    if rot is not None:
        o.rotation_euler = Euler(rot)
    bpy.context.view_layer.update()
    if jitter and rng:
        for v in o.data.vertices:
            v.co += Vector((rng.uniform(-jitter, jitter), rng.uniform(-jitter, jitter), rng.uniform(-jitter, jitter)))
    o.data.materials.clear()
    o.data.materials.append(m)
    return o


def box(m, loc, size, rot=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = size
    return _finish(o, m, rot)


def cyl(m, loc, r, h, n=8, r2=None, rot=None, jitter=0.0, rng=None):
    """Cylinder, or a cone/frustum when r2 is given (r2 = top radius)."""
    bpy.ops.mesh.primitive_cone_add(vertices=n, radius1=r, radius2=r if r2 is None else r2, depth=h, location=loc)
    return _finish(bpy.context.object, m, rot, jitter, rng)


def ball(m, loc, r, sub=1, squash=1.0, jitter=0.0, rng=None):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=sub, radius=r, location=loc)
    o = bpy.context.object
    o.scale = (1, 1, squash)
    return _finish(o, m, None, jitter, rng)


def prism(m, loc, w, d, h, rot_z=0.0):
    """Gable roof: triangle cross-section along y. w = base width (x), d = depth (y), h = ridge height."""
    bm = bmesh.new()
    v = [bm.verts.new(p) for p in [(-w / 2, -d / 2, 0), (w / 2, -d / 2, 0), (0, -d / 2, h), (-w / 2, d / 2, 0), (w / 2, d / 2, 0), (0, d / 2, h)]]
    for f in [(0, 2, 1), (3, 4, 5), (0, 1, 4, 3), (1, 2, 5, 4), (0, 3, 5, 2)]:
        bm.faces.new([v[i] for i in f])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("prism")
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new("prism", me)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (0, 0, rot_z)
    bpy.context.view_layer.objects.active = o
    return _finish(o, m)


def join_by_material():
    """Bake transforms, then merge every mesh sharing a material into one object (one draw call each).
    Animated groups (see `animated`) stay separate nodes so the viewer can move them; their pivot is kept."""
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH" and not _declares(o)]
    moving = [o for o in bpy.context.scene.objects if o.type == "MESH" and _declares(o)]
    bpy.ops.object.select_all(action="DESELECT")
    for o in moving:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
    if moving:
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        bpy.ops.object.select_all(action="DESELECT")
        for o in moving:
            o.data.shade_flat()
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    groups = {}
    for o in objs:
        groups.setdefault(o.data.materials[0].name, []).append(o)
    for name, lst in groups.items():
        with bpy.context.temp_override(active_object=lst[0], selected_editable_objects=lst, selected_objects=lst):
            bpy.ops.object.join()
        j = lst[0]
        j.name = name
        j.data.shade_flat()
        j.data.name = name


def triangles():
    dg = bpy.context.evaluated_depsgraph_get()
    return sum(sum(len(p.vertices) - 2 for p in o.evaluated_get(dg).data.polygons) for o in bpy.context.scene.objects if o.type == "MESH")


def export(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_apply=True, export_yup=True,
                              export_image_format="NONE", export_cameras=False, export_lights=False, export_extras=True)
    print("TRIANGLES", triangles(), "BYTES", os.path.getsize(path))


def out_dir():
    return sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "worlds"


def make(name, build, folder):
    """Builds one object in a fresh scene and writes <folder>/<name>.glb and .blend. Objects rest on z=0, centred on x/y."""
    reset()
    build()
    join_by_material()
    export(os.path.join(folder, name + ".glb"))
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(folder, name + ".blend"), compress=True)


def between(m, p0, p1, r0, r1=None, n=8):
    """Tapered cylinder from point p0 (radius r0) to p1 (radius r1, default r0). Exact, unlike tilting a cylinder by hand."""
    a, b = Vector(p0), Vector(p1)
    d = b - a
    rot = d.to_track_quat("Z", "Y").to_euler()
    return cyl(m, tuple((a + b) / 2), r0, d.length, n, r2=r0 if r1 is None else r1, rot=tuple(rot))


_AXIS = {"x": "x", "y": "z", "z": "y"}  # Blender axis -> glTF axis (Z up becomes Y up, Y becomes -Z)


def _behavior(text):
    """'spin y 20' with Blender axes -> the glTF-space string the viewer reads. Spin about Blender y turns the other way in glTF."""
    out = []
    for part in text.split(";"):
        w = part.split()
        if not w:
            continue
        kind, axis, args = w[0], w[1], w[2:]
        if kind == "spin" and axis == "y":
            args = [str(-float(args[0]))]
        out.append(" ".join([kind, _AXIS[axis]] + args))
    return "; ".join(out)


def _declares(o):
    return any(k in o for k in ("behavior", "tap", "ambient", "near"))


@contextmanager
def animated(name, pivot, behavior="", tap="", ambient="", near=""):
    """Everything built inside the block becomes one node that moves by `behavior` around `pivot` (Blender coordinates).
    `tap` makes it answer a tap: 'sound <bell|pop|chime|thud|whoosh|bloop|meow>; <pulse|hop|spin>; hold <waterfall|river|wind|fire|rain|waves|bubbles|creak|hum|purr>' (any part can be left out; hold loops while pressed).
    `ambient` is a loop heard around it: '<waterfall|river|wind|fire|rain|waves|bubbles|creak|hum|purr> <gain 0..1> <radius>'. `near` plays a sound on flying close: '<sound name> <radius>'.
    Behaviours: 'spin <axis> <deg per s>', 'bob <axis> <amplitude> <period s>', 'sway <axis> <degrees> <period s>'; join several with ';'."""
    before = set(bpy.context.scene.objects)
    yield
    new = [o for o in bpy.context.scene.objects if o not in before and o.type == "MESH"]
    if not new:
        return
    with bpy.context.temp_override(active_object=new[0], selected_editable_objects=new, selected_objects=new):
        for o in new:
            o.select_set(True)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        bpy.ops.object.join()
    o = new[0]
    o.name = name
    bpy.context.scene.cursor.location = pivot
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    if behavior:
        o["behavior"] = _behavior(behavior)
    if tap:
        o["tap"] = tap
    if ambient:
        o["ambient"] = ambient
    if near:
        o["near"] = near
    # Meshopt quantisation moves a node's origin to its bounding box, so the pivot travels with the node in glTF coordinates.
    o["pivot"] = [pivot[0], pivot[2], -pivot[1]]


def music(text):
    """Sets the world's generated soundtrack on the scene root: '<lofi|piano|marimba> [volume 0..1] [seed 0..65535]', e.g. 'lofi 0.5 7'.
    The viewer plays it only while the visitor has sound on; the seed picks the key, tempo and tune, so worlds with one mood still differ.
    Call it once, after the world is built (it marks an empty node, so it survives the optimizer)."""
    o = bpy.data.objects.new("music", None)
    bpy.context.collection.objects.link(o)
    o["music"] = text
    return o


def _marker(name, center, size):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.empty_display_type = "CUBE"
    o.empty_display_size = 0.5  # the cube drawn is the unit box, so the scale below is the size
    o.location = center
    o.scale = size
    return o


def hitbox(name, center, size, tap="", ambient="", near=""):
    """An invisible box (centre and size in Blender coordinates, axis-aligned) that answers a tap or sounds like a thing that is merged into the world's meshes, so it stays merged.
    Same `tap`, `ambient` and `near` strings as `animated`; there is nothing to animate, so leave out the effect (`hop` and `pulse` would move nothing). Fit it tight: the nearest box a tap enters wins."""
    o = _marker(name, center, size)
    for key, value in (("tap", tap), ("ambient", ambient), ("near", near)):
        if value:
            o[key] = value
    return o


def emitter(name, center, size, emit="", burst=""):
    """An invisible marker whose box (centre and size in Blender coordinates) is where particles appear. The viewer draws them on the GPU, no meshes.
    `emit`: '<flake|smoke|bubble|spark|leaf|rain|dust> <per second> <life s> <speed units/s> <size units> [<sway units>]', e.g. 'flake 40 8 0.6 0.05 0.3'.
    Flakes, rain and leaves fall from the top of the box and fade out at its floor; the rest rise from the floor. `burst`: '<puff|confetti> <pieces>', thrown out when the box is tapped in a world.
    Stay small: at most 16 emitters per world, 2000 particles each, 6000 in all (the viewer clamps)."""
    o = _marker(name, center, size)
    if emit:
        o["emit"] = emit
    if burst:
        o["burst"] = burst
    return o
