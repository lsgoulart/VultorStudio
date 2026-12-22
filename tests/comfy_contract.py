"""Local stub. Validates protocol only. Intentionally returns the Blender render."""
from http.server import BaseHTTPRequestHandler,HTTPServer
import sys,subprocess,json,threading,tempfile,hashlib
from pathlib import Path
root=Path(__file__).resolve().parents[1]
graph=json.loads((root/'reference/art/comfy.workflow.json').read_bytes())
png=(root/'evidence/before.png').read_bytes()
class Stub(BaseHTTPRequestHandler):
 def output(self,data):
  self.send_response(200);self.end_headers()
  self.wfile.write(data if isinstance(data,bytes) else json.dumps(data).encode())
 def do_GET(self):
  if self.path=='/object_info':
   info={v['class_type']:{} for v in graph.values()}
   info['CheckpointLoaderSimple']={'input':{'required':{'ckpt_name':[['stub']]}}}
   self.output(info)
  elif self.path=='/history/job1':
   self.output({'job1':{'outputs':{'9':{'images':[dict(type='output',filename='image A.png',subfolder='')]}}}})
  elif self.path.startswith('/view?filename=image+A.png&'):self.output(png)
  else:self.send_error(404)
 def do_POST(self):
  d=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  if self.path!='/prompt' or d['prompt']['4']['inputs']['ckpt_name']!='stub' or not d['client_id']:self.send_error(400);return
  self.output({'prompt_id':'job1'})
with HTTPServer(('127.0.0.1',0),Stub) as server,tempfile.TemporaryDirectory() as tmp:
 threading.Thread(target=server.serve_forever,daemon=True).start()
 try:
  out=Path(tmp)/'out'
  cmd=[sys.executable,str(root/'tools/comfy_probe.py'),'--port',str(server.server_port),'--generate','--out',str(out),'--checkpoint','stub']
  subprocess.run(cmd,check=True,timeout=25)
  if json.loads((out/'result.json').read_bytes())['sha256']!=hashlib.sha256(png).hexdigest():raise ValueError('hash')
  print('PASS: stub HTTP contract only. No AI model was used.')
 finally:server.shutdown()
