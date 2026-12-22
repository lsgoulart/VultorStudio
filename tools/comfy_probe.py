"""Diagnostic only. Defaults to offline graph validation. Python 3.9+, stdlib."""
from pathlib import Path
import argparse, json, time, urllib.request as req, urllib.parse as url
import hashlib, uuid, struct, zlib
ROOT=Path(__file__).resolve().parents[1]
p=argparse.ArgumentParser()
m=p.add_mutually_exclusive_group()
m.add_argument('--probe',action='store_true')
m.add_argument('--generate',action='store_true')
p.add_argument('--checkpoint')
p.add_argument('--out',type=Path)
p.add_argument('--prompt',default='Single wooden Y shaped garden gnome slingshot, blue leather grip, brass rings, emerald stone, stylized fantasy prop, front elevation, neutral gray background, soft light')
p.add_argument('--port',type=int,default=8188)
a=p.parse_args()
def require(ok,why):
 if not ok:raise SystemExit(why)
g=json.loads((ROOT/'reference/art/comfy.workflow.json').read_bytes())
require(set(g)==set('3456789'),'node ids')
expected=['KSampler','CheckpointLoaderSimple','EmptyLatentImage','CLIPTextEncode','CLIPTextEncode','VAEDecode','SaveImage']
for k,kind in zip('3456789',expected):
 require(g[k]['class_type']==kind,kind)
for k,field,parent,idx in [('3','positive','6',0),('3','negative','7',0),('3','model','4',0),('3','latent_image','5',0),('6','clip','4',1),('7','clip','4',1),('8','samples','3',0),('8','vae','4',2),('9','images','8',0)]:
 require(g[k]['inputs'][field]==[parent,idx],'bad wire '+field)
require(g['5']['inputs']['batch_size']==1,'batch')
print('OK - offline template')
if not (a.probe or a.generate):raise SystemExit(0)
class NoRedirect(req.HTTPRedirectHandler):
 def redirect_request(self,*args):return None
client=req.build_opener(req.ProxyHandler({}),NoRedirect())
require(0<a.port<65536,'port')
def call(path,payload=None,binary=False):
 data=json.dumps(payload).encode() if payload else None
 r=req.Request('http://127.0.0.1:'+str(a.port)+path,data=data,headers={'Content-Type':'application/json'})
 with client.open(r,timeout=25) as res:
  limit=32*1024*1024
  raw=res.read(limit+1)
  require(len(raw)<=limit,'too large')
  return raw if binary else json.loads(raw)
info=call('/object_info')
require(all(kind in info for kind in expected),'missing class')
opts=info['CheckpointLoaderSimple']['input']['required']['ckpt_name'][0]
require(isinstance(opts,list) and opts,'no compatible checkpoint list')
print('Checkpoints:',json.dumps(opts))
if a.probe:raise SystemExit(0)
require(a.checkpoint in opts and a.out and a.prompt.strip(),'set --checkpoint, --out and prompt')
a.out.mkdir(parents=True,exist_ok=False)
ident=str(uuid.uuid4())
g['4']['inputs']['ckpt_name']=a.checkpoint
g['6']['inputs']['text']=a.prompt
g['7']['inputs']['text']='text, watermark, person, hands'
g['9']['inputs']['filename_prefix']='VultorStudio_'+ident
def save(name,obj):(a.out/name).write_text(json.dumps(obj,indent=2),encoding='utf8')
save('workflow.json',g)
resp=call('/prompt',{'prompt':g,'client_id':ident})
pid=resp.get('prompt_id')
require(pid and not resp.get('node_errors'),'queue rejected')
save('job.json',{'prompt_id':pid,'client_id':ident})
deadline=time.monotonic()+600
while time.monotonic()<deadline:
 h=call('/history/'+url.quote(pid,safe='')).get(pid,{})
 require(h.get('status',{}).get('status_str')!='error','workflow error')
 imgs=h.get('outputs',{}).get('9',{}).get('images',[])
 if imgs:break
 time.sleep(2)
else:raise SystemExit('timeout, check existing job before retrying')
im=imgs[0]
require(im['type']=='output','unexpected output')
data=call('/view?'+url.urlencode({k:im[k] for k in ('filename','type','subfolder')}),binary=True)
require(data.startswith(b'\x89PNG\r\n\x1a\n') and data[12:16]==b'IHDR','expected PNG')
width,height=struct.unpack('>II',data[16:24])
require((width,height)==(512,512),'unexpected dimensions')
i=8
chunks=[]
while i+12<=len(data):
 n=int.from_bytes(data[i:i+4],'big')
 require(i+12+n<=len(data),'truncated PNG')
 block=data[i+4:i+8+n]
 require(zlib.crc32(block)==int.from_bytes(data[i+8+n:i+12+n],'big'),'bad PNG crc')
 chunks.append(block[:4]);i+=12+n
require(i==len(data) and b'IDAT' in chunks and chunks[-1:]==[b'IEND'],'invalid PNG')
(a.out/'concept.png').write_bytes(data)
save('result.json',{'sha256':hashlib.sha256(data).hexdigest(),'width':width,'height':height,'prompt_id':pid})
print('PNG collected. Inspect image quality separately.')
