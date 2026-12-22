"""Original procedural calibration prop. Run only in a new background process."""
import bpy, sys, math, json
from pathlib import Path
from mathutils import Vector
from math import pi, cos, sin

out=Path(sys.argv[sys.argv.index('--')+1]).resolve()
if (out/'source.blend').exists(): raise FileExistsError('Use a new run directory')
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
sc.unit_settings.system='METRIC'
sc.unit_settings.scale_length=1
sc.render.engine='CYCLES'
sc.cycles.samples=48
sc.cycles.use_denoising=False
sc.cycles.device='CPU'
sc.render.resolution_x=sc.render.resolution_y=512
sc.render.resolution_percentage=100
sc.render.image_settings.file_format='PNG'
sc.render.film_transparent=False
sc.world=bpy.data.worlds.new('Studio')
sc.world.use_nodes=True
sc.world.node_tree.nodes.get('Background').inputs[0].default_value=(.033,.044,.061,1)
def material(name,color,met=0,rough=.52):
 m=bpy.data.materials.new(name);m.use_nodes=True;m.diffuse_color=(*color,1)
 p=m.node_tree.nodes.get('Principled BSDF')
 p.inputs['Base Color'].default_value=(*color,1)
 p.inputs['Metallic'].default_value=met;p.inputs['Roughness'].default_value=rough
 return m
materials=[material('Nogueira',(.285,.084,.026)),material('Couro',(.065,.018,.009)),material('Latao',(.73,.39,.1),.79,.29),material('Elastico',(.72,.49,.235)),material('Jade',(.01,.26,.14),.3,.2)]
verts=[];faces=[];mats=[]
def tube(pts,radii,mat,n=16):
 points=[Vector(x) for x in pts]; base=len(verts)
 for j,(v,r) in enumerate(zip(points,radii)):
  tangent=(points[min(len(points)-1,j+1)]-points[max(j-1,0)]).normalized()
  a=Vector((0,1,0)) if abs(tangent.y)<.99 else Vector((1,0,0));b=tangent.cross(a).normalized();a=b.cross(tangent)
  for k in range(n):
   theta=k*2*pi/n
   verts.append(tuple((v+r*(a*cos(theta)+b*sin(theta)))*.001))
  if j:
   for k in range(n):
    x=base+(j-1)*n+k;y=base+(j-1)*n+(k+1)%n
    faces.append((x,y,y+n,x+n));mats.append(mat)
 faces.extend([list(reversed(range(base,base+n))),list(range(len(verts)-n,len(verts)))])
 mats.extend([mat,mat])
def band(x,z,r,h,mat,y=0):
 tube([(x,y,z+d) for d in [-h/2,-h*.32,h*.32,h/2]],[r*.93,r,r,r*.93],mat)
tube([(0,0,z) for z in [-40,-39,-35,-31,-14,5,20,29,37,41]],[8,10,11,10,8.7,8.4,9,11.4,11,7],0,20)
for i in range(8):band(0,-25+i*6,10.1+.6*cos(i*.84),5.85,1)
for z in [-30,21]:band(0,z,11.25,4.0,2)
for sign in (-1,1):
 tube([(x*sign,0,z) for x,z in [(0,31),(7,39),(21,48),(35,59),(45,73),(50,89),(51,101),(51,110),(51,118),(51,120)]],[8,10,9,8.1,8,8,8.4,9,8.2,6.8],0)
 for j in range(4):band(51*sign,101+j*3,9.65,2.95,3)
 band(51*sign,96,9.35,3,2)
 tube([(51*sign,-7,105),(44*sign,-7,102),(18*sign,-7,91),(10*sign,-7,90)],[2.6,2.3,2.1,2],3,10)
tube([(-16,-7,90),(-13,-7,89),(0,-7,87),(13,-7,89),(16,-7,90)],[3,5.4,6.8,5.4,3],1,12)
for mat,r,depth in [(2,7,-10),(4,5,-12)]:
 tube([(0,depth+1,32),(0,depth-1,32),(0,depth-2,32)],[r,r,r*.75],mat)
me=bpy.data.meshes.new('Sling_LOD0');me.from_pydata(verts,[],faces);me.update()
obj=bpy.data.objects.new('VS_Prop',me);sc.collection.objects.link(obj)
for m in materials:me.materials.append(m)
for f,mat in zip(me.polygons,mats):f.material_index=mat;f.use_smooth=len(f.vertices)==4
obj.select_set(True);bpy.context.view_layer.objects.active=obj
bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(58),island_margin=.005)
bpy.ops.object.mode_set(mode='OBJECT')
anchor=bpy.data.objects.new('VS_Grip',None);sc.collection.objects.link(anchor);anchor.empty_display_size=.009
def look(ob,pos):
 ob.location=pos;ob.rotation_euler=(Vector((0,0,.04))-ob.location).to_track_quat('-Z','Y').to_euler()
cam=bpy.data.objects.new('VS_Camera',bpy.data.cameras.new('StudioOrtho'));sc.collection.objects.link(cam)
cam.data.type='ORTHO';cam.data.ortho_scale=.207;sc.camera=cam;look(cam,(.15,-.53,.15))
for name,pos,color,power in [('Key',(-.18,-.23,.30),(1,.86,.73),2.5),('Rim',(.22,.14,.23),(.65,.78,1),3.8),('Fill',(.22,-.19,.01),(1,.92,.77),.95)]:
 light=bpy.data.lights.new(name,type='AREA');light.energy=power;light.size=.2;light.color=color
 ob=bpy.data.objects.new(name,light);sc.collection.objects.link(ob);look(ob,pos)
bpy.context.view_layer.update()
bpy.ops.wm.save_as_mainfile(filepath=str(out/'source.blend'),check_existing=True)
sc.render.filepath=str(out/'before.png');bpy.ops.render.render(write_still=True)

