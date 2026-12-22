"""Read-only QA, run in its own process. No dependency on the editing worker."""
import bpy, sys, json, math
from mathutils import Vector
from pathlib import Path
folder,case=sys.argv[sys.argv.index('--')+1:]
if case not in ('good','bad'):raise ValueError(case)
folder=Path(folder).resolve()
out=folder/case
def matrix(m):return [round(x,7) for row in m for x in row]
def read(path):
 bpy.ops.wm.open_mainfile(filepath=str(path),use_scripts=False)
 scene=bpy.context.scene;dg=bpy.context.evaluated_depsgraph_get()
 o=bpy.data.objects['VS_Prop'].evaluated_get(dg)
 m=o.to_mesh()
 try:
  m.calc_loop_triangles()
  vs=[o.matrix_world@v.co for v in m.vertices]
  if not vs or not all(math.isfinite(x) for v in vs for x in v):raise ValueError('Empty/nonfinite')
  z=[v.z for v in vs];cam=scene.camera
  materials=[]
  for b in m.materials:
   node=b.node_tree.nodes.get('Principled BSDF')
   materials.append([b.name,list(node.inputs['Base Color'].default_value),node.inputs['Metallic'].default_value,node.inputs['Roughness'].default_value])
  return dict(height_mm=(max(z)-min(z))*1000,triangles=len(m.loop_triangles),uv=bool(m.uv_layers),
   points=vs,degenerate=sum(f.area<1e-12 for f in m.loop_triangles),mat=materials,grip=bpy.data.objects['VS_Grip'].matrix_world.translation.copy(),
   pivot=o.matrix_world.translation.copy(),protected={x.name:matrix(x.matrix_world) for x in scene.objects if x.name!='VS_Prop'},
   view=[cam.data.type,cam.data.ortho_scale,scene.render.resolution_x,scene.render.resolution_y,scene.unit_settings.scale_length])
 finally:o.to_mesh_clear()
a=read(folder/'source.blend');b=read(out/'candidate.blend')
ratio=b['height_mm']/a['height_mm']
delta=(b['pivot']-a['grip']).length*1000
error=max(((v-a['grip'])*.90+a['grip']-w).length for v,w in zip(a['points'],b['points']))*1000
checks={'scale':abs(ratio-.90)<=.0100001,'grip':delta<=2,'geometry':len(a['points'])==len(b['points']) and error<=2,'protected':a['protected']==b['protected'] and a['view']==b['view'],'materials':a['mat']==b['mat'],'mesh':0<b['triangles']<=5000 and a['triangles']==b['triangles'] and b['uv'] and not b['degenerate']}
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(out/'prop.glb'))
pts=[obj.matrix_world@v.co for obj in bpy.context.scene.objects if obj.type=='MESH' for v in obj.data.vertices]
glb_height=(max(v.z for v in pts)-min(v.z for v in pts))*1000
checks['roundtrip']=abs(glb_height-b['height_mm'])<=.1
res={'verdict':'pass' if all(checks.values()) else 'fail','checks':checks,'height_mm':b['height_mm'],'source_height_mm':a['height_mm'],'ratio':ratio,'anchor_error_mm':delta,'max_vertex_error_mm':error,'glb_height_mm':glb_height,'triangles':b['triangles'],'blender':bpy.app.version_string}
with open(out/'qa.json','x',encoding='utf8') as f:json.dump(res,f,indent=2,allow_nan=False)
print(json.dumps(res))

