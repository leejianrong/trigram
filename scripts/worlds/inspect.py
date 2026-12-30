"""Renders close-up views of a world's .blend for a visual defect pass (Workbench, no GPU needed).
blender -b worlds/island.blend --python scripts/worlds/inspect.py -- <out dir> "name:x,y,z:tx,ty,tz" ..."""
import math, sys
import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
out, views = args[0], args[1:]
sc = bpy.context.scene
sc.render.engine = "BLENDER_WORKBENCH"
sc.render.resolution_x = sc.render.resolution_y = 720
sh = sc.display.shading
sh.light = "STUDIO"; sh.color_type = "MATERIAL"; sh.show_cavity = False
sc.world = bpy.data.worlds.new("w"); sc.world.color = (0.55, 0.7, 0.9)
sh.background_type = "WORLD"
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
sc.collection.objects.link(cam); sc.camera = cam
cam.data.lens = 40
for v in views:
    name, p, t = v.split(":")
    cam.location = Vector(map(float, p.split(",")))
    d = Vector(map(float, t.split(","))) - cam.location
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = f"{out}/{name}.png"
    bpy.ops.render.render(write_still=True)
