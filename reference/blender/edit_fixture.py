"""Narrow calibration worker. Never use it to edit arbitrary user projects."""
import bpy,sys
from pathlib import Path
from mathutils import Matrix
folder,case=sys.argv[sys.argv.index('--')+1:]
if case not in ('good','bad'):raise ValueError(case)
base=Path(folder).resolve()
out=base/case
out.mkdir(exist_ok=False)
bpy.ops.wm.open_mainfile(filepath=str(base/'source.blend'),use_scripts=False)
obj=bpy.data.objects['VS_Prop']
anchor=bpy.data.objects['VS_Grip'].matrix_world.translation.copy()
# Negative control: scale is correct, grip is deliberately offset by 8 mm.
offset=Matrix.Translation((.008 if case=='bad' else 0,0,0))
obj.matrix_world=offset @ Matrix.Translation(anchor) @ Matrix.Scale(.90,4) @ Matrix.Translation(-anchor) @ obj.matrix_world
bpy.context.view_layer.update()
bpy.ops.object.select_all(action='DESELECT');obj.select_set(True);bpy.context.view_layer.objects.active=obj
bpy.ops.wm.save_as_mainfile(filepath=str(out/'candidate.blend'),check_existing=True)
bpy.ops.export_scene.gltf(filepath=str(out/'prop.glb'),export_format='GLB',use_selection=True,export_cameras=False,export_lights=False)
bpy.context.scene.render.filepath=str(out/'after.png')
bpy.ops.render.render(write_still=True)

