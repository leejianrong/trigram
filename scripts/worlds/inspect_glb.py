"""Renders a 3-view contact image of each .glb for a visual pass. blender -b --python scripts/worlds/inspect_glb.py -- <out dir> <a.glb> <b.glb> ..."""
import math, sys, os
import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
out, files = args[0], args[1:]
for f in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=f)
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"; sc.render.resolution_x = sc.render.resolution_y = 420
    sh = sc.display.shading; sh.light = "STUDIO"; sh.color_type = "MATERIAL"; sh.show_cavity = False
    sc.world = bpy.data.worlds.new("w"); sc.world.color = (0.55, 0.7, 0.9)
    pts = [o.matrix_world @ Vector(c) for o in sc.objects if o.type == "MESH" for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    c, r = (lo + hi) / 2, (hi - lo).length / 2
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam
    cam.data.lens = 50
    name = os.path.splitext(os.path.basename(f))[0]
    for i, az in enumerate((-50, 40, 150)):  # glTF Y-up imports as Blender Z-up
        a = math.radians(az)
        cam.location = c + Vector((math.sin(a) * 2.6 * r, -math.cos(a) * 2.6 * r, 0.9 * r))
        cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = f"{out}/{name}-{i}.png"
        bpy.ops.render.render(write_still=True)
